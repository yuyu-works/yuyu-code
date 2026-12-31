// The worktrees tasks leave on disk when they are deleted, and removing them along with the tasks.

import type { TFunction } from 'i18next'
import type { WorktreeHold, WorktreeInspection, WorktreeSavedCommits } from '@shared/git'
import type { TaskLeftWorktree, TaskSummary } from '@shared/workflow'
import { shownState } from '@renderer/features/worktrees/remove-worktree-model'
import { basename } from '@renderer/lib/format'
import { errorCode, hostAt, taskHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { allowsTerminal } from '@renderer/stores/hosts'
import { toast } from '@renderer/components/ui/toast'
import { requestWorktreeRemoval } from '@renderer/stores/tasks'
import { killTerminal, loadTerminals, useTerminalsStore } from '@renderer/stores/terminals'

export interface LeftWorktree extends TaskLeftWorktree {
  task: TaskSummary
  hostId: string | null
}

export type RemovableWorktree = LeftWorktree & { state: WorktreeInspection }

export const isRemovable = (entry: LeftWorktree): entry is RemovableWorktree =>
  entry.state !== undefined

// A disconnected computer can disappear from the routing table while a dialog is open.
export function assertTaskHost(id: string, expected: string | null): void {
  if (taskHost(id) !== expected) throw new Error(i18n.t('common:errors.hostOffline'))
}

/** What stays of these tasks; null from an older host, which cannot say. */
export async function readLeftWorktrees(
  tasks: readonly TaskSummary[],
  owners: ReadonlyMap<string, string | null>,
): Promise<LeftWorktree[] | null> {
  const read = await Promise.all(
    tasks.map(async (task) => {
      try {
        const hostId = owners.get(task.id) ?? null
        assertTaskHost(task.id, hostId)
        const left = await hostAt(hostId, 'tasks.leftWorktrees', { taskId: task.id })
        return left.map((entry): LeftWorktree => ({ ...entry, task, hostId }))
      } catch (error) {
        if (errorCode(error) === 'unknown_method') return null
        throw error
      }
    }),
  )
  const known = read.filter((entries) => entries !== null)
  return known.length === 0 ? null : known.flat()
}

/** Why a worktree stays, in words. */
export function holdReasons(
  t: TFunction<'tasks'>,
  holds: readonly WorktreeHold[],
  fullPaths = false,
): string[] {
  const several = new Set(holds.map((hold) => hold.path)).size > 1
  return holds.map((hold) => {
    const why =
      hold.why === 'failed'
        ? t('kept.failed', { message: hold.message ?? '' })
        : hold.why === 'unknown'
          ? t('kept.unknown')
          : t(`kept.${hold.why}`, { count: hold.count ?? 1 })
    if (fullPaths) return t('kept.inRepository', { name: hold.path, why })
    return several ? t('kept.inRepository', { name: basename(hold.repo), why }) : why
  })
}

export function partialRemoval(
  branch: string,
  kept: readonly WorktreeHold[],
  removedPaths?: readonly string[],
): string {
  const t = i18n.getFixedT(null, 'tasks')
  const summary = t('kept.partlyRemoved', { branch })
  if (!removedPaths?.length) return summary
  return [
    t('kept.inRepository', {
      name: t('leftBehind.partly'),
      why: removedPaths.join(t('separator')),
    }),
    summary,
    ...holdReasons(t, kept, true),
  ].join('\n')
}

async function endTerminals(folder: string): Promise<void> {
  await loadTerminals(folder, undefined, { onlyIfRunning: true })
  const open = Object.values(useTerminalsStore.getState().byId).filter(
    (terminal) => !terminal.stale && terminal.exitCode === null && terminal.projectPath === folder,
  )
  await Promise.all(open.map((terminal) => killTerminal(terminal.id)))
}

/**
 * Removes one as the user was shown it; throws when any of it stays. `saved` gets where the commits
 * of what did go are kept, either way.
 */
export async function removeLeft(
  entry: RemovableWorktree,
  saved: WorktreeSavedCommits[],
): Promise<void> {
  const { hostId } = entry
  assertTaskHost(entry.task.id, hostId)
  const { kept, ...removed } = await requestWorktreeRemoval(hostId, async () => {
    if (allowsTerminal(hostId)) await endTerminals(onHost(hostId, entry.path))
    assertTaskHost(entry.task.id, hostId)
    return hostAt(hostId, 'tasks.removeWorktree', {
      taskId: entry.task.id,
      lane: entry.lane,
      expected: shownState(entry.state),
    })
  })
  if (removed.notices?.length) toast(removed.notices.join('\n'))
  saved.push(...(removed.saved ?? []))
  if (kept) throw new Error(partialRemoval(entry.branch, kept, removed.removedPaths))
}
