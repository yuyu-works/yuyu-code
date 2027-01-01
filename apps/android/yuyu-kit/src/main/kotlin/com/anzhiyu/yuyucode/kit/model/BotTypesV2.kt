package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonTransformingSerializer
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.Locale

// ============================================================================
// Bots v2 domain models: unified resource grants, Managed SSH, multi-chat,
// code delivery, collaboration & notify, 1:1 external channels & group
// moderation, webhooks, Bot space & external memory proposals, and 8 new
// bot_* thread entry payloads.
// ============================================================================

// ----------------------------------------------------------------------------
// Unified resource grants and Managed SSH servers
// ----------------------------------------------------------------------------

/** Permission level granted to a Bot for a project, folder, or entire computer (lowest to highest). */
@Serializable(with = BotGrantLevelSerializer::class)
enum class BotGrantLevel(val rawValue: String, val rank: Int) {
    READ("read", 0),
    WRITE("write", 1),
    COMMANDS("commands", 2),
    FULL("full", 3);

    companion object {
        fun fromRaw(raw: String?): BotGrantLevel =
            entries.firstOrNull { it.rawValue == raw } ?: READ

        fun strictFromRaw(raw: String?): BotGrantLevel? =
            entries.firstOrNull { it.rawValue == raw }

        /** Returns levels at or below [ceiling] (e.g., channels and webhooks cap at [COMMANDS]). */
        fun upTo(ceiling: BotGrantLevel): List<BotGrantLevel> =
            entries.filter { it.rank <= ceiling.rank }

        fun minLevel(a: BotGrantLevel, b: BotGrantLevel): BotGrantLevel =
            if (a.rank <= b.rank) a else b

        fun maxLevel(a: BotGrantLevel, b: BotGrantLevel): BotGrantLevel =
            if (a.rank >= b.rank) a else b
    }
}

private object BotGrantLevelSerializer : KSerializer<BotGrantLevel> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotGrantLevel", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotGrantLevel) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotGrantLevel =
        BotGrantLevel.fromRaw(decoder.decodeString())
}

/** Permission level granted to a Bot for a Kettu-managed SSH server. */
@Serializable(with = BotSshGrantLevelSerializer::class)
enum class BotSshGrantLevel(val rawValue: String, val rank: Int) {
    READ("read", 0),
    EXEC("exec", 1);

    companion object {
        fun fromRaw(raw: String?): BotSshGrantLevel =
            entries.firstOrNull { it.rawValue == raw } ?: READ
    }
}

private object BotSshGrantLevelSerializer : KSerializer<BotSshGrantLevel> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotSshGrantLevel", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotSshGrantLevel) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotSshGrantLevel =
        BotSshGrantLevel.fromRaw(decoder.decodeString())
}

/** Folder access level for legacy `authorizedHosts.extraFolders` records. */
@Serializable(with = BotFolderAccessSerializer::class)
enum class BotFolderAccess(val rawValue: String) {
    READ("read"),
    WRITE("write");

    companion object {
        fun fromRaw(raw: String?): BotFolderAccess =
            entries.firstOrNull { it.rawValue == raw } ?: READ
    }
}

private object BotFolderAccessSerializer : KSerializer<BotFolderAccess> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotFolderAccess", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotFolderAccess) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotFolderAccess =
        BotFolderAccess.fromRaw(decoder.decodeString())
}

/** Non-project folder record authorized under `authorizedHosts.extraFolders`. */
@Serializable
data class BotAuthorizedFolder(
    val path: String,
    val name: String? = null,
    val access: BotFolderAccess = BotFolderAccess.READ,
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        put("path", path)
        if (name != null) put("name", name)
        put("access", access.rawValue)
    }
}

/** Result returned by `bots.checkFolder` when validating a local or remote directory path. */
@Serializable(with = BotCheckFolderResultSerializer::class)
sealed class BotCheckFolderResult {
    data class Ok(val path: String, val name: String) : BotCheckFolderResult()
    data class Denied(val code: String, val reason: String) : BotCheckFolderResult()
}

private object BotCheckFolderResultSerializer : KSerializer<BotCheckFolderResult> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotCheckFolderResult")

    override fun serialize(encoder: Encoder, value: BotCheckFolderResult) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotCheckFolderResult supports JSON encoding only")
        val obj = when (value) {
            is BotCheckFolderResult.Ok -> buildJsonObject {
                put("ok", true)
                put("path", value.path)
                put("name", value.name)
            }
            is BotCheckFolderResult.Denied -> buildJsonObject {
                put("ok", false)
                put("code", value.code)
                put("reason", value.reason)
            }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): BotCheckFolderResult {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotCheckFolderResult supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: return BotCheckFolderResult.Denied("check_failed", "")
        return if (obj.bool("ok") == true) {
            BotCheckFolderResult.Ok(
                path = obj.str("path") ?: "",
                name = obj.str("name") ?: "",
            )
        } else {
            BotCheckFolderResult.Denied(
                code = obj.str("code") ?: "check_failed",
                reason = obj.str("reason") ?: "",
            )
        }
    }
}

/** Unified resource grant for a Bot: project, plain folder, entire computer, managed SSH server, or persistent MCP tool. */
@Serializable(with = BotGrantSerializer::class)
sealed class BotGrant {
    data class Project(
        val hostId: String? = null,
        val hostName: String? = null,
        val path: String,
        val name: String? = null,
        val level: BotGrantLevel = BotGrantLevel.READ,
    ) : BotGrant()

    data class Folder(
        val hostId: String? = null,
        val hostName: String? = null,
        val path: String,
        val name: String? = null,
        val level: BotGrantLevel = BotGrantLevel.READ,
    ) : BotGrant()

    data class Computer(
        val hostId: String? = null,
        val hostName: String? = null,
        val level: BotGrantLevel = BotGrantLevel.READ,
    ) : BotGrant()

    data class Ssh(
        val serverId: String,
        val name: String? = null,
        val level: BotSshGrantLevel = BotSshGrantLevel.READ,
    ) : BotGrant()

    /** Persistent Bot-scoped authorization for one concrete MCP tool (`server` + exact `tool`). */
    data class McpTool(
        val server: String,
        val tool: String,
        val grantedAt: Long? = null,
    ) : BotGrant()

    val id: String
        get() = when (this) {
            is Project -> "project:${hostId ?: "__self__"}:$path"
            is Folder -> "folder:${hostId ?: "__self__"}:$path"
            is Computer -> "computer:${hostId ?: "__self__"}"
            is Ssh -> "ssh:$serverId"
            is McpTool -> "mcp_tool:$server\u0000$tool"
        }

    /** True when this grant targets a computer, registered project, or folder (as opposed to SSH or MCP tool). */
    val isPlaceGrant: Boolean
        get() = this is Project || this is Folder || this is Computer

    /** Primary human-readable label for this granted resource. */
    val displayName: String
        get() = when (this) {
            is Project -> name?.takeIf { it.isNotEmpty() } ?: lastPathComponent(path)
            is Folder -> name?.takeIf { it.isNotEmpty() } ?: lastPathComponent(path)
            is Computer -> hostName?.takeIf { it.isNotEmpty() } ?: hostId.orEmpty()
            is Ssh -> name?.takeIf { it.isNotEmpty() } ?: serverId
            is McpTool -> when {
                server == YuyuBrand.MCP_SERVER -> YuyuBrand.builtinToolTitle(tool, HostMessage.showsChinese())
                server.isNotBlank() -> "$server · $tool"
                else -> tool
            }
        }

    val isFullAccess: Boolean
        get() = when (this) {
            is Project -> level == BotGrantLevel.FULL
            is Folder -> level == BotGrantLevel.FULL
            is Computer -> level == BotGrantLevel.FULL
            is Ssh -> false
            is McpTool -> false
        }

    fun withLevel(level: BotGrantLevel): BotGrant = when (this) {
        is Project -> copy(level = level)
        is Folder -> copy(level = level)
        is Computer -> copy(level = level)
        is Ssh -> this
        is McpTool -> this
    }

    fun withSshLevel(level: BotSshGrantLevel): BotGrant = when (this) {
        is Ssh -> copy(level = level)
        else -> this
    }

    /** Serializes with explicit JSON null for `hostId` when targeting the local Home Host. */
    fun toJsonObject(): JsonObject = when (this) {
        is Project -> buildJsonObject {
            put("kind", "project")
            if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
            if (hostName != null) put("hostName", hostName)
            put("path", path)
            if (name != null) put("name", name)
            put("level", level.rawValue)
        }
        is Folder -> buildJsonObject {
            put("kind", "folder")
            if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
            if (hostName != null) put("hostName", hostName)
            put("path", path)
            if (name != null) put("name", name)
            put("level", level.rawValue)
        }
        is Computer -> buildJsonObject {
            put("kind", "computer")
            if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
            if (hostName != null) put("hostName", hostName)
            put("level", level.rawValue)
        }
        is Ssh -> buildJsonObject {
            put("kind", "ssh")
            put("serverId", serverId)
            if (name != null) put("name", name)
            put("level", level.rawValue)
        }
        is McpTool -> buildJsonObject {
            put("kind", "mcp_tool")
            put("server", server)
            put("tool", tool)
            if (grantedAt != null) put("grantedAt", grantedAt)
        }
    }

    companion object {
        /** Merges [added] into [current], replacing earlier grants that share the same resource [id] while preserving all unrelated grants (including [McpTool]). */
        fun merging(current: List<BotGrant>, added: List<BotGrant>): List<BotGrant> {
            val result = ArrayList<BotGrant>(current.size + added.size)
            val indexById = HashMap<String, Int>()
            for (grant in current + added) {
                val existing = indexById[grant.id]
                if (existing != null) {
                    result[existing] = grant
                } else {
                    indexById[grant.id] = result.size
                    result.add(grant)
                }
            }
            return result
        }

        /** Updates the grant matching [updated.id] in [current] while preserving every other grant (including [McpTool]). */
        fun updating(current: List<BotGrant>, updated: BotGrant): List<BotGrant> =
            current.map { if (it.id == updated.id) updated else it }

        /** Removes the grant matching [targetId] from [current] while preserving every other grant (including [McpTool]). */
        fun removing(current: List<BotGrant>, targetId: String): List<BotGrant> =
            current.filterNot { it.id == targetId }

        private fun lastPathComponent(path: String): String {
            val trimmed = path.trimEnd('/', '\\')
            if (trimmed.isEmpty()) return path
            val sepIdx = maxOf(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
            return if (sepIdx >= 0 && sepIdx < trimmed.lastIndex) trimmed.substring(sepIdx + 1) else trimmed
        }
    }
}

internal object BotGrantSerializer : KSerializer<BotGrant> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotGrant")

    override fun serialize(encoder: Encoder, value: BotGrant) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotGrant supports JSON encoding only")
        jsonEncoder.encodeJsonElement(value.toJsonObject())
    }

    override fun deserialize(decoder: Decoder): BotGrant {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotGrant supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("BotGrant must be a JSON object")
        val kind = obj.str("kind") ?: throw SerializationException("BotGrant missing kind")
        return when (kind) {
            "project" -> BotGrant.Project(
                hostId = obj.str("hostId"),
                hostName = obj.str("hostName"),
                path = obj.str("path") ?: "",
                name = obj.str("name"),
                level = BotGrantLevel.fromRaw(obj.str("level")),
            )
            "folder" -> BotGrant.Folder(
                hostId = obj.str("hostId"),
                hostName = obj.str("hostName"),
                path = obj.str("path") ?: "",
                name = obj.str("name"),
                level = BotGrantLevel.fromRaw(obj.str("level")),
            )
            "computer" -> BotGrant.Computer(
                hostId = obj.str("hostId"),
                hostName = obj.str("hostName"),
                level = BotGrantLevel.fromRaw(obj.str("level")),
            )
            "ssh" -> BotGrant.Ssh(
                serverId = obj.str("serverId") ?: "",
                name = obj.str("name"),
                level = BotSshGrantLevel.fromRaw(obj.str("level")),
            )
            "mcp_tool" -> BotGrant.McpTool(
                server = obj.str("server")?.trim().orEmpty(),
                tool = obj.str("tool")?.trim().orEmpty(),
                grantedAt = obj.long("grantedAt")
                    ?: obj.double("grantedAt")?.takeIf { it.isFinite() && it >= 0.0 }?.toLong(),
            )
            else -> throw SerializationException("Unknown BotGrant kind: $kind")
        }
    }
}

/** Tolerant serializer for nullable `List<BotGrant>` that drops unknown grant kinds gracefully. */
internal object TolerantBotGrantListSerializer : KSerializer<List<BotGrant>> {
    private val delegate = kotlinx.serialization.builtins.ListSerializer(BotGrantSerializer)
    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun serialize(encoder: Encoder, value: List<BotGrant>) =
        delegate.serialize(encoder, value)

