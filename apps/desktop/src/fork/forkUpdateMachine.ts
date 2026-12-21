import type { ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ForkUpdateStep } from "@t3tools/contracts/forkUpdate";

export const UPSTREAM_REPO = "pingdotgg/t3code";

export const releaseUrlOf = (tag: string) =>
  `https://github.com/${UPSTREAM_REPO}/releases/tag/${tag}`;

/** One JSON object per line on stdout of `scripts/fork/sync-upstream.ts run`. */
const ProtocolLine = Schema.Union([
  Schema.Struct({ type: Schema.Literal("step"), step: ForkUpdateStep }),
  Schema.Struct({
    type: Schema.Literal("conflict"),
    tag: Schema.String,
    repoPath: Schema.String,
    mergeRef: Schema.String,
    mergeCommit: Schema.String,
    files: Schema.Array(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("ready"), tag: Schema.String, appPath: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("error"),
    step: ForkUpdateStep,
    message: Schema.String,
    logPath: Schema.optional(Schema.String),
  }),
]);
export type ForkProtocolLine = typeof ProtocolLine.Type;

const decodeProtocolLine = Schema.decodeUnknownOption(Schema.fromJsonString(ProtocolLine));

export const parseProtocolLine = (line: string): Option.Option<ForkProtocolLine> =>
  decodeProtocolLine(line.trim());

export type ForkUpdateEvent =
  | { readonly type: "check-started" }
  | { readonly type: "check-succeeded"; readonly tag: string; readonly checkedAt: string }
  | { readonly type: "check-failed"; readonly message: string; readonly checkedAt: string }
  | { readonly type: "run-started"; readonly tag: string }
  | { readonly type: "protocol"; readonly line: ForkProtocolLine }
  /** The pipeline process ended; only matters when it never reported a terminal line. */
  | { readonly type: "process-exited"; readonly code: number | null }
  | { readonly type: "merge-aborted" }
  /** `fork.json` appeared after startup. */
  | { readonly type: "repo-found" }
  /** The detached installer could not be started. */
  | { readonly type: "install-failed"; readonly message: string };

const versionOfTag = (tag: string) => tag.replace(/^v/, "");

const idle = (
  currentVersion: string,
  fields: Partial<Extract<ForkUpdateState, { _tag: "Idle" }>> = {},
): ForkUpdateState => ({
  _tag: "Idle",
  currentVersion,
  latestVersion: null,
  checkedAt: null,
  checking: false,
  checkError: null,
  ...fields,
});

const available = (currentVersion: string, tag: string): ForkUpdateState => ({
  _tag: "Available",
  currentVersion,
  tag,
  releaseUrl: releaseUrlOf(tag),
});

/** `currentVersion` is `app.getVersion()`; the machine never reads anything else. */
export function reduceForkUpdateState(
  state: ForkUpdateState,
  event: ForkUpdateEvent,
  currentVersion: string,
): ForkUpdateState {
  switch (event.type) {
    case "check-started":
      return state._tag === "Idle" ? { ...state, checking: true, checkError: null } : state;
    case "check-succeeded": {
      if (state._tag !== "Idle" && state._tag !== "Available") return state;
      if (compareSemverVersions(versionOfTag(event.tag), currentVersion) > 0) {
        return available(currentVersion, event.tag);
      }
      return idle(currentVersion, {
        latestVersion: versionOfTag(event.tag),
        checkedAt: event.checkedAt,
      });
    }
    case "check-failed":
      return state._tag === "Idle"
        ? { ...state, checking: false, checkError: event.message, checkedAt: event.checkedAt }
        : state;
    case "run-started":
      return state._tag === "Available" || state._tag === "Failed" || state._tag === "Conflicted"
        ? { _tag: "Running", tag: event.tag, step: "fetch" }
        : state;
    case "protocol":
      return reduceProtocolLine(state, event.line);
    case "process-exited":
      // A pipeline that exits without `ready`, `conflict` or `error` is a crash.
      return state._tag === "Running"
        ? {
            _tag: "Failed",
            tag: state.tag,
            step: state.step,
            message: `The update process exited unexpectedly (code ${event.code ?? "unknown"}).`,
            logPath: null,
          }
        : state;
    case "merge-aborted":
      return state._tag === "Conflicted" ? available(currentVersion, state.tag) : state;
    case "repo-found":
      return state._tag === "Unavailable" ? idle(currentVersion) : state;
    case "install-failed":
      return state._tag === "Ready"
        ? {
            _tag: "Failed",
            tag: state.tag,
            step: "install",
            message: event.message,
            logPath: null,
          }
        : state;
  }
}

function reduceProtocolLine(state: ForkUpdateState, line: ForkProtocolLine): ForkUpdateState {
  if (state._tag !== "Running") return state;
  switch (line.type) {
    case "step":
      return { _tag: "Running", tag: state.tag, step: line.step };
    case "conflict":
      return {
        _tag: "Conflicted",
        tag: state.tag,
        repoPath: line.repoPath,
        mergeRef: line.mergeRef,
        mergeCommit: line.mergeCommit,
        files: line.files,
      };
    case "ready":
      return { _tag: "Ready", tag: state.tag, appPath: line.appPath };
    case "error":
      return {
        _tag: "Failed",
        tag: state.tag,
        step: line.step,
        message: line.message,
        logPath: line.logPath ?? null,
      };
  }
}
