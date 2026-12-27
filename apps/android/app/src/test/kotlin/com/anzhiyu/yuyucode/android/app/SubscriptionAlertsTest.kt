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
    private val first = KnownHost("Studio", ByteArray(32) { 1 }, signingKey = ByteArray(32) { 2 })
    private val second = KnownHost("Studio", ByteArray(32) { 3 }, signingKey = ByteArray(32) { 4 })
    private val paired = PushHosts.fromKnownHosts(listOf(first, second))
    private val choices = NotificationChoices(subscriptionExpiry = true, onlyAway = false)
    private val actions = mutableListOf<Pair<String, PushPresentation?>>()
    private val alerts = SubscriptionAlerts { id, notice -> actions.add(id to notice) }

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
    }

    @Test
    fun `a batch supersedes a pending single and deduplicates its members across computers`() = runBlocking {
        val batch = YuyuJson.parseToJsonElement(
            """{"type":"attention","attention":{"kind":"subscription-expiry","level":"stopped",
               "key":"0d3af03121b337c03ed73184ec7d3d9e","title":"2 accounts need your attention",
               "body":"The subscription for An agent has stopped. An agent expires in 5 days.",
               "items":[{"group":"ba0d56dec4d793cfa982cae995212a78","agentId":"codex","key":"7c6e5cc62ff684467c03506d3bfa1951"},
                        {"group":"a51e59202f1db2ce0a47d16bfaef2979","agentId":"claude-code","key":"fcaede3c79b0bcf9f50a755c2b0e4918",
                         "soon":{"date":{"day":"2030-01-02","source":"user"},"days":5,"weekKey":"fcaede3c79b0bcf9f50a755c2b0e4918"}}],
               "keys":["7c6e5cc62ff684467c03506d3bfa1951","fcaede3c79b0bcf9f50a755c2b0e4918"]}}""",
        )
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
