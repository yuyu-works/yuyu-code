import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { AgentStatus } from './agent-host'
import {
  acrossComputers,
  endsSoon,
  type AgentSubscription,
  type SubscriptionDate,
} from './agent-subscription'
import { planAccountKey, planAccountKeys, planOwnKey } from './plan-accounts'

export type ReminderAgent = Pick<
  AgentStatus,
  | 'id'
  | 'name'
  | 'harnessId'
  | 'account'
  | 'subscription'
  | 'officialDisabled'
  | 'registered'
  | 'disabled'
>

interface ReminderHost {
  hostId: string | null
  agents: readonly ReminderAgent[]
}

interface Reading {
  hostId: string | null
  agent: ReminderAgent
  subscription: AgentSubscription
}

export type SubscriptionReminder = {
  hostId: string | null
  agentId: ReminderAgent['id']
  name: string | null
  targetKey: string
  /** Exact events and profiles covered by this reminder. */
  keys: string[]
} & (
  | { kind: 'stopped'; accountKey: string; routines?: number; bots?: number }
  | { kind: 'soon'; date: SubscriptionDate; days: number }
)

function opaqueKey(...parts: (string | number | null)[]): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(['subscription', ...parts]))))
}

// The host keeps stopped.at unchanged until a successful read or turn clears it. Scope that
// evidence to the profile that reported it, even when two computers have identical clocks.
function profileEvent(
  { hostId, agent, subscription }: Reading,
  account = planAccountKey(agent),
): string {
  const event = subscription.stopped?.at ?? subscription.date?.day ?? null
  return opaqueKey(account, hostId, agent.id, event)
}

export function isSubscriptionDismissal(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}(?:\.[a-f0-9]{64}|:\d{1,15})?$/.test(value)
}

// Seeing a profile during a previous stop says nothing about whether it has loaded
// for this dismissal. The exact event, on the other hand, stays dismissed across stops.
function seenProfile(profile: string, at: number | undefined): string {
  return at === undefined ? profile : opaqueKey('seen', profile, at)
}

function dismissalHistory(keys: readonly string[]) {
  const hidden = new Set<string>()
  const known = new Set<string>()
  const dismissedThrough = new Map<string, number>()
  for (const key of keys) {
    const separator = key.indexOf(':')
    if (separator !== -1) {
      const account = key.slice(0, separator)
      const at = Number(key.slice(separator + 1))
      dismissedThrough.set(account, Math.max(dismissedThrough.get(account) ?? 0, at))
      continue
    }
    const [profile, event] = key.split('.')
    known.add(profile!)
    hidden.add(event ?? key)
  }
  return { hidden, known, dismissedThrough }
}

/** Only a user dismissal can extend the cutoff, never a late report linked to it. */
export function subscriptionDismissals(
  items: readonly SubscriptionReminder[],
  at: number,
): string[] {
  return items.flatMap((item) => {
    if (item.kind !== 'stopped') return item.keys
    const keys = item.keys.map((key) => {
      const [profile, event] = key.split('.')
      const seen = seenProfile(profile!, at)
      return event ? `${seen}.${event}` : seen
    })
    return [...keys, `${item.accountKey}:${at}`]
  })
}

// A profile reporting a different stop has recovered in between. A profile that only
// just loaded can still be reporting the same stop as another computer.
function stopProfile({ hostId, agent }: Reading, account = planAccountKey(agent)): string {
  return opaqueKey('profile', account, hostId, agent.id)
}

// Claude Code emits status before reading the tier. Try the Max tiers recognized by
// the desktop's plan-tier.ts against existing cutoffs without changing account grouping.
function pendingTierAccount(
  key: string,
  agent: ReminderAgent,
  agents: readonly ReminderAgent[],
  dismissedThrough: ReadonlyMap<string, number>,
): string | undefined {
  const { harnessId, account } = agent
  if (
    harnessId !== 'claude-code' ||
    account?.id ||
    account?.tier?.trim() ||
    !account?.label.trim() ||
    planAccountKey(agent) !== key
  ) {
    return
  }
  let match: string | undefined
  for (const tier of ['5x', '10x', '20x']) {
    const candidate = planAccountKey({ harnessId, account: { ...account, tier } })
    if (!candidate || !dismissedThrough.has(opaqueKey('stopped', candidate))) continue
    if (match) return
    match = candidate
  }
  if (!match) return
  // Another tier or workspace in the full snapshot makes the partial identity ambiguous.
  for (const other of agents) {
    if (other.harnessId !== harnessId || !other.account) continue
    const partial = { ...other.account, id: undefined, tier: undefined }
    if (planAccountKey({ harnessId, account: partial }) !== key) continue
    if (other.account.id || (other.account.tier?.trim() && planAccountKey(other) !== match)) return
  }
  return match
}

function target(reading: Reading, targetKey = profileEvent(reading)) {
  const { hostId, agent } = reading
  const name = agent.name.trim()
  const id = agent.account?.id
  const privateName = /@|^\d+$|^[\da-f-]{20,}$/i.test(name) || (id && name.includes(id))
  return { hostId, agentId: agent.id, name: name && !privateName ? name : null, targetKey }
}

function enabled(agent: ReminderAgent): boolean {
  return !agent.officialDisabled && agent.registered !== false && !agent.disabled
}

