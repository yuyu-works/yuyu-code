// Team tasks on this computer. It shows nothing of a task that was not checked, signs what the
// member does, and finds out afterwards whether a command without an answer was taken. With team
// tasks off it asks for nothing, keeps nothing and starts nothing.

import { createHash } from 'node:crypto'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { ProtocolError, type Reason } from '@shared/team-crypto/cbor'
import { active, lead } from '@shared/team-crypto/chain'
import { TaskObject } from '@shared/team-crypto/tasks'
import {
  generateUuidV4,
  toBase64,
  uuidToBytes,
  type AssignTeamTaskInput,
  type CancelTeamTaskInput,
  type CreateTeamTaskInput,
  type DeliverTeamTaskInput,
  type FinishManualTeamTaskInput,
  type ReconfirmTeamTaskInput,
  type RejectTeamTaskInput,
  type ReviewTeamTaskInput,
  type StopTeamTaskInput,
  type TeamConnection,
  type TeamTaskCommand,
  type TeamTaskCommandInput,
  type TeamTaskDeliveryDraft,
  type TeamTaskDeliveryProblem,
  type TeamTaskDetail,
  type TeamTaskErrorCode,
  type TeamTaskFailure,
  type TeamTaskInbox,
  type TeamTaskInboxItem,
  type TeamTaskList,
  type TeamTaskListInput,
  type TeamTaskLock,
  type TeamTaskPresence,
  type TeamTaskRef,
  type TeamTaskResult,
  type TeamTasksChange,
  type TeamTaskSubmission,
  type UpdateTeamTaskInput,
} from '@shared/teams'
import { needsUpdate } from '../teams/update-required'
import { reportAlarm } from '../teams/alarm'
import type { TeamHttpResult } from '../teams/http'
import type {
  TeamAccount,
  TeamManager,
  TeamProjectScope,
  TeamTransportContext,
} from '../teams/manager'
import { KeyringUnavailableError } from '../teams/storage'
import { deliveryProblems } from './delivery-text'
import { accessFailures, fail, failureOf, isUnanswered, type TeamTaskLog } from './failures'
import { receiveObject, receiveStep, type ScopeStates, type TaskHistory } from './history'
import {
  TaskHttpClient,
  taskPath,
  type DeviceStanding,
  type InboxRow,
  type ServerDetail,
  type ServerRow,
  type ServerStep,
  type ServerTask,
} from './http'
import { currentMember, sameMember, taskMember } from './member'
import { modelPolicy, inspectOrigin, mayManage } from './model-policy'
import type { ModelMember, ModelPolicy, OriginCheck } from '@shared/teams'
import { Once } from './once'
import {
  planAssign,
  planClaim,
  planCreate,
  planDeliver,
  planEnd,
  planFinishManual,
  planReconfirm,
  planReview,
  planStartManual,
  planUpdate,
  signStep,
  type StepPlan,
} from './steps'
import {
  emptyTask,
  storedObject,
  storedStep,
  TaskStore,
  type SavedTask,
  type StoredSubmission,
  type StoredTask,
} from './storage'
import {
  allowedCommands,
  contentStep,
  detailOf,
  hexId,
  openTexts,
  repositoryOf,
  summaryOf,
  type TaskStanding,
  type TaskTexts,
} from './view'

export interface TeamTasksOptions {
  enabled: boolean
  teams: Pick<TeamManager, 'openProject' | 'act' | 'syncTeam' | 'snapshot'>
  listAccounts(): readonly TeamAccount[]
  resolveTransport(instanceId: string): Promise<TeamTransportContext | null>
  changed(change: TeamTasksChange): void
  /** The member is no longer in the project. It may be said more than once. */
  left(teamDir: string, projectId: string): void
  /** What the others may know of this computer. */
  standing(account: TeamAccount): Promise<DeviceStanding>
  log: TeamTaskLog
  now?: () => number
  /** Waits before another try. */
  wait?: (ms: number) => Promise<void>
}

/** A project as opened for one request. */
export interface OpenProject {
  scope: TeamProjectScope
  /** By what this computer knew before it asked the server. */
  knownAccess: string | null
  connection: TeamConnection
  /** Null while the server cannot be asked. */
  http: TaskHttpClient | null
  store: TaskStore
}
/** A task that was read and checked just now. */
export interface FreshTask extends OpenProject, TaskStanding {
  ref: TeamTaskRef
  http: TaskHttpClient
  saved: SavedTask
}

interface TitleRequest {
  teamDir: string
  ref: TeamTaskRef
  revision: number
}

interface Command {
  member: TeamAccount
  ref: TeamTaskRef
  requestId: string
  command: TeamTaskCommand | 'create'
  wish: string
  /** Null for a new task. */
  revision: number | null
  plan(now: TaskStanding): StepPlan | TeamTaskFailure | TeamTaskErrorCode
}
/** A command that was sent, by request ID. */
interface Sent {
  stored: StoredSubmission
  state: TeamTaskSubmission['state']
}
type Outcome = TeamTaskResult<TeamTaskDetail>
/** Why a task is locked, and the protocol's name for it. */
type FoundWrong = Pick<TeamTaskLock, 'reason' | 'seq'> & { code: Reason }

const PAGE_SIZE = 100
const BATCH_SIZE = 20
const BATCHES_PER_MINUTE = 30
/** A sign-in may send 120 requests a minute. Reading ahead leaves half of them to its member. */
const LOADS_PER_MINUTE = 60
const CACHED_TASKS = 500
/** After this long a request that the server does not know of did not arrive. */
const LOST_AFTER_MS = 10 * 60_000
/** Tasks that were closed leave the server after this long, and with it this computer. */
const CLOSED_KEPT_MS = 90 * 24 * 60 * 60_000
const CHANGE_DELAY_MS = 150
/** A window lists the tasks again whenever it is told, so what was read ahead is told together. */
const LOADED_DELAY_MS = 500
/** A change answers everybody who follows the project at once. They do not all ask at once. */
const SPREAD_MS = 1_500
const MAX_BACKOFF_MS = 60_000
/** The server forgets a computer that it has not heard of for 75 seconds. */
const PRESENCE_MS = 45_000

const ok = <T>(data: T) => ({ ok: true as const, data })
const taskKey = (ref: TeamTaskRef) => `${ref.teamId}/${ref.projectId}/${ref.taskId}`
const commandKey = ({ instanceId, storageKey, accountId }: TeamAccount, wish: string) =>
  JSON.stringify([instanceId, storageKey, accountId, wish])
const needsTitle = (saved: SavedTask | null, revision: number) =>
  !saved?.stored.lock && !(saved?.history && (saved.stored.server?.revision ?? 0) >= revision)
const refOf = ({ teamId, projectId, taskId }: TeamTaskRef): TeamTaskRef => ({
  teamId,
  projectId,
  taskId,
})
const isClosed = ({ status }: Pick<ServerRow, 'status'>) =>
  status === 'completed' || status === 'canceled'
const accessOf = (scope: TeamProjectScope | null) =>
  scope && `${scope.access}${scope.ctx ? '' : ', away'}`
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve))

