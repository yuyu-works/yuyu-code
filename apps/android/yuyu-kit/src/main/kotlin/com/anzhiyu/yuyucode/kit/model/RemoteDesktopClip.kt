package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.nio.ByteBuffer

const val CLIP_MAX_BYTES = 20 * 1024 * 1024
const val CLIP_MAX_PIXELS = 40_000_000
internal const val CLIP_WINDOW = 32 * 1024
internal const val CLIP_PART = 8 * 1024 - 128
private const val HEADER = 16

data class ClipImage(val mime: String, val width: Int, val height: Int) {
    val valid: Boolean get() = (mime == "image/png" || mime == "image/jpeg") &&
        width > 0 && height > 0 && width.toLong() * height <= CLIP_MAX_PIXELS
}

internal data class ClipFrame(
    val kind: Int,
    val id: Long,
    val value: Long = 0,
    val data: ByteArray = byteArrayOf(),
    val paste: Boolean = false,
) {
    fun encode(): ByteArray = ByteBuffer.allocate(HEADER + data.size)
        .put(1.toByte()).put(kind.toByte()).putShort(if (paste) 1 else 0)
        .putInt(id.toInt()).putInt(value.toInt()).putInt(data.size).put(data).array()

    fun image(): ClipImage? {
        if (kind != OFFER || value !in 1L..CLIP_MAX_BYTES.toLong()) return null
        val obj = runCatching {
            Json.parseToJsonElement(data.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
        }.getOrNull() ?: return null
        fun dimension(key: String) = (obj[key] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull
        if (obj.str("kind") != "image") return null
        return ClipImage(
            obj.str("mime") ?: return null, dimension("width") ?: return null, dimension("height") ?: return null,
        ).takeIf { it.valid }
    }

    companion object {
        const val OFFER = 1
        const val WANT = 2
        const val CONTENT = 3
        const val CANCEL = 4

        fun offer(id: Long, image: ClipImage, size: Int, paste: Boolean) = ClipFrame(
            OFFER, id, size.toLong(), jsonObj(
                "kind" to "image", "mime" to image.mime, "width" to image.width, "height" to image.height,
            ).toString().encodeToByteArray(), paste,
        )
    }
}

/** A mux write can end anywhere in a header or body. Reject the length before allocating. */
internal class ClipDecoder {
    private val header = ByteBuffer.allocate(HEADER)
    private var body: ByteBuffer? = null

    fun push(chunk: ByteArray): List<ClipFrame> = buildList {
        var at = 0
        fun take(buffer: ByteBuffer) {
            val count = minOf(buffer.remaining(), chunk.size - at)
            buffer.put(chunk, at, count)
            at += count
        }
        while (at < chunk.size) {
            take(header)
            if (header.hasRemaining()) break
            val kind = header.get(1).toInt()
            val flags = header.getShort(2).toInt()
            val value = header.getInt(8).toUInt().toLong()
            if (body == null) {
                val length = header.getInt(12)
                require(header.get(0).toInt() == 1 && (flags == 0 || kind == ClipFrame.OFFER && flags == 1))
                require(when (kind) {
                    ClipFrame.OFFER -> length in 1..4096
                    ClipFrame.CONTENT -> length in 1..65536
                    ClipFrame.WANT, ClipFrame.CANCEL -> length == 0 && value == 0L
                    else -> false
                })
                body = ByteBuffer.allocate(length)
            }
            val payload = checkNotNull(body)
            take(payload)
            if (payload.hasRemaining()) break
            add(ClipFrame(kind, header.getInt(4).toUInt().toLong(), value, payload.array(), flags == 1))
            header.clear()
            body = null
        }
    }
}

/** Count in sevenths of a byte, including the frame header in each debit. */
internal class ClipPace(private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private var last: Long? = null
    private var credit = 0L

    @Synchronized
    fun picture(bytes: Int) {
        val time = now()
        if (last?.let { time - it > 300 } != false) credit = 0
        last = time
        credit = minOf(7L * CLIP_WINDOW, credit + 3L * bytes)
    }

    @Synchronized
    fun allow(bytes: Int): Boolean {
        if (last?.let { now() - it > 300 } != false) return true
        if (credit < bytes * 7L) return false
        credit -= bytes * 7L
        return true
    }
}
