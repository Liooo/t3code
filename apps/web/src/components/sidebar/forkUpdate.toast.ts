import type { ForkUpdateBridge, ForkUpdateState } from "@t3tools/contracts/forkUpdate";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../ui/toast";

/** A build takes minutes, so the end of a run is announced even when the sidebar is out of view. */
export async function announceForkUpdateOutcome(
  state: ForkUpdateState,
  bridge: ForkUpdateBridge,
): Promise<void> {
  const m = await getMessages();
  switch (state._tag) {
    case "Conflicted":
      toastManager.add({
        type: "warning",
        title: m(msg`Merging ${{ tag: state.tag }} stopped on conflicts`),
        description: m(
          msg`Fix and commit in ${{ repoPath: state.repoPath }}, then press Continue.`,
        ),
        actionProps: {
          children: m(msg("Open repo")),
          onClick: () => void bridge.openRepo(),
        },
      });
      return;
    case "Ready": {
      const id = toastManager.add({
        type: "success",
        title: m(msg`${{ tag: state.tag }} is built and ready`),
        actionProps: {
          children: m(msg("Restart to apply")),
          onClick: () => {
            toastManager.close(id);
            void bridge.restart();
          },
        },
      });
      return;
    }
    case "Failed":
      toastManager.add({
        type: "error",
        title: m(msg`Updating to ${{ tag: state.tag }} failed`),
        description: state.message,
      });
      return;
    default:
      return;
  }
}
