import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  LocalTaskAttempt,
  TeamTaskLocalResult,
  TeamTaskLocalStep,
  TeamTaskResult,
  TeamTaskTestResult,
} from '@shared/teams'
import { readJsonFile } from '../json-file'
import { fail } from './failures'

/** Read only after matching the run journal in the current member's team folder. */
export async function readLocalResult(
  userDataPath: string,
  { attemptId, teamId, taskId }: LocalTaskAttempt,
): Promise<TeamTaskResult<TeamTaskLocalResult | null>> {
  const folder = join(userDataPath, 'team-isolation', 'runs', attemptId)
  const file = join(folder, 'result.json')
  try {
    if (!(await lstat(folder)).isDirectory() || !(await lstat(file)).isFile())
      return fail('service')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, data: null }
    return fail('service')
  }
  const read = await readJsonFile(file)
  if (read.kind === 'missing') return { ok: true, data: null }
  // Parser diagnostics can contain part of a private reply.
  if (read.kind !== 'ok' || !read.value || typeof read.value !== 'object') return fail('service')
  const { version, runId, reply, changedFiles, ...rest } = read.value as Record<string, unknown>
  if (
    version !== 1 ||
    runId !== attemptId ||
    rest.teamId !== teamId ||
    rest.taskId !== taskId ||
    (reply !== null && typeof reply !== 'string') ||
    (changedFiles !== null &&
      (!Array.isArray(changedFiles) || !changedFiles.every((path) => typeof path === 'string')))
  ) {
    return fail('service')
  }
  const data: TeamTaskLocalResult = { reply, changedFiles }
  // Older results have neither list. Only return the named fields, never tool output.
  if (rest.steps !== undefined) {
    if (!Array.isArray(rest.steps)) return fail('service')
    data.steps = []
    for (const raw of rest.steps) {
      const step = localStep(raw)
      if (!step) return fail('service')
      data.steps.push(step)
    }
  }
  if (rest.tests !== undefined) {
    if (!Array.isArray(rest.tests)) return fail('service')
    data.tests = []
    for (const raw of rest.tests) {
      const test = testResult(raw)
      if (!test) return fail('service')
      data.tests.push(test)
    }
  }
  return { ok: true, data }
}

function localStep(raw: unknown): TeamTaskLocalStep | null {
  if (!raw || typeof raw !== 'object') return null
  const { requestId, description, action, at } = raw as Record<string, unknown>
  if (
    typeof requestId !== 'string' ||
    typeof description !== 'string' ||
    typeof at !== 'number' ||
    !Number.isSafeInteger(at) ||
    (action !== 'tool_confirmation_allowed' &&
      action !== 'tool_confirmation_rejected' &&
      action !== 'tool_confirmation_timeout')
  )
    return null
  return { requestId, description, action, at }
}

function testResult(raw: unknown): TeamTaskTestResult | null {
  if (!raw || typeof raw !== 'object') return null
  const { command, passed } = raw as Record<string, unknown>
  if (typeof command !== 'string' || typeof passed !== 'boolean') return null
  return { command, passed }
}
