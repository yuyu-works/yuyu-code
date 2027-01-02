export const CANVAS_MAX_LIVE_FRAMES = 3;
export const CANVAS_MAX_AUTO_OPENS = 3;
export const CANVAS_LOW_MEMORY_PAUSE_MS = 10_000;
export const CANVAS_STILL_MAX_WIDTH_PX = 1200;
export const CANVAS_STILL_MAX_HEIGHT_PX = 3000;
export const CANVAS_STILL_MAX_RAW_BYTES = CANVAS_STILL_MAX_WIDTH_PX * CANVAS_STILL_MAX_HEIGHT_PX * 4;
export const CANVAS_STILL_RELEASE_DELAY_MS = 200;

export interface CanvasFrameRect {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  eligible: boolean;
}

export interface CanvasViewport {
  panX: number;
  panY: number;
  zoom: number;
  fitZoom: number;
  width: number;
  height: number;
}

export interface CanvasStillSize {
  widthPx: number;
  heightPx: number;
}

export interface CanvasStillEntry {
  index: number;
  widthPx: number;
  heightPx: number;
  bytes: number;
  shrunk?: boolean;
  shrinking?: boolean;
}

export interface CanvasStillShrink {
  index: number;
  widthPx: number;
  heightPx: number;
}

export interface CanvasStillTrimPlan {
  shrink: CanvasStillShrink[];
  evict: number[];
}

export function isCanvasGenerationCurrent(expectedGen: number, currentGen: number): boolean {
  return expectedGen === currentGen;
}

export function buildCanvasContentSignature(
  hostId: string,
  artifactId: string,
  sourceHostId: string,
  version: number,
  filesKey: string,
  htmlLength: number,
): string {
  return `${hostId}|${artifactId}|${sourceHostId}|${version}|${filesKey}|${htmlLength}`;
}

export function clampAutoOpenCountForRetry(
  current: number,
  maxAutoOpens: number = CANVAS_MAX_AUTO_OPENS,
): number {
  return Math.min(Math.max(0, current), Math.max(0, maxAutoOpens - 1));
}

export function clampCanvasPageIndex(index: number, pageCount: number): number {
  if (pageCount <= 0) return 0;
  return Math.max(0, Math.min(pageCount - 1, index));
}

export function isCanvasFrameVisible(f: CanvasFrameRect, vp: CanvasViewport): boolean {
  return isCanvasFrameInCaptureRange(f, vp, 0);
}

export function canvasLowMemoryPauseUntil(
  nowMs: number,
  pauseMs: number = CANVAS_LOW_MEMORY_PAUSE_MS,
): number {
  return nowMs + Math.max(0, pauseMs);
}

export function isCanvasLowMemoryPaused(pauseUntilMs: number, nowMs: number): boolean {
  return pauseUntilMs > nowMs;
}

function isRunnable(
  frames: CanvasFrameRect[],
  i: number,
  failed: Set<number>,
  stopped: Set<number>,
): boolean {
  return i >= 0 && i < frames.length && frames[i].eligible && !failed.has(i) && !stopped.has(i);
}

export function isCanvasFrameInCaptureRange(
  f: CanvasFrameRect,
  vp: CanvasViewport,
  buf: number = 1.5,
): boolean {
  if (vp.width <= 0 || vp.height <= 0 || vp.zoom <= 0) return false;
  const l = vp.panX + f.x * vp.zoom;
  const t = vp.panY + f.y * vp.zoom;
  const r = l + f.width * vp.zoom;
  const b = t + f.height * vp.zoom;
  if (buf === 0) return r > 0 && l < vp.width && b > 0 && t < vp.height;
  return r >= -vp.width * buf && l <= vp.width * (1 + buf) &&
    b >= -vp.height * buf && t <= vp.height * (1 + buf);
}

export function canvasFrameCenterDistSq(f: CanvasFrameRect, vp: CanvasViewport): number {
  const dx = vp.panX + (f.x + f.width / 2) * vp.zoom - vp.width / 2;
  const dy = vp.panY + (f.y + f.height / 2) * vp.zoom - vp.height / 2;
  return dx * dx + dy * dy;
}

export function resolveInFlightCanvasCapture(
  frames: CanvasFrameRect[],
  vp: CanvasViewport,
  selectedIndex: number,
  currentIndex: number | null,
  captured: Set<number>,
  failed: Set<number>,
  stopped: Set<number>,
  softPaused: boolean,
  hardPaused: boolean,
  shrunk?: Set<number>,
): number | null {
  if (hardPaused || currentIndex === null || currentIndex === selectedIndex) return null;
  if (!isRunnable(frames, currentIndex, failed, stopped)) return null;
  const isShrunk = shrunk !== undefined && shrunk.has(currentIndex);
  if (captured.has(currentIndex) && !isShrunk) return null;
  if (softPaused) return currentIndex;
  if (isShrunk) return isCanvasFrameVisible(frames[currentIndex], vp) ? currentIndex : null;
  return isCanvasFrameInCaptureRange(frames[currentIndex], vp) ? currentIndex : null;
}

