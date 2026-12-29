package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegions
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Keep both readings from the exchange, even when rewriting a subset after a refusal. */
@Serializable
internal class RelayGrant(
    val credentials: RelayToken,
    private val receivedAt: Long,
    private val elapsedAt: Long,
    private val bootId: Int? = null,
) {
    fun withTokens(tokens: RelayToken) = RelayGrant(tokens, receivedAt, elapsedAt, bootId)

    val extended: Boolean
        get() = credentials.validUntilMs != null || credentials.nodeTokens.values.any { it.validUntilMs != null }

    fun rebooted(elapsed: Long, bootId: Int?): Boolean = extended &&
        (elapsed < elapsedAt || (this.bootId != null && bootId != null && this.bootId != bootId))

    // A relay accepts server timestamps. During the same boot only elapsedRealtime advances them.
    fun checkedTime(wall: Long, elapsed: Long, bootId: Int? = null): Long {
        if (!extended) return wall
        val start = credentials.serverTimeMs ?: receivedAt
        val age = if (rebooted(elapsed, bootId)) wall - receivedAt else elapsed - elapsedAt
        return start + age.coerceIn(0L, RelayToken.MAX_LIFETIME_MS)
    }

    private fun belongsTo(account: String?): Boolean =
        account == null || claims(credentials.token)?.str("a")?.let { it == account } != false

    private fun ordinaryNode(id: String, node: RelayToken.NodeToken, account: String?): Boolean {
        if (Relay.nodeOfToken(node.token, ordinary = true) != id) return false
        // The account service uses a different pseudonym for every sponsor node.
        if (id.startsWith("s-") || account == null) return true
        return claims(node.token)?.str("a")?.let { it == account } != false
    }

    /** An empty ordinary list can mean the issuer could not fetch its catalog. Preserve remaining time only. */
    fun forExchange(previous: RelayGrant?, account: String?): RelayGrant? {
        if (!belongsTo(account)) return null
        val held = credentials
        if (!held.emptyNodeTable || held.nodeTokens.isNotEmpty() || previous == null || !previous.belongsTo(account)) {
            if (account == null) return this
            return withTokens(held.copy(nodeTokens = held.nodeTokens.filter { (id, node) -> ordinaryNode(id, node, account) }))
        }
        val oldNow = previous.checkedTime(receivedAt, elapsedAt, bootId)
        val now = held.serverTimeMs ?: receivedAt
        val nodes = previous.credentials.nodeTokens.filter { (id, node) ->
            node.deadlineMs - oldNow in 1..RelayToken.MAX_LIFETIME_MS && ordinaryNode(id, node, account)
        }.mapValues { (_, node) ->
            // The next response may be missing Date, or the phone may have changed its clock.
            node.copy(
                expiresAtMs = (now + (node.expiresAtMs - oldNow)).coerceAtLeast(1L),
                validUntilMs = node.validUntilMs?.let { now + (it - oldNow) },
            )
        }
        return withTokens(held.copy(nodeTokens = nodes))
    }

    fun forStorage(account: String, wall: Long, elapsed: Long, bootId: Int? = null): RelayGrant? {
        val now = checkedTime(wall, elapsed, bootId)
        if (receivedAt <= 0 || elapsedAt < 0) return null
        val held = credentials
        val groups = held.effectiveRelayGroups
        if (groups.distinct().size != groups.size || held.nodeTokens.size > RelayRegions.MAX_LISTED) return null
        val latest = (held.serverTimeMs ?: receivedAt) + RelayToken.MAX_LIFETIME_MS
        val nodesOnly = held.token.isEmpty()
        if (nodesOnly) {
            if (held.expiresAtMs != 0L || held.validUntilMs != null || held.relayGroups == null) return null
        } else {
            if (!held.token.startsWith("kr1.") || held.token.length !in 5..Relay.MAX_ACCESS_TOKEN) return null
            if (!belongsTo(account)) return null
            if (held.expiresAtMs !in 1..latest || held.deadlineMs !in held.expiresAtMs..latest) return null
        }
        val nodes = held.nodeTokens.filter { (id, node) ->
            (!nodesOnly || node.validUntilMs != null) && id != "main" && RelayRegions.isRegionId(id) &&
                node.token.length <= Relay.MAX_ACCESS_TOKEN &&
                node.expiresAtMs in 1..latest && node.deadlineMs in node.expiresAtMs..latest && node.deadlineMs > now &&
                ordinaryNode(id, node, account)
        }
        if ((nodesOnly || held.deadlineMs <= now) && nodes.values.none { it.validUntilMs != null }) return null
        return withTokens(held.copy(relayGroups = groups, nodeTokens = nodes))
    }

    private fun claims(token: String): JsonObject? {
        val bytes = Base64Url.decode(token.substringAfter('.').substringBefore('.')) ?: return null
        return runCatching { YuyuJson.parseToJsonElement(bytes.decodeToString()) as? JsonObject }.getOrNull()
    }
}

/** Non-secret storage independent of the key needed to read or replace a grant. */
interface RelayInvalidations {
    fun readInvalidation(): String?
    fun writeInvalidation(value: String?)
}

/** Only [read] runs outside the account lock. Writes during a read supersede its result. */
internal class RelayVault(private val store: SecretStore) {
    private val key = "relay-grants-v1"
    private val invalidations = store as? RelayInvalidations
    private var reading = false
    @Volatile private var pending: Change? = null
    @Volatile private var checkMarkedCopy = false
    val needsWrite get() = pending != null
    val needsRetry get() = needsWrite || checkMarkedCopy

