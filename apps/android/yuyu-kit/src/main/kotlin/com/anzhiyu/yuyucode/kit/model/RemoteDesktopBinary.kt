package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strList
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.DataLaneRelayPolicy
import com.anzhiyu.yuyucode.kit.remote.DataLaneRouteKind
import com.anzhiyu.yuyucode.kit.remote.RdRelayRequest
import com.anzhiyu.yuyucode.kit.remote.RdNodeRef
import com.anzhiyu.yuyucode.kit.remote.RdDesktopTrace
import com.anzhiyu.yuyucode.kit.remote.RdWay
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.LaneTarget
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.isPrivateDirectHost
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

// Binary Data Lane protocol codecs (`rd/control` 4-byte BE length-prefixed UTF-8 JSON and
// `rd/video` 24-byte BE header + raw H.264/JPEG payload), immediate receive-ack backpressure
// scheduling, and `RemoteDesktopBinarySession` managing `rd/control` + `rd/video` over `ClientDataLane`.

const val REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY: String = "audio.listen"
const val REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY: String = "audio.mute"

/** Host-reported state for muting the remote computer's own speaker output. */
enum class RemoteDesktopMuteState(val rawValue: String) {
    OFF("off"),
    ON("on"),
    LOCAL("local"),
    UNSUPPORTED("unsupported"),
    ;

    companion object {
        fun fromRaw(raw: String?): RemoteDesktopMuteState? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

/** Wire constants for the binary Remote Desktop Data Lane protocol (`sh.kettu.remote-desktop`). */
object RemoteDesktopBinaryConstants {
    const val PLUGIN_ID: String = "sh.kettu.remote-desktop"
    const val CONTROL_CHANNEL: String = "rd/control"
    const val VIDEO_CHANNEL: String = "rd/video"
    const val CLIP_CHANNEL: String = "rd/clip"
    const val AUDIO_CHANNEL: String = "rd/audio"

    const val CONTROL_INIT_WINDOW: Int = 262_144
    const val VIDEO_INIT_WINDOW: Int = 1_048_576

    const val CONTROL_HEADER_BYTES: Int = 4
    const val MAX_CONTROL_MESSAGE_BYTES: Int = 65_536
    const val MAX_CONTROL_BUFFER_BYTES: Int = 524_288

    const val VIDEO_HEADER_BYTES: Int = 24
    const val VIDEO_PROTOCOL_VERSION: Int = 1
    const val MAX_VIDEO_PAYLOAD_BYTES: Int = 4_194_304
    const val MAX_VIDEO_BUFFER_BYTES: Int = VIDEO_INIT_WINDOW + VIDEO_HEADER_BYTES + MAX_VIDEO_PAYLOAD_BYTES
    const val MAX_DISPLAY_INDEX: Int = 15

    const val FLAG_CURSOR_INCLUDED: Int = 0x01
    const val FLAG_HARDWARE_ENCODED: Int = 0x02

    const val FRAME_KIND_H264_CONFIG: Int = 0x01
    const val FRAME_KIND_H264_KEY: Int = 0x02
    const val FRAME_KIND_H264_DELTA: Int = 0x03
    const val FRAME_KIND_JPEG: Int = 0x10

    /** Minimum interval between `video.requestKeyframe` recovery requests (300 ms). */
    const val KEYFRAME_RECOVERY_MIN_GAP_MS: Long = 300L

    /** Maximum queued frames in the decoder before deferring immediate receive-acks. */
    const val MAX_DECODER_QUEUE_BEFORE_ACK_DEFER: Int = 2
}

// ==================== Binary `rd/video` Packet Framing (24-byte BE Header) ====================

/** Decoded `rd/video` packet with its 24-byte Big-Endian header fields and raw payload (zero base64). */
data class RemoteDesktopVideoPacket(
    val kind: RemoteDesktopFrameKind,
    val displayIndex: Int,
    val cursorIncluded: Boolean,
    val hardwareEncoded: Boolean,
    val seq: UInt,
    val timestampUs: ULong,
    val width: Int,
    val height: Int,
    val payload: ByteArray,
) {
    /** Total wire byte size (24-byte header + raw payload length), reported in `video.ack.bytes`. */
    val wireByteCount: Int
        get() = RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES + payload.size

    /** Converts this binary packet into a [RemoteDesktopFrame] for the shared decoder pipeline. */
    fun asFrame(viewerId: String): RemoteDesktopFrame = RemoteDesktopFrame(
        viewerId = viewerId,
        kind = kind,
        displayIndex = displayIndex,
        seq = seq.toInt(),
        timestampUs = timestampUs.toLong(),
        width = width,
        height = height,
        cursorIncluded = cursorIncluded,
        hardwareEncoded = hardwareEncoded,
        data = payload,
    )

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is RemoteDesktopVideoPacket) return false
        return kind == other.kind &&
            displayIndex == other.displayIndex &&
            cursorIncluded == other.cursorIncluded &&
            hardwareEncoded == other.hardwareEncoded &&
            seq == other.seq &&
            timestampUs == other.timestampUs &&
            width == other.width &&
            height == other.height &&
            payload.contentEquals(other.payload)
    }

    override fun hashCode(): Int {
        var r = kind.hashCode()
        r = 31 * r + displayIndex
        r = 31 * r + cursorIncluded.hashCode()
        r = 31 * r + hardwareEncoded.hashCode()
        r = 31 * r + seq.hashCode()
        r = 31 * r + timestampUs.hashCode()
        r = 31 * r + width
        r = 31 * r + height
        r = 31 * r + payload.contentHashCode()
        return r
    }
}

/** Errors thrown when encoding or decoding binary `rd/video` or `rd/control` frames. */
class RemoteDesktopBinaryException(
    val reason: Reason,
    override val message: String,
) : Exception(message) {
    enum class Reason {
        INVALID_VERSION,
        INVALID_FRAME_KIND,
        INVALID_DISPLAY_INDEX,
        INVALID_DIMENSIONS,
        PAYLOAD_TOO_LARGE,
        INVALID_CONTROL_LENGTH,
        INVALID_CONTROL_JSON,
        TRUNCATED_FRAME,
    }
}

/** Stateless 24-byte Big-Endian `rd/video` and 4-byte Big-Endian `rd/control` wire codecs. */
object RemoteDesktopBinaryCodec {
    fun frameKindByte(kind: RemoteDesktopFrameKind): Int = when (kind) {
        RemoteDesktopFrameKind.CONFIG -> RemoteDesktopBinaryConstants.FRAME_KIND_H264_CONFIG
        RemoteDesktopFrameKind.KEY -> RemoteDesktopBinaryConstants.FRAME_KIND_H264_KEY
        RemoteDesktopFrameKind.DELTA -> RemoteDesktopBinaryConstants.FRAME_KIND_H264_DELTA
        RemoteDesktopFrameKind.JPEG -> RemoteDesktopBinaryConstants.FRAME_KIND_JPEG
    }

    fun frameKindFromByte(byte: Int): RemoteDesktopFrameKind? = when (byte and 0xff) {
        RemoteDesktopBinaryConstants.FRAME_KIND_H264_CONFIG -> RemoteDesktopFrameKind.CONFIG
        RemoteDesktopBinaryConstants.FRAME_KIND_H264_KEY -> RemoteDesktopFrameKind.KEY
        RemoteDesktopBinaryConstants.FRAME_KIND_H264_DELTA -> RemoteDesktopFrameKind.DELTA
        RemoteDesktopBinaryConstants.FRAME_KIND_JPEG -> RemoteDesktopFrameKind.JPEG
        else -> null
    }

