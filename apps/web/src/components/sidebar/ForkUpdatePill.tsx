import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  FORK_UPDATE_STEPS,
  type ForkUpdateState,
  type ForkUpdateStep,
} from "@t3tools/contracts/forkUpdate";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleIcon,
  DownloadIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  RotateCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useForkUpdateState } from "../../state/forkUpdate";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarMenuItem } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { useForkConflictFix } from "./useForkConflictFix";

const STEP_LABELS = {
  fetch: msg("Fetch upstream and your fork"),
  merge: msg("Merge and push to your fork"),
  install: msg("Install dependencies"),
  build: msg("Build the app"),
} satisfies Record<ForkUpdateStep, string>;

type ActiveForkUpdateState = Exclude<ForkUpdateState, { _tag: "Unavailable" | "Idle" }>;

/** The fork's update entry; everything it does not own falls through to upstream's pill. */
export function ForkUpdatePill() {
  const state = useForkUpdateState();
  const bridge = window.forkUpdateBridge;
  if (!isElectron || !bridge || state === null || state._tag === "Unavailable") {
    return <SidebarUpdatePill />;
  }
  if (state._tag === "Idle") {
    const checkApp = () =>
      bridge.check().then((next) => (next._tag === "Idle" ? next.checkError : null));
    return <SidebarUpdatePill checkApp={checkApp} />;
  }
  return <ForkUpdateCapsule state={state} />;
}

// The sidebar footer leaves the label about 64px, so it stays one word; the tag is in the popover.
function describe(state: ActiveForkUpdateState, gt: ReturnType<typeof useGT>) {
  switch (state._tag) {
    case "Available":
      return {
        label: gt`Update`,
        description: gt`Update to ${{ tag: state.tag }}`,
        icon: <DownloadIcon />,
      };
    case "Running":
      return {
        label: gt`Updating`,
        description: gt`Updating to ${{ tag: state.tag }}`,
        icon: <RefreshCwIcon />,
      };
    case "Conflicted":
      return {
        label: gt`Conflict`,
        description: gt`Merging ${{ ref: state.mergeRef }} stopped on conflicts`,
        icon: <TriangleAlertIcon />,
        tone: "warning" as const,
      };
    case "Ready":
      return {
        label: gt`Restart`,
        description: gt`Restart to apply ${{ tag: state.tag }}`,
        icon: <RotateCwIcon />,
      };
    case "Failed":
      return {
        label: gt`Failed`,
        description: gt`Updating to ${{ tag: state.tag }} failed`,
        icon: <CircleAlertIcon />,
        tone: "failed" as const,
      };
  }
}

