export interface RemoteDesktopSize {
  width: number
  height: number
}

export interface RemoteDesktopRectLike {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Computes the largest aspect-ratio-preserving (`contain`) viewport size inside `stage` for a
 * video frame of size `frame`. Scales both down (native/high-DPI frames) and up (low-resolution
 * smooth frames) so the viewport always fills the constraining stage axis.
 */
export function fitRemoteDesktopViewport(
  stage: RemoteDesktopSize | null | undefined,
  frame: RemoteDesktopSize | null | undefined,
): RemoteDesktopSize | null {
  if (!stage || !frame) return null
  const { width: stageWidth, height: stageHeight } = stage
  const { width: frameWidth, height: frameHeight } = frame
  if (
    !Number.isFinite(stageWidth) ||
    !Number.isFinite(stageHeight) ||
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    stageWidth <= 0 ||
    stageHeight <= 0 ||
    frameWidth <= 0 ||
    frameHeight <= 0
  ) {
    return null
  }
  if (stageWidth * frameHeight <= stageHeight * frameWidth) {
    return {
      width: stageWidth,
      height: Math.min(stageHeight, (stageWidth * frameHeight) / frameWidth),
    }
  }
  return {
    width: Math.min(stageWidth, (stageHeight * frameWidth) / frameHeight),
    height: stageHeight,
  }
}

/**
 * Maps client pointer coordinates onto normalized `[0, 1]` remote desktop coordinates relative to
 * `rect`, clamping out-of-bounds and non-finite inputs.
 */
export function normalizeRemoteDesktopCoords(
  rect: RemoteDesktopRectLike,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return { x: 0, y: 0 }
  }
  const clamp01 = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  }
}