export class TeamTasks {
  private readonly now: () => number
  private readonly wait: (ms: number) => Promise<void>
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly stores = new Map<string, TaskStore>()
  /** What was read of tasks, by the team's folder and the task. */
  private readonly saved = new Map<string, SavedTask>()
  /** What a server was asked to record about a project, as its folder, reason and head. */
  private readonly alarmed = new Set<string>()
  private readonly outboxes = new Map<TaskStore, Promise<Map<string, Sent>>>()
  private readonly asked = new Once<TeamTaskDetail>()
  private readonly toLoad = new Map<string, TitleRequest>()
  private loading = false
  private readonly batches: number[] = []
  /** Single reads on servers without the batch route. */
  private readonly loads: number[] = []
  /** Until then the server has had enough. */
  private loadsFrom = 0
  private readonly changes = new Map<string, TeamTasksChange>()
  /** The projects that windows have asked for, with the access that was known then. */
  private readonly shown = new Map<string, Pick<OpenProject, 'knownAccess'> & { teamId: string }>()
  /** By how long they wait. */
  private readonly changeTimers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly polls = new Map<string, AbortController>()
  /** A response to the combined inbox applies only to that account's inbox. */
  private readonly inboxSessions = new Map<string, { account: TeamAccount; paused: boolean }>()
  private readonly inboxes = new Map<
    string,
    { accountId: string; rows: InboxRow[]; syncedAt: number }
  >()
  private stopped = false

  constructor(private readonly options: TeamTasksOptions) {
    this.now = options.now ?? Date.now
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  stop(): void {
    this.stopped = true
    for (const poll of this.polls.values()) poll.abort()
    for (const timer of this.changeTimers.values()) clearTimeout(timer)
  }

  /** The teams were read again. A key may have come since, or a project closed. */
  teamsChanged(): void {
    const { teams, log } = this.options
    for (const [id, session] of this.inboxSessions) {
      if (!this.current(session.account)) this.inboxSessions.delete(id)
    }
    for (const [projectId, { teamId, knownAccess }] of this.shown) {
      teams
        .openProject(teamId, projectId)
        .then((scope) => {
          if (accessOf(scope) === knownAccess) return
          // A window that still shows it asks again.
          this.shown.delete(projectId)
          this.touch({ teamId, projectId, taskId: null })
        })
        .catch((error: unknown) => log.warn('A project could not be read again', error))
    }
  }

  // -------------------------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------------------------

  modelPolicy(input: ModelMember & { replace?: ModelPolicy }) {
    return this.guarded(() => modelPolicy(this.options, input, input.replace))
  }
  inspectOrigin(input: ModelMember & { origin: string }) {
    return this.guarded<OriginCheck>(async () => {
      const member = taskMember(this.options, input)
      if (!member.ok) return member
      if (!mayManage(this.options, input)) return fail('not_allowed')
      const data = await inspectOrigin(input.origin)
      return currentMember(this.options, member.data) ? { ok: true, data } : fail('account_changed')
    })
  }

  list(input: TeamTaskListInput): Promise<TeamTaskResult<TeamTaskList>> {
    return this.guarded(async () => {
      const { teamId, projectId, cursor, statuses, assigneeId, reviewerId, priority } = input
      const opening = await this.open(teamId, projectId)
      if (!opening.ok) return opening
      const opened = opening.data
      const { scope, store, http, knownAccess } = opened
      this.shown.set(projectId, { teamId, knownAccess })
      this.watch(scope.account, teamId)
      const answer = (list: Partial<TeamTaskList>) =>
        ok<TeamTaskList>({
          ...{ teamId, projectId, access: scope.access, connection: opened.connection },
          ...{ syncedAt: null, tasks: [], nextCursor: null, creating: [], ...list },
        })
      if (['waiting_key', 'no_access', 'locked'].includes(scope.access)) return answer({})
      const creating = [...(await this.outbox(store)).values()]
        .filter(({ stored }) => stored.command === 'create' && stored.projectId === projectId)
        .map((sent) => submissionOf(sent))

      const filter = { statuses, assigneeId, reviewerId, priority }
      const limit = Math.min(input.limit ?? PAGE_SIZE, PAGE_SIZE)
      const page = http && (await http.queryTasks(teamId, projectId, { ...filter, cursor, limit }))
      if (page?.ok) {
        const { rows, nextCursor } = page.data
        const all = !cursor && !nextCursor && !Object.values(filter).some((value) => value)
        const syncedAt = await this.keepRows(store, { teamId, projectId }, rows, all)
        const needed = new Set<string>()
        const summary = (row: ServerRow) =>
          this.summary(opened, { teamId, projectId, taskId: row.taskId }, row, needed)
        const tasks = await Promise.all(rows.map(summary))
        // What was made here and is listed already only has to be read to be known for done.
        const listed = new Set(rows.map((row) => row.taskId))
        for (const { taskId } of creating) {
          if (listed.has(taskId)) needed.add(taskId)
        }
        this.loadLater(
          rows
            .filter(({ taskId }) => needed.has(taskId))
            .map(({ taskId, revision }) => ({
              teamDir: scope.teamDir,
              ref: { teamId, projectId, taskId },
              revision,
            })),
        )
        return answer({
          ...{ syncedAt, tasks, nextCursor },
          creating: creating.filter(({ taskId }) => !listed.has(taskId)),
        })
      }
      if (page) {
        const failure = failureOf(page)
        if (failure.code === 'unsupported') return answer({ access: 'unsupported' })
        if (failure.code === 'not_found') {
          this.renewTeam(scope.account, teamId)
          return answer({ access: 'no_access' })
        }
        if (failure.code === 'signed_out') opened.connection = 'signed-out'
        else if (isUnanswered(page) || needsUpdate(page)) opened.connection = 'offline'
        else return failure
      }
      const { rows, syncedAt } = await store.readList(projectId)
      const wanted = rows
        .filter((row) => !statuses?.length || statuses.includes(row.status))
        .filter((row) => !assigneeId || row.assigneeId === assigneeId)
        .filter((row) => !reviewerId || row.reviewerId === reviewerId)
        .filter((row) => !priority || row.priority === priority)
        .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)
      const summary = (row: ServerRow) =>
        this.summary(opened, { teamId, projectId, taskId: row.taskId }, row)
      const tasks = await Promise.all(wanted.map(summary))
      return answer({ syncedAt, tasks, creating })
    })
  }

  get(input: TeamTaskRef): Promise<Outcome> {
    return this.guarded(async () => {
      const ref = refOf(input)
      const opening = await this.open(ref.teamId, ref.projectId)
      if (!opening.ok) return opening
      const opened = opening.data
      const { scope, knownAccess } = opened
      this.shown.set(ref.projectId, { teamId: ref.teamId, knownAccess })
      if (['waiting_key', 'no_access', 'locked'].includes(scope.access)) {
        return fail(accessFailures[scope.access as keyof typeof accessFailures])
      }
      this.watch(scope.account, ref.teamId)
      const read = opened.http && (await this.queued(ref, () => this.read(opened, ref)))
      if (read?.ok) return this.detail(opened, ref, read.data)
      if (read && !['offline', 'signed_out', 'client_upgrade_required'].includes(read.code))
        return read
      if (read) opened.connection = read.code === 'signed_out' ? 'signed-out' : 'offline'
      const saved = await this.load(opened, ref)
      return saved ? this.detail(opened, ref, saved) : fail(read?.code ?? 'offline')
    })
  }

  /** Reads a locked task from its first step again. */
  recheck(input: TeamTaskRef): Promise<Outcome> {
    return this.guarded(async () => {
      const ref = refOf(input)
      const opening = await this.open(ref.teamId, ref.projectId, true)
      if (!opening.ok) return opening
      const opened = opening.data
      const blocked = this.blocked(opened)
      if (blocked) return blocked
      const read = await this.queued(ref, () => this.read(opened, ref, { afresh: true }))
      return read.ok ? this.detail(opened, ref, read.data) : read
    })
  }

