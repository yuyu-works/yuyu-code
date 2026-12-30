package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import com.anzhiyu.yuyucode.kit.core.str

// ============================================================================
// Git 仓库状态、提交、Pull Request 与差异模型（1:1 对照 GitTypes.swift / LineDiff.swift）
// ============================================================================

/** 项目 Git 仓库的完整状态快照。 */
@Serializable
data class GitStatus(
    val projectPath: String,
    /** 非 Git 仓库时为 null。 */
    val repo: Repository? = null,
    val head: Head,
    /** 当前分支尚未推送建立上游追踪时为 null。 */
    val upstream: Tracking? = null,
    val base: Tracking? = null,
    val changes: Changes = Changes(),
    val operation: Operation? = null,
    /** 在 HEAD 上但不在基准分支上的提交列表，最新在前。 */
    val commits: List<CommitSummary> = emptyList(),
    val remote: Remote? = null,
    val defaultBranch: String? = null,
    /** Push 目标；不在有效分支或无提交时为 null。 */
    val push: GitPushTarget? = null,
    val lastFetchedAt: Double? = null,
    val updatedAt: Double = 0.0,
    /** 上次刷新失败，当前保留上一次的值。 */
    val stale: Boolean = false,
) {
    @Serializable
    data class Repository(
        val root: String,
        val gitDir: String,
    )

    @Serializable
    data class Head(
        /** 分离头指针或未出生分支时为 null。 */
        val branch: String? = null,
        /** 未出生分支时为 null。 */
        val oid: String? = null,
        val detached: Boolean = false,
    )

    /** 相对于上游分支或默认分支的领先/落后提交数。 */
    @Serializable
    data class Tracking(
        val name: String,
        val ahead: Int = 0,
        val behind: Int = 0,
    )

    @Serializable
    data class Changes(
        val staged: Int = 0,
        val unstaged: Int = 0,
        val untracked: Int = 0,
        val conflicted: Int = 0,
        val insertions: Int = 0,
        val deletions: Int = 0,
    )

    @Serializable
    data class Operation(
        val kind: Kind,
        /** rebase 进行中的步骤 `[当前步, 总步数]`。 */
        val step: List<Int>? = null,
    ) {
        @Serializable(with = OperationKindSerializer::class)
        enum class Kind(val rawValue: String) {
            MERGE("merge"),
            REBASE("rebase"),
            CHERRY_PICK("cherry-pick"),
            REVERT("revert"),
            OTHER("other");

            companion object {
                fun fromRaw(raw: String?): Kind =
                    entries.firstOrNull { it.rawValue == raw } ?: OTHER
            }
        }
    }

    @Serializable
    data class GitHubRepository(
        val owner: String,
        val repo: String,
    )

    @Serializable
    data class Remote(
        val name: String,
        val url: String,
        val github: GitHubRepository? = null,
    )

    /** 将相对仓库根目录的路径转换为相对项目目录的路径；在项目目录外返回 null。 */
    fun projectRelative(path: String): String? {
        val rawRoot = repo?.root ?: return null
        val cleanRoot = normalizeFolderPath(rawRoot)
        val cleanProject = normalizeFolderPath(projectPath)
        if (cleanRoot == cleanProject) return path
        val full = if (cleanRoot == "/") "/$path" else "$cleanRoot/$path"
        val prefix = if (cleanProject == "/") "/" else "$cleanProject/"
        return if (full.startsWith(prefix)) full.removePrefix(prefix) else null
    }

    companion object {
        private fun normalizeFolderPath(raw: String): String {
            val slash = raw.replace('\\', '/')
            val trimmed = slash.trimEnd('/')
            return if (trimmed.isEmpty() && slash.isNotEmpty()) "/" else trimmed
        }
    }
}

private object OperationKindSerializer : KSerializer<GitStatus.Operation.Kind> {
    override val descriptor = PrimitiveSerialDescriptor("GitOperationKind", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GitStatus.Operation.Kind) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GitStatus.Operation.Kind =
        GitStatus.Operation.Kind.fromRaw(decoder.decodeString())
}

/** Git 推送目标解析结果；仅 `kind == "remote"` 可以直接推送。 */
@Serializable
data class GitPushTarget(
    /** `"remote"`、`"noRemote"`、`"unknownRemote"`、`"localUpstream"` 或 `"otherName"`。 */
    val kind: String,
    val remote: String? = null,
    val branch: String? = null,
    val setUpstream: Boolean? = null,
    val github: GitStatus.GitHubRepository? = null,
)

