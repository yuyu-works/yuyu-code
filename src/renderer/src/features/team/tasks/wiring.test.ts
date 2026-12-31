// What the task pages make of what the main process answers: they offer what it allows and nothing
// else, show a task as it stands now, and have a thing done once however often it is asked for.

import { createInstance } from 'i18next'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamToolConfirmationRequest } from '@shared/team-isolation'
import type {
  LocalRepoBindingRecord,
  TeamDetailSnapshot,
  TeamProjectSummary,
  TeamSummary,
  TeamTaskCommand,
  TeamTaskDetail,
  TeamTaskErrorCode,
  TeamTaskPerson,
  TeamTaskResult,
  TeamTaskRun,
  TeamTasksApi,
  TeamTasksChange,
  TeamTaskSummary,
  TeamsSnapshot,
} from '@shared/teams'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isLinux: false,
  isMod: () => false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  hasCaptionButtons: false,
  TITLE_ROW: 44,
  menuCollisionPadding: undefined,
  formatShortcut: (shortcut: string) => shortcut,
}))
// A static render runs no effects, and the pages read what they show in theirs.
vi.mock(import('react'), async (original) => {
  const react = await original()
  return { ...react, useEffect: (run: () => unknown) => void run() }
})

import * as controls from '@renderer/components/affect/button'
import * as notices from '@renderer/components/ui/toast'
import { ProtectedPortalContext } from '@renderer/components/ui/protected-surface-context'
import { useTeamsStore } from '@renderer/stores/teams'
import * as view from '@renderer/stores/view'
import { TaskBoard } from './board'
import { LocalResult } from './local-result'
import { ConfirmCard } from './confirm-card'
import { codeNow, commandText, type ResultCode } from './model'
import {
  command,
  createTask,
  keepResultDraft,
  keepTaskDraft,
  offerRunDetails,
  putRun,
  questionOf,
  readOpenTasks,
  readTask,
  selectedReport,
  useLocalResult,
  useTaskStore,
  useLinkedFolder,
  type ResultDraft,
  type TaskDraft,
} from './store'
import { TaskForm } from './task-form'
import { TaskPage } from './task-page'

const ids = { teamId: 'team', projectId: 'project' }
const me: TeamTaskPerson = { accountId: 'me', displayName: 'Lin', isMe: true }
const other: TeamTaskPerson = { accountId: 'other', displayName: 'He', isMe: false }

type Changes = Partial<Omit<TeamTaskDetail, 'task'>> & { task?: Partial<TeamTaskSummary> }

function detailOf({ task, ...changes }: Changes = {}): TeamTaskDetail {
  return {
    access: 'ready',
    connection: 'online',
    syncedAt: 1,
    task: {
      ...ids,
      ...{
        taskId: 'task',
        shortNo: 7,
        read: 'ready',
        title: 'Fix the sign-in',
        status: 'unclaimed',
      },
      ...{ priority: 3, creator: other, assignee: null, reviewer: null, revision: 1 },
      ...{ contentVersion: 1, attempt: null, latestDelivery: null, stopUnconfirmed: false },
      ...{ lock: null, submission: null, createdAt: 1, updatedAt: 1 },
      ...task,
    },
    content: {
      ...{ title: 'Fix the sign-in', description: 'It fails.', acceptance: 'It works.' },
      ...{ repositories: [], permission: 'read', resourcesVersion: null, relatedTaskId: null },
    },
    ...{ steps: [], attempts: [], deliveries: [], lostSources: [], afterStop: null },
    ...{ allowed: [], assignedAt: null, closedAt: null },
    ...changes,
  }
}

const failed = (code: TeamTaskErrorCode) => ({ ok: false as const, code })

/** What the window has of the main process. It keeps one task and does each request ID once. */
class FakeTasks {
  task = detailOf()
  /** In place of the next answers to `get`. */
  readFails: TeamTaskErrorCode | null = null
  /** What becomes of a command, given what it would answer. */
  fate: (answer: TeamTaskResult<TeamTaskDetail>) => TeamTaskResult<TeamTaskDetail> = (a) => a
  readonly asked: string[] = []
  readonly done = new Map<string, TeamTaskResult<TeamTaskDetail>>()
  changed: (change: TeamTasksChange) => void = () => {}
  runChanged: (run: TeamTaskRun) => void = () => {}

  readonly api = {
    list: async () => ({
      ok: true,
      data: {
        ...{ ...ids, access: this.task.access, connection: this.task.connection, syncedAt: 1 },
        ...{ tasks: [this.task.task], nextCursor: null, creating: [] },
      },
    }),
    get: async () => (this.readFails ? failed(this.readFails) : { ok: true, data: this.task }),
    inbox: async () => ({ ok: true, data: { items: [], servers: [] } }),
    presence: async () => ({ ok: true, data: [] }),
    runs: async () => ({ ok: true, data: [] }),
    claim: (input: { requestId: string; revision: number }) => this.take(input),
    create: (input: { requestId: string }) => this.take({ ...input, revision: null }),
    onChanged: (listener: (change: TeamTasksChange) => void) => (this.changed = listener),
    onRunChanged: (listener: (run: TeamTaskRun) => void) => (this.runChanged = listener),
  } as unknown as TeamTasksApi

