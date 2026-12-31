import { useEffect, useMemo, useState } from 'react'
import { providerModelsCleared, type ModelProvider } from '@shared/providers'
import {
  balanceSums,
  money,
  moneyNeeds,
  moneyOrder,
  second,
  type UsageProvider,
} from '@shared/yuyu/usage-accounts'
import type { AgentId } from '@shared/thread'
import {
  hostProviderStateOf,
  usableBoundProvidersFor,
  useAgentProvidersStore,
  type HostProviderState,
} from '@renderer/stores/agent-providers'
import { readJson, writeJson } from '@renderer/lib/storage'
import type { UsageCard } from './plan-cards'
import type { PlanQuotaState } from './use-plan-quota'

export interface Wallet extends UsageProvider {
  name: string
  hostId: string | null
  provider?: ModelProvider
  card?: UsageCard
  agents: AgentId[]
}

function configured(hostId: string | null, state: HostProviderState): Wallet[] {
  const bindings = new Map<string, AgentId[]>()
  for (const id of Object.keys(state.configs) as AgentId[]) {
    for (const { provider } of usableBoundProvidersFor(id, state.configs[id], state.providers)) {
      const agents = bindings.get(provider.id) ?? []
      agents.push(id)
      bindings.set(provider.id, agents)
    }
  }
  return state.providers
    .filter((p) => !p.disabled && !p.isLocal && !providerModelsCleared(p))
    .map((provider) => ({
      id: JSON.stringify([hostId, provider.id]),
      hostId,
      provider,
      name: provider.name,
      reader: provider.balanceSpec?.reader,
      balance: provider.balance,
      agents: bindings.get(provider.id) ?? [],
    }))
}

// Harness wallets may have several currencies. Keep each total in its own unit.
function nativeWallets(card: UsageCard, name: string): Wallet[] {
  const amounts = card.balances ?? []
  const currencies = [...new Set(amounts.map((b) => b.currency))]
  if (!currencies.length) currencies.push('')
  return currencies.map((currency) => {
    const wallets = amounts.filter((b) => b.currency === currency)
    return {
      id: JSON.stringify(['native', card.key, currency]),
      card,
      name,
      hostId: card.hostId,
      agents: [...new Set(card.places.map((p) => p.agentId))],
      reader: 'auto',
      balance:
        card.state === 'reading' && !wallets.length
          ? null
          : {
              total: wallets.length ? wallets.reduce((n, w) => n + w.amount, 0) : null,
              currency,
              parts: wallets.map((w) => ({
                amount: w.amount,
                currency,
                label: w.label,
                kind: 'other' as const,
              })),
              fetchedAt: card.readAt ?? 0,
              error: card.state === 'failed' ? card.limitsError || 'Unavailable' : null,
            },
    }
  })
}

const lastTab = 'usage-last-quota-label'
export type Wallets = ReturnType<typeof useWallets>
export function useWallets({ cards, providerHosts, walletCards, reading }: PlanQuotaState) {
  const byHost = useAgentProvidersStore((s) => s.byHost)
  const data = useMemo(() => {
    const all = (providerHosts ?? []).flatMap((hostId) => {
      const state = hostProviderStateOf(byHost, hostId)
      return state ? configured(hostId, state) : []
    })
    // Number accounts before splitting currencies or sorting by balance.
    const counts = new Map<string, number>()
    const accounts = (walletCards ?? []).map((card) => {
      const key = JSON.stringify([card.hostId, card.harnessId, card.walletName])
      const number = (counts.get(key) ?? 0) + 1
      counts.set(key, number)
      return { card, key, number }
    })
    for (const { card, key, number } of accounts) {
      const name = card.walletName ?? card.harnessId
      all.push(...nativeWallets(card, counts.get(key) === 1 ? name : name + ' ' + number))
    }
    const index = new Map(all.map((w) => [w.id, w]))
    const ordered = moneyOrder(all)
    const visible = ordered.cards.map((id) => index.get(id)!)
    const blind = ordered.none.map((id) => index.get(id)!)
    const totals = balanceSums(visible.map(money))
    const readAt = Math.max(0, ...all.map((w) => w.balance?.fetchedAt ?? 0))
    return { all, visible, blind, totals, readAt, needs: moneyNeeds(all) }
  }, [byHost, providerHosts, walletCards])
  const [last, setLast] = useState<'quota' | 'balance'>(() =>
    readJson<unknown>(lastTab, null) === 'balance' ? 'balance' : 'quota',
  )
  const loading =
    !cards.length &&
    !data.all.length &&
    (reading || providerHosts?.some((id) => hostProviderStateOf(byHost, id)?.loading))
  const tab = second({ plans: loading ? null : cards.length, providers: data.all.length, last })
  if (tab !== last) setLast(tab)
  useEffect(() => {
    writeJson(lastTab, tab)
  }, [tab])
  return { ...data, only: tab === 'balance' }
}
