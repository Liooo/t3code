import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { SIDEBAR_WORKING_DOCK_ATTRIBUTE, SIDEBAR_WORKING_ROWS_ATTRIBUTE } from "../Sidebar.logic";
import { layoutSidebarScrollRail, type SidebarScrollRailRow } from "./SidebarScrollRail.logic";

type RailSection = "active" | "working" | "settled";

interface RailSource {
  readonly scroller: HTMLElement;
  /** The element whose children are the section's rows, and their offset parent. */
  readonly list: HTMLElement;
  /** The visible part of `list`, in its own coordinates. */
  readonly readWindow: () => { readonly start: number; readonly end: number };
}

function headingSource(rail: HTMLElement, section: RailSection): RailSource | null {
  const heading = rail.closest("li");
  const list = heading?.parentElement;
  const scroller = rail.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (!heading || !list || !scroller) return null;
  return {
    scroller,
    list,
    readWindow() {
      const origin = list.getBoundingClientRect().top;
      // Settled comes last, so only Active can run behind what is docked.
      const dock =
        section === "active"
          ? list.querySelector(
              `:scope > :is([${SIDEBAR_WORKING_DOCK_ATTRIBUTE}], [data-sidebar-section-header="settled"])`,
            )
          : null;
      const viewportEnd = scroller.getBoundingClientRect().bottom;
      return {
        start: heading.getBoundingClientRect().bottom - origin,
        end: Math.min(viewportEnd, dock?.getBoundingClientRect().top ?? viewportEnd) - origin,
      };
    },
  };
}

function workingSource(rail: HTMLElement): RailSource | null {
  const list = rail.parentElement?.querySelector<HTMLElement>(
    `[${SIDEBAR_WORKING_ROWS_ATTRIBUTE}]`,
  );
  if (!list) return null;
  return {
    scroller: list,
    list,
    readWindow: () => ({ start: list.scrollTop, end: list.scrollTop + list.clientHeight }),
  };
}

function attachRail(rail: HTMLElement, section: RailSection) {
  const source = section === "working" ? workingSource(rail) : headingSource(rail, section);
  if (!source) return;
  const { scroller, list, readWindow } = source;
  let rows: readonly SidebarScrollRailRow[] = [];

  // Runs on every scroll event, so it reads only the edges and reuses the measured rows.
  const paint = () => {
    const layout = layoutSidebarScrollRail(rows, readWindow());
    // Out of layout rather than transparent, or it adds scroll range below a short list.
    rail.hidden = !layout;
    if (!layout) return;
    rail.style.setProperty("--rail-top", `${layout.top}px`);
    rail.style.setProperty("--rail-gap", `${layout.gap}px`);
    rail.style.setProperty("--rail-height", `${layout.beads * layout.gap}px`);
    rail.style.setProperty("--rail-bar-top", `${layout.barTop}px`);
  };
  const measure = () => {
    rows = Array.from(
      list.querySelectorAll<HTMLElement>(`:scope > [data-sidebar-section="${section}"]`),
      (row) => ({ top: row.offsetTop, height: row.offsetHeight }),
    );
    paint();
  };

  measure();
  scroller.addEventListener("scroll", paint, { passive: true });
  const stopResize = observeResize([scroller, list], measure);
  // The Working list keeps its capped height when a row joins or leaves.
  const rowsObserver = new MutationObserver(measure);
  rowsObserver.observe(list, { childList: true });
  return () => {
    scroller.removeEventListener("scroll", paint);
    stopResize();
    rowsObserver.disconnect();
  };
}

const attach = {
  active: (rail: HTMLElement) => attachRail(rail, "active"),
  working: (rail: HTMLElement) => attachRail(rail, "working"),
  settled: (rail: HTMLElement) => attachRail(rail, "settled"),
} satisfies Record<RailSection, (rail: HTMLElement) => (() => void) | undefined>;

/**
 * A bead per thread in the sidebar's right gutter, with a bar for how far the section is scrolled.
 * Render it inside the section's heading, whose colour it takes, or beside the Working rows.
 */
export function SidebarScrollRail({ section }: { section: RailSection }) {
  return (
    <span
      aria-hidden
      hidden
      ref={attach[section]}
      data-sidebar-scroll-rail={section}
      className={cn(
        "pointer-events-none absolute -right-[5px] z-10 w-[3px]",
        section === "working" ? "top-0 text-info-foreground" : "top-full",
      )}
    >
      <span className="absolute top-(--rail-top) left-0 h-(--rail-height) sidebar-rail-beads w-full opacity-40" />
      <span className="absolute top-(--rail-bar-top) left-0 h-3.5 w-full rounded-full bg-current" />
    </span>
  );
}
