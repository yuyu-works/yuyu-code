// Runs every message that reaches a Bot from outside in a turn at its sender's own permission: Kettu
// answers inside that level and the agent's mode follows before the prompt goes out. The session's
// own mode comes back once the turn, and the background work it left, are over.

import { harnessOf } from '@shared/agents'
import { grantLevelOfScope, grantLevelRank, maxGrantLevel, minGrantLevel } from '@shared/bot-grants'
import { isHeldToRead, readHoldOf } from '@shared/bot-read-agents'
import { levelOfTurnAccess, type BotGrantLevel } from '@shared/bots'
import {
  botModeAllowedByCeiling,
  effectiveModeOf,
  isRankedHarness,
  type ModeRank,
} from '@shared/permission-modes'
import type { PermissionScope } from '@shared/routines'
import type { AgentId, ConfigOption, FromSession, QueuedPrompt } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import { raceAbort } from '../race-abort'
import type { BotTurnRestore, SessionRecord } from '../storage'
import { nextModeOf, ownModeOf, ownScopeOf } from './bot-levels'
import type { Live, OutsideTurn, Turn } from './live'

/** What tells a turn's level: a queued item and the thread's own message both have it. */
export type LevelPrompt = Pick<QueuedPrompt, 'from' | 'channel' | 'approval' | 'kettu'>

type LevelRecord = Pick<SessionRecord, 'origin' | 'bot' | 'turnLevel' | 'turnRole' | 'routine'>

/** A chat other people write in, unlike the owner's own private chat on a channel. */
function isOutsideChat(record: LevelRecord): boolean {
  return record.origin === 'bot_main' && record.bot?.sourceKind === 'channel'
}

/**
 * Work a Bot sent out, unlike the session of a thread or a webhook: people write in those as well,
 * and the mode the owner picks there is for what they write themselves.
 */
function isSentWork({ origin, bot }: LevelRecord): boolean {
  return origin === 'bot_work' && bot?.sourceKind !== 'channel' && bot?.sourceKind !== 'webhook'
}

/** The level what carries on the session's last turn runs at; null for the session's own mode. */
function lastLevel(record: LevelRecord): BotGrantLevel | null {
  if (record.turnLevel === undefined) {
    return isOutsideChat(record) ? 'read' : (record.routine?.outside ?? null)
  }
  return record.turnLevel === 'own' ? null : record.turnLevel
}

/** The level a session last worked at for someone outside; null when nothing tells. */
export function levelLeft(
  record: LevelRecord & Pick<SessionRecord, 'botWorkPermission'>,
): BotGrantLevel | null {
  const opened = record.origin === 'bot_work' ? record.botWorkPermission?.level : undefined
  return lastLevel(record) ?? opened ?? null
}

/** Someone else's words another session passes on, not what Kettu itself tells of its work. */
function isRelayed(from: FromSession): boolean {
  return from.outside === true && !from.ended && !from.event && !from.handoff
}

/**
 * The level the turn `prompt` starts runs at; null for the session's own mode, which only what the
 * owner writes in Kettu, or what carries that on, gets in a chat other people write in.
 */
export function levelOfPrompt(record: LevelRecord, prompt: LevelPrompt): BotGrantLevel | null {
  const { from, channel } = prompt
  if (channel) {
    if (channel.access) return levelOfTurnAccess(channel.access)
    return isOutsideChat(record) ? 'read' : null
  }
  if (!from && !prompt.kettu && !prompt.approval) {
    // The first prompt of a run is the Routine's; the owner's own come after it.
    return (record.turnLevel === undefined && record.routine?.outside) || null
  }
  const sender = from?.bot?.level
  const call =
    from?.outside === true && record.origin === 'bot_work' && record.bot?.sourceKind === 'webhook'
  if (call && sender !== undefined) return sender
  // Another's level never lifts a session of the owner's own.
  const lifts = record.origin === 'bot_work' || isOutsideChat(record)
  const level = from?.access && lifts ? levelOfTurnAccess(from.access) : lastLevel(record)
  if (level === null && from && isRelayed(from)) {
    if (lifts) return sender ?? 'read'
    // A Bot's message to a session of the owner's own is held to the Bot's level on its way in, and
    // one that comes without a level is gated by where it comes from alone.
    if (from.access === 'ask' && !from.bot) return 'read'
  }
  return level !== null && sender !== undefined ? minGrantLevel(level, sender) : level
}

/** Who a turn answers, as far as what they may do follows from it. */
export interface TurnSender {
  role?: string
  chatId?: string
}

/** Who `prompt` answers: what names nobody itself carries on for whoever the last turn answered. */
function senderOf(record: LevelRecord, { from, channel }: LevelPrompt): TurnSender {
  const role = channel ? channel.role : (from?.role ?? record.turnRole)
  const chatId = channel ? channel.chatId : from?.askedIn?.chatId
  return { ...(role ? { role } : {}), ...(chatId ? { chatId } : {}) }
}

/** Whether both answer the same person; a prompt that names no chat carries on in the turn's. */
function isSameSender(a: TurnSender, b: TurnSender): boolean {
  return a.role === b.role && (!a.chatId || !b.chatId || a.chatId === b.chatId)
}

/**
 * Whether one turn may answer both: work of people who may do the same now is still kept apart, as
 * the owner can lower either of them alone.
 */
export function mayShareTurn(record: LevelRecord, a: LevelPrompt, b: LevelPrompt): boolean {
  return (
    (a.channel ?? a.from)?.access === (b.channel ?? b.from)?.access &&
    isSameSender(senderOf(record, a), senderOf(record, b))
  )
}

