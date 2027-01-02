package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.home.HomeNeedsYouAggregator
import com.anzhiyu.yuyucode.android.ui.home.HomeNeedsYouHostData
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotConfirmedMissingGuardTest {
    private fun session(
        id: String,
        origin: SessionOrigin,
        botId: String,
        homeHostId: String? = null,
    ) = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work",
        title = "Bot session",
        status = SessionStatus.AWAITING_PERMISSION,
        permissionCount = 1,
        attention = SessionAttention.PERMISSION,
        createdAt = 1.0,
        updatedAt = 2.0,
        origin = origin,
        bot = BotSessionRef(
            botId = botId,
            role = if (origin == SessionOrigin.BOT_MAIN) BotSessionRef.Role.MAIN else BotSessionRef.Role.WORK,
            homeHostId = homeHostId,
            botName = "Moved Ops",
        ),
    )

    @Test
    fun `canOpenBotOnHost allows unsynced hosts and blocks confirmed-missing or unpaired hosts`() {
        val unsynced = HostUiState(id = "host-a", name = "Home", bots = emptyList(), hasSyncedBots = false)
        assertFalse(unsynced.isBotConfirmedMissing("bot-ops"))
        assertTrue(unsynced.canOpenBotOnHost("bot-ops"))

        val syncedMissing = unsynced.copy(hasSyncedBots = true)
        assertTrue(syncedMissing.isBotConfirmedMissing("bot-ops"))
        assertFalse(syncedMissing.canOpenBotOnHost("bot-ops"))

        val syncedPresent = syncedMissing.copy(bots = listOf(BotView(id = "bot-ops", name = "Ops")))
        assertFalse(syncedPresent.isBotConfirmedMissing("bot-ops"))
        assertTrue(syncedPresent.canOpenBotOnHost("bot-ops"))

        val removed = syncedPresent.copy(closingReason = ClosingReason.REMOVED)
        assertFalse(removed.canOpenBotOnHost("bot-ops"))
    }

    @Test
    fun `NeedItem openRoute falls back to session once home host synced without the Bot`() {
        val workerHost = HostModel(
            knownHost = KnownHost(name = "Worker", publicKey = ByteArray(32) { 0x22 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val workSummary = session("s-work", SessionOrigin.BOT_WORK, botId = "bot-ops", homeHostId = "host-a")
            val mainSummary = session("s-main", SessionOrigin.BOT_MAIN, botId = "bot-ops", homeHostId = "host-a")
            val workerState = HostUiState(id = workerHost.id, name = "Worker")
            val unsyncedHome = HostUiState(id = "host-a", name = "Home", bots = emptyList(), hasSyncedBots = false)
            val syncedMissingHome = unsyncedHome.copy(hasSyncedBots = true)

            val workNeed = NeedItem(
                host = workerHost,
                hostState = workerState,
                node = null,
                kind = NeedItem.Kind.Session(workSummary),
                parentTitle = null,
                askedAt = 1.0,
            )
            assertEquals(
                AppRoute.BotPage("host-a", "bot-ops"),
                workNeed.openRoute(mapOf("host-a" to unsyncedHome, workerHost.id to workerState)),
            )
            assertEquals(
                AppRoute.Session(SessionRef(workerHost.id, "s-work")),
                workNeed.openRoute(mapOf("host-a" to syncedMissingHome, workerHost.id to workerState)),
            )

            val mainNeed = workNeed.copy(kind = NeedItem.Kind.Session(mainSummary))
            assertEquals(
                AppRoute.BotChat("host-a", "bot-ops", "main"),
                mainNeed.openRoute(mapOf("host-a" to unsyncedHome, workerHost.id to workerState)),
            )
            assertEquals(
                AppRoute.Session(SessionRef(workerHost.id, "s-main")),
                mainNeed.openRoute(mapOf("host-a" to syncedMissingHome, workerHost.id to workerState)),
            )
        } finally {
            workerHost.stop()
        }
    }

    @Test
    fun `HomeNeedsYou bot_main destination falls back to session only after home host synced without Bot`() {
        val leftBehind = session("s-old-main", SessionOrigin.BOT_MAIN, botId = "bot-ops")

        val unsyncedItems = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-a",
                    hostName = "Old Home",
                    sessions = listOf(leftBehind),
                    bots = emptyList(),
                    hasSyncedBots = false,
                ),
            ),
        )
        assertEquals(AppRoute.BotChat("host-a", "bot-ops", "main"), unsyncedItems.single().destination)

        val syncedMissingItems = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-a",
                    hostName = "Old Home",
                    sessions = listOf(leftBehind),
                    bots = emptyList(),
                    hasSyncedBots = true,
                ),
            ),
        )
        assertEquals(AppRoute.Session(SessionRef("host-a", "s-old-main")), syncedMissingItems.single().destination)
    }

    @Test
    fun `resolveBotDeliveryDeepLinkTarget falls back to session once host synced without the Bot`() {
        val unsyncedHome = HostUiState(id = "host-a", name = "Old Home", bots = emptyList(), hasSyncedBots = false)
        val syncedMissingHome = unsyncedHome.copy(hasSyncedBots = true)

        assertEquals(
            BotDeliveryDeepLinkTarget.OpenBotChat(
                hostId = "host-a",
                botId = "bot-ops",
                chatId = "main",
                focusRequestId = "req-1",
            ),
            resolveBotDeliveryDeepLinkTarget(
                hostId = "host-a",
                botId = "bot-ops",
                sessionId = "s-main",
                requestId = "req-1",
                artifactId = null,
                deliverableHostId = null,
                openArtifactDirectly = false,
                hostStatesById = mapOf("host-a" to unsyncedHome),
                onlineHostIds = setOf("host-a"),
            ),
        )

        assertEquals(
            BotDeliveryDeepLinkTarget.OpenSessionFallback("host-a", "s-main"),
            resolveBotDeliveryDeepLinkTarget(
                hostId = "host-a",
                botId = "bot-ops",
                sessionId = "s-main",
                requestId = "req-1",
                artifactId = null,
                deliverableHostId = null,
                openArtifactDirectly = false,
                hostStatesById = mapOf("host-a" to syncedMissingHome),
                onlineHostIds = setOf("host-a"),
            ),
        )

        assertEquals(
            BotDeliveryDeepLinkTarget.None,
            resolveBotDeliveryDeepLinkTarget(
                hostId = "host-a",
                botId = "bot-ops",
                sessionId = null,
                requestId = "req-1",
                artifactId = null,
                deliverableHostId = null,
                openArtifactDirectly = false,
                hostStatesById = mapOf("host-a" to syncedMissingHome),
                onlineHostIds = setOf("host-a"),
            ),
        )
    }
}
