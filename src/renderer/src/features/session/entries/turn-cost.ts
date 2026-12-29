import { useTranslation } from 'react-i18next'
import { isTurnUsageDisplay } from '@shared/settings'
import type { AgentId, TurnUsage } from '@shared/thread'
import { formatTurnUsageTrigger, isSubscriptionAccount, type Money } from '@shared/turn-usage'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { exactCount, tokens, turnMoney } from '@renderer/lib/format'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { useSettingsStore } from '@renderer/stores/settings-store'

export function formatDisplayedCost(costs: Money[], estimated: boolean, exact = false): string {
  const formatted = costs.map((c) => turnMoney(c.amount, c.currency, exact)).join(' + ')
  return estimated ? `~${formatted}` : formatted
}

export { amountsOf } from '@shared/turn-usage'

/**
 * Resolves whether a turn's cost is an API-price estimate on a subscription account.
 * Prefers the flag recorded when the turn finished, falling back to the agent's current account
 * for legacy turns hydrated from the usage database.
 */
export function useTurnSubscription(
  usage: TurnUsage | null,
  agentId: AgentId | null,
  hostId: string | null,
): boolean {
  const inferred = useAgentsStore((state) => {
    if (!usage || usage.subscription !== undefined || !agentId) return undefined
    const status = agentsOn(state, hostId).byId[agentId]
    if (!status) return undefined
    return isSubscriptionAccount(agentId, status.account, status.limits)
  })
  return usage?.subscription ?? inferred ?? false
}

/** What a turn's usage button shows per `usage.turnDisplay`, falling back to tokens when unpriced. */
export function useTurnCost(
  usage: TurnUsage | null,
  agentId: AgentId | null,
  hostId: string | null,
): { text: string; title: string } | null {
  const { t } = useTranslation('session')
  const tokenUnit = useTokenUnit()
  const display = useSettingsStore((s) => {
    const raw = s.settings?.usage?.turnDisplay
    return isTurnUsageDisplay(raw) ? raw : 'cost'
  })
  const subscription = useTurnSubscription(usage, agentId, hostId)
  return formatTurnUsageTrigger({
    usage,
    display,
    subscription,
    formatTokens: (total) => t('turnUsage.tokensShort', { tokens: tokens(total, tokenUnit) }),
    formatExactTokens: exactCount,
    formatCost: formatDisplayedCost,
    noPriceLabel: t('turnUsage.noPrice'),
    subscriptionNote: t('turnUsage.subscriptionNote'),
  })
}