    override fun deserialize(decoder: Decoder): List<BotGrant> {
        val jsonDecoder = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val arr = jsonDecoder.decodeJsonElement() as? JsonArray ?: return emptyList()
        return arr.mapNotNull { elem ->
            runCatching { ModelJson.decodeFromJsonElement(BotGrantSerializer, elem) }.getOrNull()
        }
    }
}

/** Read-only summary of a Kettu-managed SSH server (never contains private keys or passwords). */
@Serializable
data class ManagedSshServer(
    val id: String,
    val alias: String = "",
    val host: String = "",
    val port: Int = 22,
    val username: String = "",
    val groups: List<String> = emptyList(),
    val tier: Tier = Tier.STANDARD,
    val note: String = "",
    val deletedAt: Double? = null,
    val name: String? = null,
) {
    @Serializable(with = ManagedSshTierSerializer::class)
    enum class Tier(val rawValue: String) {
        STANDARD("standard"),
        PRODUCTION("production");

        companion object {
            fun fromRaw(raw: String?): Tier =
                entries.firstOrNull { it.rawValue == raw } ?: STANDARD
        }
    }

    val endpoint: String
        get() = if (port == 22) "$username@$host" else "$username@$host:$port"
}

private object ManagedSshTierSerializer : KSerializer<ManagedSshServer.Tier> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("ManagedSshServerTier", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: ManagedSshServer.Tier) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): ManagedSshServer.Tier =
        ManagedSshServer.Tier.fromRaw(decoder.decodeString())
}

/** Safe client snapshot of the host's managed SSH vault (`sshVault.get` / `sshVault.changed`). */
@Serializable
data class SshVaultSnapshot(
    val enabled: Boolean = false,
    val servers: List<ManagedSshServer> = emptyList(),
) {
    /** Active managed servers excluding soft-deleted records. */
    val activeServers: List<ManagedSshServer>
        get() = servers.filter { it.deletedAt == null }

    companion object {
        val EMPTY: SshVaultSnapshot = SshVaultSnapshot()
    }
}

// ----------------------------------------------------------------------------
// Bot multi-chat and native permission modes
// ----------------------------------------------------------------------------

/** Kind of persistent conversation belonging to a Bot. */
@Serializable(with = BotChatKindSerializer::class)
enum class BotChatKind(val rawValue: String) {
    MAIN("main"),
    USER("user"),
    CHANNEL("channel");

    companion object {
        fun fromRaw(raw: String?): BotChatKind =
            entries.firstOrNull { it.rawValue == raw } ?: USER
    }
}

private object BotChatKindSerializer : KSerializer<BotChatKind> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotChatKind", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotChatKind) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotChatKind =
        BotChatKind.fromRaw(decoder.decodeString())
}

/** External channel metadata attached to a channel-backed Bot chat. */
@Serializable
data class BotChatChannel(
    val channelKey: String,
    val connectionId: String? = null,
    val chatId: String,
    val topicId: String? = null,
    val chatTitle: String? = null,
    /** True when this is a direct owner chat with the Bot's dedicated channel bot; otherwise an outside group. */
    val direct: Boolean? = null,
)

/** Persistent conversation owned by a Bot (main, parallel user chat, or external channel chat). */
@Serializable
data class BotChat(
    val id: String,
    val kind: BotChatKind = BotChatKind.USER,
    /** Backing session ID; null while a newly created blank chat has no first message yet. */
    val sessionId: String? = null,
    val title: String = "",
    val archived: Boolean = false,
    val createdAt: Double = 0.0,
    val updatedAt: Double = 0.0,
    /** Per-chat permission level override; inherits the Bot's `chatLevel` or group ceiling when null. */
    val level: BotGrantLevel? = null,
    val channel: BotChatChannel? = null,
    val unread: Boolean? = null,
    val titleManuallySet: Boolean? = null,
) {
    /** Session tools use the agent's ID once the computer supplies it. */
    fun copyableSessionId(summary: SessionSummary?): String? {
        val own = sessionId?.takeIf { it.isNotBlank() } ?: return null
        return summary?.takeIf { it.id == own }?.acpSessionId?.takeIf { it.isNotBlank() } ?: own
    }

    /** An action opened for an earlier session must not mark its replacement. */
    fun readTarget(shownSessionId: String?): String? =
        sessionId?.takeIf { it.isNotBlank() && it == shownSessionId }

    /** Eligible to serve as the Bot's default conversation (unarchived and non-channel). */
    val isDefaultCandidate: Boolean
        get() = !archived && (kind == BotChatKind.MAIN || kind == BotChatKind.USER)

    /** True for external group chats (capped by channel ceiling, no Bot handoffs, memory writes require approval). */
    val isOutsideGroup: Boolean
        get() = kind == BotChatKind.CHANNEL && channel?.direct != true
}

/** Optional agent, model, reasoning effort, and native permission mode override when starting a Bot chat. */
@Serializable
data class BotChatStart(
    val agentId: String? = null,
    val model: String? = null,
    val effort: String? = null,
    /** Explicit native permission mode chosen before the first message (e.g., `auto`, `accept-edits`, `full-access`). */
    val mode: String? = null,
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        if (agentId != null) put("agentId", agentId)
        if (model != null) put("model", model)
        if (effort != null) put("effort", effort)
        if (mode != null) put("mode", mode)
    }
}

/**
 * Filters permission mode options for starting a workflow task: drops any non-boolean `mode`
 * option unless the user explicitly picked its current value on this page AND that value is not
 * broader than the computer's default mode in [givenConfig]. Leaves all other options untouched.
 */
fun workflowStartOptions(
    options: Map<String, ConfigValue>,
    picked: Map<String, ConfigValue>,
    givenConfig: List<ConfigOption>,
    agentId: String,
    hostVersion: String? = null,
    usedConfig: List<ConfigOption> = givenConfig,
): Map<String, ConfigValue> {
    val modeIds = LinkedHashSet<String>()
    for (opt in usedConfig) {
        if (opt.category == ConfigOption.Category.MODE && !opt.isBoolean) modeIds.add(opt.id)
    }
    for (opt in givenConfig) {
        if (opt.category == ConfigOption.Category.MODE && !opt.isBoolean) modeIds.add(opt.id)
    }
    if (modeIds.isEmpty()) return options
    val result = LinkedHashMap<String, ConfigValue>(options.size)
    for ((id, value) in options) {
        if (id !in modeIds) {
            result[id] = value
            continue
        }
        val pickedText = (picked[id] as? ConfigValue.Text)?.value
        val sentText = (value as? ConfigValue.Text)?.value
        if (pickedText == null || sentText == null || pickedText != sentText) continue
        val givenText = givenConfig
            .firstOrNull { it.id == id && it.category == ConfigOption.Category.MODE && !it.isBoolean }
            ?.stringValue
        if (BotPermissionMode.isNotBroader(agentId, sentText, givenText, hostVersion)) {
            result[id] = value
        }
    }
    return result
}

/** Native agent permission mode ceiling enforcement and default-mode selection for Bot chats. */
object BotPermissionMode {
    private val fullAccessModes: Set<String> = setOf(
        "bypassPermissions",
        "fullAccess",
        "agent-full-access",
        "danger-full-access",
        "dangerously-skip-permissions",
        "yolo",
        "full-access",
        "bypass_permissions",
    )

    private val unrestrictedSandboxModes: Set<String> = setOf(
        "danger-full-access-ask",
    )

    private val unrankedFullAccessAliases: Set<String> = fullAccessModes
        .map { it.lowercase(Locale.ROOT) }
        .toSet() + setOf(
        "full_access",
        "fullaccess",
        "full access",
        "always-approve",
        "always_approve",
        "bypass",
    )

    private val safeUnrankedModes: Set<String> = setOf(
        "default",
        "ask",
        "read-only",
        "read_only",
        "readonly",
        "plan",
    )

    private val botGatedHarnesses: Set<String> = setOf(
        "claude-code",
        "codex",
        "pi",
    )

    private val qoderRanks: Map<String, Int> = mapOf(
        "default" to 1,
        "dontAsk" to 1,
        "acceptEdits" to 2,
        "auto" to 3,
        "yolo" to 4,
    )

    private val qoderModeOrder: List<String> = listOf(
        "default", "acceptEdits", "auto", "yolo",
    )

    private val rankedModes: Map<String, Map<String, Int>> = mapOf(
        "claude-code" to mapOf(
            "plan" to 1,
            "default" to 1,
            "dontAsk" to 1,
            "acceptEdits" to 2,
            "auto" to 3,
            "bypassPermissions" to 4,
        ),
        "codex" to mapOf(
            "read-only" to 1,
            "workspace-write" to 2,
            "agent" to 3,
            "danger-full-access-ask" to 3,
            "agent-full-access" to 4,
        ),
        "deepseek" to mapOf(
            "plan" to 1,
            "read-only" to 1,
            "workspace-write" to 2,
            "danger-full-access" to 4,
        ),
        "qoder" to qoderRanks,
        "qoder-cn" to qoderRanks,
        "codebuddy" to mapOf(
            "plan" to 1,
            "default" to 1,
            "dontAsk" to 1,
            "acceptEdits" to 2,
            "auto" to 3,
            "bypassPermissions" to 4,
            "fullAccess" to 4,
        ),
        "antigravity" to mapOf(
            "default" to 1,
            "plan" to 1,
            "accept-edits" to 2,
            "auto" to 3,
            "dangerously-skip-permissions" to 4,
        ),
        "grok" to mapOf(
            "plan" to 1,
            "default" to 1,
            "auto" to 3,
            "bypassPermissions" to 4,
        ),
        "pi" to mapOf(
            "default" to 1,
            "accept-edits" to 2,
            "auto" to 3,
            "plan" to 1,
            "full-access" to 4,
        ),
        "omp" to mapOf(
            "default" to 1,
            "auto" to 3,
            "plan" to 1,
            "full-access" to 4,
        ),
        "droid" to mapOf(
            "spec" to 1,
            "normal" to 1,
            "auto-low" to 2,
            "auto-medium" to 2,
            "auto-high" to 3,
        ),
    )

    private val rankedModeOrder: Map<String, List<String>> = mapOf(
        "claude-code" to listOf("default", "acceptEdits", "plan", "auto", "bypassPermissions"),
        "codex" to listOf("read-only", "workspace-write", "agent", "agent-full-access"),
        "deepseek" to listOf("plan", "read-only", "workspace-write", "danger-full-access"),
        "qoder" to qoderModeOrder,
        "qoder-cn" to qoderModeOrder,
        "codebuddy" to listOf("default", "acceptEdits", "plan", "auto", "bypassPermissions"),
        "antigravity" to listOf("default", "accept-edits", "auto", "plan", "dangerously-skip-permissions"),
        "grok" to listOf("default", "auto", "plan", "bypassPermissions"),
        "pi" to listOf("default", "accept-edits", "auto", "plan", "full-access"),
        "omp" to listOf("default", "auto", "plan", "full-access"),
        "droid" to listOf("normal", "auto-low", "auto-medium", "spec", "auto-high"),
    )

    private val rankedFullAccessIds: Map<String, String> = mapOf(
        "claude-code" to "bypassPermissions",
        "codex" to "agent-full-access",
        "deepseek" to "danger-full-access",
        "qoder" to "yolo",
        "qoder-cn" to "yolo",
        "codebuddy" to "bypassPermissions",
        "antigravity" to "dangerously-skip-permissions",
        "grok" to "bypassPermissions",
        "pi" to "full-access",
        "omp" to "full-access",
    )

    private val modeTierAliases: Map<String, Int> = mapOf(
        "ask" to 1,
        "default" to 1,
        "read-only" to 1,
        "read_only" to 1,
        "readonly" to 1,
        "accept-edits" to 2,
        "accept_edits" to 2,
        "accept edits" to 2,
        "acceptedits" to 2,
        "workspace-write" to 2,
        "workspace_write" to 2,
        "auto" to 3,
        "agent" to 3,
        "full-access" to 4,
        "full_access" to 4,
        "full access" to 4,
        "fullaccess" to 4,
        "bypasspermissions" to 4,
        "bypass-permissions" to 4,
        "bypass_permissions" to 4,
        "always-approve" to 4,
        "always_approve" to 4,
        "agent-full-access" to 4,
        "danger-full-access" to 4,
    )

    private val harnessModeRulesSince: Map<String, String> = mapOf(
        "droid" to "0.2.19",
        "doubao" to "0.2.19",
    )

    private fun usesModeRules(harness: String, hostVersion: String?): Boolean {
        val floor = harnessModeRulesSince[harness] ?: return true
        return !isHostVersionKnownOlderThan(hostVersion, floor)
    }

