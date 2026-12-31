import { harnessOf, type AgentId } from '@shared/agents'
import type {
  HostBridgeAnswer,
  HostBridgeCall,
  RemoteSessionInspect,
  RemoteStepCeiling,
} from '@shared/host-dispatch'
import {
  explicitTaskPermission,
  isRankedHarness,
  narrowTaskPermissionPolicy,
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
import { effectiveWorkflowPin, type RoundRecord, type TaskRecord } from './model'
import { remoteSessionKey, remoteStepSettings } from './remote'
import { verifyRemoteStopOwnership } from './remote-stops'

function overrideOf(task: TaskRecord, pins: Record<string, StepPick>, stepId: string) {
  const pin = task.pins[stepId]?.permissionMode
  return pin !== undefined
    ? pin
    : (effectiveWorkflowPin(task, pins, stepId)?.permissionMode ?? null)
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
  private readonly checked = new WeakSet<RoundRecord>()
  private readonly checking = new WeakMap<
    RoundRecord,
    { key: string; read: Promise<HostBridgeAnswer> }
  >()
  private readonly lowering = new WeakMap<RoundRecord, Promise<void>>()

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
    const pins = this.deps.library.pins(task.workflowId)
    const override = overrideOf(task, pins, stepId)
    // A pin replaces the task grant, but the remote step's own cap still applies.
    const grant = override ? explicitTaskPermission({ permissionMode: override }) : task.permission
    const policy = stepPermissionOf(task, stepId, null, grant)
    // Back to Auto changes the assignment. An ignored pin can only restrict access.
    const previous = task.ignoredWorkflowPins?.includes(stepId) && pins[stepId]?.permissionMode
    return previous ? narrowTaskPermissionPolicy(policy, { level: previous }) : policy
  }

  /** Pre-ceiling records have the original pick but no creation grant. Read
   * the pins once, before they can be cleared or replaced. A later round on
   * the same session did not create it and cannot prove a narrower grant. */
  restoreRemoteGrants(task: TaskRecord): boolean {
    const grants = new Map<string, RoundRecord>()
    let pins: Record<string, StepPick> | undefined
    let changed = false
    for (const round of task.rounds) {
      const { hostId, sessionId, by, stepId } = round
      if (!hostId || !by || !isRankedHarness(harnessOf(by.agentId))) continue
      if (
        !sessionId &&
        !round.launch &&
        !task.waiting.some((w) => w.stepId === stepId && w.launch?.hostId === hostId)
      )
        continue
      const key = sessionId ? remoteSessionKey(hostId, sessionId) : null
      if (!round.remoteGrant) {
        pins ??= this.deps.library.pins(task.workflowId)
        const pinned = overrideOf(task, pins, stepId)
        // Older hosts sent the explicit pin itself as the creation permission.
        const previous = key ? grants.get(key) : undefined
        if (previous) {
          round.remoteGrant = previous.remoteGrant
          round.legacyLevel = previous.legacyLevel
        } else if (pinned && pinned === by.permissionMode) {
          const policy = stepPermissionOf(task, stepId, pinned)
          round.remoteGrant = remoteStepSettings(by, policy, null).permissionMode ?? pinned
        } else {
          round.remoteGrant = 'full-access'
          // An unpinned 0.2.17 step following the task has not been lowered
          // merely because we had to assume the widest possible grant.
          if (!pinned && !by.permissionMode) {
            const policy = stepPermissionOf(task, stepId, null)
            round.legacyLevel = remoteStepSettings(by, policy, null).permissionMode ?? undefined
          }
        }
        changed = true
      }
      if (key) grants.set(key, round)
    }
    return changed
  }

  /** Share the first read until the lock admits each waiting input in arrival order.
   * Never hold the task lock across either remote call. */
  async sendAfterLegacyCheck(
    round: RoundRecord,
    hostId: string,
    sessionId: string,
    input: {
      locked(run: () => void): Promise<void>
      active(): boolean
      save(): void
      send(): Promise<HostBridgeAnswer> | undefined
    },
  ): Promise<HostBridgeAnswer | undefined> {
    let check = this.checking.get(round)
    if (!check && (!round.legacyLevel || this.checked.has(round))) return input.send()
    const key = remoteSessionKey(hostId, sessionId)
    if (check?.key !== key) {
      check = { key, read: this.call({ kind: 'inspect_session', hostId, sessionId }) }
      this.checking.set(round, check)
    }
    const answer = await check.read
    let result: Promise<HostBridgeAnswer> | HostBridgeAnswer | undefined
    await input.locked(() => {
      if (this.checking.get(round) === check) this.checking.delete(round)
      if (!input.active()) return
      if (!answer.ok) {
        result = answer
        return
      }
      const inspect = answer.data as RemoteSessionInspect | null
      if (inspect?.summary?.id !== sessionId) {
        result = { ok: false, code: 'failed', message: 'Could not verify the remote session.' }
        return
      }
      if (this.reconcileLegacyLevel(round, inspect)) input.save()
      result = input.send()
    })
    return result
  }

  /** A pre-upgrade task edit could leave the paired session wider than our estimate. */
  reconcileLegacyLevel(round: RoundRecord, inspect: RemoteSessionInspect): boolean {
    this.checked.add(round)
    const { by, legacyLevel } = round
    if (!legacyLevel || !by || !inspect.mode?.id || inspect.summary.agentId !== by.agentId)
      return false
    const harness = harnessOf(by.agentId)
    if (!isRankedHarness(harness)) return false
    const rank = permissionModeRank(harness, inspect.mode.id)
    if (rank === null || rank <= workflowPermissionRank(legacyLevel)) return false
    delete round.legacyLevel
    return true
  }

  /** Compare with the grant made to this session, even when a pin has since disappeared. */
  ceiling(task: TaskRecord, round: RoundRecord): RemoteStepCeiling | undefined {
    const { by, remoteGrant } = round
    if (!by || !remoteGrant || !isRankedHarness(harnessOf(by.agentId))) return
    const { permissionMode: level } = remoteStepSettings(by, this.remote(task, round.stepId), null)
    const before = round.legacyLevel ?? remoteGrant
    if (!level || workflowPermissionRank(level) >= workflowPermissionRank(before)) return
    return { level, agentId: by.agentId, starterId: task.from?.sessionId ?? task.id }
  }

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
      delete round.legacyLevel
      // Older records have no creation grant. Also cover a limit raised and then lowered.
      if (
        old &&
        (!round.remoteGrant ||
          workflowPermissionRank(round.remoteGrant) < workflowPermissionRank(old))
      ) {
        round.remoteGrant = old
      }
      if (
        sessionId &&
        (state === 'starting' || state === 'working' || state === 'picking') &&
        this.ceiling(task, round)
      )
        remote.push(round)
    }
    return { local, remote }
  }

  /** Best effort for work already in progress. Its reply never authorizes another message. */
  lower(task: TaskRecord, round: RoundRecord, inspected?: RemoteSessionInspect): Promise<void> {
    const previous = this.lowering.get(round)
    const change = (async () => {
      if (previous) await previous
      const { hostId, sessionId } = round
      if (!hostId || !sessionId || !this.ceiling(task, round)) return
      if (!inspected) {
        const answer = await this.call({ kind: 'inspect_session', hostId, sessionId })
        if (!answer.ok || !answer.data) return
        inspected = answer.data as RemoteSessionInspect
      }
      const ceiling = this.ceiling(task, round)
      if (
        !ceiling ||
        round.sessionId !== sessionId ||
        !inspected.stepCeiling ||
        inspected.summary.agentId !== ceiling.agentId ||
        !verifyRemoteStopOwnership(
          task,
          { sessionId },
          this.deps.remote?.selfHostId() ?? '',
          inspected,
        )
      )
        return
      await this.call({ kind: 'lower_step_mode', hostId, sessionId, ...ceiling })
    })().finally(() => {
      if (this.lowering.get(round) === change) this.lowering.delete(round)
    })
    this.lowering.set(round, change)
    return change
  }

  pending(round: RoundRecord) {
    return this.lowering.get(round)
  }
}
