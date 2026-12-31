package com.anzhiyu.yuyucode.android.system

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.resolveExternalSessionContext
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotHandoffStatus
import com.anzhiyu.yuyucode.kit.model.BotHandoffView
import com.anzhiyu.yuyucode.kit.model.BotNotify
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.MemoryTransport
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.NoiseHandshake
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.NoisePattern
import com.anzhiyu.yuyucode.kit.remote.PROTOCOL_VERSION
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.pongMessage
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Unit tests for Bot background keep-alive and reconnect Bot-reply catch-up notifications
 * using fake connections (RemoteChannel + MemoryTransport + HostModel) and fake clocks.
 */
class BotBackgroundAndCatchUpTest {

    private class FakeStore : BotReplyCatchUpStore {
        private val map = LinkedHashMap<String, String>()
        override fun load(hostId: String): String? = synchronized(map) { map[hostId] }
        override fun save(hostId: String, raw: String) {
            synchronized(map) { map[hostId] = raw }
        }
        override fun remove(hostId: String) {
            synchronized(map) { map.remove(hostId) }
        }
    }

    private inline fun withLocale(locale: String, block: () -> Unit) {
        val previous = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = locale
        try {
            block()
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }

    private fun botView(
        id: String = "bot-1",
        name: String = "Release Pilot",
        status: BotStatus = BotStatus.IDLE,
        activeCount: Int = 0,
        needsYouCount: Int = 0,
        mainSessionId: String? = "sess-$id-main",
        chats: List<BotChat>? = listOf(
            BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = mainSessionId, title = "Main"),
        ),
        notify: BotNotify = BotNotify.STANDARD,
        handoffs: List<BotHandoffView>? = null,
    ) = BotView(
        id = id,
        name = name,
        status = status,
        activeCount = activeCount,
        needsYouCount = needsYouCount,
        mainSessionId = mainSessionId,
        chats = chats,
        notify = notify,
        handoffs = handoffs,
    )

    private fun botMainSession(
        sessionId: String,
        botId: String = "bot-1",
        title: String? = "Main",
        attention: SessionAttention = SessionAttention.UNREAD,
        endedAtMs: Long? = 10_000L,
        reason: LastTurn.Reason = LastTurn.Reason.END_TURN,
        status: SessionStatus = SessionStatus.READY,
        archivedAt: Double? = null,
        description: String? = null,
    ) = SessionSummary(
        id = sessionId,
        agentId = "claude-code",
        projectPath = "/work/demo",
        title = title,
        status = status,
        attention = attention,
        createdAt = 1_000.0,
        updatedAt = (endedAtMs ?: 1_000L).toDouble(),
        origin = SessionOrigin.BOT_MAIN,
        bot = BotSessionRef(botId = botId, role = BotSessionRef.Role.MAIN),
        lastTurn = endedAtMs?.let { LastTurn(reason = reason, endedAt = it.toDouble()) },
        archivedAt = archivedAt,
        description = description,
    )

    // ------------------------------------------------------------------------
    // Part 1: Keep background connection active while Bot work is running
    // ------------------------------------------------------------------------

