import type { HarnessId } from '@shared/agents'
import {
  workflowPermissionRank,
  type TaskPermissionPolicy,
  type resolveWorkflowStepPermission,
} from '@shared/permission-modes'
import { isRanked, modeRank } from '../started-mode'
import type { Live } from './live'

/** Apply a step cap even when the harness has no matching mode at startup. */
export function setStepStartMode(
  live: Live,
  harness: HarnessId,
  effectivePermission: TaskPermissionPolicy | null,
  resolved: ReturnType<typeof resolveWorkflowStepPermission>,
): void {
  if (effectivePermission) {
    if (isRanked(harness)) {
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
          effectivePermission.readOnly || effectivePermission.mode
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
      const unrankedCapRank =
        effectivePermission.readOnly === true || effectivePermission.ceiling === 'ask' ? 1 : null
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
