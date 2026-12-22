// How a figure on its Bot's page takes what the user does there and how the Bot's work goes: it
// leans in to read what they type, nods at what they send, looks at the card that waits for them
// and stretches once they allow it, and starts at work that fails. While they are away it naps, and
// it greets them when they are back.
import { useEffect } from 'react'
import type { Act, Actor, Place } from './actor'
import type { FigureState } from './paint'
import { quietPage, watchPage } from './seen'

/**
 * What happens on the page: `pause` is one in the typing, `asks` a card coming up that waits for the
 * user, and `stopped` work cut short.
 */
export type Cue =
  'typing' | 'pause' | 'sent' | 'thanked' | 'asks' | 'allowed' | 'failed' | 'stopped'

/** A Bot's page as the figures on it follow it. */
export interface Scene {
  /** Tells `hear` each cue, until the function it returns is called. */
  listen: (hear: (cue: Cue) => void) => () => void
  /** What there is to look at; away from its page a figure only hears how the work goes. */
  view?: {
    /** The composer the user types in, until a pause. */
    composer: () => Element | null
    /** What waits for the user. */
    card: () => Element | null
  }
}

const ANSWERS: Partial<Record<Cue, Act>> = {
  sent: { move: 'nod', mood: 'happy', ms: 700 },
  thanked: { move: 'wiggle', mood: 'happy', ms: 1800 },
  allowed: { move: 'stretch', mood: 'happy', ms: 900 },
  failed: { move: 'shake', mood: 'surprised', ms: 650 },
}
const GREETING: Act = { move: 'hop', mood: 'happy', ms: 1100 }
/** When it has nothing better to do than to read along. */
const READS: ReadonlySet<FigureState> = new Set(['idle', 'unread', 'needs'])
/** A request is told of a moment before the chat has a row for its card. */
const CARD_MS = 120
const NAP_MS = 60_000
const GREET_MS = 300

/** Text starts at the left, so the eyes go there rather than to the middle. */
function start(el: Element | null): Place | null {
  const r = el?.getBoundingClientRect()
  return r ? { x: r.left + r.width * 0.3, y: r.top + r.height / 2 } : null
}

/** Follows `scene`; a figure without one minds only its own state. `dozes` is off while it works. */
export function useFigureCues(
  actor: Actor,
  {
    on,
    scene,
    state,
    dozes,
    size,
  }: { on: boolean; scene: Scene | null; state: FigureState; dozes: boolean; size: number },
): void {
  useEffect(() => {
    if (!on || !scene) return
    const { view } = scene
    let drawn = 0
    const rest = () => {
      if (!view) return
      const reads = READS.has(state) && view.composer() !== null
      const find = reads ? view.composer : state === 'needs' ? view.card : null
      actor.attend(find && (() => start(find())), reads)
    }
    const settle = () => {
      rest()
      window.clearTimeout(drawn)
      drawn = window.setTimeout(rest, CARD_MS)
    }
    settle()
    const stop = scene.listen((cue) => {
      settle()
      actor.touch()
      if (actor.offscreen || quietPage()) return
      const answer = ANSWERS[cue]
      if (answer) actor.act({ ...answer, through: true })
      else if (cue === 'typing' && actor.drowsy) actor.act({ blink: true })
      if (cue === 'thanked') {
        actor.burst('heart', size)
        actor.next(500, () => actor.burst('heart', size))
      } else if (cue === 'failed') {
        actor.next(700, () => actor.look(-0.6, 0.7, 1400))
      }
    })
    return () => {
      window.clearTimeout(drawn)
      stop()
      if (view) actor.attend(null)
    }
  }, [on, scene, state, size, actor])

  // Nothing moves in a window in the background, so there it naps without a yawn.
  useEffect(() => {
    if (!on || !scene || !dozes) return
    let timer = 0
    const follow = (quiet: boolean) => {
      window.clearTimeout(timer)
      if (quiet) {
        timer = window.setTimeout(() => actor.act({ mood: 'asleep' }), NAP_MS)
      } else if (actor.drowsy && actor.offscreen) {
        // A greeting nobody sees would play once it is scrolled back to.
        actor.act()
      } else if (actor.drowsy) {
        // Once in front the Bot counts as read, and that change of state must not end this.
        actor.act({ mood: 'asleep', through: true })
        actor.next(GREET_MS, () => actor.act({ ...GREETING, through: true }))
      }
    }
    if (quietPage()) follow(true)
    const stop = watchPage(follow)
    return () => {
      window.clearTimeout(timer)
      stop()
    }
  }, [on, scene, dozes, actor])
}
