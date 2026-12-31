package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.PushContent
import com.anzhiyu.yuyucode.kit.push.PushHosts
import com.anzhiyu.yuyucode.kit.push.PushNotice
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

internal data class SubscriptionLogin(val server: String, val account: String?, val generation: Long)

internal class SavedSubscriptionAlerts(
    val tags: Set<String> = emptySet(), val shown: String? = null, val receipts: String? = null,
)

/** Online snapshots have no session. Several computers can report the same subscription. */
internal class SubscriptionAlerts(
    private val load: () -> SavedSubscriptionAlerts = { SavedSubscriptionAlerts() },
    private val save: (SavedSubscriptionAlerts) -> Unit = {},
    private val pairedHostIds: (SubscriptionLogin) -> List<String> = { emptyList() },
    private val epochDay: () -> Long = { TimeUnit.MILLISECONDS.toDays(System.currentTimeMillis()) },
    private val update: (String, PushPresentation?) -> Boolean,
) {
    private data class Receipt(val host: String, val day: Long)

    private var login: SubscriptionLogin? = null
    private var issued by mutableStateOf(emptyMap<String, String>())
    private val pending = mutableMapOf<String, Any>()
    private val shown = mutableMapOf<String, Set<String>>()
    private var needsRestore = true
    private val removedBeforeRestore = mutableSetOf<String>()
    private var receiptScope = ""
    private val seen = linkedMapOf<String, Receipt>()
    private val fingerprint = Regex("[a-f0-9]{32}")

    fun syncLogin(current: SubscriptionLogin) {
        if (login == current) return
        if (login != null) clear()
        // Do not accept snapshots or taps until the previous delivery state is known.
        val restored = if (needsRestore) {
            retryStorage {
                val saved = load()
                saved to saved.receipts?.let { YuyuJson.parseToJsonElement(it) as JsonObject }
            } ?: return
        } else null
        needsRestore = false
        login = current
        // Scope receipts by login fingerprint. The local generation changes across processes.
        val owner = jsonObj("server" to current.server, "account" to current.account)
        receiptScope = HexCodec.encode(CryptoPrimitives.sha256(owner.toString().encodeToByteArray()).copyOf(16))
        if (restored == null) return
        val (saved, receipts) = restored
        issued = saved.tags.associate { it.substringBefore(':') to it.substringAfter(':') }
        saved.shown?.let(::restoreShown)
        receipts?.let(::restoreReceipts)
        if (removedBeforeRestore.isNotEmpty()) {
            for (id in removedBeforeRestore) shown.remove(id)
            seen.values.removeAll { it.host in removedBeforeRestore }
            remember(issued - removedBeforeRestore)
            removedBeforeRestore.clear()
        }
    }

    private fun restoreReceipts(saved: JsonObject) {
        val entries = saved.obj(receiptScope)
        if (entries == null) {
            remember(issued)
            return
        }
        val today = epochDay()
        var migrated = false
        for ((item, value) in entries) {
            val legacy = value.strVal()
            val hostId = legacy ?: value.str("host") ?: continue
            if (!fingerprint.matches(item) || !fingerprint.matches(hostId)) continue
            val day = if (legacy != null) today else value.long("day") ?: continue
            if (legacy != null) migrated = true
            seen[item] = Receipt(hostId, day)
        }
        expireReceipts(today)
        trimReceipts()
        if (migrated || entries.size != seen.size) remember(issued)
    }

    // A visible notice may outlive its receipts. Only trust a complete list for this login and tap.
    private fun restoreShown(saved: String) {
        val root = runCatching { YuyuJson.parseToJsonElement(saved) as? JsonObject }.getOrNull() ?: return
        if (root["version"] != JsonPrimitive(1)) return
        val rows = root.obj(receiptScope) ?: return
        for ((id, token) in issued) {
            val items = rows.arr("$id:$token") ?: continue
            val keys = items.mapNotNull { it.strVal()?.takeIf(fingerprint::matches) }.toSet()
            if (keys.isNotEmpty() && keys.size == items.size) shown[id] = keys
        }
    }

    // Computers can reuse stop keys. A future sighting is invalid after a clock correction.
    private fun expireReceipts(today: Long) = seen.values.removeAll { it.day > today || it.day <= today - 14 }

    // A trusted snapshot renews existing receipts even if reading preferences later fails.
    private fun observeReceipts(keys: List<String>) {
        val today = epochDay()
        var changed = expireReceipts(today)
        for (item in keys) {
            val receipt = seen[item] ?: continue
            if (receipt.day == today) continue
            seen[item] = receipt.copy(day = today)
            changed = true
        }
        if (changed) remember(issued)
    }

    private fun trimReceipts() {
        while (seen.size > 512) seen.remove(seen.keys.first())
    }

    private fun <T> retryStorage(operation: () -> T): T? =
        runCatching(operation).recoverCatching { operation() }.getOrNull()

    fun clear(knownHosts: Collection<String> = emptyList()) {
        pending.clear()
        needsRestore = false
        removedBeforeRestore.clear()
        shown.clear()
        seen.clear()
        // Earlier versions may have left a system notice without any membership record.
        val hosts = issued.keys + login?.let(pairedHostIds).orEmpty() + knownHosts
        remember(emptyMap())
        for (id in hosts) update(id, null)
    }

    fun removeHost(hostId: String) {
        pending.remove(hostId)
        if (needsRestore) removedBeforeRestore.add(hostId)
        withdraw(hostId, seen.values.removeAll { it.host == hostId })
    }

    private fun withdraw(hostId: String, receiptsChanged: Boolean = false) {
        shown.remove(hostId)
        if (receiptsChanged || hostId in issued) remember(issued - hostId)
        update(hostId, null)
    }

    // A tap, its displayed members and their receipts must survive a restart together.
    private fun remember(tags: Map<String, String>): Boolean {
        issued = tags
        val rows = shown.entries.associate { (id, keys) -> "$id:${tags.getValue(id)}" to keys.toList() }
        val entries = seen.mapValues { (_, receipt) -> jsonObj("host" to receipt.host, "day" to receipt.day) }
        val snapshot = SavedSubscriptionAlerts(
            tags.map { (id, tag) -> "$id:$tag" }.toSet(),
            if (rows.isEmpty()) null else jsonObj("version" to 1, receiptScope to rows).toString(),
            if (entries.isEmpty()) null else jsonObj(receiptScope to entries).toString(),
        )
        return retryStorage { save(snapshot) } != null
    }

    // The generation is process-local. Rotate the saved nonce on logout or re-pairing, even
    // when the same account, connection key and signing key all come back.
    private fun tag(host: PushHosts.Host, nonce: String): String? {
        val owner = login ?: return null
        val binding = jsonObj(
            "server" to owner.server,
            "account" to owner.account,
            "pairing" to host.appId,
            "signer" to host.id,
            "nonce" to nonce,
        )
        return nonce + HexCodec.encode(CryptoPrimitives.sha256(binding.toString().encodeToByteArray()).copyOf(16))
    }

    fun isCurrent(current: SubscriptionLogin): Boolean = current == login

    fun matches(hostId: String, token: String, paired: PushHosts): Boolean {
        if (issued[hostId] != token) return false
        val host = paired.hosts.singleOrNull { it.appId == hostId } ?: return false
        return paired.hosts.count { it.id == host.id } == 1 && tag(host, token.take(32)) == token
    }

    fun reconcile(paired: PushHosts) {
        for ((id, token) in issued) if (!matches(id, token, paired)) removeHost(id)
    }

    fun target(notice: PushNotice, paired: PushHosts): String? {
        if (notice.kind != PushNotice.Kind.SUBSCRIPTION_EXPIRY) return null
        val host = paired.hosts.singleOrNull { it.id == notice.host } ?: return null
        return host.appId.takeIf { matches(it, notice.tag, paired) }
    }

    fun disconnected(hostId: String) {
        pending.remove(hostId)
    }

    /** Called on the main dispatcher. Only the newest snapshot may finish a preferences read. */
    suspend fun receive(
        hostId: String,
        event: JsonElement?,
        choices: suspend () -> NotificationChoices,
        paired: () -> PushHosts?,
    ) {
        if (needsRestore || event.str("type") != "attention") return
        val notice = event.obj("attention") ?: return
        if (notice.str("kind") != "subscription-expiry") return
        val items = notice.arr("items") ?: return
        val level = notice.str("level")?.takeIf { it == "soon" || it == "stopped" } ?: return
        val key = notice.str("key")?.takeIf(fingerprint::matches) ?: return
        val title = notice.str("title") ?: return
        val body = notice.str("body") ?: return
        val keys = items.map { it.str("key")?.takeIf(fingerprint::matches) ?: return }
        val valid = when (items.size) {
            0 -> level == "soon" && title.isEmpty() && body.isEmpty() && "agentId" !in notice && "keys" !in notice
            1 -> key == keys.single() && "keys" !in notice
            else -> "agentId" !in notice && keys.distinct().size == keys.size &&
                notice.arr("keys")?.map { it.strVal() } == keys
        }
        if (!valid) return

        fun currentHost(): PushHosts.Host? {
            val hosts = paired()?.hosts ?: return null
            val host = hosts.singleOrNull { it.appId == hostId } ?: return null
            return host.takeIf { hosts.count { it.id == host.id } == 1 }
        }
        val verified = currentHost() != null
        if (verified) observeReceipts(keys)
        if (items.isEmpty()) {
            pending.remove(hostId)
            if (verified) withdraw(hostId)
            return
        }
        val ticket = Any()
        pending[hostId] = ticket
        val prefs = choices()
        if (pending[hostId] !== ticket) return
        pending.remove(hostId)
        val host = currentHost() ?: return

        // The first preferences read may also have supplied the signing key.
        if (!verified) observeReceipts(keys)
        // A renewal can shrink a batch to accounts already reported. Remove the
        // stale notification even if deduplication suppresses its replacement.
        val active = keys.toSet()
        if (shown[hostId]?.any { it !in active } == true) withdraw(hostId)
        val fresh = active - seen.keys
        val remaining = fresh.size
        if (remaining == 0) return
        val mixed = remaining < keys.size
        val newStop = mixed && items.indices.any { keys[it] in fresh && items[it].obj("soon") == null }
        val displayLevel = if (!mixed) level else if (newStop) "stopped" else "soon"

        // The live event has no canonical account binding. Its tap opens this computer's Usage page.
        val content = PushContent(
            host = host.id,
            hostName = host.name,
            atMs = System.currentTimeMillis(),
            tag = tag(host, UUID.randomUUID().toString().replace("-", "")) ?: return,
            title = if (mixed) YuyuStrings.tf("%lld accounts need your attention", remaining)
                else HostMessage.fromJson(notice["titleTemplate"])?.text ?: title,
            body = if (mixed) YuyuStrings.t("View usage")
                else HostMessage.fromJson(notice["bodyTemplate"])?.text ?: body,
            kind = PushContent.Kind.SubscriptionExpiry(displayLevel, key, keys, route = null),
        )
        val away = notice["away"] == JsonPrimitive(true)
        val alert = PushPresentation.subscription(content, prefs, away) ?: return
        // A failed save after notify must not leave the previous members attached to the new notice.
        val previous = shown.remove(hostId)
        if (previous != null && !remember(issued)) {
            shown[hostId] = previous
            return
        }
        if (!update(hostId, alert)) {
            if (previous != null) {
                shown[hostId] = previous
                remember(issued)
            }
            return
        }
        shown[hostId] = fresh
        val receipt = Receipt(hostId, epochDay())
        for (item in fresh) seen[item] = receipt
        trimReceipts()
        remember(issued + (hostId to content.tag))
    }
}