/** 单次提交摘要。 */
@Serializable
data class CommitSummary(
    val oid: String,
    val subject: String,
    val authoredAt: Double,
    val pushed: Boolean = false,
)

/** `git.commit` 返回的提交详情与变更文件列表。 */
@Serializable
data class CommitDetails(
    val oid: String,
    val subject: String,
    val body: String = "",
    val authorName: String,
    val authorEmail: String,
    val authoredAt: Double,
    val files: List<ChangedFile> = emptyList(),
)

/** 主机上的 `git` 与 GitHub CLI (`gh`) 可用状态。 */
@Serializable
data class GitTools(
    val git: Git,
    val gh: GitHub,
) {
    @Serializable
    data class Git(
        val found: Boolean,
        val version: String? = null,
    )

    @Serializable
    data class GitHub(
        val state: State,
        val version: String? = null,
        val account: String? = null,
    ) {
        @Serializable(with = GitHubCliStateSerializer::class)
        enum class State(val rawValue: String) {
            NOT_INSTALLED("not-installed"),
            SIGNED_OUT("signed-out"),
            READY("ready");

            companion object {
                fun fromRaw(raw: String?): State =
                    entries.firstOrNull { it.rawValue == raw } ?: NOT_INSTALLED
            }
        }
    }
}

private object GitHubCliStateSerializer : KSerializer<GitTools.GitHub.State> {
    override val descriptor = PrimitiveSerialDescriptor("GitHubCliState", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GitTools.GitHub.State) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GitTools.GitHub.State =
        GitTools.GitHub.State.fromRaw(decoder.decodeString())
}

/** GitHub Pull Request 完整详情。 */
@Serializable
data class PullRequest(
    val url: String,
    val owner: String,
    val repo: String,
    val number: Int,
    val title: String,
    val state: State,
    val head: String,
    val base: String,
    val checks: Checks,
    val review: Review? = null,
    val mergeable: Mergeable = Mergeable.UNKNOWN,
    val updatedAt: Double = 0.0,
    val author: Author? = null,
    val createdAt: Double = 0.0,
    val mergedAt: Double? = null,
    val closedAt: Double? = null,
    val additions: Int? = null,
    val deletions: Int? = null,
    val changedFiles: Int? = null,
) {
    @Serializable(with = PrStateSerializer::class)
    enum class State(val rawValue: String) {
        OPEN("open"),
        DRAFT("draft"),
        MERGED("merged"),
        CLOSED("closed"),
        OTHER("other");

        companion object {
            fun fromRaw(raw: String?): State =
                entries.firstOrNull { it.rawValue == raw } ?: OTHER
        }
    }

    @Serializable
    data class Checks(
        val state: State,
        val passed: Int = 0,
        val failed: Int = 0,
        val pending: Int = 0,
        val runs: List<CheckRun> = emptyList(),
    ) {
        @Serializable(with = ChecksStateSerializer::class)
        enum class State(val rawValue: String) {
            NONE("none"),
            PENDING("pending"),
            PASSING("passing"),
            FAILING("failing");

            companion object {
                fun fromRaw(raw: String?): State =
                    entries.firstOrNull { it.rawValue == raw } ?: NONE
            }
        }

        val total: Int get() = passed + failed + pending
    }

    @Serializable
    data class CheckRun(
        val name: String,
        val outcome: Outcome,
        val url: String? = null,
        val startedAt: Double? = null,
        val completedAt: Double? = null,
    ) {
        @Serializable(with = CheckRunOutcomeSerializer::class)
        enum class Outcome(val rawValue: String) {
            PASSED("passed"),
            FAILED("failed"),
            PENDING("pending");

            companion object {
                fun fromRaw(raw: String?): Outcome =
                    entries.firstOrNull { it.rawValue == raw } ?: PENDING
            }
        }
    }

    @Serializable(with = PrReviewSerializer::class)
    enum class Review(val rawValue: String) {
        APPROVED("approved"),
        CHANGES_REQUESTED("changes_requested"),
        REVIEW_REQUIRED("review_required"),
        OTHER("other");

        companion object {
            fun fromRaw(raw: String?): Review =
                entries.firstOrNull { it.rawValue == raw } ?: OTHER
        }
    }

    @Serializable(with = PrMergeableSerializer::class)
    enum class Mergeable(val rawValue: String) {
        CLEAN("clean"),
        CONFLICTING("conflicting"),
        BLOCKED("blocked"),
        UNKNOWN("unknown");

        companion object {
            fun fromRaw(raw: String?): Mergeable =
                entries.firstOrNull { it.rawValue == raw } ?: UNKNOWN
        }
    }

    @Serializable
    data class Author(
        val login: String,
        val name: String? = null,
        val bot: Boolean = false,
    )
}

