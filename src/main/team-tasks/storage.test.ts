import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { generateUuidV4 } from '@shared/teams'
import { teamDirPath, wipeTeamSecretsAndCache } from '../teams/storage'
import { emptyTask, TaskStore, type StoredRun, type StoredSubmission } from './storage'

const ref = { teamId: generateUuidV4(), projectId: generateUuidV4(), taskId: generateUuidV4() }
const owner = ['a'.repeat(32), generateUuidV4()] as const
let userData: string
let teamDir: string
let store: TaskStore

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'yuyu-task-store-'))
  teamDir = teamDirPath(userData, ...owner, ref.teamId)
  mkdirSync(teamDir, { recursive: true })
  store = new TaskStore(teamDir)
})
afterEach(() => rmSync(userData, { recursive: true, force: true }))

it('locks a task whose file is damaged instead of taking the next answer for the first', async () => {
  expect(await store.readTask(ref, 1)).toBeNull()
  await store.writeTask(ref, emptyTask())
  const folder = join(teamDir, 'tasks', ref.projectId)
  const file = join(folder, `${ref.taskId}.json`)
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, -20))
  const lock = { reason: 'damaged', seq: null, detectedAt: 2 }
  expect((await store.readTask(ref, 2))!.stored.lock).toEqual(lock)
  expect((await new TaskStore(teamDir).readTask(ref, 3))!.stored.lock).toEqual(lock)
  expect(readdirSync(folder)).toHaveLength(2)
})

it('loses everything with the keys of the team but where runs worked', async () => {
  await store.writeTask(ref, emptyTask())
  await store.writeList(ref.projectId, { version: 1, rows: [], syncedAt: 1 })
  await store.writeSubmission({ ...ref, requestId: generateUuidV4() } as StoredSubmission)
  const run = { version: 1, ...ref, attemptId: generateUuidV4(), phase: 'stopped' } as StoredRun
  await store.writeRun(run)
  await wipeTeamSecretsAndCache(userData, ...owner, ref.teamId, null)
  expect(existsSync(join(teamDir, 'tasks'))).toBe(false)
  expect(await store.readRuns()).toEqual([run])
})

it('does not bring back the folder of a team that was taken off this computer', async () => {
  const run = { version: 1, ...ref, attemptId: generateUuidV4(), phase: 'running' } as StoredRun
  await store.writeRun(run)
  await store.writeTask(ref, emptyTask())
  rmSync(teamDir, { recursive: true })
  await expect(store.writeRun({ ...run, phase: 'stopped' })).rejects.toThrow('ENOENT')
  await expect(store.writeTask(ref, emptyTask())).rejects.toThrow('ENOENT')
  expect(existsSync(teamDir)).toBe(false)
})

it('names no file after an ID that is none', async () => {
  const projectId = '../../../secrets'
  await expect(store.writeTask({ ...ref, projectId }, emptyTask())).rejects.toThrow('Invalid ID')
  await expect(store.readTask({ ...ref, taskId: '..' }, 1)).rejects.toThrow('Invalid ID')
  await expect(store.readList(projectId)).rejects.toThrow('Invalid ID')
  await expect(store.removeSubmission('../list')).rejects.toThrow('Invalid ID')
})
