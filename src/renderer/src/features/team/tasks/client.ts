// The way from these pages to the main process, which checks, decrypts and signs every task.

import type { TeamWorktreeInspection } from '@shared/team-isolation'
import type { TeamTaskResult, TeamTasksApi } from '@shared/teams'

export interface TaskClient extends TeamTasksApi {
  /** Shows a run's copy of the code in the file manager. Offered only where main can do it. */
  openWorktree?(input: { runId: string }): Promise<TeamTaskResult<void>>
}

/** `headCommit`: the copy's last commit, where main tells it. */
export type CopyInspection = TeamWorktreeInspection & { headCommit?: string | null }

/** Null in a browser, which has none of a team's keys, and while team tasks are off. */
export function taskClient(): TaskClient | null {
  return (window.kettu as { teamTasks?: TaskClient } | undefined)?.teamTasks ?? null
}

/** A call that breaks off counts as one that did not work; the pages have words for that. */
export async function ask<T>(
  call: (client: TaskClient) => Promise<TeamTaskResult<T>>,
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
