import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useRef } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useResizeDrag } from "~/hooks/useResizeDrag";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { SIDEBAR_WORKING_DOCK_ATTRIBUTE, SIDEBAR_WORKING_ROWS_ATTRIBUTE } from "../Sidebar.logic";
import { SidebarScrollRail } from "./SidebarScrollRail";

const HEIGHT_KEY = "t3code:sidebar:working-height";
// Two cards and the top of a third, so a longer section shows that it scrolls.
const DEFAULT_HEIGHT = 230;
const MIN_HEIGHT = 48;
const KEYBOARD_STEP = 24;
const DOCK_HEIGHT_VARIABLE = "--sidebar-working-dock-height";

/** How much taller the dock gets once a drag lifts its height limit. */
export function workingDockOverflow(list: HTMLElement | null): number {
  const rows = list?.querySelector(`[${SIDEBAR_WORKING_ROWS_ATTRIBUTE}]`);
  return rows ? rows.scrollHeight - rows.clientHeight : 0;
}

/** Tells the list how much of its bottom edge the dock covers, so a revealed row stops above it. */
function publishDockHeight(dock: HTMLLIElement) {
  const list = dock.parentElement;
  if (!list) return;
  const publish = () =>
    list.style.setProperty(DOCK_HEIGHT_VARIABLE, `${dock.getBoundingClientRect().height}px`);
  publish();
  const stop = observeResize(dock, publish);
  return () => {
    stop();
    list.style.removeProperty(DOCK_HEIGHT_VARIABLE);
  };
}

/**
 * The Working section. It sticks to the bottom of the sidebar while Active scrolls behind it, and
 * rests in its own place once the list reaches it.
 */
export function SidebarWorkingDock({
  header,
  docked,
  children,
}: {
  header: ReactNode;
  /** Off while sorting: drop targeting reads every row's rect in list flow. */
  docked: boolean;
  children: readonly ReactNode[];
}) {
  const gt = useGT();
  const [height, setHeight] = useLocalStorage(HEIGHT_KEY, DEFAULT_HEIGHT, Schema.Finite);
  const rowsRef = useRef<HTMLUListElement | null>(null);
  const hasRows = children.length > 0;

  const readBounds = (rows: HTMLElement) => ({
    min: MIN_HEIGHT,
    max: Math.max(MIN_HEIGHT, Math.min(rows.scrollHeight, window.innerHeight * 0.6)),
  });
  const {
    ref: resizeRef,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture,
  } = useResizeDrag<HTMLDivElement>(() => {
    const rows = rowsRef.current;
    if (!rows) return null;
    const previous = rows.style.maxHeight;
    return {
      width: rows.getBoundingClientRect().height,
      edge: "top",
      bounds: readBounds(rows),
      resize(next) {
        rows.style.maxHeight = `${next}px`;
        return next;
      },
      finish(next, moved) {
        if (moved) setHeight(Math.round(next));
      },
      cleanup() {
        rows.style.maxHeight = previous;
      },
    };
  });
  const resizeWithKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const rows = rowsRef.current;
    if (!rows || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = readBounds(rows);
    const next =
      rows.getBoundingClientRect().height + KEYBOARD_STEP * (event.key === "ArrowUp" ? 1 : -1);
    setHeight(Math.round(Math.max(bounds.min, Math.min(bounds.max, next))));
  };

  return (
    <li
      {...{ [SIDEBAR_WORKING_DOCK_ATTRIBUTE]: "" }}
      ref={publishDockHeight}
      className={cn(
        "relative mt-auto list-none",
        docked &&
          "sidebar-stuck-fade sticky bottom-(--sidebar-settled-dock-height,0px) z-11 bg-sidebar",
      )}
    >
      {docked && hasRows ? (
        <div
          ref={resizeRef}
          role="separator"
          aria-orientation="horizontal"
          aria-label={gt`Resize Working section`}
          aria-valuenow={height}
          aria-valuemin={MIN_HEIGHT}
          tabIndex={0}
          className="absolute inset-x-0 -top-1 z-20 h-2 cursor-row-resize touch-none outline-none after:absolute after:inset-x-1 after:top-1/2 after:h-px after:bg-sidebar-border hover:after:h-0.5 hover:after:bg-ring focus-visible:after:h-0.5 focus-visible:after:bg-ring"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onLostPointerCapture}
          onDoubleClick={() => setHeight(DEFAULT_HEIGHT)}
          onKeyDown={resizeWithKeys}
        />
      ) : null}
      <ul role="presentation" className="flex flex-col gap-px">
        {header}
        {hasRows ? (
          <li className="relative list-none">
            <ul
              {...{ [SIDEBAR_WORKING_ROWS_ATTRIBUTE]: "" }}
              ref={rowsRef}
              role="presentation"
              className={cn(
                "relative flex flex-col gap-px *:shrink-0",
                docked && "sidebar-scroller-fade overflow-y-auto [scrollbar-width:none]",
              )}
              style={
                {
                  // Rows in here are not behind the dock.
                  [DOCK_HEIGHT_VARIABLE]: "0px",
                  "--sidebar-settled-dock-height": "0px",
                  maxHeight: docked ? `min(${height}px, 60vh)` : undefined,
                } as CSSProperties
              }
            >
              {children}
            </ul>
            {docked ? <SidebarScrollRail section="working" /> : null}
          </li>
        ) : null}
      </ul>
    </li>
  );
}
