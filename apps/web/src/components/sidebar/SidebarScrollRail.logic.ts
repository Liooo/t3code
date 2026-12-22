export interface SidebarScrollRailRow {
  readonly top: number;
  readonly height: number;
}

const BEAD = 3;
const BAR = 14;
const MAX_GAP = 9;
const MIN_GAP = 6;
/** Room kept clear between the rail and the section's edges. */
const INSET = 5;

/** How many rows lie above `y`, counting a row it crosses by the part above. */
function rowsAbove(rows: readonly SidebarScrollRailRow[], y: number) {
  let count = 0;
  for (const row of rows) {
    if (row.height <= 0) continue;
    count += Math.max(0, Math.min(1, (y - row.top) / row.height));
  }
  return count;
}

/**
 * Where the beads and the bar go, from the top of the visible window. The bar keeps one length and
 * shows only how far the section is scrolled. Null when every row fits or too little of the
 * section shows for a rail.
 */
export function layoutSidebarScrollRail(
  rows: readonly SidebarScrollRailRow[],
  window: { readonly start: number; readonly end: number },
) {
  const last = rows.at(-1);
  if (!last) return null;
  const end = Math.min(window.end, last.top + last.height);
  const room = end - window.start - 2 * INSET;
  const before = rowsAbove(rows, window.start);
  const through = rowsAbove(rows, end);
  if (room < 4 * MIN_GAP || through - before > rows.length - 0.02) return null;

  // A long section shares beads between threads instead of crowding them.
  const beads = Math.min(rows.length, Math.floor(room / MIN_GAP));
  const gap = Math.min(MAX_GAP, room / beads);
  const top = INSET + (room - beads * gap) / 2;
  // Beads are centred in their gaps, so the bar's ends line up with the first and last bead.
  const travel = beads * gap - (gap - BEAD) - BAR;
  const after = rows.length - through;
  const barTop = top + (gap - BEAD) / 2 + (before / (before + after)) * travel;
  return { beads, gap, top, barTop };
}
