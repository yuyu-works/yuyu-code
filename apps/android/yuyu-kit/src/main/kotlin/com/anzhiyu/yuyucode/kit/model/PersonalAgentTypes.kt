package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal

// ============================================================================
// Personal Agent v1 protocol models (feature flag: `personal-agent-v1`)
// ============================================================================

/** Host welcome capability flag advertising Personal Agent v1 support. */
const val PERSONAL_AGENT_V1_FEATURE: String = "personal-agent-v1"

/** Routing policy for the Personal Agent: direct dispatch or confirm before dispatch. */
@Serializable(with = BotRoutingModeSerializer::class)
enum class BotRoutingMode(val rawValue: String) {
    AUTO("auto"),
    CONFIRM("confirm");

    companion object {
        fun fromRaw(raw: String?): BotRoutingMode =
            entries.firstOrNull { it.rawValue == raw } ?: AUTO
    }
}

private object BotRoutingModeSerializer : KSerializer<BotRoutingMode> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("BotRoutingMode", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotRoutingMode) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotRoutingMode =
        BotRoutingMode.fromRaw(decoder.decodeString())
}

/** Preferred computer and project target for a persistent Bot's auto-routed work. */
@Serializable(with = BotRoutingTargetSerializer::class)
data class BotRoutingTarget(
    /** Computer host ID, or null for this Bot's Home Host. */
    val hostId: String? = null,
    /** Absolute project path on that host. */
    val projectPath: String,
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
        put("projectPath", projectPath)
    }
}

private object BotRoutingTargetSerializer : KSerializer<BotRoutingTarget> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotRoutingTarget")

    override fun serialize(encoder: Encoder, value: BotRoutingTarget) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotRoutingTarget supports JSON encoding only")
        jsonEncoder.encodeJsonElement(value.toJsonObject())
    }

    override fun deserialize(decoder: Decoder): BotRoutingTarget {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotRoutingTarget supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("BotRoutingTarget must be a JSON object")
        val path = obj.str("projectPath")?.trim().orEmpty()
        if (path.isEmpty()) throw SerializationException("BotRoutingTarget missing projectPath")
        return BotRoutingTarget(
            hostId = obj.str("hostId")?.trim()?.takeIf { it.isNotEmpty() },
            projectPath = path,
        )
    }
}

/** Routing metadata controlling how the Personal Agent matches work to a persistent Bot. */
@Serializable(with = BotRoutingProfileSerializer::class)
data class BotRoutingProfile(
    val acceptAutoRoute: Boolean = true,
    val specialties: List<String> = emptyList(),
    val examples: List<String> = emptyList(),
    val defaultTarget: BotRoutingTarget? = null,
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        put("acceptAutoRoute", acceptAutoRoute)
        put("specialties", buildJsonArray { specialties.forEach { add(JsonPrimitive(it)) } })
        put("examples", buildJsonArray { examples.forEach { add(JsonPrimitive(it)) } })
        if (defaultTarget == null) {
            put("defaultTarget", JsonNull)
        } else {
            put("defaultTarget", defaultTarget.toJsonObject())
        }
    }

    companion object {
        val DEFAULT: BotRoutingProfile = BotRoutingProfile()
    }
}

private object BotRoutingProfileSerializer : KSerializer<BotRoutingProfile> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotRoutingProfile")

    override fun serialize(encoder: Encoder, value: BotRoutingProfile) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotRoutingProfile supports JSON encoding only")
        jsonEncoder.encodeJsonElement(value.toJsonObject())
    }

    override fun deserialize(decoder: Decoder): BotRoutingProfile {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotRoutingProfile supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: return BotRoutingProfile.DEFAULT
        val accept = obj.bool("acceptAutoRoute") ?: true
        val specialties = (obj["specialties"] as? JsonArray)
            ?.mapNotNull { it.strVal()?.trim()?.takeIf { s -> s.isNotEmpty() } }
            ?: emptyList()
        val examples = (obj["examples"] as? JsonArray)
            ?.mapNotNull { it.strVal()?.trim()?.takeIf { s -> s.isNotEmpty() } }
            ?: emptyList()
        val target = obj["defaultTarget"]?.takeIf { it !is JsonNull }?.let {
            runCatching { ModelJson.decodeFromJsonElement<BotRoutingTarget>(it) }.getOrNull()
        }
        return BotRoutingProfile(
            acceptAutoRoute = accept,
            specialties = specialties,
            examples = examples,
            defaultTarget = target,
        )
    }
}

