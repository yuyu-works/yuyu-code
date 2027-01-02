import type { PlanAttention } from '../plan-subscriptions'
import type { ProviderBalance, ProviderBalanceScope } from '../providers'
import { apiReading } from './usage-balance'

export interface UsageWindow {
  name: string
  minutes: number | null
  percent: number
  reached: boolean
  covered: boolean
  money: boolean
  resetsAt: number | null
  runsOutAt: number | null
}
interface AccountGroup<W> {
  kind: string
  name: string | null
  windows: W[]
}
export interface UsageAccount<W extends UsageWindow = UsageWindow> {
  id: string
  agent: string
  attention: PlanAttention | null
  days: number | null
  state: string
  groups: AccountGroup<W>[]
}
export const states = ['need', 'used', 'early', 'ok', 'blank'] as const
export type UsageKind = (typeof states)[number]
const priorities = { stopped: 0, login: 1, soon: 2 }
const late = (time: number | null) => time ?? Infinity
const exhausted = (w: UsageWindow) => w.reached && !w.covered
const plain = (group: AccountGroup<UsageWindow>) =>
  group.kind !== 'extra' && group.windows.some((w) => !w.money)
export const lead = <W extends UsageWindow>(a: UsageAccount<W>) =>
  (a.groups.find(plain)?.windows ?? []).filter((w) => !w.money)

function tighter(w: UsageWindow, other: UsageWindow | null) {
  return (
    !other ||
    w.percent > other.percent ||
    (w.percent === other.percent && late(w.resetsAt) < late(other.resetsAt))
  )
}

// The same immutable account feeds the header, grid, reset summary and list.
function analyze(a: UsageAccount) {
  const windows = lead(a)
  let fullest: UsageWindow | null = null
  let back = -Infinity
  let out = Infinity
  let covered = false
  for (const w of windows) {
    if (tighter(w, fullest)) fullest = w
    if (exhausted(w)) back = Math.max(back, late(w.resetsAt))
    if (w.reached && w.covered) covered = true
    out = Math.min(out, late(w.runsOutAt))
  }
  const p = fullest?.percent ?? -1
  const blank =
    (a.state === 'reading' || a.state === 'failed') && a.groups.every((g) => !g.windows.length)
  const kind: UsageKind = a.attention
    ? 'need'
    : back > -Infinity
      ? 'used'
      : covered || out < Infinity || p >= 90
        ? 'early'
        : blank
          ? 'blank'
          : 'ok'
  const key: Record<UsageKind, [number, number, number]> = {
    need: [0, a.attention ? priorities[a.attention] : 0, a.attention === 'soon' ? late(a.days) : 0],
    used: [1, back, 0],
    early: [2, covered ? -Infinity : out, -p],
    ok: [3, -p, 0],
    blank: [4, a.state === 'failed' ? 0 : 1, 0],
  }
  return { kind, back, out, fullest, key: key[kind] }
}
const facts = new WeakMap<UsageAccount, ReturnType<typeof analyze>>()
function read(a: UsageAccount) {
  let found = facts.get(a)
  if (!found) {
    found = analyze(a)
    facts.set(a, found)
  }
  return found
}
export const kindOf = (a: UsageAccount) => read(a).kind
export const backAt = (a: UsageAccount) => read(a).back
export const fullest = (a: UsageAccount) => read(a).fullest
export const step = (p?: number | null) =>
  p == null || p < 12 ? 0 : p < 30 ? 1 : p < 50 ? 2 : p < 70 ? 3 : 4
export function cell(a: UsageAccount) {
  const kind = kindOf(a)
  return kind === 'ok' ? step(fullest(a)?.percent) : kind
}
export function count(list: readonly UsageAccount[]) {
  const result = { need: 0, used: 0, early: 0, ok: 0, blank: 0 }
  for (const a of list) result[kindOf(a)]++
  return result
}
export function order<T extends UsageAccount>(list: readonly T[]) {
  return [...list].sort((a, b) => {
    const x = read(a).key,
      y = read(b).key
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
  })
}

