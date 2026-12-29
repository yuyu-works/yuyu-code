import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import type { ThreadEntry } from '@shared/thread'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import {
  ANSWER_PAUSE_MS,
  AnswerPause,
  movedElsewhere,
  pauseHandlers,
} from '@renderer/lib/answer-pause'
import {
  acceptedAnswer,
  channelReplyKey,
  entryKey,
  forgetOwnAnswer,
  pendingAnswer,
  requestKey,
  suggestionKey,
} from '@renderer/lib/own-answers'
import { entryIdAt } from '@renderer/lib/protected-surface'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { cardIdOf } from './entries/workflow-tools'
import { pauseCardKeys, waitingEntries } from './waiting-card'

/** What an answer to a waiting entry is noted under. */
export function answerKeyOf(sessionId: string, entry: ThreadEntry): string {
  if ((entry.kind === 'tool' || entry.kind === 'bot_work_request') && entry.permission) {
    return requestKey(entry.permission.requestId)
  }
  if (entry.kind === 'bot_channel_reply') return channelReplyKey(entry.replyId)
  const suggestion = entry.kind === 'tool' ? cardIdOf(entry) : null
  return suggestion ? suggestionKey(suggestion) : entryKey(sessionId, entry.id)
}

/**
 * Content fingerprint for waiting cards that can mutate in place under the same entry id when
 * folder configuration changes or a decision is revised.
 */
export function waitingEntryRevision(entry: ThreadEntry): string | null {
  if (entry.kind === 'decision') return String(entry.version)
  if (entry.kind === 'project_mcp') {
    return JSON.stringify({
      servers: entry.servers,
      items: entry.items ?? [],
      files: entry.files ?? [],
      selfRun: entry.selfRun ?? [],
      folderTrust: entry.folderTrust === true,
      instructions: entry.instructions === true,
    })
  }
  if (entry.kind === 'project_hooks') {
    return JSON.stringify(entry.hooks)
  }
  return null
}

function titleOf(sessionId: string, entry: ThreadEntry): string {
  const suggestion = entry.kind === 'tool' ? cardIdOf(entry) : null
  if (suggestion) {
    return useSuggestionsStore.getState().byId[suggestion]?.workflow.name ?? ''
  }
  const summary = useSessionsStore.getState().byId[sessionId]
  return (summary && entryToInboxItem(entry, summary, undefined)?.title) ?? ''
}

/**
 * Pauses the thread's waiting cards when one of them was handled elsewhere and another took its
 * place, under the pointer or as the one the keys answer. `handlers` go on the session's root.
 */
export function useWaitingPause(sessionId: string, root: RefObject<HTMLElement | null>) {
  const [{ clicks, keys }] = useState(() => ({
    clicks: new AnswerPause(),
    keys: new AnswerPause(),
  }))

  useLayoutEffect(() => {
    const stateOf = () => useThreadsStore.getState().replicas[sessionId]?.state
    const keysOf = (entries: ThreadEntry[]) => entries.map((entry) => answerKeyOf(sessionId, entry))
    const revisionsOf = (entries: ThreadEntry[]) => {
      const map = new Map<string, string>()
      for (const entry of entries) {
        const rev = waitingEntryRevision(entry)
        if (rev !== null) map.set(answerKeyOf(sessionId, entry), rev)
      }
      return map
    }
    let state = stateOf()
    const initial = waitingEntries(sessionId)
    let before = keysOf(initial)
    let beforeRevs = revisionsOf(initial)
    let emptySince: number | undefined
    let clickTurn = 0
    let keyTurn = 0
    const check = () => {
      const prior = state
      state = stateOf()
      const entries = waitingEntries(sessionId)
      if (!entries.length) {
        emptySince ??= performance.now()
        return
      }
      if (emptySince !== undefined && performance.now() - emptySince >= ANSWER_PAUSE_MS) {
        before = []
        beforeRevs.clear()
      }
      emptySince = undefined
      for (const entry of entries) {
        if (entry.kind !== 'decision') continue
        const old = prior?.byId[entry.id]
        if (old?.kind === 'decision' && (old.status !== 'waiting' || old.version !== entry.version)) {
          forgetOwnAnswer(answerKeyOf(sessionId, entry))
        }
      }
      const after = keysOf(entries)
      const afterRevs = revisionsOf(entries)
      const previous = before
      const moved = movedElsewhere(previous, after, acceptedAnswer)
      const mutatedClicks = [...afterRevs].some(
        ([key, rev]) => beforeRevs.has(key) && beforeRevs.get(key) !== rev,
      )
      const firstKey = after[0]
      const mutatedKeys =
        firstKey !== undefined &&
        beforeRevs.has(firstKey) &&
        afterRevs.has(firstKey) &&
        beforeRevs.get(firstKey) !== afterRevs.get(firstKey)
      before = after
      beforeRevs = afterRevs
      if (!moved.clicks && !mutatedClicks) return
      const releaseClicks = !mutatedClicks && !clicks.active
      const releaseKeys = moved.keys && !mutatedKeys && !keys.active
      clicks.start(root.current)
      const click = ++clickTurn
      if (moved.keys || mutatedKeys) {
        keyTurn++
        keys.start(null)
        keys.say(titleOf(sessionId, entries[0]!))
      }
      const key = keyTurn
      // The patch normally arrives before the receipt. Only the winning request can
      // shorten this pause, and never a newer pause or one for changed content.
      for (const id of previous) {
        if (after.includes(id)) continue
        pendingAnswer(id)?.then(
          () => {
            const still = movedElsewhere(previous, after, acceptedAnswer)
            if (releaseClicks && click === clickTurn && !still.clicks) clicks.end()
            if (releaseKeys && key === keyTurn && !still.keys) keys.end()
          },
          () => {},
        )
      }
    }
    const stops = [
      useThreadsStore.subscribe(() => {
        if (stateOf() !== state) check()
      }),
      useSuggestionsStore.subscribe(check),
      pauseCardKeys(sessionId, keys),
    ]
    return () => {
      clickTurn++
      keyTurn++
      for (const stop of stops) stop()
      clicks.end()
      keys.end()
    }
  }, [sessionId, root, clicks, keys])

  const handlers = useMemo(() => {
    const onWaitingCard = (target: Element) => {
      const id = entryIdAt(target, sessionId)
      return id !== null && waitingEntries(sessionId).some((entry) => entry.id === id)
    }
    return pauseHandlers(onWaitingCard, clicks, keys)
  }, [sessionId, clicks, keys])
  return { handlers, keys }
}
