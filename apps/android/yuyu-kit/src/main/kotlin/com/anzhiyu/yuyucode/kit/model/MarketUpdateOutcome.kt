package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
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
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Newer safe plugin update recorded when automatic extension updates are turned off on the host. */
@Serializable
data class PluginAvailableUpdate(
    val version: String? = null,
    val revision: String,
    val sends: List<String>? = null,
    val foundAt: Double? = null,
)

/**
 * Decodes optional [PluginAvailableUpdate] leniently so older hosts or malformed values yield `null`
 * instead of failing the surrounding [InstalledYuyuPlugin] payload.
 */
object LenientPluginAvailableUpdateSerializer : KSerializer<PluginAvailableUpdate?> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("PluginAvailableUpdate")

    override fun serialize(encoder: Encoder, value: PluginAvailableUpdate?) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("LenientPluginAvailableUpdateSerializer only supports JSON")
        if (value == null) {
            jsonEncoder.encodeJsonElement(JsonNull)
            return
        }
        val obj = buildJsonObject {
            if (value.version != null) put("version", value.version)
            put("revision", value.revision)
            if (value.sends != null) {
                put("sends", JsonArray(value.sends.map { JsonPrimitive(it) }))
            }
            if (value.foundAt != null) put("foundAt", value.foundAt)
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): PluginAvailableUpdate? {
        val jsonDecoder = decoder as? JsonDecoder ?: return null
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject ?: return null

        val revPrim = obj["revision"] as? JsonPrimitive ?: return null
        if (!revPrim.isString) return null
        val revision = revPrim.content.takeIf { it.isNotEmpty() } ?: return null

        val versionEl = obj["version"]
        val version: String? = when (versionEl) {
            null, JsonNull -> null
            is JsonPrimitive -> if (versionEl.isString) versionEl.content else return null
            else -> return null
        }

        val sendsEl = obj["sends"]
        val sends: List<String>? = when (sendsEl) {
            null, JsonNull -> null
            is JsonArray -> buildList {
                for (item in sendsEl) {
                    val prim = item as? JsonPrimitive ?: return null
                    if (!prim.isString) return null
                    add(prim.content)
                }
            }
            else -> return null
        }

        val foundAtEl = obj["foundAt"]
        val foundAt: Double? = when (foundAtEl) {
            null, JsonNull -> null
            is JsonPrimitive -> {
                if (foundAtEl.isString) return null
                foundAtEl.content.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null
            }
            else -> return null
        }

        return PluginAvailableUpdate(
            version = version,
            revision = revision,
            sends = sends,
            foundAt = foundAt,
        )
    }
}

/** Decision before running one community item inside a batch update. */
enum class MarketBatchDecision {
    /** Standings are readable and still offer a newer version over the installed version. */
    RUN,

    /** Standings are readable and confirm no update is needed anymore (skip without counting). */
    SKIP,

    /** Standings are missing, lack this listing, or report `unknown`; count as failed. */
    FAIL,
}

/** Result of checking or applying a single Marketplace update, matching iOS `MarketUpdateOutcome`. */
enum class MarketUpdateOutcome {
    /** A newer version was installed. */
    UPDATED,

    /** An update waits for user review or approval (extra permissions, staged workflow, theme conflict). */
    NEEDS_CONFIRMATION,

    /** Checking or applying the update failed. */
    FAILED,

    /** No newer version was installed. */
    NO_UPDATE;

    companion object {
        /** Classifies a plugin update check or apply by comparing the plugin before and after. */
        fun forPluginUpdate(
            before: InstalledYuyuPlugin,
            after: InstalledYuyuPlugin?,
        ): MarketUpdateOutcome {
            if (after?.updateError != null) return FAILED
            if (after?.held != null) return NEEDS_CONFIRMATION
            if (after != null && (after.revision != before.revision || after.contents.version != before.contents.version)) {
                return UPDATED
            }
            return NO_UPDATE
        }

        /** Classifies a community skill update by comparing the installed version before and after. */
        fun forSkillUpdate(
            beforeVersion: String?,
            afterVersion: String?,
        ): MarketUpdateOutcome = if (afterVersion != beforeVersion) UPDATED else NO_UPDATE

        /**
         * Classifies a community workflow update by inspecting the returned entry.
         * Staged `pending` or unapproved states take precedence over version changes, and disabled
         * workflows that genuinely updated still count as [UPDATED].
         */
        fun forWorkflowUpdate(
            beforeVersion: String,
            after: WorkflowEntry,
        ): MarketUpdateOutcome {
            if (after.approval == WorkflowApproval.PENDING ||
                after.approval == WorkflowApproval.CHANGED ||
                after.pending != null
            ) {
                return NEEDS_CONFIRMATION
            }
            val afterVersion = (after.origin as? WorkflowOrigin.Community)?.version
            val ready = after.workflow != null &&
                after.problems.isEmpty() &&
                (after.approval == WorkflowApproval.OFFICIAL || after.approval == WorkflowApproval.APPROVED)
            if (afterVersion != null && afterVersion != beforeVersion && ready) {
                return UPDATED
            }
            return NO_UPDATE
        }

        /** Classifies a Marketplace theme update response status. */
        fun forThemeUpdate(status: String): MarketUpdateOutcome = when (status) {
            "installed" -> UPDATED
            "conflict" -> NEEDS_CONFIRMATION
            else -> FAILED
        }

        /**
         * Evaluates whether a batch-update community item should run, skip, or fail given the latest
         * standings map. Missing standings, a missing listing entry, or [CommunityStanding.Unknown]
         * fail instead of silently skipping.
         */
        fun batchDecision(
            standings: Map<String, CommunityStanding>?,
            listingId: String,
            installedVersion: String?,
        ): MarketBatchDecision {
            val standing = standings?.get(listingId) ?: return MarketBatchDecision.FAIL
            if (standing is CommunityStanding.Unknown) return MarketBatchDecision.FAIL
            return if (standing.updateFrom(installedVersion) != null) {
                MarketBatchDecision.RUN
            } else {
                MarketBatchDecision.SKIP
            }
        }

        /** Counts how many update outcomes actually installed a newer version. */
        fun updatedCount(outcomes: Iterable<MarketUpdateOutcome>): Int =
            outcomes.count { it == UPDATED }

        /**
         * Summarizes a batch of outcomes into non-zero counts for the final toast,
         * or `null` when every item was already up to date.
         */
        fun batchSummary(outcomes: Iterable<MarketUpdateOutcome>): MarketUpdateBatchSummary? {
            var updated = 0
            var needsConfirmation = 0
            var failed = 0
            for (outcome in outcomes) {
                when (outcome) {
                    UPDATED -> updated += 1
                    NEEDS_CONFIRMATION -> needsConfirmation += 1
                    FAILED -> failed += 1
                    NO_UPDATE -> Unit
                }
            }
            if (updated == 0 && needsConfirmation == 0 && failed == 0) return null
            return MarketUpdateBatchSummary(
                updated = updated,
                needsConfirmation = needsConfirmation,
                failed = failed,
            )
        }
    }
}

/** Summary counts for a batch Marketplace update run, matching iOS `MarketUpdateBatchSummary`. */
data class MarketUpdateBatchSummary(
    val updated: Int,
    val needsConfirmation: Int,
    val failed: Int,
) {
    /** Whether the batch finished with zero failures. */
    val ok: Boolean get() = failed == 0
}
