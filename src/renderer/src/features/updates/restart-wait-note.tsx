import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { BusySession } from '@shared/host-control'
import { needsYou, userWaitingCount } from '@shared/session-groups'
import { restartWaitsFor } from '@shared/updates'
import { openRequestSession, useInboxRequests } from '@renderer/features/inbox/use-requests'
import {
  hostOfSession,
  subagentOwner,
  useSessionsStore,
  waitingSessionSummaries,
} from '@renderer/stores/sessions'
import { useUpdatesStore } from '@renderer/stores/updates'

/** The dialog has the actual work list. After it closes the updater reports only counts. */
export function RestartWaitNote({
  children,
  sessions,
  onOpen,
}: {
  children: string
  sessions?: BusySession[]
  onOpen?: () => void
}) {
  const { t, i18n } = useTranslation('updates')
  const waiting = useUpdatesStore((s) => s.status?.restartWhenIdle?.sessions ?? 0)
  const work = sessions?.filter(restartWaitsFor)
  const total = work?.length ?? waiting
  const candidates = useSessionsStore(
    useShallow(({ byId }) =>
      total > 0
        ? waitingSessionSummaries(byId).filter(
            (s) => hostOfSession(s) === null && (needsYou(s) || s.origin === 'bot_main'),
          )
        : [],
    ),
  )
  const requests = useInboxRequests(i18n.language, candidates).filter(
    (item) => item.source === 'entry' || item.source === 'loading',
  )

  // A Bot can display a work session's card. The updater counts a subagent with its parent.
  const owners = useSessionsStore(
    useShallow(({ byId }) => {
      const result = new Map<string, string>()
      for (const item of requests) {
        const entry = item.source === 'entry' ? item.entry : null
        if (entry?.kind === 'decision' && !entry.blocking) continue
        const owner =
          entry && 'workSessionId' in entry && entry.workSessionId
            ? byId[entry.workSessionId]
            : item.summary
        if (!owner || hostOfSession(owner) !== null || !needsYou(owner)) continue
        const root = subagentOwner(byId, owner)
        if (
          work
            ? !work.some((s) => s.sessionId === root.id)
            : owner.origin !== 'subagent' && owner.turnStartedAt === null
        )
          continue
        result.set(item.key, root.id)
      }
      return result
    }),
  )
  const pending = requests.filter((item) => owners.has(item.key))
  // The inbox is newest first. Prefer an exact target over a session still loading its cards.
  const first = pending.findLast((item) => item.source === 'entry') ?? pending.at(-1)
  if (!first) return children

  const count = pending.reduce(
    (sum, item) => sum + (item.source === 'loading' ? userWaitingCount(item.summary) : 1),
    0,
  )
  const prompt = pending.every(
    (item) =>
      item.source === 'entry' &&
      (item.requestKind === 'permission' ||
        item.requestKind === 'access' ||
        item.requestKind === 'step'),
  )
    ? t('app.waitingApproval', { count })
    : pending.every((item) => item.requestKind === 'question')
      ? t('app.waitingAnswer', { count })
      : t('app.waitingResponse', { count })
  const running = total - new Set(owners.values()).size

  return (
    <span className="flex flex-wrap gap-x-2 whitespace-normal">
      <button
        type="button"
        className="pointer-events-auto cursor-pointer rounded-xs text-start underline decoration-border-strong underline-offset-2 outline-none hover:text-primary hover:decoration-current focus-visible:focus-ring"
        onClick={() => {
          onOpen?.()
          openRequestSession(first)
        }}
      >
        {prompt}
      </button>
      {running > 0 && <span>{t('app.stillWorking', { count: running })}</span>}
    </span>
  )
}
