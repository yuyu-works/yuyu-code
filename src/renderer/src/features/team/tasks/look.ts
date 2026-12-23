// What is in the copy of the code that a run works in, which its member alone may delete.

import type { TeamWorktreeInspection } from '@shared/team-isolation'
import { ask } from './client'
import type { TaskTranslate } from './text'

/** `found` is null when it could not be looked at, which is not the same as nothing in it. */
export interface Look {
  found: TeamWorktreeInspection | null
}

export async function lookInto(runId: string): Promise<Look> {
  const result = await ask((client) => client.inspectWorktree({ runId }))
  return { found: result.ok ? result.data : null }
}

/** Whether something may be lost with a copy. What could not be looked at may hold anything. */
export function holdsWork(found: TeamWorktreeInspection | null): boolean {
  return !found || found.dirtyFiles.length > 0 || found.aheadCommits > 0
}

export function changesText(t: TaskTranslate, look: Look | undefined): string {
  if (!look) return t('copies.checking')
  if (!look.found) return t('copies.unknown')
  const { dirtyFiles, aheadCommits } = look.found
  return (
    [
      dirtyFiles.length > 0 && t('copies.dirty', { count: dirtyFiles.length }),
      aheadCommits > 0 && t('copies.ahead', { count: aheadCommits }),
    ]
      .filter(Boolean)
      .join(' · ') || t('copies.clean')
  )
}
