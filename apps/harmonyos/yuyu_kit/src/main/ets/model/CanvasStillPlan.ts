// Pure scheduling, live-WebView gating, still sizing, reconnect retry, and byte-budget eviction
// rules for interactive canvas stills (shared 1:1 with Android CanvasStillPlan.kt).

export const CANVAS_MAX_LIVE_FRAMES: number = 3;
export const CANVAS_CAPTURE_RANGE_SCREENS: number = 1.5;
export const CANVAS_LIVE_ZOOM_FACTOR: number = 1.5;
export const CANVAS_STILL_MAX_WIDTH_PX: number = 1200;
export const CANVAS_STILL_MAX_HEIGHT_PX: number = 3000;
export const CANVAS_STILL_MIN_EDGE_PX: number = 64;
export const CANVAS_STILL_MAX_BYTES: number = 32 * 1024 * 1024;

export interface CanvasFrameRect { index: number; x: number; y: number; width: number; height: number; eligible: boolean; }
export interface CanvasViewport { panX: number; panY: number; zoom: number; fitZoom: number; width: number; height: number; }
export interface CanvasStillSize { widthPx: number; heightPx: number; }
export interface CanvasStillByteEntry { index: number; bytes: number; }

export function isCanvasFrameVisible(f: CanvasFrameRect, vp: CanvasViewport): boolean { return isCanvasFrameInCaptureRange(f, vp, 0); }

export function isCanvasFrameInCaptureRange(f: CanvasFrameRect, vp: CanvasViewport, buf: number = CANVAS_CAPTURE_RANGE_SCREENS): boolean {
  if (vp.width <= 0 || vp.height <= 0 || vp.zoom <= 0) return false;
  const l = vp.panX + f.x * vp.zoom; const t = vp.panY + f.y * vp.zoom;
  const r = l + f.width * vp.zoom; const b = t + f.height * vp.zoom;
  return buf === 0
    ? (r > 0 && l < vp.width && b > 0 && t < vp.height)
    : (r >= -vp.width * buf && l <= vp.width * (1 + buf) && b >= -vp.height * buf && t <= vp.height * (1 + buf));
}

export function canvasFrameCenterDistSq(f: CanvasFrameRect, vp: CanvasViewport): number {
  const dx = vp.panX + (f.x + f.width / 2) * vp.zoom - vp.width / 2;
  const dy = vp.panY + (f.y + f.height / 2) * vp.zoom - vp.height / 2;
  return dx * dx + dy * dy;
}

export function selectNextCanvasCapture(
  frames: CanvasFrameRect[], vp: CanvasViewport, selectedIndex: number,
  capturedIndices: Set<number>, failedIndices: Set<number>, stoppedIndices: Set<number>, paused: boolean,
): number | null {
  if (paused || vp.width <= 0 || vp.height <= 0 || vp.zoom <= 0) return null;
  let bestIdx: number | null = null; let bestVis = false; let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]; const idx = f.index;
    if (!f.eligible || idx === selectedIndex || capturedIndices.has(idx) || failedIndices.has(idx) || stoppedIndices.has(idx) || !isCanvasFrameInCaptureRange(f, vp)) continue;
    const vis = isCanvasFrameVisible(f, vp); const dist = canvasFrameCenterDistSq(f, vp);
    if (bestIdx === null || (vis && !bestVis) || (vis === bestVis && (dist < bestDist || (dist === bestDist && idx < bestIdx)))) {
      bestIdx = idx; bestVis = vis; bestDist = dist;
    }
  }
  return bestIdx;
}

