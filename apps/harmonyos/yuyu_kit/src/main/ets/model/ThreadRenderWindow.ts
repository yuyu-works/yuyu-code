// Pure calculation for progressive bottom-up thread rendering in SessionDetailPage.
// Renders the tail rows first (at least 40 rows or two viewports) and expands upward
// in 40-row batches on scroll or before any jump target, keeping the tail always in range.

export const THREAD_WINDOW_INITIAL_ROWS: number = 40;
export const THREAD_WINDOW_STEP_ROWS: number = 40;
export const THREAD_WINDOW_TARGET_PADDING: number = 4;

/** Keep at most 4 recent Fling frames (~64 ms at 60 Hz) when estimating pre-prepend fling speed. */
export const FLING_SAMPLE_WINDOW: number = 4;
/** Maximum gap (ms) between consecutive fling frames or before anchor capture before treating the fling as stopped. */
export const FLING_SAMPLE_MAX_GAP_MS: number = 120;
/**
 * Minimum upward fling speed (vp/s) worth continuing after a prepend scrollTo.
 * Below 120 vp/s (~2 vp/frame at 60 Hz), ArkUI's deceleration curve is already in its natural stop tail;
 * re-injecting a smaller fling would feel like an artificial nudge instead of smooth momentum.
 */
export const FLING_MIN_VELOCITY_VP_S: number = 120;
/** Safety upper clamp (vp/s) against timestamp quantization spikes. */
export const FLING_MAX_VELOCITY_VP_S: number = 12000;
/** Initial poll delay (ms) to check if prepend layout already reported its height. */
export const PREPEND_ANCHOR_POLL_MS: number = 64;
/** Maximum wait ceiling (ms) to keep a prepend anchor alive while waiting for slow layout to finish. */
export const PREPEND_ANCHOR_MAX_WAIT_MS: number = 1000;

export interface FlingScrollSample {
  /** Vertical scroll delta from Scroll.onDidScroll (negative when scrolling toward the top). */
  deltaYVp: number;
  /** Timestamp in milliseconds when the frame sample was recorded. */
  atMs: number;
}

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

/**
 * Computes the upward inertial fling velocity (vp/s, positive = toward top, matching ArkUI
 * Scroller.fling) to resume immediately after a prepend scrollTo, from recent ScrollState.Fling
 * frame samples captured BEFORE layout pauses.
 *
 * Returns 0 when fewer than 2 contiguous upward samples exist, when the fling reversed or paused
 * for longer than FLING_SAMPLE_MAX_GAP_MS, or when the speed is below FLING_MIN_VELOCITY_VP_S.
 */
export function flingVelocityAfterPrepend(samples: FlingScrollSample[], nowMs?: number): number {
  if (samples.length < 2) return 0;
  const lastIdx = samples.length - 1;
  const last = samples[lastIdx];
  if (!Number.isFinite(last.deltaYVp) || !Number.isFinite(last.atMs)) return 0;
  // Scroll.onDidScroll reports negative y when moving toward the top; >= 0 means stopped or downward.
  if (last.deltaYVp >= 0) return 0;
  if (nowMs !== undefined) {
    if (!Number.isFinite(nowMs) || nowMs < last.atMs || nowMs - last.atMs > FLING_SAMPLE_MAX_GAP_MS) {
      return 0;
    }
  }

  // Walk backward through at most FLING_SAMPLE_WINDOW contiguous upward frames,
  // stopping before any pause/layout-stall gap or non-upward sample.
  const floorIdx = Math.max(0, lastIdx - FLING_SAMPLE_WINDOW + 1);
  let startIdx = lastIdx;
  for (let i = lastIdx - 1; i >= floorIdx; i--) {
    const prev = samples[i];
    const curr = samples[i + 1];
    if (!Number.isFinite(prev.deltaYVp) || !Number.isFinite(prev.atMs)) break;
    if (prev.deltaYVp >= 0) break;
    const gap = curr.atMs - prev.atMs;
    if (gap < 0 || gap > FLING_SAMPLE_MAX_GAP_MS) break;
    startIdx = i;
  }

  if (lastIdx - startIdx < 1) return 0;
  const totalDurationMs = samples[lastIdx].atMs - samples[startIdx].atMs;
  if (totalDurationMs <= 0) return 0;

  // Displacement during [samples[startIdx].atMs, samples[lastIdx].atMs] is the sum of
  // frame deltas strictly after startIdx (startIdx.deltaYVp occurred before startIdx.atMs).
  let totalDeltaY = 0;
  for (let i = startIdx + 1; i <= lastIdx; i++) {
    totalDeltaY += samples[i].deltaYVp;
  }
  if (totalDeltaY >= 0) return 0;

  // Invert sign: negative didScroll delta (toward top) -> positive Scroller.fling velocity (toward top).
  const velocity = (-totalDeltaY * 1000) / totalDurationMs;
  if (!Number.isFinite(velocity) || velocity < FLING_MIN_VELOCITY_VP_S) return 0;
  return Math.min(velocity, FLING_MAX_VELOCITY_VP_S);
}
