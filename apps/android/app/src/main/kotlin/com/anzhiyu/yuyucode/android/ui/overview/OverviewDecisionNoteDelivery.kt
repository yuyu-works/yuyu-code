package com.anzhiyu.yuyucode.android.ui.overview

import kotlinx.coroutines.CancellationException
import java.util.UUID
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.UserContent

/** A failed dispatch keeps its queue item so retry never queues the same note twice. */
internal data class OverviewDecisionNoteDeliveryResult(
    val pendingItemId: String? = null,
    val pendingRequestId: String? = null,
    val error: Throwable? = null,
) {
    val delivered: Boolean get() = error == null
}

/** Queues a note after its decision succeeds, then sends or steers the queued item. */
internal suspend fun deliverOverviewDecisionNote(
    client: HostClient,
    sessionId: String,
    note: String,
    allows: Boolean,
    pendingItemId: String? = null,
    pendingRequestId: String? = null,
): OverviewDecisionNoteDeliveryResult {
    val text = note.trim()
    if (text.isEmpty()) return OverviewDecisionNoteDeliveryResult()

    var itemId = pendingItemId
    val requestId = pendingRequestId ?: UUID.randomUUID().toString()
    return try {
        if (itemId == null) {
            itemId = client.queue(sessionId, listOf(UserContent.Text(text)), requestId = requestId)
            if (itemId == null) return OverviewDecisionNoteDeliveryResult()
        }
        try {
            if (allows) client.steer(sessionId, itemId) else client.sendNow(sessionId, itemId)
        } catch (error: HostRpcException) {
            if (error.code != "not_found" && (!allows || error.code !in setOf("busy", "restricted"))) throw error
        }
        OverviewDecisionNoteDeliveryResult()
    } catch (error: CancellationException) {
        throw error
    } catch (error: Throwable) {
        OverviewDecisionNoteDeliveryResult(pendingItemId = itemId, pendingRequestId = requestId, error = error)
    }
}