/** A cached reminder may outlive the connection, the sign-in or the refusal that produced it. */
export function subscriptionTarget(
  item: SubscriptionReminder,
  host: ReminderHost & { online: boolean },
): 'account' | 'reconnect' | 'unavailable' {
  if (host.hostId !== item.hostId) return 'unavailable'
  if (!host.online) return host.hostId === null ? 'unavailable' : 'reconnect'
  const agent = host.agents.find((candidate) => candidate.id === item.agentId)
  if (!agent?.subscription || !enabled(agent) || !planAccountKey(agent)) return 'unavailable'
  const key = profileEvent({ hostId: host.hostId, agent, subscription: agent.subscription })
  return key === item.targetKey ? 'account' : 'unavailable'
}

function total(readings: Reading[], field: 'bots' | 'routines'): number | undefined {
  let count = 0
  for (const { subscription } of readings) {
    const value = subscription[field]
    if (value === undefined) return undefined
    count += value
  }
  return count
}

/** One event per account. Collect linked dismissals even for computers outside the view. */
export function subscriptionReminders(
  hosts: readonly ReminderHost[],
  today: string,
  dismissed: readonly string[] = [],
  visibleHosts?: readonly (string | null)[],
  linked?: string[],
): SubscriptionReminder[] {
  const allAgents = hosts.flatMap((host) => host.agents)
  const accounts = planAccountKeys(allAgents)
  const groups = new Map<string, Reading[]>()
  for (const { hostId, agents } of hosts) {
    for (const agent of agents) {
      if (!agent.subscription || !enabled(agent)) continue
      const key = accounts.of(agent) ?? planOwnKey(hostId, agent.id)
      const group = groups.get(key) ?? []
      group.push({ hostId, agent, subscription: agent.subscription })
      groups.set(key, group)
    }
  }

  const stopped: SubscriptionReminder[] = []
  const soon: SubscriptionReminder[] = []
  const { hidden, known, dismissedThrough } = dismissalHistory(dismissed)
  const shown = visibleHosts && new Set(visibleHosts)
  const visible = (item: Reading) => !shown || shown.has(item.hostId)
  for (const [account, readings] of groups) {
    const group = readings.filter(visible)
    const accountKey = opaqueKey('stopped', account)
    const pending =
      dismissedThrough.size > 0 && !dismissedThrough.has(accountKey)
        ? pendingTierAccount(account, readings[0]!.agent, allAgents, dismissedThrough)
        : undefined
    const through = dismissedThrough.get(pending ? opaqueKey('stopped', pending) : accountKey)
    if (through !== undefined || readings.some((item) => item.subscription.stopped)) {
      const healthy: Reading[] = []
      const stops = readings.flatMap((item) => {
        const stop = item.subscription.stopped
        if (!stop) {
          healthy.push(item)
          return []
        }
        const profile = stopProfile(item, pending)
        const event = profileEvent(item, pending)
        // Keep recognizing both earlier event-only formats.
        const dismissed =
          hidden.has(event) ||
          (pending !== undefined && hidden.has(profileEvent(item))) ||
          (hidden.size > 0 && hidden.has(opaqueKey(account, stop.at)))
        return [{ item, profile, event, dismissed, at: stop.at }]
      })
      const continuing = stops.some((stop) => stop.dismissed)
      // Remember healthy profiles too: their next refusal cannot be a late first reading.
      if (continuing || through !== undefined) {
        linked?.push(...healthy.map((item) => seenProfile(stopProfile(item, pending), through)))
      }
      const active = stops.filter(({ dismissed, profile, event, at }) => {
        // Replaying an older dismissed event must not mark this profile seen for a later stop.
        if (dismissed && through !== undefined) return false
        // A previously unseen computer may load first after a restart. Older histories
        // without a cutoff can only link it while a dismissed stop is still present.
        const late = through === undefined ? continuing : at <= through
        const seen = seenProfile(profile, through)
        if (!dismissed && (!late || known.has(seen))) return true
        linked?.push(`${seen}.${event}`)
        return false
      })
      const first = active.find(({ item }) => visible(item))
      if (first) {
        // A new refusal belongs to the reported account, never to an inferred tier.
        const keys = active.map(({ item, profile, event }) =>
          pending ? `${stopProfile(item)}.${profileEvent(item)}` : `${profile}.${event}`,
        )
        stopped.push({
          ...target(first.item, pending ? undefined : first.event),
          kind: 'stopped',
          accountKey,
          keys: [...keys, ...healthy.map((item) => stopProfile(item))],
          routines: total(group, 'routines'),
          bots: total(group, 'bots'),
        })
      }
      if (group.some((item) => item.subscription.stopped)) continue
    }

    if (!group.length) continue
    const merged = acrossComputers(readings.map((item) => item.subscription))
    if (!merged?.date || !endsSoon(merged, today)) continue
    const { date } = merged
    const key = opaqueKey(account, date.day)
    if (hidden.has(key)) continue
    // ISO calendar days parse at UTC midnight, so clock changes cannot shorten a day here.
    soon.push({
      ...target(group.find((item) => item.subscription.date === date) ?? group[0]!),
      kind: 'soon',
      keys: [key],
      date,
      days: (Date.parse(date.day) - Date.parse(today)) / 86_400_000,
    })
  }
  return [...stopped, ...soon]
}
