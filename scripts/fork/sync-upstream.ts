#!/usr/bin/env node
// Fork updater pipeline: merge an upstream release tag, install, build the desktop app.
// stdout carries only JSON protocol lines; every subprocess writes to release/fork/<tag>.log.
// @effect-diagnostics nodeBuiltinImport:off - standalone script with no Effect runtime.

import * as ChildProcess from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";

type Step = "fetch" | "merge" | "install" | "build";

type Message =
  | { readonly type: "step"; readonly step: Step }
  | {
      readonly type: "conflict";
      readonly tag: string;
      readonly repoPath: string;
      readonly files: readonly string[];
    }
  | { readonly type: "ready"; readonly tag: string; readonly appPath: string }
  | {
      readonly type: "error";
      readonly step: Step;
      readonly message: string;
      readonly logPath: string;
    };

const emit = (message: Message) => process.stdout.write(`${JSON.stringify(message)}\n`);

class ConflictError extends Error {
  readonly files: readonly string[];
  constructor(files: readonly string[]) {
    super("merge conflict");
    this.files = files;
  }
}

class StepError extends Error {
  readonly step: Step;
  constructor(step: Step, message: string) {
    super(message);
    this.step = step;
  }
}

const scriptRepoRoot = Path.resolve(Path.dirname(fileURLToPath(import.meta.url)), "../..");

function parseFlags(argv: readonly string[]) {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw new Error(`Bad arguments near "${key ?? ""}"`);
    }
    flags.set(key.slice(2), value);
  }
  return flags;
}

function requireFlag(flags: ReadonlyMap<string, string>, name: string) {
  const value = flags.get(name);
  if (!value) {
    throw new Error(`Missing --${name}`);
  }
  return value;
}

// `ok` runs a command with all output appended to the log file; `read` captures git output.
function makeRunner(cwd: string, logPath: string) {
  Fs.mkdirSync(Path.dirname(logPath), { recursive: true });
  const logFd = Fs.openSync(logPath, "a");
  const ok = (command: string, args: readonly string[]) => {
    Fs.writeSync(logFd, `\n$ ${command} ${args.join(" ")}\n`);
    const result = ChildProcess.spawnSync(command, args, {
      cwd,
      stdio: ["ignore", logFd, logFd],
    });
    if (result.error) {
      Fs.writeSync(logFd, `${result.error.message}\n`);
    }
    return result.status === 0;
  };
  const read = (args: readonly string[]) => {
    const result = ChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
    return { ok: result.status === 0, out: (result.stdout ?? "").trim() };
  };
  return { ok, read };
}

function findApp(dir: string, depth = 3): string | null {
  if (depth < 0 || !Fs.existsSync(dir)) {
    return null;
  }
  for (const entry of Fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const full = Path.join(dir, entry.name);
    if (entry.name.endsWith(".app")) {
      return full;
    }
    const nested = findApp(full, depth - 1);
    if (nested) {
      return nested;
    }
  }
  return null;
}