export function selectNextCanvasCapture(
  frames: CanvasFrameRect[],
  vp: CanvasViewport,
  selectedIndex: number,
  captured: Set<number>,
  failed: Set<number>,
  stopped: Set<number>,
  paused: boolean,
  autoOpenCounts?: Map<number, number>,
  maxAutoOpens: number = CANVAS_MAX_AUTO_OPENS,
  shrunk?: Set<number>,
): number | null {
  if (paused || vp.width <= 0 || vp.height <= 0 || vp.zoom <= 0) return null;
  const cands = frames.filter((f: CanvasFrameRect): boolean => {
    if (f.index === selectedIndex || !isRunnable(frames, f.index, failed, stopped)) return false;
    if ((autoOpenCounts?.get(f.index) ?? 0) >= maxAutoOpens) return false;
    if (!captured.has(f.index)) return isCanvasFrameInCaptureRange(f, vp);
    return shrunk !== undefined && shrunk.has(f.index) && isCanvasFrameVisible(f, vp);
  });
  cands.sort((a: CanvasFrameRect, b: CanvasFrameRect): number =>
    ((captured.has(a.index) ? 1 : 0) - (captured.has(b.index) ? 1 : 0)) ||
    ((isCanvasFrameVisible(b, vp) ? 1 : 0) - (isCanvasFrameVisible(a, vp) ? 1 : 0)) ||
    (canvasFrameCenterDistSq(a, vp) - canvasFrameCenterDistSq(b, vp)) ||
    (a.index - b.index));
  return cands.length > 0 ? cands[0].index : null;
}

export function selectLiveCanvasFrames(
  frames: CanvasFrameRect[],
  vp: CanvasViewport,
  selectedIndex: number,
  capturingIndex: number | null,
  failed: Set<number>,
  stopped: Set<number>,
  focused: boolean,
  background: boolean = false,
  lowMemory: boolean = false,
  maxLive: number = CANVAS_MAX_LIVE_FRAMES,
): number[] {
  if (focused) return [];
  const limit = Math.max(1, maxLive);
  const live: number[] = [];
  if (isRunnable(frames, selectedIndex, failed, stopped)) live.push(selectedIndex);
  if (
    !background && !lowMemory && capturingIndex !== null && capturingIndex !== selectedIndex &&
    isRunnable(frames, capturingIndex, failed, stopped) && live.length < limit
  ) {
    live.push(capturingIndex);
  }
  if (!background && !lowMemory && vp.fitZoom > 0 && vp.zoom > vp.fitZoom * 1.5 && live.length < limit) {
    const near = frames.filter((f: CanvasFrameRect): boolean =>
      isRunnable(frames, f.index, failed, stopped) && !live.includes(f.index) && isCanvasFrameVisible(f, vp));
    near.sort((a: CanvasFrameRect, b: CanvasFrameRect): number =>
      (canvasFrameCenterDistSq(a, vp) - canvasFrameCenterDistSq(b, vp)) || (a.index - b.index));
    for (let i = 0; i < near.length && live.length < limit; i++) {
      live.push(near[i].index);
    }
  }
  return live;
}

export function planCanvasStillTrim(
  frames: CanvasFrameRect[],
  vp: CanvasViewport,
  entries: CanvasStillEntry[],
  maxBytes: number = 32 * 1024 * 1024,
  lowMemory: boolean = false,
): CanvasStillTrimPlan {
  const evict: number[] = [];
  const shrinks = new Map<number, CanvasStillShrink>();
  const ordered: CanvasStillEntry[] = [];
  for (const e of entries) {
    if (e.index < 0 || e.index >= frames.length) {
      evict.push(e.index);
    } else {
      ordered.push({
        index: e.index,
        widthPx: e.widthPx,
        heightPx: e.heightPx,
        bytes: Math.max(0, e.bytes),
        shrunk: e.shrunk === true,
        shrinking: e.shrinking === true,
      });
    }
  }
  ordered.sort((a: CanvasStillEntry, b: CanvasStillEntry): number =>
    ((isCanvasFrameVisible(frames[a.index], vp) ? 1 : 0) - (isCanvasFrameVisible(frames[b.index], vp) ? 1 : 0)) ||
    (canvasFrameCenterDistSq(frames[b.index], vp) - canvasFrameCenterDistSq(frames[a.index], vp)) ||
    (b.index - a.index));
  const shrinkAt = (pos: number, targetW: number): number => {
    const cur = ordered[pos];
    const w = Math.max(64, Math.floor(targetW));
    if (w >= cur.widthPx) return 0;
    const h = Math.max(64, Math.round((cur.heightPx * w) / Math.max(1, cur.widthPx)));
    const nextBytes = cur.bytes <= 0
      ? 0
      : Math.max(1, Math.min(cur.bytes, Math.round((cur.bytes * Math.max(1, w * h)) / Math.max(1, cur.widthPx * cur.heightPx))));
    ordered[pos] = { index: cur.index, widthPx: w, heightPx: h, bytes: nextBytes, shrunk: true, shrinking: false };
    shrinks.set(cur.index, { index: cur.index, widthPx: w, heightPx: h });
    return cur.bytes - nextBytes;
  };
  if (lowMemory) {
    ordered.forEach((e: CanvasStillEntry, i: number): void => {
      if (e.shrinking !== true && !isCanvasFrameVisible(frames[e.index], vp) && e.widthPx > 320) {
        shrinkAt(i, 320);
      }
    });
  }
  let total = ordered.reduce((acc: number, e: CanvasStillEntry): number => acc + e.bytes, 0);
  for (let i = 0; i < ordered.length && total > maxBytes; i++) {
    if (ordered[i].shrunk !== true && ordered[i].shrinking !== true) {
      total -= shrinkAt(i, Math.floor(ordered[i].widthPx / 2));
    }
  }
  for (let i = 0; i < ordered.length && total > maxBytes; i++) {
    if (ordered[i].shrinking === true) continue;
    evict.push(ordered[i].index);
    shrinks.delete(ordered[i].index);
    total -= ordered[i].bytes;
  }
  const shrink: CanvasStillShrink[] = [];
  shrinks.forEach((item: CanvasStillShrink): void => { shrink.push(item); });
  return { shrink, evict };
}

