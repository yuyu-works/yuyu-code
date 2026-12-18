package com.anzhiyu.yuyucode.kit.model

import java.net.URLEncoder

// ============================================================================
// Git 5 步进度线、下一步操作决策表与 Pull/Push 同步计划（1:1 对照 GitSteps.swift）
// ============================================================================

/** 主机上 GitHub CLI 的状态别名。 */
typealias GitHubCLIState = GitTools.GitHub.State

/** Pull、Push 或下一步按钮不可用的原因。 */
enum class GitSyncReason(val rawValue: String) {
    NO_BRANCH("noBranch"),
    OPERATION("operation"),
    NO_REMOTE("noRemote"),
    NO_UPSTREAM("noUpstream"),
    NOTHING_TO_PUSH("nothingToPush"),
    DIVERGED("diverged"),
    GH_MISSING("ghMissing"),
    GH_SIGNED_OUT("ghSignedOut"),
    UNKNOWN_REMOTE("unknownRemote"),
    LOCAL_UPSTREAM("localUpstream"),
    OTHER_NAME("otherName"),
    PUSH_FIRST("pushFirst");

    companion object {
        fun fromRaw(raw: String?): GitSyncReason? = entries.firstOrNull { it.rawValue == raw }
    }
}

/** 同步远程分支的操作类型。 */
enum class GitSyncKind(val rawValue: String) {
    FETCH("fetch"),
    PULL("pull"),
    PUSH("push"),
    PUBLISH_BRANCH("publishBranch"),
    PUBLISH_REPO("publishRepo"),
}

/** 同步按钮状态。 */
data class GitSyncButton(
    val kind: GitSyncKind,
    val count: Int = 0,
    val enabled: Boolean,
    val next: Boolean,
    val reason: GitSyncReason? = null,
)

/** 仓库当前状态对应的 Pull / Push 按钮状态对。 */
data class GitSyncPlan(
    val pull: GitSyncButton,
    val push: GitSyncButton,
)

/** Git 5 步进度线（未提交更改 → 未推送 → 已推送 → PR → 合并）中的单步。 */
data class GitJourneyStep(
    val id: Id,
    val tone: Tone,
    /** 圆点内显示的数字；为 null 时显示图标。 */
    val count: Int? = null,
    val label: Label,
    val note: Note? = null,
) {
    enum class Id(val rawValue: String) {
        UNCOMMITTED("uncommitted"),
        LOCAL("local"),
        PUSHED("pushed"),
        PR("pr"),
        MERGE("merge"),
    }

    /** 视觉状态色调：未触达、等待用户、当前推荐、已完成、失败、已合并。 */
    enum class Tone {
        TODO, HOLD, NOW, DONE, FAIL, MERGED
    }

    sealed class Label {
        data object Uncommitted : Label()
        data object Conflicts : Label()
        data object Local : Label()
        data object ToPull : Label()
        data object Pushed : Label()
        data object Remote : Label()
        data object Pr : Label()
        data object Merge : Label()
        data object Merged : Label()
        data class PrNumber(val number: Int) : Label()
    }

    /** 步骤名称下方的辅助说明；为 null 时显示短横线。 */
    sealed class Note {
        data class Files(val count: Int) : Note()
        data class Commits(val count: Int) : Note()
        data object Published : Note()
        data object NotPublished : Note()
        data object SignIn : Note()
        data object InstallGh : Note()
        data object Passed : Note()
        data object Draft : Note()
        data object Closed : Note()
        data object Open : Note()
        data object Ready : Note()
        data class CheckFailed(val name: String) : Note()
        data class ChecksPassed(val passed: Int, val total: Int) : Note()
        data class At(val millis: Double) : Note()
    }
}

