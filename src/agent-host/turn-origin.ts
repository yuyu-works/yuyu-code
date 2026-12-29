// How a session's turn gets its origin, and how the origins of several turns come together.
//
// Two are kept. The turn's own origin follows its last prompt, and Kettu's confirmations ask it
// whether someone else's text set the turn off. What a Bot sends out and lets through as the user's
// own goes by the second, which names a prompt's source and trusts none it does not know.

import { lowestGrantLevel } from '@shared/bot-grants'
import type { BotGrantLevel } from '@shared/bots'
import type { FromSession, QueuedPrompt } from '@shared/thread'
import { isTurnOrigin, TURN_ORIGINS, type TurnOrigin, type TurnSource } from '@shared/turn-origin'
import { isOwnPrompt } from './sessions/prompt-sender'
import type { SessionRecord } from './storage'

export { isTurnOrigin, isTurnSource, type TurnOrigin, type TurnSource } from '@shared/turn-origin'

/** A prompt as its origin is read from it; `own` when the user wrote it in this session. */
export interface TurnPrompt extends Pick<
  QueuedPrompt,
  'from' | 'channel' | 'approval' | 'kettu' | 'source' | 'madeAt' | 'device'
> {
  own: boolean
}

/** Only an explicit user message without a paired sender establishes local presence. */
export function localUserPrompts(prompts: readonly TurnPrompt[]): boolean {
  return (
    prompts.length > 0 &&
    prompts.every((p) => p.source === 'user' && p.own && isOwnPrompt(p) && !p.device && !p.approval)
  )
}

/** What a message says of the turn that sent it; empty when that is not known. */
export type OutsideMark = Pick<FromSession, 'ceiling' | 'outside'>

/**
 * Only a turn that someone else set off has a `ceiling`. By its `origin` alone it may still be the
 * user's own, with something from outside left running beside it: `turnOrigin` tells of that.
 */
export function outsideMark(
  origin: TurnOrigin | undefined,
  ceiling: BotGrantLevel | undefined,
): OutsideMark {
  if (ceiling) return { ceiling, outside: true }
  return origin === undefined ? {} : { ceiling: null }
}

/**
 * Whether what a message brings counts as someone else's, by the turn that wrote it or by what else
 * its sender went by. A null `ceiling` says that only a later turn of the sender is `outside`.
 */
export function bringsOutsideText(from: FromSession): boolean {
  return from.turnOrigin === 'outside' || (from.outside === true && from.ceiling !== null)
}

type OriginRecord = Pick<
  SessionRecord,
  | 'origin'
  | 'bot'
  | 'task'
  | 'routine'
  | 'parentId'
  | 'startedBy'
  | 'remoteStartedBy'
  | 'turnOrigin'
>

/**
 * Whether the session exists to answer someone else: a group's chat, work a call opened, or a step
 * of a workflow or a Routine's run that such a turn started.
 */
export function holdsOutsideText(record: Pick<SessionRecord, 'bot' | 'task' | 'routine'>): boolean {
  if (record.task?.outside || record.routine?.outside) return true
  const kind = record.bot?.sourceKind
  return kind === 'channel' || kind === 'webhook'
}

/** What `cameThroughChannel` reads of a session. */
export interface SessionStart {
  /** It answers a channel or a webhook, or started where that cannot be ruled out. */
  channel: boolean
  /** The sessions it was started from. */
  from: readonly string[]
}

/**
 * Whether the session, or any it was started from, came through a channel. It counts as such when
 * one of them is gone or no session of this host, since nothing then tells where it began.
 */
export function cameThroughChannel(
  sessionId: string,
  startOf: (sessionId: string) => SessionStart | null,
): boolean {
  const seen = new Set<string>()
  const left = [sessionId]
  for (let id = left.pop(); id !== undefined; id = left.pop()) {
    if (seen.has(id)) continue
    seen.add(id)
    const start = startOf(id)
    if (!start || start.channel) return true
    left.push(...start.from)
  }
  return false
}

