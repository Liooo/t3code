// oxlint-disable effecttsgo/node-builtin-import -- The install helper must be detached and outlive this app, which a scoped Effect child cannot.
import * as NodeChildProcess from "node:child_process";

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const SCRIPT = "scripts/fork/sync-upstream.ts";

/** The login-shell environment minus `ELECTRON_*`, so the child `node` does not run as Electron. */
export function childEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !entry[0].startsWith("ELECTRON_"),
    ),
  );
}

const scriptCommand = (
  args: ReadonlyArray<string>,
  input: { readonly repoPath: string; readonly env: NodeJS.ProcessEnv },
) =>
  ChildProcess.make("node", [SCRIPT, ...args], {
    cwd: input.repoPath,
    env: childEnvironment(input.env),
    extendEnv: false,
    stdin: "ignore",
    stdout: "pipe",
    // The script logs to a file; draining stderr only keeps its pipe from filling.
    stderr: "pipe",
  });

/** Runs `sync-upstream.ts run`, handing each stdout line to `onLine`. Interrupting kills the child. */
export const runPipeline = Effect.fn("desktop.forkUpdate.runPipelineProcess")(function* (
  input: {
    readonly repoPath: string;
    readonly tag: string;
    readonly env: NodeJS.ProcessEnv;
  },
  onLine: (line: string) => Effect.Effect<void>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    scriptCommand(["run", "--tag", input.tag, "--repo", input.repoPath], input),
  );
  yield* Stream.runDrain(handle.stderr).pipe(Effect.forkScoped);
  yield* handle.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach(onLine));
  return yield* handle.exitCode;
}, Effect.scoped);

/** True when `sync-upstream.ts abort` exited 0. */
export const runAbort = Effect.fn("desktop.forkUpdate.runAbortProcess")(function* (input: {
  readonly repoPath: string;
  readonly env: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(scriptCommand(["abort", "--repo", input.repoPath], input));
  yield* Stream.runDrain(Stream.merge(handle.stdout, handle.stderr)).pipe(Effect.forkScoped);
  return (yield* handle.exitCode) === 0;
}, Effect.scoped);

/** True once `commit` is merged into the checked-out branch. */
export const isMerged = Effect.fn("desktop.forkUpdate.isMergedProcess")(function* (input: {
  readonly repoPath: string;
  readonly commit: string;
  readonly env: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make("git", ["merge-base", "--is-ancestor", input.commit, "HEAD"], {
      cwd: input.repoPath,
      env: childEnvironment(input.env),
      extendEnv: false,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
  return (yield* handle.exitCode) === 0;
}, Effect.scoped);

/** Starts the `install` helper detached; it waits on `pid` and swaps the bundle after the app quits. Resolves to an error message, or null. */
export function spawnInstallHelper(input: {
  readonly repoPath: string;
  readonly appPath: string;
  readonly pid: number;
  readonly targetBundlePath: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(
      "node",
      [
        SCRIPT,
        "install",
        "--app",
        input.appPath,
        "--pid",
        String(input.pid),
        "--target",
        input.targetBundlePath,
      ],
      {
        cwd: input.repoPath,
        env: childEnvironment(input.env),
        detached: true,
        stdio: "ignore",
      },
    );
    child.once("error", (error) => resolve(error.message));
    child.once("spawn", () => {
      child.unref();
      resolve(null);
    });
  });
}

/** `/X/T3 Code.app/Contents/MacOS/T3 Code` -> `/X/T3 Code.app`. */
export function bundlePathOfExecutable(execPath: string): string | null {
  const index = execPath.indexOf(".app/Contents/MacOS/");
  return index === -1 ? null : execPath.slice(0, index + ".app".length);
}
