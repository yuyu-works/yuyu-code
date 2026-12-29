import { harnessOf, type AgentId } from '@shared/agents'
import type {
  HostBridgeAnswer,
  HostBridgeCall,
  RemoteSessionInspect,
  RemoteStepModeResult,
} from '@shared/host-dispatch'
import {
  explicitTaskPermission,
  isRankedHarness,
  needsStepDefaultPermissionFallback,
  normalizeStepPermissionPolicy,
  permissionModeRank,
  resolveStepEffectivePermission,
  workflowPermissionRank,
  type TaskPermissionPolicy,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import { stepPermissionCapMode, type StepPick } from '@shared/workflow'
import type { TaskEngineDeps } from './engine'
import { stepOf } from './graph'
import type { RoundRecord, TaskRecord } from './model'
import { remoteStepSettings } from './remote'
import { verifyRemoteStopOwnership } from './remote-stops'

function overrideOf(task: TaskRecord, pins: Record<string, StepPick>, stepId: string) {
  const pin = task.pins[stepId]?.permissionMode
  return pin !== undefined ? pin : (pins[stepId]?.permissionMode ?? null)
}

function stepPermissionOf(
  task: TaskRecord,
  stepId: string,
  override: WorkflowPermissionMode | null,
  policy = task.permission ?? null,
  fallback: TaskPermissionPolicy | null = null,
) {
  const cap = stepOf(task.workflow, stepId)?.permission
  const stepCap = cap
    ? { level: stepPermissionCapMode(cap), ...(cap === 'read-only' ? { readOnly: true } : {}) }
    : null
  return resolveStepEffectivePermission(policy, override, fallback, stepCap)
}

export class StepPermissions {
  // A live confirmation covers its messages. On restart or send-back inspect the session again.
  private readonly confirmed = new WeakSet<RoundRecord>()
  private readonly pending = new WeakMap<RoundRecord, Promise<boolean>>()

  constructor(
    private readonly deps: Pick<
      TaskEngineDeps,
      'library' | 'defaultPermission' | 'sessions' | 'remote'
    >,
    private readonly call: (call: HostBridgeCall) => Promise<HostBridgeAnswer>,
  ) {}

  async local(task: TaskRecord, stepId: string, agentId: AgentId) {
    const override = overrideOf(task, this.deps.library.pins(task.workflowId), stepId)
    const policy = task.permission ?? null
    const fallback =
      override === null && needsStepDefaultPermissionFallback(policy, agentId)
        ? ((await this.deps.defaultPermission?.(agentId)) ?? null)
        : null
    return stepPermissionOf(task, stepId, override, policy, fallback)
  }

  remote(task: TaskRecord, stepId: string) {
    const override = overrideOf(task, this.deps.library.pins(task.workflowId), stepId)
    return stepPermissionOf(task, stepId, override)
  }

  /** Mark only sessions that could actually have been given a wider native mode. */
  update(task: TaskRecord, level: WorkflowPermissionMode | undefined) {
    const local: string[] = []
    const remote: RoundRecord[] = []
    if (!level) return { local, remote }
    const previous = normalizeStepPermissionPolicy(task.permission ?? null)
    task.permission = explicitTaskPermission({ permissionMode: level })
    if (
      !previous?.level ||
      workflowPermissionRank(previous.level) <= workflowPermissionRank(level)
    ) {
      return { local, remote }
    }
    const pins = this.deps.library.pins(task.workflowId)
    const seen = new Set<string>()
    for (const round of task.rounds.toReversed()) {
      const { stepId, sessionId, hostId, state, by } = round
      if (!hostId && !sessionId) continue
      // A step can return to its last session on each computer.
      const key = JSON.stringify([hostId ?? null, stepId])
      if (seen.has(key)) continue
      seen.add(key)
      if (overrideOf(task, pins, stepId)) continue
      if (!hostId) {
        if (state !== 'stopped' && sessionId && this.deps.sessions.has(sessionId))
          local.push(sessionId)
        continue
      }
      if (!by || !isRankedHarness(harnessOf(by.agentId))) continue
      const before = stepPermissionOf(task, stepId, null, previous)
      const old = remoteStepSettings(by, before, null).permissionMode
      const now = remoteStepSettings(by, stepPermissionOf(task, stepId, null), null).permissionMode
      if (!old || !now || workflowPermissionRank(old) <= workflowPermissionRank(now)) continue
      if (
        !round.remoteModeBefore ||
        workflowPermissionRank(round.remoteModeBefore) < workflowPermissionRank(old)
      ) {
        round.remoteModeBefore = old
      }
      this.confirmed.delete(round)
      if (sessionId && (state === 'working' || state === 'picking')) remote.push(round)
    }
    return { local, remote }
  }

  needsCheck(round: RoundRecord): boolean {
    return !!round.remoteModeBefore && !this.confirmed.has(round)
  }

  /** An update, a reconnect and a note can all be waiting for the same change. */
  async ensure(
    task: TaskRecord,
    round: RoundRecord,
    inspected?: RemoteSessionInspect,
  ): Promise<boolean> {
    if (inspected) this.confirmed.delete(round)
    while (this.needsCheck(round)) {
      let change = this.pending.get(round)
      if (!change) {
        change = this.lower(task, round, inspected).finally(() => this.pending.delete(round))
        this.pending.set(round, change)
      }
      if (!(await change)) return false
      inspected = undefined
    }
    return true
  }

  private async lower(task: TaskRecord, round: RoundRecord, inspected?: RemoteSessionInspect) {
    const { hostId, sessionId, by, remoteModeBefore } = round
    if (!hostId || !sessionId || !by || !remoteModeBefore) return false
    const { agentId } = by
    const harness = harnessOf(agentId)
    const currentLevel = () =>
      remoteStepSettings(by, this.remote(task, round.stepId), null).permissionMode
    const level = currentLevel()
    if (
      level &&
      isRankedHarness(harness) &&
      workflowPermissionRank(level) < workflowPermissionRank(remoteModeBefore)
    ) {
      if (!inspected) {
        const answer = await this.call({ kind: 'inspect_session', hostId, sessionId })
        if (!answer.ok || !answer.data) return false
        inspected = answer.data as RemoteSessionInspect
      }
      if (currentLevel() !== level) return true
      const mode = inspected.mode?.id
      const rank = mode ? permissionModeRank(harness, mode) : null
      // A named but unranked choice is incomparable. A missing reading proves nothing.
      const target = workflowPermissionRank(level)
      const pending = inspected.pendingMode
        ? permissionModeRank(harness, inspected.pendingMode)
        : null
      if (!mode || (rank !== null && Math.max(rank, pending ?? rank) > target)) {
        const self = this.deps.remote?.selfHostId() ?? ''
        if (!verifyRemoteStopOwnership(task, { sessionId }, self, inspected)) return false
        if (inspected.summary.agentId && inspected.summary.agentId !== agentId) return false
        const answer = await this.call({
          kind: 'lower_step_mode',
          hostId,
          sessionId,
          starterId: task.from?.sessionId ?? task.id,
          agentId,
          level,
        })
        if (!answer.ok) return false
        const actual = answer.data as RemoteStepModeResult | null
        if (typeof actual?.mode !== 'string') return false
        const confirmed = permissionModeRank(harness, actual.mode)
        if (confirmed === null || (confirmed > target && actual.planning !== true)) return false
      }
    }
    if (round.sessionId !== sessionId) return false
    // A second downgrade during the call must be checked against a fresh reading.
    if (currentLevel() === level) this.confirmed.add(round)
    return true
  }
}