export interface OutsideTurnsHost {
  /** How far a turn from outside may go in the session now, whatever it was sent with. */
  ceiling(live: Live, sender: TurnSender | null): BotGrantLevel | null
  /** The level a Bot's work session can run at now, from its own permission and mode. */
  workLevelNow(live: Live): BotGrantLevel
  levelPlan(
    agentId: AgentId,
    level: BotGrantLevel,
  ): { scope: PermissionScope | null; mode: string | null }
  /** What the session is being set to by now, until it is over; null when nothing is. */
  changing(live: Live): Promise<unknown> | null
  /** Sets the mode of a session whose agent waits for its next prompt. */
  setMode(sessionId: string, optionId: string, mode: string): Promise<void>
  current(live: Live): boolean
  hasBackgroundWork(live: Live): boolean
  /** Whether helpers its agent started still work, which take the session's mode as it changes. */
  hasHelpers(live: Live): boolean
  /** The sessions of those helpers. */
  helpersOf(live: Live): string[]
  /** Shows a mode the owner picked, or null for none, as the one that follows the turn. */
  showNextMode(live: Live, optionId: string, mode: string | null): void
  /** Tells the owner that the open turn goes on in a mode wider than its level. */
  tellUnheld(live: Live): void
  tellQueued(live: Live): void
  /** Sends what waits in the session next, once it is free. */
  drain(live: Live): void
  resumeAfterWait(live: Live): void
  persist(live: Live): void
  log(message: string): void
}

function modeOptionOf(live: Live): ConfigOption | undefined {
  return live.thread.session.config.find(
    (option) => option.category === 'mode' && option.type === 'select',
  )
}

/** The narrowest level that lets an agent work in `mode`. */
function levelOfMode(agentId: AgentId, mode: string): BotGrantLevel {
  const levels = ['read', 'write', 'commands'] as const
  return levels.find((level) => botModeAllowedByCeiling(agentId, mode, level)) ?? 'full'
}

/** Codex Plan mode caps a Bot at reading without changing the native sandbox. */
export function aboveCodexPlan(live: Live, mode?: string): boolean {
  const { agentId } = live.record
  if (harnessOf(agentId) !== 'codex') return false
  const current = effectiveModeOf(agentId, live.thread.session.config)
  if (!current?.planning) return false
  return !botModeAllowedByCeiling(agentId, mode ?? current.value, 'read')
}

/** Whether an agent in `mode` goes further than it does in `own`. */
export function isWiderMode(
  agentId: AgentId,
  mode: ConfigOption['value'] | undefined,
  own: string,
): boolean {
  if (typeof mode !== 'string') return false
  return grantLevelRank(levelOfMode(agentId, mode)) > grantLevelRank(levelOfMode(agentId, own))
}

/** What Kettu answers by itself inside both scopes: nothing where the user answers in either. */
function narrowerScope(
  a: PermissionScope | null,
  b: PermissionScope | null,
): PermissionScope | null {
  if (!a || !b) return null
  const rankOf = ({ level }: PermissionScope) => grantLevelRank(grantLevelOfScope(level))
  return rankOf(a) <= rankOf(b) ? a : b
}

/** Whether `mode`, null for the one it is in, holds the agent to reading with its other switches. */
function holdsReadIn(live: Live, mode: string | null): boolean {
  const option = modeOptionOf(live)
  const config = live.thread.session.config.map((item) =>
    item === option && mode ? ({ ...item, value: mode } as ConfigOption) : item,
  )
  return isHeldToRead(live.record.agentId, config)
}

/**
 * The turn level and role an own Bot work turn had before an outside message joined it, and the
 * ones that have by now, as two can be on their way in at once.
 */
interface JoinedOwnTurn {
  turnLevel: SessionRecord['turnLevel']
  turnRole: SessionRecord['turnRole']
  prompts: Set<LevelPrompt>
}

/** Whom an open turn answers, and what holds it to their level. */
interface Answering extends Pick<SessionRecord, 'turnLevel' | 'turnRole'> {
  outsideTurn: OutsideTurn | null
  scope: PermissionScope | null
  joined: JoinedOwnTurn | undefined
}

/** Messages of one sender on their way into an open turn, which may still not get in. */
interface OnTheirWay {
  prompts: Set<LevelPrompt>
  /** Whom the turn answered until it went over to them; null where it stays with them. */
  before: Answering | null
  /** Whether the agent is at their level, so more from the same sender may join. */
  held: boolean
  /** The last message missed. Wake only work that had to wait for the previous mode. */
  restoring?: { waiting: boolean }
}

export class OutsideTurns {
  private readonly joinedOwnTurns = new WeakMap<OutsideTurn, JoinedOwnTurn>()

  /** Kept once the turn is over as well, until one opens for a message of its own. */
  private readonly onTheirWay = new WeakMap<Live, OnTheirWay>()

  /** A prompt can still fail before dispatch. Background work then belongs to the prior sender. */
  private readonly beforeDispatch = new WeakMap<Turn, Answering>()

  /** A wake during a steer is published with the new message, or on its own if the steer misses. */
  private readonly resumed = new WeakSet<Turn>()

  /** A thread mode can be in effect before the agent confirms it for the running turn. */
  private readonly checking = new WeakMap<Turn, AbortController>()
  private readonly unheld = new WeakSet<Turn>()
  private readonly endedWhileChecking = new WeakSet<Turn>()

  constructor(private readonly host: OutsideTurnsHost) {}

  deferResume(live: Live, waiting: boolean): boolean {
    const { turn } = live
    if (!turn || turn.ended) return false
    if (waiting) this.resumed.delete(turn)
    if (waiting || (!live.autoSteering && !live.deliveringInterSession)) return false
    if (live.thread.session.waitingBackground) this.resumed.add(turn)
    return true
  }

  /** The level someone outside's turn runs at now, or left background work at. */
  levelOf(live: Live): BotGrantLevel | null {
    return live.outsideTurn?.level ?? null
  }

  /** The level `prompt` runs at: its own, no higher than its sender may go by now. */
  levelFor(live: Live, prompt: LevelPrompt): BotGrantLevel | null {
    const level = levelOfPrompt(live.record, prompt)
    return level && this.capped(live, level, senderOf(live.record, prompt))
  }

  canRunAsOwn(live: Live, prompt: LevelPrompt): boolean {
    const level = this.levelFor(live, prompt)
    return level === null || this.runsAsOwn(live, level)
  }

