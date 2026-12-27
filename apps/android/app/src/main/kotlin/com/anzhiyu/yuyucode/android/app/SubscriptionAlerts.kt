package com.anzhiyu.yuyucode.android.app

import kotlinx.serialization.json.JsonElement
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.PushContent
import com.anzhiyu.yuyucode.kit.push.PushHosts
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

/** Online snapshots have no session. Several computers can report the same subscription. */
internal class SubscriptionAlerts(private val update: (String, PushPresentation?) -> Boolean) {
    private val pending = mutableMapOf<String, Any>()
    private val seen = linkedSetOf<String>()
    private val fingerprint = Regex("[a-f0-9]{32}")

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
            if (currentHost() != null) update(hostId, null)
            return
        }
        val ticket = Any()
        pending[hostId] = ticket
        val prefs = choices()
        if (pending[hostId] !== ticket) return
        pending.remove(hostId)
        val host = currentHost() ?: return
        if (key in seen || keys.all { it in seen }) return

        // The live event has no canonical account binding. Its tap opens this computer's Usage page.
        val content = PushContent(
            host = host.id,
            hostName = host.name,
            atMs = System.currentTimeMillis(),
            tag = "subscription-expiry",
            title = HostMessage.fromJson(notice["titleTemplate"])?.text ?: title,
            body = HostMessage.fromJson(notice["bodyTemplate"])?.text ?: body,
            kind = PushContent.Kind.SubscriptionExpiry(level, key, keys, route = null),
        )
        // The live event carries no desktop presence. Do not assume the user is away.
        val alert = PushPresentation.subscription(content, prefs, away = false) ?: return
        if (!update(hostId, alert)) return
        seen.addAll(keys)
        seen.add(key)
        while (seen.size > 512) seen.remove(seen.first())
    }
}