export function computeCanvasStillSize(
  pageWidth: number,
  pageHeight: number,
  fitScreenWidthLogical: number,
  density: number,
  maxWidthPx: number = CANVAS_STILL_MAX_WIDTH_PX,
  maxHeightPx: number = CANVAS_STILL_MAX_HEIGHT_PX,
): CanvasStillSize {
  let w = Math.min(
    maxWidthPx,
    Math.max(64, Math.round(Math.max(1, fitScreenWidthLogical) * Math.max(1, Math.min(4, density)) * 2)),
  );
  let h = Math.max(64, Math.round(w * (Math.max(64, pageHeight) / Math.max(64, pageWidth))));
  if (h > maxHeightPx) {
    w = Math.max(64, Math.round(w * (maxHeightPx / h)));
    h = maxHeightPx;
  }
  return { widthPx: w, heightPx: h };
}

export function computeCanvasSnapshotRequestSize(
  frameWidth: number,
  frameHeight: number,
  targetSize: CanvasStillSize,
  maxBytes: number = CANVAS_STILL_MAX_RAW_BYTES,
): CanvasStillSize {
  const fw = Math.max(64, frameWidth);
  const fh = Math.max(64, frameHeight);
  const maxW = Math.min(CANVAS_STILL_MAX_WIDTH_PX, Math.max(64, Math.round(targetSize.widthPx)));
  const maxH = Math.min(CANVAS_STILL_MAX_HEIGHT_PX, Math.max(64, Math.round(targetSize.heightPx)));
  let scale = Math.min(maxW / fw, maxH / fh);
  const maxPixels = Math.max(64 * 64, Math.floor(maxBytes / 4));
  const rawPixels = (fw * scale) * (fh * scale);
  if (rawPixels > maxPixels) {
    scale *= Math.sqrt(maxPixels / rawPixels);
  }
  return {
    widthPx: Math.max(64, Math.round(fw * scale)),
    heightPx: Math.max(64, Math.round(fh * scale)),
  };
}

export const CANVAS_UNIFORM_RETRY_DELAYS_MS: readonly number[] = [300, 800];

export function isCanvasStillUniformPixels(pixels: Uint8Array, bytesPerPixel: number = 4): boolean {
  const bpp = Math.max(1, Math.floor(bytesPerPixel));
  if (pixels.length < bpp * 2) return true;
  let allSame = true;
  let allTransparent = bpp >= 4;
  for (let i = 0; i + bpp <= pixels.length; i += bpp) {
    if (allTransparent && pixels[i + 3] !== 0) allTransparent = false;
    if (allSame && i > 0) {
      for (let c = 0; c < bpp; c++) {
        if (pixels[i + c] !== pixels[c]) {
          allSame = false;
          break;
        }
      }
    }
    if (!allSame && !allTransparent) return false;
  }
  return allSame || allTransparent;
}

export function shouldRetryUniformCanvasStill(attemptIndex: number, isUniform: boolean): number | null {
  if (!isUniform) return null;
  if (attemptIndex >= 0 && attemptIndex < CANVAS_UNIFORM_RETRY_DELAYS_MS.length) {
    return CANVAS_UNIFORM_RETRY_DELAYS_MS[attemptIndex];
  }
  return null;
}

export function planCanvasReconnectRetries(
  failedIndices: Set<number>,
  autoRetriedIndices: Set<number>,
): number[] {
  const out: number[] = [];
  failedIndices.forEach((i: number): void => {
    if (!autoRetriedIndices.has(i)) out.push(i);
  });
  return out;
}
