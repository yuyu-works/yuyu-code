package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.UUID
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.jsonObj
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

/** Online snapshots have no session. Several computers can report the same subscription. */
internal class SubscriptionAlerts(
    restored: Set<String> = emptySet(),
    private val save: (Set<String>) -> Unit = {},
    restoredSeen: String? = null,
    private val saveSeen: (String?) -> Unit = {},
    private val update: (String, PushPresentation?) -> Boolean,
) {
    private var login: SubscriptionLogin? = null
    private var issued by mutableStateOf(restored.associate { it.substringBefore(':') to it.substringAfter(':') })
    private val pending = mutableMapOf<String, Any>()
    private var pendingRestore = restoredSeen
    private var receiptScope = ""
    private val seen = linkedMapOf<String, String>()
    private val fingerprint = Regex("[a-f0-9]{32}")

    fun syncLogin(current: SubscriptionLogin) {
        if (login == current) return
        if (login != null) clear()
        login = current
        // Only fingerprints survive a restart. The local generation changes across processes.
        val owner = jsonObj("server" to current.server, "account" to current.account)
        receiptScope = HexCodec.encode(CryptoPrimitives.sha256(owner.toString().encodeToByteArray()).copyOf(16))
        val saved = pendingRestore ?: return
        pendingRestore = null
        val entries = runCatching { YuyuJson.parseToJsonElement(saved).obj(receiptScope) }.getOrElse { return }
        if (entries == null) {
            saveSeen(null)
            return
        }
        for ((item, source) in entries) {
            val hostId = source.strVal() ?: continue
            if (fingerprint.matches(item) && fingerprint.matches(hostId)) seen[item] = hostId
        }
        trimReceipts()
    }

    private fun trimReceipts() {
        while (seen.size > 512) seen.remove(seen.keys.first())
    }

    private fun persistReceipts() {
        saveSeen(if (seen.isEmpty()) null else jsonObj(receiptScope to seen).toString())
    }

    fun clear() {
        pending.clear()
        pendingRestore = null
        seen.clear()
        persistReceipts()
        val hosts = issued.keys
        if (hosts.isNotEmpty()) remember(emptyMap())
        for (id in hosts) update(id, null)
    }

    fun removeHost(hostId: String) {
        pending.remove(hostId)
        if (seen.entries.removeAll { it.value == hostId }) persistReceipts()
        withdraw(hostId)
    }

    private fun withdraw(hostId: String) {
        if (hostId in issued) remember(issued - hostId)
        update(hostId, null)
    }

    private fun remember(tags: Map<String, String>) {
        issued = tags
        save(tags.map { (id, tag) -> "$id:$tag" }.toSet())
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
        if (event.str("type") != "attention") return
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
        if (items.isEmpty()) {
            pending.remove(hostId)
            if (currentHost() != null) withdraw(hostId)
            return
        }
        val ticket = Any()
        pending[hostId] = ticket
        val prefs = choices()
        if (pending[hostId] !== ticket) return
        pending.remove(hostId)
        val host = currentHost() ?: return
        if (keys.all { it in seen }) return

        // The live event has no canonical account binding. Its tap opens this computer's Usage page.
        val content = PushContent(
            host = host.id,
            hostName = host.name,
            atMs = System.currentTimeMillis(),
            tag = tag(host, UUID.randomUUID().toString().replace("-", "")) ?: return,
            title = HostMessage.fromJson(notice["titleTemplate"])?.text ?: title,
            body = HostMessage.fromJson(notice["bodyTemplate"])?.text ?: body,
            kind = PushContent.Kind.SubscriptionExpiry(level, key, keys, route = null),
        )
        val away = notice["away"] == JsonPrimitive(true)
        val alert = PushPresentation.subscription(content, prefs, away) ?: return
        if (!update(hostId, alert)) return
        remember(issued + (hostId to content.tag))
        // A batch can change between computers. Keep each item's original source for removal.
        for (item in keys) seen.putIfAbsent(item, hostId)
        trimReceipts()
        persistReceipts()
    }
}