/** Destination target when reassigning a Bot request or handoff via `bots.reassign`. */
sealed class BotReassignTarget {
    data class Bot(val botId: String) : BotReassignTarget()

    data class Self(
        val hostId: String? = null,
        val projectPath: String? = null,
        val includeHostId: Boolean = false,
        val includeProjectPath: Boolean = false,
    ) : BotReassignTarget()

    fun toJsonObject(): JsonObject = when (this) {
        is Bot -> buildJsonObject {
            put("kind", "bot")
            put("botId", botId)
        }
        is Self -> buildJsonObject {
            put("kind", "self")
            if (includeHostId || hostId != null) {
                if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
            }
            if (includeProjectPath || projectPath != null) {
                if (projectPath == null) put("projectPath", JsonNull) else put("projectPath", projectPath)
            }
        }
    }
}

/** Provenance pointer recording where a job was reassigned from or to. */
@Serializable
data class BotReassignRef(
    val kind: String = "bot",
    val botId: String = "",
    val botName: String? = null,
    val requestId: String? = null,
    val handoffId: String? = null,
    val at: Double = 0.0,
) {
    val isSelf: Boolean get() = kind == "self"
}

/** Parameters for `bots.reassign`. Provide exactly one of [requestId] or [handoffId]. */
data class BotReassignParams(
    val requestId: String? = null,
    val handoffId: String? = null,
    val target: BotReassignTarget,
    val prompt: String? = null,
    val rememberRule: Boolean? = null,
    val ruleNote: String? = null,
) {
    init {
        val hasReq = !requestId.isNullOrBlank()
        val hasHandoff = !handoffId.isNullOrBlank()
        require(hasReq xor hasHandoff) {
            "Provide exactly one of requestId or handoffId"
        }
    }

    fun toJsonObject(): JsonObject = buildJsonObject {
        requestId?.takeIf { it.isNotBlank() }?.let { put("requestId", it) }
        handoffId?.takeIf { it.isNotBlank() }?.let { put("handoffId", it) }
        put("target", target.toJsonObject())
        prompt?.trim()?.takeIf { it.isNotEmpty() }?.let { put("prompt", it) }
        if (rememberRule != null) put("rememberRule", rememberRule)
        ruleNote?.trim()?.takeIf { it.isNotEmpty() }?.let { put("ruleNote", it) }
    }
}

/** Result returned by `bots.reassign`. */
@Serializable
data class BotReassignResult(
    val previousRequestId: String? = null,
    val previousHandoffId: String? = null,
    val request: BotRequest? = null,
    val handoff: BotHandoffView? = null,
    val originalPromptUnavailable: Boolean? = null,
    val rememberedMemoryId: String? = null,
)

/** Result returned by `bots.setPersonal` and broadcast via `bot.personalChanged`. */
@Serializable
data class BotPersonalState(
    val personalBotId: String? = null,
    val routingMode: BotRoutingMode = BotRoutingMode.AUTO,
)

/** Unified deliverable attached to a Bot request, handoff, or delivery card. */
@Serializable(with = BotDeliverableSerializer::class)
sealed class BotDeliverable {
    data class Artifact(
        val artifactId: String,
        val version: Int = 1,
        val title: String = "",
        val artifactType: String = "page",
        val hostId: String? = null,
        val projectPath: String = "",
        val bytes: Long? = null,
    ) : BotDeliverable()

    data class File(
        val name: String,
        val relativePath: String,
        val bytes: Long = 0L,
        val mimeType: String? = null,
        val hostId: String? = null,
    ) : BotDeliverable()

    data class CodeChange(
        val requestId: String,
    ) : BotDeliverable()

    val stableKey: String
        get() = when (this) {
            is Artifact -> "artifact:${hostId ?: "__self__"}:$artifactId:$version"
            is File -> "file:${hostId ?: "__self__"}:$relativePath"
            is CodeChange -> "code:$requestId"
        }
}

