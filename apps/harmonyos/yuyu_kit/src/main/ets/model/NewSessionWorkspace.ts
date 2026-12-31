// Where a project's next session works: in its folder, or in a new worktree. What was picked on the
// page comes first, then the project's own setting, then the computer's, as on the desktop.

export type NewSessionWorkspace = 'local' | 'worktree';

export interface CheckoutHead {
  branch?: string | null;
  oid?: string | null;
}

/** What `git.status` tells about a checkout, as far as New session needs it. */
export interface CheckoutStatus {
  repo?: Object | null;
  head?: CheckoutHead;
  stale?: boolean;
}

export function newSessionWorkspace(
  picked: NewSessionWorkspace | undefined,
  project: string | undefined,
  computer: string | undefined,
  remembered: string | undefined,
): NewSessionWorkspace {
  if (picked !== undefined) return picked;
  if (project === 'local' || project === 'worktree') return project;
  if (computer === 'worktree') return 'worktree';
  return computer === 'remember' && remembered === 'worktree' ? 'worktree' : 'local';
}

/** Whether a pick is kept for the project's later sessions, or holds for this one alone. */
export function keepsWorkspacePick(project: string | undefined, computer: string | undefined): boolean {
  return project !== 'local' && project !== 'worktree' && computer === 'remember';
}

/**
 * What a new worktree is cut from when no branch was picked. Undefined means the folder has no
 * repository or no commit yet, so the session works in the folder. When the status could not be
 * read, the computer decides.
 */
export function newWorktreeBase(status: CheckoutStatus | undefined): string | undefined {
  if (status === undefined) return 'HEAD';
  const oid = status.head?.oid;
  if (status.repo && oid) return status.head?.branch || oid;
  return status.stale === true ? 'HEAD' : undefined;
}
