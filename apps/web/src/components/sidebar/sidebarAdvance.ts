import { SIDEBAR_WORKING_DOCK_ATTRIBUTE, SIDEBAR_WORKING_ROWS_ATTRIBUTE } from "../Sidebar.logic";

const DURATION_MS = 320;
/** Wheel events closer together than this belong to one gesture, momentum included. */
const GESTURE_GAP_MS = 150;
/** Momentum only slows down, so a delta this many times the last one is a new push. */
const PUSH_RATIO = 1.5;
/** How much of the sidebar the section scrolled to gets. */
const REVEAL_SHARE = 1 / 3;

const SETTLED_HEADER = '[data-sidebar-section-header="settled"]';
const VIEWPORT = '[data-slot="scroll-area-viewport"]';
const animating = new WeakSet<Element>();

/** Where `item` ends in list flow. A stuck item's offsetTop says where it sticks instead. */
function flowEnd(item: HTMLElement) {
  const { position } = item.style;
  item.style.position = "relative";
  const end = item.offsetTop + item.offsetHeight;
  item.style.position = position;
  return end;
}

function scrollTo(viewport: Element, target: number) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    viewport.scrollTop = target;
    return;
  }
  const from = viewport.scrollTop;
  const startedAt = performance.now();
  animating.add(viewport);
  const step = (now: number) => {
    const progress = Math.max(0, Math.min(1, (now - startedAt) / DURATION_MS));
    viewport.scrollTop = from + (target - from) * (1 - (1 - progress) ** 3);
    if (progress < 1 && viewport.isConnected) requestAnimationFrame(step);
    else animating.delete(viewport);
  };
  requestAnimationFrame(step);
}

/** The scroll position where `item` stops being docked at the bottom edge. Null once it has. */
function readUndockTop(list: HTMLElement, viewport: Element, item: HTMLElement) {
  const listTop =
    list.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
  const top = listTop + flowEnd(item) - viewport.clientHeight;
  return top > viewport.scrollTop + 1 ? top : null;
}

function advanceFrom(viewport: Element, undockTop: number) {
  const furthest = viewport.scrollHeight - viewport.clientHeight;
  scrollTo(viewport, Math.min(furthest, undockTop + viewport.clientHeight * REVEAL_SHARE));
}

/** Brings Settled into view from its docked heading. False when the heading is not docked. */
export function advanceToSettled(list: HTMLElement | null) {
  const header = list?.querySelector<HTMLElement>(`:scope > ${SETTLED_HEADER}`);
  const viewport = list?.closest(VIEWPORT);
  if (!list || !header || !viewport) return false;
  const undockTop = readUndockTop(list, viewport, header);
  if (undockTop === null) return false;
  advanceFrom(viewport, undockTop);
  return true;
}

/**
 * Wheeling down over the docked Working section or Settled heading goes on to the section below
 * it, instead of through the rest of Active behind them.
 */
export function attachSidebarAdvance(list: HTMLElement) {
  const viewport = list.closest<HTMLElement>(VIEWPORT);
  if (!viewport) return;
  let lastWheelAt = Number.NEGATIVE_INFINITY;
  let lastDelta = 0;
  let scrolledRows = false;
  const onWheel = (event: WheelEvent) => {
    const pushed = event.deltaY > Math.max(4, lastDelta * PUSH_RATIO);
    if (pushed || event.timeStamp - lastWheelAt > GESTURE_GAP_MS) scrolledRows = false;
    lastWheelAt = event.timeStamp;
    lastDelta = event.deltaY;
    if (animating.has(viewport)) {
      event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.deltaY <= 0 || Math.abs(event.deltaX) > event.deltaY) return;
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>(
      `[${SIDEBAR_WORKING_DOCK_ATTRIBUTE}], ${SETTLED_HEADER}`,
    );
    if (!item || item.parentElement !== list) return;
    const rows = event.target.closest(`[${SIDEBAR_WORKING_ROWS_ATTRIBUTE}]`);
    if (rows && rows.scrollTop + rows.clientHeight < rows.scrollHeight - 1) {
      scrolledRows = true;
      return;
    }
    const hasRowsBelow = list.querySelector(
      ':scope > [data-sidebar-section="snoozed"], :scope > [data-sidebar-section="settled"]',
    );
    if (!hasRowsBelow) return;
    const undockTop = readUndockTop(list, viewport, item);
    if (undockTop === null) return;
    event.preventDefault();
    // The gesture that scrolled Working stops at its end; the next one moves on.
    if (!rows || !scrolledRows) advanceFrom(viewport, undockTop);
  };
  viewport.addEventListener("wheel", onWheel, { passive: false });
  return () => viewport.removeEventListener("wheel", onWheel);
}