    private val scopeAskingModes: Map<String, Map<String, String>> = mapOf(
        "claude-code" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "codex" to mapOf("read" to "read-only", "edit" to "workspace-write", "commands" to "workspace-write"),
        "qoder" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "qoder-cn" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "codebuddy" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "antigravity" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "grok" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "pi" to mapOf("read" to "default", "edit" to "default", "commands" to "default"),
        "omp" to mapOf("read" to "plan", "edit" to "default", "commands" to "default"),
        "deepseek" to mapOf("read" to "read-only", "edit" to "workspace-write", "commands" to "workspace-write"),
        "opencode" to mapOf("read" to "plan", "edit" to "build", "commands" to "build"),
        "zcode" to mapOf("read" to "plan", "edit" to "edit", "commands" to "build"),
        "trae" to mapOf("read" to "plan", "edit" to "default", "commands" to "default"),
        "doubao" to mapOf("read" to "plan", "edit" to "default", "commands" to "default"),
        "gitlab-duo" to mapOf("read" to "plan", "edit" to "build", "commands" to "build"),
        "cline" to mapOf("read" to "plan"),
        "fake-agent" to mapOf("read" to "ask", "edit" to "ask", "commands" to "ask"),
    )

    private val fullAccessKeywords = listOf("bypass", "full", "yolo", "danger")

    /** Strips any account suffix (e.g., `claude-code~work` -> `claude-code`). */
    fun harness(agentId: String): String =
        agentId.substringBefore('~').lowercase(Locale.ROOT)

    /** Kimi's auto also runs without confirmation. Keep yolo on the shared full access path. */
    fun isKimiAuto(agentId: String?, mode: String): Boolean =
        agentId != null && mode.equals("auto", ignoreCase = true) && harness(agentId) == "kimi"

    /** True when [mode] represents unconfirmed full access. */
    fun isFullAccess(mode: String, agentId: String? = null, name: String = ""): Boolean {
        if (isKimiAuto(agentId, mode)) return true
        val lower = "$mode $name".lowercase(Locale.ROOT)
        return fullAccessKeywords.any { lower.contains(it) }
    }

    /** Exact host full-access check matching `src/shared/agents.ts:isFullAccessMode` (no substring guesses). */
    internal fun isExactFullAccess(mode: String, agentId: String? = null): Boolean {
        if (agentId != null && mode == "auto" && harness(agentId) == "kimi") return true
        return mode in fullAccessModes
    }

    private fun isUnrestrictedSandbox(mode: String): Boolean = mode in unrestrictedSandboxModes

    private fun isUnrankedFullAccess(mode: String, agentId: String?): Boolean {
        val lower = mode.trim().lowercase(Locale.ROOT)
        return isExactFullAccess(lower, agentId) || lower in unrankedFullAccessAliases
    }

    private fun isSafeUnranked(mode: String): Boolean =
        mode.trim().lowercase(Locale.ROOT) in safeUnrankedModes

    private fun widestAllowedRankedMode(
        harness: String,
        ceiling: Int,
        allowFullAccess: Boolean,
        choices: Set<String>?,
    ): String? {
        val ordered = rankedModeOrder[harness] ?: return null
        val ranks = rankedModes[harness] ?: return null
        var best: String? = null
        for (mode in ordered) {
            if (mode == "plan" || (harness == "droid" && mode == "spec")) continue
            val rank = ranks[mode] ?: continue
            if (rank > ceiling) continue
            if (!allowFullAccess && rank == 4) continue
            if (choices != null && mode !in choices) continue
            best = mode
        }
        return best
    }

    /** Normalizes cross-harness aliases on ranked harnesses to the harness's native mode ID. */
    fun normalizeModeAlias(harness: String, value: String): String {
        val trimmed = value.trim()
        val ranks = rankedModes[harness] ?: return trimmed
        if (trimmed in ranks) return trimmed
        val tier = modeTierAliases[trimmed.lowercase(Locale.ROOT)] ?: return trimmed
        if (tier == 4) return rankedFullAccessIds[harness] ?: trimmed
        return widestAllowedRankedMode(harness, tier, allowFullAccess = false, choices = null) ?: trimmed
    }

    fun normalizedPick(agentId: String, mode: String, hostVersion: String?): String {
        val id = harness(agentId)
        return if (usesModeRules(id, hostVersion)) normalizeModeAlias(id, mode) else mode.trim()
    }

    /** Returns true when native permission [mode] is within [ceiling], matching `botModeAllowedByCeiling`. */
    fun isAllowed(agentId: String, mode: String, ceiling: BotGrantLevel, hostVersion: String? = null): Boolean {
        if (ceiling == BotGrantLevel.FULL) return true
        val harnessId = harness(agentId)
        if (harnessId == "kimi") {
            if (isUnrankedFullAccess(mode, agentId)) return false
            return isSafeUnranked(mode)
        }
        if (isExactFullAccess(mode, agentId) || isUnrestrictedSandbox(mode)) return false
        val unrankedAllowed = ceiling != BotGrantLevel.READ ||
            mode == "plan" || mode == "read-only" || mode == "ask" || mode == "default"
        val table = rankedModes[harnessId]
        if (table != null && usesModeRules(harnessId, hostVersion)) {
            val maxRank = when (ceiling) {
                BotGrantLevel.READ -> 1
                BotGrantLevel.WRITE -> 2
                BotGrantLevel.COMMANDS -> 3
                BotGrantLevel.FULL -> 4
            }
            val rank = table[mode]
            return if (rank != null) rank <= maxRank else ceiling != BotGrantLevel.READ
        }
        return unrankedAllowed
    }

    /**
     * True when a manually picked permission mode [picked] is not broader than the computer's default
     * [given] mode; ties or incomparable ranks return true, while full access (rank 4) over any
     * non-rank-4 default (including unknown) returns false.
     */
    fun isNotBroader(
        agentId: String,
        picked: String,
        given: String?,
        hostVersion: String? = null,
    ): Boolean {
        if (given != null && picked == given) return true
        val harnessId = harness(agentId)
        val table = if (usesModeRules(harnessId, hostVersion)) rankedModes[harnessId] else null
        fun rank(mode: String): Int? = when {
            table != null -> table[mode] ?: if (isExactFullAccess(mode, agentId)) 4 else null
            isUnrankedFullAccess(mode, agentId) -> 4
            isSafeUnranked(mode) -> 1
            else -> null
        }
        val pickedRank = rank(picked)
        val givenRank = given?.let(::rank)
        if (pickedRank == 4 && givenRank != 4) return false
        if (pickedRank == null || givenRank == null) return true
        return pickedRank <= givenRank
    }

    /**
     * Picks the host-consistent fallback native permission mode for an unstarted Bot chat at [level],
     * matching Step 3 of `src/shared/bots.ts:resolveBotEmptyPermissionMode`.
     */
    fun defaultMode(
        choices: List<ConfigOption.Choice>,
        level: BotGrantLevel,
        agentId: String = "",
        hostVersion: String? = null,
    ): String? {
        val harnessId = harness(agentId)
        if (harnessId == "kimi") return null
        val choiceSet = choices.mapTo(HashSet()) { it.value }
        val usesRules = usesModeRules(harnessId, hostVersion)
        val ranked = usesRules && harnessId in rankedModes
        val offersFullAccess = choices.any { isExactFullAccess(it.value, agentId) }
        fun firstMatching(predicate: (String) -> Boolean): String? =
            choices.firstOrNull { predicate(it.value) }?.value

        if (level == BotGrantLevel.FULL) {
            val full = firstMatching { isExactFullAccess(it, agentId) }
            if (full != null) return full
            if (ranked) {
                val clamped = widestAllowedRankedMode(harnessId, 4, allowFullAccess = false, choices = choiceSet)
                if (clamped != null && clamped in choiceSet) return clamped
            }
            return null
        }

        val scopeKey = when (level) {
            BotGrantLevel.READ -> "read"
            BotGrantLevel.WRITE -> "edit"
            BotGrantLevel.COMMANDS -> "commands"
            BotGrantLevel.FULL -> "commands"
        }
        if (harnessId in botGatedHarnesses) {
            val asking = scopeAskingModes[harnessId]?.get(scopeKey)
            return if (asking != null && asking in choiceSet) asking else null
        }

        if (ranked) {
            val rank = when (level) {
                BotGrantLevel.READ -> 1
                BotGrantLevel.WRITE -> 2
                BotGrantLevel.COMMANDS -> 3
                BotGrantLevel.FULL -> 4
            }
            val mapped = widestAllowedRankedMode(harnessId, rank, allowFullAccess = offersFullAccess, choices = choiceSet)
            return if (mapped != null && mapped in choiceSet) mapped else null
        }

        val asking = if (usesRules) scopeAskingModes[harnessId]?.get(scopeKey) else null
        if (asking != null && asking in choiceSet) return asking

        return when (level) {
            BotGrantLevel.COMMANDS -> firstMatching {
                it == "auto" || it == "agent" || it == "workspace-write" || it == "build"
            }
            BotGrantLevel.WRITE -> firstMatching {
                it == "accept-edits" || it == "acceptEdits" || it == "workspace-write" || it == "edit" || it == "build"
            }
            BotGrantLevel.READ -> firstMatching {
                it == "default" || it == "read-only" || it == "ask" || it == "plan"
            }
            BotGrantLevel.FULL -> null
        }
    }

    /**
     * Whether a Bot chat inherits the selected agent's configured default [AgentOptions.startMode].
     * Applies only to personal chats (not channel DMs or outside groups) when neither the chat nor
     * the Bot pins an explicit permission level.
     */
    fun shouldInheritAgentStartMode(bot: BotView, chat: BotChat?): Boolean {
        if (chat != null && (chat.kind == BotChatKind.CHANNEL || chat.isOutsideGroup)) return false
        return chat?.level == null && bot.chatLevel == null
    }

    /**
     * Resolves the displayed permission mode value before a Bot chat's first message, matching
     * `src/shared/bots.ts:resolveBotEmptyPermissionMode`.
     */
    fun resolveEmptyMode(
        agentId: String,
        bot: BotView,
        chat: BotChat?,
        choices: List<ConfigOption.Choice>,
        explicitMode: String?,
        agentStartMode: String?,
        fallbackValue: String?,
        hostVersion: String? = null,
    ): String? {
        val harnessId = harness(agentId)
        val ranked = usesModeRules(harnessId, hostVersion) && harnessId in rankedModes
        val outside = chat?.isOutsideGroup == true
        val ceiling = bot.chatCeiling(chat)
        val choiceSet = choices.mapTo(HashSet()) { it.value }
        val offersFullAccess = choices.any { isExactFullAccess(it.value, agentId) }

        // 1. Explicit composer pick (outside groups remain capped at their entry ceiling).
        val trimmedExplicit = explicitMode?.trim().orEmpty()
        if (trimmedExplicit.isNotEmpty()) {
            val normalized = normalizedPick(agentId, trimmedExplicit, hostVersion)
            if (normalized in choiceSet && (!outside || isAllowed(agentId, normalized, ceiling, hostVersion))) {
                return normalized
            }
        }

        // 2. Personal chat with no pinned Bot/chat level inherits the selected agent's startMode.
        if (shouldInheritAgentStartMode(bot, chat)) {
            val trimmedStart = agentStartMode?.trim().orEmpty()
            if (trimmedStart.isNotEmpty()) {
                val normalized = if (ranked) normalizeModeAlias(harnessId, trimmedStart) else trimmedStart
                if (normalized in choiceSet) {
                    return normalized
                }
                if (ranked && isExactFullAccess(normalized, agentId) && !offersFullAccess) {
                    val clamped = widestAllowedRankedMode(harnessId, 4, allowFullAccess = false, choices = choiceSet)
                    if (clamped != null && clamped in choiceSet) return clamped
                }
            }
        }

        // 3. Kimi preserves the host-reported value until the user explicitly picks one.
        if (harnessId == "kimi") {
            return fallbackValue
        }

        // 4. Fall back to chat level -> Bot level -> commands, capped at entry ceiling.
        return defaultMode(choices, bot.effectiveChatLevel(chat), agentId, hostVersion) ?: fallbackValue
    }

