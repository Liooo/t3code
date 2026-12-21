#!/usr/bin/env node
// Fork updater pipeline: merge an upstream release tag, install, build the desktop app.
// stdout carries only JSON protocol lines; every subprocess writes to release/fork/<tag>.log.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error, effecttsgo/global-date -- standalone script with no Effect runtime.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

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

const scriptRepoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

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
  NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
  const logFd = NodeFS.openSync(logPath, "a");
  const ok = (command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env) => {
    NodeFS.writeSync(logFd, `\n$ ${command} ${args.join(" ")}\n`);
    const result = NodeChildProcess.spawnSync(command, args, {
      cwd,
      env,
      stdio: ["ignore", logFd, logFd],
    });
    if (result.error) {
      NodeFS.writeSync(logFd, `${result.error.message}\n`);
    }
    return result.status === 0;
  };
  const read = (args: readonly string[]) => {
    const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
    return { ok: result.status === 0, out: (result.stdout ?? "").trim() };
  };
  return { ok, read };
}

function findApp(dir: string, depth = 3): string | null {
  if (depth < 0 || !NodeFS.existsSync(dir)) {
    return null;
  }
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const full = NodePath.join(dir, entry.name);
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
  // Upstream tracks Rust stable; a toolchain pinned by mise or rustup overrides would be too old.
  if (
    !ok("rustup", ["toolchain", "install", "stable", "--profile", "minimal", "--no-self-update"])
  ) {
    throw new StepError("install", "rustup toolchain install stable failed");
  }
  const buildEnv = { ...process.env, RUSTUP_TOOLCHAIN: "stable" };

  emit({ type: "step", step: "build" });
  const envFile = NodePath.join(repo, ".env");
  if (!NodeFS.existsSync(envFile)) {
    NodeFS.copyFileSync(NodePath.join(repo, ".env.example"), envFile);
  }
  const outputDir = NodePath.join(repo, "release/fork", tag);
  // Upstream tags don't bump package.json, and HEAD is past the tag after a merge.
  const version = tag.replace(/^v/, "");
  const build = ["scripts/build-desktop-artifact.ts", "--platform", "mac", "--target", "dir"];
  const target = ["--arch", "arm64", "--build-version", version, "--output-dir", outputDir];
  if (!ok("node", [...build, ...target], buildEnv)) {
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

  const home = process.env.T3CODE_HOME ?? NodePath.join(NodeOS.homedir(), ".t3");
  NodeFS.mkdirSync(home, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(home, "fork.json"), `${JSON.stringify({ repoPath: repo })}\n`);
  emit({ type: "ready", tag, appPath });
}

function run(flags: ReadonlyMap<string, string>) {
  const tag = requireFlag(flags, "tag");
  const repo = NodePath.resolve(flags.get("repo") ?? process.cwd());
  const logPath = NodePath.join(repo, "release/fork", `${tag}.log`);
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
  const repo = NodePath.resolve(flags.get("repo") ?? process.cwd());
  const git = (args: string[]) => NodeChildProcess.spawnSync("git", args, { cwd: repo });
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
  const app = NodePath.resolve(requireFlag(flags, "app"));
  const pid = Number(requireFlag(flags, "pid"));
  const target = flags.get("target") ?? "/Applications/T3 Code (Beta).app";
  const repo = NodePath.resolve(flags.get("repo") ?? scriptRepoRoot);
  const { ok } = makeRunner(repo, NodePath.join(repo, "release/fork/install.log"));
  const previous = NodePath.join(repo, "release/fork/previous.app");

  const deadline = Date.now() + 60_000;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      return 1;
    }
    sleep(250);
  }

  NodeFS.rmSync(previous, { recursive: true, force: true });
  const hadTarget = NodeFS.existsSync(target);
  if (hadTarget && !ok("mv", [target, previous])) {
    return 1;
  }
  if (!ok("ditto", [app, target])) {
    NodeFS.rmSync(target, { recursive: true, force: true });
    if (hadTarget) {
      ok("mv", [previous, target]);
    }
    return 1;
  }
  // Each tag's build is ~550MB; the installed copy and previous.app are all a rollback needs.
  const builds = NodePath.join(repo, "release/fork");
  for (const entry of NodeFS.readdirSync(builds, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== "previous.app") {
      NodeFS.rmSync(NodePath.join(builds, entry.name), { recursive: true, force: true });
    }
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