internal object BotDeliverableSerializer : KSerializer<BotDeliverable> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("BotDeliverable")

    override fun serialize(encoder: Encoder, value: BotDeliverable) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("BotDeliverable supports JSON encoding only")
        val obj = when (value) {
            is BotDeliverable.Artifact -> buildJsonObject {
                put("kind", "artifact")
                put("artifactId", value.artifactId)
                put("version", value.version)
                put("title", value.title)
                put("artifactType", value.artifactType)
                if (value.hostId == null) put("hostId", JsonNull) else put("hostId", value.hostId)
                put("projectPath", value.projectPath)
                if (value.bytes != null) put("bytes", value.bytes)
            }
            is BotDeliverable.File -> buildJsonObject {
                put("kind", "file")
                put("name", value.name)
                put("relativePath", value.relativePath)
                put("bytes", value.bytes)
                if (value.mimeType != null) put("mimeType", value.mimeType)
                if (value.hostId == null) put("hostId", JsonNull) else put("hostId", value.hostId)
            }
            is BotDeliverable.CodeChange -> buildJsonObject {
                put("kind", "code_change")
                put("requestId", value.requestId)
            }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): BotDeliverable {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("BotDeliverable supports JSON decoding only")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("BotDeliverable must be a JSON object")
        return when (obj.str("kind")) {
            "artifact" -> {
                val artifactId = obj.str("artifactId")?.trim().orEmpty()
                if (artifactId.isEmpty()) throw SerializationException("BotDeliverable.Artifact missing artifactId")
                BotDeliverable.Artifact(
                    artifactId = artifactId,
                    version = obj.int("version")?.takeIf { it > 0 } ?: 1,
                    title = obj.str("title").orEmpty(),
                    artifactType = obj.str("artifactType")?.takeIf { it.isNotBlank() } ?: "page",
                    hostId = obj.str("hostId")?.trim()?.takeIf { it.isNotEmpty() },
                    projectPath = obj.str("projectPath").orEmpty(),
                    bytes = obj.long("bytes")?.takeIf { it >= 0L },
                )
            }
            "file" -> {
                val relativePath = obj.str("relativePath")?.trim().orEmpty()
                val name = obj.str("name")?.trim()?.takeIf { it.isNotEmpty() }
                    ?: relativePath.substringAfterLast('/').substringAfterLast('\\')
                if (name.isEmpty() || relativePath.isEmpty()) {
                    throw SerializationException("BotDeliverable.File missing name or relativePath")
                }
                BotDeliverable.File(
                    name = name,
                    relativePath = relativePath,
                    bytes = obj.long("bytes")?.takeIf { it >= 0L } ?: 0L,
                    mimeType = obj.str("mimeType")?.takeIf { it.isNotBlank() },
                    hostId = obj.str("hostId")?.trim()?.takeIf { it.isNotEmpty() },
                )
            }
            "code_change" -> {
                val requestId = obj.str("requestId")?.trim().orEmpty()
                if (requestId.isEmpty()) throw SerializationException("BotDeliverable.CodeChange missing requestId")
                BotDeliverable.CodeChange(requestId = requestId)
            }
            else -> throw SerializationException("Unknown BotDeliverable kind: ${obj.str("kind")}")
        }
    }
}

/** Tolerant list serializer that drops unknown or malformed deliverables without breaking older clients. */
internal object TolerantBotDeliverableListSerializer : KSerializer<List<BotDeliverable>> {
    private val delegate = ListSerializer(BotDeliverableSerializer)
    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun serialize(encoder: Encoder, value: List<BotDeliverable>) =
        delegate.serialize(encoder, value)

    override fun deserialize(decoder: Decoder): List<BotDeliverable> {
        val jsonDecoder = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val arr = jsonDecoder.decodeJsonElement() as? JsonArray ?: return emptyList()
        return arr.mapNotNull { elem ->
            runCatching { ModelJson.decodeFromJsonElement(BotDeliverableSerializer, elem) }.getOrNull()
        }
    }
}

/** Primary deliverable summary carried on delivery completion push notifications. */
@Serializable
data class PushPrimaryDeliverable(
    /** `"artifact"` or `"file"`. */
    val kind: String,
    val title: String,
    val artifactId: String? = null,
    val hostId: String? = null,
    val relativePath: String? = null,
) {
    val isArtifact: Boolean get() = kind == "artifact" && !artifactId.isNullOrBlank()

    companion object {
        fun fromJson(obj: JsonObject?): PushPrimaryDeliverable? {
            if (obj == null) return null
            val kind = obj.str("kind")?.takeIf { it == "artifact" || it == "file" } ?: return null
            val title = obj.str("title")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val artifactId = obj.str("artifactId")?.trim()?.takeIf { it.isNotEmpty() && it.length <= 200 }
            val hostId = obj.str("hostId")?.trim()?.takeIf { it.isNotEmpty() && it.length <= 200 }
            val relativePath = obj.str("relativePath")?.trim()?.takeIf { it.isNotEmpty() && it.length <= 1024 }
            return PushPrimaryDeliverable(
                kind = kind,
                title = title,
                artifactId = artifactId,
                hostId = hostId,
                relativePath = relativePath,
            )
        }
    }
}
