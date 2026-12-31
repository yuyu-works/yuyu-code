// One run of a task on this computer, from the moment the server gave it to this computer until
// the server knows how it ended. The agent host runs it apart from everything else here; this side
// keeps the lease, makes the run wait whenever it is not known to be allowed to go on, and ends it
// when it is not. The server hears that it stopped only once all of it is gone.

import type { HostMethod, HostParams, HostResult } from '@shared/agent-host'
import { maskCommand } from '@shared/command-preview'
import { redactLogText } from '@shared/log/process-log'
import { commandText } from '@shared/team-tool-description'
import type {
  TeamIsolatedRunSnapshot,
  TeamRunHold,
  TeamStartRunParams,
  TeamToolConfirmationDecision,
} from '@shared/team-isolation'
import {
  TEAM_TASK_STOP_REASONS,
  type TeamTaskLocalStep,
  type TeamTaskResult,
  type TeamTaskRun,
  type TeamTaskRunPhase,
  type TeamTaskStopReason,
} from '@shared/teams'
import type { ActivationTableEntry } from '@shared/teams/payloads'
import { holdsWork } from '@shared/teams/task-copies'
import type { TeamHttpError, TeamHttpResult } from '../teams/http'
import { resourceKey, type TeamListVersions, type TeamRunContent } from '../teams/manager'
import type { AttemptClient } from './attempt-http'
import { fail, isUnanswered, type TeamTaskLog } from './failures'
import type { ServerLease } from './http'
import {
  LEASE_MS,
  LeaseKeeper,
  type GrantedLease,
  type LeaseAnswer,
  type LeaseClock,
  type Moment,
} from './lease'
import type { StoredRun, TaskStore } from './storage'

export const RUN_HOST_METHODS = [
  'providers.list',
  'teamIsolation.checkSupport',
  'teamIsolation.previewManifest',
  'teamIsolation.startRun',
  'teamIsolation.getRun',
  'teamIsolation.answerToolConfirmation',
  'teamIsolation.hold',
  'teamIsolation.revoke',
  'teamIsolation.inspectWorktree',
  'teamIsolation.openWorktree',
  'teamIsolation.cleanupWorktree',
  'teamIsolation.lockWorktree',
] as const satisfies readonly HostMethod[]
export type RunHostMethod = (typeof RUN_HOST_METHODS)[number]

/** This computer's agent host. A request that fails rejects with a `PortError`. */
export interface RunHost {
  request<M extends RunHostMethod>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}

export interface TaskRunOptions {
  stored: StoredRun
  store: Pick<TaskStore, 'writeRun'>
  client: AttemptClient
  host: RunHost
  leaseGen: number
  /** What the run loads, and the versions of the lists that said so. */
  loads: { resources: ActivationTableEntry[]; latest: TeamListVersions }
  /** Reads those lists again; null when they could not be read whole. */
  readContent(): Promise<TeamRunContent | null>
  canReportStop(): boolean
  changed(run: TeamTaskRun): void
  /** Nothing of the run is left on this computer. */
  gone(): void
  log: TeamTaskLog
  now(): number
  clock: LeaseClock
  wait(ms: number): Promise<void>
}

/** How a run ends. The first one counts. */
type End =
  /** The agent is done, or could not go on. */
  | { by: 'itself'; failed: boolean }
  /** The server has said so and waits to hear that it happened. */
  | { by: 'server'; reason: TeamTaskStopReason | null }
  | { by: 'computer'; reason: TeamTaskStopReason }

const READ_AGAIN_MS = 5_000
const MAX_BACKOFF_MS = 10_000

export class TaskRun {
  private keeper!: LeaseKeeper
  private snapshot: TeamIsolatedRunSnapshot | null = null
  private readonly descriptions = new Map<string, string>()
  private started = false
  private hostGone = false
  private emptiedLocally = false

  /** The versions of the lists that the server last named, and whether they are still to be read. */
  private named: string
  private doubtful = false
  private held: TeamRunHold = 'none'

  private told: 'running' | 'awaiting_approval' = 'running'
  private telling = false
  private reports = 0

