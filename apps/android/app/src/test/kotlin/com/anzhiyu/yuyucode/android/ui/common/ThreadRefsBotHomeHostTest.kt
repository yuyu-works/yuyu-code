package com.anzhiyu.yuyucode.android.ui.common

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRefRecord
import com.anzhiyu.yuyucode.kit.remote.ClosingReason

class ThreadRefsBotHomeHostTest {
    private val hostA = "host-studio-a"
    private val hostB = "host-mini-b"
    private val deviceA = "dev-client-studio-a"
    private val deviceUnknown = "dev-unpaired-c"
    private val botId = "bot-shared-01"

    private fun hostStates(hostAClosing: ClosingReason? = null): Map<String, HostUiState> {
        val botA = BotView(
            id = botId,
            name = "Studio Alpha",
            chats = listOf(BotChat(id = "chat-a", kind = BotChatKind.MAIN, sessionId = "s-main")),
            mainSessionId = "s-main",
        )
        val botB = BotView(
            id = botId,
            name = "Mini Impostor",
            chats = listOf(BotChat(id = "chat-b", kind = BotChatKind.MAIN, sessionId = "s-main")),
            mainSessionId = "s-main",
        )
        return mapOf(
            hostA to HostUiState(
                id = hostA,
                name = "Studio",
                closingReason = hostAClosing,
                bots = listOf(botA),
                loaded = true,
            ),
            hostB to HostUiState(
                id = hostB,
                name = "Mini",
                pairedDeviceHostIds = mapOf(deviceA to hostA),
                bots = listOf(botB),
                loaded = true,
            ),
        )
    }

    private fun botSession(
        id: String,
        origin: SessionOrigin,
        role: BotSessionRef.Role,
        homeHostId: String?,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/work/repo",
        title = "Bot session",
        status = SessionStatus.READY,
        origin = origin,
        bot = BotSessionRef(
            botId = botId,
            role = role,
            homeHostId = homeHostId,
            botName = "Snapshot Bot",
        ),
    )

    @Test
    fun `paired device homeHostId resolves to owning computer without confusing same-ID Bot on session host`() {
        val states = hostStates()
        val workRecord = ThreadRefRecord(
            hostId = hostB,
            session = botSession("s-work", SessionOrigin.BOT_WORK, BotSessionRef.Role.WORK, deviceA),
            request = null,
            requestHostId = null,
        )
        val botHostId = resolveThreadRefBotHomeHostId(workRecord, states)
        assertEquals(hostA, botHostId)
        assertEquals("Studio Alpha", botHostId?.let { states[it]?.bot(botId)?.name })

        val mainRecord = ThreadRefRecord(
            hostId = hostB,
            session = botSession("s-main", SessionOrigin.BOT_MAIN, BotSessionRef.Role.MAIN, deviceA),
            request = null,
            requestHostId = null,
        )
        assertEquals(AppRoute.BotChat(hostA, botId, "chat-a"), resolveThreadRefRoute(mainRecord, states))
    }

    @Test
    fun `unrecognized or removed homeHostId never picks session host same-ID Bot and cannot open Bot chat`() {
        val states = hostStates()
        val unknownWork = ThreadRefRecord(
            hostId = hostB,
            session = botSession("s-work", SessionOrigin.BOT_WORK, BotSessionRef.Role.WORK, deviceUnknown),
            request = null,
            requestHostId = null,
        )
        assertNull(resolveThreadRefBotHomeHostId(unknownWork, states))

        val unknownMain = ThreadRefRecord(
            hostId = hostB,
            session = botSession("s-main", SessionOrigin.BOT_MAIN, BotSessionRef.Role.MAIN, deviceUnknown),
            request = null,
            requestHostId = null,
        )
        assertEquals(
            AppRoute.Session(SessionRef(hostB, "s-main")),
            resolveThreadRefRoute(unknownMain, states),
        )

        // When host A was removed/unpaired, cross-host bot_main falls back to session route and cannot open Bot.
        val removedStates = hostStates(hostAClosing = ClosingReason.REMOVED)
        val crossMain = ThreadRefRecord(
            hostId = hostB,
            session = botSession("s-main", SessionOrigin.BOT_MAIN, BotSessionRef.Role.MAIN, deviceA),
            request = null,
            requestHostId = null,
        )
        assertNull(resolveThreadRefBotHomeHostId(crossMain, removedStates))
        assertEquals(
            AppRoute.Session(SessionRef(hostB, "s-main")),
            resolveThreadRefRoute(crossMain, removedStates),
        )

        // Unpaired request host cannot open BotTaskDetail.
        val removedRequest = ThreadRefRecord(
            hostId = hostB,
            session = null,
            request = BotRequest(
                id = "req-1",
                botId = botId,
                title = "Task",
                targetHostId = hostB,
                status = BotRequestStatus.Running,
            ),
            requestHostId = hostA,
        )
        assertNull(resolveThreadRefBotHomeHostId(removedRequest, removedStates))
        assertNull(resolveThreadRefRoute(removedRequest, removedStates))
    }
}
