package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.model.LooseWorktreeCommits

/** Copy for loose commits when removing a worktree, matching the desktop wording in English and Chinese. */
object YuyuWorktreeText {
    fun looseLine(chinese: Boolean, entry: LooseWorktreeCommits): String {
        val repo = entry.repoName?.takeIf { it.isNotEmpty() }
        if (chinese) {
            return if (repo != null) {
                "$repo 里有 ${entry.count} 个提交不在任何分支上。先给它们新建分支，才能删除工作树。"
            } else {
                "${entry.count} 个提交不在任何分支上。先给它们新建分支，才能删除工作树。"
            }
        }
        return if (repo != null) {
            if (entry.count == 1) {
                "1 commit in $repo isn’t on any branch. Create a branch for it before you delete the worktree."
            } else {
                "${entry.count} commits in $repo aren’t on any branch. Create a branch for them before you delete the worktree."
            }
        } else {
            if (entry.count == 1) {
                "1 commit isn’t on any branch. Create a branch for it before you delete the worktree."
            } else {
                "${entry.count} commits aren’t on any branch. Create a branch for them before you delete the worktree."
            }
        }
    }

    fun unpushedLine(chinese: Boolean, count: Int): String {
        if (chinese) {
            return if (count == 1) {
                "1 个提交还没推送。它留在分支上，分支会保留。"
            } else {
                "$count 个提交还没推送。它们留在分支上，分支会保留。"
            }
        }
        return if (count == 1) {
            "1 commit isn’t pushed. It stays on the branch, which is kept."
        } else {
            "$count commits aren’t pushed. They stay on the branch, which is kept."
        }
    }

    fun newBranchAction(chinese: Boolean): String = if (chinese) "新建分支…" else "New branch…"
}
