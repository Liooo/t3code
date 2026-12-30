import { ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import { FORK_UPDATE_STATE_CHANNEL } from "./forkUpdateChannels.ts";
import {
  bundlePathOfExecutable,
  isMerged,
  runAbort,
  runPipeline,
  spawnInstallHelper,
} from "./forkPipelineProcess.ts";
import {
  type ForkUpdateEvent,
  parseProtocolLine,
  reduceForkUpdateState,
  UPSTREAM_REPO,
} from "./forkUpdateMachine.ts";

const STARTUP_CHECK_DELAY = "30 seconds";
const CHECK_INTERVAL = "6 hours";
const CHECK_TIMEOUT = "15 seconds";
const MERGE_POLL_INTERVAL = "5 seconds";

export class ForkUpdateCheckError extends Schema.TaggedError<ForkUpdateCheckError>()(
  "ForkUpdateCheckError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not read the latest upstream release: ${this.cause instanceof Error ? this.cause.message : String(this.cause)}`;
  }
}

// /releases/latest redirects to the newest stable release; api.github.com would share a
// 60-per-hour unauthenticated limit with everything else on this IP.
const STABLE_RELEASE_LOCATION = /\/releases\/tag\/(v\d+\.\d+\.\d+)$/;

const ForkConfig = Schema.fromJsonString(Schema.Struct({ repoPath: Schema.String }));
const decodeForkConfig = Schema.decodeUnknownEffect(ForkConfig);
const decodeMockState = Schema.decodeUnknownOption(Schema.fromJsonString(ForkUpdateState));

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export class ForkUpdate extends Context.Service<
  ForkUpdate,
  {
    readonly state: Effect.Effect<ForkUpdateState>;
    readonly check: Effect.Effect<ForkUpdateState>;
    /** Starts a run for the offered tag, and also serves Retry. */
    readonly start: Effect.Effect<ForkUpdateState>;
    readonly abortMerge: Effect.Effect<ForkUpdateState>;
    readonly restart: Effect.Effect<void>;
  }