private object PrStateSerializer : KSerializer<PullRequest.State> {
    override val descriptor = PrimitiveSerialDescriptor("PullRequestState", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: PullRequest.State) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): PullRequest.State = PullRequest.State.fromRaw(decoder.decodeString())
}

private object ChecksStateSerializer : KSerializer<PullRequest.Checks.State> {
    override val descriptor = PrimitiveSerialDescriptor("PullRequestChecksState", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: PullRequest.Checks.State) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): PullRequest.Checks.State =
        PullRequest.Checks.State.fromRaw(decoder.decodeString())
}

private object CheckRunOutcomeSerializer : KSerializer<PullRequest.CheckRun.Outcome> {
    override val descriptor = PrimitiveSerialDescriptor("PullRequestCheckRunOutcome", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: PullRequest.CheckRun.Outcome) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): PullRequest.CheckRun.Outcome =
        PullRequest.CheckRun.Outcome.fromRaw(decoder.decodeString())
}

private object PrReviewSerializer : KSerializer<PullRequest.Review> {
    override val descriptor = PrimitiveSerialDescriptor("PullRequestReview", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: PullRequest.Review) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): PullRequest.Review = PullRequest.Review.fromRaw(decoder.decodeString())
}

private object PrMergeableSerializer : KSerializer<PullRequest.Mergeable> {
    override val descriptor = PrimitiveSerialDescriptor("PullRequestMergeable", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: PullRequest.Mergeable) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): PullRequest.Mergeable =
        PullRequest.Mergeable.fromRaw(decoder.decodeString())
}

/** 轻量模型生成的 Pull Request 标题与说明草稿。 */
@Serializable
data class PullRequestDraft(
    val title: String,
    val body: String,
)

/** 工作区或提交中文件的变更类型。 */
@Serializable(with = ChangeStatusSerializer::class)
enum class ChangeStatus(val rawValue: String) {
    ADDED("added"),
    MODIFIED("modified"),
    DELETED("deleted"),
    RENAMED("renamed"),
    COPIED("copied"),
    TYPECHANGE("typechange"),
    UNTRACKED("untracked"),
    CONFLICTED("conflicted"),
    OTHER("other");

    /** 该变更是否为新增入库文件。 */
    val isNew: Boolean get() = this == ADDED || this == UNTRACKED

    companion object {
        fun fromRaw(raw: String?): ChangeStatus =
            entries.firstOrNull { it.rawValue == raw } ?: OTHER
    }
}

private object ChangeStatusSerializer : KSerializer<ChangeStatus> {
    override val descriptor = PrimitiveSerialDescriptor("ChangeStatus", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: ChangeStatus) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): ChangeStatus = ChangeStatus.fromRaw(decoder.decodeString())
}

/** 变更文件条目（路径相对于仓库根目录）。 */
@Serializable
data class ChangedFile(
    val path: String,
    val oldPath: String? = null,
    val status: ChangeStatus,
    val insertions: Int? = null,
    val deletions: Int? = null,
) {
    val id: String get() = path
}

/** Why a large file diff could not provide a bounded unified patch preview. */
enum class FileDiffTooLargeReason(val rawValue: String) {
    FILE_TOO_LARGE("file-too-large"),
    DIFF_TOO_LARGE("diff-too-large"),
    LONG_LINES("long-lines");

