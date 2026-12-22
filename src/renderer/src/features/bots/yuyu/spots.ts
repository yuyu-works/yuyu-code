// What a poke lands on: an eye, the top of the head, a side or the middle, by where each set draws
// its own character.
import type { BotAvatarPreset, BotAvatarSet } from '@shared/bots'
import monsters from './monsters.json'
import { geoView, PLUSH_VIEW } from './paint'
import { GEO_RIG, PLUSH, type Box } from './rig'

export type Spot = 'eye' | 'top' | 'left' | 'right' | 'middle'

/** Each eye as x, y and how far from there still pokes it, in the 512 grid. */
type Eye = readonly [x: number, y: number, reach: number]

function plushEyes(preset: BotAvatarPreset): Eye[] {
  const [x, y, gap] = PLUSH[preset].face
  return [
    [x - gap / 2, y, gap / 2],
    [x + gap / 2, y, gap / 2],
  ]
}

/** A point of a tile, 0 to 1 across and down it. */
export function spotAt(
  { set, preset, compact }: { set: BotAvatarSet; preset: BotAvatarPreset; compact: boolean },
  x: number,
  y: number,
): Spot {
  const plush = set === 'blob'
  const view = plush ? PLUSH_VIEW : geoView(compact)
  const gx = view.x + x * view.s
  const gy = view.y + y * view.s
  const eyes = plush
    ? plushEyes(preset)
    : monsters[preset].eyes.map((eye): Eye => [eye.x, eye.y, eye.radius * 0.8])
  if (eyes.some(([ex, ey, reach]) => Math.hypot(gx - ex, gy - ey) <= reach)) return 'eye'
  const [left, top, width, height]: Box = plush ? PLUSH[preset].box : GEO_RIG[preset].box
  if (gy < top + height * 0.22) return 'top'
  if (gx < left + width * 0.2) return 'left'
  if (gx > left + width * 0.8) return 'right'
  return 'middle'
}
