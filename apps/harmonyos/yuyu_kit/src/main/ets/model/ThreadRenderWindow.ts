// Pure calculation for progressive bottom-up thread rendering in SessionDetailPage.
// Renders the tail rows first (at least 40 rows or two viewports) and expands upward
// in 40-row batches on scroll or before any jump target, keeping the tail always in range.

export const THREAD_WINDOW_INITIAL_ROWS: number = 40;
export const THREAD_WINDOW_STEP_ROWS: number = 40;
export const THREAD_WINDOW_TARGET_PADDING: number = 4;

export interface ThreadWindowRange {
  /** Inclusive start row index in [0, totalRows]. */
  start: number;
  /** Exclusive end row index, always equal to totalRows. */
  end: number;
}

export interface ThreadWindowInput {
  /** Total rows in the full conversation. */
  totalRows: number;
  /** Current rendered start index, or undefined / < 0 on first open. */
  currentStart: number | undefined;
  /** Current vertical scroll offset from the top of the rendered slice, in vp. */
  scrollOffsetVp: number;
  /** Viewport height in vp (<= 0 when not measured yet). */
  viewportHeightVp: number;
  /** Measured height of the currently rendered content in vp (<= 0 when not measured yet). */
  contentHeightVp?: number;
  /** Row index that must be rendered before jumping/restoring, or undefined / < 0 if none. */
  targetIndex?: number;
  /** Rows prepended at index 0 by loadOlder since currentStart was recorded. */
  prependedRows?: number;
  /** Explicit request to reveal one more batch of older local rows. */
  expandStep?: boolean;
  /** Whether scrollOffsetVp < viewportHeightVp may expand upward (false while following bottom). */
  allowNearTopExpand?: boolean;
  /** Minimum initial rows to render from the tail (default 40). */
  initialRows?: number;
  /** Batch size when expanding upward (default 40). */
  stepRows?: number;
}

export function computeThreadWindow(input: ThreadWindowInput): ThreadWindowRange {
  const end = Math.max(0, Math.floor(input.totalRows));
  if (end === 0) {
    return { start: 0, end: 0 };
  }
  const initial = Math.max(1, Math.floor(input.initialRows ?? THREAD_WINDOW_INITIAL_ROWS));
  const step = Math.max(1, Math.floor(input.stepRows ?? THREAD_WINDOW_STEP_ROWS));
  const prepended = Math.max(0, Math.floor(input.prependedRows ?? 0));

  let start: number;
  if (input.currentStart === undefined || input.currentStart < 0) {
    start = Math.max(0, end - initial);
  } else {
    const prev = Math.floor(input.currentStart);
    if (prepended > 0) {
      // If the user had already reached index 0, show newly prepended history at index 0.
      // Otherwise shift the rendered boundary so the already-rendered rows stay identical.
      start = prev === 0 ? 0 : Math.min(end, prev + prepended);
    } else {
      start = Math.min(prev, Math.max(0, end - 1));
      if (start > Math.max(0, end - initial) && end <= prev) {
        start = Math.max(0, end - initial);
      }
    }
  }

  // Ensure a requested jump/restore target row is always inside the rendered range.
  if (input.targetIndex !== undefined && input.targetIndex >= 0 && input.targetIndex < end) {
    const target = Math.floor(input.targetIndex);
    if (target < start) {
      start = Math.max(0, target - THREAD_WINDOW_TARGET_PADDING);
    }
  }

  const viewport = Number.isFinite(input.viewportHeightVp) ? input.viewportHeightVp : 0;
  const content = input.contentHeightVp !== undefined && Number.isFinite(input.contentHeightVp)
    ? input.contentHeightVp
    : 0;
  const scrollY = Number.isFinite(input.scrollOffsetVp) ? input.scrollOffsetVp : 0;
  const allowNearTop = input.allowNearTopExpand !== false;

  const needsTwoViewports = start > 0 && viewport > 0 && content > 0 && content < viewport * 2;
  const nearTop = start > 0 && allowNearTop && viewport > 0 && scrollY < viewport;
  const explicitStep = start > 0 && input.expandStep === true;

  if (needsTwoViewports || nearTop || explicitStep) {
    start = Math.max(0, start - step);
  }

  return { start: Math.max(0, Math.min(start, end - 1)), end };
}

/**
 * Shared scroll-preservation math used by both upward window expansion and network loadOlder:
 * shifting scrollY by the newly prepended height delta keeps the row in view stationary.
 */
export function preservedOffsetAfterPrepend(
  anchorOffsetVp: number,
  anchorContentHeightVp: number,
  nextContentHeightVp: number,
): number {
  const delta = nextContentHeightVp - anchorContentHeightVp;
  return Math.max(0, anchorOffsetVp + (delta > 0 ? delta : 0));
}