    /** Encodes one `rd/video` packet into its exact 24-byte Big-Endian header + raw payload. */
    fun encodeVideoPacket(packet: RemoteDesktopVideoPacket): ByteArray {
        if (packet.displayIndex !in 0..RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.INVALID_DISPLAY_INDEX,
                "Invalid rd/video displayIndex ${packet.displayIndex}",
            )
        }
        if (packet.width !in 0..0xffff || packet.height !in 0..0xffff) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.INVALID_DIMENSIONS,
                "Invalid rd/video dimensions ${packet.width}x${packet.height}",
            )
        }
        if (packet.payload.size > RemoteDesktopBinaryConstants.MAX_VIDEO_PAYLOAD_BYTES) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.PAYLOAD_TOO_LARGE,
                "rd/video payload length ${packet.payload.size} exceeds limit",
            )
        }

        val out = ByteArray(RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES + packet.payload.size)
        out[0] = RemoteDesktopBinaryConstants.VIDEO_PROTOCOL_VERSION.toByte()
        out[1] = frameKindByte(packet.kind).toByte()
        out[2] = packet.displayIndex.toByte()
        var flags = 0
        if (packet.cursorIncluded) flags = flags or RemoteDesktopBinaryConstants.FLAG_CURSOR_INCLUDED
        if (packet.hardwareEncoded) flags = flags or RemoteDesktopBinaryConstants.FLAG_HARDWARE_ENCODED
        out[3] = flags.toByte()
        writeUInt32BE(out, 4, packet.seq)
        writeUInt64BE(out, 8, packet.timestampUs)
        writeUInt16BE(out, 16, packet.width)
        writeUInt16BE(out, 18, packet.height)
        writeUInt32BE(out, 20, packet.payload.size.toUInt())
        if (packet.payload.isNotEmpty()) {
            packet.payload.copyInto(out, destinationOffset = RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES)
        }
        return out
    }

    /** Decodes a complete single `rd/video` frame buffer. */
    fun decodeVideoPacket(data: ByteArray): RemoteDesktopVideoPacket {
        if (data.size < RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.TRUNCATED_FRAME,
                "Truncated rd/video frame",
            )
        }
        val header = parseVideoHeader(data, offset = 0, limit = data.size)
        val total = RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES + header.payloadLen
        if (data.size != total) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.TRUNCATED_FRAME,
                "Truncated rd/video frame: expected $total bytes, got ${data.size}",
            )
        }
        val payload = if (header.payloadLen == 0) {
            ByteArray(0)
        } else {
            data.copyOfRange(RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES, total)
        }
        return RemoteDesktopVideoPacket(
            kind = header.kind,
            displayIndex = header.displayIndex,
            cursorIncluded = header.cursorIncluded,
            hardwareEncoded = header.hardwareEncoded,
            seq = header.seq,
            timestampUs = header.timestampUs,
            width = header.width,
            height = header.height,
            payload = payload,
        )
    }

    internal data class ParsedVideoHeader(
        val kind: RemoteDesktopFrameKind,
        val displayIndex: Int,
        val cursorIncluded: Boolean,
        val hardwareEncoded: Boolean,
        val seq: UInt,
        val timestampUs: ULong,
        val width: Int,
        val height: Int,
        val payloadLen: Int,
    )

    internal fun parseVideoHeader(buffer: ByteArray, offset: Int, limit: Int): ParsedVideoHeader {
        if (limit - offset < RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.TRUNCATED_FRAME,
                "Truncated rd/video header",
            )
        }
        val version = buffer[offset].toInt() and 0xff
        if (version != RemoteDesktopBinaryConstants.VIDEO_PROTOCOL_VERSION) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.INVALID_VERSION,
                "Unsupported rd/video header version $version",
            )
        }
        val kindByte = buffer[offset + 1].toInt() and 0xff
        val kind = frameKindFromByte(kindByte) ?: throw RemoteDesktopBinaryException(
            RemoteDesktopBinaryException.Reason.INVALID_FRAME_KIND,
            "Unknown rd/video frameKind 0x${kindByte.toString(16)}",
        )
        val displayIndex = buffer[offset + 2].toInt() and 0xff
        if (displayIndex > RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.INVALID_DISPLAY_INDEX,
                "Invalid rd/video displayIndex $displayIndex",
            )
        }
        val flags = buffer[offset + 3].toInt() and 0xff
        val seq = readUInt32BE(buffer, offset + 4)
        val timestampUs = readUInt64BE(buffer, offset + 8)
        val width = readUInt16BE(buffer, offset + 16)
        val height = readUInt16BE(buffer, offset + 18)
        val payloadLenU = readUInt32BE(buffer, offset + 20)
        if (payloadLenU > RemoteDesktopBinaryConstants.MAX_VIDEO_PAYLOAD_BYTES.toUInt()) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.PAYLOAD_TOO_LARGE,
                "rd/video payload length $payloadLenU exceeds limit",
            )
        }
        return ParsedVideoHeader(
            kind = kind,
            displayIndex = displayIndex,
            cursorIncluded = (flags and RemoteDesktopBinaryConstants.FLAG_CURSOR_INCLUDED) != 0,
            hardwareEncoded = (flags and RemoteDesktopBinaryConstants.FLAG_HARDWARE_ENCODED) != 0,
            seq = seq,
            timestampUs = timestampUs,
            width = width,
            height = height,
            payloadLen = payloadLenU.toInt(),
        )
    }

    /** Encodes one JSON object into `uint32 BE` length (`1..65_536`) + UTF-8 JSON bytes for `rd/control`. */
    fun encodeControlMessage(value: JsonElement): ByteArray {
        val obj = value as? JsonObject ?: throw RemoteDesktopBinaryException(
            RemoteDesktopBinaryException.Reason.INVALID_CONTROL_JSON,
            "rd/control message must be a JSON object",
        )
        val body = YuyuJson.encodeToString(JsonObject.serializer(), obj).toByteArray(Charsets.UTF_8)
        if (body.isEmpty() || body.size > RemoteDesktopBinaryConstants.MAX_CONTROL_MESSAGE_BYTES) {
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.INVALID_CONTROL_LENGTH,
                "Invalid rd/control frame length ${body.size}",
            )
        }
        val out = ByteArray(RemoteDesktopBinaryConstants.CONTROL_HEADER_BYTES + body.size)
        writeUInt32BE(out, 0, body.size.toUInt())
        body.copyInto(out, destinationOffset = RemoteDesktopBinaryConstants.CONTROL_HEADER_BYTES)
        return out
    }

    internal fun writeUInt16BE(out: ByteArray, offset: Int, value: Int) {
        out[offset] = ((value ushr 8) and 0xff).toByte()
        out[offset + 1] = (value and 0xff).toByte()
    }

    internal fun writeUInt32BE(out: ByteArray, offset: Int, value: UInt) {
        out[offset] = ((value shr 24) and 0xffu).toByte()
        out[offset + 1] = ((value shr 16) and 0xffu).toByte()
        out[offset + 2] = ((value shr 8) and 0xffu).toByte()
        out[offset + 3] = (value and 0xffu).toByte()
    }

    internal fun writeUInt64BE(out: ByteArray, offset: Int, value: ULong) {
        writeUInt32BE(out, offset, (value shr 32).toUInt())
        writeUInt32BE(out, offset + 4, value.toUInt())
    }

    internal fun readUInt16BE(data: ByteArray, offset: Int): Int =
        ((data[offset].toInt() and 0xff) shl 8) or (data[offset + 1].toInt() and 0xff)

    internal fun readUInt32BE(data: ByteArray, offset: Int): UInt =
        ((data[offset].toInt() and 0xff).toUInt() shl 24) or
            ((data[offset + 1].toInt() and 0xff).toUInt() shl 16) or
            ((data[offset + 2].toInt() and 0xff).toUInt() shl 8) or
            (data[offset + 3].toInt() and 0xff).toUInt()

    internal fun readUInt64BE(data: ByteArray, offset: Int): ULong =
        (readUInt32BE(data, offset).toULong() shl 32) or readUInt32BE(data, offset + 4).toULong()
}

/** Streaming reassembler for arbitrary byte chunks arriving over `rd/video`. */
class RemoteDesktopVideoStreamDecoder(
    private val maxBufferBytes: Int = RemoteDesktopBinaryConstants.MAX_VIDEO_BUFFER_BYTES,
) {
    private var buffer = ByteArray(0)
    private var size = 0
    private var readOffset = 0

    fun push(chunk: ByteArray): List<RemoteDesktopVideoPacket> {
        if (chunk.isNotEmpty()) {
            append(chunk)
        }
        val packets = ArrayList<RemoteDesktopVideoPacket>()
        try {
            while (size - readOffset >= RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES) {
                val header = try {
                    RemoteDesktopBinaryCodec.parseVideoHeader(buffer, offset = readOffset, limit = size)
                } catch (e: RemoteDesktopBinaryException) {
                    reset()
                    throw e
                }
                val frameBytes = RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES + header.payloadLen
                if (size - readOffset < frameBytes) break

                val payloadStart = readOffset + RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES
                val payloadEnd = payloadStart + header.payloadLen
                val payload = if (header.payloadLen == 0) {
                    ByteArray(0)
                } else {
                    buffer.copyOfRange(payloadStart, payloadEnd)
                }
                readOffset += frameBytes
                packets.add(
                    RemoteDesktopVideoPacket(
                        kind = header.kind,
                        displayIndex = header.displayIndex,
                        cursorIncluded = header.cursorIncluded,
                        hardwareEncoded = header.hardwareEncoded,
                        seq = header.seq,
                        timestampUs = header.timestampUs,
                        width = header.width,
                        height = header.height,
                        payload = payload,
                    ),
                )
            }
        } finally {
            compactIfNeeded()
        }
        return packets
    }

    fun reset() {
        buffer = ByteArray(0)
        size = 0
        readOffset = 0
    }

    private fun append(chunk: ByteArray) {
        if (readOffset == size) {
            readOffset = 0
            size = 0
        }
        val remaining = size - readOffset
        val nextTotal = remaining.toLong() + chunk.size.toLong()
        if (nextTotal > maxBufferBytes.toLong()) {
            reset()
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.PAYLOAD_TOO_LARGE,
                "rd/video buffer size $nextTotal exceeds limit $maxBufferBytes",
            )
        }
        val nextTotalInt = nextTotal.toInt()
        if (size.toLong() + chunk.size.toLong() > buffer.size.toLong()) {
            if (nextTotalInt <= buffer.size) {
                if (remaining > 0) {
                    buffer.copyInto(buffer, destinationOffset = 0, startIndex = readOffset, endIndex = size)
                }
                size = remaining
                readOffset = 0
            } else {
                val doubled = (buffer.size.toLong() * 2L).coerceAtLeast(4096L)
                val targetCap = minOf(maxBufferBytes.toLong(), maxOf(nextTotal, doubled)).toInt()
                val next = ByteArray(targetCap)
                if (remaining > 0) {
                    buffer.copyInto(next, destinationOffset = 0, startIndex = readOffset, endIndex = size)
                }
                buffer = next
                size = remaining
                readOffset = 0
            }
        }
        chunk.copyInto(buffer, destinationOffset = size)
        size += chunk.size
    }

    private fun compactIfNeeded() {
        if (readOffset == size) {
            if (buffer.size > 256 * 1024) {
                buffer = ByteArray(0)
            }
            size = 0
            readOffset = 0
        } else if (readOffset >= 65_536 && readOffset * 2 >= size) {
            val remaining = size - readOffset
            buffer.copyInto(buffer, destinationOffset = 0, startIndex = readOffset, endIndex = size)
            size = remaining
            readOffset = 0
        }
    }
}