  inbox(): Promise<TeamTaskResult<TeamTaskInbox>> {
    return this.guarded(async () => {
      const accounts = this.options.listAccounts()
      const { teams, byTeamId } = this.options.teams.snapshot()
      for (const { teamId, instanceId } of teams) {
        // Only the notice of its removal is left.
        if (byTeamId[teamId]?.summary?.myDeviceStatus === 'removed') continue
        const account = accounts.find((a) => a.instanceId === instanceId)
        if (account?.access === 'open') this.watch(account, teamId)
      }
      const parts = await Promise.all(accounts.map((account) => this.inboxOf(account)))
      return ok({
        items: parts.flatMap((part) => part?.items ?? []),
        servers: parts.flatMap((part) => part?.server ?? []),
      })
    })
  }

  private async inboxOf(account: TeamAccount) {
    const { instanceId, accountId, access } = account
    let session = this.inboxSessions.get(instanceId)
    if (!session || !sameMember(session.account, account)) {
      session = { account, paused: false }
      this.inboxSessions.set(instanceId, session)
    }
    const paused =
      session.paused || this.options.teams.snapshot().teamLists?.[instanceId] === 'update-required'
    const ctx =
      !paused && access === 'open' ? await this.options.resolveTransport(instanceId) : null
    const answer = ctx && (await clientOf(ctx).inbox(PAGE_SIZE))
    const refusal = answer && !answer.ok ? failureOf(answer).code : null
    if (refusal === 'unsupported') return null
    if (refusal === 'client_upgrade_required') session.paused = true
    // Teams that shut this computer out are left out, and this says that there is no other.
    const rows = answer?.ok ? answer.data : refusal === 'device_not_allowed' ? [] : null
    if (rows) this.inboxes.set(instanceId, { accountId, rows, syncedAt: this.now() })
    const kept = this.inboxes.get(instanceId)
    const last = kept?.accountId === accountId ? kept : null
    const connection: TeamConnection = rows
      ? 'online'
      : access === 'signed-out'
        ? 'signed-out'
        : 'offline'
    const items: TeamTaskInboxItem[] = []
    const needed: TitleRequest[] = []
    const projects = new Map<string, Promise<TeamTaskResult<OpenProject>>>()
    for (const { revision, ...row } of last?.rows ?? []) {
      const ref = refOf(row)
      const project = `${row.teamId}/${row.projectId}`
      if (!projects.has(project)) projects.set(project, this.open(row.teamId, row.projectId))
      const opening = await projects.get(project)!
      const opened = opening.ok && opening.data.scope.access !== 'no_access' ? opening.data : null
      const saved = opened && (await this.load(opened, ref))
      const text = opened && saved && [...openTexts(opened.scope, saved, true).texts.values()][0]
      if (opened?.http && needsTitle(saved, revision)) {
        needed.push({ teamDir: opened.scope.teamDir, ref, revision })
      }
      items.push({
        ...row,
        instanceId,
        projectName:
          opened?.scope.detail?.projects.find((p) => p.projectId === row.projectId)?.name ?? null,
        title: text?.type === 16 ? text.value.title : null,
      })
    }
    this.loadLater(needed)
    const server = { instanceId, connection, syncedAt: last?.syncedAt ?? null }
    return {
      items,
      server:
        paused || refusal === 'client_upgrade_required'
          ? { ...server, updateRequired: true }
          : server,
    }
  }

  presence(input: {
    teamId: string
    projectId: string
  }): Promise<TeamTaskResult<TeamTaskPresence[]>> {
    return this.guarded(async () => {
      const { teamId, projectId } = input
      const opening = await this.open(teamId, projectId)
      if (!opening.ok) return opening
      const { http, scope, connection } = opening.data
      if (!http) return fail(connection === 'signed-out' ? 'signed_out' : 'offline')
      const answer = await http.readPresence(teamId, projectId)
      if (!answer.ok) return failureOf(answer)
      return ok(
        answer.data.map((member) => ({
          ...member,
          displayName: scope.names.get(member.accountId) ?? null,
          isMe: member.accountId === scope.account.accountId,
        })),
      )
    })
  }

  // -------------------------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------------------------

  create(input: CreateTeamTaskInput): Promise<Outcome> {
    const { teamId, projectId } = input
    const ref = { teamId, projectId, taskId: generateUuidV4() }
    // The ID is new each time it is asked, and no part of what is asked for.
    return this.command('create', { ...input, ...ref, revision: null }, input, () =>
      planCreate(input, ref.taskId),
    )
  }
  updateContent(input: UpdateTeamTaskInput): Promise<Outcome> {
    return this.command('update_content', input, input, (now) => planUpdate(input, now))
  }
  assign(input: AssignTeamTaskInput): Promise<Outcome> {
    return this.command('assign', input, input, (now) => planAssign(input, now))
  }
  claim(input: TeamTaskCommandInput): Promise<Outcome> {
    return this.command('claim', input, input, (now) => planClaim(input.revision, now))
  }
  reject(input: RejectTeamTaskInput): Promise<Outcome> {
    return this.command('reject', input, input, () => planEnd('reject', input))
  }
  reconfirm(input: ReconfirmTeamTaskInput): Promise<Outcome> {
    return this.command('reconfirm', input, input, (now) => planReconfirm(input, now))
  }
  cancel(input: CancelTeamTaskInput): Promise<Outcome> {
    return this.command('cancel', input, input, () => planEnd('cancel', input))
  }
  startManual(input: TeamTaskCommandInput): Promise<Outcome> {
    return this.command('start_manual', input, input, (now) => planStartManual(input.revision, now))
  }
  finishManual(input: FinishManualTeamTaskInput): Promise<Outcome> {
    return this.command('finish_manual', input, input, (now) => planFinishManual(input, now))
  }
  review(input: ReviewTeamTaskInput): Promise<Outcome> {
    return this.command('review', input, input, (now) => planReview(input, now))
  }
  deliver(input: DeliverTeamTaskInput): Promise<Outcome> {
    return this.command('deliver', input, input, (now) => {
      const { draft, projectId } = input
      const registered = repositoryOf(now.scope, projectId)
      const problems = deliveryProblems(draft, registered?.canonicalUrl)
      if (problems.length) return { ...fail('private_text'), deliveryProblems: problems }
      const known = [registered, ...(now.content?.repositories ?? [])].map((repo) => repo?.repoId)
      if (draft.repositories?.some(({ repoId }) => !known.includes(repoId))) {
        return fail('invalid_input', 'A repository that the task does not name')
      }
      return planDeliver(input, now)
    })
  }

  /** What `deliver` would refuse. Nothing is sent. */
  checkDelivery(
    input: TeamTaskRef & { draft: TeamTaskDeliveryDraft },
  ): Promise<TeamTaskResult<TeamTaskDeliveryProblem[]>> {
    return this.guarded(async () => {
      const scope = await this.options.teams.openProject(input.teamId, input.projectId)
      if (!scope) return fail('not_found')
      return ok(deliveryProblems(input.draft, repositoryOf(scope, input.projectId)?.canonicalUrl))
    })
  }

  private command(
    command: Command['command'],
    target: TeamTaskRef & { requestId: string; revision: number | null },
    input: { myAccountId?: string },
    plan: Command['plan'],
  ): Promise<Outcome> {
    return this.guarded(async () => {
      const { requestId, revision } = target
      const { myAccountId, ...wish } = input
      const owner = taskMember(this.options, { teamId: target.teamId, myAccountId })
      if (!owner.ok) return owner
      const member = owner.data
      const text = createHash('sha256')
        .update(JSON.stringify([command, wish]))
        .digest('hex')
      const ref = refOf(target)
      // The on-disk wish stays compatible. Only the in-memory answer spans members.
      const key = commandKey(member, text)
      return this.asked.do(requestId, key, () =>
        this.queued(ref, () =>
          this.take({ member, ref, requestId, command, wish: text, revision, plan }),
        ),
      )
    })
  }

