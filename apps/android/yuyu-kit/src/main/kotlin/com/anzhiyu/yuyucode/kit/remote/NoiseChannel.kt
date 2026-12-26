package com.anzhiyu.yuyucode.kit.remote

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.zip.DataFormatException
import java.util.zip.Deflater
import java.util.zip.Inflater

/**
 * 基于 Noise 传输密钥的通道分帧层，与主机端及 iOS 端逐帧兼容。
 *
 * 每帧明文格式为：
 * - 第 0 字节：flags（低 2 位类型 `0=JSON, 1=Deflated JSON, 2=Bytes`；`0x40=rekey`；`0x80=more`）
 * - 第 1~2 字节：大端 16 位有效载荷长度
 * - 有效载荷字节
 * - 全零填充至 256 / 512 / 1024 ... 最高 65519 字节，避免中继泄露精确长度
 *
 * 超过 1024 字节的 JSON 自动启用 raw deflate 压缩；单向发送累计达 1 GiB 或满 1 小时自动触发换钥（rekey）。
 */
class NoiseChannel(
    private val ciphers: NoiseTransportCiphers,
    private val rekeyBytes: Long = DEFAULT_REKEY_BYTES,
    private val rekeyIntervalMs: Long = DEFAULT_REKEY_INTERVAL_MS,
    private val nowMs: () -> Long = System::currentTimeMillis,
    /** The first round trip on this connection, still available when it stands by. */
    internal val handshakeMs: Double = 0.0,
) {
    /** 通道上承载的应用层消息。 */
    sealed class Message {
        /** JSON 控制/RPC/事件消息。 */
        data class Json(val value: JsonElement) : Message()

        /** 属于指定流编号 [stream] 的二进制字节分片。 */
        class Bytes(val stream: UInt, val data: ByteArray) : Message() {
            override fun equals(other: Any?): Boolean =
                this === other || (other is Bytes && stream == other.stream && data.contentEquals(other.data))

            override fun hashCode(): Int = 31 * stream.hashCode() + data.contentHashCode()

            override fun toString(): String = "Bytes(stream=$stream, size=${data.size})"
        }
    }

    /** 通道编解码或状态校验失败异常。 */
    class Failure(
        val reason: Reason,
        val flags: Int? = null,
        message: String = reason.name,
        cause: Throwable? = null,
    ) : Exception(message, cause) {
        enum class Reason {
            /** 消息（拼帧后或解压后）超过 32 MiB 上限。 */
            TOO_LONG,
            /** 非法 UTF-8 或非法 JSON 负载。 */
            NOT_JSON,
            /** 解密后帧长短于 3 字节帧头。 */
            FRAME_TOO_SHORT,
            /** 存在未定义的标志位或保留类型值（0b11）。 */
            UNKNOWN_FLAGS,
            /** 帧头声明的长度超过该帧实际边界。 */
            LENGTH_PAST_FRAME,
            /** 帧尾填充字节包含非零内容。 */
            PADDING_NOT_ZERO,
            /** 多帧续传过程中消息类型发生改变。 */
            KIND_CHANGED,
            /** 二进制消息长度不足 4 字节流 ID。 */
            NO_STREAM_ID,
            /** raw deflate 压缩流格式错误。 */
            MALFORMED_DEFLATE,
            /** 通道此前已因致命错误结束，不再接受读写。 */
            ENDED,
        }
    }

    /** Received ciphertext, including the padding and tag of each frame. */
    @Volatile
    internal var received = 0L
        private set

    /** Relays can split even a small answer into 8 KiB frames. */
    internal var longPart = false
        private set

    private var sentOnKey: Long = 0L
    private var keySinceMs: Long = nowMs()
    private var partialKind: Int = -1
    private var partialBody: ByteArrayOutputStream? = null
    private var ended: Boolean = false

    /**
     * 将 [message] 编码、按需压缩、切片并加密为一组有序 Noise 帧。
     * 编码校验失败不会终止通道；加密环节失败则会永久关闭通道（因为 nonce 已消耗）。
     */
    fun seal(message: Message): List<ByteArray> {
        if (ended) throw Failure(Failure.Reason.ENDED, message = "Channel has ended")
        var (kind, body) = encode(message)
        if (kind == JSON_KIND && body.size > COMPRESS_OVER) {
            body = RawDeflate.deflate(body)
            kind = DEFLATED_KIND
        }
        val frames = ArrayList<ByteArray>(maxOf(1, (body.size + MAX_PAYLOAD - 1) / MAX_PAYLOAD))
        var offset = 0
        do {
            val end = minOf(offset + MAX_PAYLOAD, body.size)
            val payload = body.copyOfRange(offset, end)
            offset = end
            val flags = kind or if (offset < body.size) MORE_FLAG else 0
            frames.add(writeFrame(flags, payload))
        } while (offset < body.size)
        return frames
    }

    /**
     * 解密并处理一条来自对端的 Noise 传输帧。
     * 若消息尚未拼装完毕返回 null，拼装完成后返回完整 [Message]。
     * 任何解密失败、标志错误、填充非零、超长或解压失败都会永久终止通道。
     */
    fun open(sealed: ByteArray): Message? {
        if (ended) throw Failure(Failure.Reason.ENDED, message = "Channel has ended")
        return try {
            readFrame(sealed).also { received += sealed.size }
        } catch (e: Throwable) {
            ended = true
            throw e
        }
    }

    private fun writeFrame(flags: Int, payload: ByteArray): ByteArray {
        val frameSize = paddedSize(HEADER + payload.size)
        val frame = ByteArray(frameSize)
        sentOnKey += frameSize
        // 在当前密钥的最后一帧打上 rekey 标记，对端读完该帧后同步换钥。
        val shouldRekey = sentOnKey >= rekeyBytes || (nowMs() - keySinceMs) >= rekeyIntervalMs
        frame[0] = (flags or if (shouldRekey) REKEY_FLAG else 0).toByte()
        frame[1] = ((payload.size ushr 8) and 0xff).toByte()
        frame[2] = (payload.size and 0xff).toByte()
        payload.copyInto(frame, HEADER)
        return try {
            val sealed = ciphers.send.encrypt(frame)
            if (shouldRekey) {
                ciphers.send.rekey()
                sentOnKey = 0L
                keySinceMs = nowMs()
            }
            sealed
        } catch (e: Throwable) {
            // 帧对应的 nonce 已消耗，对端无法再继续解密后续帧。
            ended = true
            throw e
        }
    }

    private fun readFrame(sealed: ByteArray): Message? {
        val frame = ciphers.receive.decrypt(sealed)
        if (frame.size < HEADER) {
            throw Failure(Failure.Reason.FRAME_TOO_SHORT, message = "Frame shorter than 3 bytes")
        }
        val flags = frame[0].toInt() and 0xff
        val kind = flags and KIND_MASK
        val knownMask = KIND_MASK or REKEY_FLAG or MORE_FLAG
        if ((flags and knownMask.inv()) != 0 || kind == KIND_MASK) {
            throw Failure(Failure.Reason.UNKNOWN_FLAGS, flags = flags, message = "Unknown frame flags: 0x${flags.toString(16)}")
        }
        val payloadLen = ((frame[1].toInt() and 0xff) shl 8) or (frame[2].toInt() and 0xff)
        val end = HEADER + payloadLen
        if (end > frame.size) {
            throw Failure(Failure.Reason.LENGTH_PAST_FRAME, message = "Declared payload length exceeds frame boundary")
        }
        for (i in end until frame.size) {
            if (frame[i] != 0.toByte()) {
                throw Failure(Failure.Reason.PADDING_NOT_ZERO, message = "Non-zero trailing frame padding")
            }
        }
        if ((flags and REKEY_FLAG) != 0) {
            ciphers.receive.rekey()
        }

        val currentBody = partialBody
        val bodyStream: ByteArrayOutputStream
        if (currentBody == null) {
            partialKind = kind
            bodyStream = ByteArrayOutputStream(payloadLen)
        } else {
            if (partialKind != kind) {
                throw Failure(Failure.Reason.KIND_CHANGED, message = "Continuation frame kind mismatch")
            }
            bodyStream = currentBody
        }
        if (bodyStream.size() + payloadLen > MAX_MESSAGE) {
            throw Failure(Failure.Reason.TOO_LONG, message = "Assembled message exceeds 32 MiB limit")
        }
        bodyStream.write(frame, HEADER, payloadLen)
        longPart = (currentBody != null || (flags and MORE_FLAG) != 0) && bodyStream.size() >= MAX_PAYLOAD - 4
        if ((flags and MORE_FLAG) != 0) {
            partialBody = bodyStream
            return null
        }
        partialBody = null
        partialKind = -1
        return decode(kind, bodyStream.toByteArray())
    }

    companion object {
        /** 拼装或解压后的最大单条消息长度（32 MiB）。 */
        const val MAX_MESSAGE: Int = 32 * 1024 * 1024

        /** 单帧最大明文长度（65535 - 16 字节 GCM 标签 = 65519）。 */
        const val MAX_FRAME: Int = MAX_NOISE_MESSAGE - 16

        /** 最小填充帧长度（256 字节）。 */
        const val MIN_FRAME: Int = 256

        /** 帧头长度：1 字节 flags + 2 字节大端长度。 */
        const val HEADER: Int = 3

        /** 单帧最大有效载荷字节数（65516）。 */
        const val MAX_PAYLOAD: Int = MAX_FRAME - HEADER

        /** JSON 超过该字节数后启用 raw deflate 压缩。 */
        const val COMPRESS_OVER: Int = 1024

        /** 默认单向换钥字节阈值（1 GiB）。 */
        const val DEFAULT_REKEY_BYTES: Long = 1024L * 1024L * 1024L

        /** 默认单向换钥时间阈值（1 小时）。 */
        const val DEFAULT_REKEY_INTERVAL_MS: Long = 3_600_000L

        const val KIND_MASK: Int = 0b11
        const val JSON_KIND: Int = 0
        const val DEFLATED_KIND: Int = 1
        const val BYTES_KIND: Int = 2
        const val REKEY_FLAG: Int = 0x40
        const val MORE_FLAG: Int = 0x80

        // 严格模式 JSON 解析器：拒绝非标准 JSON（例如未加引号的键或尾随内容），与主机和 iOS 保持一致。
        private val strictJson = Json {
            isLenient = false
            encodeDefaults = true
            explicitNulls = true
        }

        /** 计算容纳 [length] 字节所需的最小分档大小（256, 512, 1024, ..., 65519）。 */
        fun paddedSize(length: Int): Int {
            var size = MIN_FRAME
            while (size < length && size < MAX_FRAME) {
                size *= 2
            }
            return minOf(size, MAX_FRAME)
        }

        /** 将 [JsonElement] 递归排序所有对象键，确保跨平台发送字节序列完全一致。 */
        internal fun sortKeys(element: JsonElement): JsonElement = when (element) {
            is JsonObject -> {
                val sorted = LinkedHashMap<String, JsonElement>(element.size)
                for (key in element.keys.sorted()) {
                    sorted[key] = sortKeys(element.getValue(key))
                }
                JsonObject(sorted)
            }
            is JsonArray -> JsonArray(element.map { sortKeys(it) })
            is JsonPrimitive -> {
                if (!element.isString && element !is JsonNull) {
                    val content = element.content
                    if (content == "NaN" || content == "Infinity" || content == "-Infinity") {
                        throw Failure(Failure.Reason.NOT_JSON, message = "JSON does not allow NaN or Infinity")
                    }
                }
                element
            }
        }

        private fun encode(message: Message): Pair<Int, ByteArray> = when (message) {
            is Message.Json -> {
                val sorted = sortKeys(message.value)
                val body = try {
                    strictJson.encodeToString(JsonElement.serializer(), sorted).toByteArray(Charsets.UTF_8)
                } catch (e: Exception) {
                    throw Failure(Failure.Reason.NOT_JSON, message = "JSON serialization failed", cause = e)
                }
                if (body.size > MAX_MESSAGE) {
                    throw Failure(Failure.Reason.TOO_LONG, message = "JSON message exceeds 32 MiB limit")
                }
                JSON_KIND to body
            }
            is Message.Bytes -> {
                if (4 + message.data.size > MAX_MESSAGE) {
                    throw Failure(Failure.Reason.TOO_LONG, message = "Binary message exceeds 32 MiB limit")
                }
                val body = ByteArray(4 + message.data.size)
                val s = message.stream
                body[0] = ((s shr 24) and 0xffU).toByte()
                body[1] = ((s shr 16) and 0xffU).toByte()
                body[2] = ((s shr 8) and 0xffU).toByte()
                body[3] = (s and 0xffU).toByte()
                message.data.copyInto(body, 4)
                BYTES_KIND to body
            }
        }

        private fun decode(kind: Int, body: ByteArray): Message {
            if (kind == BYTES_KIND) {
                if (body.size < 4) {
                    throw Failure(Failure.Reason.NO_STREAM_ID, message = "Binary message shorter than 4-byte stream ID")
                }
                val stream = ((body[0].toUInt() and 0xffU) shl 24) or
                    ((body[1].toUInt() and 0xffU) shl 16) or
                    ((body[2].toUInt() and 0xffU) shl 8) or
                    (body[3].toUInt() and 0xffU)
                return Message.Bytes(stream, body.copyOfRange(4, body.size))
            }
            val jsonBytes = if (kind == DEFLATED_KIND) {
                RawDeflate.inflate(body, MAX_MESSAGE)
            } else {
                body
            }
            // Enforce strict UTF-8 decoding to reject malformed byte sequences.
            val text = try {
                Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(jsonBytes))
                    .toString()
            } catch (e: CharacterCodingException) {
                throw Failure(Failure.Reason.NOT_JSON, message = "Invalid UTF-8 encoding", cause = e)
            }
            val parsed = try {
                strictJson.parseToJsonElement(text)
            } catch (e: Exception) {
                throw Failure(Failure.Reason.NOT_JSON, message = "Invalid JSON syntax", cause = e)
            }
            return Message.Json(parsed)
        }
    }
}

