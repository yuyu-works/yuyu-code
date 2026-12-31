// What the task pages know: each project's tasks, the tasks a page shows, this computer's runs,
// and what was typed and not sent yet. It is read while a page shows it, and again whenever the
// main process says that it changed.

import { useCallback, useEffect, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { randomId } from '@shared/random-id'
import type { TeamToolConfirmationRequest } from '@shared/team-isolation'
import {
  TEAM_TASK_STATUSES,
  type LocalRepoBindingRecord,
  type TeamDetailSnapshot,
  type TeamProjectSummary,
  type TeamSummary,
  type TeamTaskAttempt,
  type TeamTaskCommandInput,
  type TeamTaskDeliveryDraft,
  type TeamTaskDetail,
  type TeamTaskErrorCode,
  type TeamTaskFailure,
  type TeamTaskInboxItem,
  type TeamTaskList,
  type TeamTaskListInput,
  type TeamTaskLocalResult,
  type TeamTaskPermission,
  type TeamTaskPresence,
  type TeamTaskPriority,
  type TeamTaskRef,
  type TeamTaskResult,
  type TeamTaskRun,
  type TeamTasksApi,
  type TeamTasksChange,
  type TeamTaskSummary,
} from '@shared/teams'
import { isPageHidden, subscribePageVisibility } from '@renderer/lib/page-visibility'
import { useTeamsStore } from '@renderer/stores/teams'
import { ask, taskClient } from './client'
import {
  isClosed,
  isMine,
  lastDecline,
  mayGoOn,
  taskProjects,
  turnOf,
  type ReadWith,
  type ResultCode,
  type TaskFilter,
} from './model'
import type { TaskTranslate } from './text'

/** Neither data nor an error: not read yet. Data with an error: the last known, as reading failed. */
export interface Reading<T> {
  data: T | null
  error: TeamTaskErrorCode | null
}

const UNREAD: Reading<never> = { data: null, error: null }

export interface TaskDraft {
  repositories?: import('@shared/teams').TeamTaskRepository[]
  title: string
  description: string
  acceptance: string
  assigneeId: string | null
  reviewerId: string | null
  permission: TeamTaskPermission
  priority: TeamTaskPriority
  /** Which version of the task a change of it started from. */
  base: number | null
}

/** A result as it is being checked. What is switched off keeps its text and is not sent. */
export interface ResultDraft extends ResultCode {
  summary: string
  files?: string
  tests: string
  unfinished: string
  pullRequest: string
  /** What the member switched on or off themselves. */
  on: Partial<Record<'files' | 'tests' | 'unfinished' | 'branch' | 'pullRequest', boolean>>
}

/** A late read may suggest text only where the member has not already made a choice. */
export function offerRunDetails(
  draft: ResultDraft,
  local: TeamTaskLocalResult | null,
  t: TaskTranslate,
): ResultDraft {
  if (!local) return draft
  const next = { ...draft }
  if (local.changedFiles?.length && draft.files === undefined) {
    next.files = local.changedFiles.join('\n')
  }
  if (local.tests?.length && draft.on.tests === undefined && !draft.tests) {
    next.tests = local.tests
      .map(({ command, passed }) =>
        t(passed ? 'deliver.testPassed' : 'deliver.testFailed', { command }),
      )
      .join('\n')
    next.on = { ...draft.on, tests: false }
  }
  return next
}

/** The file list shares the summary field and its size and privacy checks. */
export function selectedReport(draft: ResultDraft): TeamTaskDeliveryDraft {
  const files = draft.on.files && draft.files?.trimEnd()
  const summary = draft.summary.trimEnd()
  return {
    summary: files ? `${summary}\n\n${files}` : summary,
    tests: (draft.on.tests !== false && draft.tests.trimEnd()) || null,
    unfinished: (draft.on.unfinished !== false && draft.unfinished.trimEnd()) || null,
  }
}

interface TaskStore {
  /** The tasks that are not over, by project. */
  open: Record<string, Reading<TeamTaskList>>
  /** Those that are, newest first, read once somebody unfolds them. */
  closed: Record<string, Reading<TeamTaskList>>
  details: Record<string, Reading<TeamTaskDetail>>
  presence: Record<string, TeamTaskPresence[]>
  /** The runs of this computer; null until read. */
  runs: TeamTaskRun[] | null
  inbox: TeamTaskInboxItem[]
  pausedInboxes: string[]
  /** The projects' folders on this computer as they were last looked at. */
  folders: Record<string, LocalRepoBindingRecord>
  /** The project last looked at, by team. */
  project: Record<string, string>
  filter: TaskFilter
  /** By project for a new task, by task for a change of one. */
  taskDrafts: Record<string, TaskDraft>
  /** By attempt. */
  resultDrafts: Record<string, ResultDraft>
}

const NOTHING: TaskStore = {
  open: {},
  closed: {},
  details: {},
  presence: {},
  runs: null,
  inbox: [],
  pausedInboxes: [],
  folders: {},
  project: {},
  filter: 'all',
  taskDrafts: {},
  resultDrafts: {},
}

export const useTaskStore = create<TaskStore>()(() => ({ ...NOTHING }))

// ---- Reading ----

/** The last read of each slot, since an answer that a later one overtook is dropped. */
const turns = new Map<string, number>()

function takeTurn(key: string): () => boolean {
  const turn = (turns.get(key) ?? 0) + 1
  turns.set(key, turn)
  return () => turns.get(key) === turn
}

type Slot = 'open' | 'closed' | 'details'
type SlotData<S extends Slot> = NonNullable<TaskStore[S][string]['data']>

/** What stays on a page that could not be read again. Nothing can be done with what is only that. */
function asLastKnown<D extends TeamTaskList | TeamTaskDetail>(
  data: D,
  error: TeamTaskErrorCode,
): D {
  return {
    ...data,
    ...('allowed' in data ? { allowed: [] } : {}),
    ...(error === 'offline' ? { connection: 'offline' } : {}),
    ...(error === 'signed_out' ? { connection: 'signed-out' } : {}),
  }
}

/** Reads a slot again. When that fails, what was read before stays beside the error. */
async function read<S extends Slot>(
  slot: S,
  id: string,
  call: () => Promise<TeamTaskResult<SlotData<S>>>,
): Promise<void> {
  const isLatest = takeTurn(`${slot}:${id}`)
  const result = await call()
  if (!isLatest()) return
  useTaskStore.setState((s) => {
    const last = s[slot][id]?.data
    const next = result.ok
      ? { data: result.data, error: null }
      : { data: last ? asLastKnown(last, result.code) : null, error: result.code }
    return { [slot]: { ...s[slot], [id]: next } } as Partial<TaskStore>
  })
}

const OPEN = TEAM_TASK_STATUSES.filter((status) => !isClosed({ status }))
const CLOSED = TEAM_TASK_STATUSES.filter((status) => isClosed({ status }))
const CLOSED_PAGE = 20
/** Far more than a project may have open at once; a stop for a cursor that never ends. */
const MAX_PAGES = 20

/** Every page of a list. With `nextCursor` left in the answer, the rest could not be read. */
async function readPages(
  input: TeamTaskListInput,
  pages = MAX_PAGES,
): Promise<TeamTaskResult<TeamTaskList>> {
  const first = await ask((client) => client.list(input))
  if (!first.ok) return first
  let whole: TeamTaskList = first.data
  for (let page = 1; page < pages && whole.nextCursor; page++) {
    const cursor: string = whole.nextCursor
    const next: TeamTaskResult<TeamTaskList> = await ask((client) =>
      client.list({ ...input, cursor }),
    )
    if (!next.ok) break
    whole = { ...next.data, tasks: [...whole.tasks, ...next.data.tasks] }
  }
  return { ok: true, data: whole }
}

export async function readOpenTasks(teamId: string, projectId: string): Promise<void> {
  await read('open', projectId, () => readPages({ teamId, projectId, statuses: OPEN }))
  const list = useTaskStore.getState().open[projectId]?.data
  if (!list) return
  for (const task of list.tasks.filter(needsDetail).slice(0, MOST_DETAILS)) {
    readOnce(task, task.revision, list)
  }
}

/** `pages`: how many pages of tasks that are over to show. */
export function readClosedTasks(teamId: string, projectId: string, pages: number): Promise<void> {
  return read('closed', projectId, () =>
    readPages({ teamId, projectId, statuses: CLOSED, limit: CLOSED_PAGE }, pages),
  )
}

export async function readTask(ref: TeamTaskRef): Promise<void> {
  const { teamId, projectId, taskId } = ref
  await read('details', taskId, () => ask((client) => client.get({ teamId, projectId, taskId })))
  // The list may be older. What it says is what a dialog of it would change.
  useTaskStore.setState((s) => {
    const task = s.details[taskId]?.data?.task
    const listed = s.open[projectId]?.data?.tasks.find((one) => one.taskId === taskId)
    return task && listed && listed.revision < task.revision ? { open: listsWith(s, task) } : s
  })
}

/** The lists with a task as it now stands, on top of its project's where that did not have it. */
function listsWith({ open }: TaskStore, task: TeamTaskSummary): TaskStore['open'] {
  const list = open[task.projectId]
  if (!list?.data) return open
  const { tasks } = list.data
  const next = tasks.some((one) => one.taskId === task.taskId)
    ? tasks.map((one) => (one.taskId === task.taskId ? task : one))
    : [task, ...tasks]
  return { ...open, [task.projectId]: { ...list, data: { ...list.data, tasks: next } } }
}

const MOST_DETAILS = 24
const MOST_MISSES = 3
interface Asked extends Partial<ReadWith> {
  at: number
  /** How often in a row it did not come from the server. */
  misses: number
  isOver: boolean
}

/** How `readOnce` last asked for each task's detail. */
const asked = new Map<string, Asked>()

/** Whether a task's detail came from the server, not from what is kept here while that is away. */
function isFromServer(taskId: string): boolean {
  const { data, error } = useTaskStore.getState().details[taskId] ?? UNREAD
  return error === null && data?.connection === 'online'
}

/**
 * Reads what a list does not say of a task in it: whether somebody declined, and what the member
 * may do. `at` is the task's revision, or when it last changed where only that is known. `access`
 * and `connection` are the list's, as less is allowed while the project's keys are being changed,
 * and nothing while its server is away. The task is read again once the list comes from the server
 * otherwise than it did, without waiting for a read that still goes on, and after one that missed
 * the server, but not for ever.
 */
function readOnce(ref: TeamTaskRef, at: number, { access, connection }: Partial<ReadWith>): void {
  const { taskId } = ref
  const last = asked.get(taskId)
  const isAsBefore = last?.at === at && last.access === access && last.connection === connection
  const isMissing = last?.isOver && last.misses < MOST_MISSES && !isFromServer(taskId)
  if (last?.at === at && (connection !== 'online' || (isAsBefore && !isMissing))) return
  const one = { at, access, connection, misses: isAsBefore ? last.misses : 0, isOver: false }
  asked.set(taskId, one)
  void readTask(ref).then(() => {
    one.isOver = true
    one.misses = isFromServer(taskId) ? 0 : one.misses + 1
  })
}

/** Whether a task's row says more than its summary has: who gave it or declined it, which try. */
function needsDetail(task: TeamTaskSummary): boolean {
  if (task.status === 'assigned') return isMine(task)
  return task.status === 'unclaimed' || (task.status === 'failed' && !task.attempt)
}

export async function readRuns(): Promise<void> {
  const isLatest = takeTurn('runs')
  const result = await ask((client) => client.runs())
  if (!result.ok || !isLatest()) return
  result.data.forEach(noteQuestions)
  useTaskStore.setState({ runs: result.data })
}

/**
 * A question this window saw in full. A reopened window can read the description from the run.
 */
const questions = new Map<string, TeamToolConfirmationRequest>()

function noteQuestions({ run }: TeamTaskRun): void {
  for (const one of run?.pendingConfirmations ?? []) questions.set(one.requestId, one)
}

export function questionOf(
  requestId: string | undefined,
  runId?: string,
): TeamToolConfirmationRequest | null {
  const question = requestId && questions.get(requestId)
  return question && (!runId || question.runId === runId) ? question : null
}

export const ANSWERED = {
  tool_confirmation_allowed: { kind: 'ok', text: 'run.askedAllowed' },
  tool_confirmation_rejected: { kind: 'bad', text: 'run.askedRefused' },
  tool_confirmation_timeout: { kind: 'warn', text: 'run.askedTimeout' },
} as const

export function useLocalResult(
  { myAccountId, connection }: TeamSummary,
  { teamId, projectId, taskId }: TeamTaskSummary,
  attempt: TeamTaskAttempt | null,
) {
  // A run event can belong to an earlier sign-in. Check the task and member independently.
  const here =
    connection !== 'signed-out' &&
    attempt?.mode === 'agent' &&
    attempt.place === 'this_computer' &&
    attempt.by.isMe &&
    attempt.by.accountId === myAccountId
  const run = useTaskStore((state) =>
    here
      ? state.runs?.find(
          (one) =>
            one.teamId === teamId &&
            one.projectId === projectId &&
            one.taskId === taskId &&
            one.attemptId === attempt.attemptId,
        )
      : null,
  )
  // When the window missed a question, read its saved description once, then read the final
  // result separately. An ordinary progress update needs neither read.
  const after =
    run?.endedAt ??
    run?.run?.audit.findLast(
      ({ action, requestId }) =>
        Object.hasOwn(ANSWERED, action) && !questionOf(requestId, run.attemptId),
    )?.requestId
  const attemptId =
    run?.runId &&
    after !== undefined &&
    !mayGoOn(run) &&
    run.run?.worktreePreserved !== false &&
    typeof taskClient()?.localResult === 'function'
      ? run.attemptId
      : null
  const [answer, setAnswer] = useState<{
    key: string
    result: TeamTaskResult<TeamTaskLocalResult | null>
  } | null>(null)
  // A host change refreshes the read, without repeating an earlier request to save.
  const version = JSON.stringify([
    myAccountId,
    teamId,
    projectId,
    taskId,
    attemptId,
    after,
    run?.run?.resultSaveFailed,
  ])
  const [retry, setRetry] = useState({ version: null as string | null, count: 0 })
  const retrySave = attemptId !== null && retry.version === version
  const key = version + retry.count
  useEffect(() => {
    if (!attemptId) return
    let over = false
    void ask((client) =>
      client.localResult({
        teamId,
        projectId,
        taskId,
        attemptId,
        myAccountId,
        ...(retrySave ? { retrySave: true } : {}),
      }),
    ).then((result) => {
      if (!over) setAnswer({ key, result })
    })
    return () => {
      over = true
    }
  }, [teamId, projectId, taskId, attemptId, myAccountId, key, retrySave])

  const result = answer?.key === key ? answer.result : null
  return {
    run,
    steps: result?.ok ? result.data?.steps : undefined,
    attemptNo: attemptId ? run?.attemptNo : undefined,
    result,
    again: () => setRetry(({ count }) => ({ version, count: count + 1 })),
  }
}

/** Shows a run as it now stands. */
export function putRun(run: TeamTaskRun): void {
  noteQuestions(run)
  useTaskStore.setState(({ runs }) => {
    // Not read yet: this run alone would pass for all of them.
    if (!runs) return {}
    const isKnown = runs.some((r) => r.attemptId === run.attemptId)
    return {
      runs: isKnown ? runs.map((r) => (r.attemptId === run.attemptId ? run : r)) : [run, ...runs],
    }
  })
}

async function readInbox(teamId: string): Promise<void> {
  const isLatest = takeTurn('inbox')
  const result = await ask((client) => client.inbox())
  if (!result.ok || !isLatest()) return
  const { items, servers } = result.data
  useTaskStore.setState({
    inbox: items,
    pausedInboxes: servers.filter((s) => s.updateRequired).map((s) => s.instanceId),
  })
  // An alert does not tell a task that somebody declined from one that nobody has claimed yet.
  const { open } = useTaskStore.getState()
  const alerts = items.filter(
    (one) => one.teamId === teamId && one.kind === 'unclaimed_lead_alert' && !open[one.projectId],
  )
  for (const one of alerts.slice(0, MOST_DETAILS)) {
    const server = servers.find(({ instanceId }) => instanceId === one.instanceId)
    readOnce(one, one.updatedAt, { connection: server?.connection })
  }
}

// ---- Reading again what is on a page ----

interface Watched {
  pages: number
  concerns: (change: TeamTasksChange) => boolean
  /** With the change of its tasks that made it read again, if one did. */
  read: (change?: TeamTasksChange) => void
}

const watched = new Map<string, Watched>()
let listening = false

function listen(): void {
  const client = taskClient()
  if (listening || !client) return
  listening = true
  client.onChanged((change) => {
    for (const one of watched.values()) if (one.concerns(change)) one.read(change)
  })
  client.onRunChanged(putRun)
  noteTeams()
  useTeamsStore.subscribe(noteTeams)
}

interface KnownTeam extends Pick<TeamSummary, 'myAccountId' | 'connection'> {
  /** How far the records of who is in the team and in its projects went. */
  records: string
}

/** Each team as it last was. */
const known = new Map<string, KnownTeam>()

function accountOf(teamId: string): string | undefined {
  return known.get(teamId)?.myAccountId
}

/**
 * Somebody else who signs in to the same server finds nothing that was read or typed here before.
 * When a server goes or is back, all that shows is read again at once: the main process asks it
 * less often the longer it is away, and may only tell of it a minute later. So it is when a team's
 * records go on, since a new role changes what can be done with a task, but not the task.
 */
function noteTeams(): void {
  let isOther = false
  let isTurned = false
  let hasNewRecords = false
  const { teams = [], byTeamId = {} } = useTeamsStore.getState().snapshot ?? {}
  for (const { teamId, myAccountId, connection, chainSeq } of teams) {
    const projects = byTeamId[teamId]?.projects ?? []
    const records = [chainSeq, ...projects.map((p) => `${p.projectId}:${p.chainSeq}`)].join()
    const last = known.get(teamId)
    known.set(teamId, { myAccountId, connection, records })
    if (!last) continue
    if (last.myAccountId !== myAccountId) isOther = true
    if (last.connection !== connection) isTurned = true
    if (last.records !== records) hasNewRecords = true
  }
  if (isOther) forget()
  if (hasNewRecords) asked.clear()
  if (isOther || isTurned || hasNewRecords) for (const one of watched.values()) one.read()
}

function forget(): void {
  // An answer that is still on its way counts as overtaken.
  for (const key of turns.keys()) takeTurn(key)
  asked.clear()
  questions.clear()
  requestIds.clear()
  useTaskStore.setState(NOTHING)
}

function watch(key: string, concerns: Watched['concerns'], readAgain: Watched['read']): () => void {
  listen()
  const one = watched.get(key) ?? { pages: 0, concerns, read: readAgain }
  one.pages += 1
  one.concerns = concerns
  one.read = readAgain
  watched.set(key, one)
  readAgain()
  return () => {
    one.pages -= 1
    if (one.pages === 0) watched.delete(key)
  }
}

export function watchPolicy(teamId: string, projectId: string, taskId: string, check: () => void) {
  return watch(
    'policy:' + taskId,
    (change) =>
      !!change.policyChanged && change.teamId === teamId && change.projectId === projectId,
    (change) => {
      if (change) check()
    },
  )
}

export function useOpenTasks(teamId: string, projectId: string | null): Reading<TeamTaskList> {
  useEffect(() => {
    if (!projectId) return
    return watch(
      `open:${projectId}`,
      (change) => change.projectId === projectId,
      () => void readOpenTasks(teamId, projectId),
    )
  }, [teamId, projectId])
  return useTaskStore((s) => (projectId ? s.open[projectId] : undefined)) ?? UNREAD
}

/** Null `pages` reads nothing. */
export function useClosedTasks(
  teamId: string,
  projectId: string | null,
  pages: number | null,
): Reading<TeamTaskList> {
  useEffect(() => {
    if (!projectId || pages === null) return
    return watch(
      `closed:${projectId}`,
      (change) => change.projectId === projectId,
      () => void readClosedTasks(teamId, projectId, pages),
    )
  }, [teamId, projectId, pages])
  return useTaskStore((s) => (projectId ? s.closed[projectId] : undefined)) ?? UNREAD
}

export function useTask(
  teamId: string,
  projectId: string | null,
  taskId: string | null,
): Reading<TeamTaskDetail> {
  useEffect(() => {
    if (!projectId || !taskId) return
    return watch(
      `task:${taskId}`,
      (change) =>
        change.projectId === projectId &&
        (change.taskIds === null || change.taskIds.includes(taskId)),
      () => void readTask({ teamId, projectId, taskId }),
    )
  }, [teamId, projectId, taskId])
  return useTaskStore((s) => (taskId ? s.details[taskId] : undefined)) ?? UNREAD
}

/** What a task is called, read once if no page of this window has shown it. Null until known. */
export function useTaskTitle({ teamId, projectId, taskId }: TeamTaskRef): string | null {
  const title = useTaskStore(
    (s) =>
      s.details[taskId]?.data?.task.title ??
      s.open[projectId]?.data?.tasks.find((one) => one.taskId === taskId)?.title ??
      null,
  )
  const isKnown = title !== null
  useEffect(() => {
    if (!isKnown) void readTask({ teamId, projectId, taskId })
  }, [isKnown, teamId, projectId, taskId])
  return title
}

export function useRuns(): TeamTaskRun[] | null {
  useEffect(
    () =>
      watch(
        'runs',
        () => false,
        () => void readRuns(),
      ),
    [],
  )
  return useTaskStore((s) => s.runs)
}

const PRESENCE_MS = 30_000

/** Who could take a task now. Nothing tells when that changes, so a page in view keeps asking. */
export function usePresence(
  teamId: string,
  projectId: string | null,
): TeamTaskPresence[] | undefined {
  useEffect(() => {
    if (!projectId || !taskClient()) return
    let over = false
    const readPresence = async () => {
      if (isPageHidden()) return
      const result = await ask((client) => client.presence({ teamId, projectId }))
      if (over || !result.ok) return
      useTaskStore.setState((s) => ({ presence: { ...s.presence, [projectId]: result.data } }))
    }
    void readPresence()
    const timer = window.setInterval(() => void readPresence(), PRESENCE_MS)
    const unsubscribe = subscribePageVisibility(() => void readPresence())
    return () => {
      over = true
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [teamId, projectId])
  return useTaskStore((s) => (projectId ? s.presence[projectId] : undefined))
}

/**
 * The project's folder on this computer. What the team's records have of it is from when it was
 * linked, and the member pulls and switches branches elsewhere, so it is looked at when a page
 * opens and when they are back. Not while something that names its commit `isSent`, though: a
 * second try after no answer has to ask for just the same.
 */
export function useLinkedFolder(
  { teamId, projectId, localBinding }: TeamProjectSummary,
  isSent: boolean,
): LocalRepoBindingRecord | null {
  const path = localBinding?.localPath
  const key = `${projectId}:${path}`
  useEffect(() => {
    if (!path || isSent) return
    let over = false
    const look = () => {
      const isLatest = takeTurn(`folder:${key}`)
      void window.kettu?.teams
        ?.inspectLocalRepoFolder(teamId, projectId, path)
        .catch(() => null)
        .then((found) => {
          if (over || !found?.ok || !isLatest()) return
          useTaskStore.setState((s) => ({ folders: { ...s.folders, [key]: found.data } }))
        })
    }
    look()
    window.addEventListener('focus', look)
    return () => {
      over = true
      window.removeEventListener('focus', look)
    }
  }, [teamId, projectId, path, key, isSent])
  return useTaskStore((s) => s.folders[key]) ?? localBinding
}

/** As the project's list shows them, or as the inbox has them until that list is read. */
function waitingIn(s: TaskStore, { teamId, projectId, myRole }: TeamProjectSummary): Set<string> {
  const waiting = new Set<string>()
  const list = s.open[projectId]?.data
  if (list?.teamId === teamId) {
    const lead = myRole === 'lead'
    for (const task of list.tasks) {
      if (turnOf(task, lead, s.details[task.taskId]?.data)) waiting.add(task.taskId)
    }
    return waiting
  }
  for (const item of s.inbox) {
    if (item.teamId !== teamId || item.projectId !== projectId) continue
    if (isClosed(item)) continue
    if (item.kind === 'unclaimed_lead_alert') {
      if (myRole !== 'lead' || !lastDecline(s.details[item.taskId]?.data)) continue
    }
    waiting.add(item.taskId)
  }
  for (const run of s.runs ?? []) {
    if (
      run.teamId === teamId &&
      run.projectId === projectId &&
      run.phase === 'awaiting_confirmation'
    ) {
      waiting.add(run.taskId)
    }
  }
  return waiting
}

/** The host inbox spans accounts. Keep only the current team's visible, still waiting tasks. */
export function waitingTeamTasks(s: TaskStore, team: TeamDetailSnapshot): TeamTaskInboxItem[] {
  const { teamId, instanceId } = team.summary
  const projects = new Map<string, Set<string>>()
  for (const project of taskProjects(team.projects)) {
    if (project.teamId !== teamId || project.lockState.level !== 'none') continue
    const list = s.open[project.projectId]?.data
    if (list && ['unsupported', 'waiting_key', 'no_access', 'locked'].includes(list.access))
      continue
    projects.set(project.projectId, waitingIn(s, project))
  }
  const items = new Map<string, TeamTaskInboxItem>()
  for (const item of s.inbox) {
    if (item.instanceId !== instanceId || item.teamId !== teamId || isClosed(item)) continue
    if (!projects.get(item.projectId)?.has(item.taskId)) continue
    const previous = items.get(item.taskId)
    if (!previous || item.updatedAt > previous.updatedAt) items.set(item.taskId, item)
  }
  return [...items.values()]
}

/** How many tasks wait for this member in each of these projects. Null reads nothing. */
export function useWaiting(
  teamId: string | null,
  projects: readonly TeamProjectSummary[],
): number[] {
  useEffect(() => {
    if (!teamId || !taskClient()) return
    const stops = [
      watch(
        'inbox',
        () => true,
        (change) => {
          void readInbox(teamId)
          // A list that was read once is still counted in after its page has gone.
          if (!change || watched.has(`open:${change.projectId}`)) return
          if (!useTaskStore.getState().open[change.projectId]) return
          void readOpenTasks(change.teamId, change.projectId)
        },
      ),
      watch(
        'runs',
        () => false,
        () => void readRuns(),
      ),
    ]
    return () => stops.forEach((stop) => stop())
  }, [teamId])
  return useTaskStore(
    useShallow((s) => (teamId ? projects.map((project) => waitingIn(s, project).size) : [])),
  )
}

// ---- Doing something ----

/** Shows a task as a command left it, without waiting for it to be read again. */
function putTask(detail: TeamTaskDetail): void {
  const { task, access, connection } = detail
  takeTurn(`details:${task.taskId}`)
  asked.set(task.taskId, { at: task.revision, access, connection, misses: 0, isOver: true })
  useTaskStore.setState((s) => ({
    details: { ...s.details, [task.taskId]: { data: detail, error: null } },
    open: listsWith(s, task),
  }))
}

type Command =
  | 'updateContent'
  | 'assign'
  | 'claim'
  | 'reject'
  | 'reconfirm'
  | 'cancel'
  | 'startManual'
  | 'finishManual'
  | 'deliver'
  | 'review'
  | 'startRun'

type CommandData<C extends Command> =
  Awaited<ReturnType<TeamTasksApi[C]>> extends TeamTaskResult<infer Data> ? Data : never

const requestIds = new Map<string, string>()

/** A second try after no answer carries the first one's ID, so it cannot be done twice. */
async function once<T>(
  what: string,
  call: (requestId: string) => Promise<TeamTaskResult<T>>,
): Promise<TeamTaskResult<T>> {
  const requestId = requestIds.get(what) ?? randomId()
  requestIds.set(what, requestId)
  const result = await call(requestId)
  if (requestIds.get(what) === requestId && (result.ok || result.code !== 'unconfirmed')) {
    requestIds.delete(what)
  }
  return result
}

/** Does one thing to a task, as the page showed it. If it has changed since, it is read again. */
export async function command<C extends Command>(
  task: TeamTaskSummary,
  method: C,
  payload: Omit<Parameters<TeamTasksApi[C]>[0], keyof TeamTaskCommandInput>,
): Promise<TeamTaskResult<CommandData<C>>> {
  const { teamId, projectId, taskId, revision } = task
  const account = accountOf(teamId)
  const what = JSON.stringify([account, taskId, revision, method, payload])
  const result = await once(what, (requestId) =>
    ask((client) => {
      const send = client[method] as (input: unknown) => Promise<TeamTaskResult<CommandData<C>>>
      return send.call(client, {
        ...{ teamId, projectId, taskId, revision, requestId, ...payload },
        myAccountId: account,
      })
    }),
  )
  // A late receipt belongs to the previous member. In particular, finishing a manual attempt
  // must not start the next step of a delivery with the new member's account.
  if (accountOf(teamId) !== account) return result.ok ? { ok: false, code: 'unconfirmed' } : result
  if (result.ok && 'task' in (result.data as object)) putTask(result.data as TeamTaskDetail)
  else void readTask(task)
  return result
}

export async function createTask(
  input: Omit<Parameters<TeamTasksApi['create']>[0], 'requestId'>,
): Promise<TeamTaskResult<TeamTaskDetail>> {
  const account = accountOf(input.teamId)
  const result = await once(JSON.stringify([account, input]), (requestId) =>
    ask((client) => client.create({ ...input, requestId, myAccountId: account })),
  )
  if (result.ok) {
    if (accountOf(input.teamId) !== account) return { ok: false, code: 'unconfirmed' }
    putTask(result.data)
  }
  return result
}

/** One thing at a time on a page: what is under way, and why the last one did not work. */
export function useSending() {
  const [sending, setSending] = useState<string | null>(null)
  const [failure, setFailure] = useState<TeamTaskFailure | null>(null)
  const send = useCallback(
    async <T>(name: string, call: () => Promise<TeamTaskResult<T>>): Promise<TeamTaskResult<T>> => {
      setSending(name)
      setFailure(null)
      try {
        const result = await call()
        if (!result.ok) setFailure(result)
        return result
      } catch {
        const interrupted = { ok: false, code: 'service' } as const
        setFailure(interrupted)
        return interrupted
      } finally {
        setSending(null)
      }
    },
    [],
  )
  return { sending, failure, send, clear: useCallback(() => setFailure(null), []) }
}

// ---- What was typed and not sent ----

function kept<T>(all: Record<string, T>, id: string, one: T | null): Record<string, T> {
  const next = { ...all }
  if (one) next[id] = one
  else delete next[id]
  return next
}

export function keepTaskDraft(id: string, draft: TaskDraft | null): void {
  useTaskStore.setState((s) => ({ taskDrafts: kept(s.taskDrafts, id, draft) }))
}

export function keepResultDraft(attemptId: string, draft: ResultDraft | null): void {
  useTaskStore.setState((s) => ({ resultDrafts: kept(s.resultDrafts, attemptId, draft) }))
}
