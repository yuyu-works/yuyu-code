// How a session's turn gets its origin, and how the origins of several turns come together.

import type { FromSession, QueuedPrompt } from '@shared/thread'
import type { TurnOrigin } from '@shared/turn-origin'
import type { SessionRecord } from './storage'

export { isTurnOrigin, type TurnOrigin } from '@shared/turn-origin'

/** A prompt as its origin is read from it; `own` when the user wrote it in this session. */
export interface TurnPrompt extends Pick<QueuedPrompt, 'from' | 'channel' | 'approval' | 'kettu'> {
  own: boolean
}

type OriginRecord = Pick<
  SessionRecord,
  'origin' | 'bot' | 'task' | 'parentId' | 'startedBy' | 'remoteStartedBy' | 'turnOrigin'
>

/**
 * Whether the session exists to answer someone else: a group's chat, work a call opened, or a step
 * of a workflow that such a turn started.
 */
export function holdsOutsideText(record: Pick<SessionRecord, 'bot' | 'task'>): boolean {
  if (record.task?.outside) return true
  const kind = record.bot?.sourceKind
  return kind === 'channel' || kind === 'webhook'
}

/** What an unmarked turn of `record` is: never the owner's unless only the owner writes there. */
function originOfRecord(record: OriginRecord): TurnOrigin {
  if (holdsOutsideText(record)) return 'outside'
  if (record.origin === 'bot_main') return 'owner'
  return record.origin === 'user' &&
    !record.parentId &&
    record.startedBy === undefined &&
    record.remoteStartedBy === undefined
    ? 'owner'
    : 'unattended'
}

/** The origin of the session's last turn, or of its first one before that starts. */
export function turnOriginOf(record: OriginRecord): TurnOrigin {
  return record.turnOrigin ?? originOfRecord(record)
}

/** Whether Kettu wrote the prompt to carry on what the session was doing, as after a restart. */
function carriesOn({ from, approval, kettu }: TurnPrompt): boolean {
  if (from) return from.sessionId === '' && from.event !== undefined
  return approval === true || kettu === true
}

/**
 * The origin a turn that `prompt` starts has. Kettu's own prompts that carry on earlier work keep
 * the origin of that work. `fromOutside` tells whether a sending session's turn is `outside`.
 */
export function originOfPrompt(
  record: OriginRecord,
  prompt: TurnPrompt,
  fromOutside: (from: FromSession) => boolean,
): TurnOrigin {
  if (prompt.channel) {
    return prompt.channel.direct === true && !holdsOutsideText(record) ? 'owner_channel' : 'outside'
  }
  // Kettu's prompts to a step carry on its workflow, not a message the user wrote there meanwhile.
  if (record.task?.outside && prompt.kettu) return 'outside'
  if (carriesOn(prompt)) return turnOriginOf(record)
  if (prompt.from === undefined && prompt.own) return 'owner'
  if (holdsOutsideText(record) || (prompt.from && fromOutside(prompt.from))) return 'outside'
  return prompt.from?.channel ? 'owner_channel' : 'unattended'
}

/**
 * Whether a turn that `prompt` starts may run at a Bot's Full access: the user wrote it in the
 * session, or their Bot sent it at that level, not on behalf of a chat channel or anyone outside.
 * Kettu's own prompts keep what the work they carry on had.
 */
export function promptHasBotFullAccess(
  record: OriginRecord & Pick<SessionRecord, 'botFullAccessTurn'>,
  prompt: TurnPrompt,
): boolean {
  if (prompt.channel || holdsOutsideText(record)) return false
  if (carriesOn(prompt)) return record.botFullAccessTurn === true
  const { from } = prompt
  if (from === undefined) return prompt.own
  return from.outside !== true && from.bot?.level === 'full' && from.bot.channel !== true
}

/** The origin of a running turn once a message of `added` joins it: it never becomes more trusted. */
export function joinedOrigin(running: TurnOrigin, added: TurnOrigin): TurnOrigin {
  if (running === 'outside' || added === 'outside') return 'outside'
  return added === 'owner_channel' ? added : running
}

const LEAST_TRUSTED_FIRST: readonly TurnOrigin[] = [
  'outside',
  'owner_channel',
  'unattended',
  'owner',
]

/**
 * The least trusted of the origins that work goes back to. One that is not known leaves the whole
 * unknown, unless another is `outside` already: nothing makes up for it.
 */
export function leastTrusted(...origins: (TurnOrigin | undefined)[]): TurnOrigin | undefined {
  if (origins.includes('outside')) return 'outside'
  if (origins.includes(undefined)) return undefined
  return LEAST_TRUSTED_FIRST.find((origin) => origins.includes(origin))
}

/**
 * Whether work of that origin is the user's own: what they asked for in the app, or what their
 * Routines and Bots went on with by themselves. Work of an unknown origin is not.
 */
export function isOwnOrigin(origin: TurnOrigin | undefined): boolean {
  return origin === 'owner' || origin === 'unattended'
}
