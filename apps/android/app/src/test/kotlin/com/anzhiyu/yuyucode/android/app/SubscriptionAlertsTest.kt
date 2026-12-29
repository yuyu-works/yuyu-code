package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.PushHosts
import com.anzhiyu.yuyucode.kit.push.PushNotice
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class SubscriptionAlertsTest {
    // expiryMessage -> HostAdmin.attention, after RemoteChannel unwraps the event.
    private val stopped = YuyuJson.parseToJsonElement(
        """{"type":"attention","attention":{"kind":"subscription-expiry","level":"stopped",
           "key":"7c6e5cc62ff684467c03506d3bfa1951","title":"The subscription for An agent has stopped",
           "body":"The subscription didn’t renew or payment failed.",
           "items":[{"group":"ba0d56dec4d793cfa982cae995212a78","agentId":"codex","key":"7c6e5cc62ff684467c03506d3bfa1951"}],
           "agentId":"codex","titleTemplate":{"key":"attention.expiry.stopped","params":{"agent":{"key":"attention.expiry.generic"}}},
           "bodyTemplate":{"key":"attention.expiry.reason"}}}""",
    ).jsonObject
    private val empty = YuyuJson.parseToJsonElement(
        """{"type":"attention","attention":{"kind":"subscription-expiry","level":"soon",
           "key":"05665aa0d3cd7e41c1174681f424e0ac","title":"","body":"","items":[]}}""",
    ).jsonObject
    private val batch = YuyuJson.parseToJsonElement(
        """{"type":"attention","attention":{"kind":"subscription-expiry","level":"stopped",
           "key":"0d3af03121b337c03ed73184ec7d3d9e","title":"2 accounts need your attention",
           "body":"The subscription for An agent has stopped. An agent expires in 5 days.",
           "items":[{"group":"ba0d56dec4d793cfa982cae995212a78","agentId":"codex","key":"7c6e5cc62ff684467c03506d3bfa1951"},
                    {"group":"a51e59202f1db2ce0a47d16bfaef2979","agentId":"claude-code","key":"fcaede3c79b0bcf9f50a755c2b0e4918",
                     "soon":{"date":{"day":"2030-01-02","source":"user"},"days":5,"weekKey":"fcaede3c79b0bcf9f50a755c2b0e4918"}}],
           "keys":["7c6e5cc62ff684467c03506d3bfa1951","fcaede3c79b0bcf9f50a755c2b0e4918"]}}""",
    )
    private val first = KnownHost("Studio", ByteArray(32) { 1 }, signingKey = ByteArray(32) { 2 })
    private val second = KnownHost("Studio", ByteArray(32) { 3 }, signingKey = ByteArray(32) { 4 })
    private val paired = PushHosts.fromKnownHosts(listOf(first, second))
    private val choices = NotificationChoices(subscriptionExpiry = true, onlyAway = false)
    private val actions = mutableListOf<Pair<String, PushPresentation?>>()
    private val login = SubscriptionLogin("server", "sample-owner", 1)
    private val alerts = SubscriptionAlerts { id, notice -> actions.add(id to notice) }.apply { syncLogin(login) }

    @Test
    fun `a tap stays with the original pairing and login across a restart`() = runBlocking {
        var saved = emptySet<String>()
        fun receiver() = SubscriptionAlerts(saved, { saved = it }) { id, alert -> actions.add(id to alert) }
        val original = receiver()
        original.syncLogin(login)
        original.receive(first.id, stopped, { choices }) { paired }
        val tap = requireNotNull(PushNotice.fromUserInfo(actions.single().second!!.notice.toUserInfo()))
        assertTrue(!tap.tag.contains("sample-owner"))
        val replacement = PushHosts.fromKnownHosts(listOf(second.copy(signingKey = first.signingKey)))
        val restarted = receiver()
        restarted.syncLogin(login.copy(generation = 0))
        assertEquals(first.id, restarted.target(tap, paired))
        assertNull(restarted.target(tap, replacement))
        assertNull(restarted.target(tap.copy(tag = "subscription-expiry"), paired))
        assertNull(restarted.target(tap.copy(host = second.signingId!!), paired))
    }

    @Test
    fun `a restored alert checks the login even when the local pairing did not change`() = runBlocking {
        var saved = emptySet<String>()
        val original = SubscriptionAlerts(save = { saved = it }) { id, alert -> actions.add(id to alert) }
        original.syncLogin(login)
        original.receive(first.id, stopped, { choices }) { paired }
        val tap = actions.single().second!!.notice
        for (other in listOf(login.copy(server = "other"), login.copy(account = "other"), login.copy(account = null))) {
            val changed = SubscriptionAlerts(restored = saved) { _, _ -> true }
            changed.syncLogin(other)
            assertNull(changed.target(tap, paired))
        }
    }

    @Test
    fun `forgetting and pairing the same computer again cannot revive a delivered tap`() = runBlocking {
        alerts.syncLogin(login)
        alerts.receive(first.id, stopped, { choices }) { paired }
        val tap = actions.single().second!!.notice
        alerts.removeHost(second.id)
        assertEquals(first.id, alerts.target(tap, paired))
        alerts.removeHost(first.id)
        assertEquals(first.id to null, actions.last())
        assertNull(alerts.target(tap, paired))
        alerts.receive(first.id, stopped, { choices }) { paired }
        val fresh = actions.last().second!!.notice
        assertTrue(fresh.tag != tap.tag)
        assertEquals(first.id, alerts.target(fresh, paired))
        assertNull(alerts.target(tap, paired))
    }

    @Test
    fun `changing login or signing out cancels shown and pending alerts even on local computers`() = runBlocking {
        for (next in listOf(login.copy(account = "other"), login.copy(account = null), login.copy(generation = 2))) {
            actions.clear()
            val receiver = SubscriptionAlerts { id, alert -> actions.add(id to alert) }
            receiver.syncLogin(login)
            receiver.receive(first.id, stopped, { choices }) { paired }
            val tap = actions.single().second!!.notice
            val pending = CompletableDeferred<NotificationChoices>()
            val job = launch(start = CoroutineStart.UNDISPATCHED) {
                val other = YuyuJson.parseToJsonElement(stopped.toString().replace("7c6e5cc6", "12345678"))
                receiver.receive(second.id, other, { pending.await() }) { paired }
            }
            receiver.syncLogin(next)
            pending.complete(choices)
            job.join()
            assertEquals(listOf(first.id, first.id), actions.map { it.first })
            assertNull(actions.last().second)
            assertNull(receiver.target(tap, paired))
            receiver.receive(second.id, stopped, { choices }) { paired }
            assertEquals(second.id, actions.last().first)
        }
    }

    @Test
    fun `signing out while only a preferences read is pending prevents a late post`() = runBlocking {
        val pending = CompletableDeferred<NotificationChoices>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            alerts.receive(first.id, stopped, { pending.await() }) { paired }
        }
        alerts.syncLogin(login.copy(account = null))
        pending.complete(choices)
        job.join()
        assertTrue(actions.isEmpty())
    }

    @Test
    fun `removing a computer drops its pending preferences read`() = runBlocking {
        val pending = CompletableDeferred<NotificationChoices>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            alerts.receive(first.id, stopped, { pending.await() }) { paired }
        }
        alerts.removeHost(first.id)
        pending.complete(choices)
        job.join()
        assertTrue(actions.none { it.second != null })
    }

    @Test
    fun `online subscription snapshots publish once and withdraw only on their computer`() = runBlocking {
        assertNull(HostAttention.fromEvent(stopped))
        alerts.receive(first.id, stopped, { choices }) { paired }
        alerts.receive(first.id, stopped, { choices }) { paired }
        alerts.receive(second.id, stopped, { choices }) { paired }
        val shown = requireNotNull(actions.single().second)
        assertTrue(shown.immediate)
        val tap = requireNotNull(PushNotice.fromUserInfo(shown.notice.toUserInfo()))
        assertNull(tap.sessionId)
        assertNull(tap.agentId)
        val target = tap.subscriptionTarget(paired, 1) { _, _ -> error("No route") }
        assertEquals(PushNotice.SubscriptionTarget(first.id, null), target)
        alerts.receive(first.id, empty, { error("Withdrawal does not need preferences") }) { paired }
        assertEquals(listOf(first.id to shown, first.id to null), actions)
        assertNull(alerts.target(tap, paired))
    }

    @Test
    fun `a batch supersedes a pending single and deduplicates its members across computers`() = runBlocking {
        val pending = CompletableDeferred<NotificationChoices>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            alerts.receive(first.id, stopped, { pending.await() }) { paired }
        }
        alerts.receive(first.id, batch, { choices }) { paired }
        pending.complete(choices)
        job.join()
        alerts.receive(second.id, stopped, { choices }) { paired }
        assertEquals(first.id, actions.single().first)
        assertNull(requireNotNull(actions.single().second).notice.agentId)
    }

    @Test
    fun `renewing the stopped account withdraws the batch without alerting again for the remaining account`() = runBlocking {
        val soon = YuyuJson.parseToJsonElement(
            """{"type":"attention","attention":{"kind":"subscription-expiry","level":"soon",
               "key":"fcaede3c79b0bcf9f50a755c2b0e4918","agentId":"claude-code",
               "title":"An agent expires in 5 days","body":"The subscription ends on January 2.",
               "items":[{"group":"a51e59202f1db2ce0a47d16bfaef2979","agentId":"claude-code","key":"fcaede3c79b0bcf9f50a755c2b0e4918",
                         "soon":{"date":{"day":"2030-01-02","source":"user"},"days":5,"weekKey":"fcaede3c79b0bcf9f50a755c2b0e4918"}}]}}""",
        )
        repeat(2) { alerts.receive(first.id, batch, { choices }) { paired } }
        val shown = requireNotNull(actions.single().second)
        assertTrue(shown.immediate)
        assertEquals(first.id, alerts.target(shown.notice, paired))

        repeat(2) { alerts.receive(first.id, soon, { choices }) { paired } }
        assertEquals(listOf(first.id to shown, first.id to null), actions)
        assertNull(alerts.target(shown.notice, paired))
    }

    @Test
    fun `bad snapshots and unrelated events cannot publish or withdraw`() = runBlocking {
        val body = empty.getValue("attention").jsonObject
        for (event in listOf(
            body, jsonObj("type" to "other", "attention" to body),
            jsonObj("type" to "attention", "attention" to JsonObject(body - "items")),
            jsonObj("type" to "attention", "attention" to JsonObject(body + jsonObj("items" to listOf(1)))),
            jsonObj("type" to "attention", "attention" to JsonObject(body + jsonObj("kind" to "error"))),
        )) {
            alerts.receive(first.id, event, { choices }) { paired }
        }
        assertTrue(actions.isEmpty())
    }

    @Test
    fun `only a successful permitted notice for the current pairing consumes a key`() = runBlocking {
        val receiver = SubscriptionAlerts { id, notice ->
            actions.add(id to notice)
            actions.size > 1 // The first attempt to post fails.
        }
        receiver.syncLogin(login)
        receiver.receive(first.id, stopped, { choices }) { null }
        val invalidPairings = listOf(
            listOf(second),
            listOf(first, second.copy(signingKey = first.signingKey)),
            listOf(first.copy(wasRemoved = true)),
            listOf(first.copy(signingKey = null)),
        )
        for (hosts in invalidPairings) {
            receiver.receive(first.id, stopped, { choices }) { PushHosts.fromKnownHosts(hosts) }
        }
        val suppressed = listOf(
            choices.copy(subscriptionExpiry = null),
            choices.copy(subscriptionExpiry = false),
            choices.copy(onlyAway = true),
        )
        for (prefs in suppressed) {
            receiver.receive(first.id, stopped, { prefs }) { paired }
        }
        assertTrue(actions.isEmpty())
        repeat(3) { receiver.receive(first.id, stopped, { choices.copy(details = false) }) { paired } }
        assertEquals(2, actions.size)
        assertEquals("A subscription needs your attention.", actions.last().second?.body)
    }

    @Test
    fun `a late preferences reply cannot undo withdrawal or survive disconnect`() = runBlocking {
        for (withdraw in listOf(true, false)) {
            val pending = CompletableDeferred<NotificationChoices>()
            val job = launch(start = CoroutineStart.UNDISPATCHED) {
                alerts.receive(first.id, stopped, { pending.await() }) { paired }
            }
            if (withdraw) alerts.receive(first.id, empty, { choices }) { paired }
            else alerts.disconnected(first.id)
            pending.complete(choices)
            job.join()
        }
        assertEquals(listOf(first.id to null), actions)
    }
}
