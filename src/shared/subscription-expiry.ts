// The preference can be saved before reminders ship. No scheduler, presentation or receipts
// until the feature is on.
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
}

/** One host's candidate, before a recipient filters and groups the items it has yet to hear. */
export interface ExpiryItem {
  group: string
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

export function isExpiryKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

export function validExpiryEvent(event: ExpiryEvent): boolean {
  if (!isExpiryKey(event.key) || !['soon', 'stopped'].includes(event.level)) return false
  return event.keys === undefined
    ? isAgentId(event.agentId)
    : event.agentId === undefined &&
        Array.isArray(event.keys) &&
        event.keys.length > 1 &&
        event.keys.every(isExpiryKey) &&
        new Set(event.keys).size === event.keys.length
}
