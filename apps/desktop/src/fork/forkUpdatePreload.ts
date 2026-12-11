import type { ForkUpdateBridge, ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./forkUpdateChannels.ts";

/** Called once from preload.ts; the renderer reads it as `window.forkUpdateBridge`. */
export function exposeForkUpdateBridge(): void {
  const bridge: ForkUpdateBridge = {
    getState: () => ipcRenderer.invoke(Channels.FORK_UPDATE_GET_STATE_CHANNEL),
    onState: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: unknown) => {
        if (typeof state !== "object" || state === null) return;
        listener(state as ForkUpdateState);
      };
      ipcRenderer.on(Channels.FORK_UPDATE_STATE_CHANNEL, wrapped);
      return () => {
        ipcRenderer.removeListener(Channels.FORK_UPDATE_STATE_CHANNEL, wrapped);
      };
    },
    check: () => ipcRenderer.invoke(Channels.FORK_UPDATE_CHECK_CHANNEL),
    start: () => ipcRenderer.invoke(Channels.FORK_UPDATE_START_CHANNEL),
    abortMerge: () => ipcRenderer.invoke(Channels.FORK_UPDATE_ABORT_MERGE_CHANNEL),
    openRepo: () => ipcRenderer.invoke(Channels.FORK_UPDATE_OPEN_REPO_CHANNEL),
    restart: () => ipcRenderer.invoke(Channels.FORK_UPDATE_RESTART_CHANNEL),
  };
  contextBridge.exposeInMainWorld("forkUpdateBridge", bridge);
}