/** 当前仓库最推荐执行的下一步动作卡片模型（最多提供主/次两个按钮）。 */
data class GitNextStep(
    val kind: Kind,
    val variant: String? = null,
    val tone: Tone,
    val operation: GitStatus.Operation.Kind? = null,
    val values: Values = Values(),
    val primary: Button? = null,
    val secondary: Button? = null,
) {
    enum class Kind(val rawValue: String) {
        CONFLICTS("conflicts"),
        CONTINUE("continue"),
        COMMIT("commit"),
        NO_BRANCH("noBranch"),
        PUBLISH_REPO("publishRepo"),
        BLOCKED("blocked"),
        DIVERGED("diverged"),
        PULL("pull"),
        PUSH("push"),
        PUBLISH_BRANCH("publishBranch"),
        CREATE_PR("createPr"),
        FIX_CHECKS("fixChecks"),
        WAITING("waiting"),
        MERGE("merge"),
        MERGED("merged"),
        CLOSED("closed"),
        UP_TO_DATE("upToDate"),
    }

    enum class Action(val rawValue: String) {
        COMMIT("commit"),
        COMMIT_AND_PUSH("commitAndPush"),
        HAND_OFF_CONFLICTS("handOffConflicts"),
        COPY_CONTINUE("copyContinue"),
        HAND_OFF_REBASE("handOffRebase"),
        PULL("pull"),
        PUSH("push"),
        PUBLISH_BRANCH("publishBranch"),
        PUBLISH_REPO("publishRepo"),
        CREATE_PR("createPr"),
        OPEN_COMPARE("openCompare"),
        HAND_OFF_FIX("handOffFix"),
        OPEN_PR("openPr"),
        MERGE_ON_GITHUB("mergeOnGitHub"),
        SWITCH_DEFAULT("switchDefault"),
    }

    enum class Tone {
        PRIMARY, DANGER, WARNING, SUCCESS, MERGED, QUIET
    }

    data class Button(
        val action: Action,
        val enabled: Boolean = true,
        val reason: GitSyncReason? = null,
        val count: Int = 0,
    )

    data class Values(
        val count: Int = 0,
        val insertions: Int = 0,
        val deletions: Int = 0,
        val number: Int = 0,
        val name: String = "",
        val upstream: String = "",
        val base: String = "",
        val remote: String = "",
        val context: String = "",
        val approved: Boolean = false,
    )
}

/** 打开中的 Pull Request 暂不可合并的原因。 */
enum class GitWaitingReason(val rawValue: String) {
    DRAFT("draft"),
    CONFLICTS("conflicts"),
    CHECKS("checks"),
    REVIEW("review"),
    CHANGES("changes"),
    BLOCKED("blocked"),
}

// ============================================================================
// GitStatus 与 PullRequest 的计算扩展方法
// ============================================================================

/** 工作区变更文件总数（含冲突文件）。 */
val GitStatus.changeCount: Int
    get() = changes.staged + changes.unstaged + changes.untracked + changes.conflicted

/** 本地未推送提交数：领先上游的提交数，或未发布分支的全部提交数。 */
val GitStatus.unpushedCount: Int
    get() = upstream?.ahead ?: commits.size

/** 可执行推送的远程目标（仅当 `push.kind == "remote"`）。 */
val GitStatus.pushTarget: GitPushTarget?
    get() = push?.takeIf { it.kind == "remote" }

/** 继续当前暂停 Git 操作的命令；无暂停操作时返回 null。 */
val GitStatus.continueCommand: String?
    get() = when (operation?.kind) {
        GitStatus.Operation.Kind.MERGE -> "git merge --continue"
        GitStatus.Operation.Kind.REBASE -> "git rebase --continue"
        GitStatus.Operation.Kind.CHERRY_PICK -> "git cherry-pick --continue"
        GitStatus.Operation.Kind.REVERT -> "git revert --continue"
        GitStatus.Operation.Kind.OTHER, null -> null
    }

