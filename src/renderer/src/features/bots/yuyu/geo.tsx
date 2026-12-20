// The geometric monsters: the twelve flat figures with a face for every state, a light patch of
// their own, short arms and feet, props that say what the Bot is doing and an outfit to pick.
// Every part that moves is a layer of its own, so CSS moves it on the compositor.
import { useId, type CSSProperties } from 'react'
import type { BotAvatarOutfit, BotAvatarPreset } from '@shared/bots'
import monsters from './monsters.json'
import {
  ACCENT,
  at,
  BLUSH,
  BODY,
  f,
  GOLD,
  INK,
  LIGHT,
  PAPER,
  shade,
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

const MOOD_POSE: Record<FigureMood, Pose> = { surprised: 'needs', happy: 'done', dizzy: 'idle' }

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)
const center = ([x, y, w, h]: readonly number[]) => ({ x: x + w / 2, y: y + h / 2, w, h })

/* ---------- Face ---------- */

function mouthSpot(m: Monster, rig: GeoRig) {
  if (rig.mouth) return center(rig.mouth)
  const xs = m.eyes.map((e) => e.x)
  const r = Math.max(...m.eyes.map((e) => e.radius))
  const [, top, , height] = rig.body
  const y = Math.min(Math.max(...m.eyes.map((e) => e.y)) + 1.55 * r, top + height * 0.86)
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y, w: 110, h: 0 }
}

function Mouth({ preset, face, dizzy }: { preset: BotAvatarPreset; face: Pose; dizzy: boolean }) {
  const m = monsters[preset]
  const own = (
    <>
      {'mouth' in m && <path d={m.mouth} fill={INK} />}
      {'tooth' in m && <path d={m.tooth} fill={PAPER} />}
    </>
  )
  // The three-eyed one has no room for a mouth.
  if (preset === 'elephant') return own
  const { x, y, w } = mouthSpot(m, GEO_RIG[preset])
  if (dizzy) {
    const q = f(w * 0.2)
    const d = `M${f(x - w * 0.4)} ${f(y)}q${f(w * 0.1)} -14 ${q} 0t${q} 0t${q} 0t${q} 0`
    return <path d={d} stroke={INK} strokeWidth={12} strokeLinecap="round" fill="none" />
  }
  if (face === 'idle' || face === 'working') return own
  if (face === 'needs') {
    const rx = clamp(w * 0.2, 16, 26)
    return <ellipse cx={f(x)} cy={f(y)} rx={f(rx)} ry={f(rx * 1.25)} fill={INK} />
  }
  if (face === 'paused') {
    const hw = clamp(w * 0.22, 18, 30)
    const d = `M${f(x - hw)} ${f(y)}H${f(x + hw)}`
    return <path d={d} stroke={INK} strokeWidth={13} strokeLinecap="round" />
  }
  const hw = clamp(w * 0.5, 44, 70)
  const hh = hw * 0.95
  const open = `M${f(x - hw)} ${f(y - hh * 0.25)}Q${f(x)} ${f(y + hh)} ${f(x + hw)} ${f(y - hh * 0.25)}Z`
  const tongue =
    `M${f(x - hw * 0.5)} ${f(y + hh * 0.42)}Q${f(x)} ${f(y + hh * 0.12)} ${f(x + hw * 0.5)} ${f(y + hh * 0.42)}` +
    `Q${f(x + hw * 0.25)} ${f(y + hh * 0.62)} ${f(x)} ${f(y + hh * 0.62)}` +
    `Q${f(x - hw * 0.25)} ${f(y + hh * 0.62)} ${f(x - hw * 0.5)} ${f(y + hh * 0.42)}Z`
  return (
    <>
      <path d={open} fill={INK} stroke={INK} strokeWidth={8} strokeLinejoin="round" />
      <path d={tongue} fill={BLUSH} />
    </>
  )
}

