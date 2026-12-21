import * as Schema from "effect/Schema";

export const ForkUpdateStep = Schema.Literals(["fetch", "merge", "install", "build"]);
export type ForkUpdateStep = typeof ForkUpdateStep.Type;

export const FORK_UPDATE_STEPS: ReadonlyArray<ForkUpdateStep> = [
  "fetch",
  "merge",
  "install",
  "build",
];

export const ForkUpdateState = Schema.Union([
  Schema.TaggedStruct("Unavailable", {}),
  Schema.TaggedStruct("Idle", {
    currentVersion: Schema.String,
    latestVersion: Schema.NullOr(Schema.String),
    checkedAt: Schema.NullOr(Schema.String),
    checking: Schema.Boolean,
    checkError: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("Available", {
    currentVersion: Schema.String,
    tag: Schema.String,
    releaseUrl: Schema.String,
  }),
  Schema.TaggedStruct("Running", { tag: Schema.String, step: ForkUpdateStep }),
  Schema.TaggedStruct("Conflicted", {
    tag: Schema.String,
    repoPath: Schema.String,
    /** What was being merged: the release tag, or `origin/fork`. */
    mergeRef: Schema.String,
    mergeCommit: Schema.String,
    files: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("Ready", { tag: Schema.String, appPath: Schema.String }),
  Schema.TaggedStruct("Failed", {
    tag: Schema.String,
    step: ForkUpdateStep,
    message: Schema.String,
    logPath: Schema.NullOr(Schema.String),
  }),
]);
export type ForkUpdateState = typeof ForkUpdateState.Type;

/** Exposed as `window.forkUpdateBridge`, separate from `DesktopBridge` so upstream's contract stays untouched. */
export interface ForkUpdateBridge {
  readonly getState: () => Promise<ForkUpdateState>;
  readonly onState: (listener: (state: ForkUpdateState) => void) => () => void;
  readonly check: () => Promise<ForkUpdateState>;
  readonly start: () => Promise<ForkUpdateState>;
  readonly abortMerge: () => Promise<ForkUpdateState>;
  readonly restart: () => Promise<void>;
}