/** GitHub Pull Request 的 head 引用字符串（跨 fork 时为 `owner:branch`）。 */
val GitStatus.pullRequestHead: String?
    get() {
        val baseRepo = remote?.github ?: return null
        val target = pushTarget ?: return null
        if (target.setUpstream == true) return null
        val github = target.github ?: return null
        val branch = target.branch ?: return null
        val sameRepo = github.owner == baseRepo.owner && github.repo == baseRepo.repo
        if (sameRepo && branch == defaultBranch) return null
        return if (sameRepo) branch else "${github.owner}:$branch"
    }

/** 在 GitHub 上创建 Pull Request 的 Compare 链接；不适用时返回 null。 */
val GitStatus.compareUrl: String?
    get() {
        val github = remote?.github ?: return null
        val headRef = pullRequestHead ?: return null
        val baseBranch = defaultBranch ?: return null
        fun encodeSegment(part: String): String =
            URLEncoder.encode(part, "UTF-8").replace("+", "%20").replace("%7E", "~")
        val encodedBranch = headRef.split(':').joinToString(":") { encodeSegment(it) }
        return "https://github.com/${github.owner}/${github.repo}/compare/${encodeSegment(baseBranch)}...$encodedBranch?expand=1"
    }

/** 判断该推送/发布操作是否会直接推送到仓库默认分支（UI 需先弹确认）。 */
fun GitStatus.pushesToDefault(kind: GitSyncKind): Boolean {
    if (kind != GitSyncKind.PUSH && kind != GitSyncKind.PUBLISH_BRANCH) return false
    val target = pushTarget ?: return false
    val baseBranch = defaultBranch ?: return false
    return target.branch == baseBranch
}

/** 计算当前仓库的 Pull / Push 同步按钮状态（与桌面端分支弹窗完全一致）。 */
fun GitStatus.syncPlan(gh: GitHubCLIState?): GitSyncPlan {
    fun off(kind: GitSyncKind, reason: GitSyncReason, count: Int = 0) =
        GitSyncButton(kind = kind, count = count, enabled = false, next = false, reason = reason)

    fun on(kind: GitSyncKind, count: Int) =
        GitSyncButton(kind = kind, count = count, enabled = true, next = true, reason = null)

    // 先判断中断中的操作或冲突（如 rebase 期间 HEAD 会处于 detached）
    if (operation != null || changes.conflicted > 0) {
        return GitSyncPlan(pull = off(GitSyncKind.PULL, GitSyncReason.OPERATION), push = off(GitSyncKind.PUSH, GitSyncReason.OPERATION))
    }
    val pushInfo = push
    if (head.detached || head.branch == null || head.oid == null || pushInfo == null) {
        return GitSyncPlan(pull = off(GitSyncKind.PULL, GitSyncReason.NO_BRANCH), push = off(GitSyncKind.PUSH, GitSyncReason.NO_BRANCH))
    }
    if (pushInfo.kind == "noRemote") {
        if (gh != GitTools.GitHub.State.READY) {
            return GitSyncPlan(
                pull = off(GitSyncKind.PULL, GitSyncReason.NO_REMOTE),
                push = off(
                    GitSyncKind.PUBLISH_REPO,
                    if (gh == GitTools.GitHub.State.SIGNED_OUT) GitSyncReason.GH_SIGNED_OUT else GitSyncReason.GH_MISSING,
                ),
            )
        }
        return GitSyncPlan(pull = off(GitSyncKind.PULL, GitSyncReason.NO_REMOTE), push = on(GitSyncKind.PUBLISH_REPO, 0))
    }

    val pullButton = if (upstream != null) {
        when {
            upstream.ahead > 0 && upstream.behind > 0 -> off(GitSyncKind.PULL, GitSyncReason.DIVERGED, upstream.behind)
            upstream.behind == 0 -> GitSyncButton(kind = GitSyncKind.PULL, count = 0, enabled = true, next = false, reason = null)
            else -> on(GitSyncKind.PULL, upstream.behind)
        }
    } else {
        off(GitSyncKind.PULL, GitSyncReason.NO_UPSTREAM)
    }

    if (pushInfo.kind != "remote") {
        return GitSyncPlan(
            pull = pullButton,
            push = off(GitSyncKind.PUSH, GitSyncReason.fromRaw(pushInfo.kind) ?: GitSyncReason.UNKNOWN_REMOTE),
        )
    }
    if (pushInfo.setUpstream == true) {
        return GitSyncPlan(pull = pullButton, push = on(GitSyncKind.PUBLISH_BRANCH, commits.size))
    }
    val expectedUpstream = "${pushInfo.remote.orEmpty()}/${pushInfo.branch.orEmpty()}"
    if (upstream == null || upstream.name != expectedUpstream) {
        return GitSyncPlan(
            pull = pullButton,
            push = GitSyncButton(kind = GitSyncKind.PUSH, count = 0, enabled = true, next = false, reason = null),
        )
    }
    return when {
        upstream.ahead > 0 && upstream.behind > 0 ->
            GitSyncPlan(pull = pullButton, push = off(GitSyncKind.PUSH, GitSyncReason.DIVERGED, upstream.ahead))
        upstream.behind > 0 ->
            GitSyncPlan(pull = pullButton, push = off(GitSyncKind.PUSH, GitSyncReason.NOTHING_TO_PUSH))
        upstream.ahead > 0 ->
            GitSyncPlan(pull = pullButton, push = on(GitSyncKind.PUSH, upstream.ahead))
        else ->
            GitSyncPlan(pull = pullButton, push = off(GitSyncKind.PUSH, GitSyncReason.NOTHING_TO_PUSH))
    }
}