  /** Somebody took the task, or did something else to it. */
  becomes(changes: Changes): void {
    const { task, ...rest } = changes
    const revision = this.task.task.revision + 1
    this.task = { ...this.task, ...rest, task: { ...this.task.task, revision, ...task } }
  }

  private async take(input: { requestId: string; revision: number | null }) {
    const { requestId, revision } = input
    this.asked.push(requestId)
    let answer = this.done.get(requestId)
    if (!answer) {
      if (revision !== null && revision !== this.task.task.revision) return failed('task_changed')
      this.becomes({ task: { status: 'assigned', assignee: me }, allowed: ['reject'] })
      answer = { ok: true, data: this.task }
      this.done.set(requestId, answer)
    }
    return this.fate(answer)
  }
}

let tasks: FakeTasks
const translations = createInstance()
const unread = useTaskStore.getInitialState()
const empty = { ...unread }

beforeAll(async () => {
  await translations.init({ lng: 'cimode' })
  vi.stubGlobal('window', {
    addEventListener() {},
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout() {},
    // The pages listen to it once, so each test's stand-in is behind the same two calls.
    kettu: {
      teamTasks: new Proxy({} as TeamTasksApi, {
        get: (_, name) =>
          name === 'onChanged'
            ? (listener: (change: TeamTasksChange) => void) => (change = listener)
            : name === 'onRunChanged'
              ? (listener: (run: TeamTaskRun) => void) => (runChange = listener)
              : tasks.api[name as keyof TeamTasksApi],
      }),
      teams: { inspectLocalRepoFolder: async () => ({ ok: true, data: folder }) },
    },
  })
})
let folder: LocalRepoBindingRecord
let change: (change: TeamTasksChange) => void
let runChange: (run: TeamTaskRun) => void

beforeEach(() => {
  tasks = new FakeTasks()
  useTaskStore.setState(empty, true)
})

const project = {
  ...{ ...ids, code: 'APP', name: 'App', myRole: 'lead', repo: null, localBinding: null },
  ...{ rekeyPending: false, writesPaused: false, recovering: false, lockState: { level: 'none' } },
  members: [
    { accountId: 'me', displayName: 'Lin', role: 'lead' },
    { accountId: 'other', displayName: 'He', role: 'member' },
  ],
} as unknown as TeamProjectSummary

const team = {
  summary: {
    ...{ teamId: 'team', instanceId: 'server', instanceName: 'Server', name: 'Team' },
    ...{ myAccountId: 'me', myDeviceStatus: 'approved', connection: 'online', syncedAt: 1 },
    lockState: { level: 'none' },
  },
  ...{ members: [], projects: [project], devices: [], resources: [] },
} as unknown as TeamDetailSnapshot

/** What the window hears of the team, apart from its tasks. */
function showsTeam(changes: Partial<TeamSummary>, ofProject?: Partial<TeamProjectSummary>): void {
  const summary = { ...team.summary, ...changes }
  const byTeamId = { team: { ...team, summary, projects: [{ ...project, ...ofProject }] } }
  useTeamsStore.setState({ snapshot: { teams: [summary], byTeamId } as unknown as TeamsSnapshot })
}

const names = { name: () => 'Lin', startName: () => 'Lin' }

function draw(what: 'task' | 'board' | ReactElement): string {
  // A static render only reads a store's first state.
  Object.assign(unread, useTaskStore.getState())
  const scope = { team, project, lead: true, names }
  return renderToStaticMarkup(
    createElement(I18nextProvider, {
      i18n: translations,
      children:
        what === 'task'
          ? createElement(TaskPage, { scope, taskId: 'task', page: undefined })
          : what === 'board'
            ? createElement(TaskBoard, { team, projectId: 'project' })
            : what,
    }),
  )
}

/** The buttons of a page by their label, and whether they can be pressed. */
function buttons(page: string): Record<string, boolean> {
  const found = [...page.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)]
  return Object.fromEntries(
    found.map(([, attributes, label]) => [
      label!.replace(/<[^>]*>/g, '').replace('teamTasks.', ''),
      !/\sdisabled=/.test(attributes!),
    ]),
  )
}

/** What a page does to the task, by the button for it. */
const DOES = {
  update_content: 'task.edit',
  cancel: 'task.cancelTask',
  assign: 'task.assign',
  claim: 'task.claim',
  reject: 'task.giveBack',
  deliver: 'task.manualDone',
  review: 'review.stepIn',
} as const satisfies Partial<Record<TeamTaskCommand, string>>

function offered(page: string): string[] {
  const shown = buttons(page)
  return Object.entries(DOES).flatMap(([what, label]) => (shown[label] ? [what] : []))
}