function runPipeline(tag: string, repo: string, logPath: string) {
  const { ok, read } = makeRunner(repo, logPath);
  const unmergedFiles = () =>
    read(["diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
  const hasMergeHead = () => read(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok;

  emit({ type: "step", step: "fetch" });
  if (!read(["remote"]).out.split("\n").includes("upstream")) {
    ok("git", ["remote", "add", "upstream", "https://github.com/pingdotgg/t3code.git"]);
  }
  if (!ok("git", ["fetch", "upstream", "--tags"])) {
    throw new StepError("fetch", "git fetch upstream --tags failed");
  }
  if (!read(["rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`]).ok) {
    throw new StepError("fetch", `Tag ${tag} not found after fetch`);
  }

  emit({ type: "step", step: "merge" });
  if (hasMergeHead()) {
    const files = unmergedFiles();
    if (files.length > 0) {
      throw new ConflictError(files);
    }
    if (!ok("git", ["commit", "--no-edit"])) {
      throw new StepError("merge", "git commit --no-edit failed");
    }
  } else if (!read(["merge-base", "--is-ancestor", tag, "HEAD"]).ok) {
    if (read(["status", "--porcelain"]).out !== "") {
      throw new StepError("merge", "Working tree has uncommitted changes");
    }
    if (!ok("git", ["merge", "--no-edit", tag])) {
      const files = hasMergeHead() ? unmergedFiles() : [];
      if (files.length > 0) {
        throw new ConflictError(files);
      }
      throw new StepError("merge", `git merge ${tag} failed`);
    }
  }

  emit({ type: "step", step: "install" });
  if (!ok("vp", ["i"])) {
    throw new StepError("install", "vp i failed");
  }

  emit({ type: "step", step: "build" });
  const envFile = Path.join(repo, ".env");
  if (!Fs.existsSync(envFile)) {
    Fs.copyFileSync(Path.join(repo, ".env.example"), envFile);
  }
  const outputDir = Path.join(repo, "release/fork", tag);
  const build = ["scripts/build-desktop-artifact.ts", "--platform", "mac", "--target", "dir"];
  if (!ok("node", [...build, "--arch", "arm64", "--output-dir", outputDir])) {
    throw new StepError("build", "build-desktop-artifact failed");
  }
  const appPath = findApp(outputDir);
  if (!appPath) {
    throw new StepError("build", `No .app found under ${outputDir}`);
  }
  const identity = process.env.T3CODE_FORK_SIGN_IDENTITY;
  if (identity && !ok("codesign", ["--force", "--deep", "--sign", identity, appPath])) {
    throw new StepError("build", "codesign failed");
  }

  const home = process.env.T3CODE_HOME ?? Path.join(Os.homedir(), ".t3");
  Fs.mkdirSync(home, { recursive: true });
  Fs.writeFileSync(Path.join(home, "fork.json"), `${JSON.stringify({ repoPath: repo })}\n`);
  emit({ type: "ready", tag, appPath });
}

function run(flags: ReadonlyMap<string, string>) {
  const tag = requireFlag(flags, "tag");
  const repo = Path.resolve(flags.get("repo") ?? process.cwd());
  const logPath = Path.join(repo, "release/fork", `${tag}.log`);
  try {
    runPipeline(tag, repo, logPath);
    return 0;
  } catch (error) {
    if (error instanceof ConflictError) {
      emit({ type: "conflict", tag, repoPath: repo, files: error.files });
      return 2;
    }
    const step = error instanceof StepError ? error.step : "merge";
    const message = error instanceof Error ? error.message : String(error);
    emit({ type: "error", step, message, logPath });
    return 1;
  }
}

function abort(flags: ReadonlyMap<string, string>) {
  const repo = Path.resolve(flags.get("repo") ?? process.cwd());
  const git = (args: string[]) => ChildProcess.spawnSync("git", args, { cwd: repo });
  if (git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status !== 0) {
    return 0;
  }
  return git(["merge", "--abort"]).status === 0 ? 0 : 1;
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

// Runs detached after the app quits: swap the bundle, keep the old one as the rollback.
function install(flags: ReadonlyMap<string, string>) {
  const app = Path.resolve(requireFlag(flags, "app"));
  const pid = Number(requireFlag(flags, "pid"));
  const target = flags.get("target") ?? "/Applications/T3 Code (Beta).app";
  const repo = Path.resolve(flags.get("repo") ?? scriptRepoRoot);
  const { ok } = makeRunner(repo, Path.join(repo, "release/fork/install.log"));
  const previous = Path.join(repo, "release/fork/previous.app");

  const deadline = Date.now() + 60_000;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      return 1;
    }
    sleep(250);
  }

  Fs.rmSync(previous, { recursive: true, force: true });
  const hadTarget = Fs.existsSync(target);
  if (hadTarget && !ok("mv", [target, previous])) {
    return 1;
  }
  if (!ok("ditto", [app, target])) {
    Fs.rmSync(target, { recursive: true, force: true });
    if (hadTarget) {
      ok("mv", [previous, target]);
    }
    return 1;
  }
  return ok("open", [target]) ? 0 : 1;
}

function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  try {
    const flags = parseFlags(rest);
    switch (subcommand) {
      case "run":
        return run(flags);
      case "abort":
        return abort(flags);
      case "install":
        return install(flags);
      default:
        throw new Error("Usage: sync-upstream.ts run|abort|install [--flag value]...");
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

process.exitCode = main();
