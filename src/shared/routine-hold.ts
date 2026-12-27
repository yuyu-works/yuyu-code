// How far a Routine goes when the turn that made, changed or ran it was not the owner's own: it
// keeps where that turn came from and the level it had, and its runs go no further.

import { harnessOf } from './agents'
import {
  capBotRoutinePermissionMode,
  grantLevelOfScope,
  grantLevelOfWorkflowPermission,
  minGrantLevel,
  requestedModeGrantLevel,
  scopeLevelOf,
} from './bot-grants'
import { isBotGrantLevel, type BotGrantLevel } from './bots'
import { isRankedHarness, isReadOnlyModeValue } from './permission-modes'
import type { PermissionScope, Routine, RoutineHold, RoutineView } from './routines'
import { isConfigValue, type PendingPermission, type SessionView } from './thread'

/** What a pending approval can say about this run. Never use it to decide the request. */
export function routineApprovalContext(
  routine: RoutineView | undefined,
  session: SessionView | undefined,
  permission: PendingPermission,
): PermissionScope['level'] | 'no-full-access-mode' | null {
  if (!routine || !session?.routine) return null
  if (session.routine.outside || routineHoldOf(routine)) return null
  if (permission.plan || permission.questions || permission.elicitation) return null
  if (permission.mustAsk || permission.autoReview || permission.reason) return null

  // The routine can be edited while its run is waiting. The session has no copy of that preset.
  const run = routine.activeRun
  if (
    !run ||
    routine.id !== session.routine.routineId ||
    run.id !== session.routine.runId ||
    run.sessionId !== session.id ||
    run.startedAt == null ||
    routine.updatedAt == null ||
    routine.updatedAt > run.startedAt
  ) {
    return null
  }
  const full = routine.botId ? routine.botFullAccess : routine.permissionMode === 'full-access'
  if (!full) {
    // A standalone preset replaces the saved scope even when the agent still asks.
    if (!routine.botId && routine.permissionMode != null) return null
    return routine.scope?.level ?? null
  }
  if (permission.risk === 'destructive' || permission.risk === 'risky' || permission.risky)
    return null

  // Bot grants and host restrictions on ranked agents can also remove a Full access choice.
  const { agentId, config } = session
  if (routine.botId || session.bot || !agentId || agentId !== routine.agentId) return null
  if (isRankedHarness(harnessOf(agentId))) return null
  const [mode, another] = config?.filter((option) => option.category === 'mode') ?? []
  if (
    !mode ||
    another ||
    mode.type !== 'select' ||
    mode.pending ||
    typeof mode.value !== 'string' ||
    mode.value === 'plan' ||
    isReadOnlyModeValue(mode.value) ||
    !isConfigValue(mode, mode.value)
  ) {
    return null
  }
  // The host also recognizes "bypass" on unranked agents (isUnrankedFullAccessMode).
  const offered = mode.choices?.some(
    ({ value }) =>
      requestedModeGrantLevel(agentId, value) === 'full' ||
      (typeof value === 'string' && value.trim().toLowerCase() === 'bypass'),
  )
  return offered === false ? 'no-full-access-mode' : null
}

/**
 * What a Routine marked before the level was kept has: it came through a channel, perhaps from the
 * owner's own private chat, and goes as far as it is set to.
 */
export const MARK_ONLY: RoutineHold = { outside: false, level: 'full' }

export function isRoutineHold(value: unknown): value is RoutineHold {
  if (typeof value !== 'object' || value === null) return false
  const { outside, level } = value as Record<string, unknown>
  return typeof outside === 'boolean' && isBotGrantLevel(level)
}

/** The Routine's hold; null for the owner's own. */
export function routineHoldOf(
  routine: Pick<Routine, 'hold' | 'startedOutside'>,
): RoutineHold | null {
  return routine.hold ?? (routine.startedOutside ? MARK_ONLY : null)
}

/** Whether there is anything to say of the hold: it limits the runs, or someone outside asked. */
export function isHeldBack(hold: RoutineHold): boolean {
  return hold.outside || hold.level !== 'full'
}

/** Both holds together: the lower level, and from outside when either is. */
export function joinedHold(a: RoutineHold | null, b: RoutineHold | null): RoutineHold | null {
  if (!a || !b) return a ?? b
  return { outside: a.outside || b.outside, level: minGrantLevel(a.level, b.level) }
}

/** `routine` with `hold` in place of the one it had. */
export function withHold(routine: Routine, hold: RoutineHold | null): Routine {
  const next = { ...routine }
  delete next.hold
  delete next.startedOutside
  return hold ? { ...next, hold, startedOutside: true } : next
}

type RunPermissions = Pick<Routine, 'scope' | 'permissionMode'>

/** How far a run goes by what the Routine is set to. */
export function runLevelOf({ scope, permissionMode }: RunPermissions): BotGrantLevel {
  return permissionMode
    ? grantLevelOfWorkflowPermission(permissionMode)
    : grantLevelOfScope(scope.level)
}

/** The Routine as it runs under `hold`: set to no more than its level. */
export function heldRoutine(own: Routine, hold: RoutineHold | null): Routine {
  const routine = withHold(own, hold)
  if (!hold) return routine
  if (hold.outside || hold.level !== 'full') delete routine.botFullAccess
  if (hold.level === 'full') return routine
  const { scope, permissionMode } = routine
  const level = minGrantLevel(hold.level, grantLevelOfScope(scope.level))
  return {
    ...routine,
    scope: { ...scope, level: scopeLevelOf(level === 'full' ? 'commands' : level) },
    ...(permissionMode
      ? { permissionMode: capBotRoutinePermissionMode(permissionMode, hold.level) }
      : {}),
  }
}

/** What a hold that this version cannot read counts as: the lowest level, and from outside. */
const UNREAD_HOLD: RoutineHold = { outside: true, level: 'read' }

/**
 * The hold of a Routine that arrives from another computer: `sent` as that one has it, null for
 * the owner's own. An older Kettu leaves it out, which says nothing of it: `held`, the Routine as
 * it is here, keeps what it has, and a new one gets none. One that is there and cannot be read, as
 * from a newer Kettu, does say that there is a limit, so it is never taken for none.
 */
export function syncedHold(sent: unknown, held?: Routine): RoutineHold | null {
  if (sent === null) return null
  const own = held ? routineHoldOf(held) : null
  if (sent === undefined) return own
  return joinedHold(own, isRoutineHold(sent) ? sent : UNREAD_HOLD)
}