/** Streaming reassembler for 4-byte Big-Endian length-prefixed UTF-8 JSON objects over `rd/control`. */
class RemoteDesktopControlDecoder(
    private val maxBufferBytes: Int = RemoteDesktopBinaryConstants.MAX_CONTROL_BUFFER_BYTES,
) {
    private var buffer = ByteArray(0)
    private var size = 0
    private var readOffset = 0

    internal val bufferedBytes: Int
        get() = size - readOffset

    internal val bufferCapacity: Int
        get() = buffer.size

    fun push(chunk: ByteArray): List<JsonObject> {
        if (chunk.isNotEmpty()) {
            append(chunk)
        }
        val messages = ArrayList<JsonObject>()
        try {
            while (size - readOffset >= RemoteDesktopBinaryConstants.CONTROL_HEADER_BYTES) {
                val lengthU = RemoteDesktopBinaryCodec.readUInt32BE(buffer, readOffset)
                if (lengthU < 1u || lengthU > RemoteDesktopBinaryConstants.MAX_CONTROL_MESSAGE_BYTES.toUInt()) {
                    reset()
                    throw RemoteDesktopBinaryException(
                        RemoteDesktopBinaryException.Reason.INVALID_CONTROL_LENGTH,
                        "Invalid rd/control frame length $lengthU",
                    )
                }
                val length = lengthU.toInt()
                val frameBytes = RemoteDesktopBinaryConstants.CONTROL_HEADER_BYTES + length
                if (size - readOffset < frameBytes) break

                val bodyStart = readOffset + RemoteDesktopBinaryConstants.CONTROL_HEADER_BYTES
                // Advance past the framed slice before decoding so malformed payloads cannot wedge readOffset.
                readOffset += frameBytes
                val text = try {
                    Charsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(buffer, bodyStart, length))
                        .toString()
                } catch (_: Throwable) {
                    throw RemoteDesktopBinaryException(
                        RemoteDesktopBinaryException.Reason.INVALID_CONTROL_JSON,
                        "Invalid UTF-8 on rd/control",
                    )
                }
                val decoded = try {
                    YuyuJson.parseToJsonElement(text) as? JsonObject
                } catch (_: Throwable) {
                    null
                } ?: throw RemoteDesktopBinaryException(
                    RemoteDesktopBinaryException.Reason.INVALID_CONTROL_JSON,
                    "Invalid JSON object on rd/control",
                )
                if (length > RemoteDesktopCursorImage.MAX_BYTES && decoded.str("type") == "cursor.image") continue
                messages.add(decoded)
            }
        } finally {
            compactIfNeeded()
        }
        return messages
    }

    fun reset() {
        buffer = ByteArray(0)
        size = 0
        readOffset = 0
    }

    private fun append(chunk: ByteArray) {
        if (readOffset == size) {
            readOffset = 0
            size = 0
        }
        val remaining = size - readOffset
        val nextTotal = remaining.toLong() + chunk.size.toLong()
        if (nextTotal > maxBufferBytes.toLong()) {
            reset()
            throw RemoteDesktopBinaryException(
                RemoteDesktopBinaryException.Reason.PAYLOAD_TOO_LARGE,
                "rd/control buffer size $nextTotal exceeds limit $maxBufferBytes",
            )
        }
        val nextTotalInt = nextTotal.toInt()
        if (size.toLong() + chunk.size.toLong() > buffer.size.toLong()) {
            if (nextTotalInt <= buffer.size) {
                if (remaining > 0) {
                    buffer.copyInto(buffer, destinationOffset = 0, startIndex = readOffset, endIndex = size)
                }
                size = remaining
                readOffset = 0
            } else {
                val doubled = (buffer.size.toLong() * 2L).coerceAtLeast(1024L)
                val targetCap = minOf(maxBufferBytes.toLong(), maxOf(nextTotal, doubled)).toInt()
                val next = ByteArray(targetCap)
                if (remaining > 0) {
                    buffer.copyInto(next, destinationOffset = 0, startIndex = readOffset, endIndex = size)
                }
                buffer = next
                size = remaining
                readOffset = 0
            }
        }
        chunk.copyInto(buffer, destinationOffset = size)
        size += chunk.size
    }

    private fun compactIfNeeded() {
        if (readOffset == size) {
            if (buffer.size > 65_536) {
                buffer = ByteArray(0)
            }
            size = 0
            readOffset = 0
        } else if (readOffset >= 16_384 && readOffset * 2 >= size) {
            val remaining = size - readOffset
            buffer.copyInto(buffer, destinationOffset = 0, startIndex = readOffset, endIndex = size)
            size = remaining
            readOffset = 0
        }
    }
}

// ==================== Typed `rd/control` Messages ====================

/** Control messages sent from viewer to host over the binary Data Lane `rd/control` stream. */
sealed class RemoteDesktopViewerToHostControl {
    data class Input(val event: RemoteDesktopInputEvent) : RemoteDesktopViewerToHostControl() {
        internal var delivery = event.pasteDelivery
    }
    data class VideoAck(
        val seq: Int,
        val recvAtUs: Long? = null,
        val bytes: Int? = null,
        val decodeMs: Double? = null,
    ) : RemoteDesktopViewerToHostControl()
    data class VideoPause(val paused: Boolean) : RemoteDesktopViewerToHostControl()
    data object VideoRequestKeyframe : RemoteDesktopViewerToHostControl()
    data class SessionSetQuality(val quality: RemoteDesktopQuality) : RemoteDesktopViewerToHostControl()
    data class SessionSelectDisplay(val displayIndex: Int) : RemoteDesktopViewerToHostControl()
    data class SessionSetMode(val mode: RemoteDesktopMode) : RemoteDesktopViewerToHostControl()
    data class SessionSetLocalCursor(val localCursor: Boolean) : RemoteDesktopViewerToHostControl()
    data class SessionSetPrivacy(val on: Boolean) : RemoteDesktopViewerToHostControl()
    data class AudioMute(val on: Boolean) : RemoteDesktopViewerToHostControl()
    data object SessionTakeOver : RemoteDesktopViewerToHostControl()
    data class SessionPing(val id: Int, val sentAtMs: Long) : RemoteDesktopViewerToHostControl()
    data class Clipboard(val part: RemoteDesktopClipboardPart) : RemoteDesktopViewerToHostControl()
    internal class ClipboardTarget(val id: Long, val delivery: MuxStream.Frame) : RemoteDesktopViewerToHostControl()

    internal val isSetting: Boolean
        get() = this is SessionSetQuality || this is SessionSetLocalCursor ||
            this is SessionSelectDisplay || this is VideoPause

    fun toJson(): JsonObject = when (this) {
        is Input -> buildJsonObject {
            put("type", "input")
            put("event", event.toJson())
        }
        is VideoAck -> buildJsonObject {
            put("type", "video.ack")
            put("seq", seq.toUInt().toLong())
            if (recvAtUs != null && recvAtUs >= 0L) put("recvAtUs", recvAtUs)
            if (bytes != null && bytes > 0) put("bytes", bytes)
            if (decodeMs != null && decodeMs.isFinite() && decodeMs >= 0.0) put("decodeMs", decodeMs)
        }
        is VideoPause -> buildJsonObject {
            put("type", "video.pause")
            put("paused", paused)
        }
        VideoRequestKeyframe -> buildJsonObject {
            put("type", "video.requestKeyframe")
        }
        is SessionSetQuality -> buildJsonObject {
            put("type", "session.setQuality")
            put("quality", quality.rawValue)
        }
        is SessionSelectDisplay -> buildJsonObject {
            put("type", "session.selectDisplay")
            put("displayIndex", displayIndex)
        }
        is SessionSetMode -> buildJsonObject {
            put("type", "session.setMode")
            put("mode", mode.rawValue)
        }
        is SessionSetLocalCursor -> buildJsonObject {
            put("type", "session.setLocalCursor")
            put("localCursor", localCursor)
        }
        is SessionSetPrivacy -> buildJsonObject {
            put("type", "session.setPrivacy")
            put("on", on)
        }
        is AudioMute -> buildJsonObject {
            put("type", REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY)
            put("on", on)
        }
        SessionTakeOver -> buildJsonObject {
            put("type", "session.takeOver")
        }
        is SessionPing -> buildJsonObject {
            put("type", "session.ping")
            put("id", id)
            put("sentAtMs", sentAtMs)
        }
        is Clipboard -> part.toJson()
        is ClipboardTarget -> buildJsonObject {
            put("type", "clipboard.target")
            put("id", id)
        }
    }
}

