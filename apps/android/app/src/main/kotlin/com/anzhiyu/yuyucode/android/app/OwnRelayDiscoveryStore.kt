package com.anzhiyu.yuyucode.android.app

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.SecretStore

/** Non-sensitive summary of a saved self-hosted discovery relay (never contains the access key). */
data class OwnRelayDiscoverySummary(
    val url: String,
    val pinned: Boolean,
    val keyEnd: String,
    val id: String = OwnRelayDiscoveryStore.entryIdFor(url),
) {
    /** Display host (`host` or `host:port`) shown in UI lists. */
    val displayName: String
        get() = OwnRelay.name(url)
}

/** Validation or storage failure when saving a self-hosted relay discovery link. */
enum class OwnRelayDiscoveryInputError {
    /** Input is empty or not a valid self-hosted relay share link. */
    INVALID_LINK,

    /** Link is missing an access key (`#key=...`). */
    MISSING_KEY,

    /** Address belongs to an official Kettu domain and cannot be saved as a self-hosted relay. */
    KETTU_DOMAIN,

    /** Plaintext HTTP is disallowed for non-loopback addresses. */
    INSECURE_HTTP,

    /** TLS SPKI certificate pin is only valid for HTTPS origins. */
    INVALID_PIN,

    /** Maximum number of saved self-hosted discovery relays has been reached. */
    LIMIT_REACHED,

    /** Hardware-backed secure storage write failed. */
    STORAGE_FAILED,
}

/** Result of parsing, validating, and securely persisting a self-hosted relay discovery link. */
sealed class SaveOwnRelayDiscoveryResult {
    data class Saved(val summary: OwnRelayDiscoverySummary) : SaveOwnRelayDiscoveryResult()
    data class Failed(val error: OwnRelayDiscoveryInputError) : SaveOwnRelayDiscoveryResult()
}

/**
 * Hardware-backed secure store for 0..N independent self-hosted relay discovery links:
 * - Each relay's credential (`url`, `key`, `pin`) is stored under its own isolated [SecretStore]
 *   account (`own-relay-discovery-entry:<id>`) encrypted by AndroidKeyStore AES-256-GCM;
 * - An index (`own-relay-discovery-index`) records only non-sensitive entry IDs/metadata (zero keys);
 * - Automatically migrates legacy single-link storage (`own-relay-discovery`) on first access;
 * - Strictly validates origin, access key, and TLS SPKI pin on both write and read paths.
 */