export function average(list: readonly UsageAccount[]) {
  let total = 0,
    n = 0
  for (const a of list) {
    const w = fullest(a)
    if (!w || a.attention === 'stopped' || a.attention === 'login') continue
    total += w.percent
    n++
  }
  return n ? Math.round(total / n) : null
}
export function agents(list: readonly UsageAccount[], max = 4) {
  const groups = new Map<string, UsageAccount[]>()
  for (const a of list) {
    const group = groups.get(a.agent)
    if (group) group.push(a)
    else groups.set(a.agent, [a])
  }
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length)
  const rest = new Set(sorted.length > max ? sorted.splice(max - 1).map(([agent]) => agent) : [])
  function row(agent: string | null, items: UsageAccount[], kinds?: number) {
    return {
      agent,
      count: items.length,
      average: average(items),
      ids: order(items).map((a) => a.id),
      ...(kinds ? { kinds } : {}),
    }
  }
  const rows = sorted.map(([agent, items]) => row(agent, items))
  if (rest.size)
    rows.push(
      row(
        null,
        list.filter((a) => rest.has(a.agent)),
        rest.size,
      ),
    )
  return rows
}
interface GridBounds {
  width: number
  height: number
  from: number
  min?: number
  between?: number
}
export function fit(
  counts: readonly number[],
  { width, height, from, min = 0, between = 0 }: GridBounds,
) {
  for (let size = from; size >= 5; size--) {
    const gap = size >= 14 ? 4 : size >= 10 ? 3 : 2
    const columns = Math.max(1, Math.floor((width + gap) / (size + gap)))
    const tall = counts.reduce(
      (sum, n) => sum + Math.max(min, Math.ceil(n / columns) * (size + gap) - gap),
      0,
    )
    if (tall + between * (counts.length - 1) <= height) return { size, gap, columns }
  }
  return null
}

export function title(list: readonly UsageAccount[], { left = false } = {}) {
  const c = count(list)
  const usable = { kind: 'usable', count: c.ok + c.early }
  const n = (attention: PlanAttention) => list.filter((a) => a.attention === attention).length
  const failed = list.filter((a) => !a.attention && a.state === 'failed').length
  const reading = list.filter((a) => a.state === 'reading' && kindOf(a) === 'blank').length
  const unread = { kind: 'unread', failed, reading }
  if (!list.length) return { big: { kind: 'none' }, small: null }
  if (c.blank === list.length)
    return {
      big: { kind: reading ? 'reading' : 'failed' },
      small: failed && reading ? unread : { kind: 'accounts', count: list.length },
    }
  if (c.need)
    return {
      big: { kind: 'need', count: c.need },
      small: { kind: 'need', stopped: n('stopped'), login: n('login'), soon: n('soon') },
    }
  if (c.used) {
    const first = Math.min(...list.filter((a) => kindOf(a) === 'used').map(backAt))
    const at = Number.isFinite(first) ? first : null
    return c.used === list.length
      ? { big: { kind: 'allUsed' }, small: at === null ? null : { kind: 'back', at } }
      : { big: usable, small: { kind: 'used', count: c.used, at } }
  }
  const early = list.map((a) => read(a).out).filter(Number.isFinite)
  if (early.length)
    return { big: usable, small: { kind: 'early', count: early.length, at: Math.min(...early) } }
  if (failed || reading) return { big: usable, small: unread }
  const w = list
    .map(fullest)
    .reduce<UsageWindow | null>((best, item) => (item && tighter(item, best) ? item : best), null)
  return {
    big: c.early ? usable : { kind: 'fine' },
    small: w && { kind: 'tightest', percent: left ? 100 - w.percent : w.percent, at: w.resetsAt },
  }
}

export function dialWindows<W extends UsageWindow>(a: UsageAccount<W>) {
  return a.groups.filter(plain).flatMap((g, i) =>
    g.windows
      .filter((w) => !w.money)
      .sort((x, y) => (y.minutes ?? 0) - (x.minutes ?? 0))
      .map((w, n) => ({
        w,
        label: !i || !g.name ? w.name : n ? g.name + ' ' + w.name : g.name,
      })),
  )
}
export function rings(a: UsageAccount, max = 3) {
  const all = dialWindows(a)
  return {
    show: all.slice(0, max).map(({ w, label }) => ({ window: w.name, label, percent: w.percent })),
    more: Math.max(0, all.length - max),
  }
}
export function line(a: UsageAccount) {
  const ws = lead(a)
  const { back, out, fullest } = read(a)
  const say = (kind: string, w: UsageWindow, at = w.resetsAt) => ({ kind, window: w.name, at })
  const used = ws.find((w) => exhausted(w) && late(w.resetsAt) === back)
  if (used) return say('back', used)
  const covered = ws.find((w) => w.reached && w.covered)
  if (covered) return say('covered', covered)
  const early = ws.find((w) => w.runsOutAt === out)
  if (early) return say('early', early, out)
  return fullest ? say('reset', fullest) : { kind: 'none', window: null, at: null }
}

