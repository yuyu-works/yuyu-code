package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import com.anzhiyu.yuyucode.kit.model.WorkflowSource
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The entry the user saw when opening the confirmation, independent of subsequent reads. */
class WorkflowRemoval(private val hostId: String, val entry: WorkflowEntry) {
    enum class Outcome { DISMISS, REFRESH, CHANGED, ON_COMPUTER }

    enum class Availability { HIDDEN, ON_COMPUTER, AVAILABLE }

    companion object {
        fun canRemove(entry: WorkflowEntry, supportsBrokenRemoval: Boolean = true): Boolean =
            availability(entry, supportsBrokenRemoval) == Availability.AVAILABLE

        fun availability(entry: WorkflowEntry, supportsBrokenRemoval: Boolean = true): Availability {
            if (entry.source == WorkflowSource.OFFICIAL || entry.source == WorkflowSource.UNKNOWN ||
                entry.origin == WorkflowOrigin.Unknown || !entry.plugin.isNullOrBlank() ||
                entry.approval == WorkflowApproval.OFFICIAL
            ) return Availability.HIDDEN
            if (entry.workflow != null) return Availability.AVAILABLE
            if (entry.problems.isEmpty() || entry.problems.any { it.code == "workflowFile.fileGone" }) {
                return Availability.HIDDEN
            }
            val file = entry.file ?: return Availability.ON_COMPUTER
            val removable = supportsBrokenRemoval && entry.id.matches(Regex("[a-z0-9][a-z0-9-]{0,63}")) &&
                (file.startsWith("/") || file.startsWith("\\\\") || Regex("""^[A-Za-z]:[\\/]""").containsMatchIn(file)) &&
                entry.hash.matches(Regex("[0-9a-f]{64}")) && entry.approval != WorkflowApproval.UNKNOWN
            return if (removable) Availability.AVAILABLE else Availability.ON_COMPUTER
        }
    }

    suspend fun confirm(client: HostClient, currentHostId: String, current: WorkflowEntry?): Outcome {
        if (hostId != currentHostId || current == null || entry.id != current.id ||
            (entry.workflow == null) != (current.workflow == null) ||
            entry.source != current.source || entry.origin != current.origin
        ) return Outcome.CHANGED
        if (entry.workflow == null && (entry.file != current.file || entry.hash != current.hash)) return Outcome.CHANGED
        if (hostId.isBlank() || !canRemove(entry) || !canRemove(current)) return Outcome.ON_COMPUTER
        if (entry.workflow != null) {
            client.removeWorkflow(entry.id)
            return Outcome.DISMISS
        }
        val file = entry.file ?: return Outcome.ON_COMPUTER
        val receipt = try {
            client.call<JsonObject>("workflows.removeBroken", buildJsonObject {
                put("workflowId", entry.id)
                put("file", file)
                put("hash", entry.hash)
            })
        } catch (error: HostRpcException) {
            return when (error.code) {
                "unknown_method", "method_not_found", "not_implemented" -> Outcome.ON_COMPUTER
                "conflict", "not_found" -> Outcome.CHANGED
                else -> throw error
            }
        }
        return when (receipt["remaining"]) {
            JsonPrimitive(true) -> Outcome.REFRESH
            JsonPrimitive(false) -> Outcome.DISMISS
            else -> throw HostRpcException("internal", "Missing workflow removal result")
        }
    }
}
