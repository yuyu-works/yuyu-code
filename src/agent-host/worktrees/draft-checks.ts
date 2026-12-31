import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type { WorktreeInspection } from '@shared/git'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import type { ExecResult } from '../git/exec'
import { t } from '../i18n'
import { HiddenWorkReview } from './inside'
import { gitError, ok } from './stale-entries'
import { uncommittedFiles, type UnlistedFolder } from './unlisted'

type Draft = Pick<WorktreeInspection, 'uncommitted' | 'draft'>

/** Counts alone cannot authorize discarding a different draft of the same size. */
export class DraftChecks {
  constructor(
    private readonly git: (cwd: string, args: string[]) => Promise<ExecResult>,
    private readonly platform: Platform,
  ) {}

  async inspect(worktree: string, managedChildPaths?: ReadonlySet<string>): Promise<Draft> {
    const result = await this.git(worktree, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
    ])
    if (!ok(result)) throw gitError('git status', result)
    if (result.stdout.includes('\uFFFD') || (result.stdout && !result.stdout.endsWith('\0'))) {
      throw new HostError('conflict', t('worktree.filesUnknown', { path: worktree }))
    }
    const files: string[] = []
    const fields = result.stdout.split('\0')
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]!
      if (field === '') continue
      const isRenameOrCopy = field[0] === 'R' || field[0] === 'C'
      // Skip unstaged-only submodule dirtiness for child worktrees tracked independently in this
      // task folder; staged gitlink updates (`field[0] !== ' '`) are still counted.
      if (
        managedChildPaths &&
        managedChildPaths.size > 0 &&
        field[0] === ' ' &&
        field[1] === 'M' &&
        field.length > 3
      ) {
        const rel = field.slice(3).replace(/\\/g, '/').replace(/\/+$/, '')
        if (managedChildPaths.has(this.platform === 'win32' ? rel.toLowerCase() : rel)) continue
      }
      files.push(field.slice(3))
      // A rename or copy is followed by the path it came from.
      if (isRenameOrCopy) i++
    }
    if (!files.length) return { uncommitted: 0 }
    const index = await this.git(worktree, ['ls-files', '--stage', '-z'])
    if (!ok(index)) throw gitError('git ls-files', index)
    return this.fingerprint(worktree, files, [result.stdout, index.stdout])
  }

  async unlisted(
    at: UnlistedFolder,
    commit: string | null,
    leftover: boolean,
    except?: ReadonlySet<string>,
  ): Promise<Draft> {
    const files = await uncommittedFiles(at, commit, leftover, except)
    if (!files.length) return { uncommitted: 0 }
    return this.fingerprint(at.folder, files, ['unlisted', commit ?? '', ...files])
  }

  private async fingerprint(worktree: string, files: string[], status: string[]) {
    const root = await realpath(worktree)
    const review = new HiddenWorkReview(root, 'draft')
    review.record(status)
    for (const file of files) {
      try {
        await review.file(root, file)
      } catch {
        throw new HostError(
          'conflict',
          t('worktree.filesUnknown', { path: path.join(worktree, file) }),
        )
      }
    }
    return { uncommitted: files.length, draft: review.token() }
  }

  async recheck(worktree: string, state: object | undefined): Promise<void> {
    if (!state || !('draft' in state) || !state.draft) return
    if ((await this.inspect(worktree)).draft !== state.draft) {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
  }
}