    /**
     * True when following the agent's default permission mode runs with (or could run with) Full access.
     * Unlisted and unrecognized defaults are treated conservatively as possibly Full access.
     */
    fun isAgentDefaultFullAccess(agentId: String, agentOptions: AgentOptions?): Boolean {
        val entry = agentOptions ?: return false
        val harnessId = harness(agentId)
        val ranked = harnessId in rankedModes
        val modeOption = entry.config.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
        val choices = modeOption?.choices.orEmpty()
        val choiceSet = choices.mapTo(HashSet()) { it.value }
        val offersFullAccess = choices.any { isExactFullAccess(it.value, agentId) }
        val fallback = (modeOption?.value as? ConfigValue.Text)?.value?.trim().orEmpty()

        fun isDangerousMode(value: String): Boolean =
            isExactFullAccess(value, agentId) ||
                isUnrestrictedSandbox(value) ||
                (!ranked && isUnrankedFullAccess(value, agentId))

        val trimmedStart = entry.startMode?.trim().orEmpty()
        if (trimmedStart.isNotEmpty()) {
            val normalized = if (ranked) normalizeModeAlias(harnessId, trimmedStart) else trimmedStart
            if (normalized in choiceSet) {
                return isDangerousMode(normalized)
            }
            val rank = rankedModes[harnessId]?.get(normalized)
            if (ranked && rank != null) {
                if (choices.isEmpty()) return isDangerousMode(normalized)
                if (isExactFullAccess(normalized, agentId) && !offersFullAccess) return false
                if (isDangerousMode(normalized)) return true
                if (rank < 4) {
                    val resolved = defaultMode(choices, BotGrantLevel.COMMANDS, agentId) ?: fallback
                    return resolved.isNotEmpty() && isDangerousMode(resolved)
                }
            }
            return true
        }

        if (fallback.isEmpty()) return false
        if (harnessId == "kimi") {
            return if (fallback in choiceSet) isExactFullAccess(fallback, agentId) else !isSafeUnranked(fallback)
        }
        val resolved = defaultMode(choices, BotGrantLevel.COMMANDS, agentId) ?: fallback
        if (resolved.isEmpty()) return false
        if (resolved in choiceSet) return isDangerousMode(resolved)
        val resolvedRank = rankedModes[harnessId]?.get(resolved)
        if (ranked && resolvedRank != null) {
            return resolvedRank == 4 || isUnrestrictedSandbox(resolved)
        }
        return !isSafeUnranked(resolved)
    }

    /** Action taken when choosing a Bot's chat level in settings (`null` = Follow agent default). */
    fun chatLevelSelectionAction(
        current: BotGrantLevel?,
        target: BotGrantLevel?,
        agentId: String,
        agentOptions: AgentOptions?,
    ): BotChatLevelSelectionAction {
        if (target == current) return BotChatLevelSelectionAction.Ignore
        if (target == null) {
            if (agentOptions == null) return BotChatLevelSelectionAction.Ignore
            val changes = BotChanges(clearChatLevel = true)
            return if (current != BotGrantLevel.FULL && isAgentDefaultFullAccess(agentId, agentOptions)) {
                BotChatLevelSelectionAction.ConfirmFullAccess(changes)
            } else {
                BotChatLevelSelectionAction.Apply(changes)
            }
        }
        val changes = BotChanges(chatLevel = target)
        return if (target == BotGrantLevel.FULL) {
            BotChatLevelSelectionAction.ConfirmFullAccess(changes)
        } else {
            BotChatLevelSelectionAction.Apply(changes)
        }
    }
}

/** Decision for a chat-level selection in Bot settings. */
sealed interface BotChatLevelSelectionAction {
    data object Ignore : BotChatLevelSelectionAction
    data class Apply(val changes: BotChanges) : BotChatLevelSelectionAction
    data class ConfirmFullAccess(val changes: BotChanges) : BotChatLevelSelectionAction
}

/** Result returned by `bots.newChat`. */
@Serializable
data class BotNewChatResult(
    val chatId: String,
    val bot: BotView,
)

// ----------------------------------------------------------------------------
// Collaboration, notifications, provenance, handoffs, grant asks, paused calls
// ----------------------------------------------------------------------------

/** Notification toggles for a Bot. */
@Serializable
data class BotNotify(
    val waiting: Boolean = true,
    val done: Boolean = true,
    val failed: Boolean = true,
) {
    companion object {
        val STANDARD: BotNotify = BotNotify()
    }
}

/** Collaboration and privacy settings for a Bot. */
@Serializable
data class BotCollab(
    val acceptHandoffs: Boolean = true,
    @SerialName("private")
    val isPrivate: Boolean = false,
    val exceptions: List<String> = emptyList(),
) {
    companion object {
        val STANDARD: BotCollab = BotCollab()
    }
}

/** Provenance record describing how a Bot was created (user, another Bot, or a regular session). */
@Serializable
data class BotCreatedBy(
    val kind: Kind = Kind.USER,
    val at: Double = 0.0,
    val botId: String? = null,
    val botName: String? = null,
    val sessionId: String? = null,
    val sessionTitle: String? = null,
    val request: String? = null,
) {
    @Serializable(with = BotCreatedByKindSerializer::class)
    enum class Kind(val rawValue: String) {
        USER("user"),
        BOT("bot"),
        SESSION("session");

        companion object {
            fun fromRaw(raw: String?): Kind =
                entries.firstOrNull { it.rawValue == raw } ?: USER
        }
    }
}

private object BotCreatedByKindSerializer : KSerializer<BotCreatedBy.Kind> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotCreatedByKind", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotCreatedBy.Kind) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotCreatedBy.Kind =
        BotCreatedBy.Kind.fromRaw(decoder.decodeString())
}

/** Proposer metadata carried on a `bot_change` confirmation card, including widened grant indices. */
@Serializable
data class BotProposerInfo(
    val botId: String? = null,
    val botName: String? = null,
    val avatar: BotAvatar? = null,
    val widerGrantIndices: List<Int>? = null,
    val createdBy: BotCreatedBy? = null,
)

/** Lifecycle status of an inter-Bot handoff ticket. */
@Serializable(with = BotHandoffStatusSerializerV2::class)
enum class BotHandoffStatus(val rawValue: String) {
    RUNNING("running"),
    COMPLETED("completed"),
    FAILED("failed");

    companion object {
        fun fromRaw(raw: String?): BotHandoffStatus =
            entries.firstOrNull { it.rawValue == raw } ?: RUNNING
    }
}

private object BotHandoffStatusSerializerV2 : KSerializer<BotHandoffStatus> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotHandoffStatusV2", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotHandoffStatus) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotHandoffStatus =
        BotHandoffStatus.fromRaw(decoder.decodeString())
}

/** Inter-Bot handoff summary shown in task lists and collaboration settings. */
@Serializable
data class BotHandoffView(
    val id: String,
    val fromBotId: String? = null,
    val toBotId: String = "",
    val fromSessionId: String = "",
    val title: String = "",
    val chain: List<String> = emptyList(),
    val status: BotHandoffStatus = BotHandoffStatus.RUNNING,
    val createdAt: Double = 0.0,
    val endedAt: Double? = null,
    val summary: String? = null,
    val error: String? = null,
    val reassignedTo: BotReassignRef? = null,
    val reassignedFrom: BotReassignRef? = null,
    @Serializable(with = TolerantBotDeliverableListSerializer::class)
    val deliverables: List<BotDeliverable>? = null,
    val routingReason: String? = null,
    val targetHostId: String? = null,
    val targetHostName: String? = null,
    val projectPath: String? = null,
    val projectName: String? = null,
    val workspace: Boolean? = null,
    val originalPromptUnavailable: Boolean? = null,
    val workedMs: Double? = null,
    val replyDraft: String? = null,
    val replyTo: String? = null,
)

/** Summary of an in-session resource or SSH grant ask awaiting owner approval. */
@Serializable
data class BotGrantAsk(
    val sessionId: String,
    val entryId: String,
    val projectName: String? = null,
    val hostName: String = "",
    val level: BotGrantLevel = BotGrantLevel.READ,
    val expiresAt: Double = 0.0,
    val registerProjectOnly: Boolean = false,
    val ssh: SshAsk? = null,
) {
    @Serializable
    data class SshAsk(
        val alias: String,
        val level: BotSshGrantLevel = BotSshGrantLevel.READ,
    )

    val id: String get() = "$sessionId:$entryId"
}

/** Summary of a queued external group reply awaiting owner review. */
@Serializable
data class BotChannelReplyWait(
    val id: String,
    val chatId: String,
    val sessionId: String,
    val entryId: String,
    val channelKey: String,
    val chatTitle: String = "",
    val createdAt: Double = 0.0,
)

/** Incoming external channel or webhook call held while a Bot is paused. */
@Serializable
data class BotPausedCall(
    val id: String,
    val at: Double = 0.0,
    val source: Source = Source.CHANNEL,
    val channelKey: String? = null,
    val title: String = "",
    val chatTitle: String? = null,
    val text: String = "",
) {
    @Serializable(with = BotPausedCallSourceSerializer::class)
    enum class Source(val rawValue: String) {
        CHANNEL("channel"),
        WEBHOOK("webhook");

        companion object {
            fun fromRaw(raw: String?): Source =
                entries.firstOrNull { it.rawValue == raw } ?: CHANNEL
        }
    }
}

private object BotPausedCallSourceSerializer : KSerializer<BotPausedCall.Source> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotPausedCallSource", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotPausedCall.Source) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotPausedCall.Source =
        BotPausedCall.Source.fromRaw(decoder.decodeString())
}

// ----------------------------------------------------------------------------
// Code delivery (3-state pipeline: auto-progress, 3-way choice, unfinished)
// ----------------------------------------------------------------------------

/** Delivery pipeline step declared by ROLE.md delivery rules. */
@Serializable(with = BotDeliveryStepKindSerializer::class)
enum class BotDeliveryStepKind(val rawValue: String) {
    PUSH("push"),
    PR("pr"),
    CI("ci"),
    MERGE("merge"),
    CLEANUP("cleanup");

    companion object {
        fun fromRaw(raw: String?): BotDeliveryStepKind =
            entries.firstOrNull { it.rawValue == raw } ?: PUSH
    }
}

private object BotDeliveryStepKindSerializer : KSerializer<BotDeliveryStepKind> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotDeliveryStepKind", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotDeliveryStepKind) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotDeliveryStepKind =
        BotDeliveryStepKind.fromRaw(decoder.decodeString())
}

/** Execution state of a single code delivery step. */
@Serializable(with = BotDeliveryStepStateSerializer::class)
enum class BotDeliveryStepState(val rawValue: String) {
    TODO("todo"),
    RUNNING("running"),
    DONE("done"),
    FAILED("failed");

    companion object {
        fun fromRaw(raw: String?): BotDeliveryStepState =
            entries.firstOrNull { it.rawValue == raw } ?: TODO
    }
}

private object BotDeliveryStepStateSerializer : KSerializer<BotDeliveryStepState> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotDeliveryStepState", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotDeliveryStepState) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotDeliveryStepState =
        BotDeliveryStepState.fromRaw(decoder.decodeString())
}

/** Progress detail for a single code delivery step. */
@Serializable
data class BotDeliveryStep(
    val kind: BotDeliveryStepKind,
    val state: BotDeliveryStepState,
    val pr: Int? = null,
    val passed: Int? = null,
    val total: Int? = null,
    val into: String? = null,
)

/** Result of a pre-delivery self-check (e.g., typecheck or unit tests). */
@Serializable
data class BotDeliveryCheck(
    val name: String,
    val ok: Boolean,
    val count: Int? = null,
)

/** Owner choice when ROLE.md does not declare an automatic delivery rule. */
@Serializable(with = BotDeliveryChoiceSerializer::class)
enum class BotDeliveryChoice(val rawValue: String) {
    DISCARD("discard"),
    PUSH_PR("push_pr"),
    MERGE("merge");

    companion object {
        fun fromRaw(raw: String?): BotDeliveryChoice =
            entries.firstOrNull { it.rawValue == raw } ?: PUSH_PR
    }
}

private object BotDeliveryChoiceSerializer : KSerializer<BotDeliveryChoice> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotDeliveryChoice", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotDeliveryChoice) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotDeliveryChoice =
        BotDeliveryChoice.fromRaw(decoder.decodeString())
}

/** Action sent via `bots.deliveryAction` from a delivery card. */
@Serializable(with = BotDeliveryActionSerializer::class)
enum class BotDeliveryAction(val rawValue: String) {
    DISCARD("discard"),
    PUSH_PR("push_pr"),
    MERGE("merge"),
    HOLD("hold"),
    CONTINUE("continue");

