import { ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ForkUpdate from "../../fork/ForkUpdate.ts";
import * as Channels from "../../fork/forkUpdateChannels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const stateMethod = (
  channel: string,
  name: string,
  pick: (service: ForkUpdate.ForkUpdate["Service"]) => Effect.Effect<ForkUpdateState>,
) =>
  DesktopIpc.makeIpcMethod({
    channel,
    payload: Schema.Void,
    result: ForkUpdateState,
    handler: Effect.fn(`desktop.ipc.forkUpdate.${name}`)(function* () {
      return yield* pick(yield* ForkUpdate.ForkUpdate);
    }),
  });

const voidMethod = (
  channel: string,
  name: string,
  pick: (service: ForkUpdate.ForkUpdate["Service"]) => Effect.Effect<void>,
) =>
  DesktopIpc.makeIpcMethod({
    channel,
    payload: Schema.Void,
    result: Schema.Void,
    handler: Effect.fn(`desktop.ipc.forkUpdate.${name}`)(function* () {
      yield* pick(yield* ForkUpdate.ForkUpdate);
    }),
  });

export const getState = stateMethod(
  Channels.FORK_UPDATE_GET_STATE_CHANNEL,
  "getState",
  (s) => s.state,
);
export const check = stateMethod(Channels.FORK_UPDATE_CHECK_CHANNEL, "check", (s) => s.check);
export const start = stateMethod(Channels.FORK_UPDATE_START_CHANNEL, "start", (s) => s.start);
export const abortMerge = stateMethod(
  Channels.FORK_UPDATE_ABORT_MERGE_CHANNEL,
  "abortMerge",
  (s) => s.abortMerge,
);
export const openRepo = voidMethod(
  Channels.FORK_UPDATE_OPEN_REPO_CHANNEL,
  "openRepo",
  (s) => s.openRepo,
);
export const restart = voidMethod(
  Channels.FORK_UPDATE_RESTART_CHANNEL,
  "restart",
  (s) => s.restart,
);

export const installForkUpdateIpc = Effect.fn("desktop.ipc.forkUpdate.install")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  for (const method of [getState, check, start, abortMerge, openRepo, restart]) {
    yield* ipc.handle(method);
  }
});

/** The service and its IPC handlers, so registering the fork updater is one layer. */
export const layer = Layer.effectDiscard(installForkUpdateIpc()).pipe(
  Layer.provideMerge(ForkUpdate.layerService),
);