describe('what a task page offers', () => {
  it.each([
    { status: 'unclaimed', allowed: ['update_content', 'assign', 'claim', 'cancel'] },
    // The same task and the same member, who may do less of it now.
    { status: 'unclaimed', allowed: ['claim'] },
    { status: 'unclaimed', allowed: [] },
    { status: 'manual_active', allowed: ['cancel', 'reject', 'deliver'] },
    { status: 'manual_active', allowed: ['cancel'] },
    { status: 'manual_active', allowed: [] },
    { status: 'pending_review', allowed: ['cancel', 'review'] },
    { status: 'pending_review', allowed: [] },
  ] as const)('is what is allowed: $allowed at $status', async ({ status, allowed }) => {
    const assignee = { unclaimed: null, manual_active: me, pending_review: other }[status]
    tasks.task = detailOf({
      task: { status, assignee, reviewer: other },
      allowed: [...allowed],
    })
    await readTask({ ...ids, taskId: 'task' })
    expect(offered(draw('task')).toSorted()).toEqual([...allowed].toSorted())
  })

  it('is nothing once the task could not be read again, and its words stay', async () => {
    tasks.task = detailOf({ allowed: ['claim', 'assign'] })
    await readTask({ ...ids, taskId: 'task' })
    expect(offered(draw('task'))).toEqual(['assign', 'claim'])

    tasks.readFails = 'scope_locked'
    await readTask({ ...ids, taskId: 'task' })
    const page = draw('task')
    expect(offered(page)).toEqual([])
    expect(page).toContain('It fails.')
    expect(page).toContain('teamTasks.errors.scope_locked')
  })
})

describe('what a row of the list offers', () => {
  const readsRow = () =>
    vi.waitFor(() => {
      const { taskId } = tasks.task.task
      expect(useTaskStore.getState().details[taskId]?.data).toBe(tasks.task)
    })
  const row = async (changes: Changes) => {
    tasks.task = detailOf(changes)
    await readOpenTasks('team', 'project')
    await readsRow()
    const page = draw('board')
    // What the board itself reads as it is drawn is over by then.
    await new Promise((resolve) => setTimeout(resolve, 0))
    return buttons(page)
  }

  it('follows what is allowed, not that the member leads the project', async () => {
    expect(await row({ allowed: ['assign', 'claim'] })).toMatchObject({ 'row.assign': true })
    useTaskStore.setState(empty, true)
    const mayClaim = await row({ allowed: ['claim'], task: { revision: 2 } })
    expect(mayClaim).toMatchObject({ 'row.claim': true })
    expect(mayClaim).not.toHaveProperty('row.assign')
    useTaskStore.setState(empty, true)
    const mayNothing = await row({ allowed: [], task: { revision: 3 } })
    expect(mayNothing).not.toHaveProperty('row.assign')
    expect(mayNothing).not.toHaveProperty('row.claim')
  })

  it('is grey while offline, and so is a new task', async () => {
    const offline = await row({ connection: 'offline', allowed: [], task: { revision: 4 } })
    expect(offline).toMatchObject({ 'row.assign': false, 'board.newLead': false })
    expect(draw('board')).toContain('title="teamTasks.board.offlineAction"')
  })

  it('is there again once the server is, though nobody changed the task', async () => {
    const task = { taskId: 'away', revision: 5 }
    await row({ connection: 'offline', allowed: [], task })
    expect(await row({ allowed: ['claim'], task })).toMatchObject({ 'row.claim': true })
  })

  it('is there again even while a read from before still waits for the server', async () => {
    const task = { taskId: 'waiting', revision: 5 }
    tasks.task = detailOf({ connection: 'offline', allowed: [], task })
    vi.spyOn(tasks.api, 'get').mockReturnValueOnce(new Promise(() => {}))
    await readOpenTasks('team', 'project')
    expect(await row({ allowed: ['claim'], task })).toMatchObject({ 'row.claim': true })
  })

  it('is there with the next read when only its task could not be reached', async () => {
    const task = { taskId: 'missed', revision: 5 }
    const kept = detailOf({ connection: 'offline', allowed: [], task })
    tasks.task = detailOf({ allowed: ['claim'], task })
    vi.spyOn(tasks.api, 'get').mockResolvedValueOnce({ ok: true, data: kept })
    await readOpenTasks('team', 'project')
    await vi.waitFor(() => expect(useTaskStore.getState().details.missed?.data).toBe(kept))
    expect(await row({ allowed: ['claim'], task })).toMatchObject({ 'row.claim': true })
  })

  it('is what is allowed once the keys of the project have been changed', async () => {
    const task = { taskId: 'keys', revision: 5 }
    await row({ access: 'rekey_pending', allowed: [], task })
    tasks.task = detailOf({ allowed: ['claim'], task })
    change({ ...ids, taskIds: null })
    await readsRow()
    expect(buttons(draw('board'))).toMatchObject({ 'row.claim': true })
  })

  it('waits for new keys, which the team calls a pause like that of a restore', async () => {
    tasks.task = detailOf({ access: 'rekey_pending', task: { taskId: 'waits' } })
    await readOpenTasks('team', 'project')
    const paused = { ...project, rekeyPending: true, writesPaused: true }
    const page = draw(
      createElement(TaskBoard, { team: { ...team, projects: [paused] }, projectId: 'project' }),
    )
    expect(page).toContain('teamTasks.board.rekeying')
    expect(page).not.toContain('teamTasks.board.restoring')
  })

  it('is what is allowed once the member has another role, which changes no task', async () => {
    const task = { taskId: 'role', revision: 5 }
    showsTeam({}, { chainSeq: 1 })
    expect(await row({ allowed: ['claim'], task })).toMatchObject({ 'row.claim': true })
    tasks.task = detailOf({ allowed: ['assign', 'claim'], task })
    showsTeam({}, { chainSeq: 2 })
    await readsRow()
    expect(buttons(draw('board'))).toMatchObject({ 'row.assign': true })
  })

  it('is not read again while all is as it was, nor while the server is away', async () => {
    const task = { taskId: 'same', revision: 5 }
    await row({ allowed: ['claim'], task })
    const get = vi.spyOn(tasks.api, 'get')
    await readOpenTasks('team', 'project')
    tasks.task = detailOf({ connection: 'offline', task })
    await readOpenTasks('team', 'project')
    tasks.task = detailOf({ allowed: ['claim'], task })
    await readOpenTasks('team', 'project')
    expect(get).not.toHaveBeenCalled()
  })
})

