// Dropping git's entries of worktrees whose folders are gone, and what git says of the ones it could
// not drop.

import { access, constants, lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { isInside } from '../paths'
import { HostError } from '../errors'
import { commandFailureText, type ExecResult } from '../git/exec'

export interface ListedWorktree {
  path: string
  head: string | null
  branch: string | null
  bare: boolean
  detached: boolean
  prunable: boolean
  locked: boolean
}

export function gitError(label: string, result: ExecResult): HostError {
  return new HostError('git_error', commandFailureText(label, result))
}

export function ok(result: ExecResult): boolean {
  return result.failure === null && result.code === 0
}

export function goneCheck(platform: Platform) {
  const p = platform === 'win32' ? path.win32 : path.posix
  /**
   * Whether a folder is gone for sure: the one it was in can be read and does not have it. Failing
   * to see it says nothing, as on a drive that is not connected or without the permission. What was
   * in `container` may be gone along with it.
   */
  async function isGoneForSure(target: string, container?: string): Promise<boolean> {
    const parent = p.dirname(target)
    try {
      await lstat(target)
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    }
    try {
      if ((await readdir(parent)).includes(p.basename(target))) return false
      // Nobody deleted it from a folder closed to the user, as a mount point without its drive is.
      await access(parent, constants.W_OK)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || container === undefined)
        return false
      return isInside(target, container, platform) && isGoneForSure(parent, container)
    }
  }

  return isGoneForSure
}