/** Control messages sent from host to viewer over the binary Data Lane `rd/control` stream. */
sealed class RemoteDesktopHostToViewerControl {
    data class SessionReady(
        val viewerId: String,
        val mode: RemoteDesktopMode?,
        val displays: List<RemoteDesktopDisplay>,
        val activeDisplayIndex: Int,
        val codec: RemoteDesktopCodec,
        val hardware: Boolean,
        val width: Int,
        val height: Int,
        val activeController: RemoteDesktopControllerInfo?,
        val agentOperator: RemoteDesktopAgentOperator?,
        /** As in [RemoteDesktopOpenResult.capabilities]. */
        val capabilities: List<String> = emptyList(),
        /** The computer shares its clipboard with the device that controls it. */
        val clipboard: Boolean = false,
        val displaysKnown: Boolean = true,
    ) : RemoteDesktopHostToViewerControl()

    data class DisplaysChanged(
        val displays: List<RemoteDesktopDisplay>,
        val activeDisplayIndex: Int,
    ) : RemoteDesktopHostToViewerControl()

    data class CursorState(val cursor: RemoteDesktopCursorState) : RemoteDesktopHostToViewerControl()
    data class CursorImage(val image: RemoteDesktopCursorImage) : RemoteDesktopHostToViewerControl()

    data class ModeChanged(
        val viewerId: String,
        val mode: RemoteDesktopMode,
        val activeController: RemoteDesktopControllerInfo?,
    ) : RemoteDesktopHostToViewerControl()

    data class PrivacyChanged(
        val state: RemoteDesktopPrivacy.State,
        val removable: Boolean,
    ) : RemoteDesktopHostToViewerControl()

    data class AudioMuteState(
        val state: RemoteDesktopMuteState,
        val requested: Boolean,
        val denied: Boolean = false,
    ) : RemoteDesktopHostToViewerControl()

    data class Notice(
        val code: String,
        val message: String,
        val afterSeq: Long? = null,
    ) : RemoteDesktopHostToViewerControl()

    data class SessionStats(val stats: RemoteDesktopSessionStats) : RemoteDesktopHostToViewerControl()

    data class SessionClosed(
        val viewerId: String,
        val reason: String,
    ) : RemoteDesktopHostToViewerControl()

    data class SessionPong(
        val id: Int,
        val sentAtMs: Long,
        val hostTimeMs: Long,
    ) : RemoteDesktopHostToViewerControl()

    data class Clipboard(val part: RemoteDesktopClipboardPart) : RemoteDesktopHostToViewerControl()

    /** Something was copied there that is too long to be carried over. */
    data object ClipboardLong : RemoteDesktopHostToViewerControl()
    data class ClipboardImage(val status: String, val id: Long?) : RemoteDesktopHostToViewerControl()

    data class Unknown(val type: String) : RemoteDesktopHostToViewerControl()

    companion object {
        fun fromJson(obj: JsonObject): RemoteDesktopHostToViewerControl? {
            val type = obj.str("type") ?: return null
            return when (type) {
                "session.ready" -> {
                    val viewerId = obj.str("viewerId") ?: return null
                    val mode = obj.str("mode")?.let { raw ->
                        RemoteDesktopMode.entries.firstOrNull { it.rawValue == raw }
                    }
                    val displays = RemoteDesktopDisplay.listFromJson(obj.arr("displays"))
                    val activeDisplayIndex = obj.int("activeDisplayIndex") ?: 0
                    val codec = RemoteDesktopCodec.fromRaw(obj.str("codec"))
                    val hardware = obj.bool("hardware") ?: obj.bool("hardwareEncoder") ?: false
                    val width = obj.int("width") ?: 0
                    val height = obj.int("height") ?: 0
                    val activeController = obj["activeController"]?.takeIf { it !is JsonNull }?.let {
                        RemoteDesktopControllerInfo.fromJson(it as? JsonObject)
                    }
                    val agentOperator = obj["agentOperator"]?.takeIf { it !is JsonNull }?.let {
                        RemoteDesktopAgentOperator.fromJson(it as? JsonObject)
                    }
                    SessionReady(
                        viewerId = viewerId,
                        mode = mode,
                        displaysKnown = obj.arr("displays") != null,
                        displays = displays,
                        activeDisplayIndex = activeDisplayIndex,
                        codec = codec,
                        hardware = hardware,
                        width = width,
                        height = height,
                        activeController = activeController,
                        agentOperator = agentOperator,
                        capabilities = obj.strList("capabilities"),
                        clipboard = obj.bool("clipboard") == true,
                    )
                }
                "displays.changed" -> {
                    val arr = obj.arr("displays") ?: return null
                    DisplaysChanged(
                        displays = RemoteDesktopDisplay.listFromJson(arr),
                        activeDisplayIndex = obj.int("activeDisplayIndex") ?: 0,
                    )
                }
                "cursor.image" -> RemoteDesktopCursorImage.fromJson(obj)?.let(::CursorImage)
                "cursor.state" -> {
                    val x = obj.double("x")?.takeIf { it.isFinite() } ?: return null
                    val y = obj.double("y")?.takeIf { it.isFinite() } ?: return null
                    CursorState(
                        RemoteDesktopCursorState(
                            x = x.coerceIn(0.0, 1.0),
                            y = y.coerceIn(0.0, 1.0),
                            visible = obj.bool("visible") ?: true,
                            shape = obj.str("shape") ?: "arrow",
                            image = RemoteDesktopCursorImage.identifier(obj["image"]),
                        ),
                    )
                }
                "mode.changed" -> {
                    val viewerId = obj.str("viewerId") ?: return null
                    val modeRaw = obj.str("mode") ?: return null
                    val mode = RemoteDesktopMode.entries.firstOrNull { it.rawValue == modeRaw } ?: return null
                    val controller = obj["activeController"]?.takeIf { it !is JsonNull }?.let {
                        RemoteDesktopControllerInfo.fromJson(it as? JsonObject)
                    }
                    ModeChanged(viewerId = viewerId, mode = mode, activeController = controller)
                }
                "privacy.changed" -> PrivacyChanged(
                    state = when (obj.str("state")) {
                        "on" -> RemoteDesktopPrivacy.State.ON
                        "failed" -> RemoteDesktopPrivacy.State.FAILED
                        else -> RemoteDesktopPrivacy.State.OFF
                    },
                    removable = obj["removable"] == JsonPrimitive(true),
                )
                "audio.mute.state" -> {
                    val state = RemoteDesktopMuteState.fromRaw(obj.str("state")) ?: return null
                    val requested = when (obj["requested"]) {
                        JsonPrimitive(true) -> true
                        JsonPrimitive(false) -> false
                        else -> return null
                    }
                    val denied = if ("denied" in obj) {
                        if (obj["denied"] == JsonPrimitive(true)) true else return null
                    } else {
                        false
                    }
                    AudioMuteState(state = state, requested = requested, denied = denied)
                }
                "notice" -> {
                    val code = obj.str("code") ?: return null
                    Notice(code, obj.str("message") ?: "", obj.captureSequence("afterSeq"))
                }
                "session.stats" -> SessionStats(RemoteDesktopSessionStats.fromJson(obj))
                "session.closed" -> SessionClosed(
                    viewerId = obj.str("viewerId") ?: "",
                    reason = obj.str("reason") ?: "host_disconnected",
                )
                "session.pong" -> {
                    val id = obj.int("id") ?: return null
                    val sentAtMs = obj.long("sentAtMs") ?: obj.double("sentAtMs")?.toLong() ?: 0L
                    val hostTimeMs = obj.long("hostTimeMs") ?: obj.double("hostTimeMs")?.toLong() ?: 0L
                    SessionPong(id = id, sentAtMs = sentAtMs, hostTimeMs = hostTimeMs)
                }
                "clipboard" -> RemoteDesktopClipboardPart.fromJson(obj)?.let(::Clipboard)
                "clipboard.long" -> ClipboardLong
                "clipboard.image" -> {
                    val status = obj.str("status") ?: return null
                    if (status !in listOf("large", "stored", "pasted")) return null
                    val id = if ("id" in obj) {
                        if ((obj["id"] as? JsonPrimitive)?.isString != false) return null
                        obj.long("id")?.takeIf { it in 0..0xffffffffL } ?: return null
                    } else null
                    ClipboardImage(status, id)
                }
                else -> Unknown(type = type)
            }
        }
    }
}

// ==================== Immediate Receive-Ack Backpressure Scheduler ====================