  /**
   * Whether the session's agent cannot be held to the level of `prompt`: it has no mode narrow
   * enough, and Kettu does not answer its requests either.
   */
  refuses(live: Live, prompt: LevelPrompt): boolean {
    const level = this.levelFor(live, prompt)
    if (level === null || this.runsAsOwn(live, level)) return false
    return this.planOf(live, level) === null
  }

  /** Whether a message must queue until the open turn is back at its sender's level. */
  waitsForRestore(live: Live): boolean {
    const restore = this.onTheirWay.get(live)?.restoring
    if (!restore) return false
    restore.waiting = true
    return true
  }

  /**
   * Whether `prompt` may go to the agent while its turn is open: a running one keeps its level, and
   * one that only waits keeps that of its helpers, and of messages on their way, until then.
   */
  mayJoin(live: Live, prompt: LevelPrompt): boolean {
    if (this.blocksSteer(live)) return false
    if (this.waitsForRestore(live)) return false
    const level = this.levelFor(live, prompt)
    const waiting = live.thread.session.waitingBackground === true
    if (waiting && !this.host.hasHelpers(live) && !this.onTheirWay.has(live)) return true
    if (level === null) return !waiting || !live.outsideTurn
    if (!waiting && this.withinOwnWorkTurn(live, prompt) !== null) return true
    return this.isSameTurn(live, prompt, level)
  }

  /**
   * The level when an outside prompt with an explicit ceiling stays within a Bot work session's
   * own running turn (capped at the lower of the two levels, never widening the running turn);
   * null otherwise.
   */
  private withinOwnWorkTurn(live: Live, prompt: LevelPrompt): BotGrantLevel | null {
    if (live.outsideTurn !== null || live.record.origin !== 'bot_work' || live.sessionAlwaysAllow) {
      return null
    }
    const { from, channel } = prompt
    if (channel || !from || from.access === 'ask' || !from.ceiling) return null
    const cap = from.bot ? minGrantLevel(from.ceiling, from.bot.level) : from.ceiling
    const allowed = this.capped(live, cap, senderOf(live.record, prompt))
    const own = this.host.workLevelNow(live)
    return grantLevelRank(own) <= grantLevelRank(allowed) ? own : null
  }

  /** Whether the open turn answers the sender of `prompt` already, held to `level`. */
  private isSameTurn(live: Live, prompt: LevelPrompt, level: BotGrantLevel): boolean {
    const { outsideTurn: turn, record } = live
    if (!turn || turn.unheld || turn.level !== level) return false
    if (this.onTheirWay.get(live)?.held === false) return false
    return isSameSender(turn.sender, senderOf(record, prompt))
  }

  /**
   * Whether `prompt` waits although the session is free: helpers the last turn left still work, and
   * they would take the wider mode of its turn. It goes once they are done (see `settle`).
   */
  waitsForHelpers(live: Live, prompt: LevelPrompt): boolean {
    if (this.waitsForRestore(live)) return true
    const turn = live.outsideTurn
    if (!turn || turn.running || turn.level === 'full') return false
    const level = this.levelFor(live, prompt)
    if (level !== null && grantLevelRank(level) <= grantLevelRank(turn.level)) return false
    if (!this.hasOwnHelpers(live, turn)) return false
    turn.held = true
    return true
  }

  /** Helpers of someone who may do less than everything, unlike those `turn` found at work. */
  private hasOwnHelpers(live: Live, turn: OutsideTurn): boolean {
    return this.host.helpersOf(live).some((id) => !turn.trusted.includes(id))
  }

  /** `rank`, no higher than what the turn someone outside set off may do. */
  capRank(live: Live | null | undefined, rank: ModeRank | null): ModeRank | null {
    const level = live?.outsideTurn?.level
    if (!level || rank === null) return rank
    return Math.min(rank, grantLevelRank(level) + 1) as ModeRank
  }

  /** Whether the open turn is held below full access, so nothing the owner allowed for good counts. */
  isHeld(live: Live): boolean {
    return live.outsideTurn !== null && live.outsideTurn.level !== 'full'
  }

  /**
   * Readies the open turn for `prompt`. One that only waits for background work answers it as a
   * turn of its own, so it first takes the level of `prompt`; false when that did not work. What
   * becomes of `prompt` is told to `joined` or `unjoin`.
   */
  async join(live: Live, prompt: LevelPrompt): Promise<boolean> {
    // One that is still to begin may not be at its level yet.
    if (live.turn?.promptDispatched === false || !this.mayJoin(live, prompt)) return false
    if (live.botTurn) return true
    const level = this.levelFor(live, prompt)
    const waiting = live.thread.session.waitingBackground === true
    const same = level !== null && this.isSameTurn(live, prompt, level)
    const goesOver = waiting && !same
    const sent = this.onTheirWay.get(live) ?? {
      prompts: new Set(),
      before: goesOver ? this.answering(live) : null,
      held: !goesOver,
    }
    sent.prompts.add(prompt)
    this.onTheirWay.set(live, sent)
    if (!waiting) {
      if (level !== null) {
        const open = live.outsideTurn && this.joinedOwnTurns.get(live.outsideTurn)
        open?.prompts.add(prompt)
        const joined = this.withinOwnWorkTurn(live, prompt)
        if (joined !== null) {
          const prior = {
            turnLevel: live.record.turnLevel,
            turnRole: live.record.turnRole,
            prompts: new Set([prompt]),
          }
          this.begin(live, joined, prompt, { asOwn: true })
          const turn = live.outsideTurn
          if (turn) {
            turn.set = true
            this.joinedOwnTurns.set(turn, prior)
          }
          this.host.persist(live)
        }
      }
      return true
    }
    if (same) return true
    this.begin(live, level, prompt)
    const turn = live.outsideTurn
    const unheld = await this.apply(live)
    // It ended meanwhile, and another may have begun.
    if (unheld || live.outsideTurn !== turn) return false
    sent.held = true
    return true
  }