class OwnRelayDiscoveryStore(
    private val secrets: SecretStore,
) {
    @Serializable
    internal data class StoredConfig(
        val url: String,
        val key: String,
        val pin: String? = null,
    )

    @Serializable
    internal data class StoredIndexEntry(
        val id: String,
        val url: String,
        val pinned: Boolean = false,
        val keyEnd: String = "",
    )

    @Serializable
    internal data class StoredIndex(
        val version: Int = 2,
        val entries: List<StoredIndexEntry> = emptyList(),
    )

    private val lock = Any()
    private val json = Json { ignoreUnknownKeys = true; isLenient = false }

    /**
     * Parses, validates, and securely saves a self-hosted discovery link.
     * Adds a new independent entry or replaces the existing entry with the same canonical origin,
     * promoting it to the front of the list so [read] / [summary] reflect the newest saved entry.
     */
    fun save(rawLink: String): SaveOwnRelayDiscoveryResult = addOrUpdate(rawLink, promoteToFront = true)

    /**
     * Adds a new independent self-hosted relay discovery link or updates an existing entry matching
     * the same canonical origin (up to [MAX_SAVED_RELAYS] entries).
     */
    fun addOrUpdate(
        rawLink: String,
        promoteToFront: Boolean = false,
    ): SaveOwnRelayDiscoveryResult = synchronized(lock) {
        val trimmed = rawLink.trim()
        if (trimmed.isEmpty()) {
            return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.INVALID_LINK)
        }
        val parsed = OwnRelay.parse(trimmed)
        if (parsed == null) {
            val addressPart = trimmed.substringBefore('#')
            val origin = Relay.origin(addressPart)
            if (origin != null) {
                when (OwnRelay.problem(origin)) {
                    OwnRelay.AddressProblem.KETTU ->
                        return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.KETTU_DOMAIN)
                    OwnRelay.AddressProblem.HTTP ->
                        return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.INSECURE_HTTP)
                    else -> Unit
                }
            }
            return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.INVALID_LINK)
        }
        when (OwnRelay.problem(parsed.url)) {
            OwnRelay.AddressProblem.KETTU ->
                return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.KETTU_DOMAIN)
            OwnRelay.AddressProblem.HTTP ->
                return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.INSECURE_HTTP)
            OwnRelay.AddressProblem.ADDRESS ->
                return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.INVALID_LINK)
            null -> Unit
        }
        val key = parsed.key?.takeIf { OwnRelay.isAccessKey(it) }
            ?: return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.MISSING_KEY)
        val pin = parsed.pin
        if (pin != null && (!parsed.url.startsWith("https:") || !HostRelay.isPin(pin))) {
            return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.INVALID_PIN)
        }

        migrateLegacyIfNeededLocked()
        val currentIndex = readIndexLocked().toMutableList()
        val entryId = entryIdFor(parsed.url)
        val existingIdx = currentIndex.indexOfFirst { it.id == entryId || it.url == parsed.url }
        if (existingIdx < 0 && currentIndex.size >= MAX_SAVED_RELAYS) {
            return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.LIMIT_REACHED)
        }

        val payload = json.encodeToString(StoredConfig(url = parsed.url, key = key, pin = pin))
            .toByteArray(Charsets.UTF_8)
        val writeEntryOk = runCatching {
            secrets.write(payload, entryAccountKey(entryId))
        }.isSuccess
        if (!writeEntryOk) {
            return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.STORAGE_FAILED)
        }

        val summary = toSummary(parsed.url, pin, key, entryId)
        val meta = StoredIndexEntry(id = entryId, url = parsed.url, pinned = summary.pinned, keyEnd = summary.keyEnd)
        if (existingIdx >= 0) {
            currentIndex.removeAt(existingIdx)
            if (promoteToFront) currentIndex.add(0, meta) else currentIndex.add(existingIdx, meta)
        } else {
            if (promoteToFront) currentIndex.add(0, meta) else currentIndex.add(meta)
        }

        val writeIndexOk = runCatching { writeIndexLocked(currentIndex) }.isSuccess
        if (!writeIndexOk) {
            if (existingIdx < 0) runCatching { secrets.delete(entryAccountKey(entryId)) }
            return@synchronized SaveOwnRelayDiscoveryResult.Failed(OwnRelayDiscoveryInputError.STORAGE_FAILED)
        }
        SaveOwnRelayDiscoveryResult.Saved(summary)
    }

    /** Decrypts and returns all saved self-hosted relay discovery links (each read from its isolated key). */
    fun readAll(): List<OwnRelay.Link> = synchronized(lock) {
        migrateLegacyIfNeededLocked()
        val entries = readIndexLocked()
        val out = ArrayList<OwnRelay.Link>(entries.size)
        val seenOrigins = HashSet<String>()
        for (meta in entries) {
            val link = readSingleEntryLocked(meta.id) ?: continue
            if (seenOrigins.add(link.url)) {
                out.add(link)
            }
        }
        out
    }

    /** Returns non-sensitive UI summaries for all saved self-hosted discovery relays. */
    fun summaries(): List<OwnRelayDiscoverySummary> = synchronized(lock) {
        migrateLegacyIfNeededLocked()
        val entries = readIndexLocked()
        val out = ArrayList<OwnRelayDiscoverySummary>(entries.size)
        for (meta in entries) {
            val link = readSingleEntryLocked(meta.id) ?: continue
            val key = link.key ?: continue
            out.add(toSummary(link.url, link.pin, key, meta.id))
        }
        out
    }

    /** Decrypts and reads the primary (first) saved self-hosted discovery link, or null if none. */
    fun read(): OwnRelay.Link? = readAll().firstOrNull()

    /** Returns the primary (first) non-sensitive discovery summary, or null if none. */
    fun summary(): OwnRelayDiscoverySummary? = summaries().firstOrNull()

    /** Removes a single saved self-hosted discovery relay by [idOrUrl] and deletes its isolated secret key. */
    fun remove(idOrUrl: String): Boolean = synchronized(lock) {
        migrateLegacyIfNeededLocked()
        val normalizedUrl = Relay.origin(idOrUrl)
        val current = readIndexLocked().toMutableList()
        val idx = current.indexOfFirst { entry ->
            entry.id == idOrUrl || (normalizedUrl != null && entry.url == normalizedUrl)
        }
        if (idx < 0) return@synchronized false
        val removed = current.removeAt(idx)
        runCatching { secrets.delete(entryAccountKey(removed.id)) }
        if (current.isEmpty()) {
            runCatching { secrets.delete(INDEX_ACCOUNT) }
        } else {
            runCatching { writeIndexLocked(current) }
        }
        true
    }

    /** Clears all saved self-hosted discovery relays, deleting every isolated secret key and the index. */
    fun clear() = synchronized(lock) {
        val current = readIndexLocked()
        for (entry in current) {
            runCatching { secrets.delete(entryAccountKey(entry.id)) }
        }
        runCatching { secrets.delete(INDEX_ACCOUNT) }
        runCatching { secrets.delete(SECRET_ACCOUNT) }
        Unit
    }

    private fun migrateLegacyIfNeededLocked() {
        val existingIndex = runCatching { secrets.read(INDEX_ACCOUNT) }.getOrNull()
        if (existingIndex != null) return
        val legacyBytes = runCatching { secrets.read(SECRET_ACCOUNT) }.getOrNull() ?: return
        val legacy = decodeValidatedConfig(legacyBytes)
        if (legacy == null) {
            runCatching { secrets.delete(SECRET_ACCOUNT) }
            return
        }
        val legacyKey = legacy.key ?: return
        val entryId = entryIdFor(legacy.url)
        val payload = json.encodeToString(StoredConfig(url = legacy.url, key = legacyKey, pin = legacy.pin))
            .toByteArray(Charsets.UTF_8)
        val wroteEntry = runCatching { secrets.write(payload, entryAccountKey(entryId)) }.isSuccess
        if (!wroteEntry) return
        val meta = StoredIndexEntry(
            id = entryId,
            url = legacy.url,
            pinned = !legacy.pin.isNullOrBlank(),
            keyEnd = legacyKey.takeLast(KEY_END_LENGTH),
        )
        val wroteIndex = runCatching { writeIndexLocked(listOf(meta)) }.isSuccess
        if (wroteIndex) {
            runCatching { secrets.delete(SECRET_ACCOUNT) }
        }
    }

    private fun readIndexLocked(): List<StoredIndexEntry> {
        val raw = runCatching { secrets.read(INDEX_ACCOUNT) }.getOrNull() ?: return emptyList()
        val parsed = runCatching {
            json.decodeFromString(StoredIndex.serializer(), raw.toString(Charsets.UTF_8))
        }.getOrNull() ?: return emptyList()
        return parsed.entries
    }

    private fun writeIndexLocked(entries: List<StoredIndexEntry>) {
        val encoded = json.encodeToString(StoredIndex.serializer(), StoredIndex(version = 2, entries = entries))
            .toByteArray(Charsets.UTF_8)
        secrets.write(encoded, INDEX_ACCOUNT)
    }

    private fun readSingleEntryLocked(entryId: String): OwnRelay.Link? {
        val raw = runCatching { secrets.read(entryAccountKey(entryId)) }.getOrNull() ?: return null
        return decodeValidatedConfig(raw)
    }

    private fun decodeValidatedConfig(rawBytes: ByteArray): OwnRelay.Link? {
        val stored = runCatching {
            json.decodeFromString(StoredConfig.serializer(), rawBytes.toString(Charsets.UTF_8))
        }.getOrNull() ?: return null
        val origin = Relay.origin(stored.url) ?: return null
        if (OwnRelay.problem(origin) != null) return null
        if (!OwnRelay.isAccessKey(stored.key)) return null
        val pin = stored.pin
        if (pin != null && (!origin.startsWith("https:") || !HostRelay.isPin(pin))) {
            return null
        }
        return OwnRelay.Link(url = origin, key = stored.key, pin = pin)
    }

    private fun toSummary(url: String, pin: String?, key: String, id: String): OwnRelayDiscoverySummary =
        OwnRelayDiscoverySummary(
            url = url,
            pinned = !pin.isNullOrBlank(),
            keyEnd = key.takeLast(KEY_END_LENGTH),
            id = id,
        )

    companion object {
        /** Legacy single-entry SecretStore key (automatically migrated to isolated multi-entry keys). */
        internal const val SECRET_ACCOUNT: String = "own-relay-discovery"
        internal const val INDEX_ACCOUNT: String = "own-relay-discovery-index"
        internal const val ENTRY_ACCOUNT_PREFIX: String = "own-relay-discovery-entry:"
        const val MAX_SAVED_RELAYS: Int = Relay.MAX_SAVED_OWN_RELAYS
        private const val KEY_END_LENGTH: Int = 4

        internal fun entryIdFor(url: String): String {
            val normalized = Relay.origin(url) ?: url.trim()
            return HexCodec.encode(CryptoPrimitives.sha256(normalized.toByteArray(Charsets.UTF_8)).copyOfRange(0, 8))
        }

        internal fun entryAccountKey(entryId: String): String = "$ENTRY_ACCOUNT_PREFIX$entryId"
    }
}
