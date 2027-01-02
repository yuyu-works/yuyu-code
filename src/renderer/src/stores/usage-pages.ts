// An entry owns the host replies and the merged page, never a separate copy per metric.
import type { UsageSummary } from '@shared/usage'
import { mergeSummaries } from '@shared/usage-merge'
import { comparison, rangeOf } from '@renderer/features/usage/model'
import type { UsageFilters, UsagePage } from './usage'
import { useUsageCurrency } from './usage-currency'

const MAX_PAGES = 8
// In addition to the page on screen. The worker reserves up to another 4 MiB.
const MAX_BYTES = 5 * 1024 * 1024
type Host = string | null

export function pageKey(
  hosts: readonly Host[],
  filters: UsageFilters,
  today: number,
  firstDay: number,
  now: number,
): string {
  const { scope, model, project, range, agent } = filters
  const compare = comparison(range, rangeOf(range, today, null), today, now)
  return JSON.stringify([
    hosts,
    scope,
    model,
    project,
    range,
    agent,
    useUsageCurrency.getState().chosen,
    today,
    firstDay,
    compare.kind === 'sameTime' ? compare.range.to : null,
  ])
}

function textBytes(value: string | null | undefined): number {
  return value ? 32 + 2 * value.length : 0
}

// Charge for row objects, boxed numbers, strings, currency splits and array slots. A merged
// project usually points at its host row. Don't charge twice for that same reference.
function weight(page: UsagePage): number {
  let bytes = 4096 + (page.starts.length + (page.hours?.starts.length ?? 0)) * 16
  const seen = new Set<object>()
  const count = (s: UsageSummary) => {
    if (seen.has(s)) return
    seen.add(s)
    bytes += 1024 + textBytes(s.pricesAsOf)
    for (const id of s.agents) bytes += textBytes(id) + 64
    for (const rows of [s.days, s.clock ?? [], s.models, s.projects]) {
      bytes += rows.length * 16
      for (const row of rows) {
        if (seen.has(row)) continue
        seen.add(row)
        bytes += 208 + textBytes(row.agentId)
        if ('project' in row) bytes += textBytes(row.project) + textBytes(row.plugin)
        if ('model' in row) bytes += textBytes(row.model)
        if (row.currencies)
          for (const split of row.currencies) bytes += 320 + textBytes(split.currency)
        if (bytes > MAX_BYTES) return
      }
    }
  }
  for (const group of [page.byHost.summaries, page.byHost.hours, page.byHost.sameTime]) {
    for (const answer of group.values()) count(answer)
  }
  count(page.summary)
  if (page.hours) count(page.hours.summary)
  if (page.sameTime) count(page.sameTime)
  return bytes
}

// Compare the wire values, including optional counts, currency splits and host ownership.
// Comparing only merged totals would miss a transfer between two accounts.
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]))
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  for (const k in left) if (!equal(left[k], right[k])) return false
  for (const k in right) if (!Object.hasOwn(left, k)) return false
  return true
}

export function unchanged(a: UsagePage, b: UsagePage): boolean {
  return (
    equal(a.starts, b.starts) &&
    equal(a.range, b.range) &&
    equal(a.compare, b.compare) &&
    equal(a.clock, b.clock) &&
    equal(a.missing, b.missing) &&
    equal(a.hours?.starts, b.hours?.starts) &&
    (['summaries', 'hours', 'sameTime'] as const).every((k) => {
      const left = a.byHost[k],
        right = b.byHost[k]
      if (left.size !== right.size) return false
      for (const [host, value] of left) if (!equal(value, right.get(host))) return false
      return true
    })
  )
}