/** 计算 5 步 Git 进度线（Changes / Not pushed / Pushed / PR / Merge）。 */
fun GitStatus.journey(pullRequest: PullRequest?, gh: GitHubCLIState?): List<GitJourneyStep> {
    val dirty = changeCount
    val local = unpushedCount
    val pushed = commits.count { it.pushed }
    val behind = upstream?.behind ?: 0

    val first = when {
        changes.conflicted > 0 -> GitJourneyStep(
            id = GitJourneyStep.Id.UNCOMMITTED,
            tone = GitJourneyStep.Tone.FAIL,
            count = changes.conflicted,
            label = GitJourneyStep.Label.Conflicts,
            note = GitJourneyStep.Note.Files(changes.conflicted),
        )
        dirty > 0 -> GitJourneyStep(
            id = GitJourneyStep.Id.UNCOMMITTED,
            tone = GitJourneyStep.Tone.HOLD,
            count = dirty,
            label = GitJourneyStep.Label.Uncommitted,
            note = GitJourneyStep.Note.Files(dirty),
        )
        else -> GitJourneyStep(
            id = GitJourneyStep.Id.UNCOMMITTED,
            tone = GitJourneyStep.Tone.TODO,
            label = GitJourneyStep.Label.Uncommitted,
        )
    }

    val second = if (local > 0) {
        GitJourneyStep(
            id = GitJourneyStep.Id.LOCAL,
            tone = GitJourneyStep.Tone.NOW,
            count = local,
            label = GitJourneyStep.Label.Local,
            note = GitJourneyStep.Note.Commits(local),
        )
    } else {
        GitJourneyStep(
            id = GitJourneyStep.Id.LOCAL,
            tone = GitJourneyStep.Tone.TODO,
            label = GitJourneyStep.Label.Local,
        )
    }

    val third = when {
        behind > 0 -> GitJourneyStep(
            id = GitJourneyStep.Id.PUSHED,
            tone = GitJourneyStep.Tone.HOLD,
            count = behind,
            label = GitJourneyStep.Label.ToPull,
            note = GitJourneyStep.Note.Commits(behind),
        )
        pushed > 0 -> GitJourneyStep(
            id = GitJourneyStep.Id.PUSHED,
            tone = GitJourneyStep.Tone.DONE,
            label = GitJourneyStep.Label.Pushed,
            note = GitJourneyStep.Note.Commits(pushed),
        )
        else -> GitJourneyStep(
            id = GitJourneyStep.Id.PUSHED,
            tone = GitJourneyStep.Tone.TODO,
            label = GitJourneyStep.Label.Remote,
            note = if (upstream == null) GitJourneyStep.Note.NotPublished else GitJourneyStep.Note.Published,
        )
    }

    if (pullRequest == null) {
        val note = when (gh) {
            GitTools.GitHub.State.SIGNED_OUT -> GitJourneyStep.Note.SignIn
            GitTools.GitHub.State.NOT_INSTALLED -> GitJourneyStep.Note.InstallGh
            else -> null
        }
        return listOf(
            first,
            second,
            third,
            GitJourneyStep(id = GitJourneyStep.Id.PR, tone = GitJourneyStep.Tone.TODO, label = GitJourneyStep.Label.Pr, note = note),
            GitJourneyStep(id = GitJourneyStep.Id.MERGE, tone = GitJourneyStep.Tone.TODO, label = GitJourneyStep.Label.Merge),
        )
    }

    val prLabel = GitJourneyStep.Label.PrNumber(pullRequest.number)
    val checks = pullRequest.checks
    val tally = GitJourneyStep.Note.ChecksPassed(passed = checks.passed, total = checks.total)
    val fourth: GitJourneyStep
    val fifth: GitJourneyStep

    when (pullRequest.state) {
        PullRequest.State.MERGED -> {
            fourth = GitJourneyStep(id = GitJourneyStep.Id.PR, tone = GitJourneyStep.Tone.DONE, label = prLabel, note = GitJourneyStep.Note.Passed)
            fifth = GitJourneyStep(
                id = GitJourneyStep.Id.MERGE,
                tone = GitJourneyStep.Tone.MERGED,
                label = GitJourneyStep.Label.Merged,
                note = GitJourneyStep.Note.At(pullRequest.mergedAt ?: pullRequest.updatedAt),
            )
        }
        PullRequest.State.CLOSED -> {
            fourth = GitJourneyStep(id = GitJourneyStep.Id.PR, tone = GitJourneyStep.Tone.TODO, label = prLabel, note = GitJourneyStep.Note.Closed)
            fifth = GitJourneyStep(id = GitJourneyStep.Id.MERGE, tone = GitJourneyStep.Tone.TODO, label = GitJourneyStep.Label.Merge)
        }
        else -> {
            fourth = if (pullRequest.state == PullRequest.State.DRAFT) {
                GitJourneyStep(id = GitJourneyStep.Id.PR, tone = GitJourneyStep.Tone.TODO, label = prLabel, note = GitJourneyStep.Note.Draft)
            } else {
                when (checks.state) {
                    PullRequest.Checks.State.FAILING -> GitJourneyStep(
                        id = GitJourneyStep.Id.PR,
                        tone = GitJourneyStep.Tone.FAIL,
                        label = prLabel,
                        note = GitJourneyStep.Note.CheckFailed(pullRequest.failingRuns.firstOrNull().orEmpty()),
                    )
                    PullRequest.Checks.State.PENDING -> GitJourneyStep(
                        id = GitJourneyStep.Id.PR,
                        tone = GitJourneyStep.Tone.HOLD,
                        label = prLabel,
                        note = tally,
                    )
                    PullRequest.Checks.State.PASSING -> GitJourneyStep(
                        id = GitJourneyStep.Id.PR,
                        tone = GitJourneyStep.Tone.DONE,
                        label = prLabel,
                        note = tally,
                    )
                    PullRequest.Checks.State.NONE -> GitJourneyStep(
                        id = GitJourneyStep.Id.PR,
                        tone = GitJourneyStep.Tone.DONE,
                        label = prLabel,
                        note = GitJourneyStep.Note.Open,
                    )
                }
            }
            fifth = if (pullRequest.readyToMerge) {
                GitJourneyStep(id = GitJourneyStep.Id.MERGE, tone = GitJourneyStep.Tone.NOW, label = GitJourneyStep.Label.Merge, note = GitJourneyStep.Note.Ready)
            } else {
                GitJourneyStep(id = GitJourneyStep.Id.MERGE, tone = GitJourneyStep.Tone.TODO, label = GitJourneyStep.Label.Merge)
            }
        }
    }
    return listOf(first, second, third, fourth, fifth)
}

