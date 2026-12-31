import { HULL_CORNER, WATER_OVERLAP, type BoatFrame } from './boat'
import type { PetWear } from './days'

type Pen = CanvasRenderingContext2D
const WIDTH = 150
const HEIGHT = 92
const MAX_SCALE = 4 // At most 600 x 368 physical pixels, independent of page zoom.
const LINE = 72
const FOOT = -11.4
const TAU = 2 * Math.PI

function paints(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas)
  const ink = (name: string) => style.getPropertyValue(`--brand-boat-${name}`).trim()
  return {
    paper: ink('paper'),
    fold: ink('fold'),
    shade: ink('shade'),
    edge: ink('edge'),
    sail: ink('sail'),
    back: ink('back'),
    seam: ink('seam'),
    sun: ink('sun'),
    spring: ink('spring'),
    red: ink('red'),
    lamp: ink('lamp'),
    glow: ink('glow'),
    water: ink('water'),
    wake: ink('wake'),
  }
}
type Paints = ReturnType<typeof paints>

function water(g: Pen, p: BoatFrame, fade: CanvasGradient) {
  g.strokeStyle = fade
  for (const offset of [0, 3]) {
    g.globalAlpha = offset ? 0.5 : 1
    g.lineWidth = offset ? 1.05 : 1.35
    const height = p.chop * (offset ? 0.95 : 1.25)
    g.beginPath()
    g.moveTo(-48, offset)
    for (let x = -46; x <= 48; x += 2) {
      const phase = (p.x + x) * 0.2 + p.time * 2.1 + offset
      g.lineTo(x, offset + height * Math.sin(phase) * Math.cos((Math.PI * x) / 96))
    }
    g.stroke()
  }
  g.globalAlpha = 1
}

function sunrise(g: Pen, ink: string) {
  g.strokeStyle = ink
  g.lineWidth = 0.95
  const y = FOOT - 11
  g.beginPath()
  g.arc(0, y, 4.4, Math.PI, TAU)
  for (let i = 1; i <= 5; i++) {
    const a = Math.PI + (i * Math.PI) / 6
    const length = i % 2 ? 8.6 : 10
    g.moveTo(6.4 * Math.cos(a), y + 6.4 * Math.sin(a))
    g.lineTo(length * Math.cos(a), y + length * Math.sin(a))
  }
  g.stroke()
}

function sail(g: Pen, c: Paints, p: BoatFrame, wear?: PetWear) {
  const top = -48 + 44 * 0.62 * p.lower
  const middle = (top + FOOT) / 2
  const bow = 5.2 * p.wind
  const spring = wear === 'spring'
  const side = (ink: string, x: number, y: number, foot: number) => {
    g.fillStyle = ink
    g.beginPath()
    g.moveTo(0, top)
    g.quadraticCurveTo(x, middle - y, foot, FOOT)
    g.lineTo(0, FOOT + 0.6)
    g.closePath()
    g.fill()
  }
  side(spring ? c.spring : c.sail, -8 - bow, 2, -16.4)
  side(spring ? c.red : c.back, 8.6 - bow * 0.5, 1, 16.4)
  g.strokeStyle = c.seam
  g.lineWidth = 0.9
  g.beginPath()
  g.moveTo(0, top + 0.6)
  g.quadraticCurveTo(-0.3 * bow, middle, 0, FOOT)
  g.stroke()
  if (spring || wear === 'newyear') {
    g.globalAlpha = 1 - p.lower
    sunrise(g, c.sun)
    g.globalAlpha = 1
  }
}

function lantern(g: Pen, c: Paints) {
  g.save()
  g.scale(-1, 1)
  g.translate(-29, -31)
  const glow = g.createRadialGradient(0, 0, 3, 0, 0, 15)
  glow.addColorStop(0, c.glow + '45')
  glow.addColorStop(1, c.glow + '00')
  g.fillStyle = glow
  g.fillRect(-15, -15, 30, 30)

  // The spar starts behind the stern. A short cord runs down to the top cap.
  g.strokeStyle = c.red
  g.lineWidth = 1
  g.beginPath()
  g.moveTo(11, 20)
  g.lineTo(9, -8)
  g.lineTo(0, -11)
  g.lineTo(0, -6)
  g.moveTo(0, 6)
  g.lineTo(0, 9)
  g.stroke()
  const paper = g.createRadialGradient(0, -1, 0, 0, 0, 7)
  paper.addColorStop(0, c.sail)
  paper.addColorStop(0.6, c.spring)
  paper.addColorStop(1, c.red)
  g.fillStyle = paper
  g.beginPath()
  g.ellipse(0, 0, 6.8, 6.1, 0, 0, TAU)
  g.fill()
  g.strokeStyle = c.lamp + 'a0'
  g.lineWidth = 0.65
  g.beginPath()
  g.ellipse(0, 0, 3.5, 6, 0, 0, TAU)
  g.stroke()
  g.fillStyle = c.lamp
  g.fillRect(-2.5, -6.7, 5, 1.5)
  g.fillRect(-2.5, 5.2, 5, 1.5)
  g.restore()
}

