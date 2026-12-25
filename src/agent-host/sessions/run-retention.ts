// What a routine asks of the session of an older run before it deletes it for good: whether someone
// wrote in it, and whether its record says there is more to come.

import { hasPendingBotDelivery } from '@shared/bot-delivery'
import type { FromYuyuEvent, ThreadEntry } from '@shared/thread'
import type { SessionRecord } from '../storage'
import { hasPendingState } from './idle-archive'

type UserMessage = Extract<ThreadEntry, { kind: 'user' }>

/** Kettu passes these on to the agent, but the user gave them, on a card or in Overview. */
const USER_ANSWERS: ReadonlySet<FromYuyuEvent['kind']> = new Set([
  'decision_answer',
  'decision_undo',
  'inbox_answer',
])

/** Whether the user wrote a message, or gave the answer it carries. */
export function isFromUser({ from, kettu }: Pick<UserMessage, 'from' | 'kettu'>): boolean {
  if (from) return from.event !== undefined && USER_ANSWERS.has(from.event.kind)
  return kettu !== true
}

/**
 * Whether anyone but agents and Kettu wrote in a run's session, or in one below it, going by its
 * messages, oldest first. A run opens with the routine's own prompt, sent as its session was made; a
 * thread that opens otherwise was edited or read back from the agent, which tells nothing.
 */
export function someoneWrote(
  record: Pick<SessionRecord, 'origin' | 'createdAt'>,
  entries: readonly ThreadEntry[],
): boolean {
  const messages = entries.filter((entry) => entry.kind === 'user')
  if (record.origin !== 'routine') return messages.some(isFromUser)
  const [prompt, ...since] = messages
  return prompt?.at !== record.createdAt || since.some(isFromUser)
}

/** Whether a session that is not at work still has something to send, answer, deliver or bring back. */
export function hasMoreToCome(record: SessionRecord): boolean {
  return (
    (record.draftedOn?.length ?? 0) > 0 ||
    hasPendingState(record) ||
    hasPendingBotDelivery(record.botDelivery)
  )
}
