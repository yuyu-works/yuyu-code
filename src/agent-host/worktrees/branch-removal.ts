import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ExecResult } from '../git/exec'
import { failureText } from '../git/exec'
import { t } from '../i18n'
import { ok, type ListedWorktree } from './stale-entries'

type Git = (cwd: string, args: string[]) => Promise<ExecResult>

async function optional(file: string): Promise<string> {
  return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
}

// Rebase and bisect detach HEAD, but still own the branch in that registration.
async function occupied(common: string, branch: string): Promise<boolean> {
  const linked = path.join(common, 'worktrees')
  const names = await readdir(linked).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const ref = 'refs/heads/' + branch
  for (const dir of [common, ...names.map((name) => path.join(linked, name))]) {
    for (const file of [
      'BISECT_START',
      'rebase-merge/head-name',
      'rebase-apply/head-name',
      'rebase-merge/update-refs',
    ]) {
      const text = await optional(path.join(dir, file))
      if (text.split(/\r?\n/).some((line) => line === branch || line === ref)) return true
    }
  }
  return false
}

export function branchRemoval(
  git: Git,
  list: (repo: string) => Promise<ListedWorktree[]>,
  common: (repo: string) => Promise<string>,
  tip: (repo: string, branch: string) => Promise<string | null>,
) {
  return async (
    repo: string,
    branch: string,
    head: string | null,
    merged: boolean,
    discard: boolean,
    notices?: string[],
  ): Promise<boolean> => {
    if (!head) return true
    const keep = (reason: string) => {
      notices?.push(t('worktree.branchDeleteFailed', { branch, reason }) + ' (' + repo + ')')
      return false
    }
    const busy = async () => {
      const entries = await list(repo)
      return (
        entries.some((entry) => entry.branch === branch) ||
        (entries.some((entry) => entry.detached) && (await occupied(await common(repo), branch)))
      )
    }
    try {
      if (await busy()) return keep(t('worktree.branchOccupied'))
      if ((await tip(repo, branch)) !== head) return keep(t('worktree.changedSinceInspected'))
      const deleted = await git(repo, ['branch', '-d', '--', branch])
      if (ok(deleted)) return true
      // Only Git's specific ancestry refusal permits the compare-and-delete fallback.
      if (
        (!merged && !discard) ||
        deleted.failure !== null ||
        deleted.code !== 1 ||
        !deleted.stderr.startsWith("error: the branch '" + branch + "' is not fully merged")
      ) {
        return keep(failureText(deleted))
      }
      if (await busy()) return keep(t('worktree.branchOccupied'))
      const ref = await git(repo, ['update-ref', '-d', 'refs/heads/' + branch, head])
      return ok(ref) || keep(failureText(ref))
    } catch (error) {
      return keep(error instanceof Error ? error.message : String(error))
    }
  }
}

/** Stashes live in the shared repository. Their absence or ambiguity never gates removal. */
export async function stashNotices(git: Git, repos: string[], branch: string): Promise<string[]> {
  const notices: string[] = []
  for (const repo of repos) {
    const result = await git(repo, ['stash', 'list', '--format=%gs']).catch(() => null)
    if (!result || !ok(result)) continue
    if (
      result.stdout
        .split('\n')
        .some(
          (subject) =>
            subject.startsWith('WIP on ' + branch + ':') ||
            subject.startsWith('On ' + branch + ':'),
        )
    )
      notices.push(t('worktree.stashKept', { branch, repo }))
  }
  return notices
}
