// What the avatar sets share: the states a figure acts, the paints (all theme tokens), and the
// square of the 512 grid each layer shows.

export type FigureState = 'idle' | 'working' | 'needs' | 'paused' | 'done' | 'unread'
/** A face for a moment, from a click, three quick clicks or a long press. */
export type FigureMood = 'surprised' | 'dizzy' | 'happy'
/** The states a figure is drawn in; unread shows the done face without its props. */
export type Pose = 'idle' | 'working' | 'needs' | 'paused' | 'done'

export const INK = 'var(--bot-figure-ink)'
export const PAPER = 'var(--bot-figure-paper)'
export const LIGHT = 'var(--bot-figure-light)'
export const BLUSH = 'var(--bot-figure-blush)'
export const GOLD = 'var(--bot-figure-gold)'
/** The palette's body color, set on the tile. */
export const BODY = 'var(--c)'
/** The palette's opposite, for outfits and signs. */
export const ACCENT = 'var(--ym-accent)'

const percent = (k: number) => Math.round(k * 1000) / 10

/** `color` mixed toward white by k (0 to 1). */
export const tint = (color: string, k: number) =>
  `color-mix(in srgb, ${color}, ${LIGHT} ${percent(k)}%)`
/** `color` mixed toward the ink by k (0 to 1). */
export const shade = (color: string, k: number) =>
  `color-mix(in srgb, ${color}, ${INK} ${percent(k)}%)`

/** One decimal is plenty in the 512 grid. */
export const f = (n: number) => Math.round(n * 10) / 10

/** The square of the 512 grid that fills the tile. */
export interface View {
  x: number
  y: number
  s: number
}

/** The whole grid, for small avatars and the plush set. */
export const SQUARE: View = { x: 0, y: 0, s: 512 }
/** The grid with room above for hats and bubbles and below for feet, from 32 px up. */
export const ROOMY: View = { x: -30, y: -48, s: 572 }

export const viewBox = (v: View) => `${v.x} ${v.y} ${v.s} ${v.s}`

/** A point of the grid as percentages of the tile, for transform origins. */
export const at = (v: View, x: number, y: number) =>
  `${f(((x - v.x) / v.s) * 100)}% ${f(((y - v.y) / v.s) * 100)}%`

/** A length of the grid as a percentage of the tile. */
export const span = (v: View, n: number) => f((n / v.s) * 100)
