// Where the pet sits: on the composer's top edge, near its right corner, with each cell of its
// picture a whole number of the screen's own pixels and the picture starting on one, so that no
// cell comes out wider than the next at 125% or 150%.

/** The narrowest composer it sits on, and the least it keeps from the heading. */
const MIN_WIDTH = 480
const MIN_GAP = 12
/** How much more room it takes to come back, so it does not flicker while a window is resized. */
const SPARE = 16

/** From the composer's right edge to the pet's body, clear of the rounded corner. */
const INSET = 24
/** Cells of the body, and of the room around it, on its sheet. */
const BODY = 24
const ROOM_LEFT = 3
/** Cells from the top of the picture to the composer's edge: 7 of room, then 21 of the body. */
const ABOVE = 28

export interface PetPlace {
  /** CSS pixels a cell takes. */
  cell: number
  /** The picture's top left corner, from the composer's top right one. */
  left: number
  top: number
  /** Room for the bow to move left before reaching the heading. */
  travel?: number
}

/** `size` pixels, or the most of the screen's own that fit in them. */
export const cellSize = (scale: number, size = 2): number =>
  // The scale is a product of the screen's and the page's zoom, and may fall a hair short.
  Math.max(1, Math.floor(size * scale + 0.01)) / scale

/** The pet's place, or null when there is no room for it. */
export function petPlace({
  corner,
  width,
  titleRight,
  scale,
  returning,
  boat = false,
}: {
  /** The composer's top right corner in the window. */
  corner: { x: number; y: number }
  width: number
  /** Where the heading's words end. */
  titleRight: number
  scale: number
  /** There was no room for it a moment ago. */
  returning: boolean
  boat?: boolean
}): PetPlace | null {
  const cell = cellSize(scale)
  const whole = (at: number) => Math.round(at * scale) / scale
  const x = whole(corner.x - INSET - (BODY + ROOM_LEFT) * cell)
  const y = whole(corner.y - ABOVE * cell)
  const spare = returning ? SPARE : 0
  if (width < MIN_WIDTH + spare) return null
  if (boat) {
    const travel = corner.x - 54 - 26 - titleRight - MIN_GAP
    if (travel < spare) return null
    return { cell, left: -80, top: -52, travel }
  }
  if (x + ROOM_LEFT * cell - titleRight < MIN_GAP + spare) return null
  return { cell, left: x - corner.x, top: y - corner.y }
}

/** Runs `tell` when the window's scale changes: moved to another screen, or zoomed. */
export function watchScale(tell: () => void): () => void {
  let query: MediaQueryList | null = null
  const changed = () => {
    follow()
    tell()
  }
  const follow = () => {
    query?.removeEventListener('change', changed)
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', changed)
  }
  follow()
  return () => query?.removeEventListener('change', changed)
}
