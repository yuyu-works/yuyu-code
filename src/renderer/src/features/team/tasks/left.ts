// What tasks left on this computer: the copies of the code that their runs worked in, and what
// still runs. Asked for before a server or a team goes, and with it all that the app knows of them.

import type { MembershipScope, TeamTaskRun } from '@shared/teams'
import { platform } from '@renderer/lib/platform'
import { ask, taskClient } from './client'
import { holdsWork, lookInto, type Look } from './look'
import { mayGoOn } from './model'

export interface Left {
  run: TeamTaskRun
  /** Not of a run that is still starting, which has no copy yet. */
  look?: Look
}

/** What these teams' tasks left here or still run here. Null when that could not be read. */
export async function findLeft(
  teamIds: readonly string[],
  scope?: MembershipScope,
): Promise<Left[] | null> {
  if (scope && !taskClient()) return []
  const runs = await ask((client) => (scope ? client.runsForLeave(scope) : client.runs()))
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
  return now ? deleteCopies(now) : 'notDeleted'
}

async function deleteCopies(
  copies: readonly Left[],
  checkAgain = false,
): Promise<LeftFailure | null> {
  for (const { run } of copies) {
    const { runId } = run
    if (!runId) continue
    if (checkAgain && holdsWork((await lookInto(runId)).found)) return 'notDeleted'
    const deleted = await ask((client) => client.removeWorktree({ runId }))
    if (!deleted.ok && deleted.code !== 'not_found') return 'notDeleted'
  }
  return null
}

/** A server may refuse the departure even after the preview. Stop first, but delete only
 * after an acknowledgement, and only the attempts in the question the user answered. */
export async function leaveWithCopies(
  scope: MembershipScope,
  shown: readonly Left[] | null,
  deletes: boolean,
  acceptsLoss: boolean,
  leave: () => Promise<boolean>,
): Promise<LeftFailure | 'changed' | null> {
  const teams = [scope.teamId]
  const stopped = await clearLeft(shown ?? [], teams, false)
  if (stopped) return stopped
  const now = await findLeft(teams, scope)
  if (!now) {
    if (shown || deletes) return 'changed'
  } else {
    for (const { run, look } of now) {
      if (run.endedAt === null || !shown?.some((one) => one.run.attemptId === run.attemptId)) {
        return 'changed'
      }
      if (mayGoOn(run)) return 'notStopped'
      if (deletes && !acceptsLoss && (!look || holdsWork(look.found))) return 'changed'
    }
  }
  if (!(await leave()) || !deletes || !now) return null
  return deleteCopies(now, !acceptsLoss)
}
