package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/** Metadata on a single signed sponsor entry. Never a source of credentials. */
data class RdRelayMarker(val generation: Long, val port: Int, val maxStreams: Int, val load: Int = 0)

private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
private val keyId = Regex("[A-Za-z0-9_-]{1,16}")
private val loginFamily = Regex("[A-Za-z0-9_-]{1,64}")
private val nodeAlias = Regex("[0-9a-f]{32}")

private fun JsonObject.count(key: String): Long? =
    get(key).primOrNull()?.takeUnless { it.isString }?.content?.toLongOrNull()?.takeIf { it in 1..MAX_SAFE_INTEGER }

private fun canonicalBytes(value: String): ByteArray? =
    Base64Url.decode(value)?.takeIf { Base64Url.encode(it) == value }

private fun validEndpoint(url: String, pin: String): Boolean =
    canonicalBytes(pin)?.size == 32 && '%' !in url && RelayRegions.validateOrigin(url, pin, Relay.MAIN) == url

private fun JsonObject.rdPort(): Int? = count("port")?.takeIf { it in 1024L..65535L }?.toInt()

private fun JsonObject.rdMarker(): RdRelayMarker? {
    if (str("group") != "community" || str("operator") != "sponsor" || str("state") != "active") return null
    val value = obj("rd") ?: return null
    if (value.count("v") != 1L || "webOrigin" in value) return null
    val generation = value.count("generation") ?: return null
    val port = value.rdPort() ?: return null
    val maxStreams = value.count("maxStreams")?.takeIf { it <= Int.MAX_VALUE }?.toInt() ?: return null
    val load = value["load"]?.let {
        it.primOrNull()?.takeUnless { p -> p.isString }?.content?.toIntOrNull()?.takeIf { n -> n in 0..100 }
            ?: return null
    } ?: 0
    return RdRelayMarker(generation, port, maxStreams, load)
}

/** Check conflicts before ordinary routing drops malformed, duplicate or excess entries. */
internal fun attachRdMarkers(entries: JsonArray, kept: MutableList<ListedRegion>, main: String) {
    val byId = mutableMapOf<String, JsonObject>()
    val duplicateIds = mutableSetOf<String>()
    val origins = mutableSetOf<String>()
    val conflicts = mutableSetOf<String>()
    fun reserve(origin: String) {
        if (!origins.add(origin)) conflicts.add(origin)
    }
    Relay.origin(main)?.let(::reserve)
    for (entry in entries) {
        if (entry !is JsonObject) continue
        entry.str("id")?.let { if (byId.put(it, entry) != null) duplicateIds.add(it) }
        val origin = entry.str("url")?.let(Relay::origin) ?: continue
        reserve(origin)
        val port = entry.obj("rd")?.rdPort() ?: continue
        reserve(origin.substringBeforeLast(':') + ":$port")
    }
    for ((index, region) in kept.withIndex()) {
        if (!region.isSponsor || region.id == "main" || region.id in duplicateIds || region.origin in conflicts) continue
        val raw = byId[region.id] ?: continue
        if (raw.str("url") != region.origin || !validEndpoint(region.origin, region.pin ?: continue)) continue
        val marker = raw.rdMarker() ?: continue
        if (region.rdOrigin(marker) !in conflicts) kept[index] = region.copy(rd = marker)
    }
}

/** Unknown RTTs rank after measured paths. Load affects new viewers only. */
internal fun List<ListedRegion>.rankedRdRegions(rtt: (String) -> Int?): List<ListedRegion> =
    sortedWith(compareBy(
        { rtt(it.origin) == null },
        { (rtt(it.origin) ?: 0).toLong() + it.penaltyMs + 2 * requireNotNull(it.rd).load },
        { it.id },
    ))

internal fun ListedRegion.rdOrigin(marker: RdRelayMarker): String =
    origin.substringBeforeLast(':') + ":" + marker.port

/** Check the local scope before disclosure. The listener verifies the signature and revocations. */
private fun claims(token: String, type: String): JsonObject? {
    if (token.length > Relay.MAX_ACCESS_TOKEN) return null
    val parts = token.split('.', limit = 4)
    if (parts.size != 3 || parts[0] != type || canonicalBytes(parts[2])?.size != 64) return null
    val payload = canonicalBytes(parts[1]) ?: return null
    return try {
        Json.parseToJsonElement(payload.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
    } catch (_: Exception) {
        null
    }
}

/** Bind an authenticated main view to the current account and login, independently of node aliases. */
internal fun RelayToken.rdFamily(account: String, now: Long): String? {
    val body = claims(token, "kr1") ?: return null
    if (account.isEmpty() || body.str("a") != account || body.count("e") != expiresAtMs || expiresAtMs <= now) return null
    return body.str("f")?.takeIf(loginFamily::matches)
}

private fun nodeClaims(token: String, expiresAtMs: Long, id: String, generation: Long, now: Long): JsonObject? {
    if (!RelayRegions.isRegionId(id) || id == "main" || generation !in 1..MAX_SAFE_INTEGER) return null
    val body = claims(token, "kr2") ?: return null
    if (body.str("n") != id || body.count("rd") != generation || body.count("e") != expiresAtMs) return null
    if (body.str("k")?.matches(keyId) != true || body.str("a")?.matches(nodeAlias) != true ||
        body.str("f")?.matches(nodeAlias) != true
    ) return null
    val issued = body.count("i") ?: return null
    if (issued > now + 300_000L || expiresAtMs <= now || expiresAtMs - issued !in 1L..3_600_000L) return null
    return body
}

/** Local only. Keep tokens and account aliases out of logs and paired control messages. */
internal class RdRelayGrant(
    val id: String,
    val url: String,
    val pin: String,
    val name: String,
    val names: Map<String, String>,
    val generation: Long,
    val maxStreams: Int,
    val token: String,
    val expiresAtMs: Long,
    val account: String,
    val family: String,
    val authorization: Any = Any(),
) {
    fun validForDial(now: Long = System.currentTimeMillis()): Boolean {
        val port = Relay.parseHttpOrigin(url)?.explicitPort ?: return false
        if (!validEndpoint(url, pin) || port !in 1024..65535 || maxStreams <= 0) return false
        val body = nodeClaims(token, expiresAtMs, id, generation, now) ?: return false
        return body.str("a") == account && body.str("f") == family
    }

    fun sameRoute(other: RdRelayGrant): Boolean =
        authorization === other.authorization && id == other.id && url == other.url && pin == other.pin &&
            generation == other.generation && maxStreams == other.maxStreams && account == other.account && family == other.family
}

internal fun ListedRegion.rdGrant(token: RelayToken, now: Long, previous: RdRelayGrant? = null): RdRelayGrant? {
    val marker = rd ?: return null
    val entry = token.nodeTokens[id] ?: return null
    val body = nodeClaims(entry.token, entry.expiresAtMs, id, marker.generation, now) ?: return null
    val account = body.str("a") ?: return null
    val family = body.str("f") ?: return null
    val endpoint = rdOrigin(marker)
    val authorization = previous?.takeIf {
        it.id == id && it.url == endpoint && it.pin == pin && it.generation == marker.generation &&
            it.maxStreams == marker.maxStreams && it.account == account && it.family == family
    }?.authorization ?: Any()
    return RdRelayGrant(
        id, endpoint, pin ?: return null, name, names, marker.generation, marker.maxStreams,
        entry.token, entry.expiresAtMs, account, family, authorization,
    )
}
