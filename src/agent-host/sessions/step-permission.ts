import {
  applyStepDefaultPermissionFallback,
  needsStepDefaultPermissionFallback,
  resolveWorkflowStepPermission,
  unrankedStepCap,
  workflowPermissionRank,
  type TaskPermissionPolicy,
} from '@shared/permission-modes'
import { harnessOf } from '@shared/thread'
import { isRanked, modeRank } from '../started-mode'
import type { Live } from './live'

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
      const unrankedCapRank = unrankedStepCap(effectivePermission)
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
