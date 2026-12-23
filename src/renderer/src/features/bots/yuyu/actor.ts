// What a figure can do: its moves, faces and gaze, and the confetti and hearts it throws. A move is
// CSS started from here through data attributes. A new act drops what is left of the last one, so
// nothing queues.
import type { CSSProperties } from 'react'
import type { FigureMood } from './paint'
import { watchOnScreen } from './seen'

export type Move =
  | 'poke'
  | 'hop'
  | 'wiggle'
  | 'stretch'
  | 'dizzy'
  | 'pet'
  | 'duck'
  | 'tilt'
  | 'flip'
  | 'stroke'
  | 'tickle'
  | 'spring'
  | 'fling'
  | 'nod'
  | 'shake'
  | 'enter-idle'
  | 'enter-working'
  | 'enter-needs'
  | 'enter-paused'
  | 'enter-done'

export interface Act {
  move?: Move
  /** The side a tilt or a stroke leans to first: 1 is the right. */
  way?: -1 | 1
  blink?: boolean
  mood?: FigureMood
  /** How long the face stays; without it, until the next act. */
  ms?: number
  /** It answers the user, and goes on through the change of state that follows. */
  through?: boolean
}

/** A point in the window. */
export interface Place {
  x: number
  y: number
}

export interface Particle {
  id: number
  kind: 'confetti' | 'heart'
  style: CSSProperties
}

const CONFETTI = ['fox', 'amber', 'cyan', 'rose', 'indigo', 'sage'] as const
const BLINK_MS = 700
/** From this many px away the eyes turn all the way. */
const FAR = 160
/** It does nothing on its own this soon after what its eyes follow has moved. */
const FOLLOW_MS = 1500
const FLIGHT_MS = 1800

let nextParticle = 0
const px = (n: number) => `${Math.round(n * 10) / 10}px`

/** Confetti or hearts from an avatar `size` px across. */
function particles(kind: Particle['kind'], size: number): Particle[] {
  const u = size / 100
  if (kind === 'heart') {
    return [0, 1, 2].map((i) => ({
      id: nextParticle++,
      kind,
      style: {
        left: `${50 + (i - 1) * 16 + (Math.random() - 0.5) * 6}%`,
        width: px(16 * u),
        height: px(15 * u),
        '--dx': px((Math.random() - 0.5) * 18 * u),
        '--dy': px(-54 * u),
        '--from': 0.4,
        '--to': 1.1,
        '--ms': `${1300 + i * 150}ms`,
      } as CSSProperties,
    }))
  }
  return Array.from({ length: 16 }, (_, i) => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6
    const d = 34 + Math.random() * 30
    const round = i % 3 === 0
    return {
      id: nextParticle++,
      kind,
      style: {
        width: px((round ? 5.2 : 4) * u),
        height: px((round ? 5.2 : 8) * u),
        borderRadius: round ? '50%' : px(u),
        background: `var(--bot-avatar-${CONFETTI[i % CONFETTI.length]}-paper)`,
        '--dx': px(Math.cos(a) * d * u),
        '--dy': px((Math.sin(a) * d + 26) * u),
        '--spin': `${Math.round((Math.random() - 0.5) * 720)}deg`,
        '--ms': `${Math.round(1100 + Math.random() * 400)}ms`,
      } as CSSProperties,
    }
  })
}

export type Actor = ReturnType<typeof createActor>

