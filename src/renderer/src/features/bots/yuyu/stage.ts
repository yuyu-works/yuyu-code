// Figures on one page notice one another: their eyes follow the pointer all over it, they turn to
// one that is poked or needs the user, and they cheer for one that is done. Once nobody has moved
// for a while some of them doze off, until the pointer comes close.
import { useEffect, useRef, type RefObject } from 'react'
import type { Act, Actor, Place } from './actor'
import type { FigureState } from './paint'
import { quietPage } from './seen'

type News = 'poked' | 'needs' | 'done'

/** How long the others look, and what those with nothing to do join in with. */
const NEWS: Record<News, { ms: number; act?: Act }> = {
  poked: { ms: 1000 },
  needs: { ms: 1200 },
  done: { ms: 1600, act: { move: 'hop', mood: 'happy', ms: 900 } },
}
/** The eyes take longer than this to turn, so aiming them more often costs a lot and shows nothing. */
const AIM_MS = 50
/** A cheer starts this long after the news, and goes from each to the next. */
const CHEER_MS = 260
const CHEER_STEP_MS = 90
/** The pointer this close wakes one that dozes. */
const WAKE_PX = 150
/** One in this many dozes at most. */
const DOZERS = 3

interface Player {
  actor: Actor
  avatar: HTMLElement
  /** The timer of its turn to another. */
  timer: number
}

export type Stage = ReturnType<typeof createStage>

const middle = (r: DOMRect): Place => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })

export function createStage() {
  const players = new Set<Player>()
  let joined = 0
  let pointer: Place | null = null
  let aiming = 0
  const rest = () => pointer

  const follow = () => {
    aiming = 0
    // Every place is read before any eyes turn, or each would cost a layout.
    const shown = [...players].filter(({ actor }) => !actor.offscreen)
    const boxes = shown.map(({ avatar }) => avatar.getBoundingClientRect())
    for (const { actor } of players) actor.touch()
    shown.forEach(({ actor }, i) => {
      const { x, y } = middle(boxes[i]!)
      if (!actor.drowsy) actor.follow(boxes[i]!)
      else if (pointer && Math.hypot(pointer.x - x, pointer.y - y) < WAKE_PX) actor.wake()
    })
  }
  const moved = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || quietPage()) return
    pointer = { x: event.clientX, y: event.clientY }
    aiming ||= window.setTimeout(follow, AIM_MS)
  }
  const gone = () => {
    pointer = null
    if (!quietPage()) aiming ||= window.setTimeout(follow, AIM_MS)
  }

  /** Has one turn to `news` now, if it can see it and is not with the user. */
  const turn = (player: Player, find: () => Place | null, { ms, act }: (typeof NEWS)[News]) => {
    const { actor } = player
    const misses = quietPage() || actor.offscreen || actor.hovered || (actor.drowsy && !act)
    actor.turn(misses ? null : find)
    if (misses) return
    if (act && actor.free) actor.act(act)
    player.timer = window.setTimeout(() => actor.turn(null), ms)
  }

  return {
    /** Takes a figure in, until the function it returns is called. */
    join(actor: Actor, avatar: HTMLElement): () => void {
      const player: Player = { actor, avatar, timer: 0 }
      players.add(player)
      if (players.size === 1) {
        window.addEventListener('pointermove', moved, { capture: true, passive: true })
        document.documentElement.addEventListener('pointerleave', gone)
      }
      // Loops that start together would have all of them blink at once.
      avatar.style.setProperty('--late', ((joined++ * 0.618) % 1).toFixed(3))
      actor.attend(rest)
      return () => {
        window.clearTimeout(player.timer)
        actor.turn(null)
        actor.attend(null)
        players.delete(player)
        if (players.size > 0) return
        window.clearTimeout(aiming)
        aiming = 0
        pointer = null
        window.removeEventListener('pointermove', moved, { capture: true })
        document.documentElement.removeEventListener('pointerleave', gone)
      }
    },
    /** Turns the others to `avatar`; the function it returns calls off those yet to turn. */
    tell(avatar: HTMLElement, news: News): () => void {
      const waiting = new Map<Player, number>()
      const find = () => (avatar.isConnected ? middle(avatar.getBoundingClientRect()) : null)
      const { act } = NEWS[news]
      let wait = act ? CHEER_MS : 0
      for (const player of quietPage() ? [] : players) {
        if (player.avatar === avatar) continue
        window.clearTimeout(player.timer)
        player.timer = window.setTimeout(() => turn(player, find, NEWS[news]), wait)
        waiting.set(player, player.timer)
        if (act) wait += CHEER_STEP_MS
      }
      return () => {
        for (const [player, timer] of waiting) {
          if (player.timer !== timer) continue
          window.clearTimeout(timer)
          player.actor.turn(null)
        }
      }
    },
    /** Whether one more may doze off, as some stay awake. */
    dozes: () =>
      [...players].filter(({ actor }) => actor.drowsy).length <
      Math.max(1, Math.floor(players.size / DOZERS)),
  }
}

/** Puts a figure on `stage`, if there is one, and tells the others how its Bot is doing. */
export function useStage(
  actor: Actor,
  {
    on,
    stage,
    avatar,
    state,
  }: {
    on: boolean
    stage: Stage | null
    avatar: RefObject<HTMLElement | null>
    state: FigureState
  },
): void {
  const joins = on && state !== 'paused'
  useEffect(() => {
    if (!joins || !stage || !avatar.current) return
    return stage.join(actor, avatar.current)
  }, [joins, stage, avatar, actor])

  const seen = useRef(state)
  useEffect(() => {
    const before = seen.current
    seen.current = state
    if (!stage || !avatar.current || before === state) return
    if (state === 'done' || state === 'needs') return stage.tell(avatar.current, state)
  }, [stage, avatar, state])
}
