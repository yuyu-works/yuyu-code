// Puts a Bot's session at another level for good: a chat whose level the owner sets or whose channel
// is on hold, and a work session whose work goes on at a lower level. What someone outside sends runs
// at its own level instead, turn by turn: see `outside-turns.ts`.

import { isFullAccessMode, type AgentId } from '@shared/agents'
import { botModeAllowedByCeiling, type WorkflowPermissionMode } from '@shared/permission-modes'
import { grantLevelOfScope, grantLevelRank } from '@shared/bot-grants'
import { readHoldOf } from '@shared/bot-read-agents'
import type { BotGrantLevel } from '@shared/bots'
import type { PermissionScope } from '@shared/routines'
import type { ConfigOption } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import { KeyedTurns } from '../project-duplicates'
import type { BotTurnRestore, SessionRecord } from '../storage'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'
import type { OutsideTurns } from './outside-turns'
import { isOutsideWork } from './read-hold'

/** What it needs of the session manager. */
export interface BotLevelsHost {
  readonly deps: SessionManagerDeps
  readonly live: Map<string, Live>
  readonly records: ReadonlyMap<string, SessionRecord>
  readonly outsideTurns: OutsideTurns
  recordOf(sessionId: string): SessionRecord
  revive(sessionId: string): Promise<Live>
  botChatLevelPlan(
    agentId: AgentId,
    level: BotGrantLevel,
  ): { scope: PermissionScope | null; mode: string | null }
  workflowPermissionOfBotLevel(level: BotGrantLevel): WorkflowPermissionMode
  /** What the session is being set to by now, until it is over; null when nothing is. */
  changing(live: Live): Promise<unknown> | null
  setConfigOptionInternal(
    sessionId: string,
    optionId: string,
    value: string,
    opts: { remember: boolean; fromBotLevel?: boolean },
  ): Promise<void>
  showNextMode(live: Live, optionId: string, mode: string | null): void
  save(live: Live): void
  persist(live: Live): void
  touch(sessionId: string): void
  pauseQueue(live: Live): void
  drainQueue(live: Live, chosen: boolean): void
  drainInterSessionSync(live: Live): boolean
}

function modeOptionOf(live: Live): ConfigOption | undefined {
  return live.thread.session.config.find(
    (candidate) => candidate.category === 'mode' && candidate.type === 'select',
  )
}

/** The mode the agent goes to by itself once it can, such as after its turn; null for none. */
export function nextModeOf(live: Live): string | null {
  return live.connection?.nextModeOf?.(live.record.acpSessionId) ?? null
}

/** The session's own mode, also while a turn at a lower level has another one set. */
export function ownModeOf(live: Live): string | null {
  const option = modeOptionOf(live)
  const restore = live.record.botTurnRestore
  if (restore && restore.optionId === option?.id) return restore.value
  const mode = nextModeOf(live) ?? option?.value
  return typeof mode === 'string' ? mode : null
}

/** What Kettu answers by itself in the session's own turns, also while someone else's runs. */
export function ownScopeOf(live: Live): PermissionScope | null {
  return live.outsideTurn ? live.outsideTurn.before : live.routineScope
}

export class BotLevels {
  /** The changes of a chat's level, one after another, so that the last one set holds. */
  private readonly changes = new KeyedTurns()
  /** The modes of a new level that the agent has yet to take. */
  private readonly arriving = new WeakSet<BotTurnRestore>()

  constructor(private readonly host: BotLevelsHost) {}

  /**
   * Puts one of a Bot's chats at another level while it lives: Kettu answers inside the new scope
   * from the next request on, and the agent's mode follows, so a closed chat never comes back in
   * a wider mode than its level.
   */
  setChatLevel(sessionId: string, level: BotGrantLevel): Promise<void> {
    const live = this.host.live.get(sessionId)
    if (live?.record.origin === 'bot_main') this.narrow(live, level)
    return this.changes.run(sessionId, () => this.changeChatLevel(sessionId, level))
  }

  /** The levels a chat was put at by now, until the last one is over; undefined for none. */
  pending(sessionId: string): Promise<void> | undefined {
    return this.changes.pending(sessionId)
  }

  /** Has Kettu answer no more than `level` lets it, before the agent's mode can follow. */
  private narrow(live: Live, level: BotGrantLevel): void {
    const { scope } = this.host.botChatLevelPlan(live.record.agentId, level)
    this.host.outsideTurns.narrow(live, scope)
  }

