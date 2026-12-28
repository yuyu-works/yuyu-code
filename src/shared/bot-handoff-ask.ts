// What is asked of the user before a job goes to another Bot: work from outside that may only read,
// and any job for a Bot whose account lies at another service.

import type { ExternalProvider } from './external-bots'

export const HANDOFF_REASON_CHARS = 500

/** The Bot the job would go to, and all of what it would be given. */
export interface BotHandoffAsk {
  botId: string
  name: string
  handle: string
  text: string
  /** UTF-16 units of the entire job, absent on older hosts. */
  textLength?: number
  /** The job leaves for an account at this service; `always` when the user may allow it for good. */
  external?: { provider: ExternalProvider; always: boolean }
}

/** A shortened preview cannot stand in for the job. Leave decline available. */
export function hasCompleteHandoffText(ask: BotHandoffAsk): boolean {
  return (
    typeof ask.text === 'string' &&
    ask.text.trim().length > 0 &&
    (ask.textLength === undefined || ask.textLength === ask.text.length)
  )
}

export function isBotHandoffAsk(value: unknown): value is BotHandoffAsk {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const o = value as Record<string, unknown>
  return (
    [o.botId, o.name, o.handle, o.text].every((item) => typeof item === 'string') &&
    (o.textLength === undefined ||
      (typeof o.textLength === 'number' && Number.isSafeInteger(o.textLength) && o.textLength >= 0))
  )
}
