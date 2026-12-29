// What is in the copy of the code that a run works in, which its member alone may delete.

import type { TeamWorktreeInspection } from '@shared/team-isolation'
import { ask } from './client'
import type { TaskTranslate } from './text'

export { holdsWork } from '@shared/teams/task-copies'

/** `found` is null when it could not be looked at, which is not the same as nothing in it. */
export interface Look {
  found: TeamWorktreeInspection | null
}

export async function lookInto(runId: string): Promise<Look> {
  const result = await ask((client) => client.inspectWorktree({ runId }))
  return { found: result.ok ? result.data : null }
}

export function changesText(t: TaskTranslate, look: Look | undefined): string {
  if (!look) return t('copies.checking')
  if (!look.found) return t('copies.unknown')
  const { dirtyFiles, aheadCommits } = look.found
  const { ignoredFiles = 0, stashCount = 0, otherCommits = 0 } = look.found
  return (
    [
      dirtyFiles.length > 0 && t('copies.dirty', { count: dirtyFiles.length }),
      ignoredFiles > 0 && t('copies.ignored', { count: ignoredFiles }),
      stashCount > 0 && t('copies.stashes', { count: stashCount }),
      aheadCommits > 0 && t('copies.ahead', { count: aheadCommits }),
      otherCommits > 0 && t('copies.otherCommits', { count: otherCommits }),
    ]
      .filter(Boolean)
      .join(' · ') || t('copies.clean')
  )
}