    companion object {
        fun fromRaw(raw: String?): FileDiffTooLargeReason? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

/** 单个文件的对比两侧原文，以及大文件场景下的有界补丁与超大原因。 */
@Serializable
data class FileDiff(
    val path: String,
    val oldText: String? = null,
    val newText: String? = null,
    val binary: Boolean = false,
    val tooLarge: Boolean = false,
    val patch: String? = null,
    val tooLargeReason: String? = null,
) {
    val resolvedTooLargeReason: FileDiffTooLargeReason?
        get() = FileDiffTooLargeReason.fromRaw(tooLargeReason)

    /** Resolves how to display this diff, preferring a bounded unified patch on `tooLarge` files. */
    fun resolvePreview(): FileDiffPreview {
        if (binary) return FileDiffPreview.Binary
        if (tooLarge) {
            val rawPatch = patch
            if (!rawPatch.isNullOrEmpty()) {
                val parsed = LineDiff.parseUnifiedOrNull(rawPatch)
                if (parsed != null) return FileDiffPreview.Patch(parsed)
            }
            val parsedReason = resolvedTooLargeReason
            return FileDiffPreview.TooLarge(
                reason = parsedReason ?: FileDiffTooLargeReason.FILE_TOO_LARGE,
                legacy = parsedReason == null,
            )
        }
        return FileDiffPreview.Full(oldText = oldText, newText = newText)
    }
}

/** Classification of a `git.fileDiff` payload for rendering. */
sealed class FileDiffPreview {
    data object Binary : FileDiffPreview()
    data class Patch(val diff: LineDiff) : FileDiffPreview()
    data class Full(val oldText: String?, val newText: String?) : FileDiffPreview()
    data class TooLarge(val reason: FileDiffTooLargeReason, val legacy: Boolean) : FileDiffPreview()
}

const val DIFF_LINE_BATCH_SIZE: Int = 200

/** 主机推送的 Git 异步事件（`git.changed` 与 `git.pr`）。 */
sealed class GitEvent {
    abstract val projectPath: String

    data class Changed(val status: GitStatus) : GitEvent() {
        override val projectPath: String get() = status.projectPath
    }

    data class PullRequestUpdated(
        override val projectPath: String,
        val pr: PullRequest?,
    ) : GitEvent()

    companion object {
        fun fromJson(json: JsonElement?): GitEvent? {
            val obj = json as? JsonObject ?: return null
            return when (obj.str("type")) {
                "git.changed" -> {
                    val statusEl = obj["status"] ?: return null
                    val status = runCatching { ModelJson.decodeFromJsonElement<GitStatus>(statusEl) }.getOrNull()
                        ?: return null
                    Changed(status)
                }
                "git.pr" -> {
                    val projectPath = obj.str("projectPath") ?: return null
                    val prEl = obj["pr"]
                    val pr = if (prEl == null || prEl is JsonNull) {
                        null
                    } else {
                        runCatching { ModelJson.decodeFromJsonElement<PullRequest>(prEl) }.getOrNull() ?: return null
                    }
                    PullRequestUpdated(projectPath, pr)
                }
                else -> null
            }
        }
    }
}

// ============================================================================
// 逐行文本拆分、行级 Diff 计算与 Unified Diff 解析（对照 LineDiff.swift）
// ============================================================================

/** 按 `\n` 拆分文本并去除行尾 `\r`，末尾换行符不产生多余空行。 */
object TextLines {
    fun split(text: String): List<String> {
        if (text.isEmpty()) return emptyList()
        val raw = text.split('\n').map { line ->
            if (line.endsWith('\r')) line.dropLast(1) else line
        }
        return if (text.endsWith('\n')) raw.dropLast(1) else raw
    }
}

/** 单行差异记录。 */
data class DiffLine(
    val kind: Kind,
    val text: String,
    /** 旧文件 1-based 行号；新增行为 null。 */
    val oldNumber: Int?,
    /** 新文件 1-based 行号；删除行为 null。 */
    val newNumber: Int?,
    /** Unified patch 中紧跟该行出现 `\ No newline at end of file` 时为 true。 */
    val noNewlineAtEndOfFile: Boolean = false,
) {
    enum class Kind { CONTEXT, ADDED, REMOVED }
}

/**
 * 单个文件的行级差异与 Hunk 分块（同时支持由新旧文本计算及解析标准 Unified Diff 文本）。
 */
data class LineDiff(
    val lines: List<DiffLine>,
    val hunks: List<Hunk>,
    val insertions: Int,
    val deletions: Int,
) {
    data class Hunk(
        /** 对应 [lines] 中的半开区间 `[start, endExclusive)`。 */
        val start: Int,
        val endExclusive: Int,
        val oldStart: Int,
        val oldCount: Int,
        val newStart: Int,
        val newCount: Int,
    ) {
        val range: IntRange get() = start until endExclusive

        /** 标准 git 格式 hunk 头部，例如 `@@ -10,8 +10,12 @@`。 */
        val header: String get() = "@@ -$oldStart,$oldCount +$newStart,$newCount @@"
    }

    /** 指定 hunk 上方被折叠的未变更行区间 `[start, endExclusive)`。 */
    fun gapBefore(hunkIndex: Int): IntRange {
        val start = if (hunkIndex == 0) 0 else hunks[hunkIndex - 1].endExclusive
        return start until hunks[hunkIndex].start
    }

    /** 最后一个 hunk 下方被折叠的未变更行区间。 */
    val trailingGap: IntRange
        get() = (hunks.lastOrNull()?.endExclusive ?: lines.size) until lines.size

    /** 两侧中出现的最大 1-based 行号，用于在大文件 patch 中正确对齐行号列宽度。 */
    val maxLineNumber: Int
        get() {
            var best = 0
            for (line in lines) {
                val o = line.oldNumber
                if (o != null && o > best) best = o
                val n = line.newNumber
                if (n != null && n > best) best = n
            }
            return best
        }

    companion object {
        private val HUNK_HEADER_REGEX = Regex("""^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$""")

        /** 由旧文本与新文本通过 LCS 计算行级 Diff 并按上下文行数聚合成 Hunk。 */
        fun compute(old: String?, new: String?, context: Int = 3): LineDiff {
            val oldLines = TextLines.split(old.orEmpty())
            val newLines = TextLines.split(new.orEmpty())
            val (removed, inserted) = lcsDiff(oldLines, newLines)

            val lines = ArrayList<DiffLine>(oldLines.size + inserted.size)
            var i = 0
            var j = 0
            while (i < oldLines.size || j < newLines.size) {
                if (i < oldLines.size && i in removed) {
                    lines.add(DiffLine(DiffLine.Kind.REMOVED, oldLines[i], oldNumber = i + 1, newNumber = null))
                    i++
                } else if (j < newLines.size && j in inserted) {
                    lines.add(DiffLine(DiffLine.Kind.ADDED, newLines[j], oldNumber = null, newNumber = j + 1))
                    j++
                } else {
                    lines.add(DiffLine(DiffLine.Kind.CONTEXT, newLines[j], oldNumber = i + 1, newNumber = j + 1))
                    i++
                    j++
                }
            }
            return LineDiff(
                lines = lines,
                hunks = buildHunks(lines, context),
                insertions = inserted.size,
                deletions = removed.size,
            )
        }

        /** 解析标准 Git Unified Diff 文本（含 `@@ -a,b +c,d @@` 块头与 `+`/`-`/` ` 前缀行）。 */
        fun parseUnified(unifiedDiff: String): LineDiff =
            parseUnifiedOrNull(unifiedDiff)
                ?: LineDiff(lines = emptyList(), hunks = emptyList(), insertions = 0, deletions = 0)

        /**
         * 严格解析标准 Git Unified Diff 文本，保留真实行号、增删计数与 `\ No newline at end of file`
         * 标记；若无有效 hunk 或包含非法行则返回 null。
         */
        fun parseUnifiedOrNull(unifiedDiff: String): LineDiff? {
            if (unifiedDiff.isEmpty()) return null
            val rawLines = TextLines.split(unifiedDiff)
            val lines = ArrayList<DiffLine>()
            val hunks = ArrayList<Hunk>()
            var insertions = 0
            var deletions = 0

            var inHunk = false
            var hunkStartIdx = 0
            var hunkOldStart = 0
            var hunkOldCount = 0
            var hunkNewStart = 0
            var hunkNewCount = 0
            var oldLine = 0
            var newLine = 0

            fun flushHunk(): Boolean {
                if (!inHunk) return true
                if (lines.size <= hunkStartIdx) return false
                hunks.add(
                    Hunk(
                        start = hunkStartIdx,
                        endExclusive = lines.size,
                        oldStart = hunkOldStart,
                        oldCount = hunkOldCount,
                        newStart = hunkNewStart,
                        newCount = hunkNewCount,
                    ),
                )
                inHunk = false
                return true
            }

            for (raw in rawLines) {
                val match = HUNK_HEADER_REGEX.matchEntire(raw)
                if (match != null) {
                    if (!flushHunk()) return null
                    hunkStartIdx = lines.size
                    hunkOldStart = match.groupValues[1].toInt()
                    hunkOldCount = match.groupValues[2].takeIf { it.isNotEmpty() }?.toInt() ?: 1
                    hunkNewStart = match.groupValues[3].toInt()
                    hunkNewCount = match.groupValues[4].takeIf { it.isNotEmpty() }?.toInt() ?: 1
                    oldLine = hunkOldStart
                    newLine = hunkNewStart
                    inHunk = true
                    continue
                }
                if (!inHunk) continue
                when {
                    raw.startsWith("+") -> {
                        lines.add(DiffLine(DiffLine.Kind.ADDED, raw.substring(1), oldNumber = null, newNumber = newLine++))
                        insertions++
                    }
                    raw.startsWith("-") -> {
                        lines.add(DiffLine(DiffLine.Kind.REMOVED, raw.substring(1), oldNumber = oldLine++, newNumber = null))
                        deletions++
                    }
                    raw.startsWith(" ") -> {
                        lines.add(DiffLine(DiffLine.Kind.CONTEXT, raw.substring(1), oldNumber = oldLine++, newNumber = newLine++))
                    }
                    raw.startsWith("\\") -> {
                        if (lines.size <= hunkStartIdx) return null
                        lines[lines.lastIndex] = lines[lines.lastIndex].copy(noNewlineAtEndOfFile = true)
                    }
                    else -> return null
                }
            }
            if (!flushHunk() || hunks.isEmpty() || lines.isEmpty()) return null
            return LineDiff(lines = lines, hunks = hunks, insertions = insertions, deletions = deletions)
        }

        private fun lcsDiff(oldLines: List<String>, newLines: List<String>): Pair<Set<Int>, Set<Int>> {
            val n = oldLines.size
            val m = newLines.size
            // 先裁剪首尾公共行，大幅加速大文件 Diff 计算
            var prefix = 0
            while (prefix < n && prefix < m && oldLines[prefix] == newLines[prefix]) prefix++
            var suffix = 0
            while (suffix < n - prefix && suffix < m - prefix &&
                oldLines[n - 1 - suffix] == newLines[m - 1 - suffix]
            ) {
                suffix++
            }
            val midOldCount = n - prefix - suffix
            val midNewCount = m - prefix - suffix
            if (midOldCount == 0 && midNewCount == 0) return emptySet<Int>() to emptySet()

            val removed = HashSet<Int>()
            val inserted = HashSet<Int>()

            // 防止超大文件 DP 内存爆炸，超过阈值退化为整段替换
            if (midOldCount.toLong() * midNewCount.toLong() > 4_000_000L) {
                for (i in prefix until n - suffix) removed.add(i)
                for (j in prefix until m - suffix) inserted.add(j)
                return removed to inserted
            }

            val width = midNewCount + 1
            val dp = IntArray((midOldCount + 1) * width)
            for (i in midOldCount - 1 downTo 0) {
                for (j in midNewCount - 1 downTo 0) {
                    dp[i * width + j] = if (oldLines[prefix + i] == newLines[prefix + j]) {
                        dp[(i + 1) * width + j + 1] + 1
                    } else {
                        maxOf(dp[(i + 1) * width + j], dp[i * width + j + 1])
                    }
                }
            }
            var i = 0
            var j = 0
            while (i < midOldCount && j < midNewCount) {
                when {
                    oldLines[prefix + i] == newLines[prefix + j] -> {
                        i++; j++
                    }
                    dp[(i + 1) * width + j] >= dp[i * width + j + 1] -> {
                        removed.add(prefix + i); i++
                    }
                    else -> {
                        inserted.add(prefix + j); j++
                    }
                }
            }
            while (i < midOldCount) {
                removed.add(prefix + i); i++
            }
            while (j < midNewCount) {
                inserted.add(prefix + j); j++
            }
            return removed to inserted
        }

        private fun buildHunks(lines: List<DiffLine>, context: Int): List<Hunk> {
            val windows = ArrayList<Pair<Int, Int>>()
            for (index in lines.indices) {
                if (lines[index].kind == DiffLine.Kind.CONTEXT) continue
                val start = maxOf(0, index - context)
                val end = minOf(lines.size, index + context + 1)
                val last = windows.lastOrNull()
                if (last != null && start <= last.second) {
                    windows[windows.lastIndex] = last.first to maxOf(last.second, end)
                } else {
                    windows.add(start to end)
                }
            }
            return windows.map { (start, end) ->
                val slice = lines.subList(start, end)
                val oldCount = slice.count { it.oldNumber != null }
                val newCount = slice.count { it.newNumber != null }
                val oldBefore = (start - 1 downTo 0).firstNotNullOfOrNull { lines[it].oldNumber } ?: 0
                val newBefore = (start - 1 downTo 0).firstNotNullOfOrNull { lines[it].newNumber } ?: 0
                Hunk(
                    start = start,
                    endExclusive = end,
                    oldStart = if (oldCount == 0) oldBefore else oldBefore + 1,
                    oldCount = oldCount,
                    newStart = if (newCount == 0) newBefore else newBefore + 1,
                    newCount = newCount,
                )
            }
        }
    }
}