describe('a task that changes', () => {
  it('is read again and shown as it stands', async () => {
    tasks.task = detailOf({ allowed: ['claim'] })
    draw('task')
    await vi.waitFor(() => expect(offered(draw('task'))).toEqual(['claim']))

    tasks.becomes({
      task: { status: 'manual_active', assignee: me },
      allowed: ['reject', 'deliver'],
    })
    change({ ...ids, taskIds: ['task'] })
    await vi.waitFor(() => expect(useTaskStore.getState().details.task?.data).toBe(tasks.task))
    expect(offered(draw('task'))).toEqual(['reject', 'deliver'])
  })

  it('is read again as soon as the team has its server back', async () => {
    tasks.task = detailOf({ connection: 'offline' })
    showsTeam({ connection: 'offline' })
    draw('task')
    await vi.waitFor(() => expect(useTaskStore.getState().details.task?.data).toBe(tasks.task))
    tasks.task = detailOf({ allowed: ['claim'] })
    showsTeam({ connection: 'online' })
    await vi.waitFor(() => expect(useTaskStore.getState().details.task?.data).toBe(tasks.task))
    expect(offered(draw('task'))).toEqual(['claim'])
  })

  it('is not changed from what a page showed of it before, but shown as it is now', async () => {
    tasks.task = detailOf({ allowed: ['claim'] })
    await readTask({ ...ids, taskId: 'task' })
    const seen = tasks.task.task
    tasks.becomes({ task: { status: 'assigned', assignee: other }, allowed: [] })

    expect(await command(seen, 'claim', {})).toEqual(failed('task_changed'))
    await vi.waitFor(() => expect(useTaskStore.getState().details.task?.data).toBe(tasks.task))
    expect(offered(draw('task'))).toEqual([])
  })

  it('keeps the newest answer when an older one comes after it', async () => {
    const answers: Array<(detail: TeamTaskDetail) => void> = []
    const get = vi
      .spyOn(tasks.api, 'get')
      .mockImplementation(
        () => new Promise((resolve) => answers.push((data) => resolve({ ok: true, data }))),
      )
    const reads = [readTask({ ...ids, taskId: 'task' }), readTask({ ...ids, taskId: 'task' })]
    const newest = detailOf({ task: { revision: 2 } })
    answers[1]!(newest)
    answers[0]!(detailOf())
    await Promise.all(reads)
    get.mockRestore()
    expect(useTaskStore.getState().details.task?.data).toBe(newest)
  })
})

describe('somebody else who signs in on this computer', () => {
  const signsIn = (myAccountId: string) => showsTeam({ myAccountId })

  it('does not continue a delivery with a late answer for another member', async () => {
    signsIn('me')
    draw('task')
    tasks.api.finishManual = async () => {
      signsIn('other')
      return { ok: true, data: tasks.task }
    }
    const result = await command(tasks.task.task, 'finishManual', { attemptId: 'a1' })
    expect(result).toEqual(failed('unconfirmed'))
    signsIn('me')
    tasks.fate = (answer) => {
      signsIn('other')
      return answer
    }
    expect(await createTask({ ...ids, content: tasks.task.content! })).toEqual(
      failed('unconfirmed'),
    )
  })

  it('finds nothing of the one before them, and is offered what they may do', async () => {
    tasks.task = detailOf({ allowed: ['assign', 'claim'] })
    signsIn('me')
    draw('task')
    await vi.waitFor(() => expect(offered(draw('task'))).toEqual(['assign', 'claim']))
    keepResultDraft('a1', { summary: 'Typed and not sent' } as ResultDraft)
    const late = readTask({ ...ids, taskId: 'other-task' })

    // The task is as it was, so only the account says that it has to be read again.
    tasks.task = { ...tasks.task, allowed: ['claim'] }
    signsIn('other')
    const { details, resultDrafts } = useTaskStore.getState()
    expect({ details, resultDrafts }).toEqual({ details: {}, resultDrafts: {} })
    await late
    expect(useTaskStore.getState().details).not.toHaveProperty('other-task')
    await vi.waitFor(() => expect(offered(draw('task'))).toEqual(['claim']))
  })
})