/** 计算当前最优先需要执行的下一步动作（严格按桌面端优先级决策表）。 */
fun GitStatus.nextStep(pullRequest: PullRequest?, gh: GitHubCLIState?): GitNextStep {
    val plan = syncPlan(gh)

    if (changes.conflicted > 0 || operation != null) {
        val stopped = operation?.kind
        if (changes.conflicted > 0) {
            return GitNextStep(
                kind = GitNextStep.Kind.CONFLICTS,
                tone = GitNextStep.Tone.DANGER,
                operation = stopped,
                values = GitNextStep.Values(count = changes.conflicted),
                primary = GitNextStep.Button(action = GitNextStep.Action.HAND_OFF_CONFLICTS),
                secondary = if (operation != null) GitNextStep.Button(action = GitNextStep.Action.COPY_CONTINUE) else null,
            )
        }
        return GitNextStep(
            kind = GitNextStep.Kind.CONTINUE,
            tone = GitNextStep.Tone.WARNING,
            operation = stopped,
            primary = GitNextStep.Button(action = GitNextStep.Action.COPY_CONTINUE),
        )
    }

    val dirty = changeCount
    if (dirty > 0) {
        val target = pushTarget
        val diverged = plan.push.reason == GitSyncReason.DIVERGED
        val context = when {
            pullRequest?.state == PullRequest.State.OPEN && pullRequest.checks.state == PullRequest.Checks.State.FAILING -> "checks"
            target?.setUpstream == true -> "unpublished"
            else -> ""
        }
        return GitNextStep(
            kind = GitNextStep.Kind.COMMIT,
            variant = if (target?.setUpstream == true) "publish" else null,
            tone = GitNextStep.Tone.PRIMARY,
            values = GitNextStep.Values(
                count = dirty,
                insertions = changes.insertions,
                deletions = changes.deletions,
                context = context,
                name = pullRequest?.failingRuns?.firstOrNull().orEmpty(),
            ),
            primary = GitNextStep.Button(action = GitNextStep.Action.COMMIT),
            secondary = target?.let {
                GitNextStep.Button(
                    action = GitNextStep.Action.COMMIT_AND_PUSH,
                    enabled = !diverged,
                    reason = if (diverged) GitSyncReason.DIVERGED else null,
                )
            },
        )
    }

    if (head.detached || head.branch == null || head.oid == null || push == null) {
        return GitNextStep(
            kind = GitNextStep.Kind.NO_BRANCH,
            variant = if (head.detached) "detached" else "unborn",
            tone = GitNextStep.Tone.QUIET,
        )
    }

    if (plan.push.kind == GitSyncKind.PUBLISH_REPO) {
        return GitNextStep(
            kind = GitNextStep.Kind.PUBLISH_REPO,
            tone = GitNextStep.Tone.PRIMARY,
            primary = GitNextStep.Button(
                action = GitNextStep.Action.PUBLISH_REPO,
                enabled = plan.push.enabled,
                reason = plan.push.reason,
            ),
        )
    }

    if (upstream != null && upstream.ahead > 0 && upstream.behind > 0) {
        return GitNextStep(
            kind = GitNextStep.Kind.DIVERGED,
            tone = GitNextStep.Tone.WARNING,
            values = GitNextStep.Values(upstream = upstream.name),
            primary = GitNextStep.Button(action = GitNextStep.Action.HAND_OFF_REBASE),
            secondary = GitNextStep.Button(
                action = GitNextStep.Action.PULL,
                enabled = false,
                reason = GitSyncReason.DIVERGED,
                count = upstream.behind,
            ),
        )
    }

    if (upstream != null && upstream.behind > 0) {
        return GitNextStep(
            kind = GitNextStep.Kind.PULL,
            tone = GitNextStep.Tone.PRIMARY,
            values = GitNextStep.Values(count = upstream.behind, upstream = upstream.name),
            primary = GitNextStep.Button(
                action = GitNextStep.Action.PULL,
                enabled = plan.pull.enabled,
                count = upstream.behind,
            ),
        )
    }

    if (plan.push.kind != GitSyncKind.PUSH && plan.push.kind != GitSyncKind.PUBLISH_BRANCH) {
        return GitNextStep(
            kind = GitNextStep.Kind.BLOCKED,
            variant = plan.push.kind.rawValue,
            tone = GitNextStep.Tone.WARNING,
            values = GitNextStep.Values(upstream = upstream?.name.orEmpty()),
        )
    }

    if (plan.push.kind == GitSyncKind.PUBLISH_BRANCH) {
        if (commits.isEmpty()) return afterSync(pullRequest, gh)
        return GitNextStep(
            kind = GitNextStep.Kind.PUBLISH_BRANCH,
            tone = GitNextStep.Tone.PRIMARY,
            values = GitNextStep.Values(count = commits.size, remote = pushTarget?.remote.orEmpty()),
            primary = GitNextStep.Button(
                action = GitNextStep.Action.PUBLISH_BRANCH,
                enabled = plan.push.enabled,
                reason = plan.push.reason,
            ),
        )
    }

    if (upstream != null && upstream.ahead > 0) {
        val offerPr = pullRequest == null && remote?.github != null &&
            gh == GitTools.GitHub.State.READY && defaultBranch != null && head.branch != defaultBranch
        val variant = when {
            offerPr -> "pr"
            pullRequest != null && (pullRequest.state == PullRequest.State.OPEN || pullRequest.state == PullRequest.State.DRAFT) -> "updatesPr"
            else -> null
        }
        return GitNextStep(
            kind = GitNextStep.Kind.PUSH,
            variant = variant,
            tone = GitNextStep.Tone.PRIMARY,
            values = GitNextStep.Values(
                count = upstream.ahead,
                remote = pushTarget?.remote.orEmpty(),
                number = pullRequest?.number ?: 0,
            ),
            primary = GitNextStep.Button(
                action = GitNextStep.Action.PUSH,
                enabled = plan.push.enabled,
                reason = plan.push.reason,
                count = upstream.ahead,
            ),
            secondary = if (offerPr) {
                GitNextStep.Button(
                    action = GitNextStep.Action.CREATE_PR,
                    enabled = false,
                    reason = GitSyncReason.PUSH_FIRST,
                )
            } else {
                null
            },
        )
    }

    return afterSync(pullRequest, gh)
}

