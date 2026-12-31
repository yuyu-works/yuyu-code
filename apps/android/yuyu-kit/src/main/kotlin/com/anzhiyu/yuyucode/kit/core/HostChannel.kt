package com.anzhiyu.yuyucode.kit.core

import com.anzhiyu.yuyucode.kit.client.PendingPublishes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

/** Internal placeholder key marking a binary upload slot inside RPC params. */
const val BINARY_UPLOAD_REF_KEY: String = "\$kettu_upload_ref"

/**
 * Builds a placeholder object for a binary payload carried in `binaryUploads` under [key].
 * Channels replace this object with `{"$stream": id}` after streaming the bytes to the host.
 */
fun binaryUploadRef(key: String): JsonObject =
    JsonObject(mapOf(BINARY_UPLOAD_REF_KEY to JsonPrimitive(key)))

/** Extracts the upload key if [element] is a placeholder created by [binaryUploadRef]. */
fun binaryUploadRefKey(element: JsonElement): String? {
    val obj = element as? JsonObject ?: return null
    if (obj.size != 1) return null
    val prim = obj[BINARY_UPLOAD_REF_KEY] as? JsonPrimitive ?: return null
    return if (prim.isString) prim.content else null
}

/** 主机端推送来的单条协议事件。 */
data class HostEvent(
    val name: String,
    val payload: JsonElement?,
    /** Its place among what this channel read, counted here and never sent; 0 when not counted. */
    val order: Long = 0L,
)

/** The answer to a request, and its place among the channel's events. */
class PlacedAnswer(
    val result: JsonElement?,
    /**
     * Events up to this [HostEvent.order] came before the answer started, later ones after it. Null
     * when the channel does not count.
     */
    val place: Long?,
)

/** A cancelled write that the channel removed before it ever had a connection. */
internal class CancelledBeforeSend(cause: CancellationException) : CancellationException(cause.message) {
    init { initCause(cause) }
}

/** Protocol-level error returned by a host RPC or Data Lane stream. */
class HostRpcException(
    val code: String,
    message: String,
    /** Fine-grained reason code carried in `error.data.reason`, if present. */
    val reason: String? = null,
    /** Optional localization/error key (`remoteDesktop.officialRelayRestricted`, `remoteDesktop.mainRelayRestricted`). */
    val key: String? = null,
    /** True when the operation was blocked by the official relay restriction policy. */
    officialRelayRestricted: Boolean = false,
    /** Structured NAT failure reason when an automatic P2P punch failed. */
    val p2pReason: P2pFailureReason? = null,
    /** Optional cooldown wait in milliseconds before the next automatic P2P attempt. */
    val retryAfterMs: Int? = null,
    val dataLaneAttempts: DataLaneAttempts? = null,
    /** What fills in the text of the [reason], carried in `error.data.params`. */
    val params: JsonObject? = null,
    /** Why the Marketplace refused, where the host passes that on, carried in `error.data.code`. */
    val marketCode: String? = null,
    /** Local transport evidence only. A host can itself return an offline error. */
    internal val notSent: Boolean = false,
    val importCode: String? = null,
) : Exception(message) {
    /** What the host wrote, for code that looks for something in it. */
    val hostMessage: String = message

    /**
     * In the app's language where the [reason] or the [marketCode] names a text this version has,
     * else as the host wrote it.
     */
    override val message: String
        get() = HostMessage.worded(null, reason, params)
            ?: HostMessage.worded(null, marketCode?.let { "market.code.$it" })
            ?: hostMessage

    val officialRelayRestricted: Boolean =
        officialRelayRestricted ||
            key == OFFICIAL_RELAY_RESTRICTED_KEY ||
            key == LEGACY_MAIN_RELAY_RESTRICTED_KEY

    /** True when Remote Desktop was blocked over an official relay (primary or regional) or P2P failed closed. */
    val isOfficialRelayRestricted: Boolean
        get() = officialRelayRestricted ||
            code == "restricted" ||
            key == OFFICIAL_RELAY_RESTRICTED_KEY ||
            key == LEGACY_MAIN_RELAY_RESTRICTED_KEY

    companion object {
        const val OFFICIAL_RELAY_RESTRICTED_KEY: String = "remoteDesktop.officialRelayRestricted"
        const val LEGACY_MAIN_RELAY_RESTRICTED_KEY: String = "remoteDesktop.mainRelayRestricted"

        // Client-side structured reason codes for locally constructed HostRpcException instances
        // so the app layer translates them by code instead of displaying raw English or Chinese.
        const val REASON_MALFORMED_RESPONSE: String = "malformed_response"
        const val REASON_HOST_OFFLINE: String = "host_offline"
        const val REASON_CONNECTION_DROPPED: String = "connection_dropped"
        const val REASON_UPDATE_HOST: String = "update_host"
        const val REASON_ATTACHMENT_TOO_LARGE: String = "attachment_too_large"
        const val REASON_REQUEST_TOO_LARGE: String = "request_too_large"
        const val REASON_INVALID_REQUEST: String = "invalid_request"
        const val REASON_EMPTY_DEVICE_NAME: String = "empty_device_name"
        const val REASON_HOST_ONLY_SETTING: String = "host_only_setting"
        const val REASON_FILE_NOT_FOUND: String = "file_not_found"
        const val REASON_FILE_ACCESS_DENIED: String = "file_access_denied"
        const val REASON_PATH_IS_DIRECTORY: String = "path_is_directory"
        const val REASON_ARTIFACT_FRAME_UNAVAILABLE: String = "artifact_frame_unavailable"
        const val REASON_PLUGINS_UNAVAILABLE: String = "plugins_unavailable"
        const val REASON_DATA_LANE_CLOSED: String = "data_lane_closed"
        const val REASON_DATA_LANE_UNAVAILABLE: String = "data_lane_unavailable"
        const val REASON_DATA_LANE_FORBIDDEN: String = "data_lane_forbidden"
        const val REASON_STREAM_LIMIT_REACHED: String = "stream_limit_reached"

        /** Parses a host JSON error payload (`{ code, message, key?, data? }`) into [HostRpcException]. */
        fun fromHostError(error: JsonElement?, fallbackMessage: String): HostRpcException {
            val code = error.str("code")
            val message = error.str("message")
            if (code == null || message == null) {
                return HostRpcException("internal", fallbackMessage, reason = REASON_MALFORMED_RESPONSE)
            }
            val data = error.obj("data")
            val key = error.str("key") ?: data.str("key")
            val officialFlag = data.bool("officialRelayRestricted")
                ?: data.bool("mainRelayRestricted")
                ?: false
            val p2pReason = P2pFailureReason.fromRawValue(data.str("p2pReason"))
            val retryAfterMs = data.int("retryAfterMs")
            return HostRpcException(
                code = code,
                message = message,
                reason = data.str("reason"),
                key = key,
                officialRelayRestricted = officialFlag,
                p2pReason = p2pReason,
                retryAfterMs = retryAfterMs,
                params = data.obj("params"),
                marketCode = data.str("code"),
                importCode = data.str("importCode"),
            )
        }
    }
}

