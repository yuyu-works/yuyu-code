import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { LocalTaskAttempt, TeamTaskLocalResult, TeamTaskResult } from '@shared/teams'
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
  return { ok: true, data: { reply, changedFiles } }
}
