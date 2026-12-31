// The runs of team tasks on this computer. None starts on its own: the member looks at a preview,
// and what they start is worked out again and has to be the same. The server gives the task to this
// computer first, and only then the agent host is asked to begin.

import type { HostEvent } from '@shared/agent-host'
import type { PortError } from '@shared/port-rpc'
import type { TeamWorktreeInspection } from '@shared/team-isolation'
import {
  generateUuidV4,
  toBase64,
  type AnswerTeamTaskConfirmationInput,
  type CopyRequest,
  type InspectTaskCopy,
  type LocalTaskAttempt,
  type LocalTaskProject,
  type MembershipScope,
  type PreviewTeamTaskRunInput,
  type StartTeamTaskRunInput,
  type StopTeamTaskInput,
  type TeamCopyChanges,
  type TeamTaskCopy,
  type TeamTaskFailure,
  type TeamTaskLocalResult,
  type TeamTaskRecoveryList,
  type TeamTaskRef,
  type TeamTaskResult,
  type TeamTaskRun,
  type TeamTaskRunPreview,
  type TeamTasksChange,
} from '@shared/teams'
import type {
  TeamAccount,
  TeamManager,
  TeamProjectScope,
  TeamTransportContext,
} from '../teams/manager'
import { KeyringUnavailableError } from '../teams/storage'
import { AttemptClient } from './attempt-http'
import { takeComputerTurn } from './computer-turn'
import { fail, failureOf, isUnanswered, type TeamTaskLog } from './failures'
import { taskPath, type DeviceStanding, type ServerStart, type TaskWrite } from './http'
import { LEASE_MS, systemClock, type LeaseClock } from './lease'
import { readCopyChanges } from './copy-changes'
import { readLocalResult } from './local-result'
import { currentMember, sameMember, taskMember } from './member'
import { Once } from './once'
import type { ConfirmedCopies } from './removals'
import { shownRun, TaskRun, type RunHost } from './run'
import { CONSENT_SECONDS, planRun, signConsent, type RunPlan } from './run-plan'
import type { TeamTasks } from './service'
import { TaskStore, type StoredRun } from './storage'

export interface TeamTaskRunnerOptions {
  enabled: boolean
  userDataPath?: string
  listAccounts(): readonly TeamAccount[]
  tasks: Pick<TeamTasks, 'fresh' | 'stopElsewhere'>
  teams: Pick<TeamManager, 'openProject' | 'runContent' | 'snapshot' | 'teamDirs'>
  resolveTransport(instanceId: string): Promise<TeamTransportContext | null>
  /** Connects to this computer's agent host, or not while it is not running. */
  connect(onEvent: (event: HostEvent) => void, onClose: () => void): RunHost | null
  changed(run: TeamTaskRun): void
  log: TeamTaskLog
  now?: () => number
  clock?: LeaseClock
  wait?: (ms: number) => Promise<void>
  takeTurn?: typeof takeComputerTurn
}

interface Known {
  stored: StoredRun
  store: TaskStore
  /** Null for one of an earlier run of the app, and until the server gave this one to it. */
  live: TaskRun | null
  /** The member was taken out, so it never begins if it has not yet. */
  left?: boolean
  /** A lock or a stop receipt can be saved while the member deletes this copy. */
  saving?: Promise<void>
}

/** What was shown, by the ID that starts it. */
interface Shown {
  member: TeamAccount
  input: PreviewTeamTaskRunInput
  revision: number
  digest: string
  expiresAt: number
}

const PREVIEW_MS = 10 * 60_000
const PREVIEWS = 20
const QUIT_MS = 3_000
/** The clocks of the server and of this computer are no further apart than this. */
const CLOCK_SKEW_MS = 120_000
/** After this long the server takes no consent any more that was signed before. */
const CONSENT_MS = CONSENT_SECONDS * 1_000 + CLOCK_SKEW_MS

const ok = <T>(data: T) => ({ ok: true as const, data })
const turnOf = ({ instanceId, accountId }: TeamAccount) => `${instanceId}/${accountId}`

