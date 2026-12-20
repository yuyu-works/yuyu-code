// Felt for the plush set, drawn on a canvas once per shape: a mask of the shape and its fuzzy edge
// of fibres, which the body color shows through, and the light, pile and fibres laid over it in
// white and a deep shade. The pair is the same for every color, so one shape costs two images
// however many Bots and colors use it. Shapes are drawn one at a time in short slices while the
// page is idle: a whole shape takes tens of milliseconds, which would stall the figures' motion.
import { useEffect, useSyncExternalStore } from 'react'
import type { BotAvatarPreset } from '@shared/bots'
import { PLUSH } from './rig'

/** How far the canvas reaches past the 512 grid on each side, for fibres past the outline. */
export const FELT_PAD = 44
const SIZE = 256

export interface Felt {
  /** The shape with its fuzzy edge, as a mask. */
  dye: string
  /** Light and shade to lay over the dyed shape. */
  shade: string
}

const made = new Map<BotAvatarPreset, Felt>()
/** Shapes asked for once: a shape that fails to draw stays flat rather than being tried again. */
const asked = new Set<BotAvatarPreset>()
const queued = new Set<BotAvatarPreset>()
const listeners = new Set<() => void>()
let version = 0

function rng(seed: number) {
  let s = (seed * 9301 + 49297) % 2147483647
  if (s <= 0) s += 2147483646
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

const hash = (text: string) => [...text].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 1000003, 7)

/** A token's color as #rrggbbaa at `alpha`, read back through a canvas so any CSS color works. */
function withAlpha(probe: CanvasRenderingContext2D, color: string, alpha: number): string {
  probe.fillStyle = color
  const hex = probe.fillStyle
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, '0')
  return /^#[\da-f]{6}$/i.test(hex) ? `${hex}${a}` : hex
}

/** Drawing a felt: each step is short enough to run between two frames. */
type Steps = Generator<void, Promise<Felt> | null, void>

