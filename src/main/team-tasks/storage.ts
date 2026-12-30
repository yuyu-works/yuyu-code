// What this computer keeps of a team's tasks. The texts stay encrypted, as they came. The steps are
// here because they were verified, and pin what the server may say of them later. It all goes with
// the team's keys when the member leaves, except for where the runs of this computer worked.

import { access, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  bytesToUuid,
  fromBase64,
  toBase64,
  uuidToBytes,
  type LocalTaskProject,
  type TeamTaskCommand,
  type TeamTaskLock,
  type TeamTaskRecovery,
  type TeamTaskRecoveryList,
  type TeamTaskRef,
  type TeamTaskRun,
} from '@shared/teams'
import { readJsonFile, writeFileAtomic } from '../json-file'
import { readTeamFile, teamTaskRunsPath, teamTasksPath } from '../teams/storage'
import { resumeHistory, type TaskHistory, type TaskObjectRecord } from './history'
import type { ServerRow, ServerStep, ServerTask, TaskWrite } from './http'

interface StoredObject {
  header: string
  ciphertext: string
  signature: string
}

interface StoredStep {
  body: string
  signature: string
  receipt: string
  /** Whose device signed it, in hex. */
  account: string
  /** When the server took it. */
  at: number
  /** The text it points to, once it was read and checked. */
  object?: StoredObject
}

export interface StoredTask {
  version: 1
  /** Verified, oldest first. What contradicts them locks the task and never replaces them. */
  steps: StoredStep[]
  lock: TeamTaskLock | null
  /** What the server gave out as the step the lock names. */
  contradiction: StoredStep | null
  /** The task in the server's words, which nobody signed, and when it said them. */
  server: ServerTask | null
  syncedAt: number | null
}

/** A task as saved, with what its steps add up to. */
export interface SavedTask {
  stored: StoredTask
  history: TaskHistory | null
}

export interface StoredList {
  version: 1
  rows: ServerRow[]
  syncedAt: number | null
}

/** A command as it was sent. It is written first and goes once its outcome is known. */
export interface StoredSubmission extends TeamTaskRef {
  version: 1
  requestId: string
  command: TeamTaskCommand | 'create'
  /** Digest of what the member asked for: another wish needs another request ID. */
  wish: string
  write: TaskWrite
  /** The step it adds, which tells from the task's history whether it was taken. */
  step: { seq: number; hash: string }
  since: number
  lastSentAt: number
}

/** A run of this computer, from before the server is asked for it until its worktree is gone. */
export interface StoredRun extends Omit<TeamTaskRun, 'runId' | 'lease' | 'run'> {
  version: 1
  /**
   * Whether the executor was ever asked to start it. It is written first, so that without it
   * nothing of the run can be left, whatever happened to the app.
   */
  launched: boolean
  /** Only the failure is journaled. The answer stays with the isolated run. */
  resultSaveFailed?: true
  /** Its worktree was made read-only, as the member may no longer work on the task. */
  locked?: boolean
}

const FILE_MODE = 0o600
const DIR_MODE = 0o700
const FILE_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/

export function emptyTask(lock: TeamTaskLock | null = null): StoredTask {
  return { version: 1, steps: [], lock, contradiction: null, server: null, syncedAt: null }
}

export function storedStep(step: ServerStep, account: string): StoredStep {
  return {
    body: toBase64(step.body),
    signature: toBase64(step.signature),
    receipt: toBase64(step.receipt),
    account,
    at: step.at,
  }
}

export function storedObject(record: TaskObjectRecord): StoredObject {
  return {
    header: toBase64(record.header),
    ciphertext: toBase64(record.ciphertext),
    signature: toBase64(record.signature),
  }
}

export function objectOf(step: StoredStep): TaskObjectRecord | null {
  return (
    (step.object && {
      header: fromBase64(step.object.header),
      ciphertext: fromBase64(step.object.ciphertext),
      signature: fromBase64(step.object.signature),
    }) ??
    null
  )
}

function uuidSegment(id: string): string {
  if (!FILE_NAME.test(`${id}.json`)) throw new Error('Invalid ID for a task file')
  return id
}
const fileOf = (folder: string, id: string) => join(folder, `${uuidSegment(id)}.json`)

