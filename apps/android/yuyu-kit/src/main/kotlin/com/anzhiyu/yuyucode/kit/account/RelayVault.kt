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
) {
    fun withTokens(tokens: RelayToken) = RelayGrant(tokens, receivedAt, elapsedAt)

    // A clock correction cannot give a token more time. A large jump calls for a new exchange.
    fun checkedTime(wall: Long, elapsed: Long): Long {
        if (wall < receivedAt || elapsed < elapsedAt) return Long.MAX_VALUE
        val age = elapsed - elapsedAt
        if (age > RelayToken.MAX_LIFETIME_MS || kotlin.math.abs(wall - receivedAt - age) > 300_000L) return Long.MAX_VALUE
        return maxOf(wall, receivedAt + age)
    }

    fun forStorage(account: String, wall: Long, elapsed: Long): RelayGrant? {
        val now = checkedTime(wall, elapsed)
        if (now == Long.MAX_VALUE || receivedAt <= 0 || elapsedAt < 0) return null
        val held = credentials
        if (!held.token.startsWith("kr1.") || held.token.length !in 5..Relay.MAX_ACCESS_TOKEN) return null
        val owner = claims(held.token)?.str("a")
        if (owner != null && owner != account) return null
        val groups = held.effectiveRelayGroups
        if (groups.distinct().size != groups.size || held.nodeTokens.size > RelayRegions.MAX_LISTED) return null
        val latest = receivedAt + RelayToken.MAX_LIFETIME_MS
        if (held.expiresAtMs !in 1..latest || held.deadlineMs !in held.expiresAtMs..latest) return null
        val nodes = held.nodeTokens.filter { (id, node) ->
            id != "main" && RelayRegions.isRegionId(id) && node.token.length <= Relay.MAX_ACCESS_TOKEN &&
                node.expiresAtMs in 1..latest && node.deadlineMs in node.expiresAtMs..latest && node.deadlineMs > now &&
                Relay.nodeOfToken(node.token) == id && claims(node.token)?.containsKey("rd") == false
        }
        if (held.deadlineMs <= now && nodes.values.none { it.validUntilMs != null }) return null
        return withTokens(held.copy(relayGroups = groups, nodeTokens = nodes))
    }

    private fun claims(token: String): JsonObject? {
        val bytes = Base64Url.decode(token.substringAfter('.').substringBefore('.')) ?: return null
        return runCatching { YuyuJson.parseToJsonElement(bytes.decodeToString()) as? JsonObject }.getOrNull()
    }
}

/** Called only while the account mutex owns the login. No access or refresh token goes into the record. */
internal class RelayVault(private val store: SecretStore) {
    private val key = "relay-grants-v1"

    @Serializable
    private class Record(val binding: String, val grant: RelayGrant)

    fun binding(origin: String, instance: String, login: AccountStore.Stored): String {
        val fields = listOf(origin, instance, login.account.profile.id, requireNotNull(login.refreshToken))
        val bytes = JsonArray(fields.map { JsonPrimitive(it) }).toString().encodeToByteArray()
        return Base64Url.encode(CryptoPrimitives.sha256(bytes))
    }

    fun read(binding: String): RelayGrant? {
        try {
            val bytes = store.read(key) ?: return null
            if (bytes.size <= 256 * 1024) {
                val record = YuyuJson.decodeFromString(Record.serializer(), bytes.decodeToString(throwOnInvalidSequence = true))
                if (record.binding == binding) return record.grant
            }
        } catch (_: Exception) {
            // Only the optional local copy failed.
        }
        clear()
        return null
    }

    fun write(binding: String, grant: RelayGrant?) {
        if (grant != null) {
            try {
                val value = YuyuJson.encodeToString(Record.serializer(), Record(binding, grant))
                store.write(value.encodeToByteArray(), key)
                return
            } catch (_: Exception) {
                // Do not leave a previous grant available after a failed replacement.
            }
        }
        clear()
    }

    fun clear() {
        try {
            store.delete(key)
        } catch (_: Exception) {
            runCatching { store.write(byteArrayOf(), key) }
        }
    }
}