>()("@t3tools/desktop/fork/ForkUpdate") {}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const httpClient = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hostEnvironment = yield* HostProcess.Environment;
  const currentVersion = environment.appVersion;

  // A dev run points at a checkout with T3CODE_FORK_REPO; a packaged fork build finds it in fork.json.
  const resolveRepoPath = Effect.gen(function* () {
    const configured = hostEnvironment.T3CODE_FORK_REPO?.trim();
    if (configured) return Option.some(configured);
    return yield* fileSystem
      .readFileString(environment.path.join(environment.baseDir, "fork.json"))
      .pipe(
        Effect.flatMap(decodeForkConfig),
        Effect.map((config) => Option.some(config.repoPath)),
        Effect.orElseSucceed(() => Option.none<string>()),
      );
  });

  // Hand-driven UI testing: a JSON ForkUpdateState here replaces GitHub and the pipeline.
  const mockState = Option.fromNullishOr(hostEnvironment.T3CODE_FORK_MOCK_STATE).pipe(
    Option.flatMap(decodeMockState),
  );
  const initialRepo = yield* resolveRepoPath;
  const initial: ForkUpdateState = Option.isSome(mockState)
    ? mockState.value
    : Option.isSome(initialRepo)
      ? {
          _tag: "Idle",
          currentVersion,
          latestVersion: null,
          checkedAt: null,
          checking: false,
          checkError: null,
        }
      : { _tag: "Unavailable" };
  const stateRef = yield* Ref.make<ForkUpdateState>(initial);
  const scope = yield* Effect.scope;

  const apply = (event: ForkUpdateEvent) =>
    Ref.modify(stateRef, (state) => {
      const next = reduceForkUpdateState(state, event, currentVersion);
      return [next, next] as const;
    }).pipe(Effect.tap((next) => electronWindow.sendAll(FORK_UPDATE_STATE_CHANNEL, next)));

  const fetchLatestTag = httpClient
    .get(`https://github.com/${UPSTREAM_REPO}/releases/latest`, {
      headers: { "User-Agent": "t3code-fork-updater" },
    })
    .pipe(
      Effect.timeout(CHECK_TIMEOUT),
      Effect.mapError((cause) => new ForkUpdateCheckError({ cause })),
      Effect.flatMap((response) => {
        const tag = STABLE_RELEASE_LOCATION.exec(response.headers["location"] ?? "")?.[1];
        if (tag) return Effect.succeed(tag);
        const cause = `expected a redirect to a release, got ${response.status}`;
        return Effect.fail(new ForkUpdateCheckError({ cause }));
      }),
    );

  const check = Effect.gen(function* () {
    if (Option.isSome(mockState)) return yield* Ref.get(stateRef);
    const repo = yield* resolveRepoPath;
    if (Option.isNone(repo)) return yield* Ref.get(stateRef);
    yield* apply({ type: "repo-found" });
    yield* apply({ type: "check-started" });
    const checkedAt = yield* nowIso;
    return yield* fetchLatestTag.pipe(
      Effect.flatMap((tag) => apply({ type: "check-succeeded", tag, checkedAt })),
      Effect.catch((error) => apply({ type: "check-failed", message: error.message, checkedAt })),
    );
  }).pipe(Effect.withSpan("desktop.forkUpdate.check"));

  const processEnvironment = Effect.gen(function* () {
    yield* shellEnvironment.awaitDiscovery;
    return hostEnvironment;
  });

  const tagOf = (state: ForkUpdateState): Option.Option<string> => {
    switch (state._tag) {
      case "Available":
      case "Failed":
        return Option.some(state.tag);
      default:
        return Option.none();
    }
  };

  const mockRun = Effect.gen(function* () {
    for (const step of ["merge", "install", "build"] as const) {
      yield* Effect.sleep("1500 millis");
      yield* apply({ type: "protocol", line: { type: "step", step } });
    }
    yield* Effect.sleep("1500 millis");
    const state = yield* Ref.get(stateRef);
    yield* apply({
      type: "protocol",
      line: {
        type: "ready",
        tag: "tag" in state ? state.tag : "",
        appPath: "/tmp/mock/T3 Code.app",
      },
    });
  });

  const runPipelineOnce = Effect.fn("desktop.forkUpdate.runPipeline")(function* (
    repoPath: string,
    tag: string,
  ) {
    const env = yield* processEnvironment;
    const onLine = (line: string) =>
      Option.match(parseProtocolLine(line), {
        onNone: () => Effect.void,
        onSome: (parsed) => apply({ type: "protocol", line: parsed }).pipe(Effect.asVoid),
      });
    const result = yield* runPipeline({ repoPath, tag, env }, onLine).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.result,
    );
    if (result._tag === "Failure") {
      yield* apply({
        type: "protocol",
        line: {
          type: "error",
          step: "fetch",
          message: `Could not run the update script: ${result.failure.message}`,
        },
      });
      return;
    }
    yield* apply({ type: "process-exited", code: result.success });
  });

  /** Waits out a conflict. True once the merge is committed, false when the run is over or replaced. */
  const awaitMerge = Effect.fn("desktop.forkUpdate.awaitMerge")(function* (repoPath: string) {
    const conflicted = yield* Ref.get(stateRef);
    if (conflicted._tag !== "Conflicted") return false;
    const env = yield* processEnvironment;
    while (true) {
      yield* Effect.sleep(MERGE_POLL_INTERVAL);
      if ((yield* Ref.get(stateRef)) !== conflicted) return false;
      const merged = yield* isMerged({ repoPath, commit: conflicted.mergeCommit, env }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.orElseSucceed(() => false),
      );
      if (merged) return true;
    }
  });

  const runPipelineFiber = Effect.fnUntraced(function* (repoPath: string, tag: string) {
    yield* runPipelineOnce(repoPath, tag);
    while (yield* awaitMerge(repoPath)) {
      yield* apply({ type: "run-started", tag });
      yield* runPipelineOnce(repoPath, tag);
    }
  });

  const start = Effect.gen(function* () {
    const current = yield* Ref.get(stateRef);
    const tag = tagOf(current);
    if (Option.isNone(tag)) return current;
    const next = yield* apply({ type: "run-started", tag: tag.value });
    if (next._tag !== "Running") return next;
    if (Option.isSome(mockState)) {
      yield* mockRun.pipe(Effect.forkIn(scope));
      return next;
    }
    const repo = yield* resolveRepoPath;
    if (Option.isNone(repo)) {
      return yield* apply({
        type: "protocol",
        line: { type: "error", step: "fetch", message: "No fork checkout is configured." },
      });
    }
    yield* runPipelineFiber(repo.value, tag.value).pipe(Effect.forkIn(scope));
    return next;
  }).pipe(Effect.withSpan("desktop.forkUpdate.start"));

  const abortMerge = Effect.gen(function* () {
    const current = yield* Ref.get(stateRef);
    if (current._tag !== "Conflicted") return current;
    if (Option.isNone(mockState)) {
      const env = yield* processEnvironment;
      const aborted = yield* runAbort({ repoPath: current.repoPath, env }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.orElseSucceed(() => false),
      );
      if (!aborted) return current;
    }
    return yield* apply({ type: "merge-aborted" });
  }).pipe(Effect.withSpan("desktop.forkUpdate.abortMerge"));

  const restart = Effect.gen(function* () {
    const current = yield* Ref.get(stateRef);
    if (current._tag !== "Ready" || Option.isSome(mockState)) return;
    const repo = yield* resolveRepoPath;
    // Only a packaged bundle can be swapped; a dev run would aim the swap at Electron itself.
    const target = bundlePathOfExecutable(process.execPath);
    if (Option.isNone(repo) || target === null || !environment.isPackaged) {
      yield* Effect.logWarning("fork update restart skipped: not a packaged fork build");
      return;
    }
    const env = yield* processEnvironment;
    const failure = yield* Effect.promise(() =>
      spawnInstallHelper({
        repoPath: repo.value,
        appPath: current.appPath,
        pid: process.pid,
        targetBundlePath: target,
        env,
      }),
    );
    if (failure !== null) {
      yield* apply({
        type: "install-failed",
        message: `Could not start the installer: ${failure}`,
      });
      return;
    }
    yield* electronApp.quit;
  }).pipe(Effect.withSpan("desktop.forkUpdate.restart"));

  if (Option.isNone(mockState)) {
    yield* Effect.sleep(STARTUP_CHECK_DELAY).pipe(
      Effect.andThen(check.pipe(Effect.repeat(Schedule.spaced(CHECK_INTERVAL)))),
      Effect.forkScoped,
    );
  }

  return ForkUpdate.of({
    state: Ref.get(stateRef),
    check,
    start,
    abortMerge,
    restart,
  });
});

export const layerService = Layer.effect(ForkUpdate, make);