    @Test
    fun `active Bot work keeps background connection active and releases cleanly when work ends`() {
        val runningReq = BotRequest(
            id = "req-1",
            botId = "bot-1",
            targetHostId = "peer-host",
            status = BotRequestStatus.Running,
            sessionId = "remote-work-1",
        )
        val activeBot = botView(id = "bot-1", status = BotStatus.RUNNING, activeCount = 1)

        // Active remote Bot work with 0 local sessions -> counts as active Bot work.
        val activeCounts = KeepAlivePolicy.countActiveBotWork(
            bots = listOf(activeBot),
            botRequests = listOf(runningReq),
            localRunningSessionIds = emptySet(),
            localWaitingSessionIds = emptySet(),
        )
        assertEquals(1, activeCounts.runningWork)
        assertEquals(0, activeCounts.waitingWork)
        assertTrue(KeepAlivePolicy.hasActiveBotWork(listOf(activeBot), listOf(runningReq)))

        assertTrue(
            KeepAlivePolicy.shouldRun(
                featureEnabled = true,
                inBackground = true,
                runningSessions = 0,
                waitingRequests = 0,
                activeBotWork = activeCounts.total,
            ),
        )
        assertTrue(
            KeepAlivePolicy.shouldKeepHostConnectedInBackground(
                featureEnabled = true,
                hostRunningSessions = 0,
                hostWaitingRequests = 0,
                hostEligible = true,
                hostActiveBotWork = activeCounts.total,
            ),
        )

        // Respects the existing keep-alive toggle and manual stop.
        assertFalse(
            KeepAlivePolicy.shouldKeepHostConnectedInBackground(
                featureEnabled = false,
                hostRunningSessions = 0,
                hostWaitingRequests = 0,
                hostEligible = true,
                hostActiveBotWork = activeCounts.total,
            ),
        )
        assertFalse(
            KeepAlivePolicy.shouldRun(
                featureEnabled = true,
                inBackground = true,
                runningSessions = 0,
                waitingRequests = 0,
                manuallyStopped = true,
                activeBotWork = activeCounts.total,
            ),
        )

        // Deduplicates a local running bot_work session already counted in sessions.
        val localReq = runningReq.copy(targetHostId = null, sessionId = "local-work-1")
        val deduped = KeepAlivePolicy.countActiveBotWork(
            bots = listOf(activeBot),
            botRequests = listOf(localReq),
            localRunningSessionIds = setOf("local-work-1"),
            localWaitingSessionIds = emptySet(),
            localBotSessionOwners = mapOf("local-work-1" to "bot-1"),
        )
        assertEquals(0, deduped.total)

        // Queued and waiting_user requests also keep alive; waiting_host and delivered worktrees do NOT.
        val queuedCounts = KeepAlivePolicy.countActiveBotWork(
            bots = listOf(activeBot),
            botRequests = listOf(runningReq.copy(status = BotRequestStatus.Queued, sessionId = null)),
        )
        assertEquals(1, queuedCounts.runningWork)

        val waitingUserCounts = KeepAlivePolicy.countActiveBotWork(
            bots = listOf(botView(id = "bot-1", status = BotStatus.NEEDS_YOU, activeCount = 1, needsYouCount = 1)),
            botRequests = listOf(runningReq.copy(status = BotRequestStatus.WaitingUser, sessionId = null)),
        )
        assertEquals(1, waitingUserCounts.waitingWork)

        val waitingOfflineHostCounts = KeepAlivePolicy.countActiveBotWork(
            bots = listOf(botView(id = "bot-1", status = BotStatus.IDLE, activeCount = 0)),
            botRequests = listOf(runningReq.copy(status = BotRequestStatus.WaitingHost)),
        )
        assertEquals(0, waitingOfflineHostCounts.total)

        val deliveredWorktreeCounts = KeepAlivePolicy.countActiveBotWork(
            bots = listOf(botView(id = "bot-1", status = BotStatus.NEEDS_YOU, activeCount = 0, needsYouCount = 1)),
            botRequests = listOf(
                runningReq.copy(
                    status = BotRequestStatus.Delivered,
                    worktree = true,
                    branch = "bot/fix",
                    delivery = BotDelivery(
                        summary = "Ready to review",
                        reportedAt = 10_000.0,
                    ),
                ),
            ),
        )
        assertEquals(0, deliveredWorktreeCounts.total)

        // Running handoff without a local session also counts; once completed, releases cleanly.
        val handoffBot = botView(
            id = "bot-2",
            status = BotStatus.IDLE,
            activeCount = 0,
            handoffs = listOf(BotHandoffView(id = "h1", toBotId = "bot-3", status = BotHandoffStatus.RUNNING)),
        )
        assertEquals(1, KeepAlivePolicy.countActiveBotWork(listOf(handoffBot), emptyList()).runningWork)

        // Once work finishes, keep-alive releases.
        val idleBot = botView(id = "bot-1", status = BotStatus.IDLE, activeCount = 0)
        val doneReq = runningReq.copy(status = BotRequestStatus.Delivered)
        val doneCounts = KeepAlivePolicy.countActiveBotWork(listOf(idleBot), listOf(doneReq))
        assertEquals(0, doneCounts.total)
        assertFalse(
            KeepAlivePolicy.shouldRun(
                featureEnabled = true,
                inBackground = true,
                runningSessions = 0,
                waitingRequests = 0,
                activeBotWork = doneCounts.total,
            ),
        )

        // State machine starts, updates, and stops cleanly for Bot-only background work.
        val sm = KeepAliveStateMachine()
        assertEquals(
            KeepAliveSyncAction.StartService(runningCount = 0, waitingCount = 0, botWorkCount = 1),
            sm.sync(shouldRun = true, allowStart = true, runningCount = 0, waitingCount = 0, botWorkCount = 1),
        )
        assertEquals(
            KeepAliveCommandAction.PromoteToForeground(runningCount = 0, waitingCount = 0, botWorkCount = 1),
            sm.onServiceStartCommand(isStopAction = false, fallbackRunning = 0, fallbackWaiting = 0, fallbackBotWork = 1),
        )
        assertEquals(KeepAlivePromoteAction.KeepRunning, sm.onPromoteResult(succeeded = true))
        assertEquals(
            KeepAliveSyncAction.UpdateNotification(runningCount = 0, waitingCount = 0, botWorkCount = 2),
            sm.sync(shouldRun = true, allowStart = false, runningCount = 0, waitingCount = 0, botWorkCount = 2),
        )
        assertEquals(
            KeepAliveSyncAction.StopService,
            sm.sync(shouldRun = false, allowStart = false, runningCount = 0, waitingCount = 0, botWorkCount = 0),
        )
    }