describe('asking for something', () => {
  beforeEach(async () => {
    tasks.task = detailOf({ allowed: ['claim'] })
    await readTask({ ...ids, taskId: 'task' })
  })

  it('is done once when it is clicked twice', async () => {
    const { task } = tasks.task
    const [first, second] = await Promise.all([
      command(task, 'claim', {}),
      command(task, 'claim', {}),
    ])
    expect(first.ok && second.ok).toBe(true)
    expect(tasks.asked).toHaveLength(2)
    expect(tasks.done.size).toBe(1)
    expect(tasks.task.task.revision).toBe(task.revision + 1)
  })

  it('is the same request again after no answer, and a new one after an answer', async () => {
    const { task } = tasks.task
    tasks.fate = () => failed('unconfirmed')
    expect(await command(task, 'claim', {})).toEqual(failed('unconfirmed'))
    tasks.fate = (answer) => answer
    expect((await command(task, 'claim', {})).ok).toBe(true)
    expect(tasks.done.size).toBe(1)

    tasks.fate = () => failed('offline')
    const input = { ...ids, content: tasks.task.content! }
    await createTask(input)
    await createTask(input)
    expect(new Set(tasks.asked).size).toBe(3)
  })
})

describe('the commit that a new task starts from', () => {
  // As the team's records have the folder, which is from when it was linked.
  const linked = {
    ...{ projectId: 'project', repoId: 'repo', localPath: '/app', remoteName: 'origin' },
    ...{ detectedRemoteUrl: null, detectedBranch: 'main', baselineCommit: null },
    ...{ status: 'bound', checkedAt: 1 },
  } as const satisfies LocalRepoBindingRecord
  const withFolder = {
    ...project,
    repo: {
      repoId: 'repo',
      hostType: 'custom',
      canonicalUrl: 'https://git.example/app',
      version: 1,
    },
    localBinding: linked,
  } as TeamProjectSummary
  const Form = () =>
    createElement(TaskForm, {
      scope: { team, project: withFolder, lead: true, names },
      detail: null,
    })

  it('is the one that its linked folder has now', async () => {
    folder = { ...linked, baselineCommit: 'a'.repeat(40) }
    expect(draw(createElement(Form))).toContain('teamTasks.make.repoUnlinked')
    await vi.waitFor(() => expect(draw(createElement(Form))).toContain('main @ aaaaaaa'))
  })

  it('stays the same while it is not known whether the task was made', async () => {
    const sees = (isSent: boolean) => {
      const Folder = () => useLinkedFolder(withFolder, isSent)?.baselineCommit ?? 'none'
      return draw(createElement(Folder))
    }
    folder = { ...linked, baselineCommit: 'a'.repeat(40) }
    await vi.waitFor(() => expect(sees(false)).toContain('aaaaaaa'))
    folder = { ...linked, baselineCommit: 'b'.repeat(40) }
    sees(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sees(true)).toContain('aaaaaaa')
  })
})