export function createActor(on: {
  mood(mood: FigureMood | null): void
  particles(change: (now: Particle[]) => Particle[]): void
}) {
  let el: HTMLElement | null = null
  let mood: FigureMood | null = null
  let hovered = false
  let through = false
  /** Finds what the eyes rest on; the figure may lean in to it as well. */
  let rest: (() => Place | null) | null = null
  let leaning = false
  /** Finds what it has turned to for a moment instead. */
  let turned: (() => Place | null) | null = null
  let followedAt = -FOLLOW_MS
  let touchedAt = 0
  let shown: (() => void) | null = null
  const timers = new Set<number>()
  /** The timers of the act playing. */
  const left = new Set<number>()
  /** The one that ends a look. */
  let looking = 0
  const start = (group: Set<number>, ms: number, run: () => void) => {
    const id = window.setTimeout(() => {
      group.delete(id)
      run()
    }, ms)
    group.add(id)
    return id
  }
  const stop = (group: Set<number>) => {
    for (const id of group) window.clearTimeout(id)
    group.clear()
  }
  const wear = (next: FigureMood | null) => {
    mood = next
    on.mood(next)
  }
  /** Turns the eyes along x and y, each -1 to 1. */
  const aim = (x: number, y: number) => {
    const far = Math.max(1, Math.hypot(x, y))
    el?.style.setProperty('--gx', (x / far).toFixed(3))
    el?.style.setProperty('--gy', (y / far).toFixed(3))
    el?.style.setProperty('--look', '1')
  }
  /** Turns the eyes to what they rest on, or straight ahead. `box` is where the figure is. */
  const home = (box?: DOMRect) => {
    window.clearTimeout(looking)
    left.delete(looking)
    const to = turned?.() ?? rest?.()
    if (!el || !to) {
      for (const name of ['--gx', '--gy', '--look']) el?.style.removeProperty(name)
      return
    }
    const from = box ?? el.getBoundingClientRect()
    const x = to.x - (from.left + from.width / 2)
    const y = to.y - (from.top + from.height / 2)
    el.style.setProperty('--side', x < 0 ? '-1' : '1')
    aim(x / FAR, y / FAR)
  }
  const ended = (event: AnimationEvent) => {
    // A long press keeps its loop until the press ends.
    if ((event.target as Element).classList.contains('ym-rx') && el?.dataset.react !== 'pet') {
      el?.removeAttribute('data-react')
    }
  }
  /** What the eyes rest on may have moved each time the figure's loop comes round. */
  const looped = (event: AnimationEvent) => {
    if (!rest || hovered || left.has(looking)) return
    if ((event.target as Element).classList.contains('ym-fig')) home()
  }

  const actor = {
    /** The ref for the figure's element. */
    attach(figure: HTMLElement) {
      el = figure
      figure.addEventListener('animationend', ended)
      figure.addEventListener('animationiteration', looped)
      return () => {
        figure.removeEventListener('animationend', ended)
        figure.removeEventListener('animationiteration', looped)
        el = null
      }
    },
    /** Notes when the figure is off screen, until the function it returns is called. */
    watch: () => watchOnScreen(el, () => shown?.()),
    /** Runs `run` each time the figure is back on screen, until told to stop. */
    onShown(run: () => void) {
      shown = run
      return () => {
        shown = null
      }
    },
    /** Drops every timer, once the avatar is gone. */
    dispose() {
      stop(timers)
      stop(left)
    },
    /** Asleep, or about to be. */
    get drowsy() {
      return mood === 'yawn' || mood === 'asleep'
    },
    get busy() {
      const taken = hovered || leaning || turned !== null || mood !== null
      const follows = performance.now() - followedAt < FOLLOW_MS
      return taken || follows || el?.hasAttribute('data-react') === true
    },
    /** The pointer is on it. */
    get hovered() {
      return hovered
    },
    /** It has nothing to do, so it may join in what others do. */
    get free() {
      return el?.dataset.state === 'idle' || el?.dataset.state === 'unread'
    },
    /** Whether the act playing goes on through a change of state. */
    get through() {
      return through
    },
    /** When the user last did something with it, or to its Bot. */
    get touchedAt() {
      return touchedAt
    },
    touch() {
      touchedAt = performance.now()
    },
    /** Counts as a touch, and wakes it if it has dozed off or was about to. */
    wake() {
      actor.touch()
      if (!actor.drowsy) return false
      actor.act({ move: 'enter-needs', mood: 'surprised', ms: 600 })
      return true
    },
    get offscreen() {
      return el?.hasAttribute('data-offscreen') === true
    },
    /** Runs `run` in `ms`, whatever the figure does next. */
    after: (ms: number, run: () => void) => start(timers, ms, run),
    /** Runs `run` in `ms`, unless another act starts first. */
    next: (ms: number, run: () => void) => start(left, ms, run),
    /** Ends the act playing and starts the next; an empty one lets the figure rest. */
    act({ move, way = 1, blink = false, mood: face, ms, through: goesOn = false }: Act = {}) {
      stop(left)
      through = goesOn
      if (!hovered) home()
      wear(face ?? null)
      if (face && ms) {
        actor.next(ms, () => {
          through = false
          wear(null)
        })
      }
      if (!el) return
      el.removeAttribute('data-react')
      el.removeAttribute('data-blink')
      if (!move && !blink) return
      // Reading layout lets the same move start over.
      void el.offsetWidth
      if (move) {
        el.style.setProperty('--way', String(way))
        el.setAttribute('data-react', move)
      }
      if (blink) {
        el.setAttribute('data-blink', '')
        actor.next(BLINK_MS, () => el?.removeAttribute('data-blink'))
      }
    },
    /** Holds the figure pulled over by `lean` degrees and stretched by `pull`, a share of it. */
    pull(lean: number, pull: number) {
      el?.style.setProperty('--lean', `${lean.toFixed(2)}deg`)
      el?.style.setProperty('--pull', pull.toFixed(4))
      el?.setAttribute('data-react', 'pull')
    },
    /** Looks along x and y, each -1 to 1, for `ms` or until told otherwise. */
    look(x: number, y: number, ms?: number) {
      aim(x, y)
      window.clearTimeout(looking)
      left.delete(looking)
      if (ms) looking = actor.next(ms, () => hovered || home())
    },
    home: () => home(),
    /** Rests the eyes on what `find` gives, or straight ahead; `near`, it leans in to it. */
    attend(find: (() => Place | null) | null, near = false) {
      rest = find
      leaning = near
      if (!hovered) home()
      el?.toggleAttribute('data-near', near)
    },
    /** What the eyes rest on has moved, and the figure is at `box`. */
    follow(box: DOMRect) {
      followedAt = performance.now()
      if (!hovered) home(box)
    },
    /** Turns to what `find` gives, whatever the eyes rest on, until turned back with none. */
    turn(find: (() => Place | null) | null) {
      turned = find
      if (!hovered) home()
      el?.toggleAttribute('data-turned', find !== null)
    },
    /** While the pointer is on it, the eyes are the pointer's. */
    hover(on: boolean) {
      hovered = on
    },
    burst(kind: Particle['kind'], size: number) {
      const batch = particles(kind, size)
      on.particles((now) => [...now, ...batch])
      actor.after(FLIGHT_MS, () => on.particles((now) => now.filter((p) => !batch.includes(p))))
    },
  }
  return actor
}
