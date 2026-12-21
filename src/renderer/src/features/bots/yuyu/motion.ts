// What keeps a figure alive. A short move when its state changes, now and then something small on
// its own, and where the avatar is the page's subject, reactions to a click, three quick clicks
// and a long press, from the keyboard too. Each move is CSS started from here; a new one cuts off
// the one playing and nothing queues. Nothing moves with reduced motion, off screen or in a hidden
// window.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { usePrefersReducedMotion } from '@renderer/stores/settings'
import type { FigureMood, FigureState } from './paint'
import { createPress, type Press } from './press'

type Move =
  | 'poke'
  | 'hop'
  | 'wiggle'
  | 'stretch'
  | 'dizzy'
  | 'pet'
  | 'enter-idle'
  | 'enter-working'
  | 'enter-needs'
  | 'enter-paused'
  | 'enter-done'
type Behavior = 'glance' | 'look' | 'blink' | 'wiggle' | 'stretch' | 'hop'

const ENTER: Partial<Record<FigureState, Move>> = {
  idle: 'enter-idle',
  working: 'enter-working',
  needs: 'enter-needs',
  paused: 'enter-paused',
  done: 'enter-done',
}

/** What a figure does now and then on its own; needing you or paused, it keeps still. */
const BEHAVIOR: Partial<Record<FigureState, readonly Behavior[]>> = {
  idle: ['glance', 'glance', 'look', 'blink', 'wiggle', 'stretch', 'hop'],
  working: ['glance', 'stretch'],
  done: ['hop', 'glance'],
  unread: ['hop', 'glance'],
}

const CONFETTI = ['fox', 'amber', 'cyan', 'rose', 'indigo', 'sage'] as const

export interface Particle {
  id: number
  kind: 'confetti' | 'heart'
  style: CSSProperties
}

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

let watcher: IntersectionObserver | null = null

/** Marks a figure off screen while it is, so its animations hold still. */
function watchOnScreen(el: Element): () => void {
  if (typeof IntersectionObserver !== 'function') return () => {}
  watcher ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      entry.target.toggleAttribute('data-offscreen', !entry.isIntersecting)
  })
  watcher.observe(el)
  return () => {
    watcher?.unobserve(el)
    el.removeAttribute('data-offscreen')
  }
}

const quietPage = () =>
  document.visibilityState !== 'visible' ||
  document.documentElement.hasAttribute('data-page-hidden') ||
  document.documentElement.hasAttribute('data-window-blurred')

export interface FigureMotion {
  /** Goes on the figure, which carries the moves as data attributes. */
  ref: RefObject<HTMLSpanElement | null>
  mood: FigureMood | null
  particles: Particle[]
  /**
   * Pointer and key handlers for an avatar that reacts to the user, when it may. Enter pokes it, and
   * Space does what a click does: a poke when let go, a pet when held.
   */
  bind?: {
    onPointerEnter: () => void
    onPointerLeave: () => void
    onPointerMove: (event: PointerEvent<HTMLElement>) => void
    onPointerDown: () => void
    onPointerUp: () => void
    onPointerCancel: () => void
    onClick: () => void
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
    onKeyUp: (event: KeyboardEvent<HTMLElement>) => void
    onBlur: () => void
  }
}

/**
 * Motion for one avatar `size` px across. `enabled` is off for avatars that are not a preset or
 * too small to move. Idle moves start at 38 px and confetti and hearts at 32 px, both off in
 * quiet places such as the sidebar.
 */
