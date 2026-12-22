// What the user can do to an avatar that is the page's subject. A poke startles it by where it
// lands, two quick ones flip it and three make it dizzy; a long press pets it, and a drag stretches
// it like jelly. Going back and forth over it strokes or tickles it, its eyes follow the pointer,
// and left alone it dozes off until something touches it. Enter and Space poke and pet as well.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import type { BotAvatarPalette, BotAvatarPreset, BotAvatarSet } from '@shared/bots'
import type { Act, Actor } from './actor'
import { isCompact, type FigureMood } from './paint'
import { createPress, type Press } from './press'
import { createRub, type Rub } from './rub'
import { quietPage, watchPage } from './seen'
import { spotAt, type Spot } from './spots'
import type { Stage } from './stage'

const POKES: Record<Spot, Act> = {
  eye: { blink: true, mood: 'surprised', ms: 420 },
  top: { move: 'duck', mood: 'surprised', ms: 420 },
  left: { move: 'tilt', way: 1, mood: 'surprised', ms: 420 },
  right: { move: 'tilt', way: -1, mood: 'surprised', ms: 420 },
  middle: { move: 'poke', mood: 'surprised', ms: 520 },
}
const RUBS: Record<Rub, Act> = {
  stroke: { move: 'stroke', mood: 'happy', ms: 1600 },
  tickle: { move: 'tickle', mood: 'happy', ms: 1300 },
}
/** Two pokes within this are a flip, and three within the other make it dizzy. */
const FLIP_MS = 380
const DIZZY_MS = 900
/** A press that moves this many px pulls the figure. */
const PULL_PX = 8
/** Let go this far from where it was taken, as a share of the avatar, it is flung. */
const FLING = 0.45
/** How far a pull goes at most: the lean in degrees, and the stretch as a share of its height. */
const LEAN = 16
const STRETCH = 0.1
const SQUASH = 0.12
/** The pointer leaving this soon after a pull is the end of the pull. */
const LET_GO_MS = 500
const WATCH_MS = 800
const DOZE_MS = 60_000
/** In company not all doze off at once: each waits up to this much longer. */
const DOZE_SPREAD_MS = 20_000
const YAWN_MS = 1500
/** How soon to try again when it was busy as the minute was up. */
const RETRY_MS = 3000

/** A pull gives less the farther it goes, and never more than `most`. */
const give = (n: number, most: number) => most * Math.tanh(n / most)

/** A pointer holding the figure, from where it went down. */
interface Grip {
  id: number
  x: number
  y: number
  box: DOMRect
  pulled: boolean
}

export interface TouchHandlers {
  onPointerEnter: (event: PointerEvent<HTMLElement>) => void
  onPointerLeave: (event: PointerEvent<HTMLElement>) => void
  onPointerMove: (event: PointerEvent<HTMLElement>) => void
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
  onPointerUp: (event: PointerEvent<HTMLElement>) => void
  onLostPointerCapture: (event: PointerEvent<HTMLElement>) => void
  onClick: (event: MouseEvent<HTMLElement>) => void
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
  onKeyUp?: (event: KeyboardEvent<HTMLElement>) => void
  onBlur?: (event: FocusEvent<HTMLElement>) => void
}

/**
 * The pointer and key handlers for an avatar that reacts to the user; none while it may not move.
 * One `within` a button leaves the keys and the clicks to the button, and one in a card only the
 * keys. `dozes` is off while there is something for it to stay awake for.
 */
