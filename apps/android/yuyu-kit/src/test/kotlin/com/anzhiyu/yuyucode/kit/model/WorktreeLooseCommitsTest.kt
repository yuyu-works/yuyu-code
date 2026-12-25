package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.gitSwitchBranch
import com.anzhiyu.yuyucode.kit.client.inspectWorktree
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.yuyu.YuyuWorktreeText

class WorktreeLooseCommitsTest {

    @Test
    fun `single repo loose commits disable removal and match desktop English and Chinese copy`() = runTest {
        val channel = FixtureChannel().respondJson(
            "worktrees.inspect",
            """
            {
              "exists": true,
              "branchExists": true,
              "head": "abcdef1234567890",
              "uncommitted": 0,
              "unpushed": 3,
              "merged": false,
              "others": [],
              "loose": { "count": 2, "head": "1234567890abcdef" }
            }
            """.trimIndent(),
        )
        val inspected = HostClient(channel).inspectWorktree("s-1")

        assertTrue(inspected.hasLoose)
        assertEquals(WorktreeInspection.Choice.AT_STAKE, inspected.choice)
        assertFalse(inspected.canRemove(worktreeCanRemove = true, removing = false))
        assertEquals(1, inspected.onBranchUnpushed)

        val entries = inspected.looseEntries("/Users/me/worktrees/feat")
        assertEquals(
            listOf(
                LooseWorktreeCommits(
                    path = "/Users/me/worktrees/feat",
                    count = 2,
                    head = "1234567890abcdef",
                    repoName = null,
                ),
            ),
            entries,
        )
        assertEquals("1234567", entries.first().shortHead)

        assertEquals(
            "2 commits aren’t on any branch. Create a branch for them before you delete the worktree.",
            YuyuWorktreeText.looseLine(chinese = false, entry = entries.first()),
        )
        assertEquals(
            "2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。",
            YuyuWorktreeText.looseLine(chinese = true, entry = entries.first()),
        )
        assertEquals(
            "1 commit isn’t pushed. It stays on the branch, which is kept.",
            YuyuWorktreeText.unpushedLine(chinese = false, count = inspected.onBranchUnpushed),
        )
        assertEquals(
            "1 个提交还没推送。它留在分支上，分支会保留。",
            YuyuWorktreeText.unpushedLine(chinese = true, count = inspected.onBranchUnpushed),
        )
        assertEquals("New branch…", YuyuWorktreeText.newBranchAction(chinese = false))
        assertEquals("新建分支…", YuyuWorktreeText.newBranchAction(chinese = true))
    }

    @Test
    fun `single loose commit uses singular English and reports zero on-branch unpushed when all are loose`() {
        val inspected = WorktreeInspection(
            exists = true,
            branchExists = false,
            head = null,
            uncommitted = 0,
            unpushed = 1,
            merged = false,
            loose = LooseCommits(count = 1, head = "deadbeef"),
        )

        assertTrue(inspected.hasLoose)
        assertEquals(WorktreeInspection.Choice.AT_STAKE, inspected.choice)
        assertFalse(inspected.canRemove(worktreeCanRemove = true, removing = false))
        assertEquals(0, inspected.onBranchUnpushed)

        val entry = inspected.looseEntries("/wt/one").single()
        assertEquals(
            "1 commit isn’t on any branch. Create a branch for it before you delete the worktree.",
            YuyuWorktreeText.looseLine(chinese = false, entry = entry),
        )
        assertEquals(
            "1 个提交不在任何分支上。先给它们新建分支，才能删除工作树。",
            YuyuWorktreeText.looseLine(chinese = true, entry = entry),
        )
    }

