// What the task pages know: each project's tasks, the tasks a page shows, this computer's runs,
// and what was typed and not sent yet. It is read while a page shows it, and again whenever the
// main process says that it changed.

import { useCallback, useEffect, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { TeamToolConfirmationRequest } from '@shared/team-isolation'
import {
  TEAM_TASK_STATUSES,
  type TeamProjectSummary,
  type TeamTaskCommandInput,
  type TeamTaskDetail,
  type TeamTaskErrorCode,
  type TeamTaskFailure,
  type TeamTaskInboxItem,
  type TeamTaskList,
  type TeamTaskListInput,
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
import { isClosed, isMine, lastDecline, turnOf, type TaskFilter } from './model'

/** Neither data nor an error: not read yet. Data with an error: the last known, as reading failed. */
export interface Reading<T> {
  data: T | null
  error: TeamTaskErrorCode | null
}

const UNREAD: Reading<never> = { data: null, error: null }

export interface TaskDraft {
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
export interface ResultDraft {
  summary: string
  tests: string
  unfinished: string
  branch: string
  commit: string
  pullRequest: string
  off: Array<'tests' | 'unfinished' | 'branch' | 'pullRequest'>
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
  for (const task of (list?.tasks ?? []).filter(needsDetail).slice(0, MOST_DETAILS)) {
    readOnce(task, task.revision, list?.connection === 'online')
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
const MOST_TRIES = 3
/** What each task was at when its detail was last asked for, and whether that worked. */
const asked = new Map<string, { at: number; tries: number; failed: boolean }>()

/**
 * `at`: its revision, or when it last changed where only that is known. A read that failed is
 * tried again when the list next comes from the server, since a row can hide that somebody
 * declined, but not for ever.
 */
function readOnce(ref: TeamTaskRef, at: number, isOnline: boolean): void {
  const last = asked.get(ref.taskId)
  const tries = last?.at === at ? last.tries : 0
  if (last?.at === at && !(last.failed && isOnline && tries < MOST_TRIES)) return
  const one = { at, tries: isOnline ? tries + 1 : tries, failed: false }
  asked.set(ref.taskId, one)
  void readTask(ref).then(() => {
    one.failed = !!useTaskStore.getState().details[ref.taskId]?.error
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
 * What each run asked about, by the question's ID. A run only keeps the questions that wait, and
 * its record names no command, so the words are kept here for as long as the window is open.
 */
const questions = new Map<string, TeamToolConfirmationRequest>()

function noteQuestions({ run }: TeamTaskRun): void {
  for (const one of run?.pendingConfirmations ?? []) questions.set(one.requestId, one)
}

export function questionOf(requestId: string | undefined): TeamToolConfirmationRequest | null {
  return (requestId && questions.get(requestId)) || null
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
  useTaskStore.setState({ inbox: items })
  // An alert does not tell a task that somebody declined from one that nobody has claimed yet.
  const { open } = useTaskStore.getState()
  const alerts = items.filter(
    (one) => one.teamId === teamId && one.kind === 'unclaimed_lead_alert' && !open[one.projectId],
  )
  for (const one of alerts.slice(0, MOST_DETAILS)) {
    const server = servers.find(({ instanceId }) => instanceId === one.instanceId)
    readOnce(one, one.updatedAt, server?.connection === 'online')
  }
}

// ---- Reading again what is on a page ----

interface Watched {
  pages: number
  concerns: (change: TeamTasksChange) => boolean
  /** With the change that made it read again, or none for the first time. */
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
  noteAccounts()
  useTeamsStore.subscribe(noteAccounts)
}

/** Which account each team was last read with. */
const accounts = new Map<string, string>()

/** What somebody read or typed here is not for the next one who signs in to the same server. */
function noteAccounts(): void {
  const teams = useTeamsStore.getState().snapshot?.teams ?? []
  const isOther = teams.some(
    ({ teamId, myAccountId }) => (accounts.get(teamId) ?? myAccountId) !== myAccountId,
  )
  for (const { teamId, myAccountId } of teams) accounts.set(teamId, myAccountId)
  if (!isOther) return
  // An answer that is still on its way counts as overtaken.
  for (const key of turns.keys()) takeTurn(key)
  asked.clear()
  questions.clear()
  requestIds.clear()
  useTaskStore.setState(NOTHING)
  for (const one of watched.values()) one.read()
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

/** As the project's list shows them, or as the inbox has them until that list is read. */
function waitingIn(s: TaskStore, { projectId, myRole }: TeamProjectSummary): number {
  const list = s.open[projectId]?.data
  if (list) {
    const lead = myRole === 'lead'
    return list.tasks.filter((task) => turnOf(task, lead, s.details[task.taskId]?.data)).length
  }
  const waiting = new Set<string>()
  for (const { projectId: of, taskId, kind } of s.inbox) {
    if (of !== projectId) continue
    if (kind !== 'unclaimed_lead_alert' || lastDecline(s.details[taskId]?.data)) waiting.add(taskId)
  }
  for (const { projectId: of, taskId, phase } of s.runs ?? []) {
    if (of === projectId && phase === 'awaiting_confirmation') waiting.add(taskId)
  }
  return waiting.size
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
    useShallow((s) => (teamId ? projects.map((project) => waitingIn(s, project)) : [])),
  )
}

// ---- Doing something ----

/** Shows a task as a command left it, without waiting for it to be read again. */
function putTask(detail: TeamTaskDetail): void {
  const { task } = detail
  takeTurn(`details:${task.taskId}`)
  asked.set(task.taskId, { at: task.revision, tries: 0, failed: false })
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
  const requestId = requestIds.get(what) ?? crypto.randomUUID()
  requestIds.set(what, requestId)
  const result = await call(requestId)
  if (result.ok || result.code !== 'unconfirmed') requestIds.delete(what)
  return result
}

/** Does one thing to a task, as the page showed it. If it has changed since, it is read again. */
export async function command<C extends Command>(
  task: TeamTaskSummary,
  method: C,
  payload: Omit<Parameters<TeamTasksApi[C]>[0], keyof TeamTaskCommandInput>,
): Promise<TeamTaskResult<CommandData<C>>> {
  const { teamId, projectId, taskId, revision } = task
  const what = JSON.stringify([taskId, revision, method, payload])
  const account = accounts.get(teamId)
  const result = await once(what, (requestId) =>
    ask((client) => {
      const send = client[method] as (input: unknown) => Promise<TeamTaskResult<CommandData<C>>>
      return send.call(client, { teamId, projectId, taskId, revision, requestId, ...payload })
    }),
  )
  if (accounts.get(teamId) !== account) return result
  if (result.ok && 'task' in (result.data as object)) putTask(result.data as TeamTaskDetail)
  else void readTask(task)
  return result
}

export async function createTask(
  input: Omit<Parameters<TeamTasksApi['create']>[0], 'requestId'>,
): Promise<TeamTaskResult<TeamTaskDetail>> {
  const account = accounts.get(input.teamId)
  const result = await once(JSON.stringify(input), (requestId) =>
    ask((client) => client.create({ ...input, requestId })),
  )
  if (result.ok && accounts.get(input.teamId) === account) putTask(result.data)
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
      const result = await call()
      setSending(null)
      if (!result.ok) setFailure(result)
      return result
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