  private ending: Promise<void> | null = null
  private readonly emptied = Promise.withResolvers<boolean>()
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly options: TaskRunOptions) {
    this.named = JSON.stringify(options.loads.latest)
  }

  get id(): string {
    return this.options.stored.attemptId
  }
  get view(): TeamTaskRun {
    const view = shownRun(this.options.stored, { lease: this.keeper.view, run: this.snapshot })
    // The host can disappear before even the first snapshot arrives.
    if (view.endedAt !== null && !this.emptiedLocally) view.processesMayRemain = true
    return view
  }
  /** Deleting a worktree requires confirmation that every process is gone. */
  get stopped(): boolean {
    return this.emptiedLocally
  }
  /** Resolves once the server knows how the run ended, or no longer takes it. */
  get settled(): Promise<void> {
    return this.ending ?? Promise.resolve()
  }

  /** `sent`: when the server was first asked, from which the lease counts. */
  begin(params: TeamStartRunParams, sent: Moment, lease: GrantedLease): void {
    const { clock } = this.options
    this.keeper = new LeaseKeeper({
      clock,
      sent,
      lease,
      renew: () => this.renew(),
      hold: () => this.hold(),
      end: (cause, reason) =>
        void this.end(
          cause === 'refused'
            ? { by: 'server', reason }
            : { by: 'computer', reason: 'lease_expired' },
        ),
      changed: () => {
        this.show()
        void this.report()
      },
    })
    this.show()
    void this.launch(params)
  }

  private async launch(params: TeamStartRunParams): Promise<void> {
    const { host, log, stored } = this.options
    try {
      stored.launched = true
      await this.save()
      if (this.ending) return
      const snapshot = await host.request('teamIsolation.startRun', { ...params, runId: this.id })
      this.started = true
      if (this.held !== 'none') this.sendHold()
      this.update(snapshot)
    } catch (error) {
      if (this.ending) return
      log.warn(`The run of task ${stored.taskId} did not start`, error)
      void this.end({ by: 'itself', failed: true })
    }
  }

  // -------------------------------------------------------------------------------------------
  // While it goes on
  // -------------------------------------------------------------------------------------------

  /** The run as the host has it now. */
  update(run: TeamIsolatedRunSnapshot): void {
    // The next snapshot drops answered requests. A new window still needs their descriptions,
    // but they do not belong in the audit or in the updates sent to every window.
    for (const question of run.pendingConfirmations) {
      const description = redactLogText(commandText(question))
      this.descriptions.set(
        question.requestId,
        question.command ? maskCommand(description) : description,
      )
    }
    this.snapshot = run
    if (run.resultSaveFailed) this.options.stored.resultSaveFailed = true
    const { status } = run
    if (this.ending) return this.show()
    if (status === 'completed' || status === 'failed') {
      void this.end({ by: 'itself', failed: status === 'failed' })
    } else if (status === 'stopped' || status === 'revoked') {
      void this.end({ by: 'computer', reason: 'user_stop' })
    } else {
      this.show()
      void this.report()
    }
  }

  localSteps(): TeamTaskLocalStep[] {
    const steps: TeamTaskLocalStep[] = []
    for (const { requestId, action, at } of this.snapshot?.audit ?? []) {
      if (!requestId) continue
      const description = this.descriptions.get(requestId)
      if (
        description &&
        (action === 'tool_confirmation_allowed' ||
          action === 'tool_confirmation_rejected' ||
          action === 'tool_confirmation_timeout')
      )
        steps.push({ requestId, description, action, at })
    }
    return steps
  }

  /** Reads the run again after a tool asked for something, or was answered. */
  async refresh(): Promise<void> {
    try {
      const run = await this.options.host.request('teamIsolation.getRun', { runId: this.id })
      if (run) this.update(run)
    } catch (error) {
      this.options.log.warn('A run could not be read', error)
    }
  }

  /** The task has changed on the server, maybe because somebody stops the run. */
  soon(): void {
    this.keeper.soon()
  }
  /** The computer woke up. */
  resumed(): void {
    this.keeper.resumed()
  }

  async answer(
    requestId: string,
    decision: TeamToolConfirmationDecision,
  ): Promise<TeamTaskResult<void>> {
    if (this.ending) return fail('attempt_ended')
    if (decision === 'allow_once' && this.held !== 'none') {
      return fail(this.held === 'all' ? 'offline' : 'reauth_required')
    }
    const answer = { runId: this.id, requestId, decision }
    this.update(await this.options.host.request('teamIsolation.answerToolConfirmation', answer))
    return { ok: true, data: undefined }
  }

  private async renew(): Promise<LeaseAnswer> {
    const answer = await this.options.client.renew(this.options.leaseGen)
    if (answer.ok) {
      this.compare(answer.data)
      return { kind: 'renewed', ...answer.data }
    }
    if (isUnanswered(answer) || answer.status === 429) return { kind: 'unanswered' }
    return { kind: 'over', reason: stopReasonOf(answer) }
  }

  private compare({ latest }: ServerLease): void {
    const named = JSON.stringify(latest)
    if (named === this.named) return
    this.named = named
    if (this.doubtful) return
    this.doubtful = true
    this.hold()
    void this.readLists()
  }

  /** Finds out whether something the run loaded was withdrawn. It waits until that is known. */
  private async readLists(): Promise<void> {
    const { readContent, loads, log, wait } = this.options
    while (!this.ending) {
      const { named } = this
      const content = await readContent().catch((error: unknown) => {
        log.warn('What was withdrawn could not be read', error)
        return null
      })
      if (this.ending) return
      const modes = loads.resources.map((r) => content?.withdrawn.get(resourceKey(r))?.mode)
      // One that only may not be used any more in new runs changes nothing for this one.
      if (modes.includes('security-stop')) {
        return void this.end({ by: 'computer', reason: 'security_withdrawal' })
      }
      if (content && named === this.named) {
        this.doubtful = false
        return this.hold()
      }
      if (!content) await wait(READ_AGAIN_MS)
    }
  }

  private hold(): void {
    const hold = this.doubtful ? 'all' : this.keeper.hold
    if (hold !== this.held) {
      this.held = hold
      if (this.options.stored.launched) this.sendHold()
    }
    this.show()
  }
  private sendHold(): void {
    const { host, log } = this.options
    host.request('teamIsolation.hold', { runId: this.id, hold: this.held }).catch((error) => {
      // Before the executor has the run there is nothing that could wait. It hears of it then.
      if (this.ending || !this.started) return
      log.error('A run could not be made to wait', error)
      void this.end({ by: 'computer', reason: 'adapter_error' })
    })
  }

  /** What others see of the run. A report that does not get through goes with the next lease. */
  private async report(): Promise<void> {
    if (this.telling || this.ending || this.keeper.view.state !== 'active') return
    const status = this.snapshot?.pendingConfirmations.length ? 'awaiting_approval' : 'running'
    if (status === this.told) return
    this.telling = true
    const { client, leaseGen } = this.options
    const answer = await client.report({ leaseGen, reportSeq: ++this.reports, status })
    this.telling = false
    if (!answer.ok) return
    this.told = status
    void this.report()
  }

  // -------------------------------------------------------------------------------------------
  // The end
  // -------------------------------------------------------------------------------------------

  /** Ends the run. Resolves once every process of it is gone, false when nobody can say so. */
  stop(reason: TeamTaskStopReason): Promise<boolean> {
    void this.end({ by: 'computer', reason })
    return this.emptied.promise
  }

  /** The agent host is gone, and with it all that could say what became of the run. */
  hostClosed(): void {
    this.hostGone = true
    if (this.snapshot?.resultSaveFailed) {
      // The journal still records the failure. Ask again before offering the in-memory answer.
      this.snapshot = { ...this.snapshot }
      delete this.snapshot.resultSaveFailed
      this.show()
    }
    void this.end({ by: 'computer', reason: 'adapter_error' })
  }

  private end(how: End): Promise<void> {
    this.ending ??= Promise.resolve()
      .then(() => this.finish(how))
      .catch((error: unknown) => {
        this.options.log.error('A run could not be ended in order', error)
        this.emptied.resolve(false)
      })
    return this.ending
  }

  private async finish(how: End): Promise<void> {
    const { stored, gone, log } = this.options
    this.keeper.close()
    if (how.by !== 'itself') {
      stored.stopReason = how.reason
      this.phase('stopping')
    }
    const empty = await this.kill(stored.stopReason ?? 'over')
    this.emptiedLocally = empty
    stored.endedAt = this.options.now()
    this.phase(how.by !== 'itself' ? 'stopped' : how.failed ? 'failed' : 'finished')
    // A full disk, which the run may have filled, is no reason not to say that it is over.
    await this.save().catch((error: unknown) => log.error('The end of a run was not saved', error))
    if (empty) gone()
    this.emptied.resolve(empty)
    // Without a word the lease runs out, and a lead is told that the run may still go on.
    if (!empty) return
    stored.stopConfirmed = await this.tellEnd(how)
    this.show()
    await this.save()
  }

  private async kill(reason: string): Promise<boolean> {
    const { host, log, stored } = this.options
    if (!stored.launched || this.snapshot?.processesGone) return true
    if (this.hostGone) return false
    const runId = this.id
    try {
      // This also keeps one that has not begun yet from ever doing so.
      await host.request('teamIsolation.revoke', { target: { runId }, reason })
      const run = await host.request('teamIsolation.getRun', { runId })
      if (run) this.snapshot = run
      return run?.processesGone ?? true
    } catch (error) {
      log.error('A run may still be going on', error)
      return false
    }
  }

  /** Whether the server took it. It does only until the lease would have run out. */
  private async tellEnd(how: End): Promise<boolean> {
    const { client, leaseGen, stored } = this.options
    const signedIn =
      how.by === 'computer' && how.reason === 'user_stop' ? this.options.canReportStop : undefined
    if (how.by === 'itself') {
      const reportSeq = ++this.reports
      const told = await this.tell(() =>
        client.report({
          ...{ leaseGen, reportSeq },
          ...(how.failed
            ? { status: 'failed', reasonCode: 'adapter_error' }
            : { status: 'pending_publish' }),
        }),
      )
      if (told?.ok) return true
      const reason = told && told.errorCode === 'attempt_revoked' ? stopReasonOf(told) : null
      if (!reason) return false
      // Somebody stopped it at the same time.
      stored.stopReason = reason
      this.phase('stopped')
    } else if (how.by === 'computer') {
      const told = await this.tell(() => client.stop(leaseGen, signedIn))
      if (!told?.ok) return false
    }
    const changes = await this.hasChanges()
    return (await this.tell(() => client.confirmStop(leaseGen, changes, signedIn)))?.ok ?? false
  }

  private async tell(
    ask: () => Promise<TeamHttpResult<unknown>>,
  ): Promise<TeamHttpResult<unknown> | null> {
    for (let pause = 1_000; ; pause = Math.min(pause * 2, MAX_BACKOFF_MS)) {
      const answer = await ask()
      if (answer.ok || !(isUnanswered(answer) || answer.status === 429)) return answer
      if (this.keeper.age >= LEASE_MS) return null
      await this.options.wait(pause)
    }
  }

  private async hasChanges(): Promise<boolean> {
    if (!this.snapshot?.worktreePreserved) return false
    try {
      const params = { runId: this.id }
      const worktree = await this.options.host.request('teamIsolation.inspectWorktree', params)
      return holdsWork(worktree)
    } catch {
      return true
    }
  }

  // -------------------------------------------------------------------------------------------

  private phase(phase: TeamTaskRunPhase): void {
    this.options.stored.phase = phase
    this.show()
  }
  private show(): void {
    const { stored, changed } = this.options
    if (!this.ending) stored.phase = this.going()
    changed(this.view)
  }
  private going(): TeamTaskRunPhase {
    if (!this.snapshot || this.snapshot.status === 'preparing') return 'starting'
    if (this.held === 'all') return 'holding'
    return this.snapshot.pendingConfirmations.length ? 'awaiting_confirmation' : 'running'
  }

  private save(): Promise<void> {
    const { store, stored } = this.options
    const run = { ...stored }
    return (this.saving = this.saving.catch(() => {}).then(() => store.writeRun(run)))
  }
}