function Cheeks({ m }: { m: Monster }) {
  const r = Math.max(...m.eyes.map((e) => e.radius))
  const xs = m.eyes.map((e) => e.x)
  const y = Math.max(...m.eyes.map((e) => e.y)) + r * 1.05
  const one = m.eyes.length === 1
  const left = one ? xs[0]! - r * 1.05 : Math.min(...xs) - r * 0.35
  const right = one ? xs[0]! + r * 1.05 : Math.max(...xs) + r * 0.35
  const rx = Math.max(22, r * 0.4)
  return (
    <>
      {[left, right].map((cx) => (
        <ellipse
          key={cx}
          cx={f(cx)}
          cy={f(y)}
          rx={f(rx)}
          ry={f(rx * 0.62)}
          fill={BLUSH}
          opacity={0.6}
        />
      ))}
    </>
  )
}

/** A shut eye: a lid when paused, a smile when done. One-eyed figures smile with a cheek cut. */
function ShutEye({ eye, happy, view }: { eye: Eye; happy: boolean; view: View }) {
  const clip = useId()
  if (happy && 'smile' in eye) {
    // Cutting the eye, rather than painting the cheek over it, leaves no pale fringe.
    const { cheekX: cx, cheekY: cy, cheekRadius: cr, pupilY } = eye.smile
    const cheek = `M${cx - cr} ${cy}a${cr} ${cr} 0 1 0 ${2 * cr} 0a${cr} ${cr} 0 1 0 ${-2 * cr} 0Z`
    return (
      <svg className="ym-part" viewBox={viewBox(view)}>
        <clipPath id={clip}>
          <path d={eye.white} />
        </clipPath>
        <clipPath id={`${clip}-cheek`}>
          <path d={`M-100 -100H612V612H-100Z${cheek}`} clipRule="evenodd" />
        </clipPath>
        <g clipPath={`url(#${clip}-cheek)`}>
          <path d={eye.white} fill={PAPER} />
          <g clipPath={`url(#${clip})`}>
            <path d={eye.pupil} fill={INK} transform={`translate(0 ${pupilY})`} />
          </g>
        </g>
      </svg>
    )
  }
  const { x, y, radius: r } = eye
  const bend = happy ? -r : r
  const end = y - 0.15 * bend
  const d = `M${f(x - r * 0.66)} ${f(end)}Q${x} ${f(y + 0.6 * bend)} ${f(x + r * 0.66)} ${f(end)}`
  return (
    <svg className="ym-part" viewBox={viewBox(view)}>
      <path
        d={d}
        stroke={INK}
        strokeWidth={f(Math.max(12, r * 0.18))}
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
      <path d={eye.white} fill={PAPER} />
      <path
        d={d}
        stroke={INK}
        strokeWidth={f(Math.max(9, r * 0.13))}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}

/**
 * An open eye in layers: the eye blinks, the pupil glances inside the white. Working, the lid
 * drops and the pupil looks down at the laptop; needing you, the eye widens and stares.
 */
function OpenEye({
  eye,
  pupil,
  face,
  view,
}: {
  eye: Eye
  pupil: readonly number[]
  face: Pose
  view: View
}) {
  const clip = useId()
  const { x, y, radius: r } = eye
  const p = center(pupil)
  let dx = 0
  let dy = 0
  if (face === 'working') {
    dx = -0.3 * r
    dy = 0.34 * r
  } else if (face === 'needs') {
    dx = (x - p.x) * 0.85
    dy = (y - p.y) * 0.85
  }
  const pr = p.w / 2
  const lidY = y - r + 2 * r * 0.32
  const box = viewBox(view)
  return (
    <span
      className="ym-part ym-eye"
      style={{
        transformOrigin: at(view, x, y),
        transform: face === 'needs' ? 'scale(1.1, 1.14)' : undefined,
      }}
    >
      <svg className="ym-defs" aria-hidden>
        <clipPath id={clip} clipPathUnits="objectBoundingBox">
          <path d={eye.white} transform={`scale(${1 / view.s}) translate(${-view.x} ${-view.y})`} />
        </clipPath>
      </svg>
      <span className="ym-part ym-white" style={{ clipPath: `url(#${clip})` }}>
        <span
          className="ym-part ym-pupil"
          style={{ '--pr': span(view, r * 0.28) } as CSSProperties}
        >
          <svg viewBox={box}>
            <g transform={`translate(${f(dx)} ${f(dy)})`}>
              <path d={eye.pupil} fill={INK} />
              <circle
                cx={f(p.x - pr * 0.36)}
                cy={f(p.y - pr * 0.4)}
                r={f(pr * 0.28)}
                fill={PAPER}
              />
            </g>
          </svg>
        </span>
        {face === 'working' && (
          <svg className="ym-part" viewBox={box}>
            <rect x={view.x} y={view.y} width={view.s} height={f(lidY - view.y)} fill={BODY} />
            <path
              d={`M${view.x} ${f(lidY)}H${view.x + view.s}`}
              stroke={INK}
              strokeWidth={f(Math.max(9, r * 0.13))}
            />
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

function Extras({ rig, face, hatOn }: { rig: GeoRig; face: Pose; hatOn: boolean }) {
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
        {!hatOn && (
          <>
            <circle cx={240} cy={70} r={20} fill={BLUSH} />
            <circle cx={276} cy={70} r={20} fill={BLUSH} />
            <circle cx={258} cy={52} r={20} fill={BLUSH} />
            <circle cx={258} cy={65} r={12} fill={PAPER} />
          </>
        )}
      </>
    )
  }
  if (rig.extras === 'cheeks' && face !== 'done') {
    return (
      <>
        <ellipse cx={110} cy={298} rx={30} ry={19} fill={BLUSH} opacity={0.7} />
        <ellipse cx={406} cy={298} rx={30} ry={19} fill={BLUSH} opacity={0.7} />
      </>
    )
  }
  return null
}

/* ---------- Arms and feet ---------- */

const HAND: Record<Pose, (side: number) => readonly [number, number]> = {
  idle: (s) => [s * 50, 72],
  working: (s) => [-s * 74, 92],
  needs: (s) => (s > 0 ? [46, -150] : [-48, 74]),
  paused: (s) => [s * 18, 96],
  done: (s) => [s * 80, -124],
}

/** Both arms, each a layer that swings from its shoulder: typing, waving or cheering. */
function Arms({ rig, pose, front, view }: { rig: GeoRig; pose: Pose; front: boolean; view: View }) {
  if (!rig.shoulders) return null
  const [lx, ly, rx, ry] = rig.shoulders
  const color = front ? shade(BODY, 0.13) : BODY
  return (
    <>
      {(
        [
          [lx, ly, -1],
          [rx, ry, 1],
        ] as const
      ).map(([x, y, s]) => {
        const [dx, dy] = HAND[pose](s)
        const mx = x + dx * 0.5 + s * 18 * (dy < 0 ? 1 : 0.4)
        const my = y + dy * 0.5 - (dy < 0 ? 0 : 6)
        const move =
          pose === 'working'
            ? 'type'
            : pose === 'done'
              ? 'cheer'
              : pose === 'needs' && s > 0
                ? 'wave'
                : undefined
        return (
          <svg
            key={s}
            className="ym-part ym-arm"
            viewBox={viewBox(view)}
            data-move={move}
            data-side={s > 0 ? 'right' : 'left'}
            style={{ transformOrigin: at(view, x, y), '--side': s } as CSSProperties}
          >
            <path
              d={`M${x} ${y}Q${f(mx)} ${f(my)} ${f(x + dx)} ${f(y + dy)}`}
              stroke={color}
              strokeWidth={rig.armWidth ?? 46}
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        )
      })}
    </>
  )
}

function Feet({ feet }: { feet: NonNullable<GeoRig['feet']> }) {
  const [lx, rx, y, r] = feet
  return (
    <>
      {[lx, rx].map((x) => (
        <ellipse key={x} cx={x} cy={y} rx={r} ry={f(r * 0.56)} fill={shade(BODY, 0.2)} />
      ))}
    </>
  )
}

/* ---------- Props ---------- */

function Laptop({ spot: [cx, top, w] }: { spot: GeoRig['laptop'] }) {
  const x = cx - w / 2
  const h = 86
  const fy = top + 42
  const fish =
    `M${f(cx - 26)} ${fy}Q${f(cx - 4)} ${fy - 20} ${f(cx + 14)} ${fy}Q${f(cx - 4)} ${fy + 20} ${f(cx - 26)} ${fy}Z` +
    `M${f(cx + 10)} ${fy}L${f(cx + 28)} ${fy - 13}V${fy + 13}Z`
  return (
    <>
      <rect x={f(x)} y={top} width={w} height={h} rx={16} fill={PAPER} />
      <rect
        x={f(x + 3)}
        y={top + 3}
        width={w - 6}
        height={h - 6}
        rx={14}
        fill="none"
        stroke={INK}
        strokeOpacity={0.12}
        strokeWidth={6}
      />
      <path d={fish} fill={tint(BODY, 0.25)} />
      <rect x={f(x - 22)} y={top + h - 4} width={w + 44} height={18} rx={9} fill={INK} />
    </>
  )
}

const star = (x: number, y: number, s: number) =>
  `M${f(x)} ${f(y - s)}Q${f(x)} ${f(y)} ${f(x + s)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y + s)}` +
  `Q${f(x)} ${f(y)} ${f(x - s)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y - s)}Z`

/** What floats beside the figure: a "!" bubble, a "z" or stars. Each moves on its own. */
function Props({ rig, pose, view }: { rig: GeoRig; pose: Pose; view: View }) {
  const box = viewBox(view)
  const [x, y] = rig.pop
  if (pose === 'needs') {
    return (
      <svg
        className="ym-part ym-ask"
        viewBox={box}
        style={{ transformOrigin: at(view, x - 36.6, y + 70.9) }}
      >
        <path
          d={`M${x - 34} ${y + 40}L${x - 62} ${y + 78}L${x - 4} ${y + 56}Z`}
          fill={PAPER}
          stroke="currentColor"
          strokeWidth={10}
          strokeLinejoin="round"
        />
        <circle cx={x} cy={y} r={60} fill={PAPER} stroke="currentColor" strokeWidth={10} />
        <path d={`M${x - 30} ${y + 40}L${x - 44} ${y + 58}`} stroke={PAPER} strokeWidth={14} />
        <path d={`M${x} ${y - 32}V${y + 6}`} stroke={INK} strokeWidth={20} strokeLinecap="round" />
        <circle cx={x} cy={y + 32} r={11} fill={INK} />
      </svg>
    )
  }
  if (pose === 'paused') {
    return (
      <svg
        className="ym-part ym-z"
        viewBox={box}
        style={{ transformOrigin: at(view, x - 2, y + 4) }}
      >
        <g
          fill="none"
          stroke="currentColor"
          strokeWidth={13}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={`M${x - 44} ${y + 8}h40l-40 44h40`} />
          <path d={`M${x + 12} ${y - 44}h28l-28 30h28`} />
        </g>
      </svg>
    )
  }
  if (pose === 'done') {
    const [bx, by, bw, bh] = rig.body
    const stars = [
      [bx + 6, by + 44, 34, GOLD],
      [bx + bw - 4, by + 6, 46, ACCENT],
      [bx + bw + 14, by + bh - 150, 26, GOLD],
      [bx - 14, by + bh - 112, 22, ACCENT],
    ] as const
    return (
      <>
        {stars.map(([sx, sy, s, fill], i) => (
          <svg
            key={i}
            className="ym-part ym-spark"
            viewBox={box}
            style={{ transformOrigin: at(view, sx, sy), animationDelay: `${i * 0.18}s` }}
          >
            <path d={star(sx, sy, s)} fill={fill} />
          </svg>
        ))}
      </>
    )
  }
  return null
}

/* ---------- Outfits ---------- */

function Glasses({ m, face }: { m: Monster; face: Pose }) {
  const eyes = [...m.eyes].sort((a, b) => a.x - b.x)
  const k = face === 'needs' ? 1.24 : 1.14
  const width = 13
  const first = eyes[0]!
  const last = eyes[eyes.length - 1]!
  return (
    <>
      {eyes.map((e) => {
        const r = e.radius * k
        const glint = `M${f(e.x - r * 0.55)} ${f(e.y - r * 0.5)}A${f(r * 0.75)} ${f(r * 0.75)} 0 0 1 ${f(e.x + r * 0.1)} ${f(e.y - r * 0.74)}`
        return (
          <g key={e.x}>
            <circle
              cx={e.x}
              cy={e.y}
              r={f(r)}
              fill={LIGHT}
              fillOpacity={0.16}
              stroke={INK}
              strokeWidth={width}
            />
            <path
              d={glint}
              stroke={LIGHT}
              strokeOpacity={0.75}
              strokeWidth={f(Math.max(7, r * 0.1))}
              strokeLinecap="round"
              fill="none"
            />
          </g>
        )
      })}
      {eyes.slice(1).map((b, i) => {
        const a = eyes[i]!
        const ax = a.x + a.radius * k * 0.92
        const bx = b.x - b.radius * k * 0.92
        const ay = a.y - a.radius * 0.36
        const by = b.y - b.radius * 0.36
        return (
          <path
            key={b.x}
            d={`M${f(ax)} ${f(ay)}Q${f((ax + bx) / 2)} ${f(Math.min(ay, by) - 24)} ${f(bx)} ${f(by)}`}
            stroke={INK}
            strokeWidth={width}
            strokeLinecap="round"
            fill="none"
          />
        )
      })}
      {eyes.length === 1 ? (
        <path
          d={`M${f(first.x + first.radius * k * 0.72)} ${f(first.y + first.radius * k * 0.7)}q${f(first.radius * k * 0.4)} ${f(first.radius * k * 0.8)} ${f(-first.radius * k * 0.1)} ${f(first.radius * k * 1.3)}`}
          stroke={GOLD}
          strokeWidth={8}
          strokeDasharray="1 13"
          strokeLinecap="round"
          fill="none"
        />
      ) : (
        <path
          d={`M${f(first.x - first.radius * k)} ${f(first.y - first.radius * 0.2)}l-30 -12M${f(last.x + last.radius * k)} ${f(last.y - last.radius * 0.2)}l30 -12`}
          stroke={INK}
          strokeWidth={width}
          strokeLinecap="round"
        />
      )}
    </>
  )
}

function Phones({ spot: [cx, ey, hw, ty] }: { spot: GeoRig['phones'] }) {
  const cy = 2 * ty - ey
  return (
    <>
      <path
        d={`M${cx - hw} ${ey - 40}Q${cx} ${cy - 30} ${cx + hw} ${ey - 40}`}
        stroke={INK}
        strokeWidth={22}
        strokeLinecap="round"
        fill="none"
      />
      {[-1, 1].map((s) => {
        const x = cx + s * hw
        return (
          <g key={s}>
            <rect x={f(x - s * 30 - 12)} y={ey - 50} width={24} height={100} rx={12} fill={INK} />
            <rect x={x - 35} y={ey - 64} width={70} height={128} rx={32} fill={ACCENT} />
            <rect
              x={x - 35}
              y={ey - 64}
              width={70}
              height={128}
              rx={32}
              fill="none"
              stroke={shade(ACCENT, 0.25)}
              strokeWidth={7}
            />
          </g>
        )
      })}
    </>
  )
}

function PartyHat({ spot: [x, y, w, tilt] }: { spot: GeoRig['hat'] }) {
  const clip = useId()
  const hw = w / 2
  const h = w * 0.95
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt})`}>
      <clipPath id={clip}>
        <path d={`M${-hw} 0L0 ${f(-h)}L${hw} 0Z`} />
      </clipPath>
      <path
        d={`M${-hw} 0L0 ${f(-h)}L${hw} 0Q0 12 ${-hw} 0Z`}
        fill={ACCENT}
        stroke={ACCENT}
        strokeWidth={8}
        strokeLinejoin="round"
      />
      <g clipPath={`url(#${clip})`} fill={PAPER}>
        <path
          d={`M${-hw} ${f(-h * 0.18)}L${hw} ${f(-h * 0.46)}V${f(-h * 0.32)}L${-hw} ${f(-h * 0.04)}Z`}
        />
        <path
          d={`M${-hw} ${f(-h * 0.56)}L${hw} ${f(-h * 0.84)}V${f(-h * 0.7)}L${-hw} ${f(-h * 0.42)}Z`}
        />
      </g>
      <circle cx={0} cy={f(-h)} r={f(w * 0.14)} fill={PAPER} />
    </g>
  )
}

function Crown({ spot: [x, y, w, tilt] }: { spot: GeoRig['hat'] }) {
  const hw = w / 2
  const h = w * 0.6
  const d =
    `M${-hw} 0V${f(-h * 0.62)}L${f(-hw * 0.48)} ${f(-h * 0.24)}L0 ${f(-h)}` +
    `L${f(hw * 0.48)} ${f(-h * 0.24)}L${hw} ${f(-h * 0.62)}V0Z`
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt})`}>
      <path d={d} fill={GOLD} stroke={shade(GOLD, 0.12)} strokeWidth={7} strokeLinejoin="round" />
      {[-hw, 0, hw].map((tx, i) => (
        <circle
          key={tx}
          cx={f(tx)}
          cy={f(i === 1 ? -h : -h * 0.62)}
          r={f(w * 0.07)}
          fill={tint(GOLD, 0.35)}
        />
      ))}
      <circle cx={0} cy={f(-h * 0.3)} r={f(w * 0.085)} fill="var(--bot-avatar-rose-paper)" />
      {[-1, 1].map((s) => (
        <circle
          key={s}
          cx={f(s * hw * 0.6)}
          cy={f(-h * 0.2)}
          r={f(w * 0.055)}
          fill="var(--bot-avatar-cyan-paper)"
        />
      ))}
    </g>
  )
}

function BowTie({ spot: [x, y, w] }: { spot: GeoRig['neck'] }) {
  const hw = w / 2
  const hh = w * 0.3
  const wings =
    `M${x} ${y}L${x - hw} ${f(y - hh)}Q${x - hw - 10} ${y} ${x - hw} ${f(y + hh)}Z` +
    `M${x} ${y}L${x + hw} ${f(y - hh)}Q${x + hw + 10} ${y} ${x + hw} ${f(y + hh)}Z`
  return (
    <>
      <path d={wings} fill={ACCENT} stroke={ACCENT} strokeWidth={10} strokeLinejoin="round" />
      <rect
        x={f(x - w * 0.14)}
        y={f(y - w * 0.18)}
        width={f(w * 0.28)}
        height={f(w * 0.36)}
        rx={f(w * 0.09)}
        fill={shade(ACCENT, 0.2)}
      />
    </>
  )
}

/** A floppy nightcap for a paused Bot, where a hat would sit. */
function Nightcap({ spot: [x, y, hatW, tilt] }: { spot: GeoRig['hat'] }) {
  const w = hatW * 0.8
  const hw = w * 0.56
  const d =
    `M${f(-hw)} 0C${f(-hw * 0.8)} ${f(-w * 0.95)} ${f(hw * 0.7)} ${f(-w * 1.2)} ${f(hw * 1.7)} ${f(-w * 0.34)}` +
    `C${f(hw * 0.95)} ${f(-w * 0.6)} ${f(hw * 0.55)} ${f(-w * 0.4)} ${f(hw)} 0Z`
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt + 6})`}>
      <path d={d} fill={ACCENT} />
      <rect x={f(-hw - 10)} y={-16} width={f(2 * hw + 20)} height={32} rx={16} fill={PAPER} />
      <circle cx={f(hw * 1.7)} cy={f(-w * 0.34)} r={f(w * 0.14)} fill={PAPER} />
    </g>
  )
}