/**
 * 客户端与 Kettu 主机之间的统一通道抽象。
 * 真实连接由 `RemoteChannel` 实现，单元测试与离线预览可由 `FixtureChannel` 替换。
 */
interface HostChannel {
    /** First publishes still awaiting confirmation on this pairing, including across sign-in. */
    val pendingPublishes: PendingPublishes? get() = null

    /** 向主机发送一次 RPC 请求并等待结果。 */
    suspend fun request(method: String, params: JsonObject = JsonObject(emptyMap())): JsonElement?

    /** Sends one request as [request] does, and tells the place of its answer among [events]. */
    suspend fun requestPlaced(method: String, params: JsonObject = JsonObject(emptyMap())): PlacedAnswer =
        PlacedAnswer(request(method, params), null)

    /** Sends an RPC request with an explicit JSON `null` params payload when supported. */
    suspend fun requestNull(method: String): JsonElement? = request(method)

    /**
     * Sends an RPC request whose [params] contain binary upload placeholders created with
     * [binaryUploadRef], mapped to their raw byte payloads in [binaryUploads].
     *
     * Real channels stream each payload via `stream.open` -> chunked binary frames -> `stream.end`
     * and substitute `{"$stream": id}` before sending the JSON-RPC request.
     */
    suspend fun request(
        method: String,
        params: JsonObject,
        binaryUploads: Map<String, ByteArray>,
    ): JsonElement? = request(method, params)

    /** 持续接收主机推送的异步事件流。 */
    val events: Flow<HostEvent>

    /** 通知通道当前是否支持某项扩展能力（来自 welcome.features）。 */
    fun hasFeature(feature: String): Boolean = true

    /** 上传二进制块（用于附件图片/文件传输），返回上传后的标识或元数据。 */
    suspend fun sendBinary(streamId: String, data: ByteArray): JsonElement? =
        request(
            "attachments.upload",
            jsonObj("streamId" to streamId, "size" to data.size),
        )
}