  private answering(live: Live): Answering {
    const { outsideTurn, routineScope: scope } = live
    const { turnLevel, turnRole } = live.record
    const joined = outsideTurn ? this.joinedOwnTurns.get(outsideTurn) : undefined
    return { outsideTurn, scope, turnLevel, turnRole, joined }
  }

  /** No message got into the open turn: it goes on for whom it answered `before`. */
  private restoreSender(live: Live, before: Answering): void {
    const { outsideTurn: taken } = live
    const { outsideTurn: turn, joined } = before
    // The owner may have set another level for their own turns meanwhile.
    const own = taken ? taken.before : live.routineScope
    const held = turn !== null && before.scope === turn.applied
    live.outsideTurn = turn
    live.routineScope = held ? turn.applied : own
    if (held) turn.before = own
    if (turn) turn.running = live.turn?.ended === false
    if (turn && joined) this.joinedOwnTurns.set(turn, joined)
    this.keepTurnLevel(live, before)
    this.settle(live)
    // Its sender may do less by now as well.
    if (turn && live.outsideTurn === turn) this.lowerLevel(live, turn)
  }

  private async giveBack(live: Live, before: Answering): Promise<boolean> {
    this.restoreSender(live, before)
    const turn = live.outsideTurn
    const unheld = await this.apply(live)
    if (unheld && turn) this.goesOnWider(live, turn)
    return !unheld
  }

  /** Keeps the level and role of whom the last turn answers. */
  private keepTurnLevel(
    live: Live,
    { turnLevel, turnRole }: Pick<SessionRecord, 'turnLevel' | 'turnRole'>,
  ): void {
    const { record } = live
    if (turnLevel === undefined) delete record.turnLevel
    else record.turnLevel = turnLevel
    if (turnRole === undefined) delete record.turnRole
    else record.turnRole = turnRole
    this.host.persist(live)
  }

  /** The open turn took `prompt`, so it stays with its sender. */
  joined(live: Live, prompt: LevelPrompt): void {
    if (live.turn) this.resumed.delete(live.turn)
    const sent = this.onTheirWay.get(live)
    if (!sent?.prompts.delete(prompt)) return
    sent.before = null
    if (sent.prompts.size === 0) this.onTheirWay.delete(live)
  }

  /**
   * `prompt` did not get in: the open turn goes on for whom it answered before, unless another
   * message of the same sender did, or still may.
   */
  unjoin(live: Live, prompt: LevelPrompt): void {
    void this.withdraw(live, prompt)
    if (live.turn && !this.onTheirWay.get(live)?.prompts.size && this.resumed.delete(live.turn)) {
      this.host.resumeAfterWait(live)
    }
  }

  private async withdraw(live: Live, prompt: LevelPrompt): Promise<void> {
    const open = live.outsideTurn && this.joinedOwnTurns.get(live.outsideTurn)
    if (open?.prompts.delete(prompt) && open.prompts.size === 0) this.release(live)
    const sent = this.onTheirWay.get(live)
    if (!sent?.prompts.delete(prompt) || sent.prompts.size > 0) return
    if (!sent.before) return void this.onTheirWay.delete(live)
    // The gate must revert immediately, but even the old sender waits for the agent to follow.
    const restore = { waiting: false }
    sent.restoring = restore
    const held = await this.giveBack(live, sent.before)
    if (this.onTheirWay.get(live) !== sent) return
    // A failed restore keeps this turn closed to messages until it ends.
    if (!held && live.turn && !live.turn.ended) return
    this.onTheirWay.delete(live)
    if (restore.waiting) this.host.drain(live)
  }

  /** A turn opened: Kettu's gate is at its level from here on, before anything can ask. */
  opened(live: Live, turn: Turn): void {
    const entry = turn.entryId ? live.thread.byId[turn.entryId] : undefined
    if (live.botTurn) {
      this.onTheirWay.delete(live)
      live.outsideTurn = null
      return
    }
    if (entry?.kind === 'user') {
      const level = this.levelFor(live, entry)
      const prior = this.onTheirWay.get(live)?.before
      if (
        prior ||
        level ||
        live.outsideTurn ||
        live.record.turnLevel ||
        isOutsideChat(live.record)
      ) {
        this.beforeDispatch.set(turn, prior ?? this.answering(live))
      }
      this.onTheirWay.delete(live)
      this.begin(live, level, entry)
    } else if (turn.byAgent) {
      const level = lastLevel(live.record)
      const unheld = live.outsideTurn?.unheld
      this.begin(live, level && this.capped(live, level, senderOf(live.record, {})), {})
      if (live.outsideTurn) {
        // It goes on in the mode the owner was told of.
        if (unheld) live.outsideTurn.unheld = true
        void this.applyLate(live)
      }
    } else if (live.outsideTurn) {
      live.outsideTurn.running = true
    }
  }

  /**
   * Sets the agent's mode for the open turn, before its prompt goes out. The answer is why the turn
   * must not run: only a mode that would go further than its level stops it.
   */
  async apply(live: Live): Promise<HostError | null> {
    const restoring = this.onTheirWay.get(live)?.restoring
    const opening = live.turn
    if (live.preparingBotMode) await live.preparingBotMode.ready.catch(() => {})
    for (;;) {
      // What is on its way decides which mode the agent is in, and which one is the owner's.
      for (let next = this.host.changing(live); next; next = this.host.changing(live)) await next
      if (live.closing || live.removing) return null
      if (restoring && this.onTheirWay.get(live)?.restoring !== restoring) return null
      if (live.botTurn) {
        if (live.turn !== opening) return null
        const error = await this.holdBot(live)
        if (error || !this.host.changing(live)) return error
        continue
      }
      const turn = live.outsideTurn
      const unheld = turn ? await this.hold(live, turn) : await this.comeBack(live)
      if (turn && !unheld) delete turn.unheld
      // The owner may have set another level while the agent took this one.
      if (unheld || !this.host.changing(live)) return unheld
    }
  }