  /** Stops the member's run on another of their computers, which is still to say that it did. */
  stopElsewhere(input: StopTeamTaskInput): Promise<TeamTaskResult> {
    return this.guarded(async () => {
      const ref = refOf(input)
      const opening = await this.open(ref.teamId, ref.projectId)
      if (!opening.ok) return opening
      const { http, connection } = opening.data
      if (!http) return fail(connection === 'signed-out' ? 'signed_out' : 'offline')
      const path = `${taskPath(ref)}/attempts/${input.attemptId}/stop`
      const answer = await http.report(path, JSON.stringify({ reasonCode: 'user_stop' }))
      this.touch(ref)
      return answer.ok ? ok(undefined) : failureOf(answer)
    })
  }

  private current(member: TeamAccount): boolean {
    return currentMember(this.options, member)
  }

  private async take(asked: Command): Promise<Outcome> {
    // A commit to one of the chains after they were read makes the server refuse what was signed.
    let begunIn: string | null = null
    for (let signings = 0; signings < 3; signings++) {
      if (!this.current(asked.member)) return fail('account_changed')
      const opening = await this.open(asked.ref.teamId, asked.ref.projectId, true)
      if (!opening.ok) return opening
      const opened = opening.data
      if (!sameMember(asked.member, opened.scope.account)) return fail('account_changed')
      // Each account has a folder of its own. What one was asked to sign is not for another.
      begunIn ??= opened.scope.teamDir
      if (opened.scope.teamDir !== begunIn) return fail('account_changed')
      const blocked = this.blocked(opened)
      const { store } = opened
      const isNew = asked.revision === null
      // Even offline, a retry may already have an outstanding receipt in memory.
      if (blocked && !(isNew && this.outboxes.has(store))) return blocked
      const outbox = await this.outbox(store)
      let sent = outbox.get(asked.requestId)
      // A poll may have settled this request while the retry waited for the project.
      if (!sent && isNew) {
        const key = commandKey(asked.member, asked.wish)
        const recovered = this.asked.recovered(asked.requestId, key)
        if (recovered) return recovered
      }
      if (sent && sent.stored.wish !== asked.wish) {
        return fail('invalid_input', 'The request ID belongs to something else')
      }
      if (blocked) return sent ? fail('unconfirmed') : blocked
      const ref = sent ? refOf(sent.stored) : asked.ref
      let saved: SavedTask | null = null
      if (sent || !isNew) {
        const read = await this.read(opened, ref)
        if (read.ok) saved = read.data
        else if (!isNew) return read
        else if (read.code !== 'not_found') return fail('unconfirmed')
      }
      if (saved?.stored.lock) return lockedBy(saved.stored.lock)
      const fate = sent && fateOf(sent.stored, saved?.history ?? null)
      if (sent && fate !== 'open') {
        await this.forget(store, outbox, sent)
        return fate === 'taken' ? this.detail(opened, ref, saved!) : changedTo(saved!)
      }
      if (!this.current(asked.member)) return fail('account_changed')
      const pending = !!sent
      if (!sent) {
        const plan = this.planned(opened, saved, asked)
        if (!('body' in plan)) return plan
        const { text } = plan
        if (
          asked.command === 'create' &&
          text?.type === 16 &&
          text.value.resourcesVersion === null
        ) {
          // Keep the original wish for retries. Only the signed copy records the checked table.
          const { resourcesVersion } = opened.scope
          if (resourcesVersion && resourcesVersion > 0)
            text.value = { ...text.value, resourcesVersion }
        }
        const signed = this.signed(opened.scope, ref, saved, plan)
        if (!signed.ok) return signed
        const { requestId, command, wish } = asked
        const since = this.now()
        sent = {
          stored: {
            ...{ version: 1, requestId, ...ref, command, wish, ...signed.data },
            ...{ since, lastSentAt: since },
          },
          state: 'sending',
        }
        outbox.set(requestId, sent)
      }
      const answer = await this.send(opened, sent)
      // A new command that never left can be cancelled. An earlier send still needs a receipt.
      if (!answer && !pending) {
        await this.forget(store, outbox, sent)
        return fail('account_changed')
      }
      if (!answer || !this.current(asked.member)) {
        sent.state = 'unconfirmed'
        return fail('unconfirmed')
      }
      if (answer.ok) {
        // The answer proves nothing. The step has to be among the task's, with its receipt.
        const read = await this.read(opened, ref)
        if (read.ok && read.data.stored.lock) return lockedBy(read.data.stored.lock)
        if (read.ok && fateOf(sent.stored, read.data.history) === 'taken') {
          await this.forget(store, outbox, sent)
          return this.detail(opened, ref, read.data)
        }
      }
      this.touch(ref)
      if (needsUpdate(answer)) {
        // A previous send may still need reconciliation by the updated client.
        sent.state = 'unconfirmed'
        return fail('client_upgrade_required')
      }
      if (answer.ok || isUnanswered(answer)) {
        sent.state = 'unconfirmed'
        return fail('unconfirmed', answer.ok ? 'Not among the steps' : answer.message)
      }
      await this.forget(store, outbox, sent)
      if (answer.errorCode === 'rekey_pending') this.renewTeam(opened.scope.account, ref.teamId)
      const stale = answer.errorCode === 'chain_conflict' || answer.errorCode === 'stale_epoch'
      if (!stale) return failureOf(answer)
    }
    return fail('service', 'The team or the project changed each time')
  }

  /** The step to sign, or why there is none. */
  private planned(
    opened: OpenProject,
    saved: SavedTask | null,
    asked: Command,
  ): StepPlan | TeamTaskFailure {
    const { scope } = opened
    const { newestTeam, newestProject } = scope.chains!
    const me = hexId(scope.account.accountId)
    if (!saved) {
      // Only `planCreate` takes this path, and it does not look at a task.
      const plan = asked.plan({ scope } as TaskStanding)
      if (typeof plan === 'string') return fail(plan)
      if (!('body' in plan)) return plan
      const { assignee, reviewer } = plan.fields ?? {}
      if ((assignee || reviewer) && !lead(newestProject, newestTeam, me)) return fail('not_allowed')
      for (const person of [assignee, reviewer]) {
        if (person && !active(newestProject, newestTeam, hex(person))) return fail('not_found')
      }
      return plan
    }
    const now = standingOf(opened, saved)
    if (!now) return fail('service', 'The task was not read')
    const { status, revision } = now.server
    if (revision !== asked.revision) return changedTo(saved)
    if (!allowedCommands(now).includes(asked.command as TeamTaskCommand)) {
      const mayStart = asked.command === 'start_manual' && status === 'assigned'
      return fail(mayStart && now.history.assignee === me ? 'needs_reconfirm' : 'not_allowed')
    }
    const plan = asked.plan(now)
    return typeof plan === 'string' ? fail(plan) : plan
  }

  private signed(
    scope: TeamProjectScope,
    ref: TeamTaskRef,
    saved: SavedTask | null,
    plan: StepPlan,
  ): TeamTaskResult<Pick<StoredSubmission, 'write' | 'step'>> {
    const before = saved && { history: saved.history!, server: saved.stored.server! }
    try {
      return ok(signStep(scope, ref, before, plan, this.now()))
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error
      // Everything else was checked before, so it is the text that does not fit.
      return fail(error.code === 'commit_forbidden' ? 'not_allowed' : 'invalid_input', error.code)
    }
  }