export class TeamTaskRunner {
  private readonly now: () => number
  private readonly wait: (ms: number) => Promise<void>
  private readonly known = new Map<string, Known>()
  private readonly folders = new Map<string, Promise<boolean>>()
  private readonly shown = new Map<string, Shown>()
  private readonly starts = new Once<TeamTaskRun>()
  /** Gives the computer back, by the account that has it. */
  private readonly turns = new Map<string, () => void>()
  private connection: RunHost | null = null
  private capability: DeviceStanding['capability'] | null = null
  private lastModel: TeamTaskRunPreview['model'] = null
  private closed = false

  constructor(private readonly options: TeamTaskRunnerOptions) {
    this.now = options.now ?? Date.now
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  // -------------------------------------------------------------------------------------------
  // For the window
  // -------------------------------------------------------------------------------------------

  /** Starts nothing and tells the server nothing. */
  preview(input: PreviewTeamTaskRunInput): Promise<TeamTaskResult<TeamTaskRunPreview>> {
    return this.guarded(async () => {
      const planned = await this.plan(input)
      if (!planned.ok) return planned
      const { shown, digest } = planned.data
      const now = this.now()
      for (const [id, { expiresAt }] of this.shown) {
        if (expiresAt <= now || this.shown.size >= PREVIEWS) this.shown.delete(id)
      }
      const previewId = generateUuidV4()
      const expiresAt = now + PREVIEW_MS
      this.shown.set(previewId, {
        member: planned.data.task.scope.account,
        // The choices that were made for the member are theirs once they have seen them.
        input: {
          ...input,
          permission: shown.permission.chosen,
          ...(shown.model ? { model: shown.model } : {}),
        },
        ...{ revision: shown.revision, digest, expiresAt },
      })
      return ok({ ...shown, previewId, expiresAt })
    })
  }

  start(input: StartTeamTaskRunInput): Promise<TeamTaskResult<TeamTaskRun>> {
    const { requestId, teamId, projectId, taskId, revision, previewId } = input
    return this.guarded(async () => {
      const owner = taskMember(this.options, input)
      if (!owner.ok) return owner
      const { instanceId, accountId, storageKey } = owner.data
      const scope = [instanceId, storageKey, accountId]
      const wish = JSON.stringify([scope, teamId, projectId, taskId, revision, previewId])
      return this.starts.do(requestId, wish, () => this.begin(input, owner.data))
    })
  }

  /** The runs of this computer, newest first. */
  runs(scope?: MembershipScope): Promise<TeamTaskResult<TeamTaskRun[]>> {
    return this.guarded(async () => {
      const dirs = this.options.teams.teamDirs(scope)
      const read = await this.load(dirs)
      // A partial list is useful in the task board, but not a basis for deleting copies.
      if (scope && (!read || !dirs.length)) return fail('service')
      if (scope && dirs.some((dir) => !this.options.teams.teamDirs(scope).includes(dir))) {
        return fail('account_changed')
      }
      const runs = [...this.known.values()].flatMap((run) => {
        const { live, stored, store } = run
        if (!dirs.includes(store.teamDir)) return []
        if (scope) {
          if (stored.teamId !== scope.teamId) return []
          if (scope.projectId !== null && stored.projectId !== scope.projectId) return []
        } else {
          const owner = this.localOwner(run)
          if (!owner) return []
          if (owner.access === 'signed-out') {
            return live && stored.endedAt === null ? [forStop(live.view)] : []
          }
        }
        return live ? [live.view] : stored.launched ? [shownRun(stored)] : []
      })
      return ok(runs.sort((a, b) => b.startedAt - a.startedAt))
    })
  }

  answerConfirmation(input: AnswerTeamTaskConfirmationInput): Promise<TeamTaskResult> {
    return this.guarded(async () => {
      const run = this.known.get(input.runId)
      if (!run || !this.visible(run)) return fail('not_found')
      if (!run.live) return fail('attempt_ended')
      return run.live.answer(input.confirmationId, input.decision)
    })
  }

  stop(input: StopTeamTaskInput): Promise<TeamTaskResult> {
    return this.guarded(async () => {
      const known = this.known.get(input.attemptId)
      if (known) {
        const { teamId, projectId, taskId } = known.stored
        if (
          teamId !== input.teamId ||
          projectId !== input.projectId ||
          taskId !== input.taskId ||
          !(known.live ? this.localOwner(known) : this.visible(known))
        )
          return fail('not_found')
      }
      const run = known?.live
      if (!run) return this.options.tasks.stopElsewhere(input)
      const gone = await run.stop('user_stop')
      // A stop before the first snapshot leaves no run ID for the page to inspect.
      if (gone && !run.view.runId) await this.inspectWorktree({ runId: input.attemptId })
      return gone ? ok(undefined) : fail('service', 'The run may still be going on')
    })
  }

  /** Reading the local copy must never load a run into the runner or settle an outstanding stop. */
  private local<T>(
    input: LocalTaskProject,
    read: (store: TaskStore, userDataPath: string) => Promise<TeamTaskResult<T>>,
  ): Promise<TeamTaskResult<T>> {
    return this.guarded(async () => {
      const owner = taskMember(this.options, input)
      if (!owner.ok) return owner
      const { teams, userDataPath } = this.options
      if (!userDataPath) return fail('unsupported')
      // The runner can know runs of earlier accounts too. Look only in this member's files.
      const scope = { ...input, instanceId: owner.data.instanceId }
      const [dir] = teams.teamDirs(scope)
      if (!dir) return fail('not_found')
      // Local paths and parser diagnostics are private. An unreadable record can be retried.
      const result = await read(new TaskStore(dir), userDataPath).catch(() => fail('service'))
      if (!currentMember(this.options, owner.data) || !teams.teamDirs(scope).includes(dir)) {
        return fail('account_changed')
      }
      return result
    })
  }

  recoveryCopies(
    input: LocalTaskProject & { includeMissing?: boolean },
  ): Promise<TeamTaskResult<TeamTaskRecoveryList>> {
    return this.local(input, async (store, userDataPath) =>
      ok(await store.recoveryCopies(input, userDataPath)),
    )
  }

  private readCopy<T>(
    input: CopyRequest,
    read: (run: StoredRun, userDataPath: string) => Promise<TeamTaskResult<T>>,
  ) {
    return this.local<T>(input, async (store, userDataPath) => {
      const run = await store.readRun(input.attemptId)
      if (
        !run?.launched ||
        run.teamId !== input.teamId ||
        run.projectId !== input.projectId ||
        run.taskId !== input.taskId
      )
        return fail('not_found')
      return read(run, userDataPath)
    })
  }

  copyChanges(input: CopyRequest) {
    return this.readCopy<TeamCopyChanges>(input, async (run, userDataPath) => {
      if (run.endedAt === null) return fail('not_allowed')
      return ok(await readCopyChanges(userDataPath, run.attemptId))
    })
  }

  localResult(input: LocalTaskAttempt): Promise<TeamTaskResult<TeamTaskLocalResult | null>> {
    return this.local<TeamTaskLocalResult | null>(input, async (store, userDataPath) => {
      const run = await store.readRun(input.attemptId)
      if (
        !run?.launched ||
        run.teamId !== input.teamId ||
        run.projectId !== input.projectId ||
        run.taskId !== input.taskId
      ) {
        return fail('not_found')
      }
      const known = this.known.get(input.attemptId)
      const local = known?.store.teamDir === store.teamDir ? known : null
      const live = local?.live
      // The same full disk may also have kept the last journal update from reaching disk.
      const unsaved = run.resultSaveFailed || local?.stored.resultSaveFailed
      let result = await readLocalResult(userDataPath, input)
      if (result.ok && result.data) return result
      let snapshot = live?.view.run
      if (unsaved && (input.retrySave || !snapshot?.resultSaveFailed)) {
        if (!this.visible({ stored: run, store })) return fail('account_changed')
        try {
          // A restarted desktop may reconnect to the old host. Reading must never trigger a save.
          snapshot = await this.host.request('teamIsolation.getRun', {
            runId: input.attemptId,
            ...(input.retrySave ? { retryResultSave: true } : {}),
          })
        } catch {
          // A disconnected host can still have the answer.
          snapshot = undefined
        }
        // Another window may have saved it while we waited.
        result = await readLocalResult(userDataPath, input)
        if (result.ok && result.data) return result
      }
      const steps = live?.localSteps()
      if (unsaved) {
        const canRetrySave =
          snapshot === undefined
            ? undefined
            : !!snapshot?.resultSaveFailed &&
              snapshot.worktreePreserved &&
              snapshot.status !== 'revoked'
        return ok({ reply: null, changedFiles: null, saveFailed: true, canRetrySave, steps })
      }
      // The final result is not written until the host has stopped the entire run.
      if (result.ok && steps?.length) return ok({ reply: null, changedFiles: null, steps })
      return result
    })
  }

  inspectWorktree({
    runId,
    recovery,
  }: InspectTaskCopy): Promise<TeamTaskResult<TeamWorktreeInspection>> {
    // A folder can disappear between listing and inspection. Its journal still identifies
    // the member who can recover the reply. Do not load or clean up runs on this path.
    if (recovery) {
      return this.readCopy<TeamWorktreeInspection>({ ...recovery, attemptId: runId }, async () => {
        const found = await this.host.request('teamIsolation.inspectWorktree', { runId })
        return found.runId === runId ? ok(found) : fail('service')
      })
    }
    return this.guarded(async () => {
      const run = await this.find(runId)
      if (!run || !this.visible(run)) return fail('not_found')
      return this.inspectKnown(run, () => this.visible(run))
    })
  }

  private async inspectKnown(run: Known, current: () => boolean) {
    // An inspection started during preparation can arrive after the run has stopped.
    const { live, stored } = run
    const runId = stored.attemptId
    const stopped = live ? live.stopped : stored.launched && stored.endedAt !== null
    const found = await this.host.request('teamIsolation.inspectWorktree', { runId })
    if (stopped && found.runId === runId && found.exists === false) {
      if (!current()) return fail('not_found')
      await this.forgetCopy(run)
    }
    return current() ? ok(found) : fail('not_found')
  }

  openWorktree({ runId }: { runId: string }): Promise<TeamTaskResult> {
    return this.guarded(async () => {
      const run = await this.find(runId)
      if (!run || !this.visible(run)) return fail('not_found')
      await this.host.request('teamIsolation.openWorktree', { runId })
      return this.visible(run) ? ok(undefined) : fail('not_found')
    })
  }

  removeWorktree({
    runId,
    expectedDigest,
  }: {
    runId: string
    expectedDigest?: string
  }): Promise<TeamTaskResult<void | { recordPending: true }>> {
    return this.guarded<void | { recordPending: true }>(async () => {
      const run = await this.find(runId)
      if (!run || !this.visible(run)) return fail('not_found')
      return this.removeKnown(run, expectedDigest)
    })
  }

  /** Bind a confirmed batch to the member's actual records before the team is forgotten. */
  confirmedCopies(copies: readonly TeamTaskCopy[]): ConfirmedCopies {
    const batch = new Map<string, { known: Known; digest: string }>()
    for (const { run, look } of copies) {
      const { runId } = run
      const digest = look?.found?.contentDigest
      if (!runId || runId !== run.attemptId || !digest) continue
      const known = this.known.get(runId)
      if (!known || !this.visible(known)) continue
      const { live, stored } = known
      if (
        stored.teamId !== run.teamId ||
        stored.projectId !== run.projectId ||
        stored.taskId !== run.taskId ||
        (live ? !live.stopped : !stored.launched || stored.endedAt === null)
      )
        continue
      batch.set(runId, { known, digest })
    }
    return {
      inspectWorktree: ({ runId }) =>
        this.guarded(async () => {
          const entry = batch.get(runId)
          if (!entry || this.known.get(runId) !== entry.known) return fail('not_found')
          return this.inspectKnown(entry.known, () => this.known.get(runId) === entry.known)
        }),
      removeWorktree: ({ runId, expectedDigest }) =>
        this.guarded<void | { recordPending: true }>(async () => {
          const entry = batch.get(runId)
          batch.delete(runId)
          if (!entry || entry.digest !== expectedDigest || this.known.get(runId) !== entry.known)
            return fail('preview_outdated')
          return this.removeKnown(entry.known, expectedDigest)
        }),
    }
  }

  private async removeKnown(run: Known, expectedDigest?: string) {
    if (run.live && !run.live.stopped) return fail('not_allowed', 'The run goes on')
    const result = await this.host.request('teamIsolation.cleanupWorktree', {
      runId: run.stored.attemptId,
      confirmed: true,
      expectedDigest,
    })
    if (!result.removed)
      return fail(result.reason ?? (expectedDigest ? 'preview_outdated' : 'service'))
    return ok(await this.forgetCopy(run))
  }

  private async forgetCopy(run: Known): Promise<void | { recordPending: true }> {
    const { attemptId } = run.stored
    if (this.known.get(attemptId) !== run) return
    this.known.delete(attemptId)
    await run.saving?.catch(() => {})
    try {
      return await run.store.removeRun(attemptId)
    } catch (error) {
      this.options.log.warn('The worktree was removed but its run record remains', error)
      return { recordPending: true }
    }
  }

  // -------------------------------------------------------------------------------------------
  // For the app
  // -------------------------------------------------------------------------------------------

  /** What the others may know of this computer. */
  async standing(account: TeamAccount): Promise<DeviceStanding> {
    this.capability ??= (await this.host.request('teamIsolation.checkSupport', { harnessId: 'pi' }))
      .supported
      ? 'isolated'
      : 'manual_only'
    const state = this.turns.has(turnOf(account)) ? 'busy' : 'available'
    return { state, capability: this.capability }
  }

  /** Something about these tasks has changed on the server. */
  taskChanged({ teamId, projectId, taskIds }: TeamTasksChange): void {
    for (const { stored, live } of this.known.values()) {
      if (!live || stored.teamId !== teamId || stored.projectId !== projectId) continue
      if (!taskIds || taskIds.includes(stored.taskId)) live.soon()
    }
  }

  /** The computer woke up. */
  resumed(): void {
    for (const { live } of this.known.values()) live?.resumed()
  }

  /**
   * The member may no longer work for the team, or for one project of it. What still runs ends at
   * once. What the runs left can be looked at and deleted, but not worked on. `teamDir` is the
   * folder of this member's team: another account on this computer may still be in the same one.
   */
  async left(teamDir: string, projectId?: string): Promise<void> {
    const theirs = () =>
      [...this.known.values()].filter(
        ({ stored, store }) =>
          store.teamDir === teamDir && (!projectId || stored.projectId === projectId),
      )
    // This needs no file, so none can be in its way.
    for (const run of theirs()) {
      run.left = true
      void run.live?.stop('member_revoked')
    }
    // When the app starts, this can be known before the agent host is there.
    for (const pause of [0, 2_000, 10_000, 30_000]) {
      if (pause) await this.wait(pause)
      if (this.closed) return
      const all = await this.load()
      const open = theirs().filter(({ stored }) => stored.launched && !stored.locked)
      try {
        await Promise.all(open.map((run) => this.lock(run)))
        if (all) return
      } catch (error) {
        this.options.log.warn('What a run left could not be locked', error)
      }
    }
  }
  private async lock(run: Known): Promise<void> {
    const { stored, live } = run
    await live?.stop('member_revoked')
    await this.host.request('teamIsolation.lockWorktree', { runId: stored.attemptId })
    stored.locked = true
    await this.saveRun(run, stored)
  }

  /** Drain writes already started before removing a record. Never recreate it afterwards. */
  private saveRun(run: Known, stored: StoredRun): Promise<void> {
    if (this.known.get(stored.attemptId) !== run) return Promise.resolve()
    const previous = run.saving ?? Promise.resolve()
    run.saving = previous.catch(() => {}).then(() => run.store.writeRun(stored))
    return run.saving
  }

  /** Ends all runs before the app goes, and waits a moment for the server to hear of it. */
  async quit(): Promise<void> {
    this.closed = true
    const ends = [...this.known.values()].flatMap(({ live }) =>
      live ? [live.stop('user_stop').then(() => live.settled)] : [],
    )
    if (ends.length) await Promise.race([Promise.all(ends), this.wait(QUIT_MS)])
  }

  // -------------------------------------------------------------------------------------------
  // Starting
  // -------------------------------------------------------------------------------------------

  private plan(input: PreviewTeamTaskRunInput): Promise<TeamTaskResult<RunPlan>> {
    const { tasks, teams } = this.options
    const { host, lastModel } = this
    const isBusy = (account: TeamAccount) => this.turns.has(turnOf(account))
    return planRun(input, { tasks, teams, host, isBusy, lastModel })
  }

  private async begin(
    input: StartTeamTaskRunInput,
    member: TeamAccount,
  ): Promise<TeamTaskResult<TeamTaskRun>> {
    const shown = this.shown.get(input.previewId)
    const same = (['teamId', 'projectId', 'taskId'] as const).every(
      (id) => shown?.input[id] === input[id],
    )
    if (!shown || !same || shown.revision !== input.revision || shown.expiresAt <= this.now()) {
      return fail('preview_outdated')
    }
    if (!sameMember(shown.member, member)) return fail('account_changed')
    const planned = await this.plan(shown.input)
    if (!planned.ok) return planned
    const plan = planned.data
    if (!sameMember(plan.task.scope.account, member)) return fail('account_changed')
    const { status, revision } = plan.task.server
    if (revision !== input.revision) {
      return { ...fail('task_changed'), current: { status, revision } }
    }
    const { problems } = plan.shown
    if (problems.length) return { ...fail('run_blocked'), problems }
    if (!plan.ready || plan.digest !== shown.digest) return fail('preview_outdated')

    const release = await this.takeTurn(plan.task.scope)
    if (!release) return fail('computer_busy')
    try {
      if (!currentMember(this.options, member)) {
        release()
        return fail('account_changed')
      }
      const begun = await this.ask(plan, release)
      if (begun.ok) {
        this.shown.delete(input.previewId)
        this.lastModel = plan.shown.model
      }
      return begun
    } catch (error) {
      release()
      throw error
    }
  }

  /** One task at a time for an account, whichever copy of the app runs it. */
  private async takeTurn({ account, ctx }: TeamProjectScope): Promise<(() => void) | null> {
    const turn = turnOf(account)
    if (this.closed || this.turns.has(turn)) return null
    // Taken here at once, so that a second start cannot come in between.
    let free = () => {}
    const release = () => {
      if (this.turns.get(turn) !== release) return
      this.turns.delete(turn)
      free()
    }
    this.turns.set(turn, release)
    try {
      const name = `${ctx!.instanceUuid}/${account.accountId}`
      const taken = await (this.options.takeTurn ?? takeComputerTurn)(name)
      if (taken) free = taken
      else release()
      return taken && release
    } catch (error) {
      release()
      throw error
    }
  }

  /** Asks the server for the task, and lets the run begin once it has said yes. */
  private async ask(plan: RunPlan, release: () => void): Promise<TeamTaskResult<TeamTaskRun>> {
    const { ref, scope, store, http, server } = plan.task
    const { params, loads } = plan.ready!
    const attemptId = generateUuidV4()
    const consent = signConsent(plan, attemptId, this.now())
    const stored: StoredRun = {
      ...{ version: 1, launched: false, ...ref, attemptId },
      ...{ attemptNo: params.scope.attempt, phase: 'starting' },
      ...{ stopReason: null, stopConfirmed: false, startedAt: this.now(), endedAt: null },
    }
    const known: Known = { stored, store, live: null }
    const client = this.clientFor(scope, stored)!
    const clock = this.options.clock ?? systemClock
    this.known.set(attemptId, known)
    // Written first: after a crash it is still known that the server may have given it out.
    await store.writeRun(stored)

    if (!currentMember(this.options, scope.account)) {
      this.known.delete(attemptId)
      await store.removeRun(attemptId)
      release()
      return fail('account_changed')
    }
    const write: TaskWrite = {
      method: 'POST',
      path: `${taskPath(ref)}/attempts`,
      key: generateUuidV4(),
      body: JSON.stringify({
        ...{ id: attemptId, mode: 'agent' },
        ...{ expectedRevision: server.revision, expectedAssignmentGen: server.assignmentGen },
        execAuth: { body: toBase64(consent.body), signature: toBase64(consent.signature) },
      }),
    }
    const sent = clock.now()
    let answer = await http.startAttempt(write)
    for (const pause of [1_000, 3_000]) {
      if (answer.ok || !isUnanswered(answer)) break
      await this.wait(pause)
      if (!currentMember(this.options, scope.account)) break
      answer = await http.startAttempt(write)
    }
    const current = currentMember(this.options, scope.account)
    const wanted = current && !this.closed && !known.left
    if (answer.ok && wanted && answer.data.attemptNo === stored.attemptNo) {
      const { teamId, projectId } = ref
      const { resources, latest } = loads
      const run = new TaskRun({
        ...{ stored, client, clock, host: this.host, leaseGen: answer.data.leaseGen },
        store: { writeRun: (state) => this.saveRun(known, state) },
        loads: { resources: resources.map(({ entry }) => entry), latest },
        readContent: () => this.options.teams.runContent(teamId, projectId),
        canReportStop: () =>
          this.options
            .listAccounts()
            .some((a) => a.access === 'open' && sameMember(a, scope.account)),
        changed: (view) => {
          const owner = this.localOwner(known)
          if (owner) this.options.changed(owner.access === 'signed-out' ? forStop(view) : view)
        },
        gone: release,
        ...{ log: this.options.log, now: this.now, wait: this.wait },
      })
      known.live = run
      run.begin(params, sent, leaseOf(answer.data))
      return ok(run.view)
    }
    if (answer.ok || isUnanswered(answer)) {
      void this.takeBack(known, client).finally(release)
      if (!current) return fail('unconfirmed')
      if (known.left) return fail('no_access')
      return answer.ok
        ? fail('service', 'The server began another attempt than the one shown')
        : fail('unconfirmed', answer.message)
    }
    this.known.delete(attemptId)
    await store.removeRun(attemptId)
    release()
    // Something that it names has changed in between, or it took too long.
    if (answer.errorCode === 'invalid_exec_auth') return fail('preview_outdated', answer.message)
    return failureOf(answer)
  }

  /**
   * Gives back a run that the server may have given out and this computer never began. After a
   * while the server would do so on its own, and call it one that nobody knows the end of.
   */
  private async takeBack({ stored, store }: Known, client?: AttemptClient | null): Promise<void> {
    const { teamId, projectId, attemptId, startedAt } = stored
    try {
      for (let pause = 1_000; ; pause = Math.min(pause * 2, 10_000)) {
        // What is not settled when the app goes is taken up by the next one.
        if (this.closed) return
        if (!client) {
          const scope = await this.options.teams.openProject(teamId, projectId)
          client = scope?.teamDir === store.teamDir ? this.clientFor(scope, stored) : null
        }
        const stopped = client ? await client.stop() : null
        const answer = stopped?.ok ? await client!.confirmStop(1, false) : stopped
        const age = this.now() - startedAt
        const unknown = !answer || (!answer.ok && (isUnanswered(answer) || answer.status === 429))
        // The request for it may still be on its way.
        const early = answer?.status === 404 && age < CONSENT_MS
        if (!(unknown || early) || age >= CONSENT_MS + LEASE_MS) break
        await this.wait(pause)
      }
      this.known.delete(attemptId)
      await store.removeRun(attemptId)
    } catch (error) {
      this.options.log.error('A run that never began could not be given back', error)
    }
  }

  private clientFor(scope: TeamProjectScope, run: TeamTaskRef & { attemptId: string }) {
    const { ctx, device } = scope
    if (!ctx || !device) return null
    const { teamId, projectId, taskId, attemptId } = run
    const { resolveTransport } = this.options
    const ref = { teamId, projectId, taskId }
    return new AttemptClient({ ref, attemptId, ctx, device, resolveTransport, now: this.now })
  }

  // -------------------------------------------------------------------------------------------
  // What is known of runs
  // -------------------------------------------------------------------------------------------

  // Keep earlier members' pending runs alive, but never send them to the current window.
  // The account can change before the team snapshot and again while the files are read.
  private localOwner({ stored, store }: Pick<Known, 'stored' | 'store'>): TeamAccount | null {
    const owner = taskMember(this.options, stored, 'local-stop')
    if (!owner.ok) return null
    const { instanceId, accountId: myAccountId } = owner.data
    const scope = { teamId: stored.teamId, instanceId, myAccountId, projectId: null }
    return this.options.teams.teamDirs(scope).includes(store.teamDir) ? owner.data : null
  }

  private visible(run: Pick<Known, 'stored' | 'store'>): boolean {
    const owner = this.localOwner(run)
    return !!owner && owner.access !== 'signed-out'
  }

  private async find(runId: string): Promise<Known | null> {
    const dirs = this.options.teams.teamDirs()
    const all = await this.load(dirs)
    const run = this.known.get(runId) ?? null
    if (run && !dirs.includes(run.store.teamDir)) return null
    if (!run && !all) throw new Error('It may be among the runs that could not be read')
    return run
  }

  /**
   * Reads what earlier runs of the app have left, once for each team, and says whether that was
   * all. A team's folder that could not be read is read again the next time.
   */
  private async load(dirs = this.options.teams.teamDirs()): Promise<boolean> {
    const read = await Promise.all(
      dirs.map((dir) => {
        let loading = this.folders.get(dir)
        if (!loading) {
          loading = this.loadFolder(new TaskStore(dir)).then(
            () => true,
            (error: unknown) => {
              this.folders.delete(dir)
              this.options.log.warn('The runs of a team could not be read', error)
              return false
            },
          )
          this.folders.set(dir, loading)
        }
        return loading
      }),
    )
    return !read.includes(false)
  }

  private async loadFolder(store: TaskStore): Promise<void> {
    for (const stored of await store.readRuns()) {
      if (this.known.has(stored.attemptId)) continue
      const run: Known = { stored, store, live: null }
      this.known.set(stored.attemptId, run)
      if (stored.endedAt !== null) continue
      if (!stored.launched) {
        void this.takeBack(run)
        continue
      }
      // The app went without ending it. It is over with the app, though nobody saw it end.
      stored.phase = 'stopped'
      stored.stopReason = 'adapter_error'
      stored.endedAt = this.now()
      await store.writeRun(stored)
    }
  }

  /** The agent host, connected when it is first needed and again after it was gone. */
  private readonly host: RunHost = {
    request: (method, params) => {
      this.connection ??= this.options.connect(
        (event) => this.heard(event),
        () => this.hostClosed(),
      )
      if (this.connection) return this.connection.request(method, params)
      const error: PortError = { code: 'host_restarted', message: 'The agent host is not running' }
      return Promise.reject(error)
    },
  }

  private heard(event: HostEvent): void {
    const live = (runId: string) => this.known.get(runId)?.live
    switch (event.type) {
      case 'teamIsolation.changed':
        return live(event.run.runId)?.update(event.run)
      case 'teamIsolation.confirmationAsked':
        return void live(event.request.runId)?.refresh()
      case 'teamIsolation.confirmationSettled':
        return void live(event.runId)?.refresh()
    }
  }

  private hostClosed(): void {
    this.connection = null
    this.capability = null
    for (const { live } of this.known.values()) live?.hostClosed()
  }

  private async guarded<T>(run: () => Promise<TeamTaskResult<T>>): Promise<TeamTaskResult<T>> {
    if (!this.options.enabled) return fail('unsupported')
    try {
      return await run()
    } catch (error) {
      if (error instanceof KeyringUnavailableError) return fail('keyring_unavailable')
      this.options.log.error('A request for the run of a team task failed', error)
      return portFailure(error)
    }
  }
}

// An expired session needs the stop control and its outcome, not the copy or tool questions.
function forStop(view: TeamTaskRun): TeamTaskRun {
  return { ...view, run: null, runId: null }
}

const leaseOf = ({ leaseExpiresAt }: ServerStart) => ({
  expiresAt: leaseExpiresAt,
  graceEndsAt: null,
  reauthRequired: false,
})

/** What the agent host, or anything else here, refuses. */
function portFailure(error: unknown): TeamTaskFailure {
  const { code, message, log } = (error ?? {}) as Partial<PortError>
  const text = log ?? message ?? String(error)
  if (code === 'not_found') return fail('not_found', text)
  if (code === 'forbidden') return fail('attempt_ended', text)
  if (code === 'conflict') return fail('not_allowed', text)
  return fail('service', text)
}
