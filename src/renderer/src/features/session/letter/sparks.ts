// Gold dust, crumbs of wax and small fireworks around the letter, in pixels as the pet is, on one
// canvas behind it and one in front. Nothing runs while none of them is in the air.

interface Spark {
  x: number
  y: number
  /** Pixels a second. */
  vx: number
  vy: number
  /** How fast it falls, and how much the air holds it back. */
  gravity?: number
  drag?: number
  /** Seconds it lives, and has lived. */
  span: number
  age?: number
  size: number
  color: string
  alpha?: number
  /** How fast it twinkles. */
  twinkle?: number
}

interface Layer {
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
  sparks: Spark[]
}

export interface Sparks {
  resize(): void
  /** Lets dust rise behind the letter for as long as it is on. */
  drift(on: boolean): void
  dust(x: number, y: number, count: number, spread: number): void
  crumbs(x: number, y: number): void
  burst(x: number, y: number, tone: number): void
  stop(): void
}

/** The grid sparks sit on. */
const CELL = 2
const TURN = Math.PI * 2
const between = (from: number, to: number) => from + Math.random() * (to - from)
const oneOf = <T>(list: readonly T[], at: number): T => list[at % list.length]!

export function createSparks(behind: HTMLCanvasElement, front: HTMLCanvasElement): Sparks {
  const style = getComputedStyle(behind)
  const ink = (name: string) => style.getPropertyValue(`--letter-${name}`).trim()
  const pale = ink('gold-pale')
  const gold = [pale, ink('spark'), ink('gold'), ink('glint')]
  const wax = [ink('wax'), ink('wax-deep'), ink('wax-pale')]
  const tones = [
    [ink('spark'), ink('gold'), pale],
    [ink('star'), ink('star-deep'), ink('glint')],
    [ink('coral'), ink('coral-deep'), pale],
  ]
  const layers = [behind, front].map((canvas): Layer => ({
    canvas,
    context: canvas.getContext('2d')!,
    sparks: [],
  }))
  const [back, fore] = layers as [Layer, Layer]
  let frame = 0
  let last = 0
  let drifting = false
  let owed = 0

  const wake = () => {
    if (frame) return
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }
  const add = (layer: Layer, spark: Spark) => {
    layer.sparks.push(spark)
    wake()
  }
  const rise = (seconds: number) => {
    owed += seconds * 7
    for (; owed > 1; owed--) {
      back.sparks.push({
        x: Math.random() * back.canvas.width,
        y: back.canvas.height + 6,
        vx: between(-7, 7),
        vy: -between(18, 44),
        span: between(7, 12),
        size: Math.random() < 0.3 ? 2 * CELL : CELL,
        color: Math.random() < 0.7 ? gold[1]! : tones[1]![0]!,
        alpha: 0.55,
        twinkle: between(3, 6),
      })
    }
  }
  const paint = ({ canvas, context, sparks }: Layer, seconds: number): Spark[] => {
    context.clearRect(0, 0, canvas.width, canvas.height)
    const alive = sparks.filter((spark) => (spark.age = (spark.age ?? 0) + seconds) < spark.span)
    for (const spark of alive) {
      const air = 1 - (spark.drag ?? 0) * seconds
      spark.vx *= air
      spark.vy = (spark.vy + (spark.gravity ?? 0) * seconds) * air
      spark.x += spark.vx * seconds
      spark.y += spark.vy * seconds
      const share = spark.age! / spark.span
      context.globalAlpha =
        (spark.alpha ?? 1) *
        Math.min(1, share * 8) *
        (1 - share * share) *
        (spark.twinkle ? 0.55 + 0.45 * Math.sin(spark.age! * spark.twinkle) : 1)
      context.fillStyle = spark.color
      context.fillRect(
        Math.round(spark.x / CELL) * CELL,
        Math.round(spark.y / CELL) * CELL,
        spark.size,
        spark.size,
      )
    }
    return alive
  }
  function tick(now: number) {
    const seconds = Math.min(40, now - last) / 1000
    last = now
    if (drifting) rise(seconds)
    for (const layer of layers) layer.sparks = paint(layer, seconds)
    const more = drifting || layers.some(({ sparks }) => sparks.length > 0)
    // eslint-disable-next-line yuyu/one-beat -- animates sparks only while drifting or live particles remain, then stops
    frame = more ? requestAnimationFrame(tick) : 0
  }

  return {
    resize() {
      for (const { canvas } of layers) {
        const { clientWidth, clientHeight } = canvas
        if (canvas.width !== clientWidth) canvas.width = clientWidth
        if (canvas.height !== clientHeight) canvas.height = clientHeight
      }
    },
    drift(on) {
      drifting = on
      if (on) wake()
    },
    dust(x, y, count, spread) {
      for (let n = 0; n < count; n++) {
        const angle = Math.random() * TURN
        const speed = between(60, 290) * spread
        add(fore, {
          x: x + between(-30, 30) * spread,
          y: y + between(-11, 11),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 90 * spread,
          gravity: 330,
          drag: 1.5,
          span: between(0.8, 1.7),
          size: Math.random() < 0.35 ? 2 * CELL : CELL,
          color: oneOf(gold, n),
        })
      }
    },
    crumbs(x, y) {
      for (let n = 0; n < 26; n++) {
        const angle = Math.random() * TURN
        const speed = between(50, 200)
        add(fore, {
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 60,
          gravity: 620,
          drag: 0.8,
          span: between(0.5, 0.9),
          size: 3,
          color: oneOf(wax, n),
        })
      }
    },
    burst(x, y, tone) {
      oneOf(tones, tone).forEach((color, ring) => {
        for (let n = 0; n < 26; n++) {
          const angle = (n / 26) * TURN + ring * 0.12
          const speed = 74 + ring * 58
          add(back, {
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            gravity: 46,
            drag: 1.35,
            span: between(1.25, 1.75),
            size: ring ? CELL : 2 * CELL,
            color,
          })
        }
      })
    },
    stop() {
      cancelAnimationFrame(frame)
      frame = 0
      drifting = false
      for (const layer of layers) layer.sparks = []
    },
  }
}