  /** Sends a command, a few times when nothing answers: the server does the same bytes once. */
  private async send(
    { http, store, scope }: OpenProject,
    sent: Sent,
  ): Promise<TeamHttpResult<unknown> | undefined> {
    sent.state = 'sending'
    let answer: TeamHttpResult<unknown> | undefined
    for (const pause of [0, 1_000, 3_000]) {
      if (pause) await this.wait(pause)
      if (!this.current(scope.account)) return answer
      sent.stored.lastSentAt = this.now()
      // Written first: after a crash it is still known that something may have been sent.
      await store.writeSubmission(sent.stored)
      if (!this.current(scope.account)) return answer
      answer = await http!.write(sent.stored.write)
      if (answer.ok || !isUnanswered(answer)) return answer
    }
    return answer!
  }

  private async forget(store: TaskStore, outbox: Map<string, Sent>, sent: Sent): Promise<void> {
    outbox.delete(sent.stored.requestId)
    await store.removeSubmission(sent.stored.requestId)
  }

  /** What was sent from this computer and never answered, a crash included. */
  private outbox(store: TaskStore): Promise<Map<string, Sent>> {
    let outbox = this.outboxes.get(store)
    if (!outbox) {
      outbox = store
        .readSubmissions()
        .then(
          (all) =>
            new Map(
              all.map((stored) => [stored.requestId, { stored, state: 'unconfirmed' as const }]),
            ),
        )
      this.outboxes.set(store, outbox)
      outbox.catch(() => this.outboxes.delete(store))
    }
    return outbox
  }

  /** A form still waiting for its receipt must keep its request ID even if this read fails. */
  private async createdTask(
    member: TeamAccount,
    ref: TeamTaskRef,
    step: StoredSubmission['step'],
  ): Promise<Outcome> {
    const result = await this.guarded<TeamTaskDetail>(async () => {
      const read = await this.fresh(ref)
      if (!read.ok) return read
      const { scope, saved } = read.data
      if (!sameMember(scope.account, member) || fateOf({ step }, saved.history) !== 'taken') {
        return fail('unconfirmed')
      }
      return this.detail(read.data, ref, saved)
    })
    return result.ok && this.current(member) ? result : fail('unconfirmed')
  }

  /** Drops what is known by now to have been taken, or never will be. */
  private async settle(
    store: TaskStore,
    ref: TeamTaskRef,
    history: TaskHistory | null,
    member: TeamAccount,
  ) {
    const outbox = await this.outbox(store)
    for (const sent of [...outbox.values()]) {
      if (sent.state !== 'unconfirmed' || sent.stored.taskId !== ref.taskId) continue
      const old = this.now() - sent.stored.lastSentAt >= LOST_AFTER_MS
      const fate = fateOf(sent.stored, history)
      if (fate === 'open' && !old) continue
      if (fate === 'taken' && sent.stored.command === 'create') {
        // Keep only the identity and receipt. The task may have changed by the next click.
        const { requestId, wish, step } = sent.stored
        const original = refOf(sent.stored)
        this.asked.remember(requestId, commandKey(member, wish), () =>
          this.createdTask(member, original, step),
        )
      }
      await this.forget(store, outbox, sent)
      this.touch(ref)
    }
  }

