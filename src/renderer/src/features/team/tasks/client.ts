// The way from these pages to the main process, which checks, decrypts and signs every task.

import type { TeamWorktreeInspection } from '@shared/team-isolation'
import type { TeamTaskResult, TeamTasksApi } from '@shared/teams'

/** `headCommit`: the copy's last commit, which is `baseCommit` before any. */
export type CopyInspection = TeamWorktreeInspection & { headCommit?: string | null }

/** Null in a browser, which has none of a team's keys, and while team tasks are off. */
export function taskClient(): TeamTasksApi | null {
  return (window.kettu as { teamTasks?: TeamTasksApi } | undefined)?.teamTasks ?? null
}

/** A call that breaks off counts as one that did not work; the pages have words for that. */
export async function ask<T>(
  call: (client: TeamTasksApi) => Promise<TeamTaskResult<T>>,
): Promise<TeamTaskResult<T>> {
  const client = taskClient()
  if (!client) return { ok: false, code: 'unsupported' }
  try {
    return await call(client)
  } catch (error) {
    console.warn('Could not reach team tasks', error)
    return { ok: false, code: 'service' }
  }
}
