package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostStatus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModeResult
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopOpenResult
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSelectDisplayResult

/**
 * Strongly-typed RPC client for the host `remoteDesktop.*` protocol.
 */
class RemoteDesktopClient(
    val channel: HostChannel,
) {
    /** Stream of parsed remote desktop events pushed by the host channel. */
    val events: Flow<RemoteDesktopEvent>
        get() = channel.events.mapNotNull { RemoteDesktopEvent.fromHostEvent(it) }

    /** Queries remote desktop support, installation, permissions, displays, and active controller. */
    suspend fun status(): RemoteDesktopHostStatus {
        val raw = channel.request("remoteDesktop.status") as? JsonObject
            ?: throw HostRpcException(
                "internal",
                "Host returned an empty remoteDesktop.status response",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
        return RemoteDesktopHostStatus.fromJson(raw)
    }

    /** When a dial is restricted, a missing status field cannot establish that the host disabled access. */
    suspend fun enabledOnHost(): Boolean? {
        val status = channel.request("remoteDesktop.status") as? JsonObject
        val enabled = status?.get("enabled") as? JsonPrimitive
        return enabled?.takeUnless { it.isString }?.booleanOrNull
    }

    /** Opens a new remote desktop viewer session on the host. */
    suspend fun open(
        mode: RemoteDesktopMode = RemoteDesktopMode.CONTROL,
        takeOver: Boolean = false,
        quality: RemoteDesktopQuality? = RemoteDesktopQuality.AUTO,
        codec: RemoteDesktopCodec = RemoteDesktopCodec.H264,
        displayIndex: Int? = null,
        mapPrimaryModifier: Boolean = false,
        localCursor: Boolean? = null,
        replaces: String? = null,
    ): RemoteDesktopOpenResult {
        val params = buildJsonObject {
            put("mode", mode.rawValue)
            if (replaces != null) put("replaces", replaces) else if (takeOver) put("takeOver", true)
            quality?.let { put("quality", it.rawValue) }
            put("codec", codec.rawValue)
            if (displayIndex != null) put("displayIndex", displayIndex)
            put("mapPrimaryModifier", mapPrimaryModifier)
            if (localCursor != null) put("localCursor", localCursor)
        }
        val raw = channel.request("remoteDesktop.open", params) as? JsonObject
            ?: throw HostRpcException(
                "internal",
                "Host returned an empty remoteDesktop.open response",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
        return RemoteDesktopOpenResult.fromJson(raw)
            ?: throw HostRpcException(
                "internal",
                "Host returned a malformed remoteDesktop.open response",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
    }

    /** Closes an active remote desktop viewer session and releases capture resources if idle. */
    suspend fun close(viewerId: String) {
        channel.request(
            "remoteDesktop.close",
            buildJsonObject { put("viewerId", viewerId) },
        )
    }

    /** Atomically takes over active input control from another controlling device. */
    suspend fun takeOver(viewerId: String): RemoteDesktopModeResult {
        val raw = channel.request(
            "remoteDesktop.takeOver",
            buildJsonObject { put("viewerId", viewerId) },
        ) as? JsonObject
            ?: throw HostRpcException(
                "internal",
                "Host returned an empty remoteDesktop.takeOver response",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
        return RemoteDesktopModeResult.fromJson(raw)
    }

    /** Switches this viewer between active control and read-only view mode. */
    suspend fun setMode(viewerId: String, mode: RemoteDesktopMode): RemoteDesktopModeResult {
        val raw = channel.request(
            "remoteDesktop.setMode",
            buildJsonObject {
                put("viewerId", viewerId)
                put("mode", mode.rawValue)
            },
        ) as? JsonObject
            ?: throw HostRpcException(
                "internal",
                "Host returned an empty remoteDesktop.setMode response",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
        return RemoteDesktopModeResult.fromJson(raw)
    }

    /** Switches the captured monitor on multi-display hosts. */
    suspend fun selectDisplay(viewerId: String, displayIndex: Int): RemoteDesktopSelectDisplayResult {
        val raw = channel.request(
            "remoteDesktop.selectDisplay",
            buildJsonObject {
                put("viewerId", viewerId)
                put("displayIndex", displayIndex)
            },
        ) as? JsonObject
            ?: throw HostRpcException(
                "internal",
                "Host returned an empty remoteDesktop.selectDisplay response",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
        return RemoteDesktopSelectDisplayResult.fromJson(raw)
    }

    /** Updates the stream quality profile (`auto`, `smooth`, `crisp`, `native`). */
    suspend fun setQuality(viewerId: String, quality: RemoteDesktopQuality): RemoteDesktopQuality {
        val raw = channel.request(
            "remoteDesktop.setQuality",
            buildJsonObject {
                put("viewerId", viewerId)
                put("quality", quality.rawValue)
            },
        ) as? JsonObject
        return RemoteDesktopQuality.fromRaw(raw?.str("quality"))
    }

    /** Pauses or resumes video delivery (for background/foreground lifecycle transitions). */
    suspend fun pause(viewerId: String, paused: Boolean): Boolean {
        val raw = channel.request(
            "remoteDesktop.pause",
            buildJsonObject {
                put("viewerId", viewerId)
                put("paused", paused)
            },
        ) as? JsonObject
        return raw?.bool("paused") ?: paused
    }

    /** Requests a fresh H.264 configuration record + IDR keyframe without toggling pause. */
    suspend fun requestKeyframe(viewerId: String) {
        channel.request(
            "remoteDesktop.requestKeyframe",
            buildJsonObject { put("viewerId", viewerId) },
        )
    }

    /** Acknowledges frame [seq] with optional monotonic receive timestamp, wire byte count, and decode latency. */
    suspend fun ack(
        viewerId: String,
        seq: Int,
        decodeMs: Double? = null,
        recvAtUs: Long? = null,
        bytes: Int? = null,
    ) {
        val params = buildJsonObject {
            put("viewerId", viewerId)
            put("seq", seq.toUInt().toLong())
            if (recvAtUs != null && recvAtUs >= 0L) {
                put("recvAtUs", recvAtUs)
            }
            if (bytes != null && bytes > 0) {
                put("bytes", bytes)
            }
            if (decodeMs != null && decodeMs.isFinite() && decodeMs >= 0.0) {
                put("decodeMs", decodeMs)
            }
        }
        channel.request("remoteDesktop.ack", params)
    }

    /** Dispatches a single mouse, wheel, keyboard, or Unicode text input event to the host. */
    suspend fun input(viewerId: String, event: RemoteDesktopInputEvent) {
        channel.request(
            "remoteDesktop.input",
            buildJsonObject {
                put("viewerId", viewerId)
                put("event", event.toJson())
            },
        )
    }
}
