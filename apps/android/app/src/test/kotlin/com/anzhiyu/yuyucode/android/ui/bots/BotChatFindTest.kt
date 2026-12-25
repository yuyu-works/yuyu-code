package com.anzhiyu.yuyucode.android.ui.bots

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.session.findTranscriptIndexForEntry
import com.anzhiyu.yuyucode.android.ui.session.groupSessionTimeline
import com.anzhiyu.yuyucode.android.ui.session.resolveLocalFindRefreshIndex
import com.anzhiyu.yuyucode.android.ui.session.resolveSessionFindStep
import com.anzhiyu.yuyucode.android.ui.session.searchSessionFind
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentEntry
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConversationHit
import com.anzhiyu.yuyucode.kit.model.SessionFind
import com.anzhiyu.yuyucode.kit.model.SessionFindMatch
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.UserEntry
import com.anzhiyu.yuyucode.kit.remote.KnownHost

@OptIn(ExperimentalCoroutinesApi::class)
class BotChatFindTest {

    private val mainChat = BotChat(
        id = "main",
        kind = BotChatKind.MAIN,
        sessionId = "sess-main",
        title = "Main chat",
        createdAt = 1.0,
        updatedAt = 200.0,
    )
    private val sideChat = BotChat(
        id = "side",
        kind = BotChatKind.USER,
        sessionId = "sess-side",
        title = "Side chat",
        createdAt = 2.0,
        updatedAt = 100.0,
    )
    private val blankChat = BotChat(
        id = "blank",
        kind = BotChatKind.USER,
        sessionId = null,
        title = "",
        createdAt = 3.0,
        updatedAt = 50.0,
    )
    private val bot = BotView(
        id = "bot-1",
        name = "Helper",
        handle = "helper",
        mainSessionId = "sess-main",
        defaultChatId = "main",
        chats = listOf(mainChat, sideChat, blankChat),
    )

    @Test
    fun `resolves active Bot chat session for Find and hides it for blank chat`() {
        assertEquals("sess-main", resolveBotChatFindSessionId(bot, mainChat))
        assertEquals("sess-side", resolveBotChatFindSessionId(bot, sideChat))
        assertNull(resolveBotChatFindSessionId(bot, blankChat))
    }