    // ------------------------------------------------------------------------
    // Part 2: Reconnect catch-up notifications for Bot replies (fake clock)
    // ------------------------------------------------------------------------

    @Test
    fun `first connection records baseline without notifying historical Bot replies`() {
        var nowMs = 100_000L
        val store = FakeStore()
        val tracker = BotReplyCatchUpTracker(store = store, clock = { nowMs })
        val bot = botView(id = "bot-1", name = "Release Pilot", mainSessionId = "s-bot-1")
        val historical = listOf(
            botMainSession("s-bot-1", "bot-1", attention = SessionAttention.UNREAD, endedAtMs = 50_000L),
            botMainSession("s-bot-2", "bot-2", attention = SessionAttention.UNREAD, endedAtMs = 80_000L),
        )
        val snapshots = BotReplyCatchUpTracker.collectSnapshots(historical, listOf(bot))

        val firstConnect = tracker.reconcileOnReconnect("host-1", snapshots)
        assertTrue(firstConnect.isEmpty(), "First connect must never flood historical Bot replies")

        // Second reconnect with no new replies -> still 0 notifications.
        nowMs += 60_000L
        assertTrue(tracker.reconcileOnReconnect("host-1", snapshots).isEmpty())
    }

    @Test
    fun `reconnect catch-up handles 0, 1, and multiple replies, seen elsewhere, live notified, double reconnect, and process restart`() {
        var nowMs = 100_000L
        val store = FakeStore()
        val tracker = BotReplyCatchUpTracker(store = store, clock = { nowMs })

        val botA = botView(
            id = "bot-a",
            name = "Release Pilot",
            mainSessionId = "s-a-main",
            chats = listOf(
                BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "s-a-main", title = "Main"),
                BotChat(id = "chat-rc", kind = BotChatKind.USER, sessionId = "s-a-rc", title = "v0.0.43"),
            ),
        )
        val botB = botView(id = "bot-b", name = "CI On-Call", mainSessionId = "s-b-main")
        val bots = listOf(botA, botB)

