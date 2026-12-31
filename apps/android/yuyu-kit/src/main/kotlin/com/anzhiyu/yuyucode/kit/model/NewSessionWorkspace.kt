package com.anzhiyu.yuyucode.kit.model

/**
 * Where a project's next session works: in its folder, or in a new worktree. What was picked on the
 * page comes first, then the project's own setting, then the computer's, as on the desktop.
 */
object NewSessionWorkspace {
    private const val LOCAL = "local"
    private const val WORKTREE = "worktree"
    private const val REMEMBER = "remember"

    /** [picked] and [remembered] are true for a new worktree. */
    fun inWorktree(picked: Boolean?, project: String?, computer: String?, remembered: Boolean): Boolean = when {
        picked != null -> picked
        project == LOCAL || project == WORKTREE -> project == WORKTREE
        computer == WORKTREE -> true
        else -> computer == REMEMBER && remembered
    }

    /** Whether a pick is kept for the project's later sessions, or holds for this one alone. */
    fun keepsPick(project: String?, computer: String?): Boolean =
        project != LOCAL && project != WORKTREE && computer == REMEMBER

    /**
     * What a new worktree is cut from when no branch was picked. Null means the folder has no
     * repository or no commit yet, so the session works in the folder. When the status could not be
     * read, the computer decides.
     */
    fun base(status: GitStatus?): String? = when {
        status == null -> "HEAD"
        status.repo != null && status.head.oid != null -> status.head.branch ?: status.head.oid
        status.stale -> "HEAD"
        else -> null
    }
}
