package com.anzhiyu.yuyucode.kit.teamcrypto

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

const val MAX_SAFE_UINT: Long = (1L shl 53) - 1L
const val MAX_CBOR_BYTES: Int = 1 shl 21
const val MAX_CBOR_DEPTH: Int = 8

sealed interface CborValue

@JvmInline
value class CborUint(val value: Long) : CborValue

class CborBytes(value: ByteArray) : CborValue {
    private val raw: ByteArray = value.copyOf()

    val value: ByteArray
        get() = raw.copyOf()

    val size: Int
        get() = raw.size

    internal fun rawRef(): ByteArray = raw

    override fun equals(other: Any?): Boolean =
        this === other || (other is CborBytes && raw.contentEquals(other.raw))

    override fun hashCode(): Int = raw.contentHashCode()
}

@JvmInline
value class CborText(val value: String) : CborValue

data class CborArray(val items: List<CborValue>) : CborValue

data class CborMap(val entries: Map<Int, CborValue>) : CborValue

object TeamCbor {
    fun fields(vararg values: CborValue?): CborMap {
        val map = LinkedHashMap<Int, CborValue>()
        for (i in values.indices) {
            val v = values[i]
            if (v != null) map[i] = v
        }
        return CborMap(map)
    }

    fun bytes(value: CborValue?, size: Int? = null): ByteArray {
        protocolCheck(value is CborBytes)
        val b = (value as CborBytes).value
        if (size != null) protocolCheck(b.size == size)
        return b
    }

    fun uint(value: CborValue?, min: Long = 0L, max: Long = MAX_SAFE_UINT): Long {
        protocolCheck(value is CborUint)
        val n = (value as CborUint).value
        protocolCheck(n in min..max)
        return n
    }

    fun list(value: CborValue?, min: Int = 0, max: Int = Int.MAX_VALUE): List<CborValue> {
        protocolCheck(value is CborArray)
        val items = (value as CborArray).items
        protocolCheck(items.size in min..max)
        return items
    }

    fun map(
        value: CborValue?,
        required: IntArray,
        optional: IntArray = intArrayOf(),
    ): Map<Int, CborValue> {
        protocolCheck(value is CborMap)
        val entries = (value as CborMap).entries
        for (k in required) protocolCheck(entries.containsKey(k))
        for (k in entries.keys) protocolCheck(k in required || k in optional)
        return entries
    }

    fun encodeUtf8Strict(text: String): ByteArray {
        val encoder = Charsets.UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        val buf = try {
            encoder.encode(CharBuffer.wrap(text))
        } catch (_: CharacterCodingException) {
            throw TeamCryptoException(ProtocolReason.INVALID_FORMAT)
        }
        val out = ByteArray(buf.remaining())
        buf.get(out)
        return out
    }

