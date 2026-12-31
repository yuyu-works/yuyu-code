package com.anzhiyu.yuyucode.android.app

/**
 * Remembers per-project worktree picks on this phone when the computer's `git.newSessionWorkspace`
 * setting is `remember`. Entries are stored as `"$hostId\n$projectPath"` for projects whose last
 * pick was a new worktree.
 */
internal class NewSessionWorkspaces(
    private val read: () -> Set<String>,
    private val write: (Set<String>) -> Unit,
) {
    private val lock = Any()
    private val worktrees: MutableSet<String> = read().toMutableSet()

    fun remembered(hostId: String, project: String): Boolean = synchronized(lock) {
        key(hostId, project) in worktrees
    }

    fun keep(hostId: String, project: String, worktree: Boolean) {
        val snapshot = synchronized(lock) {
            val entry = key(hostId, project)
            val changed = if (worktree) worktrees.add(entry) else worktrees.remove(entry)
            if (!changed) return
            worktrees.toSet()
        }
        write(snapshot)
    }

    fun removeHost(hostId: String) {
        val prefix = "$hostId\n"
        val snapshot = synchronized(lock) {
            if (!worktrees.removeAll { it.startsWith(prefix) }) return
            worktrees.toSet()
        }
        write(snapshot)
    }

    private fun key(hostId: String, project: String): String = "$hostId\n$project"
}