  /** A choice made after the Bot turn opened belongs to the owner's next prompt. */
  private async holdBot(live: Live): Promise<HostError | null> {
    const plan = live.botTurnMode
    // A tighter ceiling while saving the prompt sends it back to the queue for a new plan.
    if (!plan || aboveCodexPlan(live, plan.mode)) return this.refusal()
    const within = () => {
      const option = modeOptionOf(live)
      return (
        option?.id === plan.optionId &&
        typeof option.value === 'string' &&
        !isWiderMode(live.record.agentId, option.value, plan.mode) &&
        !isWiderMode(live.record.agentId, nextModeOf(live) ?? option.value, plan.mode)
      )
    }
    if (within()) return null
    const own = ownModeOf(live)
    if (own === null || modeOptionOf(live)?.id !== plan.optionId) return this.refusal()
    if (own !== plan.mode) {
      this.keep(live, { optionId: plan.optionId, value: own, applied: plan.mode })
    }
    try {
      await this.host.setMode(live.id, plan.optionId, plan.mode)
    } catch (error) {
      this.host.log(`Could not lower session ${live.id} before sending: ${String(error)}`)
      return this.refusal()
    }
    return within() ? null : this.refusal()
  }

  /** Has the agent work in the mode `turn` takes; the answer is why it must not run. */
  private async hold(live: Live, turn: OutsideTurn): Promise<HostError | null> {
    const { record } = live
    const joined = this.joinedOwnTurns.has(turn)
    if (turn.asOwn && !joined && !this.runsAsOwn(live, turn.level)) {
      // The owner's own turns go further by now, such as when their level rose as the agent started
      // or before the prompt is sent again.
      const held = live.routineScope === turn.applied
      turn.applied = narrowerScope(turn.applied, this.scopeFor(live, turn.level))
      delete turn.asOwn
      if (held) live.routineScope = turn.applied
    }
    if (turn.asOwn) {
      const back = await this.putBack(live)
      // The mode it stays in may go no further, yet leave the agent more than reading.
      const reads = joined || turn.level !== 'read' || holdsReadIn(live, null)
      return back && reads ? null : this.refusal()
    }
    const plan = this.planOf(live, turn.level)
    if (plan === null) return this.refusal()
    const option = modeOptionOf(live)
    if (!option || plan.mode === null || typeof option.value !== 'string') return null
    const { value: before } = option
    const restore = record.botTurnRestore
    const next = nextModeOf(live)
    if (before === plan.mode && next === null && (turn.set || !restore)) return null
    const own = restore?.value ?? next ?? before
    // Kept before the agent takes it, as the turn may end meanwhile. Where it takes the owner's own,
    // what tells of that stays until it is there.
    let mark = restore
    if (own !== plan.mode) {
      mark = { optionId: option.id, value: own, applied: plan.mode }
      this.keep(live, mark)
    }
    let taken = true
    try {
      await this.host.setMode(live.id, option.id, plan.mode)
    } catch (error) {
      taken = false
      this.host.log(
        `Could not put session ${live.id} at the level of its message: ${(error as Error).message}`,
      )
    }
    const mode = modeOptionOf(live)?.value
    // Where it is, or goes by itself after its turn: the owner's own comes back only then.
    const stays = nextModeOf(live) ?? mode
    if (mark && record.botTurnRestore === mark && typeof stays === 'string') {
      if (stays !== mark.applied)
        this.keep(live, stays === own ? null : { ...mark, applied: stays })
    }
    if (taken && mode === plan.mode) {
      turn.set = true
      return null
    }
    // Someone at full access runs in a narrower one as well.
    if (turn.level === 'full') return null
    const elsewhere = taken && typeof mode === 'string' && mode !== before
    return elsewhere && !isWiderMode(record.agentId, mode, plan.mode) ? null : this.refusal()
  }

  /** Keeps which mode comes back after a turn of someone else's; null once none does. */
  private keep(live: Live, restore: BotTurnRestore | null): void {
    if (restore) live.record.botTurnRestore = restore
    else delete live.record.botTurnRestore
    this.host.persist(live)
  }

  /** A pending steer did not send the prompt being retried. The usual preflight reapplies its mode. */
  retrying(live: Live): void {
    if (live.turn) this.finishCheck(live.turn)
    const sent = this.onTheirWay.get(live)
    if (!sent || sent.restoring) return
    this.onTheirWay.delete(live)
    if (sent.before) this.restoreSender(live, sent.before)
  }

  dispatched(turn: Turn): void {
    this.beforeDispatch.delete(turn)
  }

  private blocksSteer({ turn }: Live): boolean {
    return !!turn && (this.checking.has(turn) || this.unheld.has(turn))
  }

  /** Keep the original item for undoing the join. Only the queued copy carries the hint. */
  afterMissedSteer(live: Live, item: QueuedPrompt): QueuedPrompt[] {
    const first = this.blocksSteer(live) ? { ...item, nextTurn: true as const } : item
    this.unjoin(live, item)
    return [first, ...live.thread.session.queue.filter((other) => other.id !== item.id)]
  }

  /** A retry reuses the host turn, but the answer belonged to its previous dispatch. */
  private finishCheck(turn: Turn): void {
    this.checking.get(turn)?.abort()
    this.checking.delete(turn)
    this.unheld.delete(turn)
  }

  /** Only the branch that actually continues the queue can promise another turn. */
  advancing(live: Live, turn: Turn): void {
    const { queue, queuePaused } = live.thread.session
    if (
      this.endedWhileChecking.delete(turn) &&
      !queuePaused &&
      (queue.length > 0 ||
        live.pendingInterSession.some((item) => !live.heldInterSession.has(item.id)))
    ) {
      this.host.tellQueued(live)
    }
  }

  /** The turn ended; its level stays while background work it left can still wake the agent. */
  ended(live: Live, turn: Turn): void {
    if (this.checking.has(turn) && !this.unheld.has(turn)) this.endedWhileChecking.add(turn)
    this.finishCheck(turn)
    if (this.onTheirWay.get(live)?.restoring) this.onTheirWay.delete(live)
    const prior = this.beforeDispatch.get(turn)
    if (prior) {
      this.beforeDispatch.delete(turn)
      void this.giveBack(live, prior)
      return
    }
    if (!live.outsideTurn) return
    live.outsideTurn.running = false
    if (!this.host.hasBackgroundWork(live)) this.release(live)
  }

