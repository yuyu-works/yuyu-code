// Where a job the Personal Agent handed out stands, in the words its receipt and its row in the
// Tasks view share.

import { AlertCircleIcon, Clock01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { BotReassignRef, BotRequest } from '@shared/bots'
import { useNow } from '@renderer/lib/use-now'
import { useBotsStore } from '@renderer/stores/bots'
import { jobsAhead } from './bot-tasks'
import { jobElapsed } from './personal-agent'
import type { HandoffEffectiveTone } from './personal-deliverables'

export type JobTone = HandoffEffectiveTone | 'stopped'

export const JOB_LOOKS = {
  running: { tone: 'run', word: 'running' },
  queued: { tone: 'muted', word: 'queued' },
  waiting_host: { tone: 'wait', word: 'waitingHost', icon: Clock01Icon },
  needs_you: { tone: 'needs', word: 'needsYou' },
  done: { tone: 'done', word: 'done', icon: Tick02Icon },
  failed: { tone: 'fail', word: 'failed', icon: AlertCircleIcon },
  expired: { tone: 'muted', word: 'expired', icon: Clock01Icon },
  cancelled: { tone: 'muted', word: 'cancelled' },
  stopped: { tone: 'muted', word: 'stopped' },
} as const satisfies Record<
  Exclude<JobTone, 'reassigned'>,
  { tone: string; word: string; icon?: typeof Clock01Icon }
>

/** The state in words. `movedTo` is the name of the Bot a reassigned job went to. */
export function jobStateWord(
  tone: JobTone,
  reassignedTo: BotReassignRef | undefined,
  movedTo: string,
  t: TFunction<'yuyu'>,
): string {
  if (tone !== 'reassigned') return t(`personalAgent.ticket.status.${JOB_LOOKS[tone].word}`)
  return reassignedTo?.kind === 'self'
    ? t('personalAgent.ticket.status.reassignedSelf')
    : t('personalAgent.ticket.status.reassignedTo', { name: movedTo })
}

/** The name of the Bot a reassigned job went to, as it is called now. */
export function useMovedTo(reassignedTo: BotReassignRef | undefined): string {
  const name = useBotsStore((s) => (reassignedTo ? s.byId[reassignedTo.botId]?.name : undefined))
  return name ?? reassignedTo?.botName ?? ''
}

/** What follows a job's state: how long it runs, or how many jobs its Bot does first. */
export function useJobNote(
  tone: JobTone,
  request: BotRequest | undefined,
  startedAt: number | null,
): string | null {
  const { t } = useTranslation('yuyu')
  const now = useNow()
  const ahead = useBotsStore((s) =>
    tone === 'queued' && request ? jobsAhead(request, Object.values(s.requestsById)) : null,
  )
  if (tone === 'running') return startedAt === null ? null : jobElapsed(now - startedAt)
  if (ahead === null) return null
  if (ahead > 0) return t('personalAgent.ticket.jobsAhead', { count: ahead })
  // After a restart the computer takes its cut-off jobs up a few at a time, whichever Bot has them.
  return request?.cutAt === undefined
    ? t('personalAgent.ticket.noJobsAhead')
    : t('personalAgent.ticket.carriesOn')
}
