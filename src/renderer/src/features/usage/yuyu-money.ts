import { useEffect, useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import { providerModelsCleared, type ModelProvider } from '@shared/providers'
import { useShallow } from 'zustand/react/shallow'
import { second, type UsageProvider } from '@shared/yuyu/usage-accounts'
import { usageWallets } from '@shared/yuyu/usage-wallets'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import type { AgentId } from '@shared/thread'
import {
  hostProviderStateOf,
  usableBoundProvidersFor,
  useAgentProvidersStore,
  type HostProviderState,
} from '@renderer/stores/agent-providers'
import { currentLocale } from '@renderer/lib/i18n'
import { readJson, writeJson } from '@renderer/lib/storage'
import type { UsageCard } from './plan-cards'
import type { PlanQuotaState } from './use-plan-quota'

export interface Wallet extends UsageProvider {
  name: string
  showHost?: boolean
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
  const online = useHostsStore(
    useShallow((s) =>
      otherHosts(s)
        .filter((h) => h.connection.state === 'online')
        .map((h) => h.id),
    ),
  )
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
    return usageWallets(all, new Set(online))
  }, [byHost, online, providerHosts, walletCards])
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

export function amount(n: number, currency: string) {
  if (currency === 'CNY' || currency === 'USD')
    return (currency === 'CNY' ? '¥' : '$') + n.toFixed(2)
  return (
    n.toLocaleString(currentLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
    ' ' +
    currency
  )
}

export function walletTotal({ title }: Pick<Wallets, 'title'>) {
  return (title.sums ?? []).map((v) => amount(v.amount, v.currency)).join(' + ')
}

/** What the total leaves out, said beside it. */
export function walletNotes(
  { title, separate }: Pick<Wallets, 'title' | 'separate'>,
  t: TFunction<'yuyu'>,
) {
  return [
    separate && t('usagePage.separate'),
    title.failed > 0 && t('usagePage.unreadCount', { n: title.failed }),
  ].filter((note) => note !== false)
}

/** What stands in for a total that has no amount. */
export function walletWord({ title }: Pick<Wallets, 'title'>, t: TFunction<'yuyu'>) {
  if (title.kind === 'unlimited') return t('usagePage.unlimited')
  if (title.kind === 'failed') return t('usagePage.failed')
  return title.kind === 'metered' ? t('usagePage.metered') : '—'
}