export function selectLiveCanvasFrames(
  frames: CanvasFrameRect[], vp: CanvasViewport, selectedIndex: number, capturingIndex: number | null,
  failedIndices: Set<number>, stoppedIndices: Set<number>, focused: boolean,
  background: boolean = false, lowMemory: boolean = false, maxLive: number = CANVAS_MAX_LIVE_FRAMES,
): number[] {
  if (focused) return [];
  const limit = Math.max(1, maxLive);
  const ok = (i: number): boolean => i >= 0 && i < frames.length && frames[i].eligible && !failedIndices.has(i) && !stoppedIndices.has(i);
  const live: number[] = [];
  if (ok(selectedIndex)) live.push(selectedIndex);
  if (!background && !lowMemory && capturingIndex !== null && capturingIndex !== selectedIndex && ok(capturingIndex) && live.length < limit) live.push(capturingIndex);
  if (!background && !lowMemory && vp.fitZoom > 0 && vp.zoom > vp.fitZoom * CANVAS_LIVE_ZOOM_FACTOR && live.length < limit) {
    const candidates: CanvasFrameRect[] = [];
    for (let i = 0; i < frames.length; i++) if (ok(frames[i].index) && !live.includes(frames[i].index) && isCanvasFrameVisible(frames[i], vp)) candidates.push(frames[i]);
    candidates.sort((a: CanvasFrameRect, b: CanvasFrameRect): number => (canvasFrameCenterDistSq(a, vp) - canvasFrameCenterDistSq(b, vp)) || (a.index - b.index));
    for (let i = 0; i < candidates.length && live.length < limit; i++) live.push(candidates[i].index);
  }
  return live;
}

export function selectCanvasStillsToEvict(
  frames: CanvasFrameRect[], vp: CanvasViewport, entries: CanvasStillByteEntry[],
  maxBytes: number = CANVAS_STILL_MAX_BYTES, lowMemory: boolean = false,
): number[] {
  const evict: number[] = []; const kept: CanvasStillByteEntry[] = []; let total = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]; const f = e.index >= 0 && e.index < frames.length ? frames[e.index] : undefined;
    if (f === undefined || (lowMemory && !isCanvasFrameVisible(f, vp))) evict.push(e.index);
    else { kept.push(e); total += Math.max(0, e.bytes); }
  }
  if (total > maxBytes) {
    const ordered = kept.slice().sort((a: CanvasStillByteEntry, b: CanvasStillByteEntry): number => {
      const v = (isCanvasFrameVisible(frames[a.index], vp) ? 1 : 0) - (isCanvasFrameVisible(frames[b.index], vp) ? 1 : 0);
      return v !== 0 ? v : ((canvasFrameCenterDistSq(frames[b.index], vp) - canvasFrameCenterDistSq(frames[a.index], vp)) || (b.index - a.index));
    });
    for (let i = 0; i < ordered.length && total > maxBytes; i++) { evict.push(ordered[i].index); total -= Math.max(0, ordered[i].bytes); }
  }
  return evict;
}

export function computeCanvasStillSize(
  pageWidth: number, pageHeight: number, fitScreenWidthLogical: number, density: number,
  maxWidthPx: number = CANVAS_STILL_MAX_WIDTH_PX, maxHeightPx: number = CANVAS_STILL_MAX_HEIGHT_PX,
): CanvasStillSize {
  const sw = Math.max(CANVAS_STILL_MIN_EDGE_PX, pageWidth); const sh = Math.max(CANVAS_STILL_MIN_EDGE_PX, pageHeight);
  let w = Math.min(maxWidthPx, Math.max(CANVAS_STILL_MIN_EDGE_PX, Math.round(Math.max(1, fitScreenWidthLogical) * Math.max(1, Math.min(4, density)) * 2)));
  let h = Math.max(CANVAS_STILL_MIN_EDGE_PX, Math.round(w * (sh / sw)));
  if (h > maxHeightPx) { w = Math.max(CANVAS_STILL_MIN_EDGE_PX, Math.round(w * (maxHeightPx / h))); h = maxHeightPx; }
  return { widthPx: w, heightPx: h };
}

export function planCanvasReconnectRetries(failedIndices: Set<number>, autoRetriedIndices: Set<number>): number[] {
  const retry: number[] = [];
  failedIndices.forEach((idx: number): void => { if (!autoRetriedIndices.has(idx)) retry.push(idx); });
  return retry.sort((a: number, b: number): number => a - b);
}