  /**
   * Background work changed: with none left after the turn, the session's own mode comes back, and
   * what waited for its helpers goes.
   */
  settle(live: Live): void {
    const turn = live.outsideTurn
    if (!turn || turn.running || live.closing || live.removing) return
    const goes = turn.held && !this.hasOwnHelpers(live, turn)
    if (goes) delete turn.held
    if (!this.host.hasBackgroundWork(live)) {
      this.release(live)
      void this.restoreBotMode(live)
    }
    if (goes) this.host.drain(live)
  }

  /** The owner set the session's own level meanwhile: kept for after the turn. True when it was. */
  keepOwn(live: Live, scope: PermissionScope | null, mode: string | null): boolean {
    const turn = live.outsideTurn
    if (!turn) return false
    turn.before = scope
    const option = modeOptionOf(live)
    if (mode === null || !option || typeof option.value !== 'string') return true
    if (!option.choices?.some((choice) => choice.value === mode)) return true
    const { id: optionId, value } = option
    const next = nextModeOf(live)
    const applied = next === null || next === mode ? value : next
    this.keep(live, applied === mode ? null : { optionId, value: mode, applied })
    // One they picked before in the turn no longer follows it.
    if (option.pending) this.showOwn(live, optionId)
    return true
  }

  private showOwn(live: Live, optionId: string): void {
    this.host.showNextMode(live, optionId, live.record.botTurnRestore?.value ?? null)
  }

  /** A mode explicitly chosen for the session also counts when the Bot left it there. */
  confirmModeChoice(
    live: Live,
    option: ConfigOption,
    value: ConfigOption['value'],
    restore: BotTurnRestore | undefined,
  ): boolean {
    if (option.category !== 'mode') return false
    const current = live.thread.session.config.find(({ id }) => id === option.id)
    if ((nextModeOf(live) ?? current?.value) !== value) return false
    if (restore && live.record.botTurnRestore === restore) {
      delete live.record.botTurnRestore
      this.host.showNextMode(live, option.id, null)
      this.host.persist(live)
    }
    return true
  }

  /**
   * The owner picked `mode` while someone else's turn runs: it is for what they write themselves,
   * so neither the agent nor what that turn waits for hears of it before. True when it was kept.
   */
  chooseOwn(
    live: Live,
    optionId: string,
    mode: string,
    preparing?: Live['preparingBotMode'],
  ): boolean {
    const option = modeOptionOf(live)
    if (option?.id !== optionId) return false
    const plan = live.botTurn
      ? live.botTurnMode
      : preparing && live.pendingInterSession.includes(preparing.item)
        ? preparing.plan
        : null
    if (plan?.optionId === optionId) {
      if (!isWiderMode(live.record.agentId, mode, plan.mode)) return false
      const applied = typeof option.value === 'string' ? option.value : plan.mode
      this.keep(live, { optionId, value: mode, applied })
      this.showOwn(live, optionId)
      return true
    }
    if (!this.keepOwn(live, null, mode)) return false
    const turn = live.outsideTurn!
    if (grantLevelRank(levelOfMode(live.record.agentId, mode)) <= grantLevelRank(turn.level)) {
      // No wider than the turn may go, so the agent takes it at once, and asks as it does there.
      turn.asOwn = true
      turn.applied = null
      live.routineScope = null
      return false
    }
    this.showOwn(live, optionId)
    return true
  }

  /**
   * The owner lets its sender do less from now on, or lowered the chat whose own mode it runs in:
   * the open turn is held to that at once.
   */
  async lower(live: Live): Promise<void> {
    const turn = live.outsideTurn
    if (!turn || !this.lowerLevel(live, turn)) return
    await this.applyLate(live)
  }

  /** Updates the gate before applying the mode, including when a previous sender returns. */
  private lowerLevel(live: Live, turn: OutsideTurn): boolean {
    const level = this.capped(live, turn.level, turn.sender)
    if (level === turn.level && !turn.unheld && !this.outrunsOwn(live, turn)) return false
    const held = live.routineScope === turn.applied
    turn.level = level
    if (this.runsAsOwn(live, level)) {
      // Kettu goes on answering by itself only what it still does in the owner's own turns.
      turn.asOwn = true
      turn.applied = narrowerScope(turn.applied, turn.before)
    } else {
      // Where the user answers what the agent asks, they still do.
      if (turn.applied !== null || !turn.asOwn) turn.applied = this.scopeFor(live, level)
      delete turn.asOwn
    }
    live.record.turnLevel = level
    if (held) live.routineScope = turn.applied
    delete turn.set
    return true
  }

  /** The agent stays in its wider mode for now, so nothing held to the turn's level may join it. */
  private goesOnWider(live: Live, turn: OutsideTurn | null): void {
    if (live.outsideTurn !== turn) return
    this.host.log(`Session ${live.id} goes on above its level until its turn ends.`)
    // One whose prompt is still to go out is held again first, and fails when it cannot be.
    if (!turn?.unheld && live.turn?.promptDispatched !== false) this.host.tellUnheld(live)
    if (turn) turn.unheld = true
  }

  /**
   * The owner set the session's own level to one Kettu answers `scope` at, which the agent follows
   * once it can: Kettu answers no more than that from now on.
   */
  narrow(live: Live, scope: PermissionScope | null): void {
    const turn = live.outsideTurn
    if (!turn) {
      if (scope) live.routineScope = narrowerScope(live.routineScope, scope)
      return
    }
    const held = live.routineScope === turn.applied
    const level = this.capped(live, turn.level, turn.sender)
    if (level !== turn.level) {
      turn.applied = narrowerScope(turn.applied, this.scopeFor(live, level))
    }
    if (scope) {
      turn.before = narrowerScope(turn.before, scope)
      if (turn.asOwn) turn.applied = narrowerScope(turn.applied, scope)
    }
    if (held) live.routineScope = turn.applied
  }

