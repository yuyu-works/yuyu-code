// Follow-ups to a paired step cannot be queued in an older agent's unrestricted turn.
// Keep them with the round until the receiver admits them or confirms a safe handover.
import type { FromSession } from '@shared/thread'
import { randomUUID } from 'node:crypto'
import type {
  HostBridgeAnswer,
  HostBridgeCall,
  RemoteSessionInspect,
  RemoteStepReceipt,
} from '@shared/host-dispatch'
import type { RoundRecord, TaskRecord } from './model'
import { launchUnanswered } from './remote-launch'
import { verifyRemoteStopOwnership, type RemoteStopManager } from './remote-stops'
import type { StepPermissions } from './step-permissions'

type Send = Extract<HostBridgeCall, { kind: 'send_session' }>
type StepSendResult = HostBridgeAnswer | 'busy' | 'replace' | 'wait'

interface MessageDeps {
  permissions: StepPermissions
  stops: RemoteStopManager
  self(): string
  call(call: HostBridgeCall, launch?: boolean): Promise<HostBridgeAnswer>
  active(task: TaskRecord, round: RoundRecord): boolean
  save(task: TaskRecord): Promise<void> | undefined
  from(task: TaskRecord): FromSession
  replace(task: TaskRecord, round: RoundRecord): Promise<void>
  reconcile(task: TaskRecord, round: RoundRecord): void
}

export class RemoteMessages {
  private readonly draining = new WeakSet<RoundRecord>()
  private readonly wake = new WeakSet<RoundRecord>()

  constructor(private readonly deps: MessageDeps) {}

  async receipt(
    hostId: string,
    sessionId: string | null,
    requestId: string,
  ): Promise<RemoteStepReceipt> {
    const answer = await this.deps.call({ kind: 'step_receipt', hostId, sessionId, requestId })
    const result = answer.ok ? (answer.data as RemoteStepReceipt | null) : null
    if (result?.status === 'missing') return result
    if (
      result?.status === 'accepted' &&
      result.sessionId &&
      (sessionId === null || result.sessionId === sessionId)
    )
      return result
    return { status: 'unknown' }
  }

  /** A feature bit is necessary, but only the receiver can check the actual turn. */
  async send(
    task: TaskRecord,
    round: RoundRecord,
    call: Send,
    inspected: RemoteSessionInspect,
    launch = false,
  ): Promise<StepSendResult> {
    const stepCeiling = this.deps.permissions.ceiling(task, round)
    if (!stepCeiling) return this.deps.call(call, launch)
    if (
      !inspected.stepCeiling ||
      inspected.summary.agentId !== stepCeiling.agentId ||
      !verifyRemoteStopOwnership(task, call, this.deps.self(), inspected)
    )
      return 'replace'
    const answer = await this.deps.call({ ...call, stepCeiling }, launch)
    if (!answer.ok) return answer
    const result = (answer.data as { delivered?: string } | null)?.delivered
    if (result === 'step_rejected') return 'replace'
    if (result === 'step_busy') return 'busy'
    return result === 'sent' ? answer : 'wait'
  }

  enqueue(task: TaskRecord, round: RoundRecord, text: string, note: boolean): void {
    const messages = (round.remoteMessages ??= [])
    messages.push({ text, ...(note ? { note: true } : {}) })
    void this.deps.save(task)
    if (round.state !== 'starting') void this.flush(task, round)
  }

  /** A session update can arrive before the refusal or acceptance of the current message. */
  async flush(task: TaskRecord, round: RoundRecord): Promise<void> {
    if (this.draining.has(round)) {
      this.wake.add(round)
      return
    }
    this.draining.add(round)
    try {
      await this.drain(task, round)
    } finally {
      this.draining.delete(round)
      if (this.wake.delete(round) && this.deps.active(task, round)) {
        this.deps.reconcile(task, round)
      }
    }
  }

  private async drain(task: TaskRecord, round: RoundRecord) {
    const { hostId, sessionId } = round
    if (!hostId || !sessionId) return
    const active = () =>
      this.deps.active(task, round) && round.sessionId === sessionId && round.hostId === hostId
    while (active() && round.remoteMessages?.length) {
      const message = round.remoteMessages[0]!
      let accepted = false
      if (message.requestId) {
        const receipt = await this.receipt(hostId, sessionId, message.requestId)
        if (!active() || receipt.status === 'unknown') return
        if (receipt.status === 'accepted') {
          accepted = true
          this.wake.add(round)
        } else {
          delete message.requestId
          if (receipt.rejected) message.rejected = true
        }
      }
      if (!accepted && !message.rejected) {
        const lowering = this.deps.permissions.pending(round)
        if (lowering) await lowering
        if (!active()) return
        const inspect = await this.deps.call({ kind: 'inspect_session', hostId, sessionId })
        if (!active() || !inspect.ok || !inspect.data) return
        const data = inspect.data as RemoteSessionInspect
        const requestId = (message.requestId = randomUUID())
        await this.deps.save(task)
        if (!active()) return
        const result = await this.send(
          task,
          round,
          {
            kind: 'send_session',
            hostId,
            sessionId,
            requestId,
            text: message.text,
            ...(task.outside || message.start ? { from: this.deps.from(task) } : {}),
          },
          data,
        )
        if (!active() || result === 'wait') return
        if (typeof result !== 'string' && !result.ok) {
          if (result.code === 'offline' && !launchUnanswered(result)) {
            delete message.requestId
            await this.deps.save(task)
          }
          return
        }
        delete message.requestId
        if (result === 'busy') {
          await this.deps.save(task)
          return
        }
        if (result === 'replace') message.rejected = true
      }
      if (message.rejected) {
        await this.deps.save(task)
        if (active() && (await this.deps.stops.stopForReplacement(task, round)) && active()) {
          await this.deps.replace(task, round)
        }
        return
      }
      round.remoteMessages.shift()
      if (!round.remoteMessages.length) delete round.remoteMessages
      await this.deps.save(task)
    }
  }
}