describe.each(['new', 'edit'] as const)('a late receipt for the %s task form', (form) => {
  it.each([
    'unchanged',
    'edited',
    'left',
    'reopened',
    'another draft',
    'another account',
    'signed out and back',
    'changed account before clicking',
  ])('clears only the sent draft and follows only the original page: %s', async (change) => {
    const editing = form === 'edit'
    const page = {
      kind: 'team-tasks',
      ...ids,
      page: form,
      ...(editing ? { taskId: 'task' } : {}),
    } as const
    const previous = view.useViewStore.getState().main
    const open = vi.spyOn(view, 'openTeamTasks').mockImplementation(() => {})
    const notice = vi.spyOn(notices, 'toast').mockImplementation(() => {})
    const button = vi.spyOn(controls, 'Button')
    try {
      showsTeam({ myAccountId: 'me' })
      view.useViewStore.setState({ main: page })
      tasks.task = detailOf({ allowed: ['update_content'] })
      await readOpenTasks(ids.teamId, ids.projectId)
      const id = editing ? tasks.task.task.taskId : ids.projectId
      const draft: TaskDraft = {
        title: 'Sent',
        description: 'Fix the form',
        acceptance: '',
        priority: 3,
        permission: 'commands',
        assigneeId: null,
        reviewerId: null,
        base: editing ? tasks.task.task.contentVersion : null,
      }
      keepTaskDraft(id, draft)
      const later = { ...draft, title: 'Still writing' }
      const pending = Promise.withResolvers<TeamTaskResult<TeamTaskDetail>>()
      const save = vi.fn(() => pending.promise)
      if (editing) tasks.api.updateContent = save
      else tasks.api.create = save
      const formPage = () =>
        draw(
          createElement(TaskForm, {
            scope: { team, project, lead: true, names },
            detail: editing ? tasks.task : null,
          }),
        )
      formPage()
      const label = editing ? 'teamTasks.make.save' : 'teamTasks.make.addUnclaimed'
      const submit = button.mock.calls.find(([p]) => p.children === label)?.[0]
        .onClick as () => void
      submit()
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          ...ids,
          myAccountId: 'me',
          content: expect.objectContaining({ title: draft.title }),
        }),
      )
      if (change === 'edited') keepTaskDraft(id, later)
      if (
        ['left', 'reopened', 'another draft', 'changed account before clicking'].includes(change)
      ) {
        view.useViewStore.setState({ main: { kind: 'team-tasks', ...ids } })
        // History can restore the exact object, while opening the form afresh makes a new one.
        if (change === 'reopened') view.useViewStore.setState({ main: page })
        if (change === 'another draft') {
          view.useViewStore.setState({ main: { ...page } })
          keepTaskDraft(id, later)
          formPage()
        }
      }
      const switched = change === 'another account' || change === 'signed out and back'
      if (switched) {
        showsTeam({ myAccountId: 'other' })
        if (change === 'signed out and back') showsTeam({ myAccountId: 'me' })
        keepTaskDraft(id, later)
      }
      pending.resolve({ ok: true, data: tasks.task })
      await new Promise<void>((done) => setImmediate(done))
      const saved = () => useTaskStore.getState().taskDrafts[id]
      const destination = { projectId: ids.projectId, taskId: tasks.task.task.taskId }
      if (change === 'unchanged') {
        expect(saved()).toBeUndefined()
        expect(open).toHaveBeenCalledWith(ids.teamId, destination)
        expect(notice).not.toHaveBeenCalled()
        return
      }
      if (change === 'reopened' && !editing) {
        // A click after the success notice has gone must not create a second task.
        button.mockClear()
        formPage()
        const next = button.mock.calls.find(([p]) => p.children === label)![0]
        if (!next.disabled) (next.onClick as () => void)()
        await new Promise<void>((done) => setImmediate(done))
        expect(save).toHaveBeenCalledTimes(1)
        expect(next.disabled).toBe(true)
      }
      const wanted =
        switched || change === 'edited' || change === 'another draft' ? later : undefined
      expect(saved()).toBe(wanted)
      expect(open).not.toHaveBeenCalled()
      if (switched) {
        expect(notice).not.toHaveBeenCalled()
        return
      }
      expect(notice).toHaveBeenCalledTimes(1)
      const [title, action] = notice.mock.calls[0]!
      expect(title).toBe(editing ? 'teamTasks.make.updated' : 'teamTasks.make.created')
      if (change === 'changed account before clicking') showsTeam({ myAccountId: 'other' })
      action!.onClick({} as HTMLElement)
      if (change === 'changed account before clicking') expect(open).not.toHaveBeenCalled()
      else {
        expect(open).toHaveBeenCalledWith(ids.teamId, destination)
        expect(saved()).toBe(wanted)
      }
    } finally {
      button.mockRestore()
      notice.mockRestore()
      open.mockRestore()
      view.useViewStore.setState({ main: previous })
      showsTeam({ myAccountId: 'me' })
    }
  })
})

describe('a late delivery receipt', () => {
  it.each(['unchanged', 'edited', 'another task', 'another account', 'reopened'])(
    'applies only to the submitted draft and page: %s',
    async (change) => {
      const page = { kind: 'team-tasks', ...ids, taskId: 'task', page: 'result' } as const
      const previous = view.useViewStore.getState().main
      const back = vi.spyOn(view, 'openTeamTasks').mockImplementation(() => {})
      const button = vi.spyOn(controls, 'Button')
      try {
        showsTeam({ myAccountId: 'me' })
        view.useViewStore.setState({ main: page })
        const attempt = {
          ...{ attemptId: 'a1', attemptNo: 1, by: me },
          mode: 'manual',
          place: 'this_computer',
          status: 'pending_publish',
          ...{ startedAt: 1, endedAt: 2, stopReason: null },
        } as const
        tasks.task = detailOf({
          task: { status: 'pending_publish', assignee: me, attempt },
          allowed: ['deliver'],
        })
        await readTask(page)
        const draft: ResultDraft = {
          ...{ summary: 'Sent', tests: '', unfinished: '', pullRequest: '' },
          ...{ branch: '', commit: '', typed: {}, on: {} },
        }
        keepResultDraft('a1', draft)
        const edited = { ...draft, summary: 'Still typing' }
        const deliver = vi.fn(async () => ({ ok: true as const, data: tasks.task }))
        tasks.api.deliver = deliver
        draw(
          createElement(TaskPage, {
            scope: { team, project, lead: true, names },
            taskId: page.taskId,
            page: page.page,
          }),
        )
        // Invoke the real submit handler. The static render cannot wait for the draft checker.
        const send = button.mock.calls.find(([p]) => p.children === 'teamTasks.deliver.send')
        const submit = send?.[0].onClick as () => void
        submit()
        expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ attemptId: 'a1' }))
        if (change === 'edited') keepResultDraft('a1', edited)
        if (change === 'another task' || change === 'reopened') {
          view.useViewStore.setState({ main: { ...page, taskId: 'elsewhere' } })
          // Going back through history can restore the very same page object.
          if (change === 'reopened') view.useViewStore.setState({ main: page })
          else keepResultDraft('a2', edited)
        }
        if (change === 'another account') {
          showsTeam({ myAccountId: 'other' })
          keepResultDraft('a2', edited)
        }
        // The resolved API promise and all continuations run before the next event loop turn.
        await new Promise<void>((done) => setImmediate(done))
        const drafts = useTaskStore.getState().resultDrafts
        expect(drafts.a1).toEqual(change === 'edited' ? edited : undefined)
        if (change.startsWith('another')) expect(drafts.a2).toEqual(edited)
        if (change === 'unchanged') {
          expect(back).toHaveBeenCalledWith('team', { projectId: 'project', taskId: 'task' })
        } else expect(back).not.toHaveBeenCalled()
      } finally {
        button.mockRestore()
        back.mockRestore()
        view.useViewStore.setState({ main: previous })
        showsTeam({ myAccountId: 'me' })
      }
    },
  )
})