  private capped(live: Live, level: BotGrantLevel, sender: TurnSender | null): BotGrantLevel {
    const ceiling = this.host.ceiling(live, sender)
    if (ceiling !== null) return minGrantLevel(level, ceiling)
    if (!this.isOwnWork(live)) return level
    const own = this.host.workLevelNow(live)
    // An agent that cannot be held to reading runs there as it does for the owner, or not at all.
    const unheld = own === 'read' && readHoldOf(live.record.agentId) === 'none'
    return minGrantLevel(level, unheld ? 'write' : own)
  }

  /** Whether this is work the owner gave a Bot themselves, or that nothing here says otherwise of. */
  private isOwnWork(live: Live): boolean {
    return isSentWork(live.record) && this.host.ceiling(live, null) === null
  }

  /**
   * How far the owner's own turns go here, which nobody else's goes above: in work they gave a Bot,
   * and in the mode they picked for a chat other people write in or for work it sent out. Null where
   * the level a message comes with decides alone. What a chat sends out goes by that level still.
   */
  private ownLevel(live: Live): BotGrantLevel | null {
    const { record } = live
    if (this.isOwnWork(live)) return this.host.workLevelNow(live)
    if (!record.botModeChosen || !(isOutsideChat(record) || isSentWork(record))) return null
    const mode = ownModeOf(live)
    if (mode === null) return null
    // A channel's level set after the mode has Kettu answer by itself, in a mode that only asks.
    const scope = ownScopeOf(live)
    const answered = scope && grantLevelOfScope(scope.level)
    return maxGrantLevel(levelOfMode(record.agentId, mode), answered)
  }

  /**
   * Whether someone who may work at `level` may do all the owner's own turns do here, so theirs run
   * the same way. For those who only ask, the owner's mode has to hold the agent to reading: one
   * that plans does not while a switch lets the agent run tools without asking.
   */
  private runsAsOwn(live: Live, level: BotGrantLevel): boolean {
    const own = this.ownLevel(live)
    if (own === null || grantLevelRank(own) > grantLevelRank(level)) return false
    return level !== 'read' || holdsReadIn(live, ownModeOf(live))
  }

  /** Whether a chat's turn that runs as the owner's own goes further than theirs do by now. */
  private outrunsOwn(live: Live, turn: OutsideTurn): boolean {
    const own = turn.asOwn && isOutsideChat(live.record) ? this.ownLevel(live) : null
    const mode = modeOptionOf(live)?.value
    if (own === null || typeof mode !== 'string') return false
    const answered = turn.applied && grantLevelOfScope(turn.applied.level)
    const reached = maxGrantLevel(levelOfMode(live.record.agentId, mode), answered)
    return grantLevelRank(reached) > grantLevelRank(own)
  }

  private scopeFor(live: Live, level: BotGrantLevel): PermissionScope | null {
    const { scope } = this.host.levelPlan(live.record.agentId, level)
    // A mode that only takes edits asks before it uses the web, and so does a turn held below it.
    return scope?.level === 'read' && this.ownLevel(live) === 'write'
      ? { ...scope, web: false }
      : scope
  }

  private begin(
    live: Live,
    level: BotGrantLevel | null,
    prompt: LevelPrompt,
    options?: { asOwn?: boolean },
  ): void {
    const { record, outsideTurn: last } = live
    this.release(live)
    if (level === null) {
      if (record.turnLevel !== undefined || isOutsideChat(record)) record.turnLevel = 'own'
      delete record.turnRole
      return
    }
    const sender = senderOf(record, prompt)
    const asOwn = options?.asOwn === true || this.runsAsOwn(live, level)
    record.turnLevel = level
    if (sender.role) record.turnRole = sender.role
    else delete record.turnRole
    const turn: OutsideTurn = {
      level,
      sender,
      running: true,
      before: live.routineScope,
      // A run was already set to its level, in what its Routine allows.
      applied: asOwn
        ? live.routineScope
        : (record.routine?.outside && live.routineScope) || this.scopeFor(live, level),
      ...(asOwn ? { asOwn: true as const } : {}),
      trusted: last && last.level !== 'full' ? last.trusted : this.host.helpersOf(live),
    }
    live.outsideTurn = turn
    live.routineScope = turn.applied
  }

  /** Takes Kettu's gate back to the session's own, unless something else set it since. */
  private release(live: Live): void {
    const turn = live.outsideTurn
    if (!turn) return
    live.outsideTurn = null
    if (live.routineScope === turn.applied) live.routineScope = turn.before
    const prior = this.joinedOwnTurns.get(turn)
    if (!prior) return
    this.joinedOwnTurns.delete(turn)
    this.keepTurnLevel(live, prior)
  }

  /** How `level` is held, with `mode` null when the agent's mode stays; null when it cannot be. */
  private planOf(
    live: Live,
    level: BotGrantLevel,
  ): { scope: PermissionScope | null; mode: string | null } | null {
    const { agentId } = live.record
    if (level === 'read' && readHoldOf(agentId) === 'none') return null
    const plan = this.host.levelPlan(agentId, level)
    // A session of the owner's own that asks already keeps its mode, such as one that only plans.
    const reads = nextModeOf(live) === null && isHeldToRead(agentId, live.thread.session.config)
    if (level === 'read' && !live.record.bot && reads) return { ...plan, mode: null }
    const option = modeOptionOf(live)
    const mode = option?.choices?.some((choice) => choice.value === plan.mode) ? plan.mode : null
    if (level !== 'full' && mode === null && !this.asksFirst(live, level)) return null
    if (level === 'read' && !holdsReadIn(live, mode)) return null
    return { ...plan, mode }
  }

  /** Whether an agent without a mode for `level` asks by itself in the mode it is in. */
  private asksFirst(live: Live, level: BotGrantLevel): boolean {
    const { agentId } = live.record
    const mode = modeOptionOf(live)?.value
    if (typeof mode !== 'string') return true
    // One whose modes Kettu cannot rank is held only to not having full access.
    const ceiling = isRankedHarness(harnessOf(agentId)) ? level : 'commands'
    return botModeAllowedByCeiling(agentId, mode, ceiling)
  }