/** Whether another session, here or on a paired computer, started the session. */
export function startedByAnother(
  record: Pick<SessionRecord, 'parentId' | 'startedBy' | 'remoteStartedBy'>,
): boolean {
  return (
    record.parentId !== null ||
    record.startedBy !== undefined ||
    record.remoteStartedBy !== undefined
  )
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
 * The highest level work sent out in the turn that `prompts` start, or join, may get: the lowest of
 * what each one that is `outside` allows. Undefined when none is, or when one does not say; null
 * when each says that nobody else was behind it, so that only its session's later turn was.
 * `sender` tells both of a sending session's turn.
 */
export function ceilingOfPrompts(
  record: OriginRecord & Pick<SessionRecord, 'turnCeiling'>,
  prompts: readonly TurnPrompt[],
  sender: {
    outside: (from: FromSession) => boolean
    ceiling: (from: FromSession) => BotGrantLevel | null | undefined
  },
  options?: { joins?: boolean },
): BotGrantLevel | null | undefined {
  const allowed = prompts
    .filter((prompt) => originOfPrompt(record, prompt, sender.outside) === 'outside')
    .map((prompt) => {
      if (carriesOn(prompt)) return record.turnCeiling
      const ceiling = prompt.from && sender.ceiling(prompt.from)
      // Such a session answers someone else, whoever writes to it.
      return ceiling === null && holdsOutsideText(record) ? undefined : ceiling
    })
  if (options?.joins && turnOriginOf(record) === 'outside') allowed.push(record.turnCeiling)
  if (allowed.length === 0 || allowed.includes(undefined)) return undefined
  return lowestGrantLevel(...allowed) ?? null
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
  if (carriesOn(prompt)) {
    const kept = turnOriginOf(record)
    return prompt.source === 'plugin' ? (leastTrusted(kept, 'unattended') ?? 'unattended') : kept
  }
  if (prompt.from === undefined && prompt.own) return 'owner'
  if (holdsOutsideText(record) || (prompt.from && fromOutside(prompt.from))) return 'outside'
  return 'unattended'
}

/**
 * The same by what `prompt` brings, for whose work it is; `bringsOutside` tells it of a message.
 * What carries on a turn that only a later one of its sender made `outside` brings nothing of that.
 */
export function originBrought(
  record: OriginRecord & Pick<SessionRecord, 'turnCeiling' | 'workOrigin'>,
  prompt: TurnPrompt,
  bringsOutside: (from: FromSession) => boolean,
): TurnOrigin {
  const origin = originOfPrompt(record, prompt, bringsOutside)
  if (origin !== 'outside' || !carriesOn(prompt) || record.turnCeiling !== null) return origin
  return record.workOrigin === 'outside' ? origin : 'unattended'
}

/**
 * Whether a turn that `prompt` starts may run at a Bot's Full access: the user wrote it in the
 * session, or their Bot sent it at that level. Kettu's own prompts keep what the work they carry on
 * had. Whether the work is the user's own is not told by this.
 */
export function promptHasBotFullAccess(
  record: OriginRecord & Pick<SessionRecord, 'botFullAccessTurn'>,
  prompt: TurnPrompt,
): boolean {
  if (prompt.channel || holdsOutsideText(record)) return false
  if (carriesOn(prompt)) return record.botFullAccessTurn === true
  const { from } = prompt
  if (from === undefined) return prompt.own
  if (bringsOutsideText(from)) return false
  // Only the app's completion report carries on the previous turn. A message the child
  // writes itself may come from a lower level.
  if (prompt.source === 'report' && from.ended && !from.bot) {
    return record.botFullAccessTurn === true
  }
  return from.bot?.level === 'full'
}

/** The origin of a running turn once a message of `added` joins it: it never becomes more trusted. */
export function joinedOrigin(running: TurnOrigin, added: TurnOrigin): TurnOrigin {
  if (running === 'outside' || added === 'outside') return 'outside'
  return added === 'owner_channel' ? added : running
}

/**
 * Keeps on the record what `prompts`, of the origin `added`, make of the turn they start or, with
 * `joins`, reach. True when the user wrote one of them in the session: only that answers what the
 * session asked them, and `userTurnAt` tells a paired computer whose step runs here of it.
 */
export function keepTurnPrompts(
  record: SessionRecord,
  prompts: readonly TurnPrompt[],
  added: TurnOrigin,
  at: { now: number; joins: boolean },
): boolean {
  if (added === 'outside' && record.turnOrigin === undefined && startedByAnother(record)) {
    record.startedOutside = true
  }
  record.turnOrigin = at.joins ? joinedOrigin(turnOriginOf(record), added) : added
  if (!prompts.some((prompt) => prompt.own && prompt.from === undefined && !prompt.channel)) {
    return false
  }
  // After the end of the turn before it, also when it waited in the queue and starts at that moment.
  record.userTurnAt = Math.max(at.now, (record.lastTurn?.endedAt ?? 0) + 1)
  return true
}

/**
 * Whose a prompt of each source is: `turn` for the turn it starts or joins, whose origin the work
 * sent out from it gets, and `work` for a Bot's work that receives it. `kept` is what that turn or
 * work was before, `sender` the turn that wrote the message, and `from` what goes on with that turn:
 * no more trusted than `continued`, and unknown when the message does not say.
 *
 * Only two are the user's own: what they wrote in the app, and a Routine's run as it starts.
 */
export const SOURCE_ORIGINS: Record<
  TurnSource,
  {
    turn: TurnOrigin | 'kept' | 'from' | 'dated'
    work: TurnOrigin | 'kept' | 'sender' | 'from'
  }
> = {
  user: { turn: 'owner', work: 'owner' },
  routine: { turn: 'routine', work: 'routine' },
  resume: { turn: 'kept', work: 'kept' },
  late_resume: { turn: 'unattended', work: 'kept' },
  // What woke it may be left from any turn before, also from one that was not the user's.
  agent: { turn: 'unattended', work: 'kept' },
  own_task: { turn: 'dated', work: 'kept' },
  elsewhere: { turn: 'unattended', work: 'unattended' },
  answer: { turn: 'dated', work: 'kept' },
  own_report: { turn: 'report', work: 'report' },
  report: { turn: 'from', work: 'from' },
  session: { turn: 'from', work: 'sender' },
  channel: { turn: 'unattended', work: 'unattended' },
  workflow: { turn: 'unattended', work: 'unattended' },
  auto_fix: { turn: 'unattended', work: 'unattended' },
  plugin: { turn: 'unattended', work: 'unattended' },
  notice: { turn: 'from', work: 'from' },
}

/**
 * The origin that work sent out from the turn `prompt` starts gets, undefined when unknown. One
 * without a source counts as unattended. `turnOrigin` is the prompt's own origin, which someone
 * else's text or a chat channel lowers this one to; `kept` is this one of the session's last turn.
 * A message counts as someone else's text too when that is what its sender went by, be it only in
 * what else still ran there.
 */
export function workOriginOfPrompt(
  prompt: TurnPrompt,
  turnOrigin: TurnOrigin,
  kept: TurnOrigin | undefined,
  ownSince?: number,
  now?: number,
): TurnOrigin | undefined {
  const own = (prompt.source && SOURCE_ORIGINS[prompt.source]?.turn) ?? 'unattended'
  let resolved: TurnOrigin | undefined
  if (own === 'kept') resolved = kept
  else if (own === 'from') resolved = leastTrusted('continued', prompt.from?.turnOrigin)
  else if (own === 'dated') {
    const { madeAt } = prompt
    // Equal ticks do not establish order. Nor does a local time now in the future.
    resolved =
      ownSince !== undefined &&
      Number.isFinite(ownSince) &&
      madeAt !== undefined &&
      Number.isFinite(madeAt) &&
      now !== undefined &&
      madeAt > ownSince &&
      madeAt <= now
        ? 'continued'
        : 'unattended'
  } else resolved = own
  const sent = prompt.from?.turnOrigin === 'outside' ? 'outside' : notOwnersText(turnOrigin)
  return leastTrusted(resolved, sent)
}

/**
 * What a Bot's work has received once it gets `prompt` too, undefined when unknown: the least
 * trusted of that and what it `received` before.
 */
export function receivedWithPrompt(
  prompt: TurnPrompt,
  turnOrigin: TurnOrigin,
  received: TurnOrigin | undefined,
): TurnOrigin | undefined {
  const own = (prompt.source && SOURCE_ORIGINS[prompt.source]?.work) ?? 'unattended'
  const added =
    own === 'kept'
      ? received
      : own === 'sender'
        ? prompt.from?.turnOrigin
        : own === 'from'
          ? leastTrusted('continued', prompt.from?.turnOrigin)
          : own
  return leastTrusted(received, added, notOwnersText(turnOrigin))
}

/**
 * The origin of work that the session sends out now: a report or another session's message goes on
 * with the user's own work only while nothing else reached the session since they last wrote there.
 */
export function sentWorkOrigin({
  workOrigin,
  ownSince,
}: Pick<SessionRecord, 'workOrigin' | 'ownSince'>): TurnOrigin | undefined {
  const goesOn = workOrigin === 'report' || workOrigin === 'continued'
  return goesOn && ownSince === undefined ? 'unattended' : workOrigin
}

/** A prompt's own origin, as far as it tells that others or a chat channel had a part in it. */
function notOwnersText(turnOrigin: TurnOrigin): TurnOrigin {
  return turnOrigin === 'outside' || turnOrigin === 'owner_channel' ? turnOrigin : 'owner'
}

const LEAST_TRUSTED_FIRST: readonly TurnOrigin[] = [...TURN_ORIGINS].reverse()

/**
 * The least trusted of the origins that work goes back to. One that is not known, or that only a
 * newer computer knows, leaves the whole unknown, unless another is `outside` already: nothing
 * makes up for it.
 */
export function leastTrusted(...origins: (TurnOrigin | undefined)[]): TurnOrigin | undefined {
  if (origins.includes('outside')) return 'outside'
  if (!origins.every(isTurnOrigin)) return undefined
  return LEAST_TRUSTED_FIRST.find((origin) => origins.includes(origin))
}

/** The source a prompt has once it waits behind others in the session's queue. */
export function queuedSource(source: TurnSource | undefined): TurnSource | undefined {
  return source === 'resume' ? 'late_resume' : source
}

/**
 * Whether work of that origin is the user's own: what they wrote in the app, or what their Routine
 * started with. Used for own-work reports and read access below Full access.
 */
export function isOwnOrigin(origin: TurnOrigin | undefined): boolean {
  return origin === 'owner' || origin === 'routine'
}

/**
 * Whether Full access holds for work of that origin without asking: the user's own work, a report
 * of it, or a verified continuation (`continued`). Unattended, channel, outside, and unknown
 * origins still ask.
 */
export function fullAccessHolds(origin: TurnOrigin | undefined): boolean {
  return origin === 'owner' || origin === 'routine' || origin === 'report' || origin === 'continued'
}

/**
 * Whether a turn of that origin may read what the user's own work left behind: one of their own, or
 * the turn that Kettu's report of such work set off. It lets the turn do nothing else.
 */
export function mayReadOwnWork(origin: TurnOrigin | undefined): boolean {
  return isOwnOrigin(origin) || origin === 'report'
}
