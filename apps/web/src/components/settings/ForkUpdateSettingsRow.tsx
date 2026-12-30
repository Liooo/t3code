import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { T, useGT, useMessages } from "gt-react";

import { isElectron } from "../../env";
import { useForkUpdateState } from "../../state/forkUpdate";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

/** Self-built fork only: renders nothing without the fork preload bridge or a configured checkout. */
export function ForkUpdateSettingsRow() {
  const state = useForkUpdateState();
  const gt = useGT();
  const messages = useMessages();
  const bridge = typeof window === "undefined" ? undefined : window.forkUpdateBridge;
  if (!isElectron || !bridge || state === null || state._tag === "Unavailable") return null;

  const idle = state._tag === "Idle" ? state : null;
  const checking = idle?.checking === true;
  const canCheck = idle !== null || state._tag === "Available";
  const currentVersion =
    state._tag === "Idle" || state._tag === "Available" ? state.currentVersion : null;
  const description = (() => {
    switch (state._tag) {
      case "Idle":
        if (state.checkError) return gt`Could not check upstream: ${{ error: state.checkError }}`;
        if (!state.checkedAt) return gt`Compares this build with the latest upstream release.`;
        return gt`Up to date. Checked ${{ when: formatRelativeTimeLabel(state.checkedAt, messages) }}.`;
      case "Available":
        return gt`Upstream ${{ tag: state.tag }} is available.`;
      case "Running":
        return gt`Updating to ${{ tag: state.tag }}.`;
      case "Conflicted":
        return gt`Merging ${{ tag: state.tag }} stopped on conflicts.`;
      case "Ready":
        return gt`${{ tag: state.tag }} is built. Restart to apply it.`;
      case "Failed":
        return gt`Updating to ${{ tag: state.tag }} failed.`;
    }
  })();

  return (
    <SettingsRow
      title={
        currentVersion === null ? (
          <T>Upstream updates</T>
        ) : (
          gt`Upstream updates (${{ version: currentVersion }})`
        )
      }
      description={description}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={!canCheck || checking}
          onClick={() => void bridge.check()}
        >
          {checking ? gt`Checking…` : gt`Check upstream now`}
        </Button>
      }
    />
  );
}
