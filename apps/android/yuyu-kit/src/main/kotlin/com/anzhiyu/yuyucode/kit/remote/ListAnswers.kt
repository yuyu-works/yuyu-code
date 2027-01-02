package com.anzhiyu.yuyucode.kit.remote

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Per-host in-memory cache for conditional list responses (`list-etag`).
 *
 * Owned by one [RemoteChannel] and guarded by its channel lock. Cached entries are isolated by
 * host, device, account, list epoch, method, and canonical parameters, bounded to [LIMIT_BYTES]
 * per computer with least-recently-used eviction. Only a fresh matching `notModified: true` reply
 * from the host can release a cached entry.
 */
internal class ListAnswers(
    private val limitBytes: Int = LIMIT_BYTES,
) {
    private class Scope(
        val hostId: String,
        val deviceId: String?,
        val localDeviceId: String?,
        val hostAccount: String?,
        val clientAccount: String?,
        val epoch: String,
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Scope) return false
            return hostId == other.hostId &&
                deviceId == other.deviceId &&
                localDeviceId == other.localDeviceId &&
                hostAccount == other.hostAccount &&
                clientAccount == other.clientAccount &&
                epoch == other.epoch
        }

        override fun hashCode(): Int {
            var result = hostId.hashCode()
            result = 31 * result + (deviceId?.hashCode() ?: 0)
            result = 31 * result + (localDeviceId?.hashCode() ?: 0)
            result = 31 * result + (hostAccount?.hashCode() ?: 0)
            result = 31 * result + (clientAccount?.hashCode() ?: 0)
            result = 31 * result + epoch.hashCode()
            return result
        }

        // Never print listEpoch in diagnostics or logs.
        override fun toString(): String = "ListAnswers.Scope(hostId=$hostId)"
    }

    /** Per-request handle bound to the scope generation at send time; never prints its tag. */
    class Read internal constructor(
        internal val key: String,
        internal val keyBytes: Int,
        internal val generation: Long,
        internal val seq: Long,
        val condition: String,
    ) {
        override fun toString(): String = "ListAnswers.Read(generation=$generation, seq=$seq)"
    }

    private class Entry(
        val value: JsonElement,
        val tag: String,
        val cost: Int,
        val seq: Long,
    ) {
        override fun toString(): String = "ListAnswers.Entry(cost=$cost, seq=$seq)"
    }

    private val entries = LinkedHashMap<String, Entry>(16, 0.75f, true)
    private var usedBytes: Int = 0
    private var scope: Scope? = null
    private var generation: Long = 0L
    private var nextSeq: Long = 0L

    internal val enabled: Boolean
        get() = scope != null

    internal val cachedEntryCount: Int
        get() = entries.size

    internal val cachedBytes: Int
        get() = usedBytes

    /** Re-evaluates capability and epoch on every welcome (connect, move, standby promote, resume). */
    fun welcome(
        hostId: String,
        deviceId: String?,
        localDeviceId: String?,
        hostAccount: String?,
        clientAccount: String?,
        welcome: Welcome,
    ) {
        val epoch = welcome.listEpoch?.takeIf {
            LIST_ETAG_FEATURE in welcome.features &&
                it.isNotEmpty() &&
                it.toByteArray(Charsets.UTF_8).size <= MAX_LIST_EPOCH_BYTES
        }
        val next = if (epoch != null) {
            Scope(
                hostId = hostId,
                deviceId = deviceId,
                localDeviceId = localDeviceId,
                hostAccount = hostAccount,
                clientAccount = clientAccount,
                epoch = epoch,
            )
        } else {
            null
        }
        if (next != scope) {
            clear()
        }
        scope = next
    }

    /** Clears all cached entries and bumps the generation so in-flight reads cannot reuse or save. */
    fun clear() {
        generation += 1L
        entries.clear()
        usedBytes = 0
    }

    /** Clears cache, bumps generation, and disables conditional reads until the next valid welcome. */
    fun reset() {
        clear()
        scope = null
    }

    /**
     * Releases cached entries under system memory pressure without bumping the generation, so an
     * in-flight conditional request that receives `notModified` can retry once unconditionally.
     */
    fun trimMemory() {
        entries.clear()
        usedBytes = 0
    }

    /**
     * Prepares a conditional read handle for [method] and [params], or returns null when
     * conditional lists are disabled, the method is out of scope, or the key exceeds the budget.
     */
    fun begin(method: String, params: JsonElement): Read? {
        if (scope == null || method !in METHODS) return null
        val (key, keyBytes) = canonicalKey(method, params) ?: return null
        if (keyBytes > limitBytes) return null
        val entry = entries[key]
        val seq = ++nextSeq
        return Read(
            key = key,
            keyBytes = keyBytes,
            generation = generation,
            seq = seq,
            condition = entry?.tag ?: "",
        )
    }

    /** True when [read] still belongs to the active scope and generation. */
    fun current(read: Read): Boolean = scope != null && read.generation == generation

    /**
     * Returns the cached immutable [JsonElement] only when [read] is current and all three tags
     * (request condition, host reply tag, and stored entry tag) are valid and identical.
     */
    fun restore(read: Read, replyTag: String?): JsonElement? {
        if (!current(read)) return null
        if (!isValidEtag(read.condition) || !isValidEtag(replyTag)) return null
        if (read.condition != replyTag) return null
        val entry = entries[read.key] ?: return null
        if (entry.tag != read.condition || entry.tag != replyTag) return null
        return entry.value
    }

    /**
     * Stores a fully decoded immutable [JsonElement] when [read] is still current, [etag] is a
     * valid 64-char lowercase hex digest, and the total entry cost fits within [limitBytes].
     */
    fun save(read: Read, etag: String?, result: JsonElement, rawBytesSize: Int? = null) {
        if (!current(read)) return
        val existing = entries[read.key]
        if (existing != null && existing.seq > read.seq) return
        if (!isValidEtag(etag)) {
            removeEntry(read.key)
            return
        }
        val tag = etag!!
        val valueBytes = rawBytesSize?.toLong() ?: jsonUtf8ByteSize(result)
        if (valueBytes < 0L) return
        val cost = valueBytes + read.keyBytes.toLong() + tag.length.toLong()
        if (cost > limitBytes.toLong()) {
            removeEntry(read.key)
            return
        }
        removeEntry(read.key)
        val costInt = cost.toInt()
        val iterator = entries.entries.iterator()
        while (usedBytes + costInt > limitBytes && iterator.hasNext()) {
            val oldest = iterator.next()
            usedBytes -= oldest.value.cost
            iterator.remove()
        }
        if (usedBytes + costInt > limitBytes) return
        entries[read.key] = Entry(value = result, tag = tag, cost = costInt, seq = read.seq)
        usedBytes += costInt
    }

    private fun removeEntry(key: String) {
        entries.remove(key)?.let { usedBytes -= it.cost }
    }

    companion object {
        /** Per-host in-memory cache budget (4 MiB). */
        const val LIMIT_BYTES: Int = 4 * 1024 * 1024

        /** Maximum UTF-8 byte length accepted for `welcome.listEpoch`. */
        const val MAX_LIST_EPOCH_BYTES: Int = 64

        /** Exact set of RPC methods eligible for `ifNoneMatch` / `notModified` revalidation. */
        val METHODS: Set<String> = setOf(
            "bots.list",
            "routines.list",
            "agents.list",
            "agents.options",
            "agentInbox.list",
            "artifacts.list",
            "usage.summary",
        )

        private val canonicalJson = Json {
            isLenient = false
            encodeDefaults = true
            explicitNulls = true
        }

        /** Validates a 64-character lowercase hexadecimal SHA-256 tag. */
        internal fun isValidEtag(tag: String?): Boolean {
            if (tag == null || tag.length != 64) return false
            for (i in 0 until 64) {
                val c = tag[i]
                if ((c !in '0'..'9') && (c !in 'a'..'f')) return false
            }
            return true
        }

        /** Encodes `[method, sortedParams]` into a stable canonical JSON key and its UTF-8 byte size. */
        internal fun canonicalKey(method: String, params: JsonElement): Pair<String, Int>? {
            val sortedParams = try {
                NoiseChannel.sortKeys(params)
            } catch (_: Throwable) {
                return null
            }
            val key = try {
                canonicalJson.encodeToString(
                    JsonElement.serializer(),
                    JsonArray(listOf(JsonPrimitive(method), sortedParams)),
                )
            } catch (_: Throwable) {
                return null
            }
            return key to key.toByteArray(Charsets.UTF_8).size
        }

        /** Computes exact UTF-8 serialized JSON byte size iteratively without allocating a full string. */
        internal fun jsonUtf8ByteSize(root: JsonElement): Long {
            var total = 0L
            val stack = ArrayDeque<JsonElement>()
            stack.addLast(root)
            while (stack.isNotEmpty()) {
                when (val element = stack.removeLast()) {
                    is JsonNull -> total += 4L
                    is JsonPrimitive -> {
                        total += if (element.isString) {
                            2L + jsonStringUtf8Bytes(element.content)
                        } else {
                            element.content.length.toLong()
                        }
                    }
                    is JsonArray -> {
                        total += 2L
                        val size = element.size
                        if (size > 1) total += (size - 1).toLong()
                        for (i in 0 until size) {
                            stack.addLast(element[i])
                        }
                    }
                    is JsonObject -> {
                        total += 2L
                        val size = element.size
                        if (size > 1) total += (size - 1).toLong()
                        for ((key, value) in element) {
                            total += 2L + jsonStringUtf8Bytes(key) + 1L
                            stack.addLast(value)
                        }
                    }
                }
            }
            return total
        }

        private fun jsonStringUtf8Bytes(text: String): Long {
            var bytes = 0L
            var i = 0
            val len = text.length
            while (i < len) {
                val ch = text[i]
                val code = ch.code
                when {
                    ch == '"' || ch == '\\' || ch == '\b' || ch == '\u000C' || ch == '\n' || ch == '\r' || ch == '\t' -> {
                        bytes += 2L
                        i++
                    }
                    code < 0x20 -> {
                        bytes += 6L
                        i++
                    }
                    code <= 0x7F -> {
                        bytes += 1L
                        i++
                    }
                    code <= 0x7FF -> {
                        bytes += 2L
                        i++
                    }
                    Character.isHighSurrogate(ch) && i + 1 < len && Character.isLowSurrogate(text[i + 1]) -> {
                        bytes += 4L
                        i += 2
                    }
                    else -> {
                        bytes += 3L
                        i++
                    }
                }
            }
            return bytes
        }
    }
}
