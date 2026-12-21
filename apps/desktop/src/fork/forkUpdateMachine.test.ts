import type { ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  type ForkUpdateEvent,
  parseProtocolLine,
  reduceForkUpdateState,
  releaseUrlOf,
} from "./forkUpdateMachine.ts";

const CURRENT = "0.1.15";
const idle: ForkUpdateState = {
  _tag: "Idle",
  currentVersion: CURRENT,
  latestVersion: null,
  checkedAt: null,
  checking: false,
  checkError: null,
};
const running: ForkUpdateState = { _tag: "Running", tag: "v0.1.16", step: "fetch" };

const run = (events: ReadonlyArray<ForkUpdateEvent>, from: ForkUpdateState = idle) =>
  events.reduce((state, event) => reduceForkUpdateState(state, event, CURRENT), from);

describe("reduceForkUpdateState", () => {
  it("offers only a strictly newer tag, and never replaces a run in progress", () => {
    const checked = (tag: string, from: ForkUpdateState) =>
      run([{ type: "check-succeeded", tag, checkedAt: "t" }], from);
    expect(checked("v0.1.16", idle)).toEqual({
      _tag: "Available",
      currentVersion: CURRENT,
      tag: "v0.1.16",
      releaseUrl: releaseUrlOf("v0.1.16"),
    });
    expect(checked("v0.1.15", idle)).toMatchObject({ _tag: "Idle", latestVersion: "0.1.15" });
    expect(checked("v0.1.16", running)).toBe(running);
  });

  it("walks a clean run to Ready", () => {
    const available: ForkUpdateState = {
      _tag: "Available",
      currentVersion: CURRENT,
      tag: "v0.1.16",
      releaseUrl: releaseUrlOf("v0.1.16"),
    };
    expect(
      run(
        [
          { type: "run-started", tag: "v0.1.16" },
          { type: "protocol", line: { type: "step", step: "build" } },
          { type: "protocol", line: { type: "ready", tag: "v0.1.16", appPath: "/x/T3.app" } },
          { type: "process-exited", code: 0 },
        ],
        available,
      ),
    ).toEqual({ _tag: "Ready", tag: "v0.1.16", appPath: "/x/T3.app" });
  });

  it("stops at a conflict, resumes once the merge is committed, and returns to Available on abort", () => {
    const conflicted = run(
      [
        {
          type: "protocol",
          line: {
            type: "conflict",
            tag: "v0.1.16",
            repoPath: "/r",
            mergeRef: "origin/fork",
            mergeCommit: "c1",
            files: ["a"],
          },
        },
      ],
      running,
    );
    expect(conflicted).toEqual({
      _tag: "Conflicted",
      tag: "v0.1.16",
      repoPath: "/r",
      mergeRef: "origin/fork",
      mergeCommit: "c1",
      files: ["a"],
    });
    expect(run([{ type: "process-exited", code: 2 }], conflicted)).toBe(conflicted);
    expect(run([{ type: "run-started", tag: "v0.1.16" }], conflicted)).toEqual(running);
    expect(run([{ type: "merge-aborted" }], conflicted)).toMatchObject({
      _tag: "Available",
      tag: "v0.1.16",
    });
  });

  it("fails with the step and log path, and treats a silent exit as a failure", () => {
    expect(
      run(
        [
          {
            type: "protocol",
            line: { type: "error", step: "merge", message: "dirty", logPath: "/l" },
          },
        ],
        running,
      ),
    ).toEqual({ _tag: "Failed", tag: "v0.1.16", step: "merge", message: "dirty", logPath: "/l" });
    expect(run([{ type: "process-exited", code: 137 }], running)).toMatchObject({
      _tag: "Failed",
      step: "fetch",
      logPath: null,
    });
  });
});

describe("parseProtocolLine", () => {
  it("decodes the protocol lines and rejects anything else", () => {
    expect(
      Option.getOrNull(
        parseProtocolLine(
          '{"type":"conflict","tag":"v1","repoPath":"/r","mergeRef":"v1","mergeCommit":"c1","files":["a","b"]}',
        ),
      ),
    ).toEqual({
      type: "conflict",
      tag: "v1",
      repoPath: "/r",
      mergeRef: "v1",
      mergeCommit: "c1",
      files: ["a", "b"],
    });
    expect(Option.isNone(parseProtocolLine("added 3 packages"))).toBe(true);
    expect(Option.isNone(parseProtocolLine('{"type":"step","step":"deploy"}'))).toBe(true);
  });
});
