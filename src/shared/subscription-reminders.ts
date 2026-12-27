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
  return (
    typeof value === 'string' &&
    /^(?:[a-f0-9]{64}(?:\.[a-f0-9]{64})?|!?[a-f0-9]{64}:\d{1,15})$/.test(value)
  )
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
  const exactOnly = new Set<string>()
  for (const key of keys) {
    const separator = key.indexOf(':')
    if (separator !== -1) {
      const restricted = key.startsWith('!')
      if (restricted) exactOnly.add(key.slice(1))
      const account = key.slice(restricted ? 1 : 0, separator)
      const at = Number(key.slice(separator + 1))
      dismissedThrough.set(account, Math.max(dismissedThrough.get(account) ?? 0, at))
      continue
    }
    const [profile, event] = key.split('.')
    known.add(profile!)
    hidden.add(event ?? key)
  }
  return { hidden, known, dismissedThrough, exactOnly }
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

// Claude Code can report a stop or a recovery on either side of loading its Max tier.
// Match the two histories only when the saved tiers and the full snapshot agree.
function tierAlias(
  key: string,
  agent: ReminderAgent,
  agents: readonly ReminderAgent[],
  dismissedThrough: ReadonlyMap<string, number>,
): string | undefined {
  const { harnessId, account } = agent
  if (
    harnessId !== 'claude-code' ||
    account?.id ||
    !account?.label.trim() ||
    planAccountKey(agent) !== key
  ) {
    return
  }
  const hasHistory = (key: string) => dismissedThrough.has(opaqueKey('stopped', key))
  const pending = planAccountKey({ harnessId, account: { ...account, tier: undefined } })
  if (!pending || (key !== pending && !hasHistory(pending))) return
  let match: string | undefined
  for (const tier of ['5x', '10x', '20x']) {
    const candidate = planAccountKey({ harnessId, account: { ...account, tier } })
    if (!candidate || (candidate !== key && !hasHistory(candidate))) continue
    if (match) return
    match = candidate
  }
  if (!match) return
  // Another tier or workspace in the full snapshot makes the partial identity ambiguous.
  for (const other of agents) {
    if (other.harnessId !== harnessId || !other.account) continue
    const partial = { ...other.account, id: undefined, tier: undefined }
    if (planAccountKey({ harnessId, account: partial }) !== pending) continue
    if (other.account.id || (other.account.tier?.trim() && planAccountKey(other) !== match)) return
  }
  return key === pending ? match : pending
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
  linkCutoffs?: Set<string>,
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
  const { hidden, known, dismissedThrough, exactOnly } = dismissalHistory(dismissed)
  const shown = visibleHosts && new Set(visibleHosts)
  const visible = (item: Reading) => !shown || shown.has(item.hostId)
  for (const [account, readings] of groups) {
    const group = readings.filter(visible)
    const accountKey = opaqueKey('stopped', account)
    const alias =
      dismissedThrough.size > 0
        ? tierAlias(account, readings[0]!.agent, allAgents, dismissedThrough)
        : undefined
    // Exact stops stay dismissed under either key. A recovery only counts for the latest
    // dismissal, so read and link seen profiles under the key that owns that cutoff.
    const direct = dismissedThrough.get(accountKey)
    const aliasKey = alias && opaqueKey('stopped', alias)
    const other = aliasKey ? dismissedThrough.get(aliasKey) : undefined
    const useAlias = other !== undefined && (direct === undefined || other > direct)
    const through = useAlias ? other : direct
    const owner = useAlias ? alias : undefined
    if (through !== undefined || readings.some((item) => item.subscription.stopped)) {
      // A failed write leaves the exact events and tier identity intact, but we cannot
      // infer that a previously unseen profile is still reporting the same stop.
      const cutoffs: string[] = []
      if (through !== undefined) {
        if (direct === through) cutoffs.push(`${accountKey}:${through}`)
        if (other === through) cutoffs.push(`${aliasKey}:${through}`)
      }
      const restricted = cutoffs.some((key) => exactOnly.has(key))
      const link = (key: string) => {
        linked?.push(key)
        if (linkCutoffs && !dismissed.includes(key)) {
          for (const cutoff of cutoffs) linkCutoffs.add(cutoff)
        }
      }
      const healthy: Reading[] = []
      const stops = readings.flatMap((item) => {
        const stop = item.subscription.stopped
        if (!stop) {
          healthy.push(item)
          return []
        }
        const profile = stopProfile(item)
        const event = profileEvent(item)
        const aliasEvent = alias && profileEvent(item, alias)
        // A tierless dismissal must stop matching other tiers once this exact refusal
        // identifies its tier. Keep the original cutoff, even if this report came much later.
        if (linked && !restricted && owner && item.agent.account?.tier?.trim()) {
          const seen = seenProfile(stopProfile(item, owner), through)
          if (dismissed.includes(`${seen}.${aliasEvent}`)) {
            link(`${accountKey}:${through}`)
            link(`${seenProfile(profile, through)}.${event}`)
          }
        }
        // Keep recognizing both earlier event-only formats.
        const wasDismissed =
          hidden.has(event) ||
          (aliasEvent !== undefined && hidden.has(aliasEvent)) ||
          (hidden.size > 0 && hidden.has(opaqueKey(account, stop.at)))
        return [{ item, profile, event, dismissed: wasDismissed, at: stop.at }]
      })
      const continuing = stops.some((stop) => stop.dismissed)
      // Remember healthy profiles too: their next refusal cannot be a late first reading.
      if (linked && !restricted && (continuing || through !== undefined)) {
        for (const item of healthy) link(seenProfile(stopProfile(item, owner), through))
      }
      const active = stops.filter(({ item, dismissed, profile, event, at }) => {
        // Replaying an older dismissed event must not mark this profile seen for a later stop.
        if (dismissed && through !== undefined) return false
        // A previously unseen computer may load first after a restart. Older histories
        // without a cutoff can only link it while a dismissed stop is still present.
        const late = through === undefined ? continuing : !restricted && at <= through
        const seen = seenProfile(owner ? stopProfile(item, owner) : profile, through)
        // Before the tier was confirmed a recovery could only be recorded under the other key.
        const seenBeforeTier =
          alias &&
          direct !== undefined &&
          direct === other &&
          known.has(seenProfile(stopProfile(item, alias), through))
        if (!dismissed && (!late || known.has(seen) || seenBeforeTier)) return true
        if (linked) link(`${seen}.${owner ? profileEvent(item, owner) : event}`)
        return false
      })
      const first = active.find(({ item }) => visible(item))
      if (first) {
        // A new refusal belongs to the reported account, never to an inferred tier.
        const keys = active.map(({ profile, event }) => `${profile}.${event}`)
        stopped.push({
          ...target(first.item, first.event),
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