    companion object {
        fun fromRaw(raw: String?): BotDeliveryAction? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

private object BotDeliveryActionSerializer : KSerializer<BotDeliveryAction> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotDeliveryAction", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotDeliveryAction) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotDeliveryAction =
        BotDeliveryAction.fromRaw(decoder.decodeString()) ?: BotDeliveryAction.PUSH_PR
}

/** The step of a delivery that failed or stopped short of finishing. */
data class BotDeliveryStuck(
    val step: BotDeliveryStep,
    val failed: Boolean,
)

/** Code delivery state reported by a work session back to its Bot chat. */
@Serializable
data class BotDelivery(
    val summary: String = "",
    val checks: List<BotDeliveryCheck> = emptyList(),
    val checksMs: Double? = null,
    val rule: String? = null,
    val steps: List<BotDeliveryStep> = emptyList(),
    val base: String? = null,
    val added: Int? = null,
    val removed: Int? = null,
    val files: Int? = null,
    val held: Boolean? = null,
    val choice: BotDeliveryChoice? = null,
    val cleanedAt: Double? = null,
    val empty: Boolean? = null,
    val stoppedAt: Double? = null,
    /** When a stuck rule-based delivery is being triaged by the Bot's owning chat via its work report. */
    val triaging: Boolean? = null,
    /** The work was resumed. Transitional hosts also set this alongside passedInChat. */
    val passedAt: Double? = null,
    val reportedAt: Double = 0.0,
    val passedInChat: Boolean? = null,
) {
    /** True once the `merge` step has completed, even if worktree cleanup is still deferred. */
    val isMerged: Boolean
        get() = steps.any { it.kind == BotDeliveryStepKind.MERGE && it.state == BotDeliveryStepState.DONE }

    /** Pull request number opened by this delivery, from its `pr` step. */
    val prNumber: Int?
        get() = steps.firstOrNull { it.kind == BotDeliveryStepKind.PR }?.pr

    /** True when it records any delivery step: push, pull request, checks or merge. */
    val hasSteps: Boolean
        get() = steps.any { it.kind != BotDeliveryStepKind.CLEANUP }

    /** True once a pull request has already been opened (completed `pr` step or recorded PR number). */
    val hasPr: Boolean
        get() = steps.any { it.kind == BotDeliveryStepKind.PR && (it.state == BotDeliveryStepState.DONE || it.pr != null) }

    /** A recorded PR can be closed. The host checks whether it can reuse one when asked to push. */
    val canPushPr: Boolean
        get() = waits || canActAfterChat

    /** Only deliveries still seeking attention can add a reminder or show a hold control. */
    private val isOpen: Boolean
        get() = empty != true && choice != BotDeliveryChoice.DISCARD && cleanedAt == null &&
            passedAt == null && passedInChat != true && triaging != true && !isMerged

    /** The delivery is no longer waiting for the user. */
    val isPassed: Boolean
        get() = (passedAt != null || passedInChat == true) && choice != BotDeliveryChoice.DISCARD &&
            cleanedAt == null && !isMerged

    /** A stopped turn can still have a step last reported as running. */
    val canActAfterChat: Boolean
        get() = isPassed && passedInChat == true && empty != true && triaging != true &&
            (stoppedAt != null || steps.none { it.state == BotDeliveryStepState.RUNNING })

    /**
     * First non-cleanup step that failed, or (once `stoppedAt` is set) remains unfinished while
     * not intentionally held at `merge`. Matches desktop `botDeliveryStuck`.
     */
    val stuck: BotDeliveryStuck?
        get() {
            if (!isOpen) return null
            val nonCleanup = steps.filter { it.kind != BotDeliveryStepKind.CLEANUP }
            val failed = nonCleanup.firstOrNull { it.state == BotDeliveryStepState.FAILED }
            if (failed != null) return BotDeliveryStuck(step = failed, failed = true)
            if (stoppedAt == null) return null
            val left = nonCleanup.firstOrNull {
                it.state != BotDeliveryStepState.DONE && !(held == true && it.kind == BotDeliveryStepKind.MERGE)
            }
            return left?.let { BotDeliveryStuck(step = it, failed = false) }
        }

    /** True when the work turn stopped or failed on a non-cleanup step still needing action. */
    val isUnfinished: Boolean
        get() = stuck != null

    /** True when no step delivers the change by itself and the user has not picked what happens to it. */
    val awaitsChoice: Boolean
        get() = isOpen && choice == null && !hasSteps

    /**
     * Whether it waits for the user, matching desktop `botDeliveryWaits`. Its card in the thread, the
     * Bot's page and the timeline all go by this.
     */
    val waits: Boolean
        get() = awaitsChoice || isUnfinished

    /** True while the delivery waits for the user, by the computer's own rule (`botDeliveryWaits`). */
    val waitsForUser: Boolean
        get() = waits

    /** True while the user holds it before its merge. */
    val isHeld: Boolean
        get() = isOpen && held == true

    /**
     * Whether this delivery is waiting on a user decision (`Merge` / `Push & open PR` / `Discard` / `Continue`),
     * matching desktop `isBotDeliveryPendingDecision`.
     */
    val isPendingDecision: Boolean
        get() = isHeld || waits

    /** True while an automatic delivery rule is progressing and can still be held. */
    val canHold: Boolean
        get() = isOpen &&
            rule != null &&
            held != true &&
            stoppedAt == null &&
            steps.any { it.state == BotDeliveryStepState.TODO || it.state == BotDeliveryStepState.RUNNING }
}

// ----------------------------------------------------------------------------
// 1:1 external channels and group moderation
// ----------------------------------------------------------------------------

/** Operating mode of an installed external channel plugin. */
@Serializable(with = BotChannelModeSerializer::class)
enum class BotChannelMode(val rawValue: String) {
    CONNECTIONS("connections"),
    SHARED("shared"),
    LEGACY("legacy");

    companion object {
        fun fromRaw(raw: String?): BotChannelMode =
            entries.firstOrNull { it.rawValue == raw } ?: SHARED
    }
}

private object BotChannelModeSerializer : KSerializer<BotChannelMode> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotChannelMode", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotChannelMode) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotChannelMode =
        BotChannelMode.fromRaw(decoder.decodeString())
}

/** Scope of owner pairing identity on a 1:1 channel plugin. */
@Serializable(with = BotChannelOwnerIdentitySerializer::class)
enum class BotChannelOwnerIdentity(val rawValue: String) {
    PLATFORM("platform"),
    CONNECTION("connection");

    companion object {
        fun fromRaw(raw: String?): BotChannelOwnerIdentity =
            entries.firstOrNull { it.rawValue == raw } ?: CONNECTION
    }
}

private object BotChannelOwnerIdentitySerializer : KSerializer<BotChannelOwnerIdentity> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotChannelOwnerIdentity", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotChannelOwnerIdentity) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotChannelOwnerIdentity =
        BotChannelOwnerIdentity.fromRaw(decoder.decodeString())
}

/** Target project bound to an external channel or webhook (`hostId == null` targets the Home Host). */
@Serializable(with = BotChannelProjectSerializer::class)
data class BotChannelProject(
    val hostId: String? = null,
    val path: String,
    val name: String,
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
        put("path", path)
        put("name", name)
    }
}

private object BotChannelProjectSerializer : KSerializer<BotChannelProject> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotChannelProject")

    override fun serialize(encoder: Encoder, value: BotChannelProject) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotChannelProject supports JSON encoding only")
        jsonEncoder.encodeJsonElement(value.toJsonObject())
    }

    override fun deserialize(decoder: Decoder): BotChannelProject {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotChannelProject supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("BotChannelProject must be a JSON object")
        return BotChannelProject(
            hostId = obj.str("hostId"),
            path = obj.str("path") ?: "",
            name = obj.str("name") ?: "",
        )
    }
}

/** Platform identity of a Bot's 1:1 external channel connection (e.g., `@dev_kettu_bot`). */
@Serializable
data class BotChannelIdentity(
    val id: String,
    val label: String,
)

/** Paired owner record on a channel connection. */
@Serializable
data class BotChannelOwner(
    val id: String,
    val label: String,
    val pairedAt: Double = 0.0,
)

/** Admission state of an external group chat that has mentioned a Bot. */
@Serializable(with = BotChannelGroupStateSerializer::class)
enum class BotChannelGroupState(val rawValue: String) {
    JOINED("joined"),
    DECLINED("declined"),
    ASKING("asking");

    companion object {
        fun fromRaw(raw: String?): BotChannelGroupState =
            entries.firstOrNull { it.rawValue == raw } ?: ASKING
    }
}

private object BotChannelGroupStateSerializer : KSerializer<BotChannelGroupState> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotChannelGroupState", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotChannelGroupState) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotChannelGroupState =
        BotChannelGroupState.fromRaw(decoder.decodeString())
}

/** Single external group chat tracked for moderation under a 1:1 channel connection. */
@Serializable
data class BotChannelGroupView(
    val chatId: String,
    val title: String,
    val state: BotChannelGroupState,
    val at: Double = 0.0,
    val lastAt: Double? = null,
    val ask: Ask? = null,
) {
    @Serializable
    data class Ask(
        val senderLabel: String,
        val text: String,
        val at: Double,
    )

    val id: String get() = chatId
}

/** Credential form specification declared by a 1:1 channel plugin manifest. */
@Serializable
data class BotChannelConnectionSpec(
    val noun: Map<String, String>? = null,
    val help: Map<String, String>? = null,
    val fields: List<PluginSetting> = emptyList(),
    val ownerIdentity: BotChannelOwnerIdentity = BotChannelOwnerIdentity.CONNECTION,
) {
    fun shownNoun(locale: String): String? {
        val map = noun?.takeIf { it.isNotEmpty() } ?: return null
        return PluginText.pick(map, "", locale).takeIf { it.isNotEmpty() }
    }

    fun shownHelp(locale: String): String? {
        val map = help?.takeIf { it.isNotEmpty() } ?: return null
        return PluginText.pick(map, "", locale).takeIf { it.isNotEmpty() }
    }

    /**
     * What each field of the form starts at: the value the connection keeps, else the plugin's own
     * default. A secret starts empty, and a kept choice the
     * plugin no longer offers falls back to the default.
     */
    fun startingValues(existing: BotChannelConnectionView?): Map<String, String> = fields.associate { field ->
        val start = if (field.isSecret) {
            null
        } else {
            existing?.fields?.get(field.key)?.takeIf(field::offers)
                ?: (field.defaultValue as? PluginSettingValue.TextVal)?.value
        }
        field.key to start.orEmpty()
    }
}

/** Live snapshot of one Bot's dedicated 1:1 connection on an external channel (never contains secrets). */
@Serializable
data class BotChannelConnectionView(
    val id: String,
    val botId: String,
    val identity: BotChannelIdentity? = null,
    val fields: Map<String, String> = emptyMap(),
    val set: List<String> = emptyList(),
    val active: Boolean = false,
    val state: BotChannelConnectionState = BotChannelConnectionState.OFF,
    val detail: String? = null,
    val conflict: Boolean = false,
    val connectedAt: Double? = null,
    val owners: List<BotChannelOwner> = emptyList(),
    val pairingCode: BotPairingCode? = null,
    val groups: List<BotChannelGroupView>? = null,
)

// ----------------------------------------------------------------------------
// Webhooks
// ----------------------------------------------------------------------------

/** Maximum length for a custom webhook static-token HTTP header name (matching Desktop). */
const val BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS: Int = 64

/** Valid HTTP header name for a custom static-token header (RFC 9110 token subset, matching Desktop). */
val BOT_WEBHOOK_AUTH_HEADER_REGEX: Regex = Regex("^[A-Za-z0-9-]+$")

/** Lower-cased valid custom auth header name, or null when empty or invalid. */
fun cleanBotWebhookAuthHeader(value: String?): String? {
    val trimmed = value?.trim()?.lowercase(Locale.ROOT) ?: return null
    if (trimmed.isEmpty() || trimmed.length > BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS) return null
    return if (BOT_WEBHOOK_AUTH_HEADER_REGEX.matches(trimmed)) trimmed else null
}

/** True when [raw] is either blank (use built-in headers) or a valid custom webhook auth header name. */
fun isValidBotWebhookAuthHeaderInput(raw: String): Boolean {
    val trimmed = raw.trim()
    return trimmed.isEmpty() || cleanBotWebhookAuthHeader(trimmed) != null
}

/** How a webhook entry verifies incoming HTTP calls (defaults to [SIGNATURE] on older hosts). */
@Serializable(with = BotWebhookAuthModeSerializer::class)
enum class BotWebhookAuthMode(val rawValue: String) {
    SIGNATURE("signature"),
    TOKEN("token"),
    NONE("none");

    companion object {
        fun fromRaw(raw: String?): BotWebhookAuthMode =
            entries.firstOrNull { it.rawValue == raw } ?: SIGNATURE
    }
}

private object BotWebhookAuthModeSerializer : KSerializer<BotWebhookAuthMode> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotWebhookAuthMode", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotWebhookAuthMode) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotWebhookAuthMode =
        BotWebhookAuthMode.fromRaw(decoder.decodeString())
}