/** A run as a window sees it. `live` is missing for one of the app before it was last started. */
export function shownRun(
  stored: StoredRun,
  live?: Pick<TeamTaskRun, 'lease' | 'run'>,
): TeamTaskRun {
  const { teamId, projectId, taskId, attemptId, attemptNo, phase } = stored
  const { stopReason, stopConfirmed, startedAt, endedAt, launched } = stored
  return {
    ...{ teamId, projectId, taskId, attemptId, attemptNo, phase },
    runId: (live ? live.run : launched) ? attemptId : null,
    lease: live?.lease ?? { state: 'ended', stopsAt: null, graceEndsAt: null },
    run: live?.run ?? null,
    ...{ stopReason, stopConfirmed, startedAt, endedAt },
  }
}

const refusals: Record<string, TeamTaskStopReason> = {
  lease_expired: 'lease_expired',
  invalid_token: 'reauth_expired',
  reauth_required: 'reauth_expired',
  device_not_allowed: 'device_revoked',
  not_found: 'member_revoked',
  forbidden: 'member_revoked',
  readonly_member: 'member_revoked',
}
/** Why the server lets a run go on no longer. */
function stopReasonOf({ errorCode, body }: TeamHttpError): TeamTaskStopReason | null {
  const { reason } = body ?? {}
  return TEAM_TASK_STOP_REASONS.find((r) => r === reason) ?? refusals[errorCode] ?? null
}