describe('the code that is sent with a result', () => {
  it('keeps local files and tests out of the report until each is chosen', () => {
    const blank: ResultDraft = {
      ...{ summary: 'Done', tests: '', unfinished: '', pullRequest: '' },
      ...{ branch: '', commit: '', typed: {}, on: {} },
    }
    const result = {
      reply: 'Private reply',
      changedFiles: ['one.ts', 'two.ts'],
      tests: [{ command: 'pnpm test', passed: true }],
    }
    const offered = offerRunDetails(blank, result, (_, values) => String(values?.command))
    expect(offered.files).toBe('one.ts\ntwo.ts')
    expect(offered.tests).toContain('pnpm test')
    expect(selectedReport(offered)).toEqual({ summary: 'Done', tests: null, unfinished: null })
    expect(selectedReport({ ...offered, on: { ...offered.on, files: true } })).toEqual({
      summary: 'Done\n\none.ts\ntwo.ts',
      tests: null,
      unfinished: null,
    })
    const edited = { ...offered, tests: 'Checked by hand', on: { tests: true } }
    expect(selectedReport(offerRunDetails(edited, result, () => 'new'))).toEqual({
      summary: 'Done',
      tests: 'Checked by hand',
      unfinished: null,
    })
  })

  const base = '0'.repeat(40)
  const first = '1'.repeat(40)
  const second = '2'.repeat(40)
  const copyAt = (headCommit: string) => ({
    ...{ runId: 'r1', branch: 'task/7', baseCommit: base, headCommit },
    ...{ exists: true, dirtyFiles: [], aheadCommits: 1 },
  })
  const nothing: ResultCode = { branch: '', commit: '', typed: {} }

  it('is what its copy has once the member has committed the rest', () => {
    expect(codeNow(nothing, copyAt(base))).toEqual({ ...nothing, branch: 'task/7' })
    const before = codeNow(nothing, copyAt(first))
    expect(before).toEqual({ ...nothing, branch: 'task/7', commit: first })
    expect(codeNow(before, copyAt(second))).toEqual({ ...before, commit: second })
  })

  it('is what the member typed, and what was there before the copy was gone', () => {
    const typed = { ...nothing, branch: 'fix/links', typed: { branch: true } }
    const before = codeNow(typed, copyAt(first))
    expect(before).toEqual({ ...typed, commit: first })
    const own = { ...before, commit: second, typed: { branch: true, commit: true } }
    expect(codeNow(own, copyAt(first))).toEqual(own)
    const gone = { ...copyAt(first), exists: false, headCommit: null, aheadCommits: 0 }
    expect(codeNow(before, gone)).toEqual(before)
    expect(codeNow(before, null)).toEqual(before)
  })
})

