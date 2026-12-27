// What tasks left on this computer: the copies of the code that their runs worked in, and what
// still runs. Asked for before a server or a team goes, and with it all that the app knows of them.

import type { MembershipScope, TeamTaskRun } from '@shared/teams'
import { TEAM_TASKS } from '@shared/yuyu/features'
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
  if (scope && !taskClient() && !TEAM_TASKS) return []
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
  if (!now) return 'notDeleted'
  for (const { run } of now) {
    const { runId } = run
    if (!runId) continue
    const deleted = await ask((client) => client.removeWorktree({ runId }))
    if (!deleted.ok && deleted.code !== 'not_found') return 'notDeleted'
  }
  return null
}

interface DeletionReport {
  deleted: number
  kept: number
  unknown: number
  records: number
}

// An acknowledgement applies only to the files and commits in that particular preview.
function matchesCopy(before: Left, after: Left, acceptsLoss: boolean): boolean {
  const seen = before.look?.found
  const current = after.look?.found
  if (!seen?.exists || !current?.exists || !seen.contentDigest) return false
  return (
    current.contentDigest === seen.contentDigest &&
    seen.runId === before.run.runId &&
    current.runId === after.run.runId &&
    current.runId === seen.runId &&
    current.branch === seen.branch &&
    current.baseCommit === seen.baseCommit &&
    current.headCommit === seen.headCommit &&
    current.aheadCommits === seen.aheadCommits &&
    current.dirtyFiles.length === seen.dirtyFiles.length &&
    current.dirtyFiles.every((path, index) => path === seen.dirtyFiles[index]) &&
    (acceptsLoss || !holdsWork(current))
  )
}

/** Stop before asking to leave. Only an acknowledged departure can authorize deletion. */
export async function leaveWithCopies(
  scope: MembershipScope,
  shown: readonly Left[] | null,
  deletes: boolean,
  acceptsLoss: boolean,
  leave: () => Promise<boolean>,
): Promise<LeftFailure | 'changed' | DeletionReport | null> {
  if (!shown) return 'changed'
  const teams = [scope.teamId]
  const stopped = await clearLeft(shown, teams, false)
  if (stopped) return stopped
  const now = await findLeft(teams, scope)
  if (!now) return 'changed'
  const previews = new Map(shown.map((one) => [one.run.attemptId, one]))
  for (const copy of now) {
    const { run } = copy
    const before = previews.get(run.attemptId)
    if (run.endedAt === null || !before) return 'changed'
    if (mayGoOn(run)) return 'notStopped'
    if (deletes && !matchesCopy(before, copy, acceptsLoss)) return 'changed'
  }
  if (!(await leave()) || !deletes) return null

  const report: DeletionReport = { deleted: 0, kept: 0, unknown: 0, records: 0 }
  for (const copy of now) {
    const { runId } = copy.run
    const expectedDigest = copy.look?.found?.contentDigest
    if (
      !runId ||
      !expectedDigest ||
      !matchesCopy(copy, { run: copy.run, look: await lookInto(runId) }, acceptsLoss)
    ) {
      report.kept++
      continue
    }
    const result = await ask((client) => client.removeWorktree({ runId, expectedDigest }))
    if (!result.ok && result.code === 'preview_outdated') report.kept++
    else if (!result.ok) report.unknown++
    else {
      report.deleted++
      if (result.data?.recordPending) report.records++
    }
  }
  return report.kept || report.unknown || report.records ? report : null
}