function hull(g: Pen, c: Paints) {
  const { x, y } = HULL_CORNER
  for (const side of [-1, 1]) {
    g.fillStyle = side < 0 ? c.fold : c.paper
    g.beginPath()
    g.moveTo(side * 26, -13.4)
    g.lineTo(0, -10.4)
    g.lineTo(0, y)
    g.lineTo(side * x, y)
    g.fill()
    g.fillStyle = side < 0 ? c.shade : c.fold
    g.beginPath()
    g.moveTo(0, -7.4)
    g.lineTo(side * x, y)
    g.lineTo(0, y)
    g.fill()
  }
  g.strokeStyle = c.edge
  g.lineWidth = 0.7
  g.beginPath()
  g.moveTo(-x, y)
  g.lineTo(-26, -13.4)
  g.lineTo(0, -10.4)
  g.lineTo(26, -13.4)
  g.lineTo(x, y)
  g.moveTo(0, -10.4)
  g.lineTo(0, y)
  g.stroke()
}

/** Keep the waterline fixed inside a small moving canvas, even while the hull rolls. */
export function boatPainter(canvas: HTMLCanvasElement, scale: number, wear?: PetWear) {
  const ratio = Math.min(scale, MAX_SCALE)
  canvas.width = Math.round(WIDTH * ratio)
  canvas.height = Math.round(HEIGHT * ratio)
  const g = canvas.getContext('2d')
  if (!g) return () => {}
  g.scale(canvas.width / WIDTH, canvas.height / HEIGHT)
  g.translate(WIDTH / 2, LINE)
  g.lineCap = g.lineJoin = 'round'
  const c = paints(canvas)
  const fade = g.createLinearGradient(-48, 0, 48, 0)
  fade.addColorStop(0, c.water + '00')
  fade.addColorStop(0.22, c.water + 'd9')
  fade.addColorStop(0.5, c.water)
  fade.addColorStop(0.78, c.water + 'd9')
  fade.addColorStop(1, c.water + '00')
  return (p: BoatFrame) => {
    g.clearRect(-WIDTH / 2, -LINE, WIDTH, HEIGHT)
    water(g, p, fade)
    g.save()
    g.beginPath()
    g.rect(-WIDTH / 2, -LINE, WIDTH, LINE + WATER_OVERLAP)
    g.clip()
    g.translate(0, p.y)
    g.rotate(p.roll)
    g.scale(p.turn, 1)
    if (p.lower > 0.02) {
      const light = g.createRadialGradient(0, -16, 1, 0, -16, 25)
      light.addColorStop(0, c.glow + '80')
      light.addColorStop(1, c.glow + '00')
      g.globalAlpha = p.lower
      g.fillStyle = light
      g.fillRect(-26, -42, 52, 43)
      g.fillStyle = c.lamp
      g.beginPath()
      g.arc(-19.6, -15.6, 1.9, 0, TAU)
      g.fill()
      g.globalAlpha = 1
    }
    sail(g, c, p, wear)
    if (wear === 'lantern') lantern(g, c)
    hull(g, c)
    g.restore()
    g.strokeStyle = c.wake
    g.lineWidth = 1
    for (const ring of p.ripples) {
      const age = (p.time - ring.at) / 0.7
      if (age < 0 || age >= 1) continue
      const offset = ring.x - p.x
      if (Math.abs(offset) >= WIDTH / 2) continue
      g.globalAlpha = (1 - age) * 0.75 * Math.min(1, (WIDTH / 2 - Math.abs(offset)) / 28)
      g.beginPath()
      g.ellipse(
        offset,
        0.3,
        ring.radius * (0.4 + age * 2.2),
        1.5 - 0.6 * age,
        0,
        1.02 * Math.PI,
        1.98 * Math.PI,
      )
      g.stroke()
      if (ring.splash && age < 0.72) {
        const progress = age / 0.72
        const rise = 4 * progress * (1 - progress)
        g.globalAlpha = 0.9 * rise
        g.fillStyle = c.wake
        for (let i = 0; i < 3; i++) {
          const x = offset + ring.splash * (11 + (16 + 10 * i) * progress)
          const y = -(i === 1 ? 10 : 6 - i) * rise
          g.beginPath()
          g.ellipse(x, y, 0.95, i === 1 ? 1.9 : 1.25, ring.splash * 0.6, 0, TAU)
          g.fill()
        }
      }
    }
    g.globalAlpha = 1
  }
}
