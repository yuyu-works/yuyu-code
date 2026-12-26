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
  /** Only these opaque event keys may be kept on dismissal. */
  keys: string[]
} & (
  | { kind: 'stopped'; routines?: number; bots?: number }
  | { kind: 'soon'; date: SubscriptionDate; days: number }
)

function opaqueKey(...parts: (string | number | null)[]): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(['subscription', ...parts]))))
}

// The host keeps stopped.at unchanged until a successful read or turn clears it. Scope that
// evidence to the profile that reported it, even when two computers have identical clocks.
function profileEvent({ hostId, agent, subscription }: Reading): string {
  const event = subscription.stopped?.at ?? subscription.date?.day ?? null
  return opaqueKey(planAccountKey(agent), hostId, agent.id, event)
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

/** One event per account, from the enabled profiles of the computers in view. */
export function subscriptionReminders(
  hosts: readonly ReminderHost[],
  today: string,
  dismissed: readonly string[] = [],
  visibleHosts?: readonly (string | null)[],
): SubscriptionReminder[] {
  const accounts = planAccountKeys(hosts.flatMap((host) => host.agents))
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
  const hidden = new Set(dismissed)
  const shown = visibleHosts && new Set(visibleHosts)
  const visible = (item: Reading) => !shown || shown.has(item.hostId)
  for (const [account, readings] of groups) {
    const group = readings.filter(visible)
    if (!group.length) continue
    if (group.some((item) => item.subscription.stopped)) {
      // Link every known report for dismissal, but only open a visible, undismissed one.
      const active = new Map<string, Reading>()
      for (const item of readings) {
        const stop = item.subscription.stopped
        if (!stop) continue
        const key = profileEvent(item)
        // Older dismissals were keyed by account and timestamp alone.
        if (hidden.has(key) || (hidden.size && hidden.has(opaqueKey(account, stop.at)))) continue
        active.set(key, item)
      }
      const first = [...active].find(([, item]) => visible(item))
      if (first) {
        const [key, item] = first
        stopped.push({
          ...target(item, key),
          kind: 'stopped',
          keys: [...active.keys()],
          routines: total(group, 'routines'),
          bots: total(group, 'bots'),
        })
      }
      continue
    }

    const merged = acrossComputers(group.map((item) => item.subscription))
    if (!merged?.date || !endsSoon(merged, today)) continue
    const { date } = merged
    const key = opaqueKey(account, date.day)
    if (hidden.has(key)) continue
    // ISO calendar days parse at UTC midnight, so clock changes cannot shorten a day here.
    soon.push({
      ...target(group.find((item) => item.subscription.date === date)!),
      kind: 'soon',
      keys: [key],
      date,
      days: (Date.parse(date.day) - Date.parse(today)) / 86_400_000,
    })
  }
  return [...stopped, ...soon]
}
