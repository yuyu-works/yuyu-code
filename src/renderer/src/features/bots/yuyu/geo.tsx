// The geometric monsters: the twelve flat figures with a face for every state and a light patch of
// their own, nothing more, drawn a little inside the tile with a calm face. The corner mark says
// what the Bot is doing. Every part that moves is a layer of its own, so CSS moves it on the
// compositor.
import { useId, type CSSProperties } from 'react'
import type { BotAvatarPreset } from '@shared/bots'
import monsters from './monsters.json'
import {
  at,
  BLUSH,
  BODY,
  f,
  geoView,
  INK,
  PAPER,
  span,
  tint,
  viewBox,
  type FigureMood,
  type FigureState,
  type Pose,
  type View,
} from './paint'
import { GEO_RIG, type GeoRig } from './rig'

type Monster = (typeof monsters)[BotAvatarPreset]
type Eye = Monster['eyes'][number]

const MOOD_POSE: Record<FigureMood, Pose> = {
  surprised: 'needs',
  happy: 'done',
  dizzy: 'idle',
  yawn: 'paused',
  asleep: 'paused',
}

/** Eyes at three quarters of the monster's own, and the mouth smaller still. */
const EYE = 0.76
const MOUTH = 0.62

const center = ([x, y, w, h]: readonly number[]) => ({ x: x + w / 2, y: y + h / 2, w, h })
const around = (x: number, y: number, k: number) =>
  `translate(${f(x)} ${f(y)}) scale(${k}) translate(${f(-x)} ${f(-y)})`

/* ---------- Face ---------- */

/**
 * A small mouth for each face, so the eyes do the talking: its own at rest and at work, an "o"
 * needing you, a line paused and a smile done. The three without a mouth of their own keep none.
 */
function Mouth({ preset, face, dizzy }: { preset: BotAvatarPreset; face: Pose; dizzy: boolean }) {
  const m = monsters[preset]
  const spot = GEO_RIG[preset].mouth
  if (!spot || !('mouth' in m)) return null
  const { x, y } = center(spot)
  if (dizzy) {
    const d = `M${f(x - 30)} ${f(y)}q7.5 -10 15 0t15 0t15 0t15 0`
    return <path d={d} stroke={INK} strokeWidth={12} strokeLinecap="round" fill="none" />
  }
  if (face === 'needs') return <ellipse cx={f(x)} cy={f(y)} rx={14} ry={18} fill={INK} />
  if (face === 'paused') {
    const d = `M${f(x - 18)} ${f(y)}H${f(x + 18)}`
    return <path d={d} stroke={INK} strokeWidth={12} strokeLinecap="round" />
  }
  if (face === 'done') {
    const d = `M${f(x - 30)} ${f(y - 8)}Q${f(x)} ${f(y + 26)} ${f(x + 30)} ${f(y - 8)}`
    return <path d={d} stroke={INK} strokeWidth={12} strokeLinecap="round" fill="none" />
  }
  return (
    <g transform={around(x, y, MOUTH)}>
      <path d={m.mouth} fill={INK} />
      {'tooth' in m && <path d={m.tooth} fill={PAPER} />}
    </g>
  )
}