private fun GitStatus.afterSync(pr: PullRequest?, gh: GitHubCLIState?): GitNextStep {
    if (pr != null) {
        val open = GitNextStep.Button(action = GitNextStep.Action.OPEN_PR)
        when (pr.state) {
            PullRequest.State.MERGED -> {
                if (defaultBranch != null && head.branch != defaultBranch) {
                    return GitNextStep(
                        kind = GitNextStep.Kind.MERGED,
                        tone = GitNextStep.Tone.MERGED,
                        values = GitNextStep.Values(number = pr.number, base = defaultBranch),
                        primary = GitNextStep.Button(action = GitNextStep.Action.SWITCH_DEFAULT),
                        secondary = open,
                    )
                }
                return GitNextStep(
                    kind = GitNextStep.Kind.MERGED,
                    tone = GitNextStep.Tone.MERGED,
                    values = GitNextStep.Values(number = pr.number, base = defaultBranch ?: pr.base),
                    primary = open,
                )
            }
            PullRequest.State.CLOSED -> {
                return GitNextStep(
                    kind = GitNextStep.Kind.CLOSED,
                    tone = GitNextStep.Tone.QUIET,
                    primary = open,
                )
            }
            else -> Unit
        }
        if (pr.checks.state == PullRequest.Checks.State.FAILING) {
            return GitNextStep(
                kind = GitNextStep.Kind.FIX_CHECKS,
                tone = GitNextStep.Tone.DANGER,
                values = GitNextStep.Values(
                    number = pr.number,
                    base = pr.base,
                    count = pr.checks.failed,
                    name = pr.failingRuns.firstOrNull().orEmpty(),
                ),
                primary = GitNextStep.Button(action = GitNextStep.Action.HAND_OFF_FIX),
                secondary = open,
            )
        }
        if (pr.readyToMerge) {
            return GitNextStep(
                kind = GitNextStep.Kind.MERGE,
                tone = GitNextStep.Tone.SUCCESS,
                values = GitNextStep.Values(
                    number = pr.number,
                    base = pr.base,
                    count = pr.checks.passed,
                    approved = pr.review == PullRequest.Review.APPROVED,
                ),
                primary = GitNextStep.Button(action = GitNextStep.Action.MERGE_ON_GITHUB),
                secondary = open,
            )
        }
        return GitNextStep(
            kind = GitNextStep.Kind.WAITING,
            variant = pr.waitingReason.rawValue,
            tone = GitNextStep.Tone.QUIET,
            values = GitNextStep.Values(number = pr.number, base = pr.base),
            primary = open,
        )
    }

    if (remote?.github != null && pullRequestHead != null && defaultBranch != null) {
        if (gh == GitTools.GitHub.State.READY) {
            return GitNextStep(
                kind = GitNextStep.Kind.CREATE_PR,
                tone = GitNextStep.Tone.PRIMARY,
                values = GitNextStep.Values(base = defaultBranch),
                primary = GitNextStep.Button(action = GitNextStep.Action.CREATE_PR),
                secondary = GitNextStep.Button(action = GitNextStep.Action.OPEN_COMPARE),
            )
        }
        return GitNextStep(
            kind = GitNextStep.Kind.CREATE_PR,
            variant = if (gh == GitTools.GitHub.State.SIGNED_OUT) "signedOut" else "noGh",
            tone = GitNextStep.Tone.PRIMARY,
            values = GitNextStep.Values(base = defaultBranch),
            primary = GitNextStep.Button(action = GitNextStep.Action.OPEN_COMPARE),
        )
    }

    return GitNextStep(
        kind = GitNextStep.Kind.UP_TO_DATE,
        variant = if (upstream == null) "empty" else "synced",
        tone = GitNextStep.Tone.SUCCESS,
        values = GitNextStep.Values(upstream = upstream?.name.orEmpty()),
    )
}

