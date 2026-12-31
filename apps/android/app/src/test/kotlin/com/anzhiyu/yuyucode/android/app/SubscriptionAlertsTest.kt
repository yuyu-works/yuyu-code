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
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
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
    private val soon = YuyuJson.parseToJsonElement(
        """{"type":"attention","attention":{"kind":"subscription-expiry","level":"soon",
           "key":"fcaede3c79b0bcf9f50a755c2b0e4918","agentId":"claude-code",
           "title":"An agent expires in 5 days","body":"The subscription ends on January 2.",
           "items":[{"group":"a51e59202f1db2ce0a47d16bfaef2979","agentId":"claude-code","key":"fcaede3c79b0bcf9f50a755c2b0e4918",
                     "soon":{"date":{"day":"2030-01-02","source":"user"},"days":5,"weekKey":"fcaede3c79b0bcf9f50a755c2b0e4918"}}]}}""",
    )
    private val first = KnownHost("Studio", ByteArray(32) { 1 }, signingKey = ByteArray(32) { 2 })
    private val second = KnownHost("Studio", ByteArray(32) { 3 }, signingKey = ByteArray(32) { 4 })
    private val paired = PushHosts.fromKnownHosts(listOf(first, second))
    private val choices = NotificationChoices(subscriptionExpiry = true, onlyAway = false)
    private val actions = mutableListOf<Pair<String, PushPresentation?>>()
    private val login = SubscriptionLogin("server", "sample-owner", 1)
    private val alerts = SubscriptionAlerts { id, notice -> actions.add(id to notice) }.apply { syncLogin(login) }

    private fun presence(away: Any): JsonObject = jsonObj(
        "type" to "attention",
        "attention" to JsonObject(stopped.getValue("attention").jsonObject + jsonObj("away" to away)),
    )

    @Test
    fun `only away delivers the first confirmed absence once and keeps it on return`() = runBlocking {
        val defaults = NotificationChoices(subscriptionExpiry = true)
        val pending = CompletableDeferred<NotificationChoices>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            alerts.receive(first.id, presence(true), { pending.await() }) { paired }
        }
        assertTrue(actions.isEmpty())
        pending.complete(defaults)
        job.join()
        assertEquals(first.id, actions.single().first)
        val tap = requireNotNull(actions.single().second).notice
        alerts.disconnected(first.id)
        for (away in listOf(false, true)) alerts.receive(first.id, presence(away), { defaults }) { paired }
        assertEquals(1, actions.size)
        assertEquals(first.id, alerts.target(tap, paired))
        alerts.receive(first.id, empty, { error("Withdrawal does not need preferences") }) { paired }
        assertEquals(first.id to null, actions.last())
    }

    @Test
    fun `only away waits for true and a computer without presence still works when unrestricted`() = runBlocking {
        val defaults = NotificationChoices(subscriptionExpiry = true)
        for (event in listOf(stopped, presence("true"), presence(1), presence(false))) {
            alerts.receive(first.id, event, { defaults }) { paired }
        }
        assertTrue(actions.isEmpty())
        alerts.receive(first.id, presence(true), { defaults }) { paired }
        assertEquals(first.id, actions.single().first)
        for (event in listOf(stopped, presence(false))) {
            alerts.removeHost(first.id)
            alerts.receive(first.id, event, { choices }) { paired }
            assertTrue(actions.last().second != null)
        }
    }

    // The host hashes the account group, end date and tier, not today's countdown.
    private fun reminder(days: Int): JsonObject {
        val group = "a51e59202f1db2ce0a47d16bfaef2979"
        fun fingerprint(tier: Int): String {
            val payload = """["subscription-expiry","$group","2030-01-02",$tier]"""
            return HexCodec.encode(CryptoPrimitives.sha256(payload.encodeToByteArray()).copyOf(16))
        }
        val key = fingerprint(if (days > 1) 7 else 1)
        return YuyuJson.parseToJsonElement(
            """{"type":"attention","attention":{"kind":"subscription-expiry","level":"soon","away":true,
               "key":"$key","agentId":"claude-code","title":"Expiry","body":"$days days remaining",
               "items":[{"group":"$group","agentId":"claude-code","key":"$key",
                         "soon":{"date":{"day":"2030-01-02","source":"user"},"days":$days,"weekKey":"${fingerprint(7)}"}}]}}""",
        ).jsonObject
    }

    private var receipts: String? = null
    private var receiptWrites = 0
    private var today = 22_000L
    private fun restart(owner: SubscriptionLogin = login) = SubscriptionAlerts(
        load = { SavedSubscriptionAlerts(receipts = receipts) },
        save = {
            receiptWrites++
            receipts = it.receipts
        },
        epochDay = { today },
    ) { id, alert -> actions.add(id to alert) }.apply { syncLogin(owner) }

    @Test
    fun `persisted item receipts distinguish the week and final day across computers`() = runBlocking {
        val defaults = NotificationChoices(subscriptionExpiry = true)
        restart().receive(first.id, reminder(7), { defaults }) { paired }
        val saved = YuyuJson.parseToJsonElement(requireNotNull(receipts)).jsonObject
        val fingerprint = Regex("[a-f0-9]{32}")
        assertTrue(fingerprint.matches(saved.keys.single()))
        val receipt = saved.values.single().jsonObject.entries.single()
        assertTrue(fingerprint.matches(receipt.key))
        assertEquals(jsonObj("host" to first.id, "day" to today), receipt.value)
        val afterRestart = restart(login.copy(generation = 0))
        afterRestart.receive(first.id, reminder(7), { defaults }) { paired }
        afterRestart.receive(second.id, reminder(3), { defaults }) { paired }
        afterRestart.receive(second.id, reminder(1), { defaults }) { paired }
        restart().receive(first.id, reminder(1), { defaults }) { paired }
        assertEquals(listOf(first.id, second.id), actions.map { it.first })
    }

    @Test
    fun `fourteen days without an item allow another stop on restart and while running`() = runBlocking {
        val original = restart()
        original.receive(first.id, stopped, { choices }) { paired }
        today += 13
        original.receive(first.id, empty, { choices }) { paired }
        today++
        val restored = restart()
        assertNull(receipts)
        restored.receive(second.id, stopped, { choices }) { paired }
        today += 14
        restored.receive(first.id, stopped, { choices }) { paired }
        assertEquals(listOf(first.id, second.id, first.id), actions.filter { it.second != null }.map { it.first })
    }

    @Test
    fun `future receipts cannot suppress the first stop after clock correction or a restart`() = runBlocking {
        for (coldStart in listOf(false, true)) {
            receipts = null
            val original = restart()
            today += 365
            original.receive(first.id, stopped, { choices }) { paired }
            original.receive(first.id, empty, { choices }) { paired }
            actions.clear()
            today -= 365
            today += 15
            val corrected = if (coldStart) restart() else original
            if (coldStart) assertNull(receipts)
            corrected.receive(second.id, stopped, { choices }) { paired }
            assertEquals(second.id, actions.single().first)
            corrected.receive(second.id, stopped, { choices }) { paired }
            restart().receive(first.id, stopped, { choices }) { paired }
            assertEquals(1, actions.size)
        }
    }

    @Test
    fun `a withdrawal after clock correction also removes future receipts`() = runBlocking {
        val receiver = restart()
        receiver.receive(first.id, stopped, { choices }) { paired }
        today--
        receiver.receive(first.id, empty, { error("Withdrawal does not need preferences") }) { paired }
        assertNull(receipts)
        today++
        repeat(2) { receiver.receive(second.id, stopped, { choices }) { paired } }
        assertEquals(listOf(first.id, first.id, second.id), actions.map { it.first })
    }

    @Test
    fun `a quiet sighting renews only that item once a day and keeps its original computer`() = runBlocking {
        val original = restart()
        original.receive(first.id, stopped, { choices }) { paired }
        original.receive(first.id, batch, { choices }) { paired }
        // One initial save and two for replacement (retire old members, then record delivery).
        assertEquals(3, receiptWrites)
        today += 13
        original.receive(second.id, presence(false), { choices.copy(onlyAway = true) }) { paired }
        assertEquals(4, receiptWrites)
        original.receive(second.id, presence(false), { choices.copy(onlyAway = true) }) { paired }
        restart().receive(first.id, stopped, { choices.copy(subscriptionExpiry = false) }) { paired }
        assertEquals(4, receiptWrites)
        assertEquals(2, actions.size)

        today += 13
        val restored = restart()
        restored.receive(second.id, stopped, { choices }) { paired }
        restored.receive(second.id, reminder(7), { choices }) { paired }
        assertEquals(listOf(first.id, first.id, second.id), actions.map { it.first })
        restored.removeHost(second.id)
        restored.receive(first.id, stopped, { choices }) { paired }
        assertEquals(3, actions.count { it.second != null })
        restored.removeHost(first.id)
        assertNull(receipts)
    }

    @Test
    fun `an undated receipt gets a single expiry window across restarts`() = runBlocking {
        restart().receive(first.id, stopped, { choices }) { paired }
        val saved = YuyuJson.parseToJsonElement(requireNotNull(receipts)).jsonObject
        val item = saved.values.single().jsonObject.keys.single()
        receipts = jsonObj(saved.keys.single() to jsonObj(item to first.id)).toString()
        restart().receive(second.id, stopped, { choices }) { paired }
        assertEquals(1, actions.size)
        today += 14
        restart().receive(second.id, stopped, { choices }) { paired }
        assertEquals(listOf(first.id, second.id), actions.map { it.first })
    }

    @Test
    fun `only the latest 512 item fingerprints survive and invalid entries cannot suppress delivery`() = runBlocking {
        restart().receive(first.id, stopped, { choices }) { paired }
        val saved = YuyuJson.parseToJsonElement(requireNotNull(receipts)).jsonObject
        val events = saved.values.single().jsonObject
        val earlier = (0..511).associate { it.toString().padStart(32, '0') to events.values.single() }
        receipts = jsonObj(saved.keys.single() to (earlier + (events.keys.single() to "invalid"))).toString()
        restart().receive(first.id, stopped, { choices }) { paired }
        assertEquals(2, actions.size)
        val kept = YuyuJson.parseToJsonElement(requireNotNull(receipts)).jsonObject.values.single().jsonObject
        assertEquals(512, kept.size)
        assertTrue(earlier.keys.first() !in kept)
        assertTrue(events.keys.single() in kept)
    }

    @Test
    fun `forgetting one computer prunes only its receipts and signing out clears them all`() = runBlocking {
        val original = restart()
        original.receive(first.id, reminder(7), { choices }) { paired }
        original.receive(second.id, stopped, { choices }) { paired }
        original.receive(first.id, empty, { choices }) { paired }
        val reconnected = restart()
        reconnected.receive(first.id, reminder(7), { choices }) { paired }
        assertEquals(3, actions.size)
        reconnected.removeHost(first.id)
        actions.clear()
        val remaining = restart()
        remaining.receive(first.id, stopped, { choices }) { paired }
        remaining.receive(first.id, reminder(7), { choices }) { paired }
        assertEquals(first.id, actions.single().first)
        remaining.syncLogin(login.copy(account = null))
        assertNull(receipts)
        restart().receive(second.id, stopped, { choices }) { paired }
        assertEquals(second.id, actions.last().first)
    }

    @Test
    fun `a receipt cannot suppress an alert after a cold start with a different login`() = runBlocking {
        restart().receive(first.id, stopped, { choices }) { paired }
        restart(login.copy(account = "another")).receive(first.id, stopped, { choices }) { paired }
        assertEquals(2, actions.size)
    }

    private var issued = emptySet<String>()
    private var members: String? = null
    private fun reopen(writable: Boolean = true, failWrite: (String?) -> Boolean = { false }) = SubscriptionAlerts(
        load = { SavedSubscriptionAlerts(issued, members, receipts) },
        save = {
            check(writable && !failWrite(it.shown))
            issued = it.tags
            members = it.shown
            receipts = it.receipts
        },
        epochDay = { today },
    ) { id, alert -> actions.add(id to alert) }.apply { syncLogin(login) }

    @Test
    fun `one failed batch write still lets a renewal retire its tap after restart`() = runBlocking {
        var fail = true
        reopen { fail.also { fail = false } }.receive(first.id, batch, { choices }) { paired }
        val tap = requireNotNull(actions.single().second).notice
        reopen().receive(first.id, soon, { choices }) { paired }
        assertEquals(first.id to null, actions.last())
        assertNull(reopen().target(tap, paired))
    }

    @Test
    fun `a failed receipt write cannot repeat a delivered alert on another computer after restart`() = runBlocking {
        var attempts = 0
        reopen { ++attempts == 1 }.receive(first.id, stopped, { choices }) { paired }
        assertEquals(2, attempts)
        reopen().receive(second.id, stopped, { choices }) { paired }
        assertEquals(first.id, actions.single().first)
    }

    @Test
    fun `one failed removal write does not mute the paired computer after restart`() = runBlocking {
        reopen().receive(first.id, stopped, { choices }) { paired }
        val old = requireNotNull(actions.single().second).notice
        var fail = true
        reopen { fail.also { fail = false } }.removeHost(first.id)
        val again = reopen()
        assertNull(again.target(old, paired))
        again.receive(first.id, stopped, { choices }) { paired }
        assertEquals(2, actions.count { it.second != null })
    }

    @Test
    fun `an unreadable receipt book is retried without publishing or overwriting it`() = runBlocking {
        reopen().receive(first.id, stopped, { choices }) { paired }
        var writes = 0
        var failures = 3
        val receiver = SubscriptionAlerts(
            load = {
                check(failures-- <= 0)
                SavedSubscriptionAlerts(issued, members, receipts)
            },
            save = { writes++ },
            epochDay = { today },
        ) { id, alert -> actions.add(id to alert) }
        receiver.syncLogin(login)
        receiver.receive(first.id, stopped, { choices }) { paired }
        receiver.syncLogin(login)
        receiver.receive(first.id, stopped, { choices }) { paired }
        assertEquals(1, actions.size)
        assertEquals(0, writes)
        assertEquals(first.id, receiver.target(requireNotNull(actions.single().second).notice, paired))
    }

    @Test
    fun `damaged or non-object receipts allow one new delivery and deduplicate after restart`() = runBlocking {
        for (bad in listOf("{", "[]", "null", "false", "42", "\"old\"")) {
            actions.clear()
            receipts = bad
            val receiver = restart()
            assertTrue(receiver.isCurrent(login), bad)
            receiver.receive(first.id, stopped, { choices }) { paired }
            assertEquals(first.id, actions.single().first)
            assertTrue(YuyuJson.parseToJsonElement(requireNotNull(receipts)) is JsonObject)
            restart().receive(second.id, stopped, { choices }) { paired }
            assertEquals(1, actions.size, bad)
        }
    }

    @Test
    fun `a failed replacement write cannot make a renewal withdraw the new notice after restart`() = runBlocking {
        val awayOnly = NotificationChoices(subscriptionExpiry = true, onlyAway = true)
        val awayBatch = jsonObj(
            "type" to "attention",
            "attention" to JsonObject(batch.jsonObject.getValue("attention").jsonObject + jsonObj("away" to true)),
        )
        reopen().receive(first.id, presence(true), { awayOnly }) { paired }
        var failed = false
        val receiver = reopen { shown ->
            val reject = shown != null && !failed
            if (reject) failed = true
            reject
        }
        receiver.receive(first.id, awayBatch, { awayOnly }) { paired }
        assertTrue(failed)
        assertEquals(2, actions.size)
        assertTrue(actions.last().second != null)
        reopen().receive(first.id, soon, { awayOnly }) { paired }
        assertEquals(2, actions.size)
    }

    @Test
    fun `a renewal after restart withdraws the old batch once and invalidates its tap`() = runBlocking {
        reopen().receive(first.id, batch, { choices }) { paired }
        val posted = requireNotNull(actions.single().second)
        val restored = reopen()
        assertEquals(first.id, restored.target(posted.notice, paired))
        restored.receive(first.id, soon, { choices }) { paired }
        val again = reopen()
        again.receive(first.id, soon, { choices }) { paired }
        assertEquals(listOf(first.id to posted, first.id to null), actions)
        assertNull(restored.target(posted.notice, paired))
        assertNull(again.target(posted.notice, paired))
        assertNull(members)
    }

    @Test
    fun `signing out after restart withdraws even a notice whose receipts have expired`() = runBlocking {
        reopen().receive(first.id, batch, { choices }) { paired }
        val posted = requireNotNull(actions.single().second)
        today += 15
        val restored = reopen()
        assertNull(receipts)
        assertEquals(first.id, restored.target(posted.notice, paired))
        restored.syncLogin(login.copy(account = null))
        assertEquals(listOf(first.id to posted, first.id to null), actions)
        assertNull(reopen().target(posted.notice, paired))
        assertNull(members)
    }

    @Test
    fun `a restored mixed notification keeps only the items actually announced on that computer`() = runBlocking {
        val receiver = reopen()
        receiver.receive(first.id, stopped, { choices }) { paired }
        receiver.receive(second.id, batch, { choices }) { paired }
        val posted = requireNotNull(actions.last().second)
        val restored = reopen()
        restored.receive(second.id, soon, { choices }) { paired }
        assertEquals(2, actions.size)
        restored.receive(first.id, soon, { choices }) { paired }
        assertEquals(first.id to null, actions.last())
        assertEquals(second.id, reopen().target(posted.notice, paired))
    }

    @Test
    fun `unknown or broken membership is not evidence that a notice should be cancelled`() = runBlocking {
        reopen().receive(first.id, batch, { choices }) { paired }
        val posted = requireNotNull(actions.single().second)
        val known = YuyuJson.parseToJsonElement(requireNotNull(members)).jsonObject
        for (saved in listOf(null, "{", JsonObject(known + jsonObj("version" to 2)).toString())) {
            members = saved
            val restored = reopen()
            restored.receive(first.id, soon, { choices }) { paired }
            assertEquals(first.id, restored.target(posted.notice, paired))
        }
        assertEquals(1, actions.size)
        reopen().receive(second.id, reminder(1), { choices }) { paired }
        assertEquals(second.id, actions.last().first)
    }

    @Test
    fun `signing out can cancel legacy notices even without a saved tap`() {
        val receiver = SubscriptionAlerts(pairedHostIds = { previous ->
            assertEquals(login, previous)
            listOf(first.id, second.id)
        }) { id, alert -> actions.add(id to alert) }
        receiver.syncLogin(login)
        assertTrue(actions.isEmpty())
        receiver.syncLogin(login.copy(account = null))
        assertEquals(listOf(first.id to null, second.id to null), actions)
    }

    @Test
    fun `a failed membership write does not interrupt delivery or in-memory withdrawal`() = runBlocking {
        val receiver = reopen(writable = false)
        receiver.receive(first.id, batch, { choices }) { paired }
        val posted = requireNotNull(actions.single().second)
        receiver.receive(first.id, soon, { choices }) { paired }
        assertEquals(listOf(first.id to posted, first.id to null), actions)
        assertNull(receiver.target(posted.notice, paired))
    }

    @Test
    fun `a tap stays with the original pairing and login across a restart`() = runBlocking {
        var saved = emptySet<String>()
        fun receiver() = SubscriptionAlerts(
            load = { SavedSubscriptionAlerts(saved) }, save = { saved = it.tags },
        ) { id, alert -> actions.add(id to alert) }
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
        val original = SubscriptionAlerts(save = { saved = it.tags }) { id, alert -> actions.add(id to alert) }
        original.syncLogin(login)
        original.receive(first.id, stopped, { choices }) { paired }
        val tap = actions.single().second!!.notice
        for (other in listOf(login.copy(server = "other"), login.copy(account = "other"), login.copy(account = null))) {
            val changed = SubscriptionAlerts(load = { SavedSubscriptionAlerts(saved) }) { _, _ -> true }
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
    fun `a paired batch renews existing keys before disconnect without claiming the new one`() = runBlocking {
        restart().receive(first.id, stopped, { choices }) { paired }
        today += 13
        val receiver = restart()
        val pending = CompletableDeferred<NotificationChoices>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            receiver.receive(second.id, batch, { pending.await() }) { paired }
        }
        assertEquals(2, receiptWrites)
        receiver.disconnected(second.id)
        pending.complete(choices)
        job.join()
        today++
        val reconnected = restart()
        reconnected.receive(first.id, stopped, { choices }) { paired }
        assertEquals(first.id, actions.single().first)
        reconnected.receive(second.id, batch, { choices }) { paired }
        assertEquals(listOf(first.id, second.id), actions.map { it.first })
        val alert = requireNotNull(actions.last().second)
        assertTrue(!alert.immediate)
        assertEquals(YuyuStrings.t("1 account needs your attention"), alert.title)
        assertEquals(YuyuStrings.t("View usage"), alert.body)
        assertEquals(second.id, reconnected.target(alert.notice, paired))
    }

    @Test
    fun `choices arriving after midnight do not shift the day a repeat was seen`() = runBlocking {
        val receiver = restart()
        receiver.receive(first.id, stopped, { choices }) { paired }
        today += 13
        receiver.receive(second.id, stopped, {
            today++
            choices
        }) { paired }
        assertEquals(1, actions.size)
        today += 13
        restart().receive(second.id, stopped, { choices }) { paired }
        assertEquals(listOf(first.id, second.id), actions.map { it.first })
    }

    @Test
    fun `unverified sources cannot renew an item but a newly learned signer can publish`() = runBlocking {
        val receiver = restart()
        receiver.receive(first.id, stopped, { choices }) { paired }
        today += 13
        val unsigned = PushHosts.fromKnownHosts(listOf(second.copy(signingKey = null)))
        for (source in listOf(null, unsigned, PushHosts.fromKnownHosts(listOf(first)))) {
            receiver.receive(second.id, stopped, { choices }) { source }
        }
        assertEquals(1, receiptWrites)
        today++
        var source = unsigned
        receiver.receive(second.id, stopped, {
            source = paired
            choices
        }) { source }
        assertEquals(listOf(first.id, second.id), actions.map { it.first })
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