type LocalDay = (ms: number) => number
export function resetSlot(at: number | null, now: number, day: LocalDay) {
  if (at === null || !Number.isFinite(at)) return 5
  if (at - now <= 3600000) return 0
  if (at - now <= 10800000) return 1
  const days = day(at) - day(now)
  return days <= 0 ? 2 : days <= 2 ? days + 2 : 5
}
export function resetRows(list: readonly UsageAccount[], now: number, day: LocalDay) {
  const rows = Array.from({ length: 6 }, () => ({
    total: 0,
    by: Object.create(null) as Record<string, number>,
  }))
  for (const a of list) {
    if (kindOf(a) !== 'used') continue
    const row = rows[resetSlot(backAt(a), now, day)]!
    row.total++
    row.by[a.agent] = (row.by[a.agent] ?? 0) + 1
  }
  return rows
}
export function dueSlot({ attention, days }: UsageAccount) {
  if (attention === 'stopped' || (days !== null && days < 0)) return 0
  return days === null ? 5 : days <= 3 ? 1 : days <= 7 ? 2 : days <= 30 ? 3 : 4
}
export function dueRows(list: readonly UsageAccount[]) {
  const rows = [0, 0, 0, 0, 0, 0]
  for (const a of list) rows[dueSlot(a)]!++
  return rows
}

export type Segment = 'all' | UsageKind
export function listGroups<T extends UsageAccount>(
  items: readonly T[],
  segment: Segment,
  flat: boolean,
  now: number,
  day: LocalDay,
) {
  const group = (key: Segment, rows: readonly T[], limit = Infinity, slot?: number) => ({
    key,
    rows: rows.slice(0, limit),
    total: rows.length,
    slot,
  })
  if (flat) return [group(segment, items)]
  if (segment === 'used')
    return Array.from({ length: 6 }, (_, i) =>
      group(
        'used',
        items.filter((a) => resetSlot(backAt(a), now, day) === i),
        Infinity,
        i,
      ),
    ).filter((g) => g.total)
  if (segment !== 'all') return [group(segment, items)]
  const limits = { need: 3, used: 5, early: 5, ok: 0, blank: 3 }
  return states
    .map((k) =>
      group(
        k,
        items.filter((a) => kindOf(a) === k),
        limits[k],
      ),
    )
    .filter((g) => g.total)
}