/* ---------- The figure ---------- */

/**
 * One geometric monster. Below 32 px it keeps only its face and patch: arms, feet, props and the
 * outfit would not read. `mood` puts on a face for a moment and hides the props.
 */
export function GeoFigure({
  preset,
  outfit,
  state,
  mood,
  view,
  compact,
}: {
  preset: BotAvatarPreset
  outfit: BotAvatarOutfit
  state: FigureState
  mood: FigureMood | null
  view: View
  compact: boolean
}) {
  const m = monsters[preset]
  const rig = GEO_RIG[preset]
  const face: Pose = mood ? MOOD_POSE[mood] : state === 'unread' ? 'done' : state
  const pose: Pose = mood ? MOOD_POSE[mood] : state === 'unread' ? 'idle' : state
  const props = !compact && !mood && state !== 'unread'
  const wear = compact ? 'none' : outfit
  const hatOn = wear === 'party' || wear === 'crown'
  const capOn = props && pose === 'paused' && !hatOn
  const box = viewBox(view)
  return (
    <>
      <span className="ym-part ym-fig">
        {!compact && rig.feet && (
          <svg className="ym-part" viewBox={box}>
            <Feet feet={rig.feet} />
          </svg>
        )}
        {!compact && pose !== 'working' && <Arms rig={rig} pose={pose} front={false} view={view} />}
        <span className="ym-part ym-body">
          <svg viewBox={box}>
            <path d={m.body} fill={BODY} />
            <Patches preset={preset} rig={rig} />
            <Extras rig={rig} face={face} hatOn={hatOn || capOn} />
            <Mouth preset={preset} face={face} dizzy={mood === 'dizzy'} />
            {face === 'done' && <Cheeks m={m} />}
          </svg>
          {m.eyes.map((eye, i) =>
            mood === 'dizzy' ? (
              <DizzyEye key={eye.x} eye={eye} view={view} />
            ) : face === 'paused' || face === 'done' ? (
              <ShutEye key={eye.x} eye={eye} happy={face === 'done'} view={view} />
            ) : (
              <OpenEye key={eye.x} eye={eye} pupil={rig.pupils[i]!} face={face} view={view} />
            ),
          )}
          {(wear !== 'none' || capOn) && (
            <svg className="ym-part" viewBox={box}>
              {wear === 'glasses' && <Glasses m={m} face={face} />}
              {wear === 'phones' && <Phones spot={rig.phones} />}
              {wear === 'party' && <PartyHat spot={rig.hat} />}
              {wear === 'crown' && <Crown spot={rig.hat} />}
              {wear === 'bowtie' && <BowTie spot={rig.neck} />}
              {capOn && <Nightcap spot={rig.hat} />}
            </svg>
          )}
        </span>
        {!compact && pose === 'working' && <Arms rig={rig} pose={pose} front view={view} />}
        {props && pose === 'working' && (
          <svg className="ym-part" viewBox={box}>
            <Laptop spot={rig.laptop} />
          </svg>
        )}
      </span>
      {props && <Props rig={rig} pose={pose} view={view} />}
    </>
  )
}