describe('a run on this computer', () => {
  it('hides the retry when the host no longer has the unsaved answer', () => {
    const props = { run: null, attemptNo: 1, again: vi.fn(), steps: undefined }
    const data = { reply: null, changedFiles: null, saveFailed: true, canRetrySave: false } as const
    const message = draw(createElement(LocalResult, { ...props, result: { ok: true, data } }))
    expect(message).not.toContain('teamTasks.board.retry')
    expect(message).toContain('teamTasks.run.resultUnavailable')
  })

  it('offers a retry only when a new result could not be saved', () => {
    const props = { run: null, attemptNo: 1, again: vi.fn(), steps: undefined }
    const old = draw(createElement(LocalResult, { ...props, result: { ok: true, data: null } }))
    expect(old).toBe('')
    const data = { reply: null, changedFiles: null, saveFailed: true } as const
    const message = draw(createElement(LocalResult, { ...props, result: { ok: true, data } }))
    expect(message).toContain('teamTasks.run.resultUnsaved')
    expect(message).toContain('teamTasks.board.retry')
    const held = { ...data, canRetrySave: true }
    const retry = draw(createElement(LocalResult, { ...props, result: { ok: true, data: held } }))
    expect(retry).toContain('teamTasks.board.retry')
  })

  it('reads the missing description of an answered question after reopening the window', () => {
    const localResult = vi.fn(async () => ({ ok: true as const, data: null }))
    tasks.api.localResult = localResult
    const attempt = {
      ...{ attemptId: 'a1', attemptNo: 1, by: me },
      mode: 'agent',
      place: 'this_computer',
      status: 'running',
      ...{ startedAt: 1, endedAt: null, stopReason: null },
    } as const
    const run = {
      ...{ ...ids, taskId: 'task', attemptId: 'a1', attemptNo: 1 },
      ...{ runId: 'a1', phase: 'running', endedAt: null },
      run: {
        audit: [{ action: 'tool_confirmation_allowed', requestId: 'answered', at: 1 }],
      },
    } as unknown as TeamTaskRun
    useTaskStore.setState({ runs: [run] })
    function Read() {
      useLocalResult(team.summary, tasks.task.task, attempt)
      return null
    }
    draw(createElement(Read))
    expect(localResult).toHaveBeenCalledWith({
      ...ids,
      taskId: 'task',
      attemptId: 'a1',
      myAccountId: 'me',
    })
  })

  it('asks for a saved result only for the attempt and account that ran it here', async () => {
    const localResult = vi.fn(async () => ({ ok: true as const, data: null }))
    tasks.api.localResult = localResult
    tasks.api.inspectWorktree = async () => failed('not_found')
    const attempt = {
      ...{ attemptId: 'a1', attemptNo: 1, by: me },
      mode: 'agent',
      place: 'this_computer',
      status: 'pending_publish',
      ...{ startedAt: 1, endedAt: 2, stopReason: null },
    } as const
    const run = {
      ...{ ...ids, taskId: 'task', attemptId: 'a1', attemptNo: 1 },
      ...{ runId: 'a1', run: null, phase: 'finished', endedAt: 2 },
    } as TeamTaskRun
    const show = async (by: TeamTaskPerson) => {
      tasks.task = detailOf({
        task: { status: 'pending_publish', assignee: me, attempt: { ...attempt, by } },
      })
      await readTask({ ...ids, taskId: 'task' })
      useTaskStore.setState({ runs: [run] })
      draw(
        createElement(TaskPage, {
          scope: { team, project, lead: true, names },
          taskId: 'task',
          page: 'result',
        }),
      )
    }
    await show(other)
    expect(localResult).not.toHaveBeenCalled()
    await show(me)
    expect(localResult).toHaveBeenCalledWith({
      ...ids,
      taskId: 'task',
      attemptId: 'a1',
      myAccountId: 'me',
    })
  })

  it('shows as it is told, without being read again', async () => {
    const run = { ...ids, taskId: 'task', attemptId: 'a1', run: null, phase: 'starting' }
    useTaskStore.setState({ runs: [] })
    draw('task')
    putRun(run as TeamTaskRun)
    runChange({ ...run, phase: 'running' } as TeamTaskRun)
    expect(useTaskStore.getState().runs).toEqual([{ ...run, phase: 'running' }])
  })
})

describe('a command that a run asks about', () => {
  // All that a host sent of it before it sent the command itself.
  const question = {
    ...{ requestId: 'q1', runId: 'a1', toolCallId: 't1', toolName: 'bash', toolKind: 'execute' },
    ...{ executable: 'echo', args: ['one', 'echo', 'two words'], targetPaths: [] },
    ...{ cwd: '/workspace', networkCapability: 'none', changeScope: 'isolated_worktree' },
    ...{ risk: 'safe', reason: '', createdAt: 1, expiresAt: 1 },
  } as unknown as TeamToolConfirmationRequest
  const CHARACTERS = { lt: '<', gt: '>', quot: '"', '#x27': "'", amp: '&' }

  // Off a Mac the card sets its key's name in an effect, and those run at every draw here.
  beforeEach(() => void vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel'))

  /** The command in full on the card for it. */
  function onCard(asked: TeamToolConfirmationRequest): string | undefined {
    const card = createElement(ConfirmCard, {
      ...{ question: asked, harnessId: 'pi', isHeld: false, more: 0 },
    })
    // The card is put into the page only once that is there, unless it is part of another one.
    const page = draw(
      createElement(ProtectedPortalContext, { value: {} as HTMLElement, children: card }),
    )
    return /<pre><span[^>]*>\$ <\/span>(.*?)<\/pre>/s
      .exec(page)?.[1]!
      .replace(/&(.+?);/g, (_, name: keyof typeof CHARACTERS) => CHARACTERS[name])
  }

  it.each(['echo one\necho "two  words"', "cat <<'END' # as it is\n\t$(pwd) & <b>\nEND\n"])(
    'reads as it runs, on its card and in the record: %j',
    (command) => {
      const asked = { ...question, command }
      expect(onCard(asked)).toBe(command)

      const run = { ...ids, taskId: 'task', attemptId: 'a1' }
      putRun({ ...run, run: { pendingConfirmations: [asked] } } as unknown as TeamTaskRun)
      putRun({ ...run, run: { pendingConfirmations: [] } } as unknown as TeamTaskRun)
      expect(commandText(questionOf('q1')!)).toBe(command)
    },
  )

  it('still reads as its words where the host sends no more than those', () => {
    expect(commandText(question)).toBe("echo one echo 'two words'")
  })
})