export interface UsageProvider {
  id: string
  local?: boolean
  reader?: string | null
  balance?: ProviderBalance | null
  /** The scope its synced copies settled on; without it, what its own reading says. */
  scope?: ProviderBalanceScope
}
/** What a reading says of its own scope. Older computers report a cap without naming one. */
export function knownScope(balance?: ProviderBalance | null): ProviderBalanceScope | undefined {
  return balance?.scope ?? (balance?.unlimited || (balance?.limit ?? 0) > 0 ? 'key' : undefined)
}
export function balanceScope({ scope, balance, reader }: UsageProvider): ProviderBalanceScope {
  const gateway = reader === 'new-api' || reader === 'sub2api'
  return scope ?? knownScope(balance) ?? (gateway ? 'key' : 'account')
}
function readMoney(provider: UsageProvider) {
  const { local, reader, balance } = provider
  if (local) return { kind: 'local' } as const
  const value = apiReading({
    isLocal: false,
    balanceSpec: reader ? { reader } : null,
    balance: balance ? { ...balance, scope: balanceScope(provider) } : null,
  })
  if (
    value.kind === 'failed' &&
    reader !== 'auto' &&
    reader !== 'custom' &&
    balance?.error?.includes('(HTTP 401)')
  )
    return { kind: 'key' } as const
  return value
}
export function money(provider: UsageProvider) {
  const { balance } = provider
  const value = readMoney(provider)
  if (value.kind === 'local' || value.kind === 'key') return value
  if (value.kind === 'failed' && balance) {
    return {
      kind: 'failed',
      old: Number.isFinite(balance.total) ? balance.total : null,
      currency: balance.currency,
      at: balance.fetchedAt,
    } as const
  }
  if (value.kind === 'quota')
    return {
      kind: 'quota',
      left: value.left,
      percent: value.usedPercent,
      limit: value.limit,
      currency: value.currency,
      tone: value.left <= 0 ? 'bad' : value.usedPercent >= 80 ? 'warn' : 'ok',
    } as const
  if (value.kind === 'amount' && value.keyQuota)
    return {
      kind: 'keyQuota',
      left: value.amount,
      currency: value.currency,
      tone: value.amount <= 0 ? 'bad' : 'ok',
    } as const
  if (value.kind === 'amount')
    return {
      kind: value.amount <= 0 ? 'out' : 'amount',
      currency: value.currency,
      amount: value.amount,
    } as const
  return { kind: value.kind as 'unsupported' | 'unread' | 'unknown' | 'unlimited' } as const
}
export type BalanceReading = ReturnType<typeof money>
export function balanceRank(m: BalanceReading) {
  if (m.kind === 'out' || ('tone' in m && m.tone === 'bad')) return 0
  if (m.kind === 'key') return 1
  if (m.kind === 'failed') return 2
  if (m.kind === 'quota' && m.tone === 'warn') return 3
  return 4
}
export function moneyNeeds(list: readonly UsageProvider[]) {
  return list.filter((p) => balanceRank(money(p)) < 2).length
}
export function moneyOrder(list: readonly UsageProvider[]) {
  const items = list.map((p) => ({ id: p.id, m: money(p) })).filter((x) => x.m.kind !== 'local')
  const blind = ({ m }: { m: BalanceReading }) => m.kind === 'unsupported' || m.kind === 'unknown'
  return {
    cards: items
      .filter((x) => !blind(x))
      .sort((a, b) => balanceRank(a.m) - balanceRank(b.m))
      .map((x) => x.id),
    none: items.filter(blind).map((x) => x.id),
  }
}
/** Each currency's sum over successful readings; a failed one keeps its old amount on its card. */
function balanceSums(readings: readonly BalanceReading[], keys: boolean) {
  const amounts = new Map<string, number>()
  for (const m of readings) {
    const value = keys ? 'left' in m && m.left : 'amount' in m && m.amount
    const currency = 'currency' in m && m.currency
    if (typeof value !== 'number' || value < 0 || !currency) continue
    amounts.set(currency, (amounts.get(currency) ?? 0) + value)
  }
  const rank = (c: string) => (c === 'CNY' ? 0 : c === 'USD' ? 1 : 2)
  return [...amounts]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([currency, n]) => ({ currency, amount: Math.round(n * 100) / 100 }))
}
/** `cards` decide the kind and its counts; `totals` holds each account once, for the sums. */
export function moneyTitle(
  cards: readonly UsageProvider[],
  totals: readonly BalanceReading[] = cards.map(money),
  separate = false,
) {
  const shown = cards.filter((p) => !p.local)
  const wallet = shown.some((p) => balanceScope(p) === 'account')
  const values = shown.map(money)
  const out = values.filter((m) => balanceRank(m) === 0).length
  const key = values.filter((m) => m.kind === 'key').length
  const failed = values.filter((m) => m.kind === 'failed').length
  const amounts = balanceSums(totals, false)
  const limits = wallet ? [] : balanceSums(totals, true)
  const sums = amounts.length ? amounts : limits
  if (out + key) return { kind: 'need', count: out + key, out, key, sums, failed }
  if (sums.length) return { kind: amounts.length ? 'sum' : 'keys', sums, failed }
  if (separate) return { kind: 'separate', failed }
  const kinds = new Set(
    shown.filter((p) => !wallet || balanceScope(p) === 'account').map((p) => money(p).kind),
  )
  return {
    kind: kinds.has('unlimited')
      ? 'unlimited'
      : failed
        ? 'failed'
        : kinds.has('unread')
          ? 'reading'
          : shown.length
            ? 'metered'
            : 'none',
    failed,
  }
}
export function second({
  plans,
  providers,
  last = 'quota',
}: {
  plans: number | null
  providers: number
  last?: 'quota' | 'balance'
}) {
  return plans === null ? last : plans > 0 || !providers ? 'quota' : 'balance'
}

const home: Record<string, [string, number]> = {
  codex: ['codex', 1],
  'claude-code': ['claude', 2],
  gemini: ['google', 3],
  antigravity: ['google', 3],
}
export function series(seen: readonly string[]) {
  const free = [3, 4].filter((color) => !seen.some((id) => home[id]?.[1] === color))
  const rows = new Map<string, { key: string; color: number; agents: string[] }>()
  for (const id of seen) {
    const [key, color] = Object.hasOwn(home, id)
      ? home[id]!
      : free.length
        ? ([id, free.shift()!] as const)
        : (['other', 0] as const)
    const row = rows.get(key) ?? { key, color, agents: [] as string[] }
    row.agents.push(id)
    rows.set(key, row)
  }
  return [...rows.values()].sort((a, b) => Number(!a.color) - Number(!b.color))
}