// Keep the original replies (and their receipt order), never a total that includes a removed host.
function retained(page: UsagePage, keep: (host: Host) => boolean): UsagePage | null {
  const select = (map: ReadonlyMap<Host, UsageSummary>) =>
    new Map([...map].filter(([host]) => keep(host)))
  const summaries = select(page.byHost.summaries)
  if (!summaries.size) return null
  const hours = select(page.byHost.hours)
  const sameTime = select(page.byHost.sameTime)
  return {
    ...page,
    byHost: { summaries, hours, sameTime },
    summary: mergeSummaries([...summaries.values()]),
    used: Object.fromEntries([...summaries].map(([id, answer]) => [id ?? '', answer.agents])),
    hours: page.hours && { ...page.hours, summary: mergeSummaries([...hours.values()]) },
    sameTime: sameTime.size === summaries.size ? mergeSummaries([...sameTime.values()]) : null,
    missing: page.missing.filter(keep),
  }
}

export class UsagePages {
  private entries = new Map<
    string,
    { page: UsagePage; before: Map<Host, UsagePage>; bytes: number; idle: boolean; stale: boolean }
  >()
  private day: number | null = null
  private active: string | null = null
  private idleFull = false

  clear(host?: Host): void {
    this.idleFull = false
    if (host === undefined) return this.entries.clear()
    for (const [key, entry] of this.entries) {
      const { page, before } = entry
      if (!page.byHost.summaries.has(host) && !before.has(host) && !page.missing.includes(host))
        continue
      let current = retained(page, (id) => id !== host)
      const prior = new Map<Host, UsagePage>()
      let bytes = textBytes(key) + (current ? weight(current) : 0)
      // A prior page may also contain superseded replies. Keep only its owners in this entry.
      for (const old of new Set(before.values())) {
        const kept = retained(old, (id) => id !== host && before.get(id) === old)
        if (!kept) continue
        bytes += weight(kept)
        if (!current) current = kept
        else for (const id of kept.byHost.summaries.keys()) prior.set(id, kept)
      }
      if (!current || bytes > MAX_BYTES) this.entries.delete(key)
      else this.entries.set(key, { ...entry, page: current, before: prior, bytes, stale: true })
    }
    this.trim()
  }

  // A write invalidates the combined result, but other computers may now be offline.
  invalidate(host: Host): void {
    for (const entry of this.entries.values()) {
      if (entry.page.byHost.summaries.has(host)) entry.stale = true
    }
  }

  // Never re-read a range on every visit just to evict it immediately. Keep the last
  // answers of disconnected hosts even when a different computer invalidated the page.
  canWarm(online: (host: Host) => boolean): boolean {
    for (const [key, entry] of this.entries) {
      if (
        key !== this.active &&
        entry.stale &&
        [...entry.page.byHost.summaries.keys(), ...entry.before.keys()].every(online)
      ) {
        this.entries.delete(key)
        this.idleFull = false
      }
    }
    return !this.idleFull && this.entries.size < MAX_PAGES
  }

  has(key: string): boolean {
    return this.entries.get(key)?.stale === false
  }

  // Visiting a cached page or merging a different computer cannot refresh this answer.
  private sequence = 0
  private received = new WeakMap<UsageSummary, number>()

  noteAnswers(page: UsagePage, hosts: readonly Host[]): void {
    const order = ++this.sequence
    for (const host of hosts) {
      const answer = page.byHost.summaries.get(host)
      if (answer) this.received.set(answer, order)
    }
  }

  lastFor(
    host: Host,
    filters: UsageFilters,
    today: number,
    firstDay: number,
    current: UsagePage | null,
  ): UsagePage | null {
    let latest: UsagePage | null = null
    let newest = -1
    const pages = Array.from(this.entries.values(), (entry) => entry.before.get(host) ?? entry.page)
    for (const page of [current, ...pages]) {
      if (
        !page ||
        page.today !== today ||
        page.firstDay !== firstDay ||
        page.filters.scope !== filters.scope ||
        page.filters.model !== filters.model ||
        page.filters.project !== filters.project ||
        !equal(page.filters.range, filters.range)
      )
        continue
      const answer = page.byHost.summaries.get(host)
      if (!answer) continue
      const order = this.received.get(answer) ?? 0
      if (order > newest) {
        latest = page
        newest = order
      }
    }
    return latest
  }

