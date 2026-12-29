import { harnessOf, isFullAccessMode } from '@shared/agents'
import type { RemoteStepModeChange, RemoteStepModeResult } from '@shared/host-dispatch'
import {
  effectiveModeOf,
  explicitTaskPermission,
  isRankedHarness,
  permissionModeRank,
  resolveWorkflowStepPermission,
  workflowPermissionRank,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import type { AgentId, ConfigOption } from '@shared/thread'
import type { SessionManager } from '../sessions'
import type { SessionRecord } from '../storage'
import type { Live } from './live'

function lowerMode(
  agentId: AgentId,
  config: readonly ConfigOption[],
  level: WorkflowPermissionMode,
) {
  const harness = harnessOf(agentId)
  if (!isRankedHarness(harness)) return null
  const current = effectiveModeOf(agentId, config)
  if (!current || current.planning) return null
  const rank = permissionModeRank(harness, current.value)
  if (rank === null || rank <= workflowPermissionRank(level)) return null
  const { mode } = resolveWorkflowStepPermission({
    policy: { source: 'explicit', level },
    targetAgentId: agentId,
    targetConfig: config,
  })
  if (!mode) throw new Error(`No matching ${level} mode for ${agentId}`)
  return mode
}

/** Apply a task inspector downgrade through the same picker as a manual session change. */
export async function lowerStepMode(
  sessions: SessionManager,
  id: string,
  level: WorkflowPermissionMode,
): Promise<void> {
  const record = sessions.toolRecord(id)
  if (record?.origin !== 'task' || !isRankedHarness(harnessOf(record.agentId))) return
  const mode = lowerMode(record.agentId, await sessions.toolConfig(record), level)
  if (mode) await sessions.setConfigOption(id, mode.optionId, mode.value, { remember: false })
}

function matchesStep(record: SessionRecord, change: RemoteStepModeChange): boolean {
  return (
    record.origin === 'user' &&
    record.remoteStartedBy?.sessionId === change.starterId &&
    record.agentId === change.agentId &&
    isRankedHarness(harnessOf(record.agentId))
  )
}

function remoteMode(change: RemoteStepModeChange, config: readonly ConfigOption[]) {
  const { agentId, level } = change
  const mode = lowerMode(agentId, config, level)
  const harness = harnessOf(agentId)
  if (!mode || !isRankedHarness(harness)) return null
  const option = config.find((item) => item.id === mode.optionId)
  if (!option?.pending) return mode
  // Do not replace a pending lower choice. Cancel a pending upgrade by keeping the
  // current value when it is already narrower than the requested level.
  const pending = permissionModeRank(harness, option.pending.value)
  if (pending === null || pending <= workflowPermissionRank(level)) return null
  if (typeof option.value !== 'string') return null
  const active = permissionModeRank(harness, option.value)
  if (active === null) return null
  return active <= workflowPermissionRank(level) ? { ...mode, value: option.value } : mode
}

/** Recheck inside the config queue, after any earlier choice the user made. */
export function stillLowersStep(
  live: Live,
  change: RemoteStepModeChange,
  optionId: string,
  value: string | boolean,
): boolean {
  if (!matchesStep(live.record, change)) return false
  const mode = remoteMode(change, live.thread.session.config)
  return mode?.optionId === optionId && mode.value === value
}

/** Paired steps are user sessions. Confirm the actual mode, never the requested value. */
export async function lowerRemoteStepMode(
  sessions: SessionManager,
  change: RemoteStepModeChange,
): Promise<RemoteStepModeResult> {
  const { sessionId, agentId } = change
  const record = sessions.toolRecord(sessionId)
  if (!record || !matchesStep(record, change)) return { mode: null }
  const mode = remoteMode(change, await sessions.toolConfig(record))
  if (mode) {
    await sessions.setConfigOption(sessionId, mode.optionId, mode.value, {
      remember: false,
      lowerStep: change,
    })
  }
  const after = sessions.toolRecord(sessionId)
  if (!after || !matchesStep(after, change)) return { mode: null }
  const current = effectiveModeOf(agentId, await sessions.toolConfig(after))
  return { mode: current?.value ?? null, ...(current?.planning ? { planning: true } : {}) }
}

export function applyStepModeOverride(live: Live, mode: string): void {
  const updated = explicitTaskPermission({ agentId: live.record.agentId, mode })
  live.taskPermission = updated ? { ...updated } : null
  if (updated) live.record.permissionPolicy = { ...updated }
  else delete live.record.permissionPolicy
  if (harnessOf(live.record.agentId) === 'pi') {
    if (isFullAccessMode(mode, live.record.agentId)) {
      live.sessionAlwaysAllow = true
      live.record.sessionAlwaysAllow = true
    } else {
      live.sessionAlwaysAllow = false
      delete live.record.sessionAlwaysAllow
    }
  }
}
