// The agents and roles `list_agents` gives, of this computer or of another one.

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AgentStatus } from '@shared/agent-host'
import { endsSoon, isCalendarDay, type SubscriptionNotice } from '@shared/agent-subscription'
import type { AgentLimitWindows } from '@shared/host-dispatch'
import { localDay } from '@shared/remote/relay-report'
import type { AgentId } from '@shared/thread'
import { isTime } from '../agent-manager/kept-subscription'
import type { OfferedServiceTier } from '../started-options'
import { iso, limitOutput, limitText, modelsText, result, type ListAgentModel } from './text'
import type { ToolAgentStatus } from './types'

/** The part of an agent's entry that tells of its subscription. */
export function subscriptionNotice({ subscription }: Pick<AgentStatus, 'subscription'>): {
  subscription?: SubscriptionNotice
} {
  if (subscription?.stopped) return { subscription: { stoppedAt: subscription.stopped.at } }
  if (!subscription?.date || !endsSoon(subscription, localDay(Date.now()))) return {}
  return { subscription: { endsOn: subscription.date.day } }
}

/** A bad date in a paired computer's catalog invalidates only that agent's notice. */
export function isSubscriptionNotice(value: unknown): value is SubscriptionNotice {
  if (typeof value !== 'object' || value === null) return false
  return 'stoppedAt' in value
    ? isTime(value.stoppedAt)
    : 'endsOn' in value && isCalendarDay(value.endsOn)
}

type SubscriptionOutput = { stopped_since: string } | { ends_on: string }

const subscriptionOutput = (notice: SubscriptionNotice): SubscriptionOutput =>
  'stoppedAt' in notice ? { stopped_since: iso(notice.stoppedAt) } : { ends_on: notice.endsOn }

const subscriptionText = (output: SubscriptionOutput): string =>
  'stopped_since' in output
    ? `subscription stopped since ${output.stopped_since} (plan ended or payment due), so its requests fail`
    : `subscription ends on ${output.ends_on}`

/** What `list_agents` answers, as text and as data. */
export function agentListText(
  listed: {
    id: AgentId
    name: string
    harness: string
    is_you: boolean
    status: ToolAgentStatus
    subscription?: SubscriptionNotice
    modes: { id: string; name: string; description: string }[]
    models: ListAgentModel[] | null
    efforts: string[] | null
    service_tiers?: OfferedServiceTier[] | null
  }[],
  roles: {
    id: string
    name: string
    description: string
    agent?: string
    model?: string
    effort?: string
  }[],
  options: {
    hostLabel?: string
    limits?: AgentLimitWindows
    note: string | null
    /** Whether the caller may know when a subscription ends. */
    ends: boolean
  },
): CallToolResult {
  const { hostLabel, note } = options
  const agents = listed.map(({ subscription, ...item }) => {
    const windows = options.limits?.[item.id]
    const tells = subscription && ('stoppedAt' in subscription || options.ends)
    return {
      ...item,
      ...(tells ? { subscription: subscriptionOutput(subscription) } : {}),
      ...(windows ? { limits: windows.map(limitOutput) } : {}),
    }
  })
  const roleLines = roles.map((role) => {
    const details = [
      role.description || null,
      role.agent ? `agent: ${role.agent}` : null,
      role.model ? `model: ${role.model}` : null,
      role.effort ? `effort: ${role.effort}` : null,
    ].filter((part): part is string => part !== null)
    return details.length > 0
      ? `${role.id}: ${role.name} (${details.join('; ')})`
      : `${role.id}: ${role.name}`
  })
  const where = hostLabel ? ` on "${hostLabel}"` : ' here'
  const text =
    agents.length === 0
      ? `No agent can be started${where}.`
      : agents
          .map(
            (item) =>
              `${item.id}: ${item.name} (${item.harness}), ${item.status}` +
              (item.subscription ? `, ${subscriptionText(item.subscription)}` : '') +
              (item.is_you ? ', current account (used when agent is omitted)' : '') +
              (item.modes.length > 0 ? `; modes ${item.modes.map((m) => m.id).join(', ')}` : '') +
              (item.models
                ? `; models ${modelsText(item.models)}`
                : item.efforts
                  ? `; efforts ${item.efforts.join(', ')}`
                  : '') +
              (item.service_tiers && item.service_tiers.length > 0
                ? `; service_tiers ${item.service_tiers
                    .map((tier) => (tier.name !== tier.id ? `${tier.id} (${tier.name})` : tier.id))
                    .join(', ')}`
                : '') +
              (item.limits ? `; limits ${item.limits.map(limitText).join(', ')}` : ''),
          )
          .join('\n')
  const header = hostLabel ? `Agents on "${hostLabel}":\n${text}` : text
  const body = roleLines.length > 0 ? `${header}\nRoles:\n${roleLines.join('\n')}` : header
  return result(note ? `${body}\n${note}` : body, {
    agents,
    roles,
    ...(note ? { limits_note: note } : {}),
  })
}