  offlineSummary(
    host: Host,
    last: UsagePage,
    range: UsagePage['range'],
    starts: number[],
  ): UsageSummary | null {
    const answer = last.byHost.summaries.get(host)
    if (!answer || last.range.to !== range.to) return null
    if (last.filters.range.kind !== 'all')
      return last.range.from === range.from && equal(last.starts, starts) ? answer : null

    // All time may start earlier for a group than for this computer alone.
    if (answer.first !== null && answer.first < Math.max(last.range.from, range.from)) return null
    let shift = starts.indexOf(last.starts[0]!)
    if (shift === 0) return answer
    if (shift < 0) {
      const offset = last.starts.indexOf(starts[0]!)
      if (offset < 0) return null
      shift = -offset
    }
    const aligned = {
      ...answer,
      days: answer.days.map((row) => ({ ...row, day: row.day + shift })),
    }
    this.received.set(aligned, this.received.get(answer) ?? 0)
    return aligned
  }

  private trim(): void {
    const inactive = [...this.entries].filter(([key]) => key !== this.active)
    let bytes = inactive.reduce((sum, [, entry]) => sum + entry.bytes, 0)
    // Idle work never pushes a visited range out.
    for (const [key, entry] of inactive.sort((a, b) => Number(b[1].idle) - Number(a[1].idle))) {
      if (this.entries.size <= MAX_PAGES && bytes <= MAX_BYTES) break
      this.entries.delete(key)
      bytes -= entry.bytes
    }
  }

  get(key: string, filters: UsageFilters, generation: number): UsagePage | null {
    const entry = this.has(key) ? this.entries.get(key) : undefined
    this.active = entry ? key : null
    if (!entry) {
      this.trim()
      return null
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    entry.idle = false
    this.trim()
    const page = entry.page
    if (page.filters.range !== filters.range || page.generation !== generation) {
      entry.page = { ...page, generation, filters: { ...page.filters, range: filters.range } }
    }
    return entry.page
  }

  put(key: string, page: UsagePage, mode: 'active' | 'idle' | 'stale' = 'active'): void {
    const idle = mode === 'idle'
    const stale = mode === 'stale' || page.missing.length > 0
    if (this.day !== page.today) this.clear()
    this.day = page.today
    for (const [host, value] of page.byHost.summaries) {
      for (const entry of this.entries.values()) {
        const last = (entry.before.get(host) ?? entry.page).byHost.summaries.get(host)
        if (last && last.pricesAsOf !== value.pricesAsOf) {
          this.clear(host)
          break
        }
      }
    }
    const old = this.entries.get(key)
    if (!stale && old?.page === page && this.has(key)) return
    // Keep each missing computer's last answer in its original date range, never in the live page.
    const before = new Map<Host, UsagePage>()
    if (old) {
      for (const host of page.missing) {
        if (page.byHost.summaries.has(host)) continue
        const prior = old.before.get(host) ?? old.page
        if (prior.byHost.summaries.has(host)) before.set(host, prior)
      }
    }
    this.entries.delete(key)
    let bytes = weight(page) + textBytes(key)
    const extra = [...new Set(before.values())].reduce((sum, prior) => sum + weight(prior), 0)
    if (bytes + extra > MAX_BYTES) before.clear()
    else bytes += extra
    if (!idle) {
      this.active = key
      this.idleFull = false
    } else {
      let required = bytes
      for (const [other, entry] of this.entries) if (other !== this.active) required += entry.bytes
      if (required > MAX_BYTES || this.entries.size >= MAX_PAGES) {
        this.idleFull = true
        return
      }
    }
    if (bytes <= MAX_BYTES) this.entries.set(key, { page, before, bytes, idle, stale })
    this.trim()
  }
}