/**
 * 无头原始 DEFLATE（RFC 1951），与主机端 `deflate-raw` 及 iOS `COMPRESSION_ZLIB` 互通。
 */
object RawDeflate {
    /** 将字节压缩为 raw deflate 格式。 */
    fun deflate(data: ByteArray): ByteArray {
        val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
        return try {
            deflater.setInput(data)
            deflater.finish()
            val out = ByteArrayOutputStream(minOf(data.size, 4096))
            val buffer = ByteArray(4096)
            while (!deflater.finished()) {
                val count = deflater.deflate(buffer)
                if (count > 0) {
                    out.write(buffer, 0, count)
                } else if (deflater.needsInput()) {
                    break
                }
            }
            out.toByteArray()
        } finally {
            deflater.end()
        }
    }

    private val DUMMY_DEFLATE_BYTE = byteArrayOf(0)

    /**
     * Inflates raw deflate bytes, aborting immediately if output exceeds [limit] bytes.
     * Supplies the single trailing dummy byte documented by `Inflater(nowrap = true)` if the
     * native zlib implementation requests input at EOF to finalize a raw stream.
     */
    fun inflate(data: ByteArray, limit: Int): ByteArray {
        if (data.isEmpty()) {
            throw NoiseChannel.Failure(NoiseChannel.Failure.Reason.MALFORMED_DEFLATE, message = "Empty deflate payload")
        }
        val inflater = Inflater(true)
        return try {
            inflater.setInput(data)
            val out = ByteArrayOutputStream(minOf(data.size * 2, 8192))
            val buffer = ByteArray(8192)
            var fedDummy = false
            while (!inflater.finished()) {
                val count = try {
                    inflater.inflate(buffer)
                } catch (e: DataFormatException) {
                    throw NoiseChannel.Failure(NoiseChannel.Failure.Reason.MALFORMED_DEFLATE, message = "Corrupt deflate stream", cause = e)
                }
                if (count > 0) {
                    if (out.size() + count > limit) {
                        throw NoiseChannel.Failure(NoiseChannel.Failure.Reason.TOO_LONG, message = "Inflated payload exceeds limit")
                    }
                    out.write(buffer, 0, count)
                } else if (inflater.needsDictionary()) {
                    throw NoiseChannel.Failure(NoiseChannel.Failure.Reason.MALFORMED_DEFLATE, message = "Deflate stream requires dictionary")
                } else if (inflater.needsInput()) {
                    if (fedDummy || inflater.remaining > 0) {
                        throw NoiseChannel.Failure(NoiseChannel.Failure.Reason.MALFORMED_DEFLATE, message = "Truncated deflate stream")
                    }
                    fedDummy = true
                    inflater.setInput(DUMMY_DEFLATE_BYTE)
                }
            }
            val allowedRemaining = if (fedDummy) 1 else 0
            if (inflater.remaining > allowedRemaining) {
                throw NoiseChannel.Failure(NoiseChannel.Failure.Reason.MALFORMED_DEFLATE, message = "Trailing bytes after deflate stream")
            }
            out.toByteArray()
        } finally {
            inflater.end()
        }
    }
}