export function useFigureTouch(
  actor: Actor,
  {
    on,
    within,
    avatar,
    stage,
    dozes,
    mood,
    set,
    preset,
    palette,
    size,
  }: {
    on: boolean
    within: 'button' | 'card' | null
    avatar: RefObject<HTMLElement | null>
    stage: Stage | null
    dozes: boolean
    mood: FigureMood | null
    set: BotAvatarSet
    preset: BotAvatarPreset
    palette: BotAvatarPalette | null
    size: number
  },
): TouchHandlers | undefined {
  const press = useRef<Press | null>(null)
  const grip = useRef<Grip | null>(null)
  /** What the click about to come is the end of, when it is no poke. */
  const ending = useRef<'press' | 'pull' | null>(null)
  const pokes = useRef<number[]>([])
  const letGoAt = useRef(-LET_GO_MS)
  const frame = useRef(0)
  const [rub] = useState(createRub)

  /** Ends a press that will not end by itself. A click may still come of it, and is no poke. */
  const drop = useCallback(() => {
    press.current?.cancel()
    const held = grip.current
    if (!held) return
    grip.current = null
    ending.current = held.pulled ? 'pull' : 'press'
    if (held.pulled) actor.act()
  }, [actor])

  // A press may never end in a window that lost focus or is hidden, nor once motion stops.
  useEffect(() => {
    if (!on) return
    press.current = createPress(
      {
        pet: () => actor.act({ move: 'pet', mood: 'happy' }),
        beat: () => actor.burst('heart', size),
        end: () => actor.act(),
      },
      { quiet: quietPage },
    )
    const hide = () => {
      if (document.visibilityState !== 'visible') drop()
    }
    window.addEventListener('blur', drop)
    document.addEventListener('visibilitychange', hide)
    return () => {
      drop()
      press.current = null
      cancelAnimationFrame(frame.current)
      window.removeEventListener('blur', drop)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [on, size, actor, drop])

  // A minute with nobody touching it, and it yawns and dozes off. Out of sight it does not, and has
  // another minute once it is back.
  const asleep = mood === 'asleep'
  useEffect(() => {
    if (!on || !dozes) {
      if (actor.drowsy) actor.act()
      return
    }
    if (asleep) return
    const alone = stage === null
    const minute = DOZE_MS + (alone ? 0 : Math.random() * DOZE_SPREAD_MS)
    let timer = 0
    const wait = (ms: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(check, ms)
    }
    const check = () => {
      if (actor.offscreen || quietPage()) return
      const left = actor.touchedAt + minute - performance.now()
      if (left > 0) {
        wait(left)
      } else if (actor.busy || !(alone || stage.dozes())) {
        wait(RETRY_MS)
      } else {
        actor.act({ move: 'stretch', mood: 'yawn' })
        actor.next(YAWN_MS, () => actor.act({ mood: 'asleep' }))
        // A touch may end the yawn, and then it is awake for another minute.
        wait(minute)
      }
    }
    const again = () => {
      actor.touch()
      wait(minute)
    }
    const stops = [watchPage(again), actor.onShown(again)]
    again()
    return () => {
      window.clearTimeout(timer)
      for (const stop of stops) stop()
    }
  }, [on, dozes, asleep, stage, actor])

  // Somebody trying looks on it wants to see it awake.
  useEffect(() => {
    actor.touch()
    if (actor.drowsy) actor.act()
  }, [set, preset, palette, actor])

  if (!on) return undefined

  const hearts = size >= 32

  const poke = (spot: Spot) => {
    const now = performance.now()
    pokes.current = [...pokes.current.filter((at) => now - at <= DIZZY_MS), now]
    const [first = now] = pokes.current
    if (pokes.current.length >= 3) {
      pokes.current = []
      actor.act({ move: 'dizzy', mood: 'dizzy', ms: 1500 })
    } else if (pokes.current.length === 2 && now - first <= FLIP_MS) {
      actor.act({ move: 'flip', mood: 'happy', ms: 900 })
    } else {
      actor.act(POKES[spot])
    }
    if (avatar.current) stage?.tell(avatar.current, 'poked')
  }

  const pull = (held: Grip, x: number, y: number) => {
    const { box } = held
    const far = Math.hypot(x - held.x, y - held.y)
    if (!held.pulled) {
      if (far <= PULL_PX) return
      held.pulled = true
      press.current?.cancel()
      actor.act({ mood: 'surprised' })
    }
    // Counted from where the pull began, so it starts from rest.
    const k = Math.max(0, 1 - PULL_PX / far) / box.width
    const dy = (y - held.y) * k
    actor.pull(give((x - held.x) * k * 26, LEAN), give(dy * -0.3, dy < 0 ? STRETCH : SQUASH))
    actor.look(((x - box.left) / box.width - 0.5) * 2, ((y - box.top) / box.height - 0.5) * 2)
  }

  const handlers: TouchHandlers = {
    onPointerEnter: () => actor.hover(true),
    onPointerLeave: (event) => {
      cancelAnimationFrame(frame.current)
      actor.hover(false)
      const pulled = performance.now() - letGoAt.current < LET_GO_MS
      if (event.pointerType === 'touch' || pulled || quietPage()) {
        actor.home()
        return
      }
      const r = event.currentTarget.getBoundingClientRect()
      const x = (event.clientX - r.left) / r.width - 0.5
      const y = (event.clientY - r.top) / r.height - 0.5
      actor.look(x * 2, y * 2, WATCH_MS)
    },
    onPointerMove: (event) => {
      if (quietPage()) return
      const { clientX, clientY, currentTarget } = event
      // The end of a press can go missing, as when a menu opens over it.
      if (grip.current?.id === event.pointerId && event.buttons === 0) drop()
      if (grip.current) {
        if (grip.current.id === event.pointerId) pull(grip.current, clientX, clientY)
        return
      }
      if (event.pointerType === 'touch') return
      actor.wake()
      cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => {
        const r = currentTarget.getBoundingClientRect()
        actor.look(
          (clientX - (r.left + r.width / 2)) / Math.max(r.width, 120),
          (clientY - (r.top + r.height / 2)) / Math.max(r.height, 120),
        )
      })
      const made = rub.move(clientX, event.timeStamp)
      if (!made) return
      actor.act({ ...RUBS[made.rub], way: made.way })
      if (made.rub === 'stroke' && hearts) actor.burst('heart', size)
    },
    onPointerDown: (event) => {
      if (event.button !== 0) return
      if (grip.current) {
        // A second finger waits for the first.
        if (grip.current.id !== event.pointerId) return
        drop()
      }
      ending.current = null
      if (actor.wake()) {
        ending.current = 'press'
        return
      }
      grip.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        box: event.currentTarget.getBoundingClientRect(),
        pulled: false,
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      press.current?.down(hearts)
    },
    onPointerUp: (event) => {
      const held = grip.current
      if (held?.id !== event.pointerId) return
      grip.current = null
      actor.touch()
      const petted = press.current?.up()
      if (!held.pulled) {
        if (petted) ending.current = 'press'
        return
      }
      ending.current = 'pull'
      letGoAt.current = performance.now()
      const far = Math.hypot(event.clientX - held.x, event.clientY - held.y) / held.box.width
      actor.act(far > FLING ? { move: 'fling', mood: 'surprised', ms: 600 } : { move: 'spring' })
    },
    onLostPointerCapture: (event) => {
      if (grip.current?.id === event.pointerId) drop()
    },
    onClick: (event) => {
      const end = ending.current
      ending.current = null
      if (within === 'card') event.stopPropagation()
      // A click from a screen reader has no place, and no press before it.
      if (event.detail === 0) {
        poke('middle')
        return
      }
      // The button around it would take the end of a pull for a click.
      if (end === 'pull') event.stopPropagation()
      if (end) return
      // The figure rises under the pointer and breathes, so the place is told from where it is now.
      const drawn = event.currentTarget.querySelector('.ym-fig') ?? event.currentTarget
      const r = drawn.getBoundingClientRect()
      const x = (event.clientX - r.left) / r.width
      const y = (event.clientY - r.top) / r.height
      poke(spotAt({ set, preset, compact: isCompact(size) }, x, y))
    },
  }
  if (within) return handlers
  return {
    ...handlers,
    onKeyDown: (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      if (event.repeat) return
      const woke = actor.wake()
      if (event.key === 'Enter') {
        if (!woke) poke('middle')
        return
      }
      ending.current = woke ? 'press' : null
      if (!woke) press.current?.down(hearts)
    },
    onKeyUp: (event) => {
      if (event.key !== ' ') return
      event.preventDefault()
      const woke = ending.current === 'press'
      ending.current = null
      if (!press.current?.up() && !woke) poke('middle')
    },
    onBlur: () => press.current?.cancel(),
  }
}