    @Serializable
    private class Record(val binding: String, val grant: RelayGrant)

    @Serializable
    private class Invalid(val binding: String, val refused: Set<String>, val all: Boolean)

    private class Change(val record: Record?, val invalid: Invalid?)

    class Read(val grant: RelayGrant? = null, val refused: Set<String> = emptySet(), val repair: Boolean = false)

    fun binding(origin: String, instance: String, login: AccountStore.Stored): String {
        val fields = listOf(origin, instance, login.account.profile.id, requireNotNull(login.refreshToken))
        val bytes = JsonArray(fields.map { JsonPrimitive(it) }).toString().encodeToByteArray()
        return Base64Url.encode(CryptoPrimitives.sha256(bytes))
    }

    fun beginRead(): Boolean {
        if (reading) return false
        reading = true
        return true
    }

    private fun invalidation(): Invalid? = invalidations?.readInvalidation()?.let {
        YuyuJson.decodeFromString(Invalid.serializer(), it)
    }

    /** Check a reissued value even when a keystore read is blocked or has failed. */
    fun refused(binding: String): Set<String>? = try {
        invalidation()?.takeIf { it.binding == binding }?.refused.orEmpty()
    } catch (_: Exception) {
        null
    }

    /** Null means the system could not answer. Only bytes we actually received can be malformed. */
    fun read(binding: String): Read? {
        val bytes: ByteArray?
        val invalid: Invalid?
        try {
            bytes = store.read(key)
            invalid = invalidation()
        } catch (_: Exception) {
            return null
        }
        val marked = invalid?.takeIf { it.binding == binding }
        val refused = marked?.refused.orEmpty()
        if (bytes == null) return Read(refused = refused, repair = invalid != null)
        val record = if (bytes.size > 256 * 1024) null else runCatching {
            YuyuJson.decodeFromString(Record.serializer(), bytes.decodeToString(throwOnInvalidSequence = true))
        }.getOrNull()
        if (record == null || record.binding != binding || marked?.all == true) {
            return Read(refused = refused, repair = true)
        }
        return Read(record.grant.without(refused), refused, repair = invalid != null)
    }

    /** A sign-out or a newer exchange can finish while the system is still unlocking the key. */
    fun endRead(): Boolean {
        reading = false
        if (pending == null) return true
        retry()
        return false
    }

    fun write(binding: String, grant: RelayGrant?, refused: Set<String> = emptySet(), discard: Boolean = true) {
        val rejected = refused.toSet()
        val unsaved = pending?.record
        if (grant == null && (!discard || unsaved != null && unsaved.binding == binding && unsaved.grant.without(rejected) == null)) {
            // The refused token may never have made it to disk. Inspect the copy before erasing it.
            if (discard) pending = null
            if (rejected.isNotEmpty()) {
                checkMarkedCopy = true
                mark(Invalid(binding, rejected, all = false))
            }
            return
        }
        val invalid = when {
            rejected.isNotEmpty() -> Invalid(binding, rejected, all = false)
            grant == null -> Invalid(binding, emptySet(), all = true)
            else -> null
        }
        replace(Change(grant?.let { Record(binding, it) }, invalid))
    }

    fun clear(binding: String? = null) {
        replace(Change(null, binding?.let { Invalid(it, emptySet(), all = true) }))
    }

    private fun replace(change: Change) {
        checkMarkedCopy = false
        pending = change
        if (reading) change.invalid?.let(::mark) else retry()
    }

    /** An unwritten renewal can be the only copy left when relay support resumes. */
    fun retry(binding: String): Read {
        val change = pending ?: return Read()
        val refused = change.invalid?.takeIf { it.binding == binding }?.refused.orEmpty()
        val grant = change.record?.takeIf { it.binding == binding }?.grant?.without(refused)
        retry()
        return Read(grant, refused)
    }

    fun retry() {
        if (reading) return
        val change = pending ?: return
        try {
            val record = change.record
            if (record == null) {
                store.delete(key)
            } else {
                val value = YuyuJson.encodeToString(Record.serializer(), record)
                store.write(value.encodeToByteArray(), key)
            }
        } catch (_: Exception) {
            // A failed renewal write does not make the previous copy invalid.
            change.invalid?.let(::mark)
            return
        }
        pending = null
        mark(null)
    }

    private fun mark(invalid: Invalid?) {
        runCatching {
            invalidations?.writeInvalidation(invalid?.let { YuyuJson.encodeToString(Invalid.serializer(), it) })
        }
    }
}

internal fun RelayGrant.without(refused: Set<String>): RelayGrant? {
    if (refused.isEmpty()) return this
    fun rejected(token: String) = Base64Url.encode(CryptoPrimitives.sha256(token.encodeToByteArray())) in refused
    val nodesOnly = credentials.token.isEmpty() || rejected(credentials.token)
    val kept = credentials.nodeTokens.filterValues { (!nodesOnly || it.validUntilMs != null) && !rejected(it.token) }
    if (nodesOnly) {
        if (kept.isEmpty()) return null
        // Keep the original clock and entitlements, but never serialize the refused main credential.
        return withTokens(credentials.copy(
            token = "", expiresAtMs = 0L, validUntilMs = null,
            relayGroups = credentials.effectiveRelayGroups, nodeTokens = kept,
        ))
    }
    return if (kept.size == credentials.nodeTokens.size) this else withTokens(credentials.copy(nodeTokens = kept))
}
