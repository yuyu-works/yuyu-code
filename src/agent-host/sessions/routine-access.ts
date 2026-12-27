// Rebuild a run's permissions from its current Routine and target, never from the last mode.

import path from 'node:path'
import { harnessOf } from '@shared/agents'
import { grantLevelOfScope, minGrantLevel, scopeLevelOf } from '@shared/bot-grants'
import { resolveWorkflowStepPermission, type TaskPermissionPolicy } from '@shared/permission-modes'
import { heldRoutine, joinedHold, routineHoldOf } from '@shared/routine-hold'
import { allowsBotFullAccess, askingModeForScope, type PermissionScope } from '@shared/routines'
import type { ConfigOption } from '@shared/thread'
import { samePath } from '../paths'
import type { SessionRecord } from '../storage'
import { fullAccessHolds } from '../turn-origin'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'

interface RunAccess {
  scope: PermissionScope | null
  policy: TaskPermissionPolicy | null
  mode: string | null
  roots: readonly string[]
}

export function managedRun(record: SessionRecord): boolean {
  return record.origin === 'routine' && record.routineRunHold !== undefined
}

export async function routineAccess(
  deps: SessionManagerDeps,
  record: SessionRecord,
  config: readonly ConfigOption[],
  allowsFull: () => boolean,
): Promise<RunAccess> {
  const { agentId, routine, bot, projectPath, routineRunHold } = record
  const denied: RunAccess = {
    scope: null,
    policy: null,
    roots: [],
    mode: askingModeForScope(agentId, 'read'),
  }
  if (!routine || routineRunHold === undefined) return denied
  const current = () => deps.routine?.current?.currentRunRoutine?.(routine.routineId, agentId)
  const stored = current()
  if (!stored || (stored.botId ?? null) !== (bot?.botId ?? null)) return denied
  const held = heldRoutine(stored, joinedHold(routineHoldOf(stored), routineRunHold))
  let scope = held.scope
  let permission = held.permissionMode
  if (bot) {
    const grant = await deps
      .botRoutineGrant?.(bot.botId, held.projectPath, projectPath)
      .catch(() => null)
    if (!grant || current() !== stored || !fullAccessHolds(record.received)) return denied
    const ceiling = allowsBotFullAccess(held) ? 'full' : grantLevelOfScope(scope.level)
    const level = minGrantLevel(grant, ceiling)
    permission = level === 'full' ? 'full-access' : null
    scope = { ...scope, level: level === 'full' ? 'commands' : scopeLevelOf(level) }
  } else {
    const folder =
      held.projectPath ??
      (deps.userDataPath && path.join(deps.userDataPath, 'scratch', `routine-${stored.id}`))
    if (!folder || !samePath(folder, projectPath, deps.platform)) return denied
  }
  const roots = bot ? [] : (held.readRoots ?? [])
  if (permission) {
    const policy: TaskPermissionPolicy = { source: 'explicit', level: permission }
    const resolved = resolveWorkflowStepPermission({
      policy,
      targetAgentId: agentId,
      targetConfig: config,
      allowFullAccess: allowsFull(),
    })
    if (resolved.mode && (permission !== 'full-access' || resolved.fullAccess)) {
      return { mode: resolved.mode.value, scope: null, policy, roots }
    }
    if (!bot) return denied
  }
  return { scope, policy: null, mode: askingModeForScope(agentId, scope.level), roots }
}

/** Increasing a grant never restarts or changes the level of an ongoing turn. */
export function runAccessReduced(live: Live, access: RunAccess): boolean {
  if (access.policy?.level === 'full-access') return false
  if (live.record.permissionPolicy?.level === 'full-access') return true
  const scope = live.routineScope
  if (!scope) return false
  if (!access.scope || (scope.web && !access.scope.web)) return true
  const level = grantLevelOfScope(scope.level)
  return minGrantLevel(level, grantLevelOfScope(access.scope.level)) !== level
}

export function restoreRunAccess(live: Live, access: RunAccess): void {
  live.routineReadRoots = access.roots
  live.routineScope = access.scope
  live.routineMode = access.policy ? null : access.mode
  live.startedMode = null
  live.taskPermission = access.policy
  if (access.policy) live.record.permissionPolicy = access.policy
  else delete live.record.permissionPolicy
  live.sessionAlwaysAllow =
    harnessOf(live.record.agentId) === 'pi' && access.policy?.level === 'full-access'
  if (live.sessionAlwaysAllow) live.record.sessionAlwaysAllow = true
  else delete live.record.sessionAlwaysAllow
}

export function runConfig(config: ConfigOption[], mode: string | null): ConfigOption[] {
  if (mode === null) return config
  return config.map((option) =>
    option.category === 'mode' && option.type === 'select'
      ? { ...option, value: mode, pending: undefined }
      : option,
  )
}
