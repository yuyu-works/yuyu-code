import type { WindowChoice } from './model'
import type { UsageCard } from './plan-cards'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { harnessOf, type AgentId, type HarnessId } from '@shared/thread'
import { readJson, writeJson } from '@renderer/lib/storage'
import { AGENT_NAMES } from '@renderer/stores/agents'
import { openUsageAccount, useUsageStore } from '@renderer/stores/usage'
import { usageAgentName } from './series'
import type { PlanQuotaState, QuotaCardModel } from './use-plan-quota'

const hiddenKey = 'usage-hide-names'
const orderKey = 'usage-account-numbers'
type Numbers = Map<string, number>
const saved = readJson<unknown>(orderKey, [])
const numbers: Numbers = new Map()
const aliases = new WeakMap<QuotaCardModel, QuotaCardModel>()
if (Array.isArray(saved)) {
  for (const pair of saved) {
    if (
      Array.isArray(pair) &&
      typeof pair[0] === 'string' &&
      Number.isSafeInteger(pair[1]) &&
      pair[1] > 0
    )
      numbers.set(pair[0], pair[1])
  }
}

// A card key can contain an email. Store only an opaque local index for its ordinal.
function indexKey(harness: string, key: string) {
  let a = 2166136261
  let b = 5381
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 16777619)
    b = Math.imul(b, 33) ^ key.charCodeAt(i)
  }
  return harness + ':' + (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36)
}

export const UsageNames = createContext<typeof usageAgentName>(usageAgentName)
export const useUsageName = () => useContext(UsageNames)

export function useUsageNames(source: PlanQuotaState, ids: readonly AgentId[]) {
  const [hidden, setHidden] = useState(() => readJson<unknown>(hiddenKey, false) === true)
  const { cards, externalSections, summaryCards, unreported, limitsOff } = source
  const names = useMemo(() => {
    const max = new Map<string, number>()
    const additions = new Map<string, number>()
    for (const [key, n] of numbers) {
      const harness = key.slice(0, key.lastIndexOf(':'))
      max.set(harness, Math.max(max.get(harness) ?? 0, n))
    }
    function assign(harness: HarnessId, key: string) {
      const index = indexKey(harness, key)
      const old = numbers.get(index) ?? additions.get(index)
      if (old) return old
      const next = (max.get(harness) ?? 0) + 1
      max.set(harness, next)
      additions.set(index, next)
      return next
    }
    const agents = new Map<AgentId, number>()
    const accounts = new Map<string, number>()
    for (const model of [...cards, ...externalSections.flatMap((s) => s.cards)]) {
      const n = assign(model.card.harnessId, model.key)
      accounts.set(model.key, n)
      for (const place of model.card.places)
        if (!agents.has(place.agentId)) agents.set(place.agentId, n)
    }
    for (const id of [...ids, ...unreported.map((a) => a.id), ...limitsOff.map((a) => a.id)]) {
      if (!agents.has(id)) agents.set(id, assign(harnessOf(id), 'agent:' + id))
    }
    const alias = (harness: HarnessId, n?: number) => {
      const title = AGENT_NAMES[harness] ?? harness
      return n && (max.get(harness) ?? 0) > 1 ? title + ' ' + n : title
    }
    const name = (id: AgentId) => alias(harnessOf(id), agents.get(id))
    function mask(model: QuotaCardModel): QuotaCardModel {
      const { card } = model
      const title = alias(card.harnessId, accounts.get(model.key))
      const cached = aliases.get(model)
      if (cached?.name === title) return cached
      const result = {
        ...model,
        name: title,
        card: {
          ...card,
          name: title,
          email: null,
          places: card.places.map((p) => ({ ...p, agentName: title })),
          awaitsRun: card.awaitsRun ? title : undefined,
        },
      }
      aliases.set(model, result)
      return result
    }
    const masked = hidden
      ? {
          cards: cards.map(mask),
          externalSections: externalSections.map((s) => ({ ...s, cards: s.cards.map(mask) })),
          summaryCards: summaryCards.map(mask),
          limitsOff: limitsOff.map((a) => ({ ...a, name: name(a.id) })),
          unreported: unreported.map((a) => ({ ...a, name: name(a.id) })),
        }
      : null
    return { additions, name: hidden ? name : usageAgentName, masked }
  }, [hidden, cards, externalSections, summaryCards, ids, unreported, limitsOff])
  useEffect(() => {
    if (!names.additions.size) return
    for (const [key, n] of names.additions) numbers.set(key, n)
    writeJson(orderKey, Array.from(numbers))
  }, [names])
  const toggleNames = () => {
    writeJson(hiddenKey, !hidden)
    setHidden(!hidden)
  }
  return {
    quota: names.masked ? { ...source, ...names.masked } : source,
    hidden,
    toggleNames,
    name: names.name,
  }
}

let recent: string[] = []
export function useRecentAccounts() {
  const key = useUsageStore((s) => s.accountChip?.card)
  useEffect(() => {
    if (key) recent = [key, ...recent.filter((k) => k !== key)].slice(0, 3)
  }, [key])
  return key ? [key, ...recent.filter((k) => k !== key)].slice(0, 3) : recent
}

export function viewAccount(card: UsageCard, window?: WindowChoice) {
  if (card.places.length && !card.externalSource)
    openUsageAccount(
      {
        card: card.key,
        name: card.name,
        tier: card.tier,
        hostId: card.hostId,
        agentId: card.agentId,
        places: card.places,
      },
      window,
    )
}

export function accountMatches(
  card: UsageCard,
  query: string,
  host: (id: string | null) => string,
) {
  return (
    !query ||
    [card.name, card.email, ...card.places.flatMap((p) => [p.agentName, host(p.hostId)])].some(
      (s) => s?.toLocaleLowerCase().includes(query),
    )
  )
}

/** Keep Latin names separate from the final Chinese conjunction, without touching the names. */
export function usageList(locale: string, names: string[]) {
  const list = new Intl.ListFormat(locale, { type: 'conjunction' })
  if (!locale.startsWith('zh')) return list.format(names)
  return list
    .formatToParts(names)
    .map(({ type, value }, i, parts) =>
      type === 'literal' &&
      value === '和' &&
      /[A-Za-z0-9]$/.test(parts[i - 1]?.value ?? '') &&
      /^[A-Za-z0-9]/.test(parts[i + 1]?.value ?? '')
        ? ' 和 '
        : value,
    )
    .join('')
}
