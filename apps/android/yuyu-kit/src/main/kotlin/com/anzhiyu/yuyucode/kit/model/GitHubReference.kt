package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.str
import java.net.URI

// ============================================================================
// GitHub PR / Issue 引用识别与详情模型（1:1 对照 GitHubReference.swift）
// ============================================================================

/**
 * 对话中提到的 GitHub Pull Request 或 Issue 规范引用，
 * 生成主机 `git.pullRequest` / `git.issue` / `git.watchReferences` 接受的标准 URL。
 */
@ConsistentCopyVisibility
data class GitHubReference private constructor(
    val kind: Kind,
    val owner: String,
    val repo: String,
    val number: Int,
) {
    enum class Kind { PULL, ISSUE }

    /** 规范化后的 GitHub 页面 URL。 */
    val url: String
        get() = "https://github.com/$owner/$repo/${if (kind == Kind.PULL) "pull" else "issues"}/$number"

    /** 在当前项目仓库内显示为 `#12`，否则显示为 `owner/repo#12`。 */
    fun short(inRepository: GitStatus.GitHubRepository? = null): String =
        if (isIn(inRepository)) "#$number" else "$owner/$repo#$number"

    /** 判断是否属于指定 GitHub 仓库（大小写不敏感）。 */
    fun isIn(repository: GitStatus.GitHubRepository?): Boolean {
        if (repository == null) return false
        return repository.owner.equals(owner, ignoreCase = true) &&
            repository.repo.equals(repo, ignoreCase = true)
    }

    /** 判断两个引用是否指向同一仓库下的同一编号（GitHub 的 PR 同时可通过 issues 地址访问）。 */
    fun names(other: GitHubReference): Boolean =
        number == other.number &&
            owner.equals(other.owner, ignoreCase = true) &&
            repo.equals(other.repo, ignoreCase = true)

    /** 文本中识别到的单个引用及其字符区间。 */
    data class Mention(
        val range: IntRange,
        val reference: GitHubReference,
    )

    companion object {
        /** 匹配 `owner/repo#12` 或 `#12`，避免命中单词内部、路径片段或 HTML 字符实体（如 `&#12;`）。 */
        private val MENTION_REGEX = Regex(
            """(?<![\w/&#.-])(?:([A-Za-z0-9][A-Za-z0-9-]{0,38})/([\w.-]{1,100}))?#(\d{1,9})(?![\w-])""",
        )

        /** 按规则校验并构造 [GitHubReference]；任一字段不合法返回 null。 */
        fun create(kind: Kind, owner: String, repo: String, number: Int): GitHubReference? {
            if (number <= 0 || !isOwner(owner) || !isRepository(repo)) return null
            return GitHubReference(kind, owner, repo, number)
        }

        /** 解析 github.com 的 PR 或 Issue 链接（含评论/文件子路径）；非目标链接返回 null。 */
        fun fromUrl(link: String): GitHubReference? {
            val uri = runCatching { URI(link) }.getOrNull() ?: return null
            return fromUri(uri)
        }

        fun fromUri(uri: URI): GitHubReference? {
            if (uri.scheme != "https" || uri.port != -1 || uri.rawUserInfo != null) return null
            val host = uri.host ?: return null
            if (host != "github.com" && host != "www.github.com") return null
            val path = uri.path ?: return null
            val parts = path.split('/').drop(1)
            if (parts.size < 4) return null
            val owner = parts[0]
            val repo = parts[1]
            val kindStr = parts[2]
            val digits = parts[3]
            if (kindStr != "pull" && kindStr != "issues") return null
            if (digits.isEmpty() || digits.length > 15 || !digits.all { it in '0'..'9' }) return null
            val number = digits.toIntOrNull() ?: return null
            return create(if (kindStr == "pull") Kind.PULL else Kind.ISSUE, owner, repo, number)
        }

        /**
         * 从纯文本中提取所有 `owner/repo#N`（任意处）与 `#N`（当提供项目 GitHub 仓库时）。
         * 文本简写默认按 `ISSUE` 构造，主机端通过 GitHub 查询可自动识别实际是否为 PR。
         */
        fun mentions(inText: String, repository: GitStatus.GitHubRepository? = null): List<Mention> =
            MENTION_REGEX.findAll(inText).mapNotNull { match ->
                val number = match.groupValues[3].toIntOrNull() ?: return@mapNotNull null
                val namedOwner = match.groups[1]?.value
                val namedRepo = match.groups[2]?.value
                val owner = namedOwner ?: repository?.owner ?: return@mapNotNull null
                val repo = namedRepo ?: repository?.repo ?: return@mapNotNull null
                val ref = create(Kind.ISSUE, owner, repo, number) ?: return@mapNotNull null
                Mention(match.range, ref)
            }.toList()

        private fun isOwner(name: String): Boolean {
            val first = name.firstOrNull() ?: return false
            if (name.length > 100 || !isAsciiLetterOrDigit(first)) return false
            return name.all { isAsciiLetterOrDigit(it) || it == '_' || it == '-' }
        }

        private fun isRepository(name: String): Boolean {
            if (name.isEmpty() || name.length > 100 || name == "." || name == ".." || name.startsWith("-")) {
                return false
            }
            return name.all { isAsciiLetterOrDigit(it) || it == '_' || it == '.' || it == '-' }
        }

        private fun isAsciiLetterOrDigit(c: Char): Boolean =
            c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9'
    }
}