/**
 * Schedules immediate monotonic receive-acks on video packet arrival and defers only when
 * decoder queue backlog exceeds [maxQueueDepth] (default 2 frames).
 */
class RemoteDesktopReceiveAckScheduler(
    val maxQueueDepth: Int = RemoteDesktopBinaryConstants.MAX_DECODER_QUEUE_BEFORE_ACK_DEFER,
) {
    data class Ack(
        val seq: Int,
        val recvAtUs: Long,
        val bytes: Int,
    )

    private val effectiveMax: Int = maxQueueDepth.coerceAtLeast(0)
    private val lock = Any()
    private val deferred = ArrayDeque<Ack>()

    val deferredCount: Int
        get() = synchronized(lock) { deferred.size }

    /**
     * Handles a newly received video packet. Returns acks to transmit immediately (typically `[ack]`,
     * or empty if [decoderQueueDepth] > [maxQueueDepth] so ack is deferred as gentle backpressure).
     */
    fun onPacketReceived(
        seq: Int,
        recvAtUs: Long,
        bytes: Int,
        decoderQueueDepth: Int,
    ): List<Ack> = synchronized(lock) {
        val ack = Ack(seq = seq, recvAtUs = recvAtUs, bytes = bytes)
        if (decoderQueueDepth <= effectiveMax) {
            if (deferred.isEmpty()) {
                return@synchronized listOf(ack)
            }
            val ready = ArrayList<Ack>(deferred.size + 1)
            ready.addAll(deferred)
            deferred.clear()
            ready.add(ack)
            return@synchronized ready
        }
        if (deferred.size >= 64) {
            deferred.removeFirst()
        }
        deferred.addLast(ack)
        emptyList()
    }

    /** Flushes deferred receive-acks once [decoderQueueDepth] drops back to `<= maxQueueDepth`. */
    fun onDecoderQueueDrained(decoderQueueDepth: Int): List<Ack> = synchronized(lock) {
        if (decoderQueueDepth > effectiveMax || deferred.isEmpty()) return@synchronized emptyList()
        val ready = deferred.toList()
        deferred.clear()
        ready
    }

    fun reset() = synchronized(lock) {
        deferred.clear()
    }
}

// ==================== Binary Viewer Session (`rd/control` + `rd/video`) ====================

/** Parameters passed when opening a binary Data Lane Remote Desktop viewer session. */
data class RemoteDesktopBinaryOpenParams(
    val mode: RemoteDesktopMode = RemoteDesktopMode.CONTROL,
    val takeOver: Boolean = false,
    val quality: RemoteDesktopQuality? = null,
    val codec: RemoteDesktopCodec? = null,
    val displayIndex: Int? = null,
    val mapPrimaryModifier: Boolean? = null,
    val localCursor: Boolean? = true,
    /** This device can take part in sharing the clipboard. */
    val clipboard: Boolean = false,
    val bypassP2pBackoff: Boolean = false,
    val languageTag: String = java.util.Locale.getDefault().toLanguageTag(),
    val replaces: String? = null,
    val lastRoute: RemoteDesktopRouteKind? = null,
    val lastNode: RdNodeRef? = null,
    val switchTo: RdNodeRef? = null,
    val trace: RdDesktopTrace? = null,
    val displayHint: (() -> Int?)? = null,
    /** Null skips the node altogether, including previously approved nodes. */
    val confirmRdRelay: (suspend (String) -> Boolean)? = { false },
    val media: RemoteDesktopMediaFactory? = null,
    val metered: () -> Boolean = { false },
    val mediaCostChanges: Flow<Unit> = emptyFlow(),
    val mediaChanged: (Boolean) -> Unit = {},
    val mediaNow: () -> Long = { System.nanoTime() / 1_000_000 },
    val mediaRetryDelay: suspend (Long) -> Unit = { delay(it) },
)

/** Inbound lifecycle, control, and binary video events emitted by [RemoteDesktopBinarySession]. */
sealed class RemoteDesktopBinaryInbound {
    enum class Phase {
        CONNECTING,
        P2P,
        LIVE,
    }

    data object Asking : RemoteDesktopBinaryInbound()
    data class PhaseChanged(
        val phase: Phase,
        val routeKind: RemoteDesktopRouteKind?,
        val rdNodeName: String? = null,
    ) : RemoteDesktopBinaryInbound()
    // Most control messages have no viewer ID on the wire. A different candidate can be
    // opening by the time the UI reads them from this session's queue.
    data class Control(
        val message: RemoteDesktopHostToViewerControl,
        val sourceViewerId: String? = null,
    ) : RemoteDesktopBinaryInbound()
    /** Retired media events release their payload even while the UI is suspended. */
    class Video internal constructor(
        packet: RemoteDesktopVideoPacket,
        val current: (() -> Boolean)?,
        private val release: ((Video) -> Unit)?,
    ) : RemoteDesktopBinaryInbound() {
        constructor(packet: RemoteDesktopVideoPacket) : this(packet, null, null)
        @Volatile var packet: RemoteDesktopVideoPacket? = packet
            private set

        fun processed() { release?.invoke(this) }
        internal fun discard() { packet = null }
    }
    data object ResetDecoder : RemoteDesktopBinaryInbound()
    /** Older host without `"data-lane"` on a non-official-relay route; caller may fall back to legacy RPC. */
    data class FallbackRpc(val routeKind: RemoteDesktopRouteKind, val replaces: String? = null) : RemoteDesktopBinaryInbound()
    data class Error(val error: HostRpcException) : RemoteDesktopBinaryInbound()
    data class Closed(
        val reason: String?,
        val transportDropped: Boolean,
        val routeKind: RemoteDesktopRouteKind?,
    ) : RemoteDesktopBinaryInbound()
}

/**
 * Manages one binary Remote Desktop viewer session (`rd/control` + `rd/video`) over an encrypted
 * [ClientDataLane], using direct, P2P, self-hosted or viewer-bound dedicated transport.
 */