/** 失败检查项名称列表。 */
val PullRequest.failingRuns: List<String>
    get() = checks.runs.filter { it.outcome == PullRequest.CheckRun.Outcome.FAILED }.map { it.name }

/** PR 是否已经满足可直接合并的所有条件。 */
val PullRequest.readyToMerge: Boolean
    get() = state == PullRequest.State.OPEN &&
        (checks.state == PullRequest.Checks.State.PASSING || checks.state == PullRequest.Checks.State.NONE) &&
        mergeable == PullRequest.Mergeable.CLEAN &&
        review != PullRequest.Review.REVIEW_REQUIRED &&
        review != PullRequest.Review.CHANGES_REQUESTED

/** PR 尚未可合并的原因。 */
val PullRequest.waitingReason: GitWaitingReason
    get() = when {
        state == PullRequest.State.DRAFT -> GitWaitingReason.DRAFT
        mergeable == PullRequest.Mergeable.CONFLICTING -> GitWaitingReason.CONFLICTS
        checks.state == PullRequest.Checks.State.PENDING -> GitWaitingReason.CHECKS
        review == PullRequest.Review.REVIEW_REQUIRED -> GitWaitingReason.REVIEW
        review == PullRequest.Review.CHANGES_REQUESTED -> GitWaitingReason.CHANGES
        else -> GitWaitingReason.BLOCKED
    }
