// The task board also offers copies left by projects the member can no longer open.

import type { MembershipScope, TeamTaskCopy } from '@shared/teams'
import { TEAM_TASKS } from '@shared/yuyu/features'
import { isWeb, platform } from '@renderer/lib/platform'
import { ask } from './client'
import { lookInto } from './look'

export type Left = TeamTaskCopy

export const manageCopies = TEAM_TASKS && !isWeb && platform === 'linux'

/** Only inspect copies that are no longer available on an ordinary task page. */
export async function findLeft(
  scope: MembershipScope,
  listed: ReadonlySet<string>,
): Promise<Left[] | null> {
  if (!manageCopies) return []
  const runs = await ask((client) => client.runsForLeave(scope))
  if (!runs.ok) return null
  const left = runs.data.map(async (run): Promise<Left[]> => {
    if (run.teamId !== scope.teamId || listed.has(run.projectId)) return []
    if (!run.runId || run.endedAt === null || run.run?.worktreePreserved === false) return []
    const look = await lookInto(run.runId)
    return look.found?.exists === false ? [] : [{ run, look }]
  })
  return (await Promise.all(left)).flat()
}
