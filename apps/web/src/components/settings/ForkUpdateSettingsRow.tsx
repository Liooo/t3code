import { T, useGT, useMessages } from "gt-react";

import { isElectron } from "../../env";
import { useForkUpdateState } from "../../state/forkUpdate";
import { formatRelativeTimeLabel } from "../../timestampFormat";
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
    if (idle?.checkError) return gt`Could not check upstream: ${{ error: idle.checkError }}`;
    if (state._tag === "Available") return gt`Upstream ${{ tag: state.tag }} is available.`;
    if (idle?.checkedAt) {
      return gt`Up to date. Checked ${{ when: formatRelativeTimeLabel(idle.checkedAt, undefined, messages) }}.`;
    }
    return currentVersion === null
      ? gt`An update is in progress.`
      : gt`Compares this build with the latest upstream release.`;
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