    @Test
    fun `Bot chat Find searches this chat session and jumps to matching timeline entries`() = runTest {
        val channel = FixtureChannel().handle("sessions.find") { params ->
            val sid = params.str("sessionId")
            val found = if (sid == "sess-side") {
                SessionFind(
                    matches = listOf(
                        SessionFindMatch(pos = 1, entryId = "e-old", role = ConversationHit.Role.USER),
                        SessionFindMatch(pos = 1, entryId = "e-old", role = ConversationHit.Role.USER),
                        SessionFindMatch(pos = 3, entryId = "e-new", role = ConversationHit.Role.AGENT),
                    ),
                )
            } else {
                SessionFind()
            }
            YuyuJson.encodeToJsonElement(found)
        }
        val host = HostModel(
            knownHost = KnownHost(name = "Mac", publicKey = ByteArray(32) { 3 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )

        val sideSessionId = resolveBotChatFindSessionId(bot, sideChat)
        assertEquals("sess-side", sideSessionId)
        val sessionModel = host.sessionModel(sideSessionId!!)

        sessionModel.toggleFind(true)
        sessionModel.updateFindQuery("deploy")
        assertTrue(sessionModel.state.value.findOpen)
        assertEquals("deploy", sessionModel.state.value.findQuery)

        val entries = listOf(
            ThreadEntry.User(UserEntry(id = "e-old", content = listOf(UserContent.Text("Please deploy v1")))),
            ThreadEntry.Agent(AgentEntry(id = "e-mid", markdown = "Checking logs")),
            ThreadEntry.Agent(AgentEntry(id = "e-new", markdown = "Finished deploy v2")),
        )
        val outcome = searchSessionFind(
            client = host.client,
            sessionId = sideSessionId,
            query = sessionModel.state.value.findQuery,
            isOnline = true,
            loadedEntries = entries,
        )

        assertFalse(outcome.usingLocalFallback)
        assertEquals(listOf("e-old", "e-new"), outcome.matchIds)
        val findCalls = channel.recorded.filter { it.method == "sessions.find" }
        assertEquals(1, findCalls.size)
        assertEquals("sess-side", findCalls[0].params.str("sessionId"))
        assertEquals("deploy", findCalls[0].params.str("query"))

        val timeline = groupSessionTimeline(entries = entries, suggestions = emptyList())
        val firstStep = resolveSessionFindStep(
            matchIds = outcome.matchIds,
            nextIndex = 0,
            hasOlder = false,
            findTimelineIndexForEntry = { eid -> findTranscriptIndexForEntry(timeline, eid, headerCount = 0) },
        )
        assertNotNull(firstStep)
        assertEquals(0, firstStep!!.matchIndex)
        assertEquals("e-old", firstStep.entryId)
        assertEquals(0, firstStep.timelineIndex)
        assertFalse(firstStep.needsLoadOlder)

        val nextStep = resolveSessionFindStep(
            matchIds = outcome.matchIds,
            nextIndex = 1,
            hasOlder = false,
            findTimelineIndexForEntry = { eid -> findTranscriptIndexForEntry(timeline, eid, headerCount = 0) },
        )
        assertNotNull(nextStep)
        assertEquals(1, nextStep!!.matchIndex)
        assertEquals("e-new", nextStep.entryId)
        assertEquals(2, nextStep.timelineIndex)

        // Wrap around from last match back to first, with a top load-older header item present.
        val wrapped = resolveSessionFindStep(
            matchIds = outcome.matchIds,
            nextIndex = 2,
            hasOlder = true,
            findTimelineIndexForEntry = { eid -> findTranscriptIndexForEntry(timeline, eid, headerCount = 1) },
        )
        assertEquals(0, wrapped!!.matchIndex)
        assertEquals(1, wrapped.timelineIndex)

        // Unloaded older match signals loadOlder().
        val unloaded = resolveSessionFindStep(
            matchIds = listOf("e-archived", "e-new"),
            nextIndex = 0,
            hasOlder = true,
            findTimelineIndexForEntry = { eid -> findTranscriptIndexForEntry(timeline, eid, headerCount = 1) },
        )
        assertEquals(-1, unloaded!!.timelineIndex)
        assertTrue(unloaded.needsLoadOlder)

        sessionModel.toggleFind(false)
        assertFalse(sessionModel.state.value.findOpen)
        assertEquals("", sessionModel.state.value.findQuery)
    }

    @Test
    fun `offline Bot chat Find searches loaded entries and keeps current match when older messages load`() = runTest {
        val channel = FixtureChannel()
        val host = HostModel(
            knownHost = KnownHost(name = "Mac", publicKey = ByteArray(32) { 4 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        val entries = listOf(
            ThreadEntry.User(UserEntry(id = "e-1", content = listOf(UserContent.Text("Deploy report")))),
            ThreadEntry.Agent(AgentEntry(id = "e-2", markdown = "All checks green")),
            ThreadEntry.Agent(AgentEntry(id = "e-3", markdown = "Deploy complete")),
        )
        val outcome = searchSessionFind(
            client = host.client,
            sessionId = "sess-main",
            query = "deploy",
            isOnline = false,
            loadedEntries = entries,
        )
        assertTrue(outcome.usingLocalFallback)
        assertEquals(listOf("e-1", "e-3"), outcome.matchIds)
        assertTrue(channel.recorded.isEmpty())

        val refreshedIndex = resolveLocalFindRefreshIndex(
            previousMatchIds = outcome.matchIds,
            previousMatchIndex = 1,
            nextMatchIds = listOf("e-0", "e-1", "e-3"),
        )
        assertEquals(2, refreshedIndex)
    }

    @Test
    fun `unified sessionModel find cleanup closes Find on old chat when switching chats or leaving screen`() = runTest {
        val host = HostModel(
            knownHost = KnownHost(name = "Mac", publicKey = ByteArray(32) { 5 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        val mainModel = host.sessionModel("sess-main")
        val sideModel = host.sessionModel("sess-side")

        mainModel.toggleFind(true)
        mainModel.updateFindQuery("deploy")
        assertTrue(mainModel.state.value.findOpen)
        assertEquals("deploy", mainModel.state.value.findQuery)

        // Switching to another chat (via BotColumnSheet, switcher, or external nav) disposes mainModel's cleanup.
        val disposeMain = retainBotChatFindCleanup(mainModel)
        disposeMain()
        assertFalse(mainModel.state.value.findOpen)
        assertEquals("", mainModel.state.value.findQuery)

        // Opening Find on the next chat and then leaving the screen disposes sideModel's cleanup too.
        sideModel.toggleFind(true)
        sideModel.updateFindQuery("release")
        val disposeSide = retainBotChatFindCleanup(sideModel)
        disposeSide()
        assertFalse(sideModel.state.value.findOpen)
        assertEquals("", sideModel.state.value.findQuery)

        // Blank chat (null SessionModel) cleanup is a safe no-op.
        retainBotChatFindCleanup(null)()
    }
}