    fun decodeUtf8Strict(data: ByteArray): String {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(data)).toString()
        } catch (_: CharacterCodingException) {
            throw TeamCryptoException(ProtocolReason.INVALID_FORMAT)
        }
    }

    fun encode(value: CborValue, allowText: Boolean = false): ByteArray {
        val out = ByteArrayOutputStream()

        fun writeHeader(major: Int, n: Long) {
            protocolCheck(n in 0L..MAX_SAFE_UINT)
            val prefix = major shl 5
            when {
                n < 24L -> {
                    protocolCheck(out.size() + 1 <= MAX_CBOR_BYTES)
                    out.write(prefix or n.toInt())
                }
                n < 256L -> {
                    protocolCheck(out.size() + 2 <= MAX_CBOR_BYTES)
                    out.write(prefix or 24)
                    out.write(n.toInt() and 0xFF)
                }
                n < 65536L -> {
                    protocolCheck(out.size() + 3 <= MAX_CBOR_BYTES)
                    out.write(prefix or 25)
                    out.write(((n ushr 8) and 0xFFL).toInt())
                    out.write((n and 0xFFL).toInt())
                }
                n < (1L shl 32) -> {
                    protocolCheck(out.size() + 5 <= MAX_CBOR_BYTES)
                    out.write(prefix or 26)
                    for (shift in 24 downTo 0 step 8) {
                        out.write(((n ushr shift) and 0xFFL).toInt())
                    }
                }
                else -> {
                    protocolCheck(out.size() + 9 <= MAX_CBOR_BYTES)
                    out.write(prefix or 27)
                    for (shift in 56 downTo 0 step 8) {
                        out.write(((n ushr shift) and 0xFFL).toInt())
                    }
                }
            }
        }

        fun write(v: CborValue, depth: Int) {
            protocolCheck(out.size() < MAX_CBOR_BYTES)
            when (v) {
                is CborUint -> writeHeader(0, v.value)
                is CborBytes -> {
                    val data = v.rawRef()
                    writeHeader(2, data.size.toLong())
                    protocolCheck(out.size() + data.size <= MAX_CBOR_BYTES)
                    out.write(data)
                }
                is CborText -> {
                    protocolCheck(allowText)
                    val data = encodeUtf8Strict(v.value)
                    writeHeader(3, data.size.toLong())
                    protocolCheck(out.size() + data.size <= MAX_CBOR_BYTES)
                    out.write(data)
                }
                is CborArray -> {
                    protocolCheck(depth < MAX_CBOR_DEPTH)
                    writeHeader(4, v.items.size.toLong())
                    for (item in v.items) write(item, depth + 1)
                }
                is CborMap -> {
                    protocolCheck(depth < MAX_CBOR_DEPTH)
                    protocolCheck(v.entries.size <= 24)
                    writeHeader(5, v.entries.size.toLong())
                    val sortedKeys = v.entries.keys.sorted()
                    for (key in sortedKeys) {
                        protocolCheck(key in 0..23)
                        writeHeader(0, key.toLong())
                        write(v.entries.getValue(key), depth + 1)
                    }
                }
            }
        }

        write(value, 0)
        protocolCheck(out.size() <= MAX_CBOR_BYTES)
        return out.toByteArray()
    }

    fun decode(raw: ByteArray, allowText: Boolean = false): CborValue {
        protocolCheck(raw.size <= MAX_CBOR_BYTES)
        var pos = 0

        fun nextByte(): Int {
            protocolCheck(pos < raw.size)
            return raw[pos++].toInt() and 0xFF
        }

        fun read(depth: Int): CborValue {
            val first = nextByte()
            val major = first ushr 5
            val ai = first and 31
            protocolCheck(ai <= 27)
            val n: Long = if (ai < 24) {
                ai.toLong()
            } else {
                val width = 1 shl (ai - 24)
                protocolCheck(pos + width <= raw.size)
                // Accumulate in ULong so values >= 2^63 cannot wrap negative and bypass MAX_SAFE_UINT.
                var acc = 0UL
                for (i in 0 until width) {
                    acc = (acc shl 8) or nextByte().toULong()
                }
                protocolCheck(acc <= MAX_SAFE_UINT.toULong())
                acc.toLong()
            }

            if (major == 0) return CborUint(n)

            protocolCheck(n <= (raw.size - pos).toLong())
            val count = n.toInt()
            if (major == 2 || major == 3) {
                val data = raw.copyOfRange(pos, pos + count)
                pos += count
                if (major == 2) return CborBytes(data)
                protocolCheck(allowText)
                return CborText(decodeUtf8Strict(data))
            }

            protocolCheck(depth < MAX_CBOR_DEPTH)
            if (major == 4) {
                val items = ArrayList<CborValue>(count)
                for (i in 0 until count) items.add(read(depth + 1))
                return CborArray(items)
            }

            protocolCheck(major == 5 && count <= 24)
            val entries = LinkedHashMap<Int, CborValue>(count)
            var lastKey = -1
            for (i in 0 until count) {
                // Canonical uint keys 0..23 are always encoded as a single byte equal to the key value.
                val k = nextByte()
                protocolCheck(k in 0..23 && k > lastKey)
                entries[k] = read(depth + 1)
                lastKey = k
            }
            return CborMap(entries)
        }

        val result = read(0)
        protocolCheck(pos == raw.size && raw.contentEquals(encode(result, allowText)))
        return result
    }
}
