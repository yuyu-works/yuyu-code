package com.anzhiyu.yuyucode.android.ui.overview

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.common.resolveThreadRefRoute
import com.anzhiyu.yuyucode.android.ui.search.resolveSearchSessionRoute
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.OverviewBucket
import com.anzhiyu.yuyucode.kit.model.OverviewKind
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRefRecord
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class OverviewAndSearchBotChatRouteTest {
    private fun routeUsing(states: Map<String, HostUiState>): (HostModel, SessionSummary) -> AppRoute = { h, s ->
        resolveThreadRefRoute(
            ThreadRefRecord(hostId = h.id, session = s, request = null, requestHostId = null),
            states,
        ) ?: AppRoute.Session(SessionRef(h.id, s.id))
    }

    @Test
    fun `overview work item destination opens BotChat for bot_main and Session for regular or missing Bot`() {
        val host = HostModel(
            knownHost = KnownHost(name = "Home", publicKey = ByteArray(32) { 0x11 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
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
                status = SessionStatus.AWAITING_PERMISSION,
                permissionCount = 1,
                attention = SessionAttention.PERMISSION,
                createdAt = 1.0,
                updatedAt = 2.0,
                origin = SessionOrigin.BOT_MAIN,
                bot = BotSessionRef(botId = "bot-ops", role = BotSessionRef.Role.MAIN),
            )
            val regularSession = botMainSession.copy(
                id = "s-user",
                title = "Regular",
                origin = SessionOrigin.USER,
                bot = null,
            )
            val stateWithBot = HostUiState(id = host.id, name = "Home", bots = listOf(bot), sessions = listOf(botMainSession, regularSession))
            val stateWithoutBot = stateWithBot.copy(bots = emptyList(), hasSyncedBots = true)

            val botItem = OverviewWorkItem(
                id = "bot-main",
                host = host,
                state = stateWithBot,
                projectPath = "/work",
                kind = OverviewKind.BOT,
                bucket = OverviewBucket.WAITING,
                title = "Ops side chat",
                activity = "",
                updatedAt = 2.0,
                session = botMainSession,
            )
            assertEquals(
                AppRoute.BotChat(host.id, "bot-ops", "chat-2"),
                botItem.destination(routeUsing(mapOf(host.id to stateWithBot))),
            )
            assertEquals(
                AppRoute.Session(SessionRef(host.id, "s-chat-2")),
                botItem.destination(routeUsing(mapOf(host.id to stateWithoutBot))),
            )

            val userItem = botItem.copy(id = "user", kind = OverviewKind.SESSION, session = regularSession)
            assertEquals(
                AppRoute.Session(SessionRef(host.id, "s-user")),
                userItem.destination(routeUsing(mapOf(host.id to stateWithBot))),
            )
        } finally {
            host.stop()
        }
    }

    @Test
    fun `search session routing opens BotChat for bot_main hits and falls back to Session when summary absent`() {
        val host = HostModel(
            knownHost = KnownHost(name = "Home", publicKey = ByteArray(32) { 0x22 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val bot = BotView(
                id = "bot-ops",
                name = "Ops",
                defaultChatId = "main",
                chats = listOf(BotChat(id = "chat-2", kind = BotChatKind.USER, sessionId = "s-chat-2")),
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
            val states = mapOf(host.id to HostUiState(id = host.id, name = "Home", bots = listOf(bot), sessions = listOf(botMainSession)))
            val conv = routeUsing(states)

            assertEquals(
                AppRoute.BotChat(host.id, "bot-ops", "chat-2"),
                resolveSearchSessionRoute(host, "s-chat-2", botMainSession, conv),
            )
            assertEquals(
                AppRoute.Session(SessionRef(host.id, "s-archived")),
                resolveSearchSessionRoute(host, "s-archived", null, conv),
            )
        } finally {
            host.stop()
        }
    }
}