function ForkUpdateCapsule({ state }: { readonly state: ActiveForkUpdateState }) {
  const gt = useGT();
  const view = describe(state, gt);
  const bridge = window.forkUpdateBridge;
  const [open, setOpen] = useState(false);
  return (
    <SidebarMenuItem className="@container/sidebar-update ml-auto flex min-w-8 flex-1">
      <Popover open={open} onOpenChange={setOpen}>
        <div
          className={cn(
            "relative ml-auto flex h-8 w-8 shrink-0 items-center justify-end rounded-full bg-sidebar-control-surface text-sidebar-foreground transition-[width] duration-200 ease-out motion-reduce:transition-none @min-[5rem]/sidebar-update:w-full",
            view.tone === "warning" && "ring-1 ring-warning/40 ring-inset",
            view.tone === "failed" && "ring-1 ring-destructive/40 ring-inset",
          )}
        >
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={view.description}
                className="absolute inset-0 cursor-pointer rounded-full outline-hidden ring-ring hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset"
              />
            }
          />
          <span className="pointer-events-none relative hidden min-w-0 flex-1 truncate pl-3 text-xs @min-[5rem]/sidebar-update:block">
            {view.label}
          </span>
          <span className="pointer-events-none relative grid size-8 shrink-0 place-items-center [&>svg]:size-4">
            {view.icon}
          </span>
        </div>
        <PopoverPopup side="top" align="end" padding="compact" width="sm">
          {bridge ? (
            <ForkUpdateDetails state={state} bridge={bridge} onLeave={() => setOpen(false)} />
          ) : null}
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

function ForkUpdateDetails({
  state,
  bridge,
  onLeave,
}: {
  readonly state: ActiveForkUpdateState;
  readonly bridge: NonNullable<Window["forkUpdateBridge"]>;
  readonly onLeave: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [pending, setPending] = useState(false);
  const fixConflicts = useForkConflictFix();

  const act = (action: () => Promise<unknown>) => {
    setPending(true);
    action()
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update the app`,
            description: thrownErrorMessage(error, messages) ?? gt`An unexpected error occurred.`,
          }),
        );
      })
      .finally(() => setPending(false));
  };

  let body: ReactNode;
  switch (state._tag) {
    case "Available":
      body = (
        <>
          <div className="flex items-center justify-between gap-3">
            <span>
              <T>
                Upstream <Var>{state.tag}</Var>
              </T>
            </span>
            <span className="text-muted-foreground tabular-nums">{state.currentVersion}</span>
          </div>
          <a
            className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            href={state.releaseUrl}
            onClick={(event) => {
              event.preventDefault();
              void openDesktopUpdateReleaseNotes(window.desktopBridge, state.releaseUrl);
            }}
          >
            <T>Release notes</T>
            <ExternalLinkIcon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
          </a>
          <div className="flex justify-end">
            <Button size="xs" disabled={pending} onClick={() => act(bridge.start)}>
              <T>Update</T>
            </Button>
          </div>
        </>
      );
      break;
    case "Running": {
      const current = FORK_UPDATE_STEPS.indexOf(state.step);
      body = (
        <>
          <div className="text-muted-foreground">
            <T>
              Merging upstream <Var>{state.tag}</Var> into your fork.
            </T>
          </div>
          <ol className="flex flex-col gap-1">
            {FORK_UPDATE_STEPS.map((step, index) => (
              <li
                key={step}
                className={cn(
                  "flex items-center gap-2",
                  index > current && "text-muted-foreground",
                  index === current && "font-medium",
                )}
              >
                {index < current ? (
                  <CheckIcon aria-hidden className="size-3.5" />
                ) : (
                  <CircleIcon aria-hidden className="size-3.5" />
                )}
                {messages(STEP_LABELS[step])}
              </li>
            ))}
          </ol>
        </>
      );
      break;
    }
    case "Conflicted":
      body = (
        <>
          <div>
            <T>
              Merging <Var>{state.mergeRef}</Var> stopped on conflicts in:
            </T>
          </div>
          <ul className="max-h-40 overflow-auto font-mono text-2xs text-muted-foreground">
            {state.files.map((file) => (
              <li key={file} className="break-all">
                {file}
              </li>
            ))}
          </ul>
          <div className="break-words text-muted-foreground">
            <T>The update continues by itself once the merge is committed.</T>
          </div>
          <div className="flex justify-end gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => act(bridge.abortMerge)}
            >
              <T>Abort merge</T>
            </Button>
            <Button
              size="xs"
              disabled={pending}
              onClick={() => act(() => fixConflicts(state).then(onLeave))}
            >
              <T>Fix with agent</T>
            </Button>
          </div>
        </>
      );
      break;
    case "Ready":
      body = (
        <>
          <div>
            <T>
              <Var>{state.tag}</Var> is built and ready.
            </T>
          </div>
          <div className="flex justify-end">
            <Button size="xs" disabled={pending} onClick={() => act(bridge.restart)}>
              <T>Restart to apply</T>
            </Button>
          </div>
        </>
      );
      break;
    case "Failed":
      body = (
        <>
          <div className="text-destructive">
            {gt`Updating to ${{ tag: state.tag }} failed at: ${{ step: messages(STEP_LABELS[state.step]) }}`}
          </div>
          <div className="break-words text-muted-foreground">{state.message}</div>
          {state.logPath === null ? null : (
            <div className="break-all font-mono text-2xs text-muted-foreground">
              {state.logPath}
            </div>
          )}
          <div className="flex justify-end">
            <Button size="xs" disabled={pending} onClick={() => act(bridge.start)}>
              <T>Retry</T>
            </Button>
          </div>
        </>
      );
      break;
  }

  return <div className="flex flex-col gap-2 text-xs">{body}</div>;
}