/** Single Webhook entry configured on a Bot (signing secret stays in host keychain and is never sent). */
@Serializable(with = BotWebhookSerializer::class)
class BotWebhook(
    val id: String,
    val name: String = "",
    val instruction: String = "",
    maxLevel: BotGrantLevel = BotGrantLevel.READ,
    val callbackUrl: String? = null,
    val enabled: Boolean = true,
    val authMode: BotWebhookAuthMode = BotWebhookAuthMode.SIGNATURE,
    val authHeader: String? = null,
    val project: BotChannelProject? = null,
    val createdAt: Double = 0.0,
    val secretAt: Double = createdAt,
) {
    /** 该 Webhook 允许运行的最高权限级别，可由用户放开至 [BotGrantLevel.FULL]。 */
    val maxLevel: BotGrantLevel = maxLevel

    fun copy(
        id: String = this.id,
        name: String = this.name,
        instruction: String = this.instruction,
        maxLevel: BotGrantLevel = this.maxLevel,
        callbackUrl: String? = this.callbackUrl,
        enabled: Boolean = this.enabled,
        authMode: BotWebhookAuthMode = this.authMode,
        authHeader: String? = this.authHeader,
        project: BotChannelProject? = this.project,
        createdAt: Double = this.createdAt,
        secretAt: Double = this.secretAt,
    ): BotWebhook = BotWebhook(
        id = id,
        name = name,
        instruction = instruction,
        maxLevel = maxLevel,
        callbackUrl = callbackUrl,
        enabled = enabled,
        authMode = authMode,
        authHeader = authHeader,
        project = project,
        createdAt = createdAt,
        secretAt = secretAt,
    )

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is BotWebhook) return false
        return id == other.id &&
            name == other.name &&
            instruction == other.instruction &&
            maxLevel == other.maxLevel &&
            callbackUrl == other.callbackUrl &&
            enabled == other.enabled &&
            authMode == other.authMode &&
            authHeader == other.authHeader &&
            project == other.project &&
            createdAt == other.createdAt &&
            secretAt == other.secretAt
    }

    override fun hashCode(): Int {
        var result = id.hashCode()
        result = 31 * result + name.hashCode()
        result = 31 * result + instruction.hashCode()
        result = 31 * result + maxLevel.hashCode()
        result = 31 * result + (callbackUrl?.hashCode() ?: 0)
        result = 31 * result + enabled.hashCode()
        result = 31 * result + authMode.hashCode()
        result = 31 * result + (authHeader?.hashCode() ?: 0)
        result = 31 * result + (project?.hashCode() ?: 0)
        result = 31 * result + createdAt.hashCode()
        result = 31 * result + secretAt.hashCode()
        return result
    }

    override fun toString(): String =
        "BotWebhook(id=$id, name=$name, instruction=$instruction, maxLevel=$maxLevel, " +
            "callbackUrl=$callbackUrl, enabled=$enabled, authMode=$authMode, authHeader=$authHeader, " +
            "project=$project, createdAt=$createdAt, secretAt=$secretAt)"
}

private object BotWebhookSerializer : KSerializer<BotWebhook> {
    @Serializable
    private data class Surrogate(
        val id: String,
        val name: String = "",
        val instruction: String = "",
        val maxLevel: BotGrantLevel = BotGrantLevel.READ,
        val callbackUrl: String? = null,
        val enabled: Boolean = true,
        val authMode: BotWebhookAuthMode = BotWebhookAuthMode.SIGNATURE,
        val authHeader: String? = null,
        val project: BotChannelProject? = null,
        val createdAt: Double = 0.0,
        val secretAt: Double? = null,
    )

    override val descriptor: SerialDescriptor = Surrogate.serializer().descriptor

    override fun serialize(encoder: Encoder, value: BotWebhook) {
        Surrogate.serializer().serialize(
            encoder,
            Surrogate(
                id = value.id,
                name = value.name,
                instruction = value.instruction,
                maxLevel = value.maxLevel,
                callbackUrl = value.callbackUrl,
                enabled = value.enabled,
                authMode = value.authMode,
                authHeader = value.authHeader,
                project = value.project,
                createdAt = value.createdAt,
                secretAt = value.secretAt,
            ),
        )
    }

    override fun deserialize(decoder: Decoder): BotWebhook {
        val raw = Surrogate.serializer().deserialize(decoder)
        return BotWebhook(
            id = raw.id,
            name = raw.name,
            instruction = raw.instruction,
            maxLevel = raw.maxLevel,
            callbackUrl = raw.callbackUrl,
            enabled = raw.enabled,
            authMode = raw.authMode,
            authHeader = cleanBotWebhookAuthHeader(raw.authHeader),
            project = raw.project,
            createdAt = raw.createdAt,
            secretAt = raw.secretAt ?: raw.createdAt,
        )
    }
}

/** Input payload for `bots.webhookCreate` and `bots.webhookUpdate`. */
data class BotWebhookInput(
    val name: String? = null,
    val instruction: String? = null,
    val maxLevel: BotGrantLevel? = null,
    val callbackUrl: String? = null,
    /** When true, explicitly encodes `"callbackUrl": null` to clear the callback URL. */
    val clearCallbackUrl: Boolean = false,
    val enabled: Boolean? = null,
    val authMode: BotWebhookAuthMode? = null,
    val authHeader: String? = null,
    /** When true, explicitly encodes `"authHeader": null` to clear a previously configured custom header. */
    val clearAuthHeader: Boolean = false,
    val project: BotChannelProject? = null,
    /** When true, explicitly encodes `"project": null` to run in the Bot's own space. */
    val clearProject: Boolean = false,
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        if (name != null) put("name", name)
        if (instruction != null) put("instruction", instruction)
        if (maxLevel != null) {
            put("maxLevel", maxLevel.rawValue)
        }
        if (clearCallbackUrl) {
            put("callbackUrl", JsonNull)
        } else if (callbackUrl != null) {
            put("callbackUrl", callbackUrl)
        }
        if (enabled != null) put("enabled", enabled)
        if (authMode != null) put("authMode", authMode.rawValue)
        if (clearAuthHeader) {
            put("authHeader", JsonNull)
        } else if (authHeader != null) {
            put("authHeader", authHeader)
        }
        if (clearProject) {
            put("project", JsonNull)
        } else if (project != null) {
            put("project", project.toJsonObject())
        }
    }
}

/** Delivery answer status recorded for an incoming webhook invocation. */
@Serializable(with = BotWebhookAnswerStatusSerializer::class)
enum class BotWebhookAnswerStatus(val rawValue: String) {
    ACCEPTED("accepted"),
    INVALID_SIGNATURE("invalid_signature"),
    RATE_LIMITED("rate_limited"),
    REJECTED("rejected");

    companion object {
        fun fromRaw(raw: String?): BotWebhookAnswerStatus =
            entries.firstOrNull { it.rawValue == raw } ?: REJECTED
    }
}

private object BotWebhookAnswerStatusSerializer : KSerializer<BotWebhookAnswerStatus> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotWebhookAnswerStatus", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotWebhookAnswerStatus) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotWebhookAnswerStatus =
        BotWebhookAnswerStatus.fromRaw(decoder.decodeString())
}

/** Structured rejection cause code for a webhook invocation. */
@Serializable(with = BotWebhookCauseSerializer::class)
enum class BotWebhookCause(val rawValue: String) {
    NO_SECRET("no_secret"),
    OFF("off"),
    PAUSED("paused"),
    IS_PRIVATE("private"),
    GRANT_GONE("grant_gone"),
    START_FAILED("start_failed"),
    QUEUE_FULL("queue_full"),
    OTHER("other");

    companion object {
        fun fromRaw(raw: String?): BotWebhookCause =
            entries.firstOrNull { it.rawValue == raw } ?: OTHER
    }
}

private object BotWebhookCauseSerializer : KSerializer<BotWebhookCause> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotWebhookCause", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotWebhookCause) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotWebhookCause =
        BotWebhookCause.fromRaw(decoder.decodeString())
}

/** Recent incoming webhook invocation log entry. */
@Serializable
data class BotWebhookDelivery(
    val id: String,
    val webhookId: String,
    val at: Double,
    val status: BotWebhookAnswerStatus,
    val cause: BotWebhookCause? = null,
    val reason: String? = null,
    val outcome: Outcome? = null,
    val requestId: String? = null,
    val callback: CallbackState? = null,
) {
    @Serializable(with = OutcomeSerializer::class)
    enum class Outcome(val rawValue: String) {
        OPENED("opened"),
        JOINED("joined"),
        REPEAT("repeat");

        companion object {
            fun fromRaw(raw: String?): Outcome =
                entries.firstOrNull { it.rawValue == raw } ?: OPENED
        }
    }

    @Serializable(with = CallbackStateSerializer::class)
    enum class CallbackState(val rawValue: String) {
        SENT("sent"),
        FAILED("failed");

        companion object {
            fun fromRaw(raw: String?): CallbackState =
                entries.firstOrNull { it.rawValue == raw } ?: SENT
        }
    }

    private object OutcomeSerializer : KSerializer<Outcome> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotWebhookDeliveryOutcome", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: Outcome) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): Outcome =
            Outcome.fromRaw(decoder.decodeString())
    }

    private object CallbackStateSerializer : KSerializer<CallbackState> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotWebhookDeliveryCallbackState", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: CallbackState) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): CallbackState =
            CallbackState.fromRaw(decoder.decodeString())
    }
}

/** One-time signing secret returned after creating or rotating a Bot webhook. */
@Serializable
data class BotWebhookSecretResult(
    val bot: BotView,
    val webhookId: String? = null,
    val url: String,
    val secret: String,
) {
    val id: String get() = "$url#${secret.take(8)}"
}

// ----------------------------------------------------------------------------
// Bot space, workspace, external memory proposals, export, and templates
// ----------------------------------------------------------------------------

/** Single file or subdirectory entry inside a Bot's isolated workspace or space partition. */
@Serializable
data class BotWorkspaceEntry(
    val name: String,
    val path: String,
    val kind: Kind = Kind.FILE,
    val size: Long = 0L,
    val itemCount: Int? = null,
    val updatedAt: Double = 0.0,
) {
    @Serializable(with = BotWorkspaceEntryKindSerializer::class)
    enum class Kind(val rawValue: String) {
        FILE("file"),
        FOLDER("folder");

        companion object {
            fun fromRaw(raw: String?): Kind =
                entries.firstOrNull { it.rawValue == raw } ?: FILE
        }
    }

    val id: String get() = path
}

private object BotWorkspaceEntryKindSerializer : KSerializer<BotWorkspaceEntry.Kind> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotWorkspaceEntryKind", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotWorkspaceEntry.Kind) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotWorkspaceEntry.Kind =
        BotWorkspaceEntry.Kind.fromRaw(decoder.decodeString())
}

/** Directory listing snapshot returned by `bots.workspaceList`. */
@Serializable
data class BotWorkspaceList(
    val botId: String = "",
    val displayPath: String = "",
    val currentPath: String = "",
    val totalBytes: Long = 0L,
    val entries: List<BotWorkspaceEntry> = emptyList(),
) {
    companion object {
        fun empty(botId: String, displayPath: String = "", currentPath: String = ""): BotWorkspaceList =
            BotWorkspaceList(botId = botId, displayPath = displayPath, currentPath = currentPath)
    }
}

/** File preview payload returned by `bots.workspaceRead`. */
@Serializable
data class BotWorkspaceFileContent(
    val path: String,
    val content: String = "",
    val truncated: Boolean = false,
    val size: Long = 0L,
    val binary: Boolean = false,
    val workspacePath: String? = null,
    val mediaFile: MediaFile? = null,
)

/** Three-partition Bot space listing returned by `bots.spaceList`. */
@Serializable
data class BotSpaceList(
    val botId: String = "",
    val displayPath: String = "",
    val totalBytes: Long = 0L,
    val notes: List<BotWorkspaceEntry> = emptyList(),
    val inbox: List<BotWorkspaceEntry> = emptyList(),
    val temp: List<BotWorkspaceEntry> = emptyList(),
) {
    val totalFileCount: Int get() = notes.size + inbox.size + temp.size

    companion object {
        fun empty(botId: String): BotSpaceList = BotSpaceList(botId = botId)
    }
}

/** Pending Bot memory write proposal raised from an external channel or group work session. */
@Serializable
data class BotMemoryProposal(
    val sessionId: String,
    val entryId: String,
    val title: String = "",
    val description: String = "",
    val createdAt: Double = 0.0,
    val body: String? = null,
    val bodyIncomplete: Boolean = false,
    val action: String? = null,
    val targetTitle: String? = null,
    val digest: String? = null,
) {
    val id: String get() = "$sessionId:$entryId"
    val reviewBody: String?
        get() = body?.takeIf {
            !bodyIncomplete && it.isNotBlank() && !digest.isNullOrBlank() &&
                (action == "remember" || (action == "update" && !targetTitle.isNullOrBlank()))
        }
}

/** Archive returned by `bots.export` containing Bot config, ROLE.md, chats, memory, and space. */
data class BotExportResult(
    val fileName: String,
    val bytes: ByteArray,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is BotExportResult) return false
        return fileName == other.fileName && bytes.contentEquals(other.bytes)
    }

    override fun hashCode(): Int = 31 * fileName.hashCode() + bytes.contentHashCode()
}

/** Result returned by `bots.copyAsMySession`. */
@Serializable
data class BotCopiedSessionResult(
    val session: SessionSummary,
    val hostId: String? = null,
)

