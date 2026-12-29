import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AgentStatus } from '@shared/agent-host'
import { acrossComputers, endsSoon, type AgentSubscription } from '@shared/agent-subscription'
import type { AgentId } from '@shared/agents'
import type { Locale } from '@shared/locale'
import { template, type MessageTemplate } from '@shared/message-templates'
import { planAccountKeys } from '@shared/plan-accounts'
import { localDay } from '@shared/remote/relay-report'
import {
  eligibleForExpiry,
  expiryKey,
  isExpiryKey,
  type ExpiryAttention,
  type ExpiryItem,
} from '@shared/subscription-expiry'
import { templateText } from '@shared/template-text'
import { writeFileAtomic } from '../main/json-file'

// Labels and account names can contain an email, an id or even a pasted credential.
export function safeAgentName(name: string, id?: string): string | undefined {
  const text = name.trim()
  if (id && text.toLowerCase().includes(id.toLowerCase())) return
  if (!/^[\p{L}][\p{L}\p{M} ]{0,38}(?: ?\d{1,2})?$/u.test(text) || /[A-Za-z]{18}/.test(text)) return
  return text
}

function headline({ name, soon }: ExpiryItem): MessageTemplate {
  const agent = !name
    ? template('attention.expiry.generic')
    : soon && soon.days > 1 && soon.date.source !== 'estimated'
      ? name
      : /[a-z0-9]$/i.test(name)
        ? template('attention.expiry.spacedName', { name })
        : name
  if (!soon) return template('attention.expiry.stopped', { agent })
  const estimated = soon.date.source === 'estimated'
  if (!soon.days)
    return template(estimated ? 'attention.expiry.approxToday' : 'attention.expiry.today', {
      agent,
    })
  if (soon.days === 1)
    return template(estimated ? 'attention.expiry.approxTomorrow' : 'attention.expiry.tomorrow', {
      agent,
    })
  return template(estimated ? 'attention.expiry.approx' : 'attention.expiry.days', {
    agent,
    count: soon.days,
  })
}

function calendar(day: string): MessageTemplate {
  return template('attention.expiry.date', {
    month: Number(day.slice(5, 7)),
    day: Number(day.slice(8)),
  })
}

function detail(item: ExpiryItem): MessageTemplate {
  if (item.soon && item.soon.days > 1) {
    const date = item.soon.date
    let when = calendar(date.day)
    if (date.source === 'estimated') when = template('attention.expiry.estimate', { date: when })
    else if (date.asOf)
      when = template('attention.expiry.asOf', { date: when, checked: calendar(date.asOf) })
    return template('attention.expiry.week', { date: when })
  }
  const routines = item.routines
    ? template('attention.expiry.routines', { count: item.routines })
    : undefined
  const bots = item.bots ? template('attention.expiry.bots', { count: item.bots }) : undefined
  const affected =
    routines && bots ? template('attention.expiry.both', { routines, bots }) : (routines ?? bots)
  if (!affected) return template(item.soon ? 'attention.expiry.day' : 'attention.expiry.reason')
  return template(item.soon ? 'attention.expiry.impact' : 'attention.expiry.halted', { affected })
}

/** An empty snapshot revokes pending delivery without creating a notification. */
export function expiryMessage(items: ExpiryItem[], locale: Locale): ExpiryAttention {
  const keys = items.map((item) => item.key)
  const [first, second] = items
  const base = {
    kind: 'subscription-expiry' as const,
    key: first && !second ? first.key : expiryKey('batch', ...[...keys].sort()),
    items,
  }
  if (!first) return { ...base, level: 'soon', title: '', body: '' }
  const titleTemplate = second
    ? template('attention.expiry.many', { count: items.length })
    : headline(first)
  const bodyTemplate = !second
    ? detail(first)
    : items.length === 2
      ? template('attention.expiry.pair', { first: headline(first), second: headline(second) })
      : template('attention.expiry.more', { first: headline(first), count: items.length - 1 })
  return {
    ...base,
    level: items.some((item) => !item.soon) ? 'stopped' : 'soon',
    ...(second ? { keys } : { agentId: first.agentId }),
    title: templateText(titleTemplate, locale) ?? '',
    body: templateText(bodyTemplate, locale) ?? '',
    titleTemplate,
    bodyTemplate,
  }
}

export interface ExpiryState {
  namespace: string
  // Hosts learn the same refusal at different times. Only a recovery starts a new generation.
  stops: Record<string, { generation: number; episode?: string }>
}

interface Options {
  statuses(): AgentStatus[]
  now(): number
  schedule(run: () => void, delay: number): () => void
  locale(): Locale
  send(message: ExpiryAttention): void
  state: ExpiryState
  save(): void
}

export class SubscriptionNotices {
  private cancel?: () => void
  private previous = new Map<string, ExpiryItem>()
  private stopped = false
  private pending = false

  constructor(private readonly options: Options) {}

