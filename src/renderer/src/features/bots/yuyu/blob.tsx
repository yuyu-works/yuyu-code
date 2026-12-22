// The plush set: twelve felt blobs with two eyes and no mouth. The state shows in the eyes and in a
// small sign at the top right: typing dots while working, a pulsing badge in the palette's
// opposite color when it needs you, closed eyes when paused, a wink and stars when done.
import { useId, type CSSProperties, type ReactNode } from 'react'
import type { BotAvatarPreset } from '@shared/bots'
import { useFelt } from './felt'
import {
  at,
  f,
  GOLD,
  INK,
  LIGHT,
  PAPER,
  PLUSH_VIEW as VIEW,
  span,
  tint,
  viewBox,
  type FigureMood,
  type FigureState,
} from './paint'
import { PLUSH, type PlushShape } from './rig'

/** The body: the palette's color a touch toward the paper, as dyed felt looks. */
const PLUSH_COLOR = 'var(--ym-plush)'
/** The sign takes the other side of the wheel: blue on warm bodies, orange on cool ones. */
const BADGE = 'var(--ym-badge)'
/** The lower edge of an eye white, a shade under the paper. */
const SHELL = 'color-mix(in srgb, var(--bot-figure-paper), var(--bot-figure-ink) 7%)'
const BOX = viewBox(VIEW)

function Pill({ x, y, w, h, fill }: { x: number; y: number; w: number; h: number; fill: string }) {
  const r = Math.min(w, h) / 2
  return (
    <>
      <rect
        x={f(x - w / 2)}
        y={f(y - h / 2 + 5)}
        width={f(w)}
        height={f(h)}
        rx={f(r)}
        fill={INK}
        opacity={0.16}
      />
      <rect x={f(x - w / 2)} y={f(y - h / 2)} width={f(w)} height={f(h)} rx={f(r)} fill={fill} />
    </>
  )
}

function Arc({ x, y, w, width }: { x: number; y: number; w: number; width: number }) {
  const d = `M${f(x - w / 2)} ${f(y + w * 0.18)}Q${f(x)} ${f(y - w * 0.62)} ${f(x + w / 2)} ${f(y + w * 0.18)}`
  return (
    <>
      <path
        d={d}
        stroke={INK}
        strokeOpacity={0.16}
        strokeWidth={f(width)}
        strokeLinecap="round"
        fill="none"
        transform="translate(0 5)"
      />
      <path d={d} stroke={PAPER} strokeWidth={f(width)} strokeLinecap="round" fill="none" />
    </>
  )
}

function Spiral({ x, y, r, fill }: { x: number; y: number; r: number; fill: string }) {
  let d = ''
  for (let i = 0; i <= 26; i++) {
    const a = i * 0.62
    const rr = (r * i) / 26
    d += `${i ? 'L' : 'M'}${f(x + Math.cos(a) * rr)} ${f(y + Math.sin(a) * rr)}`
  }
  return (
    <>
      <circle cx={f(x)} cy={f(y)} r={f(r * 1.08)} fill={fill} />
      <path d={d} stroke={INK} strokeWidth={f(r * 0.2)} strokeLinecap="round" fill="none" />
    </>
  )
}

/** Paused, yawning or asleep, the eyes are shut. */
const shutEyes = (state: FigureState, mood: FigureMood | null) =>
  mood ? mood === 'yawn' || mood === 'asleep' : state === 'paused'

function Eyes({
  face: [cx, cy, gap],
  state,
  mood,
}: {
  face: PlushShape['face']
  state: FigureState
  mood: FigureMood | null
}) {
  const gradient = useId()
  const fill = `url(#${gradient})`
  const w = gap * 0.46
  const h = gap * 0.98
  const xs = [cx - gap / 2, cx + gap / 2]
  const layer = (children: ReactNode) => (
    <svg className="ym-part" viewBox={BOX}>
      {children}
    </svg>
  )
  // The eye white's gradient, once for every layer of these eyes.
  const still = (children: ReactNode) => (
    <>
      <svg className="ym-defs" aria-hidden>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={LIGHT} />
          <stop offset="1" stopColor={SHELL} />
        </linearGradient>
      </svg>
      {children}
    </>
  )
  const moving = (pr: number, children: ReactNode, under?: ReactNode) =>
    still(
      <span className="ym-part ym-eye" style={{ transformOrigin: at(VIEW, cx, cy) }}>
        {under && layer(under)}
        <span className="ym-part ym-pupil" style={{ '--pr': span(VIEW, pr) } as CSSProperties}>
          {layer(children)}
        </span>
      </span>,
    )
  const fixed = (children: ReactNode) => still(layer(children))
  if (mood === 'happy') {
    return fixed(xs.map((x) => <Arc key={x} x={x} y={cy} w={w * 1.9} width={w * 0.62} />))
  }
  if (mood === 'dizzy') {
    return fixed(xs.map((x) => <Spiral key={x} x={x} y={cy} r={w * 1.1} fill={fill} />))
  }
  const done = !mood && (state === 'done' || state === 'unread')
  if (shutEyes(state, mood)) {
    return fixed(
      xs.map((x) => (
        <Pill key={x} x={x} y={cy + gap * 0.12} w={gap * 0.54} h={gap * 0.17} fill={fill} />
      )),
    )
  }
  if (mood === 'surprised' || state === 'needs') {
    const r = gap * 0.42
    return moving(
      r * 0.4,
      xs.map((x) => (
        <g key={x}>
          <circle cx={f(x)} cy={f(cy)} r={f(r * 0.5)} fill={INK} />
          <circle cx={f(x - r * 0.18)} cy={f(cy - r * 0.2)} r={f(r * 0.15)} fill={LIGHT} />
        </g>
      )),
      xs.map((x) => (
        <g key={x}>
          <circle cx={f(x)} cy={f(cy + 5)} r={f(r)} fill={INK} opacity={0.16} />
          <circle cx={f(x)} cy={f(cy)} r={f(r)} fill={fill} />
        </g>
      )),
    )
  }
  if (done) {
    return fixed(
      <>
        <Pill x={xs[0]!} y={cy} w={w} h={h * 0.96} fill={fill} />
        <Arc x={xs[1]!} y={cy + gap * 0.04} w={w * 1.8} width={w * 0.6} />
      </>,
    )
  }
  if (state === 'working') {
    return moving(
      gap * 0.08,
      <g transform={`translate(${f(gap * 0.1)} ${f(gap * 0.16)})`}>
        {xs.map((x) => (
          <Pill key={x} x={x} y={cy} w={w} h={h * 0.62} fill={fill} />
        ))}
      </g>,
    )
  }
  return moving(
    gap * 0.13,
    xs.map((x) => <Pill key={x} x={x} y={cy} w={w} h={h} fill={fill} />),
  )
}

