import type { ForkUpdateBridge, ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import { useSyncExternalStore } from "react";

import { announceForkUpdateOutcome } from "../components/sidebar/forkUpdate.toast";

declare global {
  interface Window {
    /** Installed by the fork's desktop preload; absent in the browser and in upstream builds. */
    forkUpdateBridge?: ForkUpdateBridge;
  }
}

let snapshot: ForkUpdateState | null = null;
let stopListening: (() => void) | null = null;
const listeners = new Set<() => void>();

const emit = (state: ForkUpdateState) => {
  const previous = snapshot;
  snapshot = state;
  const bridge = window.forkUpdateBridge;
  if (previous?._tag === "Running" && state._tag !== "Running" && bridge) {
    void announceForkUpdateOutcome(state, bridge);
  }
  for (const listener of listeners) listener();
};

function subscribe(listener: () => void): () => void {
  const bridge = typeof window === "undefined" ? undefined : window.forkUpdateBridge;
  if (!bridge) return () => {};
  listeners.add(listener);
  if (stopListening === null) {
    stopListening = bridge.onState(emit);
    void bridge.getState().then(
      (state) => {
        // A pushed state is newer than this read.
        if (snapshot === null) emit(state);
      },
      () => undefined,
    );
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopListening?.();
    stopListening = null;
  };
}

/** `null` until the bridge answers, and always `null` where there is no fork bridge. */
export function useForkUpdateState(): ForkUpdateState | null {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => null,
  );
}
