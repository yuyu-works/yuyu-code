// Pure layout math for the zoomed artwork viewer and its scroll-synced minimap.

export const VIEWER_ZOOM_SCALE = 1.75
export const VIEWER_DRAG_THRESHOLD = 4

export interface Size {
  width: number
  height: number
}

export interface MinimapRect {
  left: number
  top: number
  width: number
  height: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Largest size with `mediaWidth:mediaHeight` ratio that fits inside `containerWidth x containerHeight`. */
export function fitMediaSize(
  containerWidth: number,
  containerHeight: number,
  mediaWidth: number,
  mediaHeight: number,
): Size {
  if (containerWidth <= 0 || containerHeight <= 0 || mediaWidth <= 0 || mediaHeight <= 0) {
    return { width: 0, height: 0 }
  }
  const scale = Math.min(containerWidth / mediaWidth, containerHeight / mediaHeight)
  return {
    width: Math.max(1, Math.round(mediaWidth * scale)),
    height: Math.max(1, Math.round(mediaHeight * scale)),
  }
}

/** Real layout dimensions for a zoomed image so all four edges remain reachable by scrolling. */
export function zoomedMediaSize(
  containerWidth: number,
  containerHeight: number,
  mediaWidth: number,
  mediaHeight: number,
  factor = VIEWER_ZOOM_SCALE,
): Size {
  const fit = fitMediaSize(containerWidth, containerHeight, mediaWidth, mediaHeight)
  return {
    width: Math.round(fit.width * factor),
    height: Math.round(fit.height * factor),
  }
}

/** Scroll offset that centers the zoomed image inside the canvas viewport. */
export function centeredScroll(
  mediaWidth: number,
  mediaHeight: number,
  clientWidth: number,
  clientHeight: number,
): { left: number; top: number } {
  return {
    left: Math.max(0, Math.round((mediaWidth - clientWidth) / 2)),
    top: Math.max(0, Math.round((mediaHeight - clientHeight) / 2)),
  }
}

/** Compact minimap frame matching the image's aspect ratio so the indicator aligns with the whole image. */
export function minimapBoxSize(mediaWidth: number, mediaHeight: number, maxSide = 84): Size {
  if (mediaWidth <= 0 || mediaHeight <= 0) return { width: maxSide, height: 64 }
  const fit = fitMediaSize(maxSide, maxSide, mediaWidth, mediaHeight)
  return {
    width: Math.max(32, fit.width),
    height: Math.max(32, fit.height),
  }
}

/** Visible slice of the zoomed image as percentages [0, 100] inside the minimap. */
export function minimapViewport(box: {
  scrollLeft: number
  scrollTop: number
  clientWidth: number
  clientHeight: number
  mediaWidth: number
  mediaHeight: number
}): MinimapRect {
  const { scrollLeft, scrollTop, clientWidth, clientHeight, mediaWidth, mediaHeight } = box
  const widthRatio = mediaWidth > 0 ? clamp(clientWidth / mediaWidth, 0, 1) : 1
  const heightRatio = mediaHeight > 0 ? clamp(clientHeight / mediaHeight, 0, 1) : 1
  const leftRatio =
    mediaWidth > clientWidth && mediaWidth > 0
      ? clamp(scrollLeft / mediaWidth, 0, 1 - widthRatio)
      : 0
  const topRatio =
    mediaHeight > clientHeight && mediaHeight > 0
      ? clamp(scrollTop / mediaHeight, 0, 1 - heightRatio)
      : 0
  return {
    left: leftRatio * 100,
    top: topRatio * 100,
    width: widthRatio * 100,
    height: heightRatio * 100,
  }
}

/** Whether pointer movement from drag start crossed the pan threshold. */
export function crossedDragThreshold(
  dx: number,
  dy: number,
  threshold = VIEWER_DRAG_THRESHOLD,
): boolean {
  return Math.hypot(dx, dy) >= threshold
}