    @Test
    fun `multi-repo task folder names each repository with loose commits and blocks removal`() = runTest {
        val channel = FixtureChannel().respondJson(
            "worktrees.inspect",
            """
            {
              "exists": true,
              "branchExists": true,
              "head": "aaa",
              "uncommitted": 0,
              "unpushed": 3,
              "merged": false,
              "others": [],
              "repositories": [
                {
                  "repo": "/src/api",
                  "path": "/wt/task/api",
                  "exists": true,
                  "branchExists": true,
                  "head": "aaa",
                  "uncommitted": 0,
                  "unpushed": 1,
                  "merged": false,
                  "loose": { "count": 1, "head": "1111111aaaa" }
                },
                {
                  "repo": "C:\\src\\web",
                  "path": "C:\\wt\\task\\web\\",
                  "exists": true,
                  "branchExists": true,
                  "head": "bbb",
                  "uncommitted": 0,
                  "unpushed": 2,
                  "merged": false,
                  "loose": { "count": 2, "head": "2222222bbbb" }
                },
                {
                  "repo": "/src/docs",
                  "path": "/wt/task/docs",
                  "exists": true,
                  "branchExists": true,
                  "head": "ccc",
                  "uncommitted": 0,
                  "unpushed": 0,
                  "merged": true
                }
              ]
            }
            """.trimIndent(),
        )
        val inspected = HostClient(channel).inspectWorktree("s-1")

        assertTrue(inspected.hasLoose)
        assertEquals(WorktreeInspection.Choice.AT_STAKE, inspected.choice)
        assertFalse(inspected.canRemove(worktreeCanRemove = true, removing = false))
        assertEquals(0, inspected.onBranchUnpushed)

        val entries = inspected.looseEntries("/wt/task")
        assertEquals(2, entries.size)
        assertEquals(
            LooseWorktreeCommits(path = "/wt/task/api", count = 1, head = "1111111aaaa", repoName = "api"),
            entries[0],
        )
        assertEquals(
            LooseWorktreeCommits(path = "C:\\wt\\task\\web\\", count = 2, head = "2222222bbbb", repoName = "web"),
            entries[1],
        )

        assertEquals(
            "1 commit in api isn’t on any branch. Create a branch for it before you delete the worktree.",
            YuyuWorktreeText.looseLine(chinese = false, entry = entries[0]),
        )
        assertEquals(
            "api 里有 1 个提交不在任何分支上。先给它们新建分支，才能删除工作树。",
            YuyuWorktreeText.looseLine(chinese = true, entry = entries[0]),
        )
        assertEquals(
            "2 commits in web aren’t on any branch. Create a branch for them before you delete the worktree.",
            YuyuWorktreeText.looseLine(chinese = false, entry = entries[1]),
        )
        assertEquals(
            "web 里有 2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。",
            YuyuWorktreeText.looseLine(chinese = true, entry = entries[1]),
        )
    }

    @Test
    fun `older host without loose field keeps existing behavior`() = runTest {
        val channel = FixtureChannel().respondJson(
            "worktrees.inspect",
            """
            {
              "exists": true,
              "branchExists": true,
              "head": "abc",
              "uncommitted": 0,
              "unpushed": 2,
              "merged": false,
              "others": []
            }
            """.trimIndent(),
        )
        val inspected = HostClient(channel).inspectWorktree("s-1")

        assertFalse(inspected.hasLoose)
        assertTrue(inspected.looseEntries("/wt/app").isEmpty())
        assertEquals(2, inspected.onBranchUnpushed)
        assertEquals(WorktreeInspection.Choice.AT_STAKE, inspected.choice)
        assertTrue(inspected.canRemove(worktreeCanRemove = true, removing = false))
    }

    @Test
    fun `creating a branch on the loose repo and reinspecting enables removal`() = runTest {
        var inspectCalls = 0
        val channel = FixtureChannel()
            .handle("worktrees.inspect") {
                inspectCalls++
                val raw = if (inspectCalls == 1) {
                    """
                    {
                      "exists": true,
                      "branchExists": false,
                      "head": null,
                      "uncommitted": 0,
                      "unpushed": 2,
                      "merged": false,
                      "others": [],
                      "loose": { "count": 2, "head": "1234567890abcdef" }
                    }
                    """.trimIndent()
                } else {
                    """
                    {
                      "exists": true,
                      "branchExists": true,
                      "head": "1234567890abcdef",
                      "uncommitted": 0,
                      "unpushed": 2,
                      "merged": false,
                      "others": []
                    }
                    """.trimIndent()
                }
                YuyuJson.parseToJsonElement(raw)
            }
            .respondJson(
                "git.switchBranch",
                """
                {
                  "status": {
                    "projectPath": "/wt/app",
                    "head": { "branch": "fix/loose", "oid": "1234567890abcdef", "detached": false }
                  },
                  "log": ""
                }
                """.trimIndent(),
            )
        val client = HostClient(channel)

        val before = client.inspectWorktree("s-1")
        assertTrue(before.hasLoose)
        assertFalse(before.canRemove(worktreeCanRemove = true, removing = false))

        val target = before.looseEntries("/wt/app").single()
        client.gitSwitchBranch(target.path, "fix/loose", create = true)

        val after = client.inspectWorktree("s-1")
        assertFalse(after.hasLoose)
        assertEquals(2, after.onBranchUnpushed)
        assertTrue(after.canRemove(worktreeCanRemove = true, removing = false))

        assertEquals(
            listOf("worktrees.inspect", "git.switchBranch", "worktrees.inspect"),
            channel.recorded.map { it.method },
        )
        assertEquals("/wt/app", channel.recorded[1].params.str("projectPath"))
        assertEquals("fix/loose", channel.recorded[1].params.str("branch"))
        assertEquals(true, channel.recorded[1].params.bool("create"))
    }
}
