import { memo, type Ref } from 'react'
import type { BotAvatarOutfit, BotAvatarPreset, BotAvatarSet } from '@shared/bots'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { BlobFigure } from './blob'
import { GeoFigure } from './geo'
import { ROOMY, SQUARE, type FigureMood, type FigureState, type View } from './paint'
import './monster.css'

export type { FigureMood, FigureState } from './paint'

/** Room for a party hat's tip above the tallest monsters. */
const TALL: View = { x: -56, y: -100, s: 624 }

/** The state's mark in the tile's top-left corner, for 28 and 30 px avatars, which draw no props. */
export function Mark({ state }: { state: FigureState }) {
  if (state === 'working') {
    return (
      <span className="kbf-mark kbf-mark--run">
        <TurnDots phase="working" still className="size-full" />
      </span>
    )
  }
  if (state === 'needs') {
    return (
      <span className="kbf-mark kbf-mark--needs">
        <svg viewBox="-10 -10 20 20">
          <circle r="9" />
          <path d="M0 -4.4 V1.1" />
          <circle className="kbf-mark__point" cy="4.4" r="1.35" />
        </svg>
      </span>
    )
  }
  if (state === 'done') {
    return (
      <span className="kbf-mark kbf-mark--done">
        <svg viewBox="-10 -10 20 20">
          <circle r="9" />
          <path d="M-4 0.4 L-1.2 3.2 L4.2 -2.6" />
        </svg>
      </span>
    )
  }
  if (state === 'paused') {
    return (
      <span className="kbf-mark kbf-mark--z" aria-hidden>
        <span>z</span>
        <span>z</span>
      </span>
    )
  }
  return null
}

/**
 * A preset's figure in its set, filling the tile. Under 20 px it stays still; up to 30 px it is
 * drawn without arms, props or outfit. `mood` is a face for a moment; the hover lift, the
 * reactions and the state's loop each move a layer of their own.
 */
export const BotFigure = memo(function BotFigure({
  preset,
  set,
  outfit,
  state,
  mood = null,
  size,
  marks,
  quiet,
  ref,
}: {
  preset: BotAvatarPreset
  set: BotAvatarSet
  outfit: BotAvatarOutfit
  state: FigureState
  mood?: FigureMood | null
  size: number
  marks: boolean
  quiet: boolean
  ref?: Ref<HTMLSpanElement>
}) {
  const compact = size <= 30
  const view = set !== 'geo' || compact ? SQUARE : outfit === 'party' ? TALL : ROOMY
  return (
    <span
      ref={ref}
      aria-hidden
      className="ym-figure"
      data-set={set}
      data-state={state}
      data-mood={mood ?? undefined}
      data-still={size < 20 || undefined}
      data-quiet={quiet || undefined}
    >
      <span className="ym-part ym-hv">
        <span className="ym-part ym-rx">
          {set === 'blob' ? (
            <BlobFigure preset={preset} state={state} mood={mood} compact={compact} />
          ) : (
            <GeoFigure
              preset={preset}
              outfit={outfit}
              state={state}
              mood={mood}
              view={view}
              compact={compact}
            />
          )}
        </span>
      </span>
      {marks && <Mark state={state} />}
    </span>
  )
})
