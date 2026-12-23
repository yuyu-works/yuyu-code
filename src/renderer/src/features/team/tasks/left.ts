// What tasks left on this computer: the copies of the code that their runs worked in, and what
// still runs. Asked for before a server or a team goes, and with it all that the app knows of them.

import type { TeamTaskRun } from '@shared/teams'
import { platform } from '@renderer/lib/platform'
import { ask } from './client'
import { lookInto, type Look } from './look'

export interface Left {
  run: TeamTaskRun
  /** Not of a run that is still starting, which has no copy yet. */
  look?: Look
}

/** What these teams' tasks left here or still run here. Null when that could not be read. */
export async function findLeft(teamIds: readonly string[]): Promise<Left[] | null> {
  const runs = await ask((client) => client.runs())
  if (!runs.ok) return null
  const left = runs.data.map(async (run): Promise<Left[]> => {
    if (!teamIds.includes(run.teamId)) return []
    const look = run.runId ? await lookInto(run.runId) : undefined
    const isKept = look && look.found?.exists !== false && run.run?.worktreePreserved !== false
    return isKept || run.endedAt === null ? [{ run, look }] : []
  })
  return (await Promise.all(left)).flat()
}

// Tasks run on Linux only, so elsewhere there is nothing to miss.
export const mayBeSome = platform === 'linux'

/** Whether there is something to decide on. What could not be read may be there. */
export async function leavesSomething(teamIds: readonly string[]): Promise<boolean> {
  const left = await findLeft(teamIds)
  return left ? left.length > 0 : mayBeSome
}

export type LeftFailure = 'notStopped' | 'notDeleted'

/** Stops what still runs, since nothing could afterwards, and deletes the copies when asked to. */
export async function clearLeft(
  left: readonly Left[],
  teamIds: readonly string[],
  deletes: boolean,
): Promise<LeftFailure | null> {
  for (const { run } of left) {
    if (run.endedAt !== null) continue
    const { teamId, projectId, taskId, attemptId } = run
    const stopped = await ask((client) => client.stop({ teamId, projectId, taskId, attemptId }))
    if (!stopped.ok) return 'notStopped'
  }
  if (!deletes) return null
  // One that was still starting may have its copy by now.
  const now = await findLeft(teamIds)
  if (!now) return 'notDeleted'
  for (const { runId } of now.map(({ run }) => run)) {
    if (!runId) continue
    const deleted = await ask((client) => client.removeWorktree({ runId }))
    if (!deleted.ok && deleted.code !== 'not_found') return 'notDeleted'
  }
  return null
}