const sparkle = (x: number, y: number, s: number) =>
  `M${f(x)} ${f(y - s)}Q${f(x)} ${f(y)} ${f(x + s)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y + s)}` +
  `Q${f(x)} ${f(y)} ${f(x - s)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y - s)}Z`

/** The sign at the top right, bigger on small avatars so it still reads. */
function Sign({
  shape,
  state,
  compact,
}: {
  shape: PlushShape
  state: FigureState
  compact: boolean
}) {
  const k = compact ? 2 : 1.5
  const [bx, by, bw, bh] = shape.box
  const ax = Math.min(bx + bw * 0.88, 438)
  const ay = Math.max(by + 10, 84)
  if (state === 'working') {
    const dots = [
      [ax - 40 * k, ay + 18 * k, 10 * k, tint(PLUSH_COLOR, 0.5)],
      [ax - 8 * k, ay + 4 * k, 12 * k, PLUSH_COLOR],
      [ax + 26 * k, ay - 10 * k, 13 * k, BADGE],
    ] as const
    return (
      <>
        {dots.map(([x, y, r, fill], i) => (
          <svg
            key={i}
            className="ym-part ym-dot"
            viewBox={BOX}
            style={{ animationDelay: `${i * 0.16}s` }}
          >
            <circle cx={f(x)} cy={f(y)} r={f(r)} fill={fill} />
          </svg>
        ))}
      </>
    )
  }
  if (state === 'needs') {
    const x = ax - 6
    const y = ay + 22
    const r = 19 * k
    return (
      <>
        <svg className="ym-part ym-ring" viewBox={BOX} style={{ transformOrigin: at(VIEW, x, y) }}>
          <circle cx={f(x)} cy={f(y)} r={f(r)} fill="none" stroke={BADGE} strokeWidth={f(6 * k)} />
        </svg>
        <svg className="ym-part" viewBox={BOX}>
          <circle cx={f(x)} cy={f(y)} r={f(r)} fill={BADGE} stroke={PAPER} strokeWidth={f(7 * k)} />
        </svg>
      </>
    )
  }
  if (state === 'done') {
    const stars = [
      [ax, ay + 6, 22 * k, BADGE],
      [ax + 30 * k, ay + 46 * k, 11 * k, GOLD],
      [bx + 8, by + bh - 24, 15 * k, GOLD],
    ] as const
    const dot = [bx - 4, by + bh - 64] as const
    return (
      <>
        {stars.map(([x, y, s, fill], i) => (
          <svg
            key={i}
            className="ym-part ym-spark"
            viewBox={BOX}
            style={{ transformOrigin: at(VIEW, x, y), animationDelay: `${i * 0.22}s` }}
          >
            <path d={sparkle(x, y, s)} fill={fill} />
          </svg>
        ))}
        <svg
          className="ym-part ym-spark"
          viewBox={BOX}
          style={{ transformOrigin: at(VIEW, dot[0], dot[1]), animationDelay: '0.5s' }}
        >
          <circle cx={f(dot[0])} cy={f(dot[1])} r={f(7 * k)} fill={BADGE} />
        </svg>
      </>
    )
  }
  return null
}

/** One plush blob. Felt shows once its texture is drawn; until then the flat shape stands in. */
export function BlobFigure({
  preset,
  state,
  mood,
  compact,
}: {
  preset: BotAvatarPreset
  state: FigureState
  mood: FigureMood | null
  compact: boolean
}) {
  const shape = PLUSH[preset]
  const felt = useFelt(preset)
  const [, by, , bh] = shape.box
  return (
    <>
      <span className="ym-part ym-fig">
        <span
          className="ym-part ym-slump"
          data-slump={(mood ? mood === 'asleep' : state === 'paused') || undefined}
          style={{ transformOrigin: at(VIEW, 256, by + bh) }}
        >
          {felt ? (
            <>
              <span className="ym-felt ym-felt--dye" style={{ maskImage: `url(${felt.dye})` }} />
              <span className="ym-felt" style={{ backgroundImage: `url(${felt.shade})` }} />
            </>
          ) : (
            <svg className="ym-part" viewBox={BOX}>
              <path d={shape.d} fill={PLUSH_COLOR} />
            </svg>
          )}
          <Eyes face={shape.face} state={state} mood={mood} />
        </span>
      </span>
      {!mood && <Sign shape={shape} state={state} compact={compact} />}
    </>
  )
}
