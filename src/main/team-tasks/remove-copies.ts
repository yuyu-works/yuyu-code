import type {
  LeaveMembershipResult,
  MembershipScope,
  TeamDeletionReport,
  TeamRemovalOutcome,
  TeamTaskCopy,
  TeamTaskRun,
  TeamTasksApi,
} from '@shared/teams'
import { matchesCopy, mayGoOn } from '@shared/teams/task-copies'

export type CopyRunner = Pick<
  TeamTasksApi,
  'runsForLeave' | 'stop' | 'removeWorktree' | 'inspectWorktree'
>

async function lookInto(runner: CopyRunner, runId: string) {
  const result = await runner.inspectWorktree({ runId })
  return { found: result.ok ? result.data : null }
}

/** A missing list is not an empty list. Never offer to remove just the readable teams. */
export async function findLeft(
  runner: CopyRunner,
  scopes: readonly MembershipScope[],
): Promise<TeamTaskCopy[] | null> {
  const runs: TeamTaskRun[] = []
  for (const scope of scopes) {
    const result = await runner.runsForLeave(scope)
    if (!result.ok) return null
    for (const run of result.data) {
      if (run.teamId !== scope.teamId) return null
      if (scope.projectId !== null && run.projectId !== scope.projectId) return null
      runs.push(run)
    }
  }

  const left = runs.map(async (run): Promise<TeamTaskCopy[]> => {
    const look = run.runId ? await lookInto(runner, run.runId) : undefined
    const isKept = look && look.found?.exists !== false && run.run?.worktreePreserved !== false
    const mayStillRun = run.endedAt === null || mayGoOn(run)
    return isKept || mayStillRun ? [{ run, look }] : []
  })
  return (await Promise.all(left)).flat()
}

/** Stop before asking to leave. Only an acknowledged departure can authorize deletion. */
export async function removeCopies(
  runner: CopyRunner,
  scopes: readonly MembershipScope[],
  shown: readonly TeamTaskCopy[],
  deletes: boolean,
  acceptsLoss: boolean,
  leave: () => Promise<LeaveMembershipResult | null>,
): Promise<TeamRemovalOutcome> {
  for (const { run } of shown) {
    if (run.endedAt !== null) continue
    const { teamId, projectId, taskId, attemptId } = run
    const stopped = await runner.stop({ teamId, projectId, taskId, attemptId })
    if (!stopped.ok) return { failure: 'notStopped' }
  }

  const now = await findLeft(runner, scopes)
  if (!now) return { failure: 'changed' }
  const previews = new Map(shown.map((one) => [one.run.attemptId, one]))
  for (const copy of now) {
    const { run } = copy
    const before = previews.get(run.attemptId)
    if (
      !before ||
      before.run.teamId !== run.teamId ||
      before.run.projectId !== run.projectId ||
      before.run.taskId !== run.taskId
    ) {
      return { failure: 'changed' }
    }
    if (run.endedAt === null || mayGoOn(run)) return { failure: 'notStopped' }
    if (deletes && !matchesCopy(before, copy, acceptsLoss)) return { failure: 'changed' }
  }

  const answer = await leave()
  if (!answer) return { failure: 'changed' }
  if (!answer.ok || !deletes) return { answer }

  // The team directory may now be gone. Only revisit copies we verified before departure.
  const report: TeamDeletionReport = { deleted: 0, kept: 0, unknown: 0, records: 0 }
  for (const copy of now) {
    const { runId } = copy.run
    const expectedDigest = copy.look?.found?.contentDigest
    if (
      !runId ||
      !expectedDigest ||
      !matchesCopy(copy, { run: copy.run, look: await lookInto(runner, runId) }, acceptsLoss)
    ) {
      report.kept++
      continue
    }
    const result = await runner.removeWorktree({ runId, expectedDigest })
    if (!result.ok && result.code === 'preview_outdated') report.kept++
    else if (!result.ok && result.code === 'trash_failed')
      report.trashFailed = (report.trashFailed ?? 0) + 1
    else if (!result.ok) report.unknown++
    else {
      report.deleted++
      if (result.data?.recordPending) report.records++
    }
  }
  return report.kept || report.unknown || report.records || report.trashFailed
    ? { answer, report }
    : { answer }
}