/** Built-in starter template specification for the "Start from example" flow. */
data class BotExampleSpec(
    val id: String,
    val defaultHandle: String,
    val avatar: BotAvatar,
    val defaultChatLevel: BotGrantLevel,
    val limits: BotLimits,
) {
    companion object {
        val ALL: List<BotExampleSpec>
            get() = listOf(
                BotExampleSpec(
                    id = "dev-manager",
                    defaultHandle = "dev",
                    avatar = BotAvatar.Preset(BotAvatarPreset.Fox, BotAvatarPalette.FOX),
                    defaultChatLevel = BotGrantLevel.COMMANDS,
                    limits = BotLimits.STANDARD,
                ),
                BotExampleSpec(
                    id = "pr-reviewer",
                    defaultHandle = "reviewer",
                    avatar = BotAvatar.Preset(BotAvatarPreset.Owl, BotAvatarPalette.INDIGO),
                    defaultChatLevel = BotGrantLevel.READ,
                    limits = BotLimits.STANDARD,
                ),
                BotExampleSpec(
                    id = "ci-oncall",
                    defaultHandle = "oncall",
                    avatar = BotAvatar.Preset(BotAvatarPreset.Penguin, BotAvatarPalette.AMBER),
                    defaultChatLevel = BotGrantLevel.COMMANDS,
                    limits = BotLimits.STANDARD,
                ),
            )
    }
}

// ----------------------------------------------------------------------------
// Bots v2 thread entries (8 new bot_* kinds + handoff dispatch ref)
// ----------------------------------------------------------------------------

/** Sub-dispatch summary embedded in a `bot_handoff` entry. */
@Serializable
data class BotHandoffDispatchRef(
    val requestId: String,
    val title: String = "",
    val status: BotRequestStatus = BotRequestStatus.Queued,
    val sessionId: String? = null,
    val targetHostId: String? = null,
    val targetHostName: String? = null,
    val projectPath: String = "",
    val projectName: String = "",
)

/** Decision sent to `sessions.answerBotTargetAccess`. */
@Serializable(with = BotTargetAccessDecisionSerializer::class)
enum class BotTargetAccessDecision(val rawValue: String) {
    DECLINE("decline"),
    ALLOW_ONCE("allow_once"),
    ALLOW_PERMANENT("allow_permanent");

    companion object {
        fun fromRaw(raw: String?): BotTargetAccessDecision? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

private object BotTargetAccessDecisionSerializer : KSerializer<BotTargetAccessDecision> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotTargetAccessDecision", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotTargetAccessDecision) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotTargetAccessDecision =
        BotTargetAccessDecision.fromRaw(decoder.decodeString()) ?: BotTargetAccessDecision.DECLINE
}

/** Permanent access checked after an incomplete registration, independent of the saved level. */
@Serializable
data class BotRegistrationStatus(
    val availableLevel: BotGrantLevel? = null,
    val archived: Boolean = false,
)

/** Resolved outcome of a `bot_target_access` entry. */
@Serializable(with = BotTargetAccessOutcomeSerializer::class)
sealed class BotTargetAccessOutcome {
    data class Allowed(
        val permanent: Boolean,
        val projectMode: BotHostProjectMode,
        val projectPaths: List<String>,
        val level: BotGrantLevel?,
        val promotedProject: Boolean = false,
        val unregisteredProjects: Boolean = false,
        val registrationIncomplete: Boolean = false,
        val registrationStatus: BotRegistrationStatus? = null,
    ) : BotTargetAccessOutcome()

    data object Declined : BotTargetAccessOutcome()
    data object Expired : BotTargetAccessOutcome()
    data object Ended : BotTargetAccessOutcome()
}

private object BotTargetAccessOutcomeSerializer : KSerializer<BotTargetAccessOutcome> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotTargetAccessOutcome")

    override fun serialize(encoder: Encoder, value: BotTargetAccessOutcome) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotTargetAccessOutcome supports JSON encoding only")
        val obj = when (value) {
            is BotTargetAccessOutcome.Allowed -> buildJsonObject {
                put("decision", if (value.permanent) "allow_permanent" else "allow_once")
                put("projectMode", value.projectMode.rawValue)
                put("projectPaths", buildJsonArray { value.projectPaths.forEach { add(JsonPrimitive(it)) } })
                value.level?.let { put("level", it.rawValue) }
                if (value.promotedProject) put("promotedProject", true)
                if (value.unregisteredProjects) put("unregisteredProjects", true)
                if (value.registrationIncomplete) {
                    put("registrationIncomplete", true)
                    value.registrationStatus?.let { status ->
                        put(
                            "registrationStatus",
                            buildJsonObject {
                                put(
                                    "availableLevel",
                                    status.availableLevel?.let { JsonPrimitive(it.rawValue) } ?: JsonNull,
                                )
                                if (status.archived) put("archived", true)
                            },
                        )
                    }
                }
            }
            BotTargetAccessOutcome.Declined -> buildJsonObject { put("decision", "decline") }
            BotTargetAccessOutcome.Expired -> buildJsonObject { put("decision", "expired") }
            BotTargetAccessOutcome.Ended -> buildJsonObject { put("decision", "ended") }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): BotTargetAccessOutcome {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotTargetAccessOutcome supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("BotTargetAccessOutcome must be a JSON object")
        return when (val decision = obj.str("decision")) {
            "allow_once", "allow_permanent" -> {
                val mode = BotHostProjectMode.fromRaw(obj.str("projectMode"))
                val paths = (obj["projectPaths"] as? JsonArray)
                    ?.mapNotNull { it.strVal() }
                    ?: emptyList()
                val level = obj.str("level")?.let { raw ->
                    BotGrantLevel.entries.firstOrNull { it.rawValue == raw }
                }
                val unregisteredRaw = obj["unregisteredProjects"] as? JsonPrimitive
                val registrationIncomplete = strictJsonTrue(obj["registrationIncomplete"])
                val registrationStatus = if (registrationIncomplete) {
                    parseBotRegistrationStatus(obj["registrationStatus"])
                } else {
                    null
                }
                BotTargetAccessOutcome.Allowed(
                    permanent = decision == "allow_permanent",
                    projectMode = mode,
                    projectPaths = paths,
                    level = level,
                    promotedProject = obj.bool("promotedProject") == true,
                    unregisteredProjects = unregisteredRaw != null && !unregisteredRaw.isString && unregisteredRaw.content == "true",
                    registrationIncomplete = registrationIncomplete,
                    registrationStatus = registrationStatus,
                )
            }
            "decline" -> BotTargetAccessOutcome.Declined
            "expired" -> BotTargetAccessOutcome.Expired
            "ended" -> BotTargetAccessOutcome.Ended
            else -> BotTargetAccessOutcome.Ended
        }
    }

    private fun strictJsonTrue(element: JsonElement?): Boolean {
        val prim = element as? JsonPrimitive ?: return false
        return !prim.isString && prim.content == "true"
    }

    private fun parseBotRegistrationStatus(element: JsonElement?): BotRegistrationStatus? {
        val obj = element as? JsonObject ?: return null
        if (!obj.containsKey("availableLevel")) return null
        val levelEl = obj["availableLevel"]
        val availableLevel: BotGrantLevel? = when {
            levelEl is JsonNull -> null
            levelEl is JsonPrimitive && levelEl.isString -> BotGrantLevel.strictFromRaw(levelEl.content) ?: return null
            else -> return null
        }
        val archived = when (val archivedEl = obj["archived"]) {
            null -> false
            is JsonPrimitive -> when {
                archivedEl.isString -> return null
                archivedEl.content == "true" -> true
                archivedEl.content == "false" -> false
                else -> return null
            }
            else -> return null
        }
        return BotRegistrationStatus(availableLevel = availableLevel, archived = archived)
    }
}

/** In-session card requesting access to an unauthorized project, folder, or computer (`kind: "bot_target_access"`). */
@Serializable
data class BotTargetAccessEntry(
    val id: String,
    val botId: String = "",
    val botName: String = "",
    val botHandle: String = "",
    val hostId: String? = null,
    val hostName: String = "",
    val platform: String = "darwin",
    val online: Boolean = true,
    val alreadyAuthorizedHost: Boolean = false,
    val requestedProjectPath: String? = null,
    val requestedProjectName: String? = null,
    val requestedFolder: Boolean? = null,
    val registerProjectOnly: Boolean = false,
    val availableProjects: List<ProjectItem> = emptyList(),
    val existingProjects: List<String> = emptyList(),
    val reason: String = "",
    val level: BotGrantLevel? = null,
    @Serializable(with = HandoffAskSerializer::class)
    val handoff: HandoffAsk? = null,
    val expiresAt: Double = 0.0,
    val outcome: BotTargetAccessOutcome? = null,
    val device: FromDevice? = null,
    val after: String? = null,
    val grantsChecked: Boolean = false,
    val unregisterProjectOnly: Boolean = false,
    val existingFolderGrantLevel: BotGrantLevel? = null,
    val existingComputerGrantLevel: BotGrantLevel? = null,
    val grantRevision: Long? = null,
) {
    @Serializable
    data class ProjectItem(
        val path: String,
        val name: String,
    ) {
        val id: String get() = path
    }

    @Serializable
    data class HandoffAsk(
        val botId: String = "",
        val name: String = "",
        val handle: String = "",
        val text: String = "",
        /** UTF-16 units in the whole job. Only older hosts omit this. */
        val textLength: Int? = null,
        val external: JsonElement? = null,
    ) {
        val targetLabel: String
            get() {
                val n = name.trim()
                val h = handle.trim()
                return when {
                    n.isNotEmpty() && h.isNotEmpty() -> "$n (@$h)"
                    n.isNotEmpty() -> n
                    h.isNotEmpty() -> "@$h"
                    else -> botId
                }
            }
    }

    val requestedLevel: BotGrantLevel get() = level ?: BotGrantLevel.READ

    fun projectGrantPreview(choice: BotGrantLevel): BotTargetGrantPreview? {
        if (unregisterProjectOnly || handoff != null || outcome != null || requestedProjectPath.isNullOrBlank()) return null
        if (requestedFolder == true || registerProjectOnly) {
            if (!grantsChecked || hostId != null) return null
        } else if (existingFolderGrantLevel == null && existingComputerGrantLevel == null) return null
        val selected = BotGrantLevel.minLevel(choice, requestedLevel)
        val path = BotGrantLevel.maxLevel(selected, existingFolderGrantLevel ?: selected)
        val computer = existingComputerGrantLevel?.takeIf { it.rank >= path.rank }
        return BotTargetGrantPreview(this, selected, computer ?: path, computer != null)
    }
}

class BotTargetGrantPreview internal constructor(
    val entry: BotTargetAccessEntry,
    val selected: BotGrantLevel,
    val level: BotGrantLevel,
    val computer: Boolean,
) {
    val pathGrant: Boolean get() = !computer && entry.existingFolderGrantLevel == level
}

/** Resolved receipt metadata for a settled `bot_target_access` allow outcome. */
data class BotTargetAccessReceipt(
    val registered: Boolean,
    val migrated: Boolean,
    val level: BotGrantLevel?,
)

/** Mirrors desktop `botTargetAccessReceipt` so legacy unchecked receipts never show a certain level. */
fun botTargetAccessReceipt(
    entry: BotTargetAccessEntry,
    outcome: BotTargetAccessOutcome.Allowed,
): BotTargetAccessReceipt {
    if (entry.unregisterProjectOnly || outcome.unregisteredProjects) {
        return BotTargetAccessReceipt(registered = false, migrated = false, level = null)
    }
    val selected = outcome.level ?: entry.level
    if (outcome.registrationIncomplete) {
        return BotTargetAccessReceipt(registered = false, migrated = false, level = selected)
    }
    val registered = outcome.permanent && (outcome.promotedProject || entry.registerProjectOnly)
    val folder = entry.existingFolderGrantLevel
    val computer = entry.existingComputerGrantLevel
    val migrated =
        outcome.permanent &&
            !registered &&
            entry.requestedFolder != true &&
            (folder != null || computer != null)
    if (!registered && !migrated) {
        return BotTargetAccessReceipt(registered = registered, migrated = migrated, level = selected ?: BotGrantLevel.READ)
    }
    if (entry.grantsChecked && outcome.level != null) {
        return BotTargetAccessReceipt(registered = registered, migrated = migrated, level = outcome.level)
    }
    var known = outcome.level ?: BotGrantLevel.READ
    if (folder != null) known = BotGrantLevel.maxLevel(known, folder)
    if (computer != null) known = BotGrantLevel.maxLevel(known, computer)
    val uncertain =
        (computer == null && (folder == null || !entry.grantsChecked) && known != BotGrantLevel.FULL) ||
            (outcome.level == null && known.rank < (entry.level ?: BotGrantLevel.FULL).rank)
    return BotTargetAccessReceipt(
        registered = registered,
        migrated = migrated,
        level = if (uncertain) null else known,
    )
}

