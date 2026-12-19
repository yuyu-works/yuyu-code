import { memo, useId } from 'react'
import type { BotAvatarPreset } from '@shared/bots'
import { TurnDots } from '@renderer/features/session/turn-dots'
import monsters from './monsters.json'
import './monster.css'

export type FigureState = 'idle' | 'working' | 'needs' | 'paused' | 'done' | 'unread'
type Eye = (typeof monsters)[BotAvatarPreset]['eyes'][number]

/** One-eyed figures squint when done, since a lone thin lid reads as a missing eye. */
function SmileEye({ eye, clip }: { eye: Extract<Eye, { smile: unknown }>; clip: string }) {
  const { cheekX: cx, cheekY: cy, cheekRadius: cr, pupilY } = eye.smile
  const cheek = `M${cx - cr} ${cy}a${cr} ${cr} 0 1 0 ${2 * cr} 0a${cr} ${cr} 0 1 0 ${-2 * cr} 0Z`
  return (
    <span className="ym-eye">
      <svg viewBox="0 0 512 512">
        <clipPath id={clip}>
          <path d={eye.white} />
        </clipPath>
        <clipPath id={`${clip}-cheek`}>
          <path d={`M0 0H512V512H0Z${cheek}`} clipRule="evenodd" />
        </clipPath>
        {/* Cutting the eye, rather than painting the cheek over it, leaves no pale fringe. */}
        <g clipPath={`url(#${clip}-cheek)`}>
          <path d={eye.white} fill="var(--bot-figure-paper)" />
          <g clipPath={`url(#${clip})`}>
            <path d={eye.pupil} transform={`translate(0 ${pupilY})`} />
          </g>
        </g>
      </svg>
    </span>
  )
}

function MonsterEye({ eye, state }: { eye: Eye; state: FigureState }) {
  // Instances of the same preset may be looking in different directions.
  const clip = useId()
  const happy = state === 'done' || state === 'unread'
  if (happy && 'smile' in eye) return <SmileEye eye={eye} clip={clip} />
  const { x, y, radius: r } = eye
  const bend = happy ? -r : r
  const end = y - 0.15 * bend
  return (
    <span className="ym-eye" style={{ transformOrigin: `${(x / 512) * 100}% ${(y / 512) * 100}%` }}>
      {happy || state === 'paused' ? (
        <svg viewBox="0 0 512 512">
          <path
            d={`M${x - r * 0.66} ${end} Q${x} ${y + 0.6 * bend} ${x + r * 0.66} ${end}`}
            stroke="var(--bot-figure-ink)"
            strokeWidth={Math.max(12, r * 0.18)}
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      ) : (
        <>
          <svg>
            <clipPath id={clip} clipPathUnits="objectBoundingBox">
              <path d={eye.white} transform={`scale(${1 / 512})`} />
            </clipPath>
          </svg>
          <span className="ym-white" style={{ clipPath: `url(#${clip})` }}>
            <span className="ym-pupil">
              <svg viewBox="0 0 512 512">
                <path d={eye.pupil} />
              </svg>
            </span>
          </span>
        </>
      )}
    </span>
  )
}

/** The state's mark in the tile's top-left corner, for avatars of 28 px and up. */
function Mark({ state }: { state: FigureState }) {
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

export const BotFigure = memo(function BotFigure({
  preset,
  state,
  small,
  marks,
  quiet,
}: {
  preset: BotAvatarPreset
  state: FigureState
  small: boolean
  marks: boolean
  quiet: boolean
}) {
  const figure = monsters[preset] ?? monsters.fox
  return (
    <span
      aria-hidden
      className="ym-avatar"
      data-state={state}
      data-small={small || undefined}
      data-quiet={quiet || undefined}
    >
      <span className="ym-body">
        <svg viewBox="0 0 512 512">
          <path d={figure.body} fill="var(--c)" />
          {'mouth' in figure && <path d={figure.mouth} />}
          {'tooth' in figure && <path d={figure.tooth} fill="var(--bot-figure-paper)" />}
        </svg>
        {figure.eyes.map((eye) => (
          <MonsterEye key={eye.x} eye={eye} state={state} />
        ))}
      </span>
      {marks && <Mark state={state} />}
    </span>
  )
})
