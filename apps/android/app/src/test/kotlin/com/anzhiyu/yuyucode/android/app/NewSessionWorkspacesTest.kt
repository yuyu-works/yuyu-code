package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.newsession.WorktreeChoice
import com.anzhiyu.yuyucode.android.ui.newsession.newSessionWorktree
import com.anzhiyu.yuyucode.android.ui.newsession.startsInWorktree
import com.anzhiyu.yuyucode.kit.model.GitStatus
import com.anzhiyu.yuyucode.kit.model.NewWorktree
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class NewSessionWorkspacesTest {
    private fun repoStatus(
        branch: String? = "main",
        oid: String? = "abc1234",
        hasRepo: Boolean = true,
        stale: Boolean = false,
    ): GitStatus = GitStatus(
        projectPath = "/work/app",
        repo = if (hasRepo) GitStatus.Repository(root = "/work/app", gitDir = "/work/app/.git") else null,
        head = GitStatus.Head(branch = branch, oid = oid, detached = branch == null && oid != null),
        stale = stale,
    )

    @Test
    fun `remembers picks per computer and project, removes local picks, and clears one host at a time`() {
        var persisted = emptySet<String>()
        val store = NewSessionWorkspaces(
            read = { persisted },
            write = { persisted = it },
        )

        assertFalse(store.remembered("h1", "/a"))
        store.keep("h1", "/a", worktree = true)
        store.keep("h1", "/b", worktree = true)
        store.keep("h2", "/a", worktree = true)

        assertTrue(store.remembered("h1", "/a"))
        assertTrue(store.remembered("h1", "/b"))
        assertTrue(store.remembered("h2", "/a"))
        assertFalse(store.remembered("h2", "/b"))

        // Changing a project back to local removes only its entry.
        store.keep("h1", "/a", worktree = false)
        assertFalse(store.remembered("h1", "/a"))
        assertTrue(store.remembered("h1", "/b"))
        assertTrue(store.remembered("h2", "/a"))

        // Re-opening from the same persisted set restores what was kept.
        val reloaded = NewSessionWorkspaces(read = { persisted }, write = { persisted = it })
        assertFalse(reloaded.remembered("h1", "/a"))
        assertTrue(reloaded.remembered("h1", "/b"))
        assertTrue(reloaded.remembered("h2", "/a"))

        // Removing one computer clears only its projects.
        reloaded.removeHost("h1")
        assertFalse(reloaded.remembered("h1", "/b"))
        assertTrue(reloaded.remembered("h2", "/a"))
    }

    @Test
    fun `the page says a new worktree until the folder is known to have no repository or commit`() {
        val empty = repoStatus(branch = null, oid = null, hasRepo = false)
        // Not read yet, or read as an empty stale answer: the send opens a worktree, so the page says so.
        assertTrue(startsInWorktree(wanted = true, status = null))
        assertTrue(startsInWorktree(wanted = true, status = empty.copy(stale = true)))
        assertTrue(startsInWorktree(wanted = true, status = repoStatus()))
        // Known to have no repository, or no commit yet: the send works in the folder.
        assertFalse(startsInWorktree(wanted = true, status = empty))
        assertFalse(startsInWorktree(wanted = true, status = repoStatus(oid = null)))
        // Local stays local, read or not.
        assertFalse(startsInWorktree(wanted = false, status = null))
        assertFalse(startsInWorktree(wanted = false, status = repoStatus()))
    }

    @Test
    fun `newSessionWorktree skips reads when local or known, reads once when missing, and handles errors and timeouts`() =
        runTest {
            var reads = 0
            // 1) Local mode never reads status and returns null.
            assertNull(
                newSessionWorktree(
                    inWorktree = false,
                    choice = WorktreeChoice(base = "release", basePicked = true),
                    branch = "yuyu/feat",
                    knownStatus = null,
                    readStatus = {
                        reads++
                        repoStatus()
                    },
                ),
            )
            assertEquals(0, reads)

            // 2) Already-loaded status is used without re-reading.
            assertEquals(
                NewWorktree(base = "develop", branch = "yuyu/feat"),
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(),
                    branch = "yuyu/feat",
                    knownStatus = repoStatus(branch = "develop"),
                    readStatus = {
                        reads++
                        repoStatus(branch = "other")
                    },
                ),
            )
            assertEquals(0, reads)

            // 3) Manually picked base takes priority over the status branch.
            assertEquals(
                NewWorktree(base = "release", branch = "yuyu/feat"),
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(base = "release", basePicked = true),
                    branch = "yuyu/feat",
                    knownStatus = repoStatus(branch = "develop"),
                    readStatus = {
                        reads++
                        repoStatus()
                    },
                ),
            )
            assertEquals(0, reads)

            // 4) Missing status reads once and uses the returned branch.
            assertEquals(
                NewWorktree(base = "feature", branch = null),
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(),
                    branch = null,
                    knownStatus = null,
                    readStatus = {
                        reads++
                        repoStatus(branch = "feature")
                    },
                ),
            )
            assertEquals(1, reads)

            // 5) Read failure falls back to HEAD.
            assertEquals(
                NewWorktree(base = "HEAD", branch = null),
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(),
                    branch = null,
                    knownStatus = null,
                    readStatus = {
                        reads++
                        throw IllegalStateException("offline")
                    },
                ),
            )
            assertEquals(2, reads)

            // 6) Hanging read times out after 5s virtual time and falls back to HEAD.
            assertEquals(
                NewWorktree(base = "HEAD", branch = "yuyu/slow"),
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(),
                    branch = "yuyu/slow",
                    knownStatus = null,
                    readStatus = {
                        reads++
                        awaitCancellation()
                    },
                ),
            )
            assertEquals(3, reads)

            // 7) Non-repo and unborn repo (no commits) open in the folder (null), even if choice.base was set.
            assertNull(
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(base = "main"),
                    branch = null,
                    knownStatus = repoStatus(branch = null, oid = null, hasRepo = false, stale = false),
                    readStatus = { error("should not read") },
                ),
            )
            assertNull(
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(base = "main"),
                    branch = null,
                    knownStatus = repoStatus(branch = null, oid = null, hasRepo = true, stale = false),
                    readStatus = { error("should not read") },
                ),
            )

            // 8) Stale empty status falls back to HEAD so the host decides.
            assertEquals(
                NewWorktree(base = "HEAD", branch = null),
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(),
                    branch = null,
                    knownStatus = repoStatus(branch = null, oid = null, hasRepo = false, stale = true),
                    readStatus = { error("should not read") },
                ),
            )

            // 9) External CancellationException is propagated, never swallowed.
            var cancelled = false
            try {
                newSessionWorktree(
                    inWorktree = true,
                    choice = WorktreeChoice(),
                    branch = null,
                    knownStatus = null,
                    readStatus = { throw CancellationException("caller cancelled") },
                )
            } catch (_: CancellationException) {
                cancelled = true
            }
            assertTrue(cancelled)
        }
}
