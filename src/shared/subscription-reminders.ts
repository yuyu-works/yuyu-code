import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { AgentStatus } from './agent-host'
import {
  acrossComputers,
  endsSoon,
  type AgentSubscription,
  type SubscriptionDate,
} from './agent-subscription'
import { planAccountKeys, planOwnKey } from './plan-accounts'

export type ReminderAgent = Pick<
  AgentStatus,
  'id' | 'name' | 'harnessId' | 'account' | 'subscription' | 'officialDisabled'
>

interface Reading {
  hostId: string | null
  agent: ReminderAgent
  subscription: AgentSubscription
}

export type SubscriptionReminder = {
  hostId: string | null
  agentId: ReminderAgent['id']
  name: string | null
  /** Only these opaque event keys may be kept on dismissal. */
  keys: string[]
} & (
  | { kind: 'stopped'; routines?: number; bots?: number }
  | { kind: 'soon'; date: SubscriptionDate; days: number }
)

function target({ hostId, agent }: Reading) {
  const name = agent.name.trim()
  const id = agent.account?.id
  const privateName = /@|^\d+$|^[\da-f-]{20,}$/i.test(name) || (id && name.includes(id))
  return { hostId, agentId: agent.id, name: name && !privateName ? name : null }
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
  hosts: readonly { hostId: string | null; agents: readonly ReminderAgent[] }[],
  today: string,
  dismissed: readonly string[] = [],
): SubscriptionReminder[] {
  const accounts = planAccountKeys(hosts.flatMap((host) => host.agents))
  const groups = new Map<string, Reading[]>()
  for (const { hostId, agents } of hosts) {
    for (const agent of agents) {
      if (!agent.subscription || agent.officialDisabled) continue
      const key = accounts.of(agent) ?? planOwnKey(hostId, agent.id)
      const group = groups.get(key) ?? []
      group.push({ hostId, agent, subscription: agent.subscription })
      groups.set(key, group)
    }
  }

  const stopped: SubscriptionReminder[] = []
  const soon: SubscriptionReminder[] = []
  for (const [account, group] of groups) {
    const eventKey = (event: string | number) =>
      bytesToHex(sha256(utf8ToBytes(JSON.stringify(['subscription', account, event]))))
    const refused = group.filter((item) => item.subscription.stopped)
    if (refused.length) {
      // Each computer records when it first saw this stop. Keep all of them so a later host
      // filter or disconnect cannot bring the same dismissal back as a different stop.
      const keys = [...new Set(refused.map((item) => eventKey(item.subscription.stopped!.at)))]
      if (!keys.some((key) => dismissed.includes(key))) {
        stopped.push({
          ...target(refused[0]!),
          kind: 'stopped',
          keys,
          routines: total(group, 'routines'),
          bots: total(group, 'bots'),
        })
      }
      continue
    }

    const merged = acrossComputers(group.map((item) => item.subscription))
    if (!merged?.date || !endsSoon(merged, today)) continue
    const { date } = merged
    const key = eventKey(date.day)
    if (dismissed.includes(key)) continue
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
