import { harnessOf } from '@shared/agents'
import {
  effectiveModeOf,
  isRankedHarness,
  permissionModeRank,
  resolveWorkflowStepPermission,
  workflowPermissionRank,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import type { SessionManager } from '../sessions'

/** Apply a task inspector downgrade through the same picker as a manual session change. */
export async function lowerStepMode(
  sessions: SessionManager,
  id: string,
  level: WorkflowPermissionMode,
): Promise<void> {
  const record = sessions.toolRecord(id)
  if (record?.origin !== 'task') return
  const { agentId } = record
  const harness = harnessOf(agentId)
  if (!isRankedHarness(harness)) return
  const config = await sessions.toolConfig(record)
  const current = effectiveModeOf(agentId, config)
  if (!current || current.planning) return
  const rank = permissionModeRank(harness, current.value)
  if (rank === null || rank <= workflowPermissionRank(level)) return
  const { mode } = resolveWorkflowStepPermission({
    policy: { source: 'explicit', level },
    targetAgentId: agentId,
    targetConfig: config,
  })
  if (!mode) throw new Error(`No matching ${level} mode for ${agentId}`)
  await sessions.setConfigOption(id, mode.optionId, mode.value, { remember: false })
}
