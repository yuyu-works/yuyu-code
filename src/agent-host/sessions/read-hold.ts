// Limits on read-only work, including work requested from outside.

import { isHeldToRead, READ_HELD_AGENT_NAMES, readHoldOf } from '@shared/bot-read-agents'
import type { BotGrantLevel, BotSessionRef } from '@shared/bots'
import type { AgentId, FromSession } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { RoutineSessionStart } from '../routines/hooks'
import type { SessionManager } from '../sessions'
import type { SessionRecord } from '../storage'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'

/** A library check can start a process or use saved credentials. Check each session at call time. */
export function mcpReadHold(
  sessions: Pick<SessionManager, 'turnLevel' | 'toolPermission'>,
  deps: Pick<SessionManagerDeps, 'botChatCeiling' | 'botChatLevel'>,
  live: ReadonlyMap<string, Live>,
  isReadOnlyOrPlanMode: (id: string) => boolean,
): (record: SessionRecord) => boolean {
  return (record) => {
    const { id, bot } = record
    const current = live.get(id)
    if (
      isReadOnlyOrPlanMode(id) ||
      sessions.turnLevel(id) === 'read' ||
      current?.routineScope?.level === 'read' ||
      (current?.taskPermission ?? record.permissionPolicy)?.readOnly ||
      sessions.toolPermission(id)?.level === 'read'
    ) {
      return true
    }
    if (record.origin !== 'bot_main' || !bot) return false
    return (
      deps.botChatCeiling?.(bot.botId, id) === 'read' ||
      (!record.botModeChosen && deps.botChatLevel?.(bot.botId, id) === 'read')
    )
  }
}

/** Turns the work down; the text is for the owner, and `reason` tells what others may hear. */
export function readNotHeld(agentName: string): HostError {
  return new HostError(
    'restricted',
    t('session.readNotHeld', { agent: agentName, agents: READ_HELD_AGENT_NAMES }),
    { reason: 'no_mode' },
  )
}

/** Whether someone outside set a new work session off, also one another computer asks for. */
export function isOutsideWork(bot: BotSessionRef | undefined, from?: FromSession): boolean {
  const kind = bot?.sourceKind
  return from?.outside === true || kind === 'channel' || kind === 'webhook'
}

/** Names an agent as the owner knows it. */
interface AgentNames {
  name(agentId: AgentId): string
}

/** Fails when work from outside may only read and its agent cannot be held to that. */
export function assertReadHold(
  work: { agentId: AgentId; bot?: BotSessionRef; from?: FromSession },
  level: BotGrantLevel,
  agents: AgentNames,
): void {
  if (level !== 'read' || !isOutsideWork(work.bot, work.from)) return
  if (readHoldOf(work.agentId) === 'none') throw readNotHeld(agents.name(work.agentId))
}

function runNotHeld(agentName: string): HostError {
  return new HostError(
    'restricted',
    t('session.runNotHeld', { agent: agentName, agents: READ_HELD_AGENT_NAMES }),
    { reason: 'no_mode' },
  )
}

/** The same for a Routine's run that answers someone outside. */
export function assertRunHold(
  { agentId, routine }: Pick<RoutineSessionStart, 'agentId' | 'routine'>,
  agents: AgentNames,
): void {
  if (routine.outside === 'read' && readHoldOf(agentId) === 'none') {
    throw runNotHeld(agents.name(agentId))
  }
}

/** The same once the agent runs: the mode it was put in must be the one it reports. */
export function assertHeldToRead(live: Live, agents: AgentNames): void {
  const { record, first } = live
  if (record.routine?.outside === 'read') {
    if (isHeldToRead(record.agentId, live.thread.session.config)) return
    throw runNotHeld(agents.name(record.agentId))
  }
  if (record.origin !== 'bot_work' || record.botWorkPermission?.level !== 'read') return
  if (!isOutsideWork(record.bot, first?.from)) return
  if (!isHeldToRead(record.agentId, live.thread.session.config)) {
    throw readNotHeld(agents.name(record.agentId))
  }
}
