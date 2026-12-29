// Dropping git's entries of worktrees whose folders are gone, and what git says of the ones it could
// not drop.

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
