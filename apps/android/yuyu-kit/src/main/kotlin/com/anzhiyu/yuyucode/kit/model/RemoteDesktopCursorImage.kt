package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import java.util.Base64
import java.util.zip.CRC32
import kotlin.math.floor
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/** Capability reported in `session.ready` when the host can send custom cursor bitmaps. */
const val REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY: String = "cursor.image"

/**
 * Validated custom pointer image pushed by the host over `rd/control` (`type = "cursor.image"`).
 *
 * Dimensions and hotspot are in host logical points (1 pt == 1 dp on phone), while [pngBytes]
 * holds a static PNG whose pixel size is exactly `1x` or `2x` the logical dimensions.
 */
class RemoteDesktopCursorImage private constructor(
    val id: String,
    val width: Int,
    val height: Int,
    val hotX: Int,
    val hotY: Int,
    val scale: Int,
    val pngBytes: ByteArray,
) {
    val pixelWidth: Int
        get() = width * scale

    val pixelHeight: Int
        get() = height * scale

    private val displayScale: Float
        get() = minOf(1f, MAX_SIDE_DP / maxOf(width, height).toFloat())

    val displayWidthDp: Float
        get() = width.toFloat() * displayScale

    val displayHeightDp: Float
        get() = height.toFloat() * displayScale

    val displayHotXDp: Float
        get() = hotX.toFloat() * displayScale

    val displayHotYDp: Float
        get() = hotY.toFloat() * displayScale

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is RemoteDesktopCursorImage) return false
        return id == other.id &&
            width == other.width &&
            height == other.height &&
            hotX == other.hotX &&
            hotY == other.hotY &&
            scale == other.scale &&
            pngBytes.contentEquals(other.pngBytes)
    }

    override fun hashCode(): Int {
        var result = id.hashCode()
        result = 31 * result + width
        result = 31 * result + height
        result = 31 * result + hotX
        result = 31 * result + hotY
        result = 31 * result + scale
        result = 31 * result + pngBytes.contentHashCode()
        return result
    }

    companion object {
        const val MAX_BYTES: Int = 48 * 1024
        const val MAX_DIMENSION: Int = 128
        const val MAX_SIDE_DP: Float = 96f

        private val PNG_IHDR_PREFIX = byteArrayOf(
            0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        )

        fun identifier(value: JsonElement?): String? {
            val primitive = value as? JsonPrimitive ?: return null
            if (primitive is JsonNull || !primitive.isString) return null
            return identifier(primitive.content)
        }

        fun identifier(value: String?): String? {
            if (value == null || value.length != 16) return null
            for (i in 0 until 16) {
                val c = value[i]
                if (c !in '0'..'9' && c !in 'a'..'f') return null
            }
            return value
        }

        fun fromJson(obj: JsonObject): RemoteDesktopCursorImage? {
            if (obj.str("type") != "cursor.image") return null
            val id = identifier(obj["id"]) ?: return null
            val width = obj.strictInt("width", 1..MAX_DIMENSION) ?: return null
            val height = obj.strictInt("height", 1..MAX_DIMENSION) ?: return null
            val hotX = obj.strictInt("hotX", 0 until width) ?: return null
            val hotY = obj.strictInt("hotY", 0 until height) ?: return null
            val png = obj.str("png") ?: return null
            if (!isBase64(png)) return null
            val serializedSize = runCatching {
                YuyuJson.encodeToString(JsonObject.serializer(), obj).toByteArray(Charsets.UTF_8).size
            }.getOrNull() ?: return null
            if (serializedSize > MAX_BYTES) return null
            val bytes = runCatching { Base64.getDecoder().decode(png) }.getOrNull() ?: return null
            if (bytes.size < 33 || !hasPrefix(bytes, PNG_IHDR_PREFIX)) return null
            val pixelWidth = RemoteDesktopBinaryCodec.readUInt32BE(bytes, 16)
            val pixelHeight = RemoteDesktopBinaryCodec.readUInt32BE(bytes, 20)
            val scale = when {
                pixelWidth == width.toUInt() && pixelHeight == height.toUInt() -> 1
                pixelWidth == (width * 2).toUInt() && pixelHeight == (height * 2).toUInt() -> 2
                else -> return null
            }
            if (!validChunks(bytes)) return null
            return RemoteDesktopCursorImage(
                id = id,
                width = width,
                height = height,
                hotX = hotX,
                hotY = hotY,
                scale = scale,
                pngBytes = bytes,
            )
        }

        private fun JsonObject.strictInt(key: String, range: IntRange): Int? {
            val primitive = this[key] as? JsonPrimitive ?: return null
            if (primitive is JsonNull || primitive.isString) return null
            val value = primitive.intOrNull ?: run {
                val number = primitive.doubleOrNull ?: return null
                if (!number.isFinite() || number != floor(number) || number < range.first || number > range.last) {
                    return null
                }
                number.toInt()
            }
            return value.takeIf { it in range }
        }

        private fun isBase64(value: String): Boolean {
            val len = value.length
            if (len == 0 || len > MAX_BYTES || len % 4 != 0) return false
            var padding = 0
            for (i in 0 until len) {
                val c = value[i]
                if (c == '=') {
                    padding++
                    if (padding > 2 || i < len - 2) return false
                } else {
                    if (padding > 0) return false
                    val ok = c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c == '+' || c == '/'
                    if (!ok) return false
                }
            }
            return padding < len
        }

        private fun hasPrefix(bytes: ByteArray, prefix: ByteArray): Boolean {
            if (bytes.size < prefix.size) return false
            for (i in prefix.indices) {
                if (bytes[i] != prefix[i]) return false
            }
            return true
        }

        private fun validChunks(bytes: ByteArray): Boolean {
            var hasData = false
            var offset = 8
            val crc = CRC32()
            while (offset + 12 <= bytes.size) {
                val length = RemoteDesktopBinaryCodec.readUInt32BE(bytes, offset).toLong()
                val endLong = offset.toLong() + 8L + length
                if (endLong + 4L > bytes.size.toLong()) return false
                val end = endLong.toInt()
                val isIhdr = matchesTag(bytes, offset + 4, 'I', 'H', 'D', 'R')
                val isActl = matchesTag(bytes, offset + 4, 'a', 'c', 'T', 'L')
                if ((isIhdr && offset != 8) || isActl) return false
                crc.reset()
                crc.update(bytes, offset + 4, (length + 4L).toInt())
                if (crc.value != RemoteDesktopBinaryCodec.readUInt32BE(bytes, end).toLong()) return false
                if (matchesTag(bytes, offset + 4, 'I', 'D', 'A', 'T') && length > 0L) {
                    hasData = true
                }
                if (matchesTag(bytes, offset + 4, 'I', 'E', 'N', 'D')) {
                    return hasData && length == 0L && end + 4 == bytes.size
                }
                offset = end + 4
            }
            return false
        }

        private fun matchesTag(bytes: ByteArray, offset: Int, a: Char, b: Char, c: Char, d: Char): Boolean =
            bytes[offset] == a.code.toByte() &&
                bytes[offset + 1] == b.code.toByte() &&
                bytes[offset + 2] == c.code.toByte() &&
                bytes[offset + 3] == d.code.toByte()
    }
}
