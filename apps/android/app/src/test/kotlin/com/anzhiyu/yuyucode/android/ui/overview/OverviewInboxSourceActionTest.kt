package com.anzhiyu.yuyucode.android.ui.overview

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.resolveThreadRefRoute
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRefRecord
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class OverviewInboxSourceActionTest {
    private fun host(name: String, keyByte: Byte) = HostModel(
        knownHost = KnownHost(name = name, publicKey = ByteArray(32) { keyByte }),
        channel = FixtureChannel(),
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )

    private fun routeUsing(states: Map<String, HostUiState>): (HostModel, SessionSummary) -> AppRoute = { h, s ->
        resolveThreadRefRoute(
            ThreadRefRecord(hostId = h.id, session = s, request = null, requestHostId = null),
            states,
        ) ?: AppRoute.Session(SessionRef(h.id, s.id))
    }

    @Test
    fun `bot main inbox message opens the matching Bot chat while missing summary falls back to session`() {
        val h = host("Home", 0x11)
        try {
            val bot = BotView(
                id = "bot-ops",
                name = "Ops",
                defaultChatId = "main",
                chats = listOf(
                    BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "s-main"),
                    BotChat(id = "chat-2", kind = BotChatKind.USER, sessionId = "s-chat-2"),
                ),
            )
            val botMainSession = SessionSummary(
                id = "s-chat-2",
                agentId = "claude-code",
                projectPath = "/work",
                title = "Ops side chat",
                status = SessionStatus.READY,
                permissionCount = 0,
                attention = SessionAttention.NONE,
                createdAt = 1.0,
                updatedAt = 2.0,
                origin = SessionOrigin.BOT_MAIN,
                bot = BotSessionRef(botId = "bot-ops", role = BotSessionRef.Role.MAIN),
            )
            val state = HostUiState(id = h.id, name = "Home", bots = listOf(bot), sessions = listOf(botMainSession))
            val states = mapOf(h.id to state)

            val knownItem = OverviewReviewItem.InboxMessage(
                key = "inbox:${h.id}/m1",
                item = AgentInboxItem(
                    id = "m1",
                    sessionId = "s-chat-2",
                    botId = "bot-ops",
                    kind = AgentInboxKind.REPORT,
                    renderKind = AgentInboxRenderKind.REPORT,
                    title = "Done",
                ),
                host = h,
                hostState = state,
                deferred = false,
            )
            assertEquals(
                YuyuStrings.t("Open Bot") to OverviewSourceAction.Navigate(AppRoute.BotChat(h.id, "bot-ops", "chat-2")),
                resolveInboxMessageSourceAction(knownItem, routeUsing(states)),
            )

            val unlistedSessionItem = knownItem.copy(item = knownItem.item.copy(id = "m2", sessionId = "s-archived"))
            assertEquals(
                YuyuStrings.t("Open session") to OverviewSourceAction.Navigate(AppRoute.Session(SessionRef(h.id, "s-archived"))),
                resolveInboxMessageSourceAction(unlistedSessionItem, routeUsing(states)),
            )
        } finally {
            h.stop()
        }
    }

    @Test
    fun `legacy bot-only inbox message offers entry only when the Bot exists on that host`() {
        val h = host("Worker", 0x22)
        try {
            val botOnly = AgentInboxItem(
                id = "m-legacy",
                sessionId = "",
                botId = "bot-ops",
                kind = AgentInboxKind.REPORT,
                renderKind = AgentInboxRenderKind.REPORT,
                title = "Legacy report",
            )
            val withoutBot = HostUiState(id = h.id, name = "Worker", bots = emptyList())
            val itemWithoutBot = OverviewReviewItem.InboxMessage(
                key = "inbox:${h.id}/m-legacy",
                item = botOnly,
                host = h,
                hostState = withoutBot,
                deferred = false,
            )
            assertNull(resolveInboxMessageSourceAction(itemWithoutBot, routeUsing(mapOf(h.id to withoutBot))))

            val withBot = withoutBot.copy(bots = listOf(BotView(id = "bot-ops", name = "Ops")))
            val itemWithBot = itemWithoutBot.copy(hostState = withBot)
            assertEquals(
                YuyuStrings.t("Open Bot") to OverviewSourceAction.Navigate(AppRoute.BotPage(h.id, "bot-ops")),
                resolveInboxMessageSourceAction(itemWithBot, routeUsing(mapOf(h.id to withBot))),
            )
        } finally {
            h.stop()
        }
    }
}