function* paint(preset: BotAvatarPreset): Steps {
  const shape = PLUSH[preset]
  const root = getComputedStyle(document.documentElement)
  const light = root.getPropertyValue('--bot-figure-light').trim()
  const deep = root.getPropertyValue('--bot-figure-felt-shade').trim()
  const ink = root.getPropertyValue('--bot-figure-ink').trim()
  const dyeCanvas = document.createElement('canvas')
  const shadeCanvas = document.createElement('canvas')
  dyeCanvas.width = dyeCanvas.height = shadeCanvas.width = shadeCanvas.height = SIZE
  const dye = dyeCanvas.getContext('2d')
  const g = shadeCanvas.getContext('2d')
  if (!dye || !g || !light || !deep || !ink) return null
  const k = SIZE / (512 + FELT_PAD * 2)
  for (const c of [dye, g]) c.setTransform(k, 0, 0, k, FELT_PAD * k, FELT_PAD * k)
  const body = new Path2D(shape.d)
  const [bx, by, bw, bh] = shape.box
  const R = rng(hash(`plush-${preset}`))
  const tone = (color: string, alpha: number) => withAlpha(g, color, alpha)

  dye.fillStyle = ink
  dye.fill(body)

  g.save()
  g.clip(body)
  // Light from the top left, shade toward the far edge.
  const cx = bx + bw * 0.36
  const cy = by + bh * 0.26
  const rad = Math.max(bw, bh) * 0.95
  const lit = g.createRadialGradient(cx, cy, rad * 0.02, cx, cy, rad)
  lit.addColorStop(0, tone(light, 0.36))
  lit.addColorStop(0.5, tone(light, 0))
  lit.addColorStop(0.5, tone(deep, 0))
  lit.addColorStop(1, tone(deep, 0.34))
  g.fillStyle = lit
  g.fillRect(bx - 20, by - 20, bw + 40, bh + 40)
  // Uneven pile: big soft light and dark patches.
  for (let i = 0; i < 30; i++) {
    const x = bx + R() * bw
    const y = by + R() * bh
    const r = 18 + R() * 46
    const isLight = R() < 0.5
    const patch = g.createRadialGradient(x, y, 0, x, y, r)
    patch.addColorStop(0, isLight ? tone(light, 0.09) : tone(ink, 0.07))
    patch.addColorStop(1, isLight ? tone(light, 0) : tone(ink, 0))
    g.fillStyle = patch
    g.fillRect(x - r, y - r, 2 * r, 2 * r)
  }
  // Short fibres all over.
  g.lineCap = 'round'
  const fibres = Math.round((bw * bh) / 14)
  for (let i = 0; i < fibres; i++) {
    if (i % 200 === 199) yield
    const x = bx - 6 + R() * (bw + 12)
    const y = by - 6 + R() * (bh + 12)
    const a = R() * Math.PI * 2
    const len = 3 + R() * 9
    const isLight = R() < 0.52
    g.globalAlpha = isLight ? 0.08 + R() * 0.16 : 0.06 + R() * 0.12
    g.strokeStyle = isLight ? light : ink
    g.lineWidth = 0.8 + R() * 1.2
    g.beginPath()
    g.moveTo(x, y)
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len)
    g.stroke()
  }
  g.globalAlpha = 1
  // A little shade where it sits, a sheen where the light hits.
  const low = g.createLinearGradient(0, by + bh * 0.5, 0, by + bh)
  low.addColorStop(0, tone(ink, 0))
  low.addColorStop(1, tone(ink, 0.16))
  g.fillStyle = low
  g.fillRect(bx - 20, by, bw + 40, bh + 20)
  const sheen = g.createRadialGradient(cx, cy, 0, cx, cy, rad * 0.42)
  sheen.addColorStop(0, tone(light, 0.16))
  sheen.addColorStop(1, tone(light, 0))
  g.fillStyle = sheen
  g.fillRect(bx - 20, by - 20, bw + 40, bh + 40)
  g.restore()

  // The fuzzy edge: fibres from just inside the outline standing out past it, dyed through the
  // mask and lit like the body around them.
  const NS = 'http://www.w3.org/2000/svg'
  const host = document.createElementNS(NS, 'svg')
  host.setAttribute('width', '0')
  host.setAttribute('height', '0')
  host.setAttribute('aria-hidden', 'true')
  // It stays in the page across the slices below, so it must not show, take clicks or add scroll.
  host.style.cssText = 'position:absolute;top:0;left:0;visibility:hidden;pointer-events:none'
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', shape.d)
  host.append(path)
  document.body.append(host)
  try {
    const length = path.getTotalLength()
    for (let s = 0, n = 1; s < length; s += 1.6, n += 1) {
      if (n % 20 === 0) yield
      const a = path.getPointAtLength(s)
      const b = path.getPointAtLength(Math.min(length, s + 1.2))
      let nx = b.y - a.y
      let ny = -(b.x - a.x)
      const nl = Math.hypot(nx, ny) || 1
      nx /= nl
      ny /= nl
      // isPointInPath takes canvas pixels and applies the transform to the path.
      if (dye.isPointInPath(body, (a.x + nx * 3 + FELT_PAD) * k, (a.y + ny * 3 + FELT_PAD) * k)) {
        nx = -nx
        ny = -ny
      }
      const t = Math.min(1, Math.max(0, ((a.x - bx) / bw) * 0.35 + ((a.y - by) / bh) * 0.65))
      const dark = 0.2 + t * 0.72
      for (let j = 0; j < 3; j++) {
        const back = R() * 6
        const angle = Math.atan2(ny, nx) + (R() - 0.5) * 1.9
        const len = 3 + R() * 10
        const x0 = a.x - nx * back
        const y0 = a.y - ny * back
        const x1 = x0 + Math.cos(angle) * len
        const y1 = y0 + Math.sin(angle) * len
        const alpha = 0.3 + R() * 0.5
        const width = 0.9 + R() * 1.4
        const bright = R() < 0.25
        for (const [c, color, strength] of [
          [dye, ink, alpha],
          [g, light, alpha * (bright ? 0.5 : 0.36 * (1 - dark))],
          [g, deep, alpha * 0.34 * dark],
        ] as const) {
          c.globalAlpha = strength
          c.strokeStyle = color
          c.lineWidth = width
          c.lineCap = 'round'
          c.beginPath()
          c.moveTo(x0, y0)
          c.lineTo(x1, y1)
          c.stroke()
        }
      }
    }
  } finally {
    host.remove()
  }
  const url = (canvas: HTMLCanvasElement) =>
    new Promise<string>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject()), 'image/png'),
    )
  return Promise.all([url(dyeCanvas), url(shadeCanvas)]).then(([dyeUrl, shadeUrl]) => ({
    dye: dyeUrl,
    shade: shadeUrl,
  }))
}

const idle = (run: (deadline?: IdleDeadline) => void) =>
  typeof window.requestIdleCallback === 'function'
    ? window.requestIdleCallback(run, { timeout: 2000 })
    : window.setTimeout(run, 60)

/** Runs `steps` in idle periods, at least one step each, as many as the period has room for. */
function drain(steps: Steps, done: (felt: Promise<Felt> | null) => void) {
  idle((deadline) => {
    const until = performance.now() + 4
    const room = () => (deadline ? deadline.timeRemaining() > 2 : performance.now() < until)
    let step: IteratorResult<void, Promise<Felt> | null>
    try {
      do {
        step = steps.next()
      } while (!step.done && room())
    } catch {
      done(null)
      return
    }
    if (step.done) done(step.value)
    else drain(steps, done)
  })
}

let busy = false
function pump() {
  if (busy) return
  const next = queued.values().next()
  if (next.done) return
  busy = true
  const preset = next.value
  queued.delete(preset)
  drain(paint(preset), (pending) => {
    void (pending ?? Promise.resolve(null))
      .then((felt) => {
        if (!felt) return
        made.set(preset, felt)
        version += 1
        for (const listener of listeners) listener()
      })
      .catch(() => {})
      .finally(() => {
        busy = false
        pump()
      })
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => version

/** The felt for a plush shape, or null until it is drawn; the flat shape stands in till then. */
export function useFelt(preset: BotAvatarPreset): Felt | null {
  useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => {
    if (asked.has(preset)) return
    asked.add(preset)
    queued.add(preset)
    pump()
  }, [preset])
  return made.get(preset) ?? null
}
