import type { HarnessId } from '@shared/agents'
import {
  applyStepDefaultPermissionFallback,
  effectiveModeOf,
  FULL_ACCESS_RANK,
  needsStepDefaultPermissionFallback,
  resolveWorkflowStepPermission,
  workflowPermissionRank,
  type ModeRank,
  type TaskPermissionPolicy,
} from '@shared/permission-modes'
import { harnessOf, type ConfigOption } from '@shared/thread'
import { lostValues, lostValuesNotice } from '../config-notice'
import { HostError } from '../errors'
import { t } from '../i18n'
import { isRanked, modeRank, unrankedModeAllowed } from '../started-mode'
import type { Live } from './live'

function unrankedStepCap(harness: HarnessId, policy: TaskPermissionPolicy): ModeRank | null {
  if (policy.readOnly || policy.ceiling === 'ask') return 1
  if (harness !== 'kimi') return null
  // A workflow's Auto tier is narrower than Kimi's native auto and yolo modes.
  const level = workflowPermissionRank(policy.level ?? 'full-access')
  const limit = workflowPermissionRank(policy.ceiling ?? 'full-access')
  const cap = level < limit ? level : limit
  return cap < FULL_ACCESS_RANK ? cap : null
}

/** Apply a step cap even when the harness has no matching mode at startup. */
export function setStepStartMode(
  live: Live,
  policy: TaskPermissionPolicy | null,
  allowFullAccess: boolean,
  defaultPermission: () => TaskPermissionPolicy | null,
): void {
  const { agentId } = live.record
  const harness = harnessOf(agentId)
  const resolve = (input: TaskPermissionPolicy | null) =>
    resolveWorkflowStepPermission({ policy: input, targetAgentId: agentId, allowFullAccess })
  const given = resolve(policy)
  // A configured or remembered default can supply a missing mode, never widen the step cap.
  const effectivePermission =
    given.mode === null && needsStepDefaultPermissionFallback(policy, agentId)
      ? applyStepDefaultPermissionFallback(policy, defaultPermission())
      : policy
  live.taskPermission = effectivePermission ? { ...effectivePermission } : null
  if (effectivePermission) {
    live.record.permissionPolicy = { ...effectivePermission }
    if (isRanked(harness)) {
      const resolved = effectivePermission === policy ? given : resolve(effectivePermission)
      if (resolved.mode !== null) {
        const rank = modeRank(harness, resolved.mode.value) ?? 1
        live.startedMode = {
          starter: rank,
          wanted: resolved.mode.value,
          scope: 'same-scope',
          ceiling: rank,
        }
      } else {
        const ceilingRank =
          effectivePermission.readOnly === true
            ? 1
            : effectivePermission.ceiling !== undefined
              ? workflowPermissionRank(effectivePermission.ceiling)
              : null
        live.startedMode = {
          starter: ceilingRank,
          wanted: null,
          scope: 'cross-scope',
          ceiling: null,
        }
      }
      if (harness === 'pi' && resolved.fullAccess) {
        live.sessionAlwaysAllow = true
        live.record.sessionAlwaysAllow = true
      }
    } else {
      const unrankedCapRank = unrankedStepCap(harness, effectivePermission)
      live.startedMode =
        unrankedCapRank !== null
          ? {
              starter: unrankedCapRank,
              wanted: null,
              scope: 'cross-scope',
              ceiling: unrankedCapRank,
            }
          : null
    }
  } else {
    live.startedMode = { starter: null, wanted: null, scope: 'cross-scope', ceiling: null }
  }
}

/** Check the agent's reply before the first prompt, including a missing or pending mode. */
export function verifyStepStartMode(
  live: Live,
  initial: readonly ConfigOption[],
): ReturnType<typeof lostValuesNotice> {
  const { agentId, origin } = live.record
  const cap = live.startedMode?.ceiling ?? null
  if (origin !== 'task' || !live.taskPermission || cap === null || harnessOf(agentId) !== 'kimi') {
    return null
  }
  const current = live.thread.session.config
  const actual = effectiveModeOf(agentId, current)
  if (!actual || !unrankedModeAllowed(actual.value, cap, agentId)) {
    throw new HostError('restricted', t('session.startedModeFailed', { agent: agentId }))
  }
  const lowered = initial.filter(
    (option) =>
      option.category === 'mode' &&
      typeof option.value === 'string' &&
      !unrankedModeAllowed(option.value, cap, agentId),
  )
  return lostValuesNotice(lostValues(lowered, current), { subject: 'start' })
}