// Keep malformed lengths distinct from an old card, without losing the ability to decline it.
private object HandoffAskSerializer : JsonTransformingSerializer<BotTargetAccessEntry.HandoffAsk>(
    BotTargetAccessEntry.HandoffAsk.serializer(),
) {
    override fun transformDeserialize(element: JsonElement): JsonElement {
        if (element !is JsonObject) return element
        val length = element["textLength"] ?: return element
        if (length is JsonPrimitive && !length.isString && length.content.toIntOrNull() != null) return element
        return JsonObject(element + ("textLength" to JsonPrimitive(-1)))
    }
}

/** Decision sent to `sessions.answerBotSshAccess`. */
@Serializable(with = BotSshAccessDecisionSerializer::class)
enum class BotSshAccessDecision(val rawValue: String) {
    DECLINE("decline"),
    ALLOW_ONCE("allow_once"),
    ALLOW_PERMANENT("allow_permanent");

    companion object {
        fun fromRaw(raw: String?): BotSshAccessDecision? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

private object BotSshAccessDecisionSerializer : KSerializer<BotSshAccessDecision> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotSshAccessDecision", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotSshAccessDecision) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotSshAccessDecision =
        BotSshAccessDecision.fromRaw(decoder.decodeString()) ?: BotSshAccessDecision.DECLINE
}

/** Resolved outcome of a `bot_ssh_access` entry. */
@Serializable(with = BotSshAccessOutcomeSerializer::class)
sealed class BotSshAccessOutcome {
    data class Allowed(
        val permanent: Boolean,
        val level: BotSshGrantLevel,
    ) : BotSshAccessOutcome()

    data object Declined : BotSshAccessOutcome()
    data object Expired : BotSshAccessOutcome()
    data object Ended : BotSshAccessOutcome()
}

private object BotSshAccessOutcomeSerializer : KSerializer<BotSshAccessOutcome> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotSshAccessOutcome")

    override fun serialize(encoder: Encoder, value: BotSshAccessOutcome) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotSshAccessOutcome supports JSON encoding only")
        val obj = when (value) {
            is BotSshAccessOutcome.Allowed -> buildJsonObject {
                put("decision", if (value.permanent) "allow_permanent" else "allow_once")
                put("level", value.level.rawValue)
            }
            BotSshAccessOutcome.Declined -> buildJsonObject { put("decision", "decline") }
            BotSshAccessOutcome.Expired -> buildJsonObject { put("decision", "expired") }
            BotSshAccessOutcome.Ended -> buildJsonObject { put("decision", "ended") }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): BotSshAccessOutcome {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotSshAccessOutcome supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("BotSshAccessOutcome must be a JSON object")
        return when (val decision = obj.str("decision")) {
            "allow_once", "allow_permanent" -> BotSshAccessOutcome.Allowed(
                permanent = decision == "allow_permanent",
                level = BotSshGrantLevel.fromRaw(obj.str("level")),
            )
            "decline" -> BotSshAccessOutcome.Declined
            "expired" -> BotSshAccessOutcome.Expired
            "ended" -> BotSshAccessOutcome.Ended
            else -> BotSshAccessOutcome.Ended
        }
    }
}

/** In-session card requesting access to a managed SSH server (`kind: "bot_ssh_access"`). */
@Serializable
data class BotSshAccessEntry(
    val id: String,
    val botId: String = "",
    val botName: String = "",
    val serverId: String = "",
    val alias: String = "",
    val endpoint: String = "",
    val production: Boolean = false,
    val current: CurrentAccess = CurrentAccess.NONE,
    val level: BotSshGrantLevel = BotSshGrantLevel.READ,
    val reason: String = "",
    val expiresAt: Double = 0.0,
    val outcome: BotSshAccessOutcome? = null,
    val device: FromDevice? = null,
    val after: String? = null,
    val name: String? = null,
) {
    @Serializable(with = CurrentAccessSerializer::class)
    enum class CurrentAccess(val rawValue: String) {
        NONE("none"),
        READ("read");

        companion object {
            fun fromRaw(raw: String?): CurrentAccess =
                entries.firstOrNull { it.rawValue == raw } ?: NONE
        }
    }

    private object CurrentAccessSerializer : KSerializer<CurrentAccess> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotSshAccessCurrentAccess", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: CurrentAccess) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): CurrentAccess =
            CurrentAccess.fromRaw(decoder.decodeString())
    }
}

/** Escalated permission card surfaced from a Bot work session into its Bot chat (`kind: "bot_work_request"`). */
@Serializable
data class BotWorkRequestEntry(
    val id: String,
    val workSessionId: String = "",
    val workSessionTitle: String = "",
    val workAgentId: String = "claude-code",
    val workHostId: String? = null,
    val workHostName: String? = null,
    val toolTitle: String = "",
    val toolKind: ToolEntry.Kind = ToolEntry.Kind.OTHER,
    val locations: List<ToolEntry.Location> = emptyList(),
    val rawInput: String? = null,
    val commandInput: String? = null,
    /** The lists of the access it asks for; empty where it asks for none or its computer sent no list. */
    val content: List<ToolContent> = emptyList(),
    val permission: PendingPermission? = null,
    val permissionResult: PermissionResult? = null,
    val reason: String? = null,
    val after: String? = null,
    /** What [toolTitle] says when Kettu wrote it. */
    val toolTitleTemplate: HostMessage? = null,
    /** The Bot whose work asks, in the chat of the assistant that handed the work out. */
    val askedBy: AskingBot? = null,
) {
    val waits: Boolean get() = permission != null && permissionResult == null
}

@Serializable
data class AskingBot(
    val botId: String = "",
    val botName: String = "",
)

/** External group reply review card or settled status line (`kind: "bot_channel_reply"`). */
@Serializable
data class BotChannelReplyEntry(
    val id: String,
    val botId: String = "",
    val replyId: String = "",
    val channelKey: String = "",
    val channelTitle: String = "",
    val chatTitle: String? = null,
    val sendAs: String? = null,
    val ask: Ask? = null,
    val body: String = "",
    val files: List<ReplyFile>? = null,
    val state: State = State.WAITING,
    val report: Boolean? = null,
    val by: SentBy? = null,
    val tookMs: Double? = null,
    val at: Double? = null,
    val edited: Boolean? = null,
    val error: String? = null,
    val after: String? = null,
) {
    @Serializable
    data class Ask(
        val senderLabel: String? = null,
        val text: String,
    )

    @Serializable
    data class ReplyFile(
        val name: String,
        val size: Long = 0L,
        val kind: FileKind = FileKind.FILE,
        val problem: String? = null,
    ) {
        val canSend: Boolean get() = problem.isNullOrBlank()

        object Problem {
            const val UNSUPPORTED = "unsupported"
            const val MISSING = "missing"
            const val CHANGED = "changed"
        }
    }

    @Serializable(with = FileKindSerializer::class)
    enum class FileKind(val rawValue: String) {
        IMAGE("image"),
        FILE("file");

        companion object {
            fun fromRaw(raw: String?): FileKind =
                entries.firstOrNull { it.rawValue == raw } ?: FILE
        }
    }

    @Serializable(with = StateSerializer::class)
    enum class State(val rawValue: String) {
        WAITING("waiting"),
        SENT("sent"),
        KEPT("kept"),
        FAILED("failed");

        companion object {
            fun fromRaw(raw: String?): State =
                entries.firstOrNull { it.rawValue == raw } ?: WAITING
        }
    }

    @Serializable(with = SentBySerializer::class)
    enum class SentBy(val rawValue: String) {
        AUTO("auto"),
        OWNER("owner");

        companion object {
            fun fromRaw(raw: String?): SentBy =
                entries.firstOrNull { it.rawValue == raw } ?: AUTO
        }
    }

    private object FileKindSerializer : KSerializer<FileKind> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotChannelReplyFileKind", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: FileKind) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): FileKind =
            FileKind.fromRaw(decoder.decodeString())
    }

    private object StateSerializer : KSerializer<State> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotChannelReplyState", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: State) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): State =
            State.fromRaw(decoder.decodeString())
    }

    private object SentBySerializer : KSerializer<SentBy> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotChannelReplySentBy", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: SentBy) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): SentBy =
            SentBy.fromRaw(decoder.decodeString())
    }
}

/** Snapshot of a single dispatched job embedded inside `bot_receipt` and `bot_notice` entries. */
@Serializable
data class BotReceiptJob(
    val requestId: String,
    val title: String = "",
    val agentId: String = "claude-code",
    val targetHostId: String? = null,
    val targetHostName: String = "",
    val projectPath: String = "",
    val projectName: String = "",
    val workspace: Boolean? = null,
    val branch: String? = null,
    val level: BotGrantLevel? = null,
    val sessionId: String? = null,
    val status: BotRequestStatus = BotRequestStatus.Queued,
    val waitsFor: String? = null,
    val targetBotId: String? = null,
    val targetBotName: String? = null,
    val handoffId: String? = null,
    val routingReason: String? = null,
    val reassignedTo: BotReassignRef? = null,
    val reassignedFrom: BotReassignRef? = null,
    @Serializable(with = TolerantBotDeliverableListSerializer::class)
    val deliverables: List<BotDeliverable>? = null,
) {
    val id: String get() = requestId
}

/** Lightweight receipt card showing one or more background jobs dispatched by a Bot (`kind: "bot_receipt"`). */
@Serializable
data class BotReceiptEntry(
    val id: String,
    val botId: String = "",
    val jobs: List<BotReceiptJob> = emptyList(),
    val after: String? = null,
)

/** Owner-only notice in a Bot's main chat recording an external trigger (`kind: "bot_notice"`). */
@Serializable
data class BotNoticeEntry(
    val id: String,
    val botId: String = "",
    val requestId: String = "",
    val sourceKind: BotRequestSourceKind = BotRequestSourceKind.Channel,
    val sourceLabel: String = "",
    val channelKey: String? = null,
    val senderLabel: String? = null,
    val asked: String = "",
    val externalUrl: String? = null,
    val job: BotReceiptJob,
    val after: String? = null,
)

/** Pause/resume lifecycle event row inside a Bot conversation (`kind: "bot_event"`). */
@Serializable
data class BotEventEntry(
    val id: String,
    val botId: String = "",
    val botName: String = "",
    val event: EventKind = EventKind.PAUSED,
    val at: Double = 0.0,
    val after: String? = null,
) {
    @Serializable(with = EventKindSerializer::class)
    enum class EventKind(val rawValue: String) {
        PAUSED("paused"),
        RESUMED("resumed");

        companion object {
            fun fromRaw(raw: String?): EventKind =
                entries.firstOrNull { it.rawValue == raw } ?: PAUSED
        }
    }

    private object EventKindSerializer : KSerializer<EventKind> {
        override val descriptor: SerialDescriptor =
            PrimitiveSerialDescriptor("BotEventKind", PrimitiveKind.STRING)

        override fun serialize(encoder: Encoder, value: EventKind) =
            encoder.encodeString(value.rawValue)

        override fun deserialize(decoder: Decoder): EventKind =
            EventKind.fromRaw(decoder.decodeString())
    }
}

/** Code and artifact delivery status card inside a Bot conversation (`kind: "bot_delivery"`). */
@Serializable
data class BotDeliveryEntry(
    val id: String,
    val botId: String = "",
    val requestId: String = "",
    val title: String = "",
    val projectName: String = "",
    val projectPath: String = "",
    val targetHostId: String? = null,
    val branch: String? = null,
    val sessionId: String? = null,
    val delivery: BotDelivery = BotDelivery(),
    val after: String? = null,
    val fromBotId: String? = null,
    val fromBotName: String? = null,
    val workedMs: Double? = null,
    @Serializable(with = TolerantBotDeliverableListSerializer::class)
    val deliverables: List<BotDeliverable>? = null,
    val replyDraft: String? = null,
    val replyTo: String? = null,
    val failed: Boolean? = null,
    val error: String? = null,
) {
    /**
     * True when this delivery carries only non-code deliverables (artifacts/files) or has failed,
     * so it must not surface a git code-delivery choice dock (`Discard / Push PR / Merge`).
     */
    fun isArtifactOnlyDelivery(resolved: BotDelivery = delivery): Boolean {
        if (failed == true) return true
        val list = deliverables ?: return false
        if (list.any { it is BotDeliverable.CodeChange }) return false
        val hasGitPayload = resolved.steps.isNotEmpty() ||
            resolved.checks.isNotEmpty() ||
            resolved.rule != null ||
            resolved.choice != null ||
            resolved.held == true ||
            resolved.files != null ||
            resolved.added != null ||
            resolved.removed != null ||
            !resolved.base.isNullOrBlank() ||
            !branch.isNullOrBlank()
        return !hasGitPayload
    }
}