function historyOf(taskId: string, steps: StoredStep[]): TaskHistory | null {
  return resumeHistory(
    uuidToBytes(taskId),
    steps.map(({ body, account }) => ({ body: fromBase64(body), account })),
  )
}

/** A read-only inquiry never enters the workspace or asks Git to refresh its index. */
async function workspaceOf(userDataPath: string, attemptId: string): Promise<string | null> {
  const folder = join(userDataPath, 'team-isolation', 'runs', uuidSegment(attemptId))
  const path = join(folder, 'workspace')
  try {
    // A replaced folder is not proof that a copy is missing.
    if (!(await lstat(folder)).isDirectory() || !(await lstat(path)).isDirectory()) {
      throw new Error('Could not verify the local copy')
    }
    return path
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export class TaskStore {
  private readonly dir: string
  private readonly outbox: string
  private readonly runs: string

  /** `teamDir` is the team's own, from `teamDirPath`. */
  constructor(readonly teamDir: string) {
    this.dir = teamTasksPath(teamDir)
    this.outbox = join(this.dir, 'outbox')
    this.runs = teamTaskRunsPath(teamDir)
  }

  private taskFile({ projectId, taskId }: Omit<TeamTaskRef, 'teamId'>): string {
    return fileOf(join(this.dir, uuidSegment(projectId)), taskId)
  }

  private async write(file: string, value: unknown): Promise<void> {
    // Its folder is what puts a team on this computer, so one that was taken off gets no new one.
    await access(this.teamDir)
    await mkdir(dirname(file), { recursive: true, mode: DIR_MODE })
    await writeFileAtomic(file, `${JSON.stringify(value)}\n`, FILE_MODE)
  }

  /** The IDs in a folder. One that is not there holds nothing; one that will not open throws. */
  private async ids(folder: string): Promise<string[]> {
    try {
      const names = await readdir(folder)
      return names.flatMap((name) => FILE_NAME.exec(name)?.[1] ?? [])
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  async readTask(ref: TeamTaskRef, now: number): Promise<SavedTask | null> {
    let history: TaskHistory | null = null
    const value = await readTeamFile(this.taskFile(ref), (task) => {
      try {
        history = historyOf(ref.taskId, task.steps as StoredStep[])
        return true
      } catch {
        return false
      }
    })
    if (value === 'missing') return null
    if (value !== 'damaged') return { stored: value as unknown as StoredTask, history }
    // What was verified is gone, and with it what the server's next answer would be held against.
    const stored = emptyTask({ reason: 'damaged', seq: null, detectedAt: now })
    await this.writeTask(ref, stored)
    return { stored, history: null }
  }

  async writeTask(ref: TeamTaskRef, task: StoredTask): Promise<void> {
    await this.write(this.taskFile(ref), task)
  }

  async removeTask(ref: TeamTaskRef): Promise<void> {
    await rm(this.taskFile(ref), { force: true })
  }

  async removeProject(projectId: string): Promise<void> {
    await rm(join(this.dir, uuidSegment(projectId)), { recursive: true, force: true })
  }

  /** All but where the runs worked, as when the team's keys go. */
  async removeAll(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true })
  }

  /** The list as the server last gave it. A damaged one is only read again. */
  async readList(projectId: string): Promise<StoredList> {
    const file = join(this.dir, uuidSegment(projectId), 'list.json')
    const value = await readTeamFile(file, ({ rows }) => Array.isArray(rows))
    if (value === 'missing' || value === 'damaged') return { version: 1, rows: [], syncedAt: null }
    return value as unknown as StoredList
  }

  async writeList(projectId: string, list: StoredList): Promise<void> {
    await this.write(join(this.dir, uuidSegment(projectId), 'list.json'), list)
  }

  /** Every file in a folder that is what its name says. */
  private async readAll(
    folder: string,
    valid: (id: string, value: Record<string, unknown>) => boolean,
  ): Promise<unknown[]> {
    const out: unknown[] = []
    for (const id of await this.ids(folder)) {
      const value = await readTeamFile(fileOf(folder, id), (value) => valid(id, value))
      if (typeof value === 'object') out.push(value)
    }
    return out
  }

  async readSubmissions(): Promise<StoredSubmission[]> {
    const all = await this.readAll(
      this.outbox,
      (id, { requestId, write, step }) => requestId === id && Boolean(write) && Boolean(step),
    )
    return all as StoredSubmission[]
  }

  async writeSubmission(submission: StoredSubmission): Promise<void> {
    await this.write(fileOf(this.outbox, submission.requestId), submission)
  }

  async removeSubmission(requestId: string): Promise<void> {
    await rm(fileOf(this.outbox, requestId), { force: true })
  }

  async readRuns(): Promise<StoredRun[]> {
    const all = await this.readAll(
      this.runs,
      (id, { attemptId, taskId, phase }) =>
        attemptId === id && typeof taskId === 'string' && typeof phase === 'string',
    )
    return all as StoredRun[]
  }

  /** A local inquiry must not recover, change or quarantine a run. */
  async readRun(attemptId: string): Promise<StoredRun | null> {
    const read = await readJsonFile(fileOf(this.runs, attemptId))
    if (read.kind === 'missing') return null
    const run = read.kind === 'ok' ? (read.value as Partial<StoredRun> | null) : null
    if (run?.version !== 1 || run.attemptId !== attemptId || typeof run.launched !== 'boolean') {
      throw new Error('Could not read the local task run')
    }
    return run as StoredRun
  }

  /** The server's list can omit a rolled-back task. Use this member's own files, without
   * readTask or readRuns: those can quarantine a file and replace its lock. */
  async recoveryCopies(
    { teamId, projectId, includeMissing }: LocalTaskProject & { includeMissing?: boolean },
    userDataPath: string,
  ): Promise<TeamTaskRecoveryList> {
    // List each directory outside the per-record guards. A failed listing has no known count.
    let unreadable = 0
    const rows = new Map<string, TeamTaskRecovery>()
    for (const taskId of await this.ids(join(this.dir, uuidSegment(projectId)))) {
      try {
        const recordPath = this.taskFile({ projectId, taskId })
        const read = await readJsonFile(recordPath)
        if (read.kind === 'missing') continue
        const task = read.kind === 'ok' ? (read.value as Partial<StoredTask> | null) : null
        if (task?.version !== 1 || !Array.isArray(task.steps) || task.lock === undefined) {
          throw new Error('Could not read the local task')
        }
        // A fork or an invalid step does not say that the server has fewer steps.
        if (task.lock?.reason !== 'rollback') continue
        const { seq, detectedAt } = task.lock
        const history = historyOf(taskId, task.steps)
        const localSteps = task.steps.length
        if (
          !history ||
          history.steps.some(
            ({ event }) =>
              bytesToUuid(event.team) !== teamId || bytesToUuid(event.project) !== projectId,
          ) ||
          seq === null ||
          !Number.isSafeInteger(seq) ||
          seq < 1 ||
          seq > localSteps ||
          !Number.isSafeInteger(detectedAt)
        ) {
          throw new Error('Could not verify the local task history')
        }
        // The rollback lock names the first missing signed step. A run can advance the revision
        // without adding a signed step, so revisions cannot measure this gap.
        const serverSteps = seq - 1
        rows.set(taskId, {
          taskId,
          recordPath,
          detectedAt,
          localSteps,
          serverSteps,
          missingSteps: localSteps - serverSteps,
          copies: [],
        })
      } catch {
        unreadable++
      }
    }
    for (const attemptId of await this.ids(this.runs)) {
      try {
        const run = await this.readRun(attemptId)
        if (!run?.launched || run.teamId !== teamId || run.projectId !== projectId) continue
        const row = rows.get(run.taskId)
        if (!row) continue
        const { attemptNo } = run
        if (!Number.isSafeInteger(attemptNo) || attemptNo < 1) {
          throw new Error('Invalid local attempt')
        }
        const path = await workspaceOf(userDataPath, attemptId)
        if (path) row.copies.push({ attemptId, attemptNo, path })
        else if (includeMissing) (row.missingCopies ??= []).push({ attemptId, attemptNo })
      } catch {
        unreadable++
      }
    }
    for (const { copies } of rows.values()) copies.sort((a, b) => b.attemptNo - a.attemptNo)
    return {
      rows: [...rows.values()].sort((a, b) => b.detectedAt - a.detectedAt),
      unreadable,
    }
  }

  async writeRun(run: StoredRun): Promise<void> {
    await this.write(fileOf(this.runs, run.attemptId), run)
  }

  async removeRun(attemptId: string): Promise<void> {
    await rm(fileOf(this.runs, attemptId), { force: true })
  }
}
