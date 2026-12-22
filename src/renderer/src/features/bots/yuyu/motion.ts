// What keeps a figure alive on its own: a short move when its state changes, and now and then
// something small. Nothing moves with reduced motion, off screen or in a hidden window. What the
// user does to an avatar is in touch.ts.
import { useEffect, useRef, useState } from 'react'
import { usePrefersReducedMotion } from '@renderer/stores/settings'
import { createActor, type Actor, type Move, type Particle } from './actor'
import type { FigureMood, FigureState } from './paint'
import { quietPage } from './seen'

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

export interface FigureMotion {
  /** The ref for the figure's element. */
  attach: Actor['attach']
  actor: Actor
  /** Whether the figure may move at all. */
  live: boolean
  mood: FigureMood | null
  particles: Particle[]
}

/**
 * Motion for one avatar `size` px across. `enabled` is off for avatars that are not a preset or
 * too small to move. Idle moves start at 38 px and confetti at 32 px, both off in quiet places
 * such as the sidebar.
 */
export function useFigureMotion({
  state,
  size,
  enabled,
  quiet,
}: {
  state: FigureState
  size: number
  enabled: boolean
  quiet: boolean
}): FigureMotion {
  const reduced = usePrefersReducedMotion()
  const live = enabled && !reduced
  const [mood, setMood] = useState<FigureMood | null>(null)
  const [flying, setFlying] = useState<Particle[]>([])
  const [actor] = useState(() => createActor({ mood: setMood, particles: setFlying }))
  // A change of state ends a reaction's face.
  const [moodState, setMoodState] = useState(state)
  if (moodState !== state) {
    setMoodState(state)
    setMood(null)
  }

  useEffect(() => () => actor.dispose(), [actor])

  // When motion stops, a move cut short leaves nothing behind.
  useEffect(() => {
    if (live) return actor.watch()
    actor.hover(false)
    actor.act()
  }, [live, actor])

  // A change of state plays its entrance; finishing work throws confetti.
  const seen = useRef(state)
  const bursts = live && !quiet && size >= 32
  useEffect(() => {
    const before = seen.current
    seen.current = state
    if (!live || before === state) return
    if (actor.offscreen || quietPage()) {
      actor.act()
      return
    }
    actor.act({ move: ENTER[state] })
    if (state === 'done' && bursts) actor.after(160, () => actor.burst('confetti', size))
  }, [state, live, bursts, size, actor])

  // Now and then a small move, so a still page is never dead.
  const idle = live && !quiet && size >= 38
  useEffect(() => {
    const pool = BEHAVIOR[state]
    if (!idle || !pool) return
    let timer = 0
    const behave = (behavior: Behavior) => {
      if (behavior === 'glance') {
        const a = Math.random() * Math.PI * 2
        actor.look(Math.cos(a) * 0.9, Math.sin(a) * 0.6, 900 + Math.random() * 700)
      } else if (behavior === 'look') {
        actor.look(-0.9, 0.1)
        actor.next(520, () => actor.busy || actor.look(0.9, 0.1, 680))
      } else {
        actor.act(behavior === 'blink' ? { blink: true } : { move: behavior })
      }
    }
    const tick = () => {
      timer = window.setTimeout(
        () => {
          if (!actor.busy && !actor.offscreen && !quietPage()) {
            behave(pool[Math.floor(Math.random() * pool.length)]!)
          }
          tick()
        },
        2600 + Math.random() * 4600,
      )
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [idle, state, actor])

  return {
    attach: actor.attach,
    actor,
    live,
    mood: live ? mood : null,
    particles: live ? flying : [],
  }
}
