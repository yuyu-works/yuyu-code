import type { BotWorkModel } from '@shared/bots'
import { botWorkModel } from '../validate/bots'

export const WORK_OPTION = {
  type: ['object', 'null'],
  description: 'Defaults for work sessions. Set null to follow the conversation starting each job.',
  properties: {
    agentId: { type: 'string', description: 'Agent id from list_agents.' },
    model: { type: ['string', 'null'] },
    effort: { type: ['string', 'null'] },
  },
  required: ['agentId'],
  additionalProperties: false,
}

export function workOption(value: unknown, refusal: new (message: string) => Error) {
  if (value == null) return null
  try {
    return botWorkModel(value)
  } catch {
    throw new refusal('work must be null or an object with agentId and optional model and effort.')
  }
}

export function sameWork(a: BotWorkModel | null, b: BotWorkModel | undefined): boolean {
  return a?.agentId === b?.agentId && a?.model === b?.model && a?.effort === b?.effort
}