class RemoteDesktopBinarySession internal constructor(
    viewerId: String,
    private var readsReplaces: Boolean = false,
) {
    @Volatile var viewerId: String = viewerId
        private set
    private val lock = Any()
    private var _closed: Boolean = false
    private var deciding = false
    private var controlReader: Job? = null
    private var hostAnswers: (suspend () -> Boolean)? = null
    @Volatile var viewerToReplace: String? = null
        private set
    @Volatile var replacing = false
        private set
    @Volatile var node: RdNodeRef? = null
        private set
    private val early = mutableListOf<RemoteDesktopViewerToHostControl>()
    private var _routeKind: RemoteDesktopRouteKind? = null
    private var lane: ClientDataLane? = null
    val supportsMedia: Boolean get() = synchronized(lock) { lane?.supportsDesktopMedia == true }
    private var ownsLane: Boolean = false
    private var controlStream: MuxStream? = null
    private var videoStream: MuxStream? = null
    private var pairLive = false
    private var media: RemoteDesktopMediaPath? = null

    /** Called only for an actual presentation, never a skipped decoder output. */
    fun pictureShown() { synchronized(lock) { media?.pictureShown() } }

    private var changingVideo = false

    fun networkChanged() {
        synchronized(lock) {
            media?.reset()
            refreshVideoLocked()
        }
    }

    // The host pairs its new video sink before acknowledging the open. Fence the
    // old reader before sending the request, even if its close arrives first.
    private fun refreshVideoLocked(resetMediaOnChange: Boolean = false) {
        val current = media ?: return
        val control = controlStream ?: return
        val previous = videoStream ?: return
        val path = lane ?: return
        if (changingVideo || _closed || deciding || current.displayWait != null) return
        if (!current.retiredVideo && current.budget() == current.capped) return
        if (resetMediaOnChange) current.reset()
        changingVideo = true
        audio?.bindVideo(null)
        clip?.bindVideo(null)
        val route = RemoteDesktopRouteKind.fromDataLaneRoute(path.routeKind)
        registerJob(rdBinaryScope.launch {
            while (true) {
                val next = try {
                    installVideo(path, control, previous, current)
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (_: Exception) {
                    // A rejected replacement does not end the viewer or its controls.
                    if (isClosed || path.isClosed || control.isClosed) return@launch
                    delay(1000)
                    continue
                }
                readVideoLoop(next, route)
                return@launch
            }
        })
    }

    private suspend fun installVideo(
        path: ClientDataLane,
        control: MuxStream,
        previous: MuxStream?,
        optional: RemoteDesktopMediaPath?,
    ): MuxStream {
        fun checkOwner() {
            if (_closed || deciding || controlStream !== control || control.isClosed ||
                videoStream !== previous || media !== optional
            ) throw HostRpcException("unavailable", "Control stream ended")
        }
        while (true) {
            currentCoroutineContext().ensureActive()
            val revision: Int?
            val capped: Boolean
            val waiting = synchronized(lock) {
                checkOwner()
                revision = optional?.videoRevision
                capped = optional?.budget() == true
                // An initial open must still reach Live so the viewer can offer the remaining displays.
                if (previous == null) null else optional?.displayWait
            }
            if (waiting != null) {
                waiting.await()
                continue
            }
            val stream = path.openStream(
                target = LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, RemoteDesktopBinaryConstants.VIDEO_CHANNEL),
                initWindow = RemoteDesktopBinaryConstants.VIDEO_INIT_WINDOW,
                meta = buildJsonObject {
                    put("viewerId", viewerId)
                    if (optional != null) put("media", true)
                    if (capped) put("maxBitrateBps", 4_000_000)
                },
            )
            var adopted = false
            try {
                currentCoroutineContext().ensureActive()
                synchronized(lock) {
                    checkOwner()
                    val openingWithoutDisplay = previous == null && optional?.displayWait != null
                    if ((!openingWithoutDisplay && optional?.videoRevision != revision) ||
                        optional != null && capped != optional.budget()
                    ) {
                        return@synchronized
                    }
                    optional?.installedVideo()
                    optional?.capped = capped
                    if (previous == null) {
                        audio = RemoteDesktopAudioPath(path, viewerId, control, stream)
                        node = path.rdNode
                        viewerToReplace = viewerId
                        early.clear()
                    } else {
                        audio?.bindVideo(stream)
                        clip?.bindVideo(stream)
                    }
                    videoStream = stream
                    changingVideo = false
                    openClipLocked()
                    adopted = true
                }
            } finally {
                if (!adopted) stream.cancel()
            }
            if (adopted) {
                previous?.cancel()
                return stream
            }
        }
    }

    private var imagesAllowed = false
    @Volatile private var clip: RemoteDesktopClipPath? = null
    val clipPath: RemoteDesktopClipPath?
        get() = synchronized(lock) { if (_closed || deciding || !imagesAllowed) null else clip }

    private fun openClipLocked() {
        if (_closed || deciding || changingVideo || clip != null || !imagesAllowed) return
        val control = controlStream?.takeUnless { it.isClosed || it.isRemoteEnded } ?: return
        val video = videoStream?.takeUnless { it.isClosed } ?: return
        val path = lane ?: return
        val queue = outbound ?: return
        clip = RemoteDesktopClipPath(rdBinaryScope, path, viewerId, control, video) { marker ->
            synchronized(lock) {
                !_closed && !deciding && imagesAllowed && outbound === queue && queue.trySend(marker).isSuccess
            }
        }
    }

    private var audioAllowed = false
    private var audioMuteAllowed = false
    private var audio: RemoteDesktopAudioPath? = null

    // Either session.ready or the video acknowledgement may arrive first.
    val audioPath: RemoteDesktopAudioPath?
        get() = synchronized(lock) {
            if (_closed || deciding || !audioAllowed || controlStream?.isClosed != false ||
                (!changingVideo && videoStream?.isClosed != false)
            ) return@synchronized null
            audio
        }

    private val jobs = ArrayList<Job>()

    private val eventChannel = Channel<RemoteDesktopBinaryInbound>(Channel.UNLIMITED)
    private var outbound: Channel<RemoteDesktopViewerToHostControl>? = null
    // Kept across close so the page can recover decisions still waiting in its event queue.
    @Volatile var pendingMode: RemoteDesktopMode? = null
        private set
    @Volatile var closeReason: String? = null
        private set

    val events: ReceiveChannel<RemoteDesktopBinaryInbound>
        get() = eventChannel

    val routeKind: RemoteDesktopRouteKind?
        get() = synchronized(lock) { _routeKind }

    val isClosed: Boolean
        get() = synchronized(lock) { _closed }

    // The video child registers its stream for teardown before openPair resumes and publishes LIVE.
    val canSwitchNode: Boolean
        get() = synchronized(lock) { pairLive && !_closed && !deciding }

    /** Queues a fire-and-forget `rd/control` message to be written in strict FIFO order. */
    fun send(message: RemoteDesktopViewerToHostControl) {
        synchronized(lock) {
            if (_closed) return
            if (message is RemoteDesktopViewerToHostControl.AudioMute && !audioMuteAllowed) return
            if (message is RemoteDesktopViewerToHostControl.SessionSetMode) pendingMode = message.mode
            if (message == RemoteDesktopViewerToHostControl.SessionTakeOver) pendingMode = RemoteDesktopMode.CONTROL
            if (videoStream == null && message.isSetting) early.add(message)
            val path = media
            val accepted = if (path == null) message else path.take(message) ?: return
            outbound?.trySend(accepted)
            if (message is RemoteDesktopViewerToHostControl.SessionSetQuality ||
                message is RemoteDesktopViewerToHostControl.SessionSelectDisplay
            ) refreshVideoLocked()
        }
    }

    /** Closes both streams, cancels pending jobs, and tears down the owned Data Lane. */
    fun close() {
        closeWithEvent(null)
    }

    private fun closeWithEvent(event: RemoteDesktopBinaryInbound?) {
        val teardown = synchronized(lock) {
            if (_closed) return@synchronized null
            _closed = true
            closeReason = when (event) {
                is RemoteDesktopBinaryInbound.Control ->
                    (event.message as? RemoteDesktopHostToViewerControl.SessionClosed)?.reason
                is RemoteDesktopBinaryInbound.Closed -> event.reason
                is RemoteDesktopBinaryInbound.Error -> event.error.desktopReason()
                else -> null
            } ?: closeReason ?: controlStream?.finalError?.desktopReason()
            captureTeardownLocked()
        } ?: return

        if (event != null) {
            eventChannel.trySend(event)
        }
        teardownResources(teardown)
    }

    private suspend fun closeOnStreamClosed(
        error: HostRpcException?, routeKind: RemoteDesktopRouteKind, video: MuxStream? = null,
    ) {
        // Drain any final session.closed before a simultaneous video close wins.
        if (video != null && controlStream?.isClosed == true) controlReader?.join()
        val (path, sound) = synchronized(lock) {
            if (_closed || deciding) return
            if (video != null && (changingVideo || video !== videoStream || media?.retiredVideo == true)) return
            deciding = true
            media?.close()
            media = null
            (lane ?: return) to audio
        }
        // The host probe can take longer than a sound retry. Retire the old viewer first.
        clip?.retire()
        sound?.retire()
        val cause = listOfNotNull(error, controlStream?.finalError, videoStream?.finalError)
            .firstOrNull { it.desktopReason() != null } ?: error
        if (cause?.isOfficialRelayRestricted == true) return closeWithEvent(RemoteDesktopBinaryInbound.Error(cause))
        val end = fate(path, cause, live = true)
        closeWithEvent(end.copy(routeKind = routeKind))
    }

    private suspend fun fate(path: ClientDataLane, error: HostRpcException?, live: Boolean): RemoteDesktopBinaryInbound.Closed {
        error?.desktopReason()?.let { return RemoteDesktopBinaryInbound.Closed(it, false, null) }
        if (path.rdWithdrawn || path.closingReason?.let { !it.reconnects || it == ClosingReason.REMOTE_OFF } == true) {
            return RemoteDesktopBinaryInbound.Closed(null, false, null)
        }
        val hasLine = (live && !path.isClosed || path.rdStreamEnded) &&
            error?.hostMessage?.startsWith("Failed writing to stream ") != true
        return desktopStreamEnd(error, path.rdCloseCode, hasLine, readsReplaces) {
            val probe = hostAnswers ?: return@desktopStreamEnd false
            emit(RemoteDesktopBinaryInbound.Asking)
            probe()
        }
    }

    private fun captureTeardownLocked(): Teardown {
        media?.close()
        media = null
        val info = Teardown(jobs.toList(), controlStream, videoStream, audio, clip, lane, ownsLane)
        jobs.clear()
        controlStream = null
        videoStream = null
        audio = null
        clip = null
        lane = null
        ownsLane = false
        return info
    }

    private fun teardownResources(teardown: Teardown) {
        outbound?.close()
        for (job in teardown.jobs) job.cancel()
        teardown.clip?.retire()
        teardown.audio?.retire()
        teardown.video?.cancel()
        teardown.control?.cancel()
        if (teardown.ownsLane) {
            teardown.lane?.close()
        }
        eventChannel.close()
    }

    private suspend fun runDial(remote: RemoteChannel, params: RemoteDesktopBinaryOpenParams) {
        val ctx = remote.dataLaneContext()
        if (isClosed) return

        readsReplaces = "remote-desktop-replaces" in ctx.hostFeatures
        fun fallback() = RemoteDesktopBinaryInbound.FallbackRpc(
            allowedRouteFor(ctx.currentReach, ctx.isOnOfficialRelay), params.forHost(readsReplaces).replaces,
        )
        // Legacy host without `"data-lane"`: ONLY permit RPC fallback when not on a blocked RD relay tier.
        if (params.switchTo == null && ctx.isConnected && !ctx.supportsDataLane && !ctx.isOnBlockedRdRelay) {
            closeWithEvent(fallback())
            return
        }

        val initialPhase = if (ctx.isOnBlockedRdRelay) {
            RemoteDesktopBinaryInbound.Phase.P2P
        } else {
            RemoteDesktopBinaryInbound.Phase.CONNECTING
        }
        emit(RemoteDesktopBinaryInbound.PhaseChanged(initialPhase, routeKind = null))

        hostAnswers = { remote.desktopAnswers(ctx.rdSession) }
        viewerToReplace = params.replaces
        val request = RdRelayRequest(viewerId, params.confirmRdRelay, languageTag = params.languageTag) {}
        request.trace = params.trace
        request.lastNode = params.lastNode
        request.switchTo = params.switchTo
        request.lastWay = when (params.lastRoute) {
            RemoteDesktopRouteKind.P2P -> RdWay.PUNCH
            RemoteDesktopRouteKind.RD_RELAY -> RdWay.NODE
            RemoteDesktopRouteKind.OWN_RELAY, RemoteDesktopRouteKind.OFFICIAL_RELAY, RemoteDesktopRouteKind.RELAY -> RdWay.RELAY
            null -> null
            else -> RdWay.DIRECT
        }
        request.accept = { path -> openPair(path, params.forHost(readsReplaces), owns = true, dialing = true) }
        var triedRoute = false
        try {
            ClientDataLane.dial(
                via = remote, ctx = ctx,
                policy = DataLaneRelayPolicy.NO_COMMUNITY,
                bypassP2pBackoff = params.bypassP2pBackoff,
                rd = request,
                onStage = { stage ->
                    triedRoute = true
                    when (stage) {
                        ClientDataLane.DialStage.DIALING_DIRECT,
                        ClientDataLane.DialStage.DIALING_RELAY,
                        ->
                            emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.CONNECTING, null))
                        ClientDataLane.DialStage.PUNCHING_P2P ->
                            emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.P2P, null))
                    }
                },
            )
        } catch (_: CancellationException) {
            close()
            return
        } catch (e: HostRpcException) {
            when {
                e.reason == "host_disconnected" || e.reason == "rd_owner_disconnected" ->
                    closeWithEvent(RemoteDesktopBinaryInbound.Closed(e.reason, false, null))
                e.mayHaveLostSession() && (!remote.rdCurrent(ctx) || (triedRoute && !remote.desktopAnswers(ctx.rdSession))) ->
                    closeWithEvent(RemoteDesktopBinaryInbound.Closed(null, true, null))
                params.switchTo == null && e.code == "unavailable" && !e.desktopAccessDenied() && !e.isOfficialRelayRestricted &&
                    remote.rdCurrent(ctx) && !ctx.isOnBlockedRdRelay && !remote.isOnBlockedRdRelay() ->
                    closeWithEvent(fallback())
                else -> closeWithEvent(RemoteDesktopBinaryInbound.Error(e))
            }
            return
        } catch (e: Throwable) {
            closeWithEvent(
                RemoteDesktopBinaryInbound.Error(
                    HostRpcException(
                        "unavailable",
                        e.message ?: "Data lane dial failed",
                        reason = HostRpcException.REASON_DATA_LANE_UNAVAILABLE,
                    ),
                ),
            )
            return
        }
    }

    private suspend fun runAttached(
        attachedLane: ClientDataLane, params: RemoteDesktopBinaryOpenParams, ownsLane: Boolean,
    ) {
        if (!openPair(attachedLane, params.forHost(false), ownsLane, dialing = false)) {
            closeWithEvent(RemoteDesktopBinaryInbound.Closed(null, true, routeKind))
        }
    }

    /** Keep the other candidates until both streams have opened. No input crosses viewer boundaries. */
    internal suspend fun openPair(
        path: ClientDataLane, params: RemoteDesktopBinaryOpenParams, owns: Boolean, dialing: Boolean,
    ): Boolean {
        val dedicated = dialing && owns && path.rdViewerId != null
        if (!dedicated && !path.routeKind.satisfies(DataLaneRelayPolicy.NO_OFFICIAL)) {
            if (owns) path.close()
            closeWithEvent(RemoteDesktopBinaryInbound.Error(ClientDataLane.officialRelayRestrictedError()))
            return true
        }
        val route = RemoteDesktopRouteKind.fromDataLaneRoute(path.routeKind)
        val opening = synchronized(lock) {
            if (_closed) return@synchronized null
            if (dialing) viewerId = path.rdViewerId ?: generateViewerId()
            val previous = viewerToReplace.takeIf { readsReplaces }
            replacing = previous != null
            if (viewerToReplace == null) viewerToReplace = viewerId
            lane = path
            imagesAllowed = false
            audioAllowed = false
            audioMuteAllowed = false
            ownsLane = owns
            _routeKind = route
            val mode = pendingMode ?: params.mode
            params.copy(replaces = previous, mode = mode, takeOver = params.takeOver && mode == RemoteDesktopMode.CONTROL)
        }
        if (opening == null) {
            if (owns) path.close()
            return true
        }
        var control: MuxStream? = null
        val offerMedia = mediaOffered(path, opening)
        try {
            val first = path.openStream(
                target = LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, RemoteDesktopBinaryConstants.CONTROL_CHANNEL),
                initWindow = RemoteDesktopBinaryConstants.CONTROL_INIT_WINDOW,
                meta = buildControlMeta(viewerId, opening).let {
                    if (offerMedia) JsonObject(it + ("media" to JsonPrimitive(true))) else it
                },
            )
            control = first
            params.trace?.step(RdDesktopTrace.Stage.CONTROL)
            val messages = Channel<RemoteDesktopViewerToHostControl>(Channel.UNLIMITED)
            synchronized(lock) {
                if (_closed) {
                    first.cancel()
                    return true
                }
                controlStream = first
                outbound = messages
                media = if (offerMedia) RemoteDesktopMediaPath(
                    lock, path, first, viewerId, opening,
                    write = { messages.trySend(it) },
                    received = { clip?.pace?.picture(it) },
                    recheckBudget = { refreshVideoLocked(resetMediaOnChange = true) },
                    emit = ::emit,
                ) else null
                pendingMode?.takeIf { it != opening.mode }?.let {
                    messages.trySend(RemoteDesktopViewerToHostControl.SessionSetMode(it))
                }
                for (message in early) messages.trySend(media?.take(message) ?: message)
            }
            // Keep cancellation local to the video open. The lane may be shared, and a
            // transport loss can still leave another candidate for this dial.
            val video = supervisorScope {
                val waiting = async(start = CoroutineStart.LAZY) {
                    installVideo(path, first, null, synchronized(lock) { media })
                }
                controlReader = rdBinaryScope.launch(start = CoroutineStart.UNDISPATCHED) {
                    readControlLoop(first, route, waiting, opening.clipboard)
                }.also(::registerJob)
                registerJob(rdBinaryScope.launch { writeControlLoop(first, messages) })
                try {
                    waiting.await()
                } catch (cancel: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    throw first.finalError ?: HostRpcException("unavailable", "Control stream ended")
                }
            }
            params.trace?.step(RdDesktopTrace.Stage.VIDEO)
            synchronized(lock) {
                if (_closed || deciding) return true
                pairLive = true
                emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.LIVE, route, path.rdNodeName))
            }
            registerJob(rdBinaryScope.launch { readVideoLoop(video, route) })
            return true
        } catch (cancel: CancellationException) {
            control?.cancel()
            throw cancel
        } catch (failure: Exception) {
            val ended = control?.isClosed == true
            // Seal this candidate, then let its sole reader finish the messages already received.
            control?.cancel()
            controlReader?.join()
            synchronized(lock) {
                if (_closed) return true
                outbound?.close()
                outbound = null
                media?.close()
                media = null
                controlReader = null
                controlStream = null
            }
            val rejection = failure as? HostRpcException
            val error = control?.finalError?.takeIf { it.desktopReason() != null }
                ?: rejection?.takeIf { it.desktopAccessDenied() || it.desktopReason() != null }
                ?: control?.finalError ?: rejection ?:
                HostRpcException("unavailable", "Could not open desktop streams")
            val end = fate(path, error, live = ended)
            if (!end.transportDropped) {
                if (end.reason != null || path.rdWithdrawn || !error.desktopAccessDenied()) closeWithEvent(end)
                else closeWithEvent(RemoteDesktopBinaryInbound.Error(error))
                return true
            }
            if (!dialing || error.isOfficialRelayRestricted ||
                (!path.isClosed && error.code != "timeout" && !ended &&
                    error.reason != HostRpcException.REASON_DATA_LANE_UNAVAILABLE)
            ) {
                closeWithEvent(RemoteDesktopBinaryInbound.Error(error))
                return true
            }
            synchronized(lock) {
                lane = null
                ownsLane = false
            }
            return false
        }
    }

    private suspend fun readControlLoop(
        stream: MuxStream, routeKind: RemoteDesktopRouteKind, waiting: Job, clipboard: Boolean,
    ) {
        val decoder = RemoteDesktopControlDecoder()
        var cursorImages = false
        for (event in stream.events) {
            if (isClosed) return
            when (event) {
                is MuxStreamEvent.Data -> {
                    val messages = try {
                        decoder.push(event.data)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Throwable) {
                        closeWithEvent(
                            RemoteDesktopBinaryInbound.Error(
                                HostRpcException(
                                    "internal",
                                    e.message?.ifBlank { null } ?: "Malformed rd/control frame",
                                    reason = HostRpcException.REASON_MALFORMED_RESPONSE,
                                ),
                            ),
                        )
                        return
                    }
                    stream.consume(event.data.size)
                    for (json in messages) {
                        if (!cursorImages && json.str("type") == "cursor.image") continue
                        val parsed = RemoteDesktopHostToViewerControl.fromJson(json) ?: continue
                        val msg = if (!cursorImages &&
                            parsed is RemoteDesktopHostToViewerControl.CursorState &&
                            parsed.cursor.image != null
                        ) {
                            parsed.copy(cursor = parsed.cursor.copy(image = null))
                        } else {
                            parsed
                        }
                        val event = RemoteDesktopBinaryInbound.Control(msg, viewerId)
                        if (msg is RemoteDesktopHostToViewerControl.SessionClosed) return closeWithEvent(event)
                        synchronized(lock) {
                            if (_closed || controlStream !== stream) return
                            if (media?.receive(json, msg) == false) return@synchronized
                            if (media?.retiredVideo == true) refreshVideoLocked()
                            if (msg is RemoteDesktopHostToViewerControl.SessionReady && msg.viewerId == viewerId) {
                                cursorImages = REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY in msg.capabilities
                                audioAllowed = REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY in msg.capabilities
                                audioMuteAllowed = audioAllowed && REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY in msg.capabilities
                                imagesAllowed = clipboard && msg.clipboard && json["clipboard"] == JsonPrimitive(true) &&
                                    "clipboard.image" in msg.capabilities
                                if (imagesAllowed) openClipLocked() else clip?.retire()
                            }
                            if (msg is RemoteDesktopHostToViewerControl.AudioMuteState && !audioMuteAllowed) return@synchronized
                            if (msg is RemoteDesktopHostToViewerControl.ModeChanged) pendingMode = msg.mode
                            // An older host may still list our previous viewer as the controller.
                            if (msg is RemoteDesktopHostToViewerControl.SessionReady && msg.mode == RemoteDesktopMode.VIEW &&
                                msg.activeController?.viewerId != viewerToReplace
                            ) pendingMode = RemoteDesktopMode.VIEW
                            emit(event)
                        }
                    }
                }
                MuxStreamEvent.End -> clip?.retire()
                is MuxStreamEvent.Closed -> {
                    val live = synchronized(lock) {
                        if (_closed || controlStream !== stream) return
                        closeReason = event.error?.desktopReason()
                        videoStream != null
                    }
                    // openPair classifies the recorded error after its reader has drained.
                    if (live) closeOnStreamClosed(event.error, routeKind) else waiting.cancel()
                    return
                }
            }
        }
    }

    private suspend fun writeControlLoop(stream: MuxStream, messages: ReceiveChannel<RemoteDesktopViewerToHostControl>) {
        for (message in messages) {
            val json = runCatching { message.toJson() }.getOrNull() ?: continue
            val prepared = synchronized(lock) {
                if (_closed || stream.isClosed || stream !== controlStream) return
                media?.prepare(json) ?: json
            }
            val encoded = runCatching { RemoteDesktopBinaryCodec.encodeControlMessage(prepared) }.getOrNull() ?: continue
            try {
                val delivery = when (message) {
                    is RemoteDesktopViewerToHostControl.Clipboard -> message.part.delivery
                    is RemoteDesktopViewerToHostControl.Input -> message.delivery
                    is RemoteDesktopViewerToHostControl.ClipboardTarget -> message.delivery
                    else -> null
                }
                stream.write(encoded, delivery)
                // Only the transport can decide whether a queued input was withdrawn.
                if (delivery?.written?.isCancelled != true) synchronized(lock) {
                    if (stream === controlStream) media?.written(prepared)
                }
            } catch (_: Throwable) {
                return
            }
        }
    }

    private suspend fun readVideoLoop(stream: MuxStream, routeKind: RemoteDesktopRouteKind) {
        val decoder = RemoteDesktopVideoStreamDecoder()
        for (event in stream.events) {
            synchronized(lock) {
                if (_closed || deciding || changingVideo || videoStream !== stream) return
            }
            when (event) {
                is MuxStreamEvent.Data -> {
                    val packets = try {
                        decoder.push(event.data)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Throwable) {
                        synchronized(lock) {
                            if (_closed || deciding || changingVideo || videoStream !== stream || media?.retiredVideo == true) return
                            deciding = true
                        }
                        closeWithEvent(
                            RemoteDesktopBinaryInbound.Error(
                                HostRpcException(
                                    "internal",
                                    e.message?.ifBlank { null } ?: "Malformed rd/video binary packet",
                                    reason = HostRpcException.REASON_MALFORMED_RESPONSE,
                                ),
                            ),
                        )
                        return
                    }
                    clip?.pace?.picture(event.data.size)
                    stream.consume(event.data.size)
                    for (packet in packets) {
                        synchronized(lock) {
                            if (_closed || deciding || changingVideo || videoStream !== stream) return
                            val path = media
                            if (path == null) emit(RemoteDesktopBinaryInbound.Video(packet))
                            else path.video(packet)
                        }
                    }
                }
                MuxStreamEvent.End -> continue
                is MuxStreamEvent.Closed -> {
                    closeOnStreamClosed(event.error, routeKind, video = stream)
                    return
                }
            }
        }
    }

    private fun emit(event: RemoteDesktopBinaryInbound) {
        if (isClosed) return
        eventChannel.trySend(event)
    }

    private fun registerJob(job: Job) {
        val cancelNow = synchronized(lock) {
            if (_closed) true else {
                jobs.add(job)
                job.invokeOnCompletion { synchronized(lock) { jobs.remove(job) } }
                false
            }
        }
        if (cancelNow) job.cancel()
    }

    private data class Teardown(
        val jobs: List<Job>,
        val control: MuxStream?,
        val video: MuxStream?,
        val audio: RemoteDesktopAudioPath?,
        val clip: RemoteDesktopClipPath?,
        val lane: ClientDataLane?,
        val ownsLane: Boolean,
    )

    companion object {
        /** Opens a binary viewer without reusing a cloud control or pooled data connection. */
        fun open(
            via: RemoteChannel,
            params: RemoteDesktopBinaryOpenParams = RemoteDesktopBinaryOpenParams(),
        ): RemoteDesktopBinarySession {
            val session = RemoteDesktopBinarySession(generateViewerId())
            session.registerJob(rdBinaryScope.launch { session.runDial(via, params) })
            return session
        }

        /** Attaches a binary Remote Desktop session directly to an already-open [ClientDataLane]. */
        fun attach(
            lane: ClientDataLane,
            params: RemoteDesktopBinaryOpenParams = RemoteDesktopBinaryOpenParams(),
            ownsLane: Boolean = false,
        ): RemoteDesktopBinarySession {
            val session = RemoteDesktopBinarySession(generateViewerId())
            synchronized(session.lock) {
                session.lane = lane
                session.ownsLane = ownsLane
            }
            session.registerJob(rdBinaryScope.launch { session.runAttached(lane, params, ownsLane) })
            return session
        }

        fun buildControlMeta(viewerId: String, params: RemoteDesktopBinaryOpenParams): JsonObject {
            val map = LinkedHashMap<String, JsonElement>(8)
            map["viewerId"] = JsonPrimitive(viewerId)
            map["mode"] = JsonPrimitive(params.mode.rawValue)
            if (params.replaces != null) map["replaces"] = JsonPrimitive(params.replaces)
            else if (params.takeOver) map["takeOver"] = JsonPrimitive(true)
            params.quality?.let { map["quality"] = JsonPrimitive(it.rawValue) }
            params.codec?.let { map["codec"] = JsonPrimitive(it.rawValue) }
            (params.displayHint?.invoke() ?: params.displayIndex)?.let { map["displayIndex"] = JsonPrimitive(it) }
            params.mapPrimaryModifier?.let { map["mapPrimaryModifier"] = JsonPrimitive(it) }
            params.localCursor?.let { map["localCursor"] = JsonPrimitive(it) }
            if (params.clipboard) map["clipboard"] = JsonPrimitive(true)
            map["cursorImages"] = JsonPrimitive(true)
            return JsonObject(map)
        }

        /** Generates a 16-hex viewer identifier (`rd_<16 hex>`) matching the host's viewer ID format. */
        fun generateViewerId(): String = "rd_" + HexCodec.encode(CryptoPrimitives.randomBytes(8))

        private fun allowedRouteFor(reach: HostReach?, isOfficial: Boolean): RemoteDesktopRouteKind = when (reach) {
            is HostReach.Direct -> if (isPrivateDirectHost(reach.address.host)) {
                RemoteDesktopRouteKind.LAN_DIRECT
            } else {
                RemoteDesktopRouteKind.DIRECT
            }
            is HostReach.Relay -> when {
                reach.own == true -> RemoteDesktopRouteKind.OWN_RELAY
                isOfficial -> RemoteDesktopRouteKind.OFFICIAL_RELAY
                else -> RemoteDesktopRouteKind.DIRECT
            }
            else -> RemoteDesktopRouteKind.DIRECT
        }
    }
}

private val rdBinaryScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
