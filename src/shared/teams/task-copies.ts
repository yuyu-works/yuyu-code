import type { TeamWorktreeInspection } from '../team-isolation'
import type { TeamTaskCopy as Left, TeamTaskRun } from './tasks'

/** An end time alone cannot confirm that every local process exited. */
export function mayGoOn({ endedAt, run, processesMayRemain }: TeamTaskRun): boolean {
  return endedAt !== null && (processesMayRemain === true || run?.processesGone === false)
}

/** Whether something may be lost with a copy. What could not be looked at may hold anything. */
export function holdsWork(found: TeamWorktreeInspection | null): boolean {
  return !found || found.dirtyFiles.length > 0 || found.aheadCommits > 0
}

// An acknowledgement applies only to the files and commits in that particular preview.
export function matchesCopy(before: Left, after: Left, acceptsLoss: boolean): boolean {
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