  /** The modes the agent is in and goes to by itself, for what a turn replaced the owner's with. */
  private modesOver(live: Live, { optionId }: BotTurnRestore): ConfigOption['value'][] {
    const mode = live.thread.session.config.find(({ id }) => id === optionId)?.value
    const next = nextModeOf(live)
    return [...(mode === undefined ? [] : [mode]), ...(next === null ? [] : [next])]
  }

  /** Ends a Bot's turn: its scope goes at once, and the user's mode comes back. */
  endBotTurn(live: Live): void {
    if (live.botTurn) {
      live.botTurn = false
      delete live.botTurnMode
      live.routineScope = null
    }
    // After the caller marks the session idle; a closing session keeps it for its next turn's end.
    if (live.record.botTurnRestore && !live.closing && !live.removing) {
      queueMicrotask(() => {
        if (this.host.current(live) && !live.closing) void this.restoreBotMode(live)
      })
    }
  }

  /**
   * Puts back the user's mode a Bot's turn lowered, unless the user changed it since: at that
   * turn's end, or before the user's next prompt when a restart cut the turn off.
   */
  async restoreBotMode(live: Live): Promise<void> {
    const restore = live.record.botTurnRestore
    // Another Bot turn is being set up or runs: its own end puts the mode back.
    const due = () =>
      live.record.botTurnRestore === restore &&
      !live.botTurn &&
      !live.outsideTurn &&
      !live.deliveringInterSession
    if (!restore) return
    for (let next = this.host.changing(live); next && due(); next = this.host.changing(live))
      await next
    if (!due()) return
    const option = live.thread.session.config.find(({ id }) => id === restore.optionId)
    const forget = () => {
      this.host.showNextMode(live, restore.optionId, null)
      delete live.record.botTurnRestore
      this.host.persist(live)
    }
    if (!this.isReplaced(live, restore)) return forget()
    if (option?.idleOnly && live.turn) return
    // Kettu's own change: no choice of the owner's, and no answer to what waits for them.
    await this.host
      .setMode(live.id, restore.optionId, restore.value)
      .then(() => {
        if (due() && this.isBack(live, restore)) forget()
      })
      .catch((error: unknown) => {
        // Kept for the next turn, which does not run in a mode wider than the user's.
        this.host.log(
          `Could not put back session ${live.id}'s mode after a Bot's turn: ${(error as Error).message}`,
        )
      })
  }

  /** Whether the mode `restore` tells of has to be put back: it was not changed since. */
  isReplaced(live: Live, restore: BotTurnRestore): boolean {
    return this.modesOver(live, restore).includes(restore.applied) || this.goesWider(live, restore)
  }

  /** Whether the agent is in the owner's mode again, and stays in it. */
  isBack(live: Live, restore: BotTurnRestore): boolean {
    const modes = this.modesOver(live, restore)
    return modes.length > 0 && modes.every((mode) => mode === restore.value)
  }

  private goesWider(live: Live, restore: BotTurnRestore): boolean {
    const { agentId } = live.record
    return this.modesOver(live, restore).some((mode) => isWiderMode(agentId, mode, restore.value))
  }

  /** The owner's own message comes next; the answer is why it must not go out. */
  private async comeBack(live: Live): Promise<HostError | null> {
    if (await this.putBack(live)) return null
    return new HostError('restricted', t('session.ownModeNotBack'))
  }

  /**
   * Has the agent work in the owner's own mode again, which an earlier turn replaced; false while
   * it goes further than that.
   */
  private async putBack(live: Live): Promise<boolean> {
    const { record } = live
    const restore = record.botTurnRestore
    if (!restore) return true
    const due = this.isReplaced(live, restore)
    if (due) {
      try {
        await this.host.setMode(live.id, restore.optionId, restore.value)
      } catch (error) {
        this.host.log(
          `Could not put back session ${live.id}'s own mode: ${(error as Error).message}`,
        )
      }
    }
    // One the agent did not take is put back before the next turn.
    if (record.botTurnRestore === restore && (!due || this.isBack(live, restore))) {
      this.host.showNextMode(live, restore.optionId, null)
      this.keep(live, null)
    }
    return !this.goesWider(live, restore)
  }

  /** A thread setting alone does not confirm what a running turn can do. */
  async holdTurn(live: Live, check = new AbortController()): Promise<boolean> {
    const { turn, connection } = live
    if (!turn?.promptDispatched || turn.ended || !connection?.holdTurn) return false
    const timer = setTimeout(() => check.abort(), 2500)
    try {
      const held = connection.holdTurn(live.record.acpSessionId, check.signal)
      return (
        (await raceAbort(held, check.signal)) &&
        live.turn === turn &&
        !turn.ended &&
        live.connection === connection
      )
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /** Block steers before changing the mode. Check the running turn outside the config queue. */
  async applyLate(
    live: Live,
    change: () => Promise<HostError | null | void> = () => this.apply(live),
  ): Promise<void> {
    const { turn, outsideTurn, connection } = live
    if (!turn?.promptDispatched || turn.ended || !connection?.holdTurn) {
      if ((await change()) && outsideTurn) this.goesOnWider(live, outsideTurn)
      return
    }
    const check = new AbortController()
    this.checking.get(turn)?.abort()
    this.checking.set(turn, check)
    const current = () =>
      live.turn === turn &&
      !turn.ended &&
      live.outsideTurn === outsideTurn &&
      this.checking.get(turn) === check
    try {
      const refused = await change()
      if (!current() || !turn.promptDispatched || this.unheld.has(turn)) return
      if (!refused && live.connection === connection && (await this.holdTurn(live, check))) return
      if (!current()) return
      this.goesOnWider(live, outsideTurn)
      this.unheld.add(turn)
    } finally {
      if (this.checking.get(turn) === check) this.checking.delete(turn)
    }
  }

  private refusal(): HostError {
    return new HostError('restricted', t('session.levelNotHeld'), { reason: 'no_mode' })
  }
}