/** A shut eye: a lid when paused, a smile when done. */
function ShutEye({ eye, happy, view }: { eye: Eye; happy: boolean; view: View }) {
  const { x, y } = eye
  const r = eye.radius * EYE
  const bend = happy ? -r : r
  const end = y - 0.15 * bend
  const d = `M${f(x - r * 0.66)} ${f(end)}Q${x} ${f(y + 0.6 * bend)} ${f(x + r * 0.66)} ${f(end)}`
  return (
    <svg className="ym-part" viewBox={viewBox(view)}>
      <path
        d={d}
        stroke={INK}
        strokeWidth={f(Math.max(13, eye.radius * 0.2))}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}

function DizzyEye({ eye, view }: { eye: Eye; view: View }) {
  const { x, y, radius: r } = eye
  let d = ''
  for (let i = 0; i <= 28; i++) {
    const a = i * 0.6
    const rr = (r * 0.72 * i) / 28
    d += `${i ? 'L' : 'M'}${f(x + Math.cos(a) * rr)} ${f(y + Math.sin(a) * rr)}`
  }
  return (
    <svg className="ym-part" viewBox={viewBox(view)}>
      <g transform={around(x, y, EYE)}>
        <path d={eye.white} fill={PAPER} />
        <path
          d={d}
          stroke={INK}
          strokeWidth={f(Math.max(9, r * 0.13))}
          strokeLinecap="round"
          fill="none"
        />
      </g>
    </svg>
  )
}

/**
 * An open eye in layers: the eye blinks, the pupil glances inside the white. Working, the lid
 * drops and the pupil looks down at the work; needing you, the eye widens and stares. A lone eye
 * looks sleepy under a lid, so it works wide open with its whole pupil showing.
 */
function OpenEye({
  eye,
  pupil,
  lone,
  face,
  view,
}: {
  eye: Eye
  pupil: readonly number[]
  /** The figure has no other eye. */
  lone: boolean
  face: Pose
  view: View
}) {
  const clip = useId()
  const { x, y, radius: r } = eye
  const p = center(pupil)
  let dx = 0
  let dy = 0
  if (face === 'working') {
    dx = lone ? x - 0.2 * r - p.x : -0.22 * r
    dy = lone ? y + 0.32 * r - p.y : 0.3 * r
  } else if (face === 'needs') {
    dx = (x - p.x) * 0.9
    dy = (y - p.y) * 0.9
  }
  const pr = p.w / 2
  const lidY = y - 0.28 * r * EYE
  const box = viewBox(view)
  return (
    <span
      className="ym-part ym-eye"
      style={{
        transformOrigin: at(view, x, y),
        transform: face === 'needs' ? 'scale(1.1)' : undefined,
      }}
    >
      <svg className="ym-defs" aria-hidden>
        <clipPath id={clip} clipPathUnits="objectBoundingBox">
          <path
            d={eye.white}
            transform={`scale(${1 / view.s}) translate(${-view.x} ${-view.y}) ${around(x, y, EYE)}`}
          />
        </clipPath>
      </svg>
      <span className="ym-part ym-white" style={{ clipPath: `url(#${clip})` }}>
        <span
          // At work a lone eye's pupil rests far from its usual place. A new pose starts it over, or
          // one that follows the pointer would dart there and glide back.
          key={lone ? face : undefined}
          className="ym-part ym-pupil"
          style={
            {
              '--pr': span(view, r * 0.28 * EYE),
              // From where it rests to the middle of the eye.
              '--mx': span(view, (x - p.x - dx) * EYE),
              '--my': span(view, (y - p.y - dy) * EYE),
            } as CSSProperties
          }
        >
          <svg viewBox={box}>
            <g transform={`${around(x, y, EYE)} translate(${f(dx)} ${f(dy)})`}>
              <path d={eye.pupil} fill={INK} />
              <circle
                cx={f(p.x - pr * 0.36)}
                cy={f(p.y - pr * 0.4)}
                r={f(pr * 0.26)}
                fill={PAPER}
              />
            </g>
          </svg>
        </span>
        {face === 'working' && !lone && (
          <svg className="ym-part" viewBox={box}>
            <rect x={view.x} y={view.y} width={view.s} height={f(lidY - view.y)} fill={BODY} />
          </svg>
        )}
      </span>
    </span>
  )
}

/* ---------- Details ---------- */

function Patches({ preset, rig }: { preset: BotAvatarPreset; rig: GeoRig }) {
  const clip = useId()
  if (!rig.patches) return null
  return (
    <>
      <clipPath id={clip}>
        <path d={monsters[preset].body} />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        {rig.patches.map((patch, i) => {
          if ('path' in patch) return <path key={i} d={patch.path} fill={PAPER} />
          const fill = tint(BODY, patch.tint)
          if ('ellipse' in patch) {
            const [cx, cy, rx, ry] = patch.ellipse
            return <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} fill={fill} />
          }
          if ('circle' in patch) {
            const [cx, cy, r] = patch.circle
            return <circle key={i} cx={cx} cy={cy} r={r} fill={fill} />
          }
          const [x, y, width, height] = patch.rect
          return <rect key={i} x={x} y={y} width={width} height={height} fill={fill} />
        })}
      </g>
    </>
  )
}

const CACTUS_TICKS = [
  [104, 206, -14, -8],
  [410, 214, 14, -8],
  [234, 124, -10, -12],
  [284, 116, 10, -12],
  [200, 404, -14, 6],
  [318, 398, 14, 6],
  [92, 262, -14, 4],
  [426, 266, 14, 4],
] as const

function Extras({ rig }: { rig: GeoRig }) {
  if (rig.extras === 'cactus') {
    return (
      <>
        {CACTUS_TICKS.map(([x, y, dx, dy]) => (
          <path
            key={`${x} ${y}`}
            d={`M${x} ${y}l${dx} ${dy}`}
            stroke={tint(BODY, 0.5)}
            strokeWidth={9}
            strokeLinecap="round"
          />
        ))}
        <circle cx={240} cy={70} r={20} fill={BLUSH} />
        <circle cx={276} cy={70} r={20} fill={BLUSH} />
        <circle cx={258} cy={52} r={20} fill={BLUSH} />
        <circle cx={258} cy={65} r={12} fill={PAPER} />
      </>
    )
  }
  if (rig.extras === 'cheeks') {
    return (
      <>
        <ellipse cx={110} cy={298} rx={30} ry={19} fill={BLUSH} opacity={0.45} />
        <ellipse cx={406} cy={298} rx={30} ry={19} fill={BLUSH} opacity={0.45} />
      </>
    )
  }
  return null
}

/* ---------- The figure ---------- */

/**
 * One geometric monster, a little inside the tile, nearly filling it when `compact`. `mood` puts
 * on a face for a moment.
 */
export function GeoFigure({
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
  const view = geoView(compact)
  const m = monsters[preset]
  const rig = GEO_RIG[preset]
  const face: Pose = mood ? MOOD_POSE[mood] : state === 'unread' ? 'done' : state
  return (
    <span className="ym-part ym-fig">
      <span className="ym-part ym-body">
        <svg viewBox={viewBox(view)}>
          <path d={m.body} fill={BODY} />
          <Patches preset={preset} rig={rig} />
          <Extras rig={rig} />
          <Mouth preset={preset} face={mood === 'yawn' ? 'needs' : face} dizzy={mood === 'dizzy'} />
        </svg>
        {m.eyes.map((eye, i) =>
          mood === 'dizzy' ? (
            <DizzyEye key={eye.x} eye={eye} view={view} />
          ) : face === 'paused' || face === 'done' ? (
            <ShutEye key={eye.x} eye={eye} happy={face === 'done'} view={view} />
          ) : (
            <OpenEye
              key={eye.x}
              eye={eye}
              pupil={rig.pupils[i]!}
              lone={m.eyes.length === 1}
              face={face}
              view={view}
            />
          ),
        )}
      </span>
    </span>
  )
}