        // Initial baseline at t=100s with old unread reply at t=50s -> 0 notifications.
        val initialSessions = listOf(
            botMainSession("s-a-main", "bot-a", attention = SessionAttention.UNREAD, endedAtMs = 50_000L),
            botMainSession("s-b-main", "bot-b", attention = SessionAttention.NONE, endedAtMs = 40_000L),
        )
        assertTrue(
            tracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(initialSessions, bots),
            ).isEmpty(),
        )

        // Disconnect -> 0 new replies -> reconnect -> 0 notifications.
        nowMs = 200_000L
        assertTrue(
            tracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(initialSessions, bots),
            ).isEmpty(),
        )

        // Disconnect -> 1 new reply on botA -> reconnect -> 1 notification.
        nowMs = 300_000L
        val oneNewSessions = listOf(
            botMainSession("s-a-main", "bot-a", attention = SessionAttention.UNREAD, endedAtMs = 250_000L),
            botMainSession("s-b-main", "bot-b", attention = SessionAttention.NONE, endedAtMs = 40_000L),
        )
        val oneCaught = tracker.reconcileOnReconnect(
            "host-1",
            BotReplyCatchUpTracker.collectSnapshots(oneNewSessions, bots),
        )
        assertEquals(1, oneCaught.size)
        assertEquals("s-a-main", oneCaught[0].sessionId)
        assertEquals("Release Pilot", oneCaught[0].title)

        // Reconnect a second time with the same unread reply -> 0 duplicates.
        nowMs = 310_000L
        assertTrue(
            tracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(oneNewSessions, bots),
            ).isEmpty(),
        )

        // Multiple replies while disconnected: botA main, botA sibling chat, and botB -> 3 caught up.
        nowMs = 500_000L
        val multiSessions = listOf(
            botMainSession("s-a-main", "bot-a", attention = SessionAttention.UNREAD, endedAtMs = 420_000L),
            botMainSession("s-a-rc", "bot-a", title = "v0.0.43", attention = SessionAttention.UNREAD, endedAtMs = 430_000L),
            botMainSession("s-b-main", "bot-b", attention = SessionAttention.UNREAD, endedAtMs = 440_000L),
        )
        val multiCaught = tracker.reconcileOnReconnect(
            "host-1",
            BotReplyCatchUpTracker.collectSnapshots(multiSessions, bots),
        )
        assertEquals(listOf("s-a-main", "s-a-rc", "s-b-main"), multiCaught.map { it.sessionId })
        assertEquals("Release Pilot · v0.0.43", multiCaught[1].title)

        // Already seen on another device (attention == NONE) -> 0 notifications.
        nowMs = 600_000L
        val readElsewhere = listOf(
            botMainSession("s-a-main", "bot-a", attention = SessionAttention.NONE, endedAtMs = 550_000L),
        )
        assertTrue(
            tracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(readElsewhere, bots),
            ).isEmpty(),
        )

        // Already notified live before disconnect (both with summary updated and via grace window) -> 0 duplicates.
        nowMs = 700_000L
        val liveReplyA = botMainSession("s-a-main", "bot-a", attention = SessionAttention.UNREAD, endedAtMs = 695_000L)
        tracker.markLiveNotified("host-1", "s-a-main", liveReplyA)
        // Simulate attention arriving 100ms before session.summary on botB.
        tracker.markLiveNotified("host-1", "s-b-main", summary = null)
        val liveReplyB = botMainSession("s-b-main", "bot-b", attention = SessionAttention.UNREAD, endedAtMs = 699_000L)
        nowMs = 705_000L
        assertTrue(
            tracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(listOf(liveReplyA, liveReplyB), bots),
            ).isEmpty(),
        )

        // Viewed locally on this phone -> 0 notifications.
        nowMs = 800_000L
        val showingOnPhone = listOf(
            botMainSession("s-a-main", "bot-a", attention = SessionAttention.UNREAD, endedAtMs = 790_000L),
        )
        assertTrue(
            tracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(
                    sessions = showingOnPhone,
                    bots = bots,
                    shownSessionIds = setOf("s-a-main"),
                    appInForeground = true,
                ),
            ).isEmpty(),
        )

        // Simulate app process killed by Android and restarted with a fresh tracker over the same store.
        nowMs = 900_000L
        val restartedTracker = BotReplyCatchUpTracker(store = store, clock = { nowMs })
        // Previously notified/seen replies must NOT repeat after restart.
        assertTrue(
            restartedTracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(listOf(liveReplyA, liveReplyB) + showingOnPhone.take(0), bots),
            ).isEmpty(),
        )
        // Brand-new reply that arrived while the process was dead MUST notify once.
        val arrivedWhileDead = listOf(
            botMainSession("s-b-main", "bot-b", attention = SessionAttention.UNREAD, endedAtMs = 880_000L),
        )
        val afterRestart = restartedTracker.reconcileOnReconnect(
            "host-1",
            BotReplyCatchUpTracker.collectSnapshots(arrivedWhileDead, bots),
        )
        assertEquals(listOf("s-b-main"), afterRestart.map { it.sessionId })
        // Reconnecting again after restart -> 0 duplicates.
        assertTrue(
            restartedTracker.reconcileOnReconnect(
                "host-1",
                BotReplyCatchUpTracker.collectSnapshots(arrivedWhileDead, bots),
            ).isEmpty(),
        )

        // Live summary arriving right before disconnect with UNREAD (no live attention yet) still catches up;
        // live summary already marked read elsewhere (attention == NONE) is recorded and never notifies later.
        nowMs = 950_000L
        val unreadDroppedBeforeAttention = botMainSession(
            "s-a-main",
            "bot-a",
            attention = SessionAttention.UNREAD,
            endedAtMs = 940_000L,
        )
        val readOnlineElsewhere = botMainSession(
            "s-b-main",
            "bot-b",
            attention = SessionAttention.NONE,
            endedAtMs = 945_000L,
        )
        restartedTracker.markSeenOrHandledOnline("host-1", unreadDroppedBeforeAttention)
        restartedTracker.markSeenOrHandledOnline("host-1", readOnlineElsewhere)
        val afterOnlineEdge = restartedTracker.reconcileOnReconnect(
            "host-1",
            BotReplyCatchUpTracker.collectSnapshots(
                listOf(unreadDroppedBeforeAttention, readOnlineElsewhere),
                bots,
            ),
        )
        assertEquals(listOf("s-a-main"), afterOnlineEdge.map { it.sessionId })
    }

    @Test
    fun `notification plan groups multiple replies without spam, respects lock-screen privacy, and maps tap to BotChat`() {
        val r1 = CaughtUpBotReply(
            hostId = "host-1",
            sessionId = "s-a-rc",
            botId = "bot-a",
            title = "Release Pilot · v0.0.43",
            fallbackBody = "",
            agentId = "claude-code",
            endedAtMs = 10_000L,
            replyKey = "turn:10000:end_turn",
        )
        val r2 = CaughtUpBotReply(
            hostId = "host-1",
            sessionId = "s-b-main",
            botId = "bot-b",
            title = "CI On-Call",
            fallbackBody = "",
            agentId = "codex",
            endedAtMs = 20_000L,
            replyKey = "turn:20000:end_turn",
        )

        withLocale("en") {
            // Single reply -> Single plan with details shown.
            val single = BotReplyCatchUpTracker.buildNotificationPlan(
                hostId = "host-1",
                hostName = "Studio Mac",
                replies = listOf(r1),
                fetchedBodiesBySession = mapOf("s-a-rc" to "Build passed"),
                showsDetails = true,
            ) as BotReplyNotificationPlan.Single
            assertEquals("Release Pilot · v0.0.43", single.item.title)
            assertEquals("Build passed", single.item.body)
            assertEquals("Studio Mac", single.item.redactedTitle)
            assertEquals("Activity on your computer", single.item.redactedBody)

            val card = BotReplyCatchUpTracker.buildNotificationPlan(
                hostId = "host-1",
                hostName = "Studio Mac",
                replies = listOf(r1),
                fetchedBodiesBySession = mapOf("s-a-rc" to "```ui app\ntitle: 容量\n<div>HIDDEN42 https://demo.invalid/</div>\n```"),
                showsDetails = true,
            ) as BotReplyNotificationPlan.Single
            assertTrue("容量" in card.item.body)
            assertFalse("HIDDEN42" in card.item.body || ".invalid" in card.item.body)

            // Multiple replies -> Grouped plan with InboxStyle summary lines and per-child Bot chat targets.
            val grouped = BotReplyCatchUpTracker.buildNotificationPlan(
                hostId = "host-1",
                hostName = "Studio Mac",
                replies = listOf(r1, r2),
                fetchedBodiesBySession = mapOf("s-a-rc" to "Build passed", "s-b-main" to "All checks green"),
                showsDetails = true,
            ) as BotReplyNotificationPlan.Grouped
            assertEquals("2 new Bot replies", grouped.summaryTitle)
            assertEquals(2, grouped.children.size)
            assertEquals(2, grouped.summaryLines.size)
            assertTrue(grouped.summaryLines.any { it.contains("Release Pilot") && it.contains("Build passed") })
            assertTrue(grouped.summaryLines.any { it.contains("CI On-Call") && it.contains("All checks green") })

            // Redacted privacy setting hides Bot names, chat titles, and reply bodies in both summary and children.
            val redacted = BotReplyCatchUpTracker.buildNotificationPlan(
                hostId = "host-1",
                hostName = "Studio Mac",
                replies = listOf(r1, r2),
                fetchedBodiesBySession = mapOf("s-a-rc" to "Secret token", "s-b-main" to "Private log"),
                showsDetails = false,
            ) as BotReplyNotificationPlan.Grouped
            assertEquals("Studio Mac", redacted.summaryTitle)
            assertEquals("Activity on your computer", redacted.summaryBody)
            assertTrue(redacted.summaryLines.isEmpty())
            for (child in redacted.children) {
                assertEquals("Studio Mac", child.title)
                assertEquals("Activity on your computer", child.body)
                assertFalse(child.title.contains("Release Pilot"))
                assertFalse(child.body.contains("Secret"))
            }
        }

        // Tapping the notification's sessionId resolves straight to that Bot conversation (BotChat).
        val botA = botView(
            id = "bot-a",
            name = "Release Pilot",
            mainSessionId = "s-a-main",
            chats = listOf(
                BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "s-a-main", title = "Main"),
                BotChat(id = "chat-rc", kind = BotChatKind.USER, sessionId = "s-a-rc", title = "v0.0.43"),
            ),
        )
        val hostUi = HostUiState(
            id = "host-1",
            name = "Studio Mac",
            sessions = listOf(botMainSession("s-a-rc", "bot-a", title = "v0.0.43")),
            bots = listOf(botA),
        )
        val navCtx = resolveExternalSessionContext(
            hostId = "host-1",
            sessionId = "s-a-rc",
            hostStatesById = mapOf("host-1" to hostUi),
        )
        assertNotNull(navCtx)
        assertEquals(SessionOrigin.BOT_MAIN, navCtx!!.origin)
        assertEquals("bot-a", navCtx.botId)
        assertEquals("chat-rc", navCtx.botChatId)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `failed Bot reads stay unconfirmed and retry only a bounded number of times after reconnect`() = runTest {
        val channel = FixtureChannel()
            .respondJson("sessions.list", "[]")
            .respondJson("projects.list", "[]")
            .respondJson("agents.list", "[]")
            .respondJson("agents.options", "[]")
            .respondJson("tasks.list", "[]")
            .respondJson("bots.groups", """{"groups":[],"pins":{}}""")
            .respondJson(
                "bots.list",
                """{"bots":[],"requests":[{"id":"work","botId":"bot","targetHostId":"peer","status":"running"}]}""",
            )
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
            nowMs = { testScheduler.currentTime },
        )
        fun reconnect() {
            channel.clearRecorded()
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            runCurrent()
        }
        try {
            runCurrent()
            assertTrue(host.hasSyncedBotList)
            assertEquals("work", host.state.value.botRequests.single().id)
            val oldList = CompletableDeferred<JsonObject>()
            channel.handle("bots.list") { oldList.await() }
            val oldRead = launch { host.refreshBots() }
            runCurrent()
            channel.fail("bots.list", "internal")
            reconnect()
            oldList.complete(jsonObj("bots" to JsonArray(emptyList())))
            oldRead.join()
            advanceTimeBy(LiveUpdateReducer.OFFLINE_GRACE_MS - 1L)
            runCurrent()
            assertTrue(host.hasLiveListsSnapshot)
            assertFalse(host.state.value.hasSyncedBots)
            assertEquals("work", host.state.value.botRequests.single().id)
            assertEquals(1 + HostModel.CONFLICT_RETRY_BACKOFF_MS.size, channel.recorded.count { it.method == "bots.list" })
            assertEquals(1, channel.recorded.count { it.method == "sessions.list" })
            assertTrue(host.botListEligibleForKeepAlive(testScheduler.currentTime))
            reconnect()
            advanceTimeBy(1L)
            runCurrent()
            assertFalse(host.botListEligibleForKeepAlive(testScheduler.currentTime))

            channel.fail("bots.list", "unknown_method")
            reconnect()
            advanceTimeBy(LiveUpdateReducer.OFFLINE_GRACE_MS)
            runCurrent()
            assertTrue(host.state.value.hasSyncedBots)
            assertTrue(host.botListEligibleForKeepAlive(testScheduler.currentTime))
            assertTrue(host.state.value.botRequests.isEmpty())
            assertEquals(1, channel.recorded.count { it.method == "bots.list" })
        } finally {
            host.stop()
        }
    }

    @Test
    fun `fake RemoteChannel + HostModel catches up Bot replies across disconnect and reconnect without duplicates`() = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val directAddr = DirectAddress("192.168.1.91", 42420)
        val knownHost = KnownHost(
            name = "BotMac",
            publicKey = hostKey.publicKey,
            addresses = listOf(directAddr),
        )

        var fakeClockMs = 1_000_000L
        val store = FakeStore()
        val tracker = BotReplyCatchUpTracker(store = store, clock = { fakeClockMs })
        val deliveredBatches = CopyOnWriteArrayList<List<CaughtUpBotReply>>()
        val syncCount = AtomicInteger(0)
        val activeServerTransport = AtomicReference<MemoryTransport?>(null)
        val serverSessionsJson = AtomicReference<JsonArray>(
            buildJsonArray {
                add(
                    buildJsonObject {
                        put("id", "s-bot-1")
                        put("agentId", "claude-code")
                        put("projectPath", "/work")
                        put("title", "Main")
                        put("status", "ready")
                        put("attention", "unread")
                        put("origin", "bot_main")
                        put("updatedAt", 900_000.0)
                        put("bot", jsonObj("botId" to "bot-1", "role" to "main"))
                        put("lastTurn", jsonObj("reason" to "end_turn", "endedAt" to 900_000.0))
                    },
                )
            },
        )
        val serverBotsJson = AtomicReference<JsonObject>(
            buildJsonObject {
                put(
                    "bots",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("id", "bot-1")
                                put("name", "Issue Bot")
                                put("status", "running")
                                put("activeCount", 1)
                                put("mainSessionId", "s-bot-1")
                                put(
                                    "chats",
                                    buildJsonArray {
                                        add(
                                            buildJsonObject {
                                                put("id", "main")
                                                put("kind", "main")
                                                put("sessionId", "s-bot-1")
                                                put("title", "Main")
                                            },
                                        )
                                    },
                                )
                            },
                        )
                    },
                )
                put(
                    "requests",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("id", "breq-remote-1")
                                put("botId", "bot-1")
                                put("targetHostId", "peer-mac")
                                put("status", "running")
                            },
                        )
                    },
                )
                put("channels", buildJsonArray {})
            },
        )
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val connCounter = AtomicInteger(0)
        val botReads = AtomicInteger(0)

        val remote = RemoteChannel(
            host = knownHost,
            client = ClientInfo(version = "0.0.42"),
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 1_500L,
                backoffMs = 20L,
                maxBackoffMs = 60L,
                quietMs = 80L,
                answerMs = 2_000L,
                waitingQuietMs = 60L,
                waitingAnswerMs = 1_000L,
                hostSilenceMs = 500L,
            ),
            connect = {
                val idx = connCounter.incrementAndGet()
                val (cMem, sMem) = MemoryTransport.pair()
                activeServerTransport.set(sMem)
                val job = launch(Dispatchers.Default) {
                    try {
                        val hs = NoiseHandshake(
                            pattern = NoisePattern.IK,
                            role = NoiseHandshake.Role.Responder { true },
                            staticKey = hostKey,
                        )
                        hs.readMessage(sMem.receive())
                        sMem.send(hs.writeMessage())
                        val ch = NoiseChannel(hs.split())
                        fun sendJson(obj: JsonObject) {
                            for (frame in ch.seal(NoiseChannel.Message.Json(obj))) sMem.send(frame)
                        }
                        ch.open(sMem.receive()) // hello
                        // Always issue a non-resumed welcome so each reconnect runs a full baseline refresh.
                        val welcome = LinkedHashMap<String, JsonElement>()
                        welcome["type"] = JsonPrimitive("welcome")
                        welcome["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
                        welcome["host"] = jsonObj("name" to "BotMac", "platform" to "darwin", "version" to "0.1.108")
                        welcome["features"] = JsonArray(emptyList())
                        welcome["terminal"] = JsonPrimitive(false)
                        welcome["addresses"] = JsonArray(listOf(jsonObj("host" to directAddr.host, "port" to directAddr.port)))
                        welcome["resume"] = JsonPrimitive("tok_bot_$idx")
                        sendJson(JsonObject(welcome))

                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            when (msg.value.str("type")) {
                                "ping" -> sendJson(pongMessage())
                                "request" -> {
                                    val wireId = msg.value.int("id")!!
                                    val method = msg.value.str("method")
                                    if (method == "bots.list" && botReads.incrementAndGet() == 2) {
                                        sendJson(jsonObj(
                                            "type" to "error",
                                            "id" to wireId,
                                            "error" to jsonObj("code" to "internal", "message" to "Busy"),
                                        ))
                                        continue
                                    }
                                    val result: JsonElement = when (method) {
                                        "sessions.list" -> serverSessionsJson.get()
                                        "projects.list" -> JsonArray(emptyList())
                                        "agents.list" -> JsonArray(emptyList())
                                        "agents.options" -> JsonArray(emptyList())
                                        "tasks.list" -> JsonArray(emptyList())
                                        "bots.list" -> serverBotsJson.get()
                                        "bots.groups" -> jsonObj("groups" to JsonArray(emptyList()), "pins" to jsonObj())
                                        else -> jsonObj("ok" to true)
                                    }
                                    sendJson(jsonObj("type" to "response", "id" to wireId, "result" to result))
                                }
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        val hostModel = HostModel(
            knownHost = knownHost,
            channel = remote,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        hostModel.onBotRepliesBaselineSynced = { hm ->
            val st = hm.state.value
            val snaps = BotReplyCatchUpTracker.collectSnapshots(st.sessions, st.bots)
            val caught = tracker.reconcileOnReconnect(hm.id, snaps)
            if (caught.isNotEmpty()) deliveredBatches.add(caught)
            syncCount.incrementAndGet()
        }

        try {
            remote.start()
            withTimeout(10_000L) {
                while (syncCount.get() < 1) delay(15L)
            }
            // 1. First connection must NOT notify the historical unread Bot reply (t=900_000).
            assertTrue(deliveredBatches.isEmpty())

            // 2. Active remote Bot work keeps background connection alive when entering background.
            val botCounts = KeepAlivePolicy.countActiveBotWork(
                bots = hostModel.state.value.bots,
                botRequests = hostModel.state.value.botRequests,
            )
            assertEquals(1, botCounts.runningWork)
            hostModel.setBackgroundKeepAlive(
                KeepAlivePolicy.shouldKeepHostConnectedInBackground(
                    featureEnabled = true,
                    hostRunningSessions = 0,
                    hostWaitingRequests = 0,
                    hostEligible = hostModel.hasLiveListsSnapshot,
                    hostActiveBotWork = botCounts.total,
                ),
            )
            hostModel.onEnterBackground()

            // 3. Transport drops while backgrounded; Bot finishes work and posts a new reply at t=1_100_000.
            fakeClockMs = 1_100_000L
            serverSessionsJson.set(
                buildJsonArray {
                    add(
                        buildJsonObject {
                            put("id", "s-bot-1")
                            put("agentId", "claude-code")
                            put("projectPath", "/work")
                            put("title", "Main")
                            put("status", "ready")
                            put("attention", "unread")
                            put("origin", "bot_main")
                            put("updatedAt", 1_100_000.0)
                            put("bot", jsonObj("botId" to "bot-1", "role" to "main"))
                            put("lastTurn", jsonObj("reason" to "end_turn", "endedAt" to 1_100_000.0))
                        },
                    )
                },
            )
            serverBotsJson.set(
                buildJsonObject {
                    put(
                        "bots",
                        buildJsonArray {
                            add(
                                buildJsonObject {
                                    put("id", "bot-1")
                                    put("name", "Issue Bot")
                                    put("status", "idle")
                                    put("activeCount", 0)
                                    put("mainSessionId", "s-bot-1")
                                },
                            )
                        },
                    )
                    put("requests", buildJsonArray {})
                    put("channels", buildJsonArray {})
                },
            )
            activeServerTransport.get()?.close()
            withTimeout(10_000L) {
                while (syncCount.get() < 2) delay(15L)
            }
            assertEquals(1, deliveredBatches.size)
            assertEquals(listOf("s-bot-1"), deliveredBatches[0].map { it.sessionId })

            // Bot work finished -> background keep-alive can now release.
            assertEquals(3, botReads.get())
            assertEquals(
                0,
                KeepAlivePolicy.countActiveBotWork(
                    bots = hostModel.state.value.bots,
                    botRequests = hostModel.state.value.botRequests,
                ).total,
            )

            // 4. Drop & reconnect a second time with no new reply -> must NOT duplicate notification.
            fakeClockMs = 1_200_000L
            hostModel.setBackgroundKeepAlive(true)
            activeServerTransport.get()?.close()
            withTimeout(10_000L) {
                while (syncCount.get() < 3) delay(15L)
            }
            assertEquals(1, deliveredBatches.size)
        } finally {
            hostModel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }
}
