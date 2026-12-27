// The preference can be saved before reminders ship. No scheduler, presentation or receipts
// until the feature is on.
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { AgentStatus } from './agent-host'
import { planAccountKeys } from './plan-accounts'
import { isAgentId, type AgentId } from './agents'
import type { SubscriptionDate } from './agent-subscription'
import type { NotificationTemplates } from './message-templates'

export const SUBSCRIPTION_NOTICES = false

/** Only these fields go into the sealed push event. */
export interface ExpiryEvent {
  kind: 'subscription-expiry'
  level: 'soon' | 'stopped'
  key: string
  keys?: string[]
  agentId?: AgentId
  /** Opaque account fingerprint for a signed, single-account browser click. */
  route?: string
}

/** One host's candidate, before a recipient filters and groups the items it has yet to hear. */
export interface ExpiryItem {
  group: string
  anonymous?: true
  key: string
  agentId: AgentId
  name?: string
  routines?: number
  bots?: number
  // Absent for an actual refusal, even when the account also has a date.
  soon?: { date: SubscriptionDate; days: number; weekKey: string }
}

export interface ExpiryAttention extends ExpiryEvent, NotificationTemplates {
  title: string
  body: string
  items: ExpiryItem[]
}

export function expiryKey(...parts: (string | number)[]): string {
  const data = utf8ToBytes(JSON.stringify(['subscription-expiry', ...parts]))
  return bytesToHex(sha256(data).subarray(0, 16))
}

export function eligibleForExpiry(agent: AgentStatus): boolean {
  return Boolean(
    agent.subscription && !agent.disabled && agent.registered !== false && !agent.officialDisabled,
  )
}

/** A cached click must not follow a profile to the next account signed in there. */
export function matchesExpiryAgent(
  statuses: AgentStatus[],
  id: AgentId,
  group?: string | null,
): boolean {
  const agents = statuses.filter(eligibleForExpiry)
  const agent = agents.find((candidate) => candidate.id === id)
  if (!agent || !isExpiryKey(group)) return false
  const key = planAccountKeys(agents).of(agent)
  return key !== null && group === expiryKey('profile', key)
}

export function isExpiryKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

export function validExpiryEvent(event: ExpiryEvent): boolean {
  if (!isExpiryKey(event.key) || !['soon', 'stopped'].includes(event.level)) return false
  if (event.route !== undefined && (event.keys !== undefined || !isExpiryKey(event.route)))
    return false
  return event.keys === undefined
    ? isAgentId(event.agentId)
    : event.agentId === undefined &&
        Array.isArray(event.keys) &&
        event.keys.length > 1 &&
        event.keys.every(isExpiryKey) &&
        new Set(event.keys).size === event.keys.length
}
