// A Bot's chat as the Bot's figures on its page follow it: the user typing, sending and allowing
// what it asks for, and how its turns and tasks end.
import { isActivelyRunning, type SessionSummary } from '@shared/agent-host'
import type { BotRequestStatus } from '@shared/bots'
import type { UserContent } from '@shared/thread'
import { turnEndAnnouncement } from '@shared/turn-phase'
import { onAppEvent } from '@renderer/app/events'
import { firstWaiting, wentAhead } from '@renderer/features/session/waiting-card'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import type { Cue, Scene } from './yuyu/cues'

/** This long without a key is a pause. */
const TYPING_MS = 2200

// A thank-you opens a clause or closes the message. A message about one, such as to write a
// thank-you note, has it elsewhere or in quotes.
const OPENS =
  /(?:^|[,.!?;:~\n，。！？；：～])\s*(?:(?:thanks|thank you|thx)\b|谢谢|謝謝|多谢|多謝|谢啦|谢了|感谢(?!信)|感謝(?!信))/iu
const CLOSES =
  /(?:thanks|thank you|谢谢|謝謝)[你您啦了哦呀]*[\s.!~。！～…\p{Extended_Pictographic}]*$/iu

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
  const typed = (event: Event) => {
    const box = (event.target as Element).closest('[data-composer]')
    if (!box) return
    const typing = composer !== null
    composer = box
    window.clearTimeout(pause)
    pause = window.setTimeout(() => {
      composer = null
      tell('pause')
    }, TYPING_MS)
    if (!typing) tell('typing')
  }
  const sent = (content: readonly UserContent[]) => {
    window.clearTimeout(pause)
    composer = null
    tell(isThanks(content) ? 'thanked' : 'sent')
  }

  const watch = () => {
    page.addEventListener('input', typed)
    let card = sessionId && firstWaiting(sessionId)
    const stops = [
      onAppEvent((event) => {
        if (event.kind === 'message-sent' && event.sessionId === sessionId) sent(event.content)
      }),
      useBotsStore.subscribe((now, before) => {
        // A chat's first message starts its session, so it goes another way.
        const first = now.pendingMain[botId] ?? now.pendingChat[chatId]
        const last = before.pendingMain[botId] ?? before.pendingChat[chatId]
        if (first && first !== last) sent(first.content)
        if (now.requestsById === before.requestsById) return
        for (const [id, task] of Object.entries(now.requestsById)) {
          const was = before.requestsById[id]
          if (task.botId !== botId || !was || was.status === task.status) continue
          const ended = TASK_ENDS[task.status]
          if (ended) tell(ended)
        }
      }),
      useSessionsStore.subscribe(({ byId }, { byId: old }) => {
        const now = sessionId && byId[sessionId]
        const before = sessionId && old[sessionId]
        if (!now || !before || now === before) return
        if (now.permissionCount !== before.permissionCount) {
          const answered = card
          card = firstWaiting(now.id)
          if (now.permissionCount < before.permissionCount && answered && answered !== card) {
            if (wentAhead(now.id, answered)) tell('allowed')
          }
        }
        const ended = endedBadly(before, now)
        if (ended) tell(ended)
      }),
    ]
    return () => {
      page.removeEventListener('input', typed)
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
    composer: () => composer,
    // What waits elsewhere, as in another chat, is listed beside this one.
    card() {
      const id = sessionId && firstWaiting(sessionId)
      const card = id && page.querySelector(`[data-entry-id="${CSS.escape(id)}"]`)
      return card || document.querySelector('[data-bot-needs-you]')
    },
  }
}