  private async changeChatLevel(sessionId: string, level: BotGrantLevel): Promise<void> {
    for (;;) {
      const live = this.host.live.get(sessionId)
      const record = live?.record ?? this.host.records.get(sessionId)
      if (!record || record.origin !== 'bot_main') return
      const { scope, mode } = this.host.botChatLevelPlan(record.agentId, level)
      if (!live && mode === null) return
      // Nothing may come between the last look and the change: what is on its way, such as a mode
      // that comes back after a turn, would go over it.
      const next = live ? this.host.changing(live) : this.host.revive(sessionId)
      if (live && !next) return this.takeChatLevel(live, scope, mode)
      await next
    }
  }

  private async takeChatLevel(
    live: Live,
    scope: PermissionScope | null,
    wanted: string | null,
  ): Promise<void> {
    const { record } = live
    if (this.host.outsideTurns.keepOwn(live, scope, wanted)) {
      return this.host.outsideTurns.lower(live)
    }
    live.routineScope = scope
    live.routineMode = null
    live.startedMode = null
    const option = modeOptionOf(live)
    if (wanted === null || typeof option?.value !== 'string') return
    const lent = record.botTurnRestore?.optionId === option.id
    if (option.value !== wanted || (nextModeOf(live) ?? wanted) !== wanted) {
      if (!option.choices?.some((choice) => choice.value === wanted)) return
      // Until the agent takes it, this is what comes back before a turn, not the mode from before.
      const next = { optionId: option.id, value: wanted, applied: option.value }
      record.botTurnRestore = next
      this.arriving.add(next)
      this.host.persist(live)
      try {
        await this.host.setConfigOptionInternal(live.id, option.id, wanted, {
          remember: false,
          fromBotLevel: true,
        })
      } catch (error) {
        // The chat stays as it was, unless it was in a mode that was not its own.
        if (!lent && record.botTurnRestore === next) {
          delete record.botTurnRestore
          this.host.persist(live)
        }
        throw error
      } finally {
        this.arriving.delete(next)
      }
      // One the agent did not take after all is tried again before the next turn.
      if (record.botTurnRestore !== next || modeOptionOf(live)?.value !== wanted) return
    } else if (!lent) return
    delete record.botTurnRestore
    this.host.showNextMode(live, option.id, null)
    this.host.persist(live)
  }

  /** Whether a group's chat itself goes further than its channel lets it now, in mode or scope. */
  isChatAboveCeiling(live: Live): boolean {
    const { record } = live
    if (record.origin !== 'bot_main' || record.bot?.sourceKind !== 'channel') return false
    const { botId } = record.bot
    const ceiling = this.host.deps.botChatCeiling?.(botId, live.id) ?? 'read'
    if (ceiling === 'full') return false
    const own = ownScopeOf(live)
    const scope = own && grantLevelOfScope(own.level)
    if (scope && grantLevelRank(scope) > grantLevelRank(ceiling)) return true
    const option = modeOptionOf(live)
    // A new level's mode is not the chat's before the agent took it, as it may refuse to.
    const arriving = record.botTurnRestore && this.arriving.has(record.botTurnRestore)
    const mode = arriving ? record.botTurnRestore!.applied : ownModeOf(live)
    if (mode === null || botModeAllowedByCeiling(record.agentId, mode, ceiling)) {
      return false
    }
    // An agent without a mode for the level runs in its usual one, but never with full access.
    if (!botModeAllowedByCeiling(record.agentId, mode, 'commands')) return true
    const level = this.host.deps.botChatLevel?.(botId, live.id) ?? 'read'
    const { mode: wanted } = this.host.botChatLevelPlan(record.agentId, level)
    return wanted !== mode && option?.choices?.some((choice) => choice.value === wanted) === true
  }

  /**
   * Puts a group's chat that goes further than its channel lets it now back at its level, such as
   * one that was busy or archived when the channel was lowered. Fails when it cannot be.
   */
  async capChat(sessionId: string): Promise<void> {
    const live = this.host.live.get(sessionId)
    if (!live?.record.bot || !this.isChatAboveCeiling(live)) return
    const level = this.host.deps.botChatLevel?.(live.record.bot.botId, sessionId) ?? 'read'
    await this.setChatLevel(sessionId, level)
    const now = this.host.live.get(sessionId)
    if (now && this.isChatAboveCeiling(now)) {
      throw new HostError('forbidden', t('bot.channel.levelAboveCeiling'))
    }
  }