  static async load(
    folder: string,
    options: Pick<Options, 'statuses' | 'send' | 'locale'>,
  ): Promise<SubscriptionNotices> {
    const file = join(folder, 'state', 'subscription-notices.json')
    let state: ExpiryState
    try {
      state = JSON.parse(await readFile(file, 'utf8'))
      if (
        typeof state.namespace !== 'string' ||
        !state.stops ||
        !Object.entries(state.stops).every(
          ([key, value]) =>
            isExpiryKey(key) &&
            Number.isSafeInteger(value.generation) &&
            (!value.episode || isExpiryKey(value.episode)),
        )
      )
        throw new Error('Invalid reminder state')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      state = { namespace: randomUUID(), stops: {} }
      await writeFileAtomic(file, JSON.stringify(state), 0o600)
    }
    return new SubscriptionNotices({
      ...options,
      state,
      now: Date.now,
      schedule: (run, delay) => {
        const timer = setTimeout(run, delay)
        timer.unref()
        return () => clearTimeout(timer)
      },
      save: () => {
        void writeFileAtomic(file, JSON.stringify(state), 0o600).catch(() => {})
      },
    })
  }

  stop(): void {
    this.stopped = true
    this.cancel?.()
  }

  changed(): void {
    if (this.stopped || this.pending) return
    this.pending = true
    this.cancel?.()
    this.cancel = this.options.schedule(() => this.check(), 0)
  }

  refused(agentId: AgentId): void {
    this.check(agentId)
  }

  check(refused?: AgentId): void {
    if (this.stopped) return
    this.pending = false
    this.cancel?.()
    const { state } = this.options
    const now = this.options.now()
    const today = localDay(now)
    const clock = new Date(now)
    // A short upper bound also handles a time-zone or wall-clock change with no power event.
    const boundary = new Date(clock)
    boundary.setHours(clock.getHours() < 10 ? 10 : 24, 0, 0, 0)
    this.cancel = this.options.schedule(
      () => this.check(),
      Math.min(60_000, boundary.getTime() - now),
    )
    const agents = this.options.statuses().filter(eligibleForExpiry)
    const keys = planAccountKeys(agents)
    const accounts = new Map<string, AgentStatus[]>()
    for (const agent of agents) {
      const key = keys.of(agent)
      const group = key
        ? expiryKey('profile', key)
        : expiryKey('anonymous', state.namespace, agent.id)
      const profiles = accounts.get(group) ?? []
      profiles.push(agent)
      accounts.set(group, profiles)
    }
    const next = new Map<string, ExpiryItem>()
    const recovered: string[] = []
    for (const [group, profiles] of accounts) {
      const stopped = profiles.find((a) => a.subscription!.stopped)
      const all = profiles.map((a) => a.subscription!)
      const best = acrossComputers(all)!
      const agent =
        stopped ?? profiles.find((a) => a.subscription!.date === best.date) ?? profiles[0]!
      const prior = this.previous.get(group)
      const stop = state.stops[group]
      const item = {
        group,
        ...(!keys.of(agent) ? { anonymous: true as const } : {}),
        agentId: agent.id,
        name: safeAgentName(agent.name, agent.account?.id),
        routines: sum(all, 'routines'),
        bots: sum(all, 'bots'),
      }
      if (stopped) {
        const episode = expiryKey(group, stopped.subscription!.stopped!.at)
        if (stop?.episode === episode) {
          if (prior && !prior.soon) next.set(group, { ...item, key: prior.key })
          continue
        }
        if (!profiles.some((a) => a.id === refused)) continue
        const generation = (stop?.generation ?? 0) + 1
        const key = expiryKey(group, 'stopped', generation)
        next.set(group, { ...item, key })
        state.stops[group] = { generation, episode }
        this.options.save()
        continue
      }
      if (stop?.episode) {
        // A restart suppresses old refusals, so the desktop may have only the receipt.
        if (!prior) recovered.push(group)
        delete stop.episode
        this.options.save()
      }
      if (!best.date || !endsSoon(best, today)) continue
      const days = (Date.parse(best.date.day) - Date.parse(today)) / 86_400_000
      const beforeTen = clock.getHours() < 10
      if (days === 7 && beforeTen) continue
      const weekKey = expiryKey(group, best.date.day, 7)
      const key =
        days > 1 || (days === 1 && beforeTen) ? weekKey : expiryKey(group, best.date.day, 1)
      // A clock rollback cannot rearm the earlier tier. Refresh the copy even within a
      // tier: a device may still be waiting for the user to leave.
      const keepFinal = prior?.soon?.weekKey === weekKey && prior.key !== weekKey
      next.set(group, {
        ...item,
        key: keepFinal ? prior.key : key,
        soon: { date: best.date, days, weekKey },
      })
    }
    if (
      !recovered.length &&
      next.size === this.previous.size &&
      [...next].every(([id, item]) => isDeepStrictEqual(this.previous.get(id), item))
    )
      return
    this.previous = next
    const message = expiryMessage([...next.values()].sort(stopFirst), this.options.locale())
    if (recovered.length) message.recovered = recovered
    this.options.send(message)
  }
}

function sum(all: AgentSubscription[], key: 'bots' | 'routines'): number | undefined {
  return all.every((item) => item[key] !== undefined)
    ? all.reduce((total, item) => total + item[key]!, 0)
    : undefined
}

export function stopFirst(a: ExpiryItem, b: ExpiryItem): number {
  return Number(Boolean(a.soon)) - Number(Boolean(b.soon))
}
