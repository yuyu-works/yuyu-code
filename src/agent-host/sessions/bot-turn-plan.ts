// How a Bot's message runs in a session it did not start, and what is said when it cannot.

import { botTurnLevel, scopeLevelOf, scopeOfLevel } from '@shared/bot-grants'
import { readHoldOf } from '@shared/bot-read-agents'
import { BOT_GATED_HARNESSES, type BotGrantLevel } from '@shared/bots'
import { harnessOf } from '@shared/agents'
import { template } from '@shared/message-templates'
import type { ModeRank } from '@shared/permission-modes'
import { askingModeForScope, type PermissionScope } from '@shared/routines'
import type { AgentId, ConfigOption, FromSession } from '@shared/thread'
import { t } from '../i18n'
import { ownModeOf } from './bot-levels'
import type { Live } from './live'

/** As the session is, or in `mode` with Kettu answering inside `scope`. */
export type BotTurnPlan =
  { optionId: string; mode: string; scope: PermissionScope | null } | { mode: null }

/** The plan for a turn at `level`; null when the agent has no mode narrow enough. */
export function planBotTurn(
  live: Live,
  level: BotGrantLevel,
  outside: boolean,
  rankOf: (agentId: AgentId, config: readonly ConfigOption[]) => ModeRank | null,
): BotTurnPlan | null {
  const config = live.thread.session.config
  const option = config.find(
    (candidate) => candidate.category === 'mode' && candidate.type === 'select',
  )
  // While a Bot's lowered mode is still set, the user's own mode is the one to compare with.
  const own = ownModeOf(live)
  const userConfig = config.map((item) =>
    item === option && own !== null ? { ...item, value: own } : item,
  )
  const agentId = live.record.agentId
  if (outside && level === 'read' && readHoldOf(agentId) === 'none') return null
  const turn = botTurnLevel(level, rankOf(agentId, userConfig))
  if (!turn.lowers || turn.level === 'full') return { mode: null }
  const asking = askingModeForScope(agentId, scopeLevelOf(turn.level))
  if (asking === null || !option || !option.choices?.some((c) => c.value === asking)) {
    return null
  }
  return {
    optionId: option.id,
    mode: asking,
    scope: BOT_GATED_HARNESSES.has(harnessOf(agentId)) ? scopeOfLevel(turn.level) : null,
  }
}

/** What the owner is told of dropped messages; null when only webhook calls were, which say so. */
export function droppedNotice(batch: readonly { from?: FromSession }[], agent: string) {
  if (batch.every((item) => item.from?.webhookCall)) return null
  return {
    severity: 'warning' as const,
    title: t('session.messageDropped.title'),
    description: t('session.messageDropped.description', {
      from: batch[0]!.from?.title ?? '',
      agent,
    }),
  }
}

/** Another delivery request must not bring the same message forward during its delay. */
export function waitingForBotMode(live: Live): boolean {
  const retry = live.botModeRetry
  return !!retry && live.interSessionTimer !== null && live.pendingInterSession[0]?.id === retry.id
}

/** Keep the message queued and tell the owner once if the agent keeps declining its mode. */
export function retryBotMode(live: Live, id: string, firstMs: number, retry: () => void) {
  const failures = live.botModeRetry?.id === id ? live.botModeRetry.failures + 1 : 1
  live.botModeRetry = { id, failures }
  if (live.interSessionTimer) clearTimeout(live.interSessionTimer)
  live.interSessionTimer = setTimeout(
    () => {
      live.interSessionTimer = null
      retry()
    },
    Math.min(60_000, firstMs * 2 ** (failures - 1)),
  )
  live.interSessionTimer.unref?.()
  if (failures !== 3) return null
  return {
    severity: 'warning' as const,
    title: t('notice.botModeRetry.title'),
    titleTemplate: template('notice.botModeRetry.title'),
    description: t('notice.botModeRetry.description'),
    descriptionTemplate: template('notice.botModeRetry.description'),
  }
}
