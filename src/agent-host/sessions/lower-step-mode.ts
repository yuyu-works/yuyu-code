import { harnessOf, isFullAccessMode } from '@shared/agents'
import type { RemoteStepModeChange, RemoteStepModeResult } from '@shared/host-dispatch'
import {
  effectiveModeOf,
  explicitTaskPermission,
  isRankedHarness,
  isWorkflowPermissionMode,
  permissionModeRank,
  resolveWorkflowStepPermission,
  workflowPermissionRank,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import type { AgentId, ConfigOption } from '@shared/thread'
import type { SessionManager } from '../sessions'
import type { SessionRecord } from '../storage'
import { nextModeOf } from './bot-levels'
import type { Live } from './live'

function lowerMode(
  agentId: AgentId,
  config: readonly ConfigOption[],
  level: WorkflowPermissionMode,
  remote = false,
) {
  const harness = harnessOf(agentId)
  if (!isRankedHarness(harness)) return null
  const current = effectiveModeOf(agentId, config)
  // Codex keeps its sandbox when collaboration enters or leaves plan mode.
  if (!current || (current.planning && !remote)) return null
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

export function matchesStep(record: SessionRecord, change: RemoteStepModeChange): boolean {
  return (
    record.id === change.sessionId &&
    record.origin === 'user' &&
    !!change.starterId &&
    record.remoteStartedBy?.sessionId === change.starterId &&
    record.agentId === change.agentId &&
    isWorkflowPermissionMode(change.level) &&
    isRankedHarness(harnessOf(record.agentId))
  )
}

function remoteMode(change: RemoteStepModeChange, config: readonly ConfigOption[]) {
  const { agentId, level } = change
  const harness = harnessOf(agentId)
  const current = effectiveModeOf(agentId, config)
  if (!current || !isRankedHarness(harness)) return null
  const option = config.find((item) => item.id === current.optionId)
  if (!option?.pending) return lowerMode(agentId, config, level, true)
  // Do not replace a pending lower choice. Cancel a pending upgrade by keeping the
  // current value when it is already narrower than the requested level.
  const pending = permissionModeRank(harness, option.pending.value)
  if (pending === null || pending <= workflowPermissionRank(level)) return null
  if (typeof option.value !== 'string') return null
  const active = permissionModeRank(harness, option.value)
  if (active === null) return null
  return active <= workflowPermissionRank(level)
    ? { optionId: option.id, value: option.value }
    : lowerMode(agentId, config, level, true)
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
  if (mode?.optionId !== optionId || mode.value !== value) return false
  const next = nextModeOf(live)
  if (!next || next === value) return true
  const harness = harnessOf(change.agentId)
  if (!isRankedHarness(harness)) return false
  const pending = permissionModeRank(harness, next)
  const wanted = permissionModeRank(harness, mode.value)
  return pending !== null && wanted !== null && wanted < pending
}

/** Only a pre-existing, named mode can be incomparable. A bad readback never qualifies. */
export async function narrowRemoteStep(
  sessions: SessionManager,
  change: RemoteStepModeChange,
): Promise<{ record: SessionRecord; incomparable?: string } | null> {
  const { sessionId, agentId } = change
  const record = sessions.toolRecord(sessionId)
  const harness = harnessOf(agentId)
  if (!record || !matchesStep(record, change) || !isRankedHarness(harness)) return null
  const config = await sessions.toolConfig(record)
  const before = effectiveModeOf(agentId, config)
  const mode = remoteMode(change, config)
  if (mode) {
    await sessions.setConfigOption(sessionId, mode.optionId, mode.value, {
      remember: false,
      lowerStep: change,
    })
  }
  const after = sessions.toolRecord(sessionId)
  if (!after || !matchesStep(after, change)) return null
  const incomparable = before && permissionModeRank(harness, before.value) === null
  return { record: after, ...(incomparable ? { incomparable: before.value } : {}) }
}

/** Paired steps are user sessions. Confirm the actual mode, never the requested value. */
export async function lowerRemoteStepMode(
  sessions: SessionManager,
  change: RemoteStepModeChange,
): Promise<RemoteStepModeResult> {
  const after = await narrowRemoteStep(sessions, change)
  if (!after) return { mode: null }
  const current = effectiveModeOf(change.agentId, await sessions.toolConfig(after.record))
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