  /** Lowers a group's chat, then runs what waits in it; its queue is paused when it cannot be. */
  async capChatThenDrain(live: Live, chosen: boolean): Promise<void> {
    try {
      await this.capChat(live.id)
    } catch (error) {
      this.logUncappedChat(live, error)
      if (this.host.live.get(live.id) !== live) return
      this.host.pauseQueue(live)
      this.host.persist(live)
      this.host.touch(live.id)
      return
    }
    if (this.host.live.get(live.id) === live) this.host.drainQueue(live, chosen)
  }

  /** The same for what other sessions sent it, which keeps waiting when it cannot be lowered. */
  async capChatThenDeliver(live: Live): Promise<void> {
    live.deliveringInterSession = true
    try {
      await this.capChat(live.id)
    } catch (error) {
      this.logUncappedChat(live, error)
      return
    } finally {
      live.deliveringInterSession = false
    }
    if (this.host.live.get(live.id) === live) this.host.drainInterSessionSync(live)
  }

  private logUncappedChat(live: Live, error: unknown): void {
    this.host.deps.diagnostics.log(
      'warn',
      `Could not lower the chat ${live.id} to its channel's level: ${(error as Error).message}`,
    )
  }

  /**
   * Lowers a Bot's work session for good, before the work goes on in it at `level`. False when its
   * agent has no mode narrow enough. A narrower mode stays as it is, and one the user chose is not
   * given a scope to answer in: what it asks about still goes to the user. A narrower scope stays.
   */
  async lowerWork(sessionId: string, level: BotGrantLevel): Promise<boolean> {
    if (this.host.recordOf(sessionId).origin !== 'bot_work') return false
    let live = await this.host.revive(sessionId)
    // Its work may still run, and the agent takes a while to follow.
    this.narrow(live, level)
    for (let next = this.host.changing(live); next; next = this.host.changing(live)) {
      await next
      live = await this.host.revive(sessionId)
    }
    const { record } = live
    const { scope, mode: wanted } = this.host.botChatLevelPlan(record.agentId, level)
    const option = modeOptionOf(live)
    const own = ownModeOf(live)
    if (typeof option?.value !== 'string' || own === null) return false
    // Explicit full-access elevation after `switch_session_agent` already switched the live mode
    // to full access: clear the stale read-only scope gate and persisted `requestedMode`.
    if (level === 'full' && isFullAccessMode(option.value, record.agentId)) {
      if (live.outsideTurn) live.outsideTurn.before = null
      else live.routineScope = null
      live.routineMode = null
      live.startedMode = null
      delete record.botTurnRestore
      delete record.botWorkScope
      record.permissionPolicy = { source: 'explicit', level: 'full-access' }
      record.botWorkPermission = { level: 'full' }
      if (live.saved) this.host.save(live)
      this.host.touch(sessionId)
      return true
    }
    const allows = (mode: string) => botModeAllowedByCeiling(record.agentId, mode, level)
    const within = allows(own)
    if (!within && ![option.value, nextModeOf(live) ?? option.value].every(allows)) {
      if (wanted === null || !option.choices?.some((choice) => choice.value === wanted)) {
        return false
      }
      await this.host.outsideTurns.applyLate(live, () =>
        this.host.setConfigOptionInternal(sessionId, option.id, wanted, {
          remember: false,
          fromBotLevel: true,
        }),
      )
    }
    const held = ownScopeOf(live)
    const narrower =
      held !== null && grantLevelRank(grantLevelOfScope(held.level)) <= grantLevelRank(level)
    const chosen = within && record.botModeChosen === true
    const kept = narrower ? held : chosen && held === null ? null : scope
    if (live.outsideTurn) live.outsideTurn.before = kept
    else live.routineScope = kept
    live.routineMode = null
    live.startedMode = null
    live.sessionAlwaysAllow = false
    delete record.sessionAlwaysAllow
    if (!chosen) delete record.botModeChosen
    if (!within) delete record.botTurnRestore
    record.permissionPolicy = {
      source: 'explicit',
      level: this.host.workflowPermissionOfBotLevel(level),
    }
    record.botWorkPermission = { ...record.botWorkPermission, level }
    if (live.saved) this.host.save(live)
    this.host.touch(sessionId)
    // As narrow as it goes, yet not held to it for someone outside.
    return level !== 'read' || !isOutsideWork(record.bot) || readHoldOf(record.agentId) !== 'none'
  }
}
