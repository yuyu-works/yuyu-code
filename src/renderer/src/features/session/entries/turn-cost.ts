import { useTranslation } from 'react-i18next'
import type { AgentId, TurnUsage } from '@shared/thread'
import { isSubscriptionAccount, type Money, summarizeTurnUsage } from '@shared/turn-usage'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { exactCount, tokens, turnMoney } from '@renderer/lib/format'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'

export function formatDisplayedCost(costs: Money[], estimated: boolean, exact = false): string {
  const formatted = costs.map((c) => turnMoney(c.amount, c.currency, exact)).join(' + ')
  return estimated ? `~${formatted}` : formatted
}

/** A turn's or a model's amounts, one per currency; empty when unpriced. */
export function amountsOf(costUsd: number | null, others: readonly Money[] = []): Money[] {
  return [...(costUsd !== null ? [{ currency: 'USD', amount: costUsd }] : []), ...others]
}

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

/** What a turn cost in short, or its tokens where no price is known; null when neither is. */
export function useTurnCost(
  usage: TurnUsage | null,
  agentId: AgentId | null,
  hostId: string | null,
): { text: string; title: string } | null {
  const { t } = useTranslation('session')
  const tokenUnit = useTokenUnit()
  const subscription = useTurnSubscription(usage, agentId, hostId)
  if (!usage || usage.models.length === 0) return null
  const { totalTokens } = summarizeTurnUsage(usage)
  if (totalTokens <= 0) return null
  const costs = amountsOf(usage.costUsd, usage.otherCosts)
  if (costs.length === 0) {
    return {
      text: t('turnUsage.tokensShort', { tokens: tokens(totalTokens, tokenUnit) }),
      title: `${exactCount(totalTokens)} · ${t('turnUsage.noPrice')}`,
    }
  }
  return {
    text: formatDisplayedCost(costs, subscription),
    title: subscription
      ? `${formatDisplayedCost(costs, true, true)} · ${t('turnUsage.subscriptionNote')}`
      : formatDisplayedCost(costs, false, true),
  }
}
