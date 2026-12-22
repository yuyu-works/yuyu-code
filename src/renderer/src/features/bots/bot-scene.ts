// A Bot's chat as the Bot's figures on its page follow it: the user typing, sending and allowing
// what it asks for, and how its turns and tasks end. Elsewhere they hear only of the bad ends.
import { isActivelyRunning, type SessionSummary } from '@shared/agent-host'
import { botChats, type BotRequestStatus, type BotView } from '@shared/bots'
import type { UserContent } from '@shared/thread'
import { turnEndAnnouncement } from '@shared/turn-phase'
import { onAppEvent } from '@renderer/app/events'
import { firstWaiting, wentAhead } from '@renderer/features/session/waiting-card'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import type { Cue, Scene } from './yuyu/cues'

/** This long without an edit is a pause. */
const TYPING_MS = 2200

// A thank-you opens a clause or closes the message. A message about one, such as to write a
// thank-you note, has it elsewhere or in quotes.
const OPENS =
  /(?:^|[,.!?;:~\n，。！？；：～])[^\S\n]*(?:(?:thanks|thank you|thx)\b|谢谢|謝謝|多谢|多謝|谢啦|谢了|感谢(?!信)|感謝(?!信))/iu
const CLOSES =
  /(?:thanks|thank you|谢谢|謝謝)[你您啦了哦呀]*[\s.!~。！～…\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}]*$/iu

const isThanks = (content: readonly UserContent[]) =>
  content.some((part) => part.type === 'text' && (OPENS.test(part.text) || CLOSES.test(part.text)))

/** The ends of a task that went wrong or was called off. */
const TASK_ENDS: Partial<Record<BotRequestStatus, 'failed' | 'stopped'>> = {
  failed: 'failed',
  cancelled: 'stopped',
  expired: 'stopped',
}

/** How the turn ended that `now` tells of, when not well. */
function endedBadly(before: SessionSummary, now: SessionSummary): 'failed' | 'stopped' | null {
  const crashed = now.status === 'failed' && before.status !== 'failed'
  if (crashed || turnEndAnnouncement(before, now) === 'failed') return 'failed'
  const stopped = now.interrupted || now.lastTurn?.reason === 'cancelled'
  return stopped && isActivelyRunning(before) && !isActivelyRunning(now) ? 'stopped' : null
}

/** Tells of the Bot's tasks that go wrong or are called off. */
const watchTasks = (botId: string, tell: (cue: Cue) => void) =>
  useBotsStore.subscribe(({ requestsById }, { requestsById: old }) => {
    if (requestsById === old) return
    for (const [id, task] of Object.entries(requestsById)) {
      const was = old[id]
      if (task.botId !== botId || !was || was.status === task.status) continue
      const ended = TASK_ENDS[task.status]
      if (ended) tell(ended)
    }
  })

/** Tells of the cards that wait in a session and are answered, and of its turns that end badly. */
function watchSession(sessionId: string, tell: (cue: Cue) => void): (() => void)[] {
  let card = firstWaiting(sessionId)
  const follow = () => {
    const last = card
    card = firstWaiting(sessionId)
    if (card === last) return
    if (last && wentAhead(sessionId, last)) tell('allowed')
    else if (card) tell('asks')
  }
  return [
    // The card itself is followed, as its thread may load after the page, and as one may be answered
    // and the next one ask before the count of them is told.
    useThreadsStore.subscribe(({ replicas }, { replicas: old }) => {
      if (replicas[sessionId] === old[sessionId]) return
      if (card || useSessionsStore.getState().byId[sessionId]?.permissionCount) follow()
    }),
    useSessionsStore.subscribe(({ byId }, { byId: old }) => {
      const now = byId[sessionId]
      const before = old[sessionId]
      if (!now || now === before) return
      if (now.permissionCount !== before?.permissionCount) follow()
      const ended = before && endedBadly(before, now)
      if (ended) tell(ended)
    }),
  ]
}

/** The chat in `page`, watched only while a figure listens. */
export function botScene({
  botId,
  chatId,
  sessionId,
  page,
}: {
  botId: string
  chatId: string
  /** None before the chat's first message. */
  sessionId: string | null
  page: HTMLElement
}): Scene {
  const hearing = new Set<(cue: Cue) => void>()
  let composer: Element | null = null
  let pause = 0
  let stop: (() => void) | null = null
  const tell = (cue: Cue) => {
    for (const hear of hearing) hear(cue)
  }
  const rest = () => {
    composer = null
    tell('pause')
  }
  const edited = (draft: string, empty: boolean) => {
    const box = page.querySelector(`[data-composer-session="${CSS.escape(draft)}"]`)
    if (!box) return
    const typing = composer !== null
    window.clearTimeout(pause)
    if (empty) {
      if (typing) rest()
      return
    }
    composer = box
    pause = window.setTimeout(rest, TYPING_MS)
    if (!typing) tell('typing')
  }
  const sent = (content: readonly UserContent[]) => {
    window.clearTimeout(pause)
    composer = null
    tell(isThanks(content) ? 'thanked' : 'sent')
  }

  const watch = () => {
    const stops = [
      onAppEvent((event) => {
        if (event.kind === 'draft-edited') edited(event.draft, event.empty)
        else if (event.kind === 'message-sent' && event.sessionId === sessionId) sent(event.content)
      }),
      useBotsStore.subscribe((now, before) => {
        // A chat's first message starts its session, so it goes another way.
        const first = now.pendingMain[botId] ?? now.pendingChat[chatId]
        const last = before.pendingMain[botId] ?? before.pendingChat[chatId]
        if (first && first !== last) sent(first.content)
      }),
      watchTasks(botId, tell),
    ]
    if (sessionId) stops.push(...watchSession(sessionId, tell))
    return () => {
      window.clearTimeout(pause)
      composer = null
      for (const end of stops) end()
    }
  }

  return {
    listen(hear) {
      hearing.add(hear)
      stop ??= watch()
      return () => {
        hearing.delete(hear)
        if (hearing.size > 0) return
        stop?.()
        stop = null
      }
    },
    view: {
      composer: () => composer,
      // Some kinds of card load on first use, but the chat has a row for each from the start. What
      // waits elsewhere, as in another chat, is listed beside this one.
      card() {
        const id = sessionId && firstWaiting(sessionId)
        const at = id && CSS.escape(id)
        const card = at && page.querySelector(`[data-entry-id="${at}"], [data-message-id="${at}"]`)
        return card || document.querySelector('[data-bot-needs-you]')
      },
    },
  }
}

/** A Bot away from its page: only that a turn in one of its chats, or a task, ends badly. */
export function botEndings(botId: string): Scene {
  let bot: BotView | undefined
  let chats: string[] = []
  const turns = (tell: (cue: Cue) => void) =>
    useSessionsStore.subscribe(({ byId }, { byId: old }) => {
      if (byId === old) return
      const now = useBotsStore.getState().byId[botId]
      if (now !== bot) {
        bot = now
        chats = now ? botChats(now).flatMap(({ sessionId }) => sessionId ?? []) : []
      }
      for (const id of chats) {
        const before = old[id]
        const after = byId[id]
        const ended = before && after && before !== after && endedBadly(before, after)
        if (ended) tell(ended)
      }
    })
  return {
    listen(hear) {
      const stops = [watchTasks(botId, hear), turns(hear)]
      return () => {
        for (const stop of stops) stop()
      }
    },
  }
}
