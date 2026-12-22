import { memo, type Ref } from 'react'
import type { BotAvatarPreset, BotAvatarSet } from '@shared/bots'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { BlobFigure } from './blob'
import { GeoFigure } from './geo'
import { isCompact, type FigureMood, type FigureState } from './paint'
import './monster.css'

export type { FigureMood, FigureState } from './paint'

/**
 * The state's mark in the tile's top-left corner, from 28 px. A geometric monster carries nothing
 * that says what it is doing, and a plush blob does only from 32 px.
 */
export function Mark({ state }: { state: FigureState }) {
  if (state === 'working') {
    return (
      <span className="kbf-mark kbf-mark--run">
        <TurnDots phase="working" className="size-full" />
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
 * A preset's figure in its set. Under 20 px it stays still; up to 30 px a plush blob is drawn
 * without its props and a geometric monster nearly fills the tile. `mood` is a face for a moment;
 * the hover lift, the reactions and the state's loop each move a layer of their own.
 */
export const BotFigure = memo(function BotFigure({
  preset,
  set,
  state,
  mood = null,
  size,
  marks,
  quiet,
  ref,
}: {
  preset: BotAvatarPreset
  set: BotAvatarSet
  state: FigureState
  mood?: FigureMood | null
  size: number
  marks: boolean
  quiet: boolean
  ref?: Ref<HTMLSpanElement>
}) {
  const compact = isCompact(size)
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
            <GeoFigure preset={preset} state={state} mood={mood} compact={compact} />
          )}
        </span>
      </span>
      {marks && <Mark state={state} />}
    </span>
  )
})