  private async settleAll(teamId: string): Promise<void> {
    for (const [store, pending] of this.outboxes) {
      const outbox = await pending
      for (const { stored, state } of [...outbox.values()]) {
        if (stored.teamId !== teamId || state !== 'unconfirmed') continue
        const ref = refOf(stored)
        const opening = await this.open(ref.teamId, ref.projectId)
        if (!opening.ok || !opening.data.http) return
        const { data: opened } = opening
        // Only the member's own task history may settle their outbox.
        if (opened.store !== store) continue
        const read = await this.queued(ref, () => this.read(opened, ref))
        if (!read.ok && read.code === 'not_found') {
          await this.settle(store, ref, null, opened.scope.account)
        }
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // One task, checked
  // -------------------------------------------------------------------------------------------

  /** The task as the server has it now, checked. For what is about to be signed or run. */
  async fresh(ref: TeamTaskRef): Promise<TeamTaskResult<FreshTask>> {
    const opening = await this.open(ref.teamId, ref.projectId, true)
    if (!opening.ok) return opening
    const opened = opening.data
    const blocked = this.blocked(opened)
    if (blocked) return blocked
    const read = await this.queued(ref, () => this.read(opened, ref))
    if (!read.ok) return read
    if (read.data.stored.lock) return lockedBy(read.data.stored.lock)
    const standing = standingOf(opened, read.data)
    if (!standing) return fail('service', 'The task was not read')
    return ok({ ...opened, ...standing, http: opened.http!, ref, saved: read.data })
  }

  private async load({ store, scope }: OpenProject, ref: TeamTaskRef): Promise<SavedTask | null> {
    const key = `${scope.teamDir}|${taskKey(ref)}`
    const known = this.saved.get(key)
    if (known) return known
    const saved = await store.readTask(ref, this.now())
    if (saved) this.remember(key, saved)
    return saved
  }
  private remember(key: string, saved: SavedTask) {
    this.saved.delete(key)
    this.saved.set(key, saved)
    if (this.saved.size > CACHED_TASKS) this.saved.delete(this.saved.keys().next().value!)
  }

  /** Reads what is new of a task and checks it, in the task's turn. */
  private async read(
    opened: OpenProject,
    ref: TeamTaskRef,
    how: { afresh?: boolean; contentOnly?: boolean; initial?: ServerDetail } = {},
  ): Promise<TeamTaskResult<SavedTask>> {
    const before = await this.load(opened, ref)
    if (before?.stored.lock && !how.afresh) return ok(before)
    for (let again = false; ; again = true) {
      if (!opened.http || !opened.scope.chains) {
        return opened.scope.failed ? failureOf(opened.scope.failed) : fail('offline')
      }
      const answer = !again && how.initial ? ok(how.initial) : await opened.http.getTask(ref)
      if (!answer.ok) return failureOf(answer)
      const found = await this.check(opened, ref, before, answer.data, how)
      if (found.ok) return ok(await this.keep(opened, ref, before, found.data, how.contentOnly))
      if (again) {
        if (!found.lock) return fail('service', found.message)
        return ok(await this.lock(opened, ref, before, found.lock, found.step))
      }
      // What was written while it was read, or since the chains and the receipt keys were, only
      // looks wrong once.
      const opening = await this.open(ref.teamId, ref.projectId, true, true)
      if (!opening.ok) return opening
      if (opening.data.scope.teamDir !== opened.scope.teamDir) return fail('account_changed')
      if (opening.data.scope.access === 'locked') return fail('scope_locked')
      // The caller goes on with what was just read, new names and heads included.
      Object.assign(opened, opening.data)
    }
  }

  private async check(
    { scope, http }: OpenProject,
    ref: TeamTaskRef,
    before: SavedTask | null,
    { task, content, steps: given }: ServerDetail,
    { afresh = false, contentOnly = false }: { afresh?: boolean; contentOnly?: boolean },
  ): Promise<
    | { ok: true; data: { stored: StoredTask & { server: ServerTask }; history: TaskHistory } }
    | { ok: false; lock: FoundWrong; step?: ServerStep }
    | { ok: false; lock: null; message: string }
  > {
    const bad = (reason: TeamTaskLock['reason'], seq: number, code: Reason) => ({
      ok: false as const,
      lock: { reason, seq, code },
      ...(given[seq - 1] ? { step: given[seq - 1] } : {}),
    })
    const torn = (message: string) => ({ ok: false as const, lock: null, message })
    const chains: ScopeStates = scope.chains!
    const known = before?.stored.steps ?? []
    for (const [i, { body }] of known.entries()) {
      if (!given[i]) return bad('rollback', i + 1, 'chain_conflict')
      if (toBase64(given[i].body) !== body) return bad('fork', i + 1, 'chain_conflict')
    }
    const steps = [...known]
    let history = afresh ? null : (before?.history ?? null)
    for (const step of given.slice(history?.steps.length ?? 0)) {
      const seq = (history?.steps.length ?? 0) + 1
      try {
        const { receipt } = step
        const task = uuidToBytes(ref.taskId)
        history = receiveStep(chains, task, history, step, receipt, scope.receiptKeys)
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error
        return error.code === 'sync_required' ? torn(error.code) : bad('invalid', seq, error.code)
      }
      const stored = storedStep(step, history.steps.at(-1)!.account)
      // A text that came with it before was checked against the same bytes.
      steps[seq - 1] = { ...stored, ...(steps[seq - 1]?.object ? steps[seq - 1] : {}) }
      await breathe()
    }
    if (!history) return torn('A task without steps')
    if (task.revision < history.revision) return torn('The steps are newer than the task')

    const missing = history.steps.filter(
      ({ event, head }) =>
        event.object &&
        !steps[head[0] - 1]!.object &&
        (event.object.type !== TaskObject.content || head[0] === contentStep(history)),
    )
    const texts = await Promise.all(
      missing.map(async (step) => {
        const [seq] = step.head
        if (step.event.object!.type === TaskObject.content) {
          return { step, object: content.version === history.content.version ? content : null }
        }
        const answer = contentOnly ? null : await http!.getObject(ref, seq)
        return { step, object: answer?.ok ? answer.data : undefined }
      }),
    )
    for (const { step, object } of texts) {
      const [seq] = step.head
      if (object === null) return torn('The text is not the one the last step wrote')
      if (!object) continue
      try {
        receiveObject(chains, step, object)
        steps[seq - 1] = { ...steps[seq - 1]!, object: storedObject(object) }
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error
        return bad('invalid', seq, error.code)
      }
    }
    const stored = {
      ...{ version: 1 as const, steps, lock: null, contradiction: null },
      ...{ server: task, syncedAt: this.now() },
    }
    const { wrong } = openTexts(scope, { stored, history })
    return wrong ? bad('invalid', wrong, 'invalid_object') : { ok: true, data: { stored, history } }
  }

  private async keep(
    { store, scope }: OpenProject,
    ref: TeamTaskRef,
    before: SavedTask | null,
    now: SavedTask,
    ahead = false,
  ): Promise<SavedTask> {
    const facts = ({ steps, lock, server }: StoredTask) => JSON.stringify([steps, lock, server])
    const changed = !before || facts(before.stored) !== facts(now.stored)
    if (changed) await store.writeTask(ref, now.stored)
    this.remember(`${scope.teamDir}|${taskKey(ref)}`, now)
    if (changed) this.touch(ref, ahead ? LOADED_DELAY_MS : CHANGE_DELAY_MS)
    await this.settle(store, ref, now.history, scope.account)
    return now
  }

  /** Keeps what was verified, beside what the server says instead. */
  private async lock(
    opened: OpenProject,
    ref: TeamTaskRef,
    before: SavedTask | null,
    { reason, seq, code }: FoundWrong,
    step?: ServerStep,
  ): Promise<SavedTask> {
    this.options.log.error(`Task ${ref.taskId}: ${reason} at step ${seq}`)
    const stored: StoredTask = {
      ...(before?.stored ?? emptyTask()),
      lock: { reason, seq, detectedAt: this.now() },
      contradiction: step ? storedStep(step, '') : null,
    }
    const kept = await this.keep(opened, ref, before, { stored, history: before?.history ?? null })
    const { ctx, chains } = opened.scope
    const known = before?.stored.lock
    // One that was checked again and is still wrong is no news.
    if (ctx && chains && !(known?.reason === reason && known.seq === seq)) {
      const [last, hash] = chains.newestProject.head!
      const head = { seq: last, hash: toBase64(hash) }
      // Nothing in it tells the tasks of a project apart, so one speaks for all of them.
      const report = [opened.scope.teamDir, ref.projectId, code, last, head.hash].join('|')
      if (!this.alarmed.has(report)) {
        this.alarmed.add(report)
        reportAlarm(ctx, ref.teamId, { reason: code, projectId: ref.projectId, head })
      }
    }
    return kept
  }

  private async detail(opened: OpenProject, ref: TeamTaskRef, saved: SavedTask): Promise<Outcome> {
    const { scope, connection, store } = opened
    const { texts, wrong } = openTexts(scope, saved)
    if (wrong && !saved.stored.lock) {
      // Its key came after it was checked, and does not open it.
      saved = await this.lock(opened, ref, saved, {
        ...{ reason: 'invalid', seq: wrong, code: 'invalid_object' },
      })
    }
    const { stored, history } = saved
    if (!stored.server) {
      return stored.lock ? lockedBy(stored.lock) : fail('service', 'The task was not read')
    }
    const submission = await this.submission(store, ref)
    const known = { stored: { ...stored, server: stored.server }, history }
    return ok(detailOf(scope, connection, ref, known, texts, submission))
  }

  private async submission(store: TaskStore, ref: TeamTaskRef): Promise<TeamTaskSubmission | null> {
    const sent = [...(await this.outbox(store)).values()].findLast(
      ({ stored }) => stored.taskId === ref.taskId,
    )
    return sent ? submissionOf(sent) : null
  }

  /** A row of a list, with what is known of the task here. */
  private async summary(
    opened: OpenProject,
    ref: TeamTaskRef,
    row: ServerRow,
    needed?: Set<string>,
  ) {
    const { scope, store } = opened
    const saved = await this.load(opened, ref)
    const server = saved?.stored.server ?? null
    const locked = Boolean(saved?.stored.lock)
    const current = server && server.revision >= row.revision ? server : null
    if (needed && needsTitle(saved, row.revision)) needed.add(ref.taskId)
    const texts: TaskTexts = saved ? openTexts(scope, saved, true).texts : new Map()
    // A locked task stays as it was last verified, whatever the server says of it since.
    const shown = (locked && server) || current || row
    return summaryOf(scope, ref, saved, shown, texts, await this.submission(store, ref))
  }

  /** Queue a whole page together, once all the cache lookups have finished. */
  private loadLater(items: TitleRequest[]): void {
    for (const item of items) {
      const key = `${item.teamDir}|${taskKey(item.ref)}`
      const pending = this.toLoad.get(key)
      if (!pending || pending.revision <= item.revision) this.toLoad.set(key, item)
    }
    if (!this.loading && this.toLoad.size) void this.loadNext()
  }

  private async loadNext(): Promise<void> {
    this.loading = true
    // Probe an older server just once while draining this queue.
    const limits = new Map<string, number>()
    try {
      while (this.toLoad.size && !this.stopped) {
        const { teamDir, ref } = this.toLoad.values().next().value!
        const { teamId, projectId } = ref
        const limit = limits.get(teamDir) ?? BATCH_SIZE
        const times = limit ? this.batches : this.loads
        const max = limit ? BATCHES_PER_MINUTE : LOADS_PER_MINUTE
        const free = times.length < max ? 0 : times[0]! + 60_000
        const delay = Math.max(free, this.loadsFrom) - this.now()
        if (delay > 0) {
          await this.wait(Math.min(delay, 60_000))
          continue
        }

        // Each project has its own verified history and keys, even within one team.
        const batch: TitleRequest[] = []
        for (const [key, item] of this.toLoad) {
          if (
            item.teamDir !== teamDir ||
            item.ref.projectId !== projectId ||
            item.ref.teamId !== teamId
          ) {
            continue
          }
          batch.push(item)
          this.toLoad.delete(key)
          if (batch.length === (limit || 1)) break
        }
        try {
          const refs = batch.map((item) => item.ref)
          await this.queued(refs, async () => {
            const opening = await this.open(teamId, projectId)
            if (!opening.ok || this.stopped) return
            const { scope } = opening.data
            if (
              !scope.ctx ||
              !scope.chains ||
              scope.teamDir !== teamDir ||
              ['no_access', 'waiting_key', 'locked'].includes(scope.access)
            )
              return
            // Another list or the inbox may have read these while this batch waited.
            const saved = await Promise.all(refs.map((ref) => this.load(opening.data, ref)))
            const needed = batch.filter((item, i) => needsTitle(saved[i] ?? null, item.revision))
            if (!needed.length || this.stopped) return
            if (times.length === max) times.shift()
            times.push(this.now())
            const http = TaskHttpClient.forTitles(scope.ctx)
            await this.readTitles({ ...opening.data, http }, needed, limits)
          })
        } catch (error) {
          this.options.log.warn('Team tasks could not be read', error)
        }
      }
    } finally {
      this.loading = false
    }
  }

  private async readTitles(
    opened: OpenProject & { http: TaskHttpClient },
    items: TitleRequest[],
    limits: Map<string, number>,
  ): Promise<void> {
    const { teamDir } = opened.scope
    const retry = (tasks: TitleRequest[], after?: number) => {
      if (after) this.loadsFrom = Math.max(this.loadsFrom, this.now() + after)
      this.loadLater(tasks)
    }
    const { teamId, projectId } = items[0]!.ref
    const answer =
      limits.get(teamDir) === 0
        ? null
        : await opened.http.readTasks(
            teamId,
            projectId,
            items.map(({ ref }) => ref.taskId),
          )
    if (answer && !answer.ok) {
      if (answer.status === 429) {
        retry(items, failureOf(answer).retryAfterMs ?? MAX_BACKOFF_MS)
      } else if (!answer.fromServer && (answer.status === 404 || answer.status === 405)) {
        limits.set(teamDir, 0)
        retry(items)
      } else if (
        answer.status === 0 &&
        items.length > 1 &&
        answer.message === 'Instance response exceeded size limit'
      ) {
        // The pinned transport caps a response at 2 MiB, less than twenty long histories.
        limits.set(teamDir, Math.ceil(items.length / 2))
        retry(items)
      }
      return
    }
    for (const item of items) {
      const { ref } = item
      const initial = answer?.data.get(ref.taskId)
      if (answer && !initial) continue
      try {
        // A second check can refresh the project for this task alone.
        const read = await this.read({ ...opened }, ref, { contentOnly: true, initial })
        if (!read.ok && read.code === 'too_many_requests') {
          retry([item], read.retryAfterMs ?? MAX_BACKOFF_MS)
        }
      } catch (error) {
        this.options.log.warn('A team task could not be read', error)
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // The project, the server and the window
  // -------------------------------------------------------------------------------------------

  private async open(
    teamId: string,
    projectId: string,
    pull = false,
    renewReceiptKeys = false,
  ): Promise<TeamTaskResult<OpenProject>> {
    const { teams } = this.options
    let scope = await teams.openProject(teamId, projectId, pull, renewReceiptKeys)
    const knownAccess = accessOf(scope)
    // A key that has come since, or a project never read here, is only known after a sync.
    const unread = scope?.ctx && !scope.keysUnread && !pull
    if (unread && (!scope!.chains || scope!.access === 'waiting_key') && scope!.device) {
      scope = await teams.openProject(teamId, projectId, true)
    }
    if (!scope) return fail('not_found')
    if (scope.keysUnread) return fail('keyring_unavailable')
    const { ctx, failed, account, teamDir } = scope
    const store = this.storeOf(teamDir)
    if (scope.access === 'no_access' && hasLeft(scope)) {
      await this.leaveProject(teamId, projectId, teamDir)
      this.options.left(teamDir, projectId)
    }
    return ok({
      ...{ scope, knownAccess, store },
      connection:
        ctx && !failed ? 'online' : account.access === 'signed-out' ? 'signed-out' : 'offline',
      http: ctx && clientOf(ctx),
    })
  }

  private storeOf(teamDir: string): TaskStore {
    const store = this.stores.get(teamDir) ?? new TaskStore(teamDir)
    this.stores.set(teamDir, store)
    return store
  }

  /** The member is no longer in the project, whatever was read of its record before. */
  leftProject(teamId: string, projectId: string, teamDir: string): void {
    this.leaveProject(teamId, projectId, teamDir).catch((error: unknown) =>
      this.options.log.error('Team tasks could not be deleted', error),
    )
  }

  /** The team's folder was emptied, its keys included. Nothing of its tasks is left behind. */
  leftTeam(teamId: string, teamDir: string): void {
    this.polls.get(teamId)?.abort()
    this.afterwards(`${teamId}/`, async () => {
      const store = this.stores.get(teamDir) ?? new TaskStore(teamDir)
      this.stores.delete(teamDir)
      this.outboxes.delete(store)
      for (const key of this.saved.keys()) {
        if (key.startsWith(`${teamDir}|`)) this.saved.delete(key)
      }
      await store.removeAll()
    })
  }

  /** Runs once what was already going on for these tasks is over, and may have saved something. */
  private afterwards(prefix: string, run: () => Promise<void>): void {
    const busy = [...this.queues].flatMap(([key, work]) => (key.startsWith(prefix) ? work : []))
    Promise.all(busy)
      .then(run)
      .catch((error: unknown) => this.options.log.error('Team tasks could not be deleted', error))
  }

  /** Nothing of a project stays on the computer of somebody who is no longer in it. */
  private async leaveProject(teamId: string, projectId: string, teamDir: string): Promise<void> {
    const store = this.storeOf(teamDir)
    const clear = () => this.clearProject(store, teamDir, projectId)
    await clear()
    this.afterwards(`${teamId}/${projectId}/`, clear)
  }

  private async clearProject(store: TaskStore, teamDir: string, projectId: string): Promise<void> {
    for (const key of this.saved.keys()) {
      if (key.startsWith(`${teamDir}|`) && key.includes(`/${projectId}/`)) this.saved.delete(key)
    }
    const outbox = await this.outbox(store)
    for (const sent of [...outbox.values()]) {
      if (sent.stored.projectId === projectId) await this.forget(store, outbox, sent)
    }
    await store.removeProject(projectId)
  }

  private blocked({ scope, connection, http }: OpenProject): TeamTaskFailure | null {
    if (scope.access !== 'ready') return fail(accessFailures[scope.access])
    if (connection === 'signed-out') return fail('signed_out')
    if (scope.failed) return failureOf(scope.failed)
    return http && scope.chains && scope.device ? null : fail('offline')
  }

  private keepRows(
    store: TaskStore,
    project: Omit<TeamTaskRef, 'taskId'>,
    rows: ServerRow[],
    all: boolean,
  ): Promise<number> {
    const { projectId } = project
    return this.queued({ ...project, taskId: 'list' }, async () => {
      const syncedAt = this.now()
      const before = (await store.readList(projectId)).rows
      const merged = new Map([...(all ? [] : before), ...rows].map((row) => [row.taskId, row]))
      for (const row of merged.values()) {
        const over = isClosed(row) && syncedAt - row.updatedAt > CLOSED_KEPT_MS
        if (over) merged.delete(row.taskId)
      }
      await store.writeList(projectId, { version: 1, rows: [...merged.values()], syncedAt })
      for (const row of before) {
        if (isClosed(row) && !merged.has(row.taskId)) await store.removeTask({ ...project, ...row })
      }
      return syncedAt
    })
  }

  /** Learns what the server already knows: a new key, a removal. */
  private renewTeam({ instanceId }: TeamAccount, teamId: string): void {
    const { teams, log } = this.options
    teams
      .act(teamId, () => teams.syncTeam(instanceId, teamId))
      .catch((error: unknown) => log.warn('A team could not be read again', error))
  }

  /** Follows a team's changes from the first time a window asks about it. */
  private watch(account: TeamAccount, teamId: string): void {
    if (this.stopped || this.polls.has(teamId)) return
    if (this.options.teams.snapshot().byTeamId[teamId]?.summary?.updateRequired) return
    const stop = new AbortController()
    this.polls.set(teamId, stop)
    this.poll(account, teamId, stop.signal)
      .catch((error: unknown) => this.options.log.error('Following a team failed', error))
      .finally(() => this.polls.delete(teamId))
  }
  private async poll(account: TeamAccount, teamId: string, signal: AbortSignal): Promise<void> {
    let cursor = 0
    let failures = 0
    let seenAt = -Infinity
    while (!signal.aborted) {
      const ctx = await this.options.resolveTransport(account.instanceId)
      // Whoever signed in since asks for themselves.
      if (ctx && ctx.accountId !== account.accountId) return
      if (ctx && this.now() - seenAt >= PRESENCE_MS) {
        seenAt = this.now()
        void this.showPresence(ctx, account, teamId)
      }
      const answer = ctx && (await clientOf(ctx).poll(teamId, cursor, signal))
      if (signal.aborted) return
      if (!answer?.ok) {
        const { code, retryAfterMs = 0 } = answer ? failureOf(answer) : fail('offline')
        // The member or this computer is out of it, or the team is gone. Its history tells.
        const isOut = code === 'not_found' || code === 'device_not_allowed'
        if (isOut) this.renewTeam(account, teamId)
        if (code === 'client_upgrade_required') return
        if (isOut || code === 'unsupported' || code === 'not_allowed') return
        if (++failures === 1) this.touchTeam(teamId)
        const backoff = Math.min(1_000 * 2 ** (failures - 1), MAX_BACKOFF_MS)
        const jitter = 0.5 + Math.random() / 2
        await this.wait(Math.max(retryAfterMs, backoff * jitter))
        continue
      }
      const { reset, changes } = answer.data
      if (changes.length) await this.wait(Math.random() * SPREAD_MS)
      if (signal.aborted) return
      if (reset || failures) this.touchTeam(teamId)
      for (const { projectId, taskId } of changes) this.touch({ teamId, projectId, taskId })
      cursor = answer.data.cursor
      failures = 0
      await this.settleAll(teamId)
    }
  }

  /** Tells the team that this computer is there. The next time is soon, so a failure is no news. */
  private async showPresence(ctx: TeamTransportContext, account: TeamAccount, teamId: string) {
    const { devices = [] } = this.options.teams.snapshot().byTeamId[teamId] ?? {}
    const device = devices.find((d) => d.isCurrentDevice && !d.revoked)
    if (!device) return
    try {
      const standing = await this.options.standing(account)
      await clientOf(ctx).sendPresence(teamId, device.deviceId, standing)
    } catch (error) {
      this.options.log.warn('This computer could not be shown to its team', error)
    }
  }

  private touchTeam(teamId: string): void {
    const { projects = [] } = this.options.teams.snapshot().byTeamId[teamId] ?? {}
    for (const { projectId } of projects) this.touch({ teamId, projectId, taskId: null })
  }
  /** Tells the windows soon, and once for what changes together. */
  private touch(
    { teamId, projectId, taskId }: Omit<TeamTaskRef, 'taskId'> & { taskId: string | null },
    delay = CHANGE_DELAY_MS,
  ) {
    if (this.stopped) return
    const before = this.changes.get(projectId)
    const known = before ? before.taskIds : []
    const taskIds = taskId && known ? [...new Set([...known, taskId])] : null
    this.changes.set(projectId, { teamId, projectId, taskIds })
    if (this.changeTimers.has(delay)) return
    const tell = () => {
      this.changeTimers.delete(delay)
      const changes = [...this.changes.values()]
      this.changes.clear()
      for (const change of changes) this.options.changed(change)
    }
    this.changeTimers.set(delay, setTimeout(tell, delay))
  }

  /** One request after another for the same task, so that each begins where the last one ended. */
  private queued<T>(ref: TeamTaskRef | TeamTaskRef[], run: () => Promise<T>): Promise<T> {
    // Reserve each task before sending the batch so it cannot overwrite a newer single read.
    const keys = (Array.isArray(ref) ? ref : [ref]).map(taskKey)
    const result = Promise.all(keys.map((key) => this.queues.get(key))).then(run)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    for (const key of keys) this.queues.set(key, settled)
    void settled.then(() => {
      for (const key of keys) {
        if (this.queues.get(key) === settled) this.queues.delete(key)
      }
    })
    return result
  }

  private async guarded<T>(run: () => Promise<TeamTaskResult<T>>): Promise<TeamTaskResult<T>> {
    if (!this.options.enabled) return fail('unsupported')
    try {
      return await run()
    } catch (error) {
      if (error instanceof KeyringUnavailableError) return fail('keyring_unavailable')
      this.options.log.error('A request for team tasks failed', error)
      return fail('service', error instanceof Error ? error.message : String(error))
    }
  }
}

const clientOf = (ctx: TeamTransportContext) =>
  new TaskHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)

const lockedBy = (lock: TeamTaskLock): TeamTaskFailure => ({ ...fail('task_locked'), lock })
function changedTo({ stored }: SavedTask): TeamTaskFailure {
  const { status, revision } = stored.server!
  return { ...fail('task_changed'), current: { status, revision } }
}

function submissionOf({ stored, state }: Sent): TeamTaskSubmission {
  const { requestId, command, since } = stored
  return { ...refOf(stored), requestId, command, state, since }
}

/** Whether a step that was sent is among the task's, or its place was taken by another. */
function fateOf({ step }: Pick<StoredSubmission, 'step'>, history: TaskHistory | null) {
  const there = history?.steps[step.seq - 1]
  if (!there) return 'open'
  return hex(there.head[1]) === step.hash ? 'taken' : 'gone'
}

function standingOf({ scope, connection }: OpenProject, saved: SavedTask): TaskStanding | null {
  const { stored, history } = saved
  if (!history || !stored.server) return null
  const text = openTexts(scope, saved, true).texts.get(contentStep(history))
  const content = text?.type === 16 ? text.value : null
  return { scope, connection, history, server: stored.server, content }
}

/** Known from the project's own record, not from a server that has nothing to say of it. */
function hasLeft({ chains, account }: TeamProjectScope): boolean {
  const me = hexId(account.accountId)
  if (!chains || chains.newestProject.members.has(me)) return false
  return [...chains.project.values()].some((state) => state.members.has(me))
}
