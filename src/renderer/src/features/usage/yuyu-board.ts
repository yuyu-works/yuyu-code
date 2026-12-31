import { useTranslation } from 'react-i18next'
import { useCallback, useMemo, useState } from 'react'
import { sortQuotaCards, windowLength } from '@shared/plan-quota'
import { localDay } from '@shared/remote/relay-report'
import {
  agents,
  backAt,
  count,
  kindOf,
  order,
  resetSlot,
  type Segment,
  type UsageAccount,
  type UsageWindow,
} from '@shared/yuyu/usage-accounts'
import { limitLength } from '@renderer/lib/format'
import { readJson, writeJson } from '@renderer/lib/storage'
import { useHostName } from '@renderer/stores/window-host'
import { accountMatches } from './yuyu-names'
import type { PlanQuotaState, QuotaCardModel, QuotaWindowItem } from './use-plan-quota'

export function orderedGroups(model: QuotaCardModel, now: number) {
  const { card, groups, main, windows } = model
  const mainWindows = new Set(main.map((item) => item.ring.limit.window))
  const mainGroups =
    main.length > 0 && main.length < windows.length
      ? groups.filter(
          (group) =>
            group.kind !== 'overage' &&
            group.items.some((item) => mainWindows.has(item.ring.limit.window)),
        )
      : []
  const leadKey = mainGroups.length === 1 ? mainGroups[0]!.key : null
  const ordered = sortQuotaCards(
    groups.map((group) => ({
      key: group.key,
      name: '',
      tier: null,
      state: card.state,
      windows: group.items,
      group,
    })),
    'risk',
    now,
  )
    .map(({ group }) => group)
    .sort(
      (a, b) =>
        Number(a.kind === 'overage') - Number(b.kind === 'overage') ||
        (leadKey === null ? 0 : Number(a.key !== leadKey) - Number(b.key !== leadKey)),
    )
  return ordered
}

type BoardWindow = UsageWindow & { item: QuotaWindowItem }
export type Account = UsageAccount<BoardWindow> & { model: QuotaCardModel }
export const ordinal = (ms: number) => Date.parse(localDay(ms)) / 86400000
const cache = new WeakMap<QuotaCardModel, Account>()
export function accountOf(model: QuotaCardModel, now: number): Account {
  const cached = cache.get(model)
  if (cached) return cached
  const result: Account = {
    model,
    id: model.key,
    agent: model.card.harnessId,
    attention: model.attention ?? null,
    state: model.state,
    days: model.expiresOn ? Date.parse(model.expiresOn) / 86400000 - ordinal(now) : null,
    groups: orderedGroups(model, now).map((group) => ({
      kind: group.kind === 'overage' ? 'extra' : group.kind,
      name: group.name,
      windows: group.items.map((item) => {
        const { analysis, ring } = item
        const length = windowLength(ring.limit)
        return {
          item,
          name: limitLength(ring.limit),
          minutes: length === null ? null : length / 60000,
          percent: item.percent,
          reached: analysis.reached,
          covered: analysis.covered,
          money: analysis.isOverage,
          resetsAt: item.resetsAt,
          runsOutAt: analysis.pace?.outAt ?? null,
        }
      }),
    })),
  }
  cache.set(model, result)
  return result
}

type Mode = 'cards' | 'list'
const layoutKey = 'usage-plan-layout'
export type Board = ReturnType<typeof useBoard>
export function useBoard({ cards, summaryCards, sort, now, scope }: PlanQuotaState) {
  const host = useHostName()
  const [manual, setManual] = useState<Mode | null>(() => {
    const mode = readJson<unknown>(layoutKey, null)
    return mode === 'cards' || mode === 'list' ? mode : null
  })
  const [filter, setFilter] = useState({
    scope,
    segment: 'all' as Segment,
    agent: '',
    query: '',
    slot: null as number | null,
  })
  const { segment, agent, query, slot } = filter
  const mode = cards.length <= 3 ? 'cards' : (manual ?? (cards.length > 24 ? 'list' : 'cards'))
  const searchable = mode === 'list' || cards.length > 24
  if (
    filter.scope !== scope ||
    (!searchable && (agent || query || segment !== 'all' || slot !== null))
  )
    setFilter({ scope, segment: 'all', agent: '', query: '', slot: null })
  const multipleHosts = useMemo(
    () => new Set(cards.flatMap(({ card }) => card.places.map((p) => p.hostId))).size > 1,
    [cards],
  )
  const all = useMemo(() => cards.map((c) => accountOf(c, now)), [cards, now])
  const top = useMemo(() => order(summaryCards.map((c) => accountOf(c, now))), [summaryCards, now])
  const matches = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    return all.filter((a) => (!agent || agent === a.agent) && accountMatches(a.model.card, q, host))
  }, [all, agent, query, host])
  const rows = useMemo(() => {
    const items = matches.filter(
      (a) =>
        (segment === 'all' || kindOf(a) === segment) &&
        (slot === null || resetSlot(backAt(a), now, ordinal) === slot),
    )
    return sort === 'risk' && mode === 'list' ? order(items) : items
  }, [matches, segment, slot, now, sort, mode])
  const choices = useMemo(() => agents(all, Infinity), [all])
  const counts = useMemo(() => count(matches), [matches])
  const selected = useMemo(() => new Set(rows.map((a) => a.id)), [rows])
  const showSlot = useCallback(
    (slot: number) => {
      setManual('list')
      setFilter({ scope, slot, query: '', agent: '', segment: 'used' })
    },
    [scope],
  )
  return {
    all,
    multipleHosts,
    searchable,
    top,
    rows,
    matches,
    choices,
    counts,
    selected,
    mode,
    query,
    agent,
    slot,
    segment,
    update: (patch: Partial<typeof filter>) => setFilter({ ...filter, ...patch }),
    showSlot,
    setMode: (mode: Mode) => {
      writeJson(layoutKey, mode)
      setManual(mode)
      setFilter({ ...filter, slot: null, segment: 'all' })
    },
  }
}

export function useLabels() {
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  return {
    all: y('usagePage.all'),
    need: t('subscription.needsAction'),
    used: t('limits.reached'),
    early: y('usagePage.early'),
    ok: y('usagePage.ok'),
    blank: y('usagePage.blank'),
  }
}