/** GitHub CLI 返回的 Issue 详情。 */
@Serializable
data class GitHubIssue(
    val url: String,
    val owner: String,
    val repo: String,
    val number: Int,
    val title: String,
    val state: State = State.OPEN,
    val author: PullRequest.Author? = null,
    val labels: List<Label> = emptyList(),
    val labelCount: Int = 0,
    val comments: Int = 0,
    val createdAt: Double = 0.0,
    val closedAt: Double? = null,
    val closedBy: ClosedBy? = null,
) {
    @Serializable(with = IssueStateSerializer::class)
    enum class State(val rawValue: String) {
        OPEN("open"),
        COMPLETED("completed"),
        NOT_PLANNED("not_planned");

        companion object {
            fun fromRaw(raw: String?): State =
                entries.firstOrNull { it.rawValue == raw } ?: OPEN
        }
    }

    @Serializable
    data class Label(
        val name: String,
        /** 六位十六进制颜色码，不含 `#`。 */
        val color: String,
    )

    @Serializable
    data class ClosedBy(
        val url: String,
        val number: Int,
        val state: PullRequest.State,
    )
}

private object IssueStateSerializer : KSerializer<GitHubIssue.State> {
    override val descriptor = PrimitiveSerialDescriptor("GitHubIssueState", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GitHubIssue.State) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GitHubIssue.State = GitHubIssue.State.fromRaw(decoder.decodeString())
}

/** `git.issue` 查询结果：自动区分 Issue 或 Pull Request。 */
@Serializable(with = IssueLookupSerializer::class)
sealed class IssueLookup {
    data class Issue(val issue: GitHubIssue) : IssueLookup()
    data class Pull(val pullRequest: PullRequest) : IssueLookup()
}

private object IssueLookupSerializer : KSerializer<IssueLookup> {
    override val descriptor = buildClassSerialDescriptor("IssueLookup")

    override fun serialize(encoder: Encoder, value: IssueLookup) {
        val jsonEncoder = encoder as? JsonEncoder ?: throw SerializationException("IssueLookup 仅支持 JSON 编码")
        val obj = when (value) {
            is IssueLookup.Pull -> buildJsonObject {
                put("kind", "pull")
                put("pullRequest", ModelJson.encodeToJsonElement(value.pullRequest))
            }
            is IssueLookup.Issue -> buildJsonObject {
                put("kind", "issue")
                put("issue", ModelJson.encodeToJsonElement(value.issue))
            }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): IssueLookup {
        val jsonDecoder = decoder as? JsonDecoder ?: throw SerializationException("IssueLookup 仅支持 JSON 解码")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("IssueLookup 必须是 JSON 对象")
        return when (obj.str("kind")) {
            "pull" -> IssueLookup.Pull(
                ModelJson.decodeFromJsonElement<PullRequest>(
                    obj["pullRequest"] ?: throw SerializationException("缺少 pullRequest"),
                ),
            )
            else -> IssueLookup.Issue(
                ModelJson.decodeFromJsonElement<GitHubIssue>(
                    obj["issue"] ?: throw SerializationException("缺少 issue"),
                ),
            )
        }
    }
}

/** 主机推送的 `git.reference` 变更事件。 */
data class ReferenceChange(
    val url: String,
    val found: IssueLookup,
) {
    companion object {
        fun fromJson(json: JsonElement?): ReferenceChange? {
            val obj = json as? JsonObject ?: return null
            if (obj.str("type") != "git.reference") return null
            val url = obj.str("url") ?: return null
            val foundEl = obj["found"] ?: return null
            val found = runCatching { ModelJson.decodeFromJsonElement<IssueLookup>(foundEl) }.getOrNull()
                ?: return null
            return ReferenceChange(url, found)
        }
    }
}