export function useFigureMotion({
  state,
  size,
  enabled,
  quiet,
  interactive,
}: {
  state: FigureState
  size: number
  enabled: boolean
  quiet: boolean
  interactive: boolean
}): FigureMotion {
  const ref = useRef<HTMLSpanElement>(null)
  const reduced = usePrefersReducedMotion()
  const live = enabled && !reduced
  const bursts = live && !quiet && size >= 32
  const [mood, setMoodNow] = useState<FigureMood | null>(null)
  // A change of state ends a reaction's face.
  const [moodState, setMoodState] = useState(state)
  if (moodState !== state) {
    setMoodState(state)
    setMoodNow(null)
  }
  const [flying, setFlying] = useState<Particle[]>([])
  const timers = useRef(new Set<number>())
  const moodTimer = useRef(0)
  const hover = useRef(false)
  const press = useRef<Press | null>(null)
  const swallow = useRef(false)
  const clicks = useRef<number[]>([])
  const pointerFrame = useRef(0)

  const after = useCallback((ms: number, run: () => void) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id)
      run()
    }, ms)
    timers.current.add(id)
  }, [])

  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const id of pending) window.clearTimeout(id)
      window.clearTimeout(moodTimer.current)
      cancelAnimationFrame(pointerFrame.current)
    }
  }, [])

  const setMood = useCallback((next: FigureMood | null, ms = 0) => {
    window.clearTimeout(moodTimer.current)
    setMoodNow(next)
    if (next && ms) moodTimer.current = window.setTimeout(() => setMoodNow(null), ms)
  }, [])

  const play = useCallback((move: Move) => {
    const el = ref.current
    if (!el) return
    el.removeAttribute('data-react')
    // Reading layout lets the same move start over.
    void el.offsetWidth
    el.setAttribute('data-react', move)
  }, [])

  const burst = useCallback(
    (kind: Particle['kind']) => {
      const batch = particles(kind, size)
      setFlying((now) => [...now, ...batch])
      after(1800, () => setFlying((now) => now.filter((p) => !batch.includes(p))))
    },
    [after, size],
  )

  const aim = useCallback((x: number, y: number) => {
    ref.current?.style.setProperty('--gx', x.toFixed(3))
    ref.current?.style.setProperty('--gy', y.toFixed(3))
  }, [])
  const home = useCallback(() => {
    ref.current?.style.removeProperty('--gx')
    ref.current?.style.removeProperty('--gy')
  }, [])

  // A move ends; a long press keeps its loop until the press ends.
  useEffect(() => {
    const el = ref.current
    if (!el || !live) return
    const end = (event: AnimationEvent) => {
      const target = event.target as Element
      if (target.classList.contains('ym-rx') && el.dataset.react !== 'pet') {
        el.removeAttribute('data-react')
      }
    }
    el.addEventListener('animationend', end)
    return () => el.removeEventListener('animationend', end)
  }, [live])

  useEffect(() => {
    const el = ref.current
    if (!el || !live) return
    return watchOnScreen(el)
  }, [live])

  // A change of state plays its entrance; finishing work throws confetti.
  const seen = useRef(state)
  useEffect(() => {
    const before = seen.current
    seen.current = state
    if (!live || before === state) return
    const move = ENTER[state]
    if (ref.current?.hasAttribute('data-offscreen') || quietPage()) return
    if (move) play(move)
    if (state === 'done' && bursts) after(160, () => burst('confetti'))
  }, [state, live, bursts, play, after, burst])

  // Now and then a small move, so a still page is never dead.
  const idle = live && !quiet && size >= 38
  useEffect(() => {
    const el = ref.current
    if (!el || !idle) return
    let timer = 0
    const behave = (behavior: Behavior) => {
      if (behavior === 'glance') {
        const a = Math.random() * Math.PI * 2
        aim(Math.cos(a) * 0.9, Math.sin(a) * 0.6)
        after(900 + Math.random() * 700, () => hover.current || home())
      } else if (behavior === 'look') {
        aim(-0.9, 0.1)
        after(520, () => aim(0.9, 0.1))
        after(1200, () => hover.current || home())
      } else if (behavior === 'blink') {
        el.removeAttribute('data-blink')
        void el.offsetWidth
        el.setAttribute('data-blink', '')
        after(700, () => el.removeAttribute('data-blink'))
      } else {
        play(behavior)
      }
    }
    const tick = () => {
      timer = window.setTimeout(
        () => {
          const pool = BEHAVIOR[el.dataset.state as FigureState]
          const busy =
            hover.current ||
            press.current?.petting ||
            el.hasAttribute('data-react') ||
            el.hasAttribute('data-mood') ||
            el.hasAttribute('data-offscreen') ||
            quietPage()
          if (pool && !busy) behave(pool[Math.floor(Math.random() * pool.length)]!)
          tick()
        },
        2600 + Math.random() * 4600,
      )
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [idle, aim, home, after, play])

  // A long press pets the figure. A window that loses focus or hides ends it, as the press may never
  // end there, and so does motion stopping.
  useEffect(() => {
    if (!interactive || !live) return
    const now = createPress(
      {
        pet: () => {
          setMood('happy')
          play('pet')
        },
        beat: () => burst('heart'),
        end: () => {
          ref.current?.removeAttribute('data-react')
          setMood(null)
        },
      },
      { quiet: quietPage },
    )
    press.current = now
    const stop = () => now.cancel()
    const hide = () => {
      if (document.visibilityState !== 'visible') now.cancel()
    }
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', hide)
    return () => {
      now.cancel()
      press.current = null
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [interactive, live, setMood, play, burst])

  // A move cut short leaves nothing behind when motion stops; the face it made goes with `live`.
  useEffect(() => {
    if (live) return
    ref.current?.removeAttribute('data-react')
  }, [live])

  /** A click, or Enter: a poke, and three quick ones make it dizzy. */
  const react = () => {
    const now = performance.now()
    clicks.current = [...clicks.current.filter((t) => now - t <= 900), now]
    if (clicks.current.length >= 3) {
      clicks.current = []
      setMood('dizzy', 1500)
      play('dizzy')
      return
    }
    setMood('surprised', 520)
    play('poke')
  }

  const bind: FigureMotion['bind'] =
    interactive && live
      ? {
          onPointerEnter: () => {
            hover.current = true
          },
          onPointerLeave: () => {
            hover.current = false
            home()
            press.current?.cancel()
          },
          onPointerMove: (event) => {
            const el = event.currentTarget
            const { clientX, clientY } = event
            cancelAnimationFrame(pointerFrame.current)
            pointerFrame.current = requestAnimationFrame(() => {
              const r = el.getBoundingClientRect()
              const dx = (clientX - (r.left + r.width / 2)) / Math.max(r.width, 120)
              const dy = (clientY - (r.top + r.height / 2)) / Math.max(r.height, 120)
              const k = Math.min(1, Math.hypot(dx, dy)) / (Math.hypot(dx, dy) || 1)
              aim(dx * k, dy * k)
            })
          },
          onPointerDown: () => {
            swallow.current = false
            press.current?.down(bursts)
          },
          onPointerUp: () => {
            // The click that follows a long press is part of it.
            if (press.current?.up()) swallow.current = true
          },
          onPointerCancel: () => press.current?.cancel(),
          onClick: () => {
            if (swallow.current) {
              swallow.current = false
              return
            }
            react()
          },
          onKeyDown: (event) => {
            if (event.repeat) return
            if (event.key === 'Enter') {
              event.preventDefault()
              react()
            } else if (event.key === ' ') {
              event.preventDefault()
              press.current?.down(bursts)
            }
          },
          onKeyUp: (event) => {
            if (event.key !== ' ') return
            event.preventDefault()
            if (!press.current?.up()) react()
          },
          onBlur: () => press.current?.cancel(),
        }
      : undefined

  return { ref, mood: live ? mood : null, particles: live ? flying : [], bind }
}
