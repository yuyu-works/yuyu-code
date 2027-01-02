package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RequestSheetFooterTest {

    private fun hostModel(byte: Byte, name: String) = HostModel(
        knownHost = KnownHost(name = name, publicKey = ByteArray(32) { byte }),
        channel = FixtureChannel(),
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )

    @Test
    fun `deleted Bot shows Open session footer matching openRoute fallback`() {
        val workerHost = hostModel(0x31, "Worker")
        val homeHost = hostModel(0x32, "Home")
        try {
            val workerState = HostUiState(id = workerHost.id, name = "Worker")
            val bot = BotView(id = "bot-ops", name = "Ops Bot")
            val presentHome = HostUiState(
                id = homeHost.id,
                name = "Home",
                bots = listOf(bot),
                hasSyncedBots = true,
            )
            val deletedHome = presentHome.copy(bots = emptyList())

            val workSummary = SessionSummary(
                id = "s-work",
                agentId = "claude-code",
                projectPath = "/work",
                title = "Fix bug",
                status = SessionStatus.AWAITING_PERMISSION,
                permissionCount = 1,
                attention = SessionAttention.PERMISSION,
                origin = SessionOrigin.BOT_WORK,
                bot = BotSessionRef(
                    botId = "bot-ops",
                    role = BotSessionRef.Role.WORK,
                    homeHostId = homeHost.id,
                    botName = "Ops Bot",
                ),
            )
            val sessionItem = NeedItem(
                host = workerHost,
                hostState = workerState,
                node = null,
                kind = NeedItem.Kind.Session(workSummary),
                parentTitle = null,
                askedAt = 1.0,
            )

            val statesWithBot = mapOf(workerHost.id to workerState, homeHost.id to presentHome)
            assertEquals(YuyuStrings.tf("Open %@", "Ops Bot"), requestSheetFooterText(sessionItem, statesWithBot))
            assertEquals(AppRoute.BotPage(homeHost.id, "bot-ops"), sessionItem.openRoute(statesWithBot))

            val statesWithoutBot = mapOf(workerHost.id to workerState, homeHost.id to deletedHome)
            assertEquals(YuyuStrings.t("Open session"), requestSheetFooterText(sessionItem, statesWithoutBot))
            assertEquals(AppRoute.Session(SessionRef(workerHost.id, "s-work")), sessionItem.openRoute(statesWithoutBot))

            // Unpaired home host also falls back consistently.
            val unpairedStates = mapOf(workerHost.id to workerState)
            assertEquals(YuyuStrings.t("Open session"), requestSheetFooterText(sessionItem, unpairedStates))
            assertEquals(AppRoute.Session(SessionRef(workerHost.id, "s-work")), sessionItem.openRoute(unpairedStates))

            // BotMain item whose Bot was deleted falls back to its session or hides the footer if none.
            val botMainWithSession = NeedItem(
                host = homeHost,
                hostState = deletedHome,
                node = null,
                kind = NeedItem.Kind.BotMain(bot = bot, sessionId = "s-main", chatId = "main"),
                parentTitle = null,
                askedAt = 1.0,
            )
            assertEquals(YuyuStrings.tf("Open %@", "Ops Bot"), requestSheetFooterText(botMainWithSession, statesWithBot))
            assertEquals(AppRoute.BotChat(homeHost.id, "bot-ops", "main"), botMainWithSession.openRoute(statesWithBot))
            assertEquals(YuyuStrings.t("Open session"), requestSheetFooterText(botMainWithSession, statesWithoutBot))
            assertEquals(AppRoute.Session(SessionRef(homeHost.id, "s-main")), botMainWithSession.openRoute(statesWithoutBot))

            val botMainWithoutSession = botMainWithSession.copy(
                kind = NeedItem.Kind.BotMain(bot = bot, sessionId = null, chatId = "main"),
            )
            assertNull(requestSheetFooterText(botMainWithoutSession, statesWithoutBot))
        } finally {
            workerHost.stop()
            homeHost.stop()
        }
    }
}
