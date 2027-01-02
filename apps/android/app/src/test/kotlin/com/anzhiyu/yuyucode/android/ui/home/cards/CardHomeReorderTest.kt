package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragItemSlot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragLayoutSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CardHomeReorderTest {
    private fun session(id: String, updatedAt: Double, projectPath: String = "/p") = SessionSummary(
        id = id, agentId = "claude", projectPath = projectPath, title = "Session $id",
        createdAt = updatedAt, updatedAt = updatedAt,
    )

    private fun buildProjectSection(host: HostModel): Pair<CardHomeSection, CardList> {
        val state = host.state.value
        val snapshot = HomeProjectsSnapshot.build(
            listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
            showEmpty = true, flatOrder = emptyList(),
        )
        val section = cardHomeRows(snapshot, emptyList(), emptyList()).projects.single()
        val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())
        return section to list
    }

    @Test fun dragProjectSessionSendsZeroMidDragOneOnDropAndSupportsUndo() = runTest {
        val project = Project(path = "/p", name = "Project", sessionSort = SessionSort.ACTIVITY)
        val sessions = (1..8).map { i -> session("s$i", (100 - i).toDouble()) }
        val channel = FixtureChannel()
            .handle("projects.list") { YuyuJson.encodeToJsonElement(listOf(project)) }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(sessions) }
            .respondOk("projects.setSessionSort")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 21 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            channel.clearRecorded()
            val (section, list) = buildProjectSection(host)
            assertTrue(canDragProjectSessions(section))
            val visible = list.plan.full
            assertEquals(5, visible.size)

            // Drag s3 (index 2) up to index 1 during live drag: zero RPCs while dragging.
            val layout = VerticalDragLayoutSnapshot(
                visibleItems = visible.mapIndexed { idx, key ->
                    VerticalDragItemSlot(key = key, index = idx, offset = idx * 100, size = 100)
                },
                viewportStartOffset = 0,
                viewportEndOffset = 800,
            )
            var droppedArgs: Quad? = null
            val dragState = VerticalDragReorderState(
                layoutSnapshot = { layout },
                pinViewport = {},
                onStartHaptic = {},
                onSwapHaptic = {},
            )
            dragState.startDrag("rows:${section.key}", visible[2], visible) { from, to, init, fin ->
                droppedArgs = Quad(from, to, init, fin)
            }
            dragState.onDragDelta(-105f, 68f)
            runCurrent()
            assertEquals(0, channel.recorded.count { it.method == "projects.setSessionSort" })

            // Release sends exactly ONE projects.setSessionSort with all 8 rows (including hidden s6..s8).
            dragState.endDrag(cancelled = false)
            val drop = checkNotNull(droppedArgs)
            var undoAction: (suspend () -> Unit)? = null
            var undoMessage: String? = null
            val committed = commitProjectSessionReorder(
                section = section,
                list = list,
                fromIndex = drop.from,
                toIndex = drop.to,
                initialKeys = drop.initial,
                finalKeys = drop.final,
                onShowUndoToast = { msg, _, action ->
                    undoMessage = msg
                    undoAction = action
                },
            )
            runCurrent()
            assertTrue(committed)
            assertNotNull(undoMessage)
            assertNotNull(undoAction)

            val calls = channel.recorded.filter { it.method == "projects.setSessionSort" }
            assertEquals(1, calls.size)
            val params = calls.single().params
            assertEquals(JsonPrimitive("/p"), params["path"])
            assertEquals(JsonPrimitive("custom"), params["sort"])
            assertEquals(
                JsonArray(listOf("s1", "s3", "s2", "s4", "s5", "s6", "s7", "s8").map(::JsonPrimitive)),
                params["order"],
            )
            // Optimistic local state updated to CUSTOM with full order.
            val updatedProject = host.state.value.project("/p")
            assertEquals(SessionSort.CUSTOM, updatedProject?.sessionSort)
            assertEquals(listOf("s1", "s3", "s2", "s4", "s5", "s6", "s7", "s8"), updatedProject?.sessionOrder)

            // Undo restores the original sort and sends an empty array when there was no prior order.
            undoAction!!.invoke()
            runCurrent()
            val afterUndo = channel.recorded.filter { it.method == "projects.setSessionSort" }
            assertEquals(2, afterUndo.size)
            assertEquals(JsonPrimitive("activity"), afterUndo.last().params["sort"])
            assertEquals(JsonArray(emptyList()), afterUndo.last().params["order"])
            assertEquals(SessionSort.ACTIVITY, host.state.value.project("/p")?.sessionSort)
        } finally {
            host.stop()
        }
    }

    @Test fun failedSessionReorderRollsBackOptimisticStateWithoutUndoToast() = runTest {
        val project = Project(
            path = "/p",
            name = "Project",
            sessionSort = SessionSort.CUSTOM,
            sessionOrder = listOf("s1", "s2", "s3"),
        )
        val sessions = listOf(session("s1", 30.0), session("s2", 20.0), session("s3", 10.0))
        val channel = FixtureChannel()
            .handle("projects.list") { YuyuJson.encodeToJsonElement(listOf(project)) }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(sessions) }
            .fail("projects.setSessionSort", "internal", "Disk full")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 22 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            val (section, list) = buildProjectSection(host)
            val visible = list.plan.full
            var undoShown = false
            val committed = commitProjectSessionReorder(
                section = section,
                list = list,
                fromIndex = 2,
                toIndex = 0,
                initialKeys = visible,
                finalKeys = listOf(visible[2], visible[0], visible[1]),
                onShowUndoToast = { _, _, _ -> undoShown = true },
            )
            runCurrent()
            assertFalse(committed)
            assertFalse(undoShown)
            assertEquals(SessionSort.CUSTOM, host.state.value.project("/p")?.sessionSort)
            assertEquals(listOf("s1", "s2", "s3"), host.state.value.project("/p")?.sessionOrder)
        } finally {
            host.stop()
        }
    }

    @Test fun customProjectDragDoesNotShowUndoToast() = runTest {
        val project = Project(
            path = "/p",
            name = "Project",
            sessionSort = SessionSort.CUSTOM,
            sessionOrder = listOf("s1", "s2", "s3"),
        )
        val sessions = listOf(session("s1", 30.0), session("s2", 20.0), session("s3", 10.0))
        val channel = FixtureChannel()
            .handle("projects.list") { YuyuJson.encodeToJsonElement(listOf(project)) }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(sessions) }
            .respondOk("projects.setSessionSort")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 23 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            val (section, list) = buildProjectSection(host)
            val visible = list.plan.full
            var undoShown = false
            val committed = commitProjectSessionReorder(
                section = section,
                list = list,
                fromIndex = 2,
                toIndex = 0,
                initialKeys = visible,
                finalKeys = listOf(visible[2], visible[0], visible[1]),
                onShowUndoToast = { _, _, _ -> undoShown = true },
            )
            runCurrent()
            assertTrue(committed)
            assertFalse(undoShown)
        } finally {
            host.stop()
        }
    }

    @Test fun legacyHostOfflineLoadingArchivedAndFilteredDisallowSessionDrag() = runTest {
        val legacyProject = Project(path = "/old", name = "Old", sessionSort = null)
        val channel = FixtureChannel()
            .handle("projects.list") { YuyuJson.encodeToJsonElement(listOf(legacyProject)) }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(listOf(session("s1", 10.0, "/old"), session("s2", 20.0, "/old"))) }
        val host = HostModel(
            knownHost = KnownHost(name = "Legacy", publicKey = ByteArray(32) { 24 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            val (legacySection, _) = buildProjectSection(host)
            // Legacy host did not send sessionSort -> long-press opens menu only, no drag.
            assertFalse(canDragProjectSessions(legacySection))

            // Filtered section -> no drag.
            val supportedProject = legacyProject.copy(sessionSort = SessionSort.ACTIVITY)
            val supportedSection = legacySection.copy(
                project = legacySection.project!!.copy(project = supportedProject),
            )
            assertTrue(canDragProjectSessions(supportedSection))
            assertFalse(canDragProjectSessions(supportedSection.copy(filtered = true)))

            // Archived project -> no drag.
            val archivedSection = supportedSection.copy(
                project = supportedSection.project!!.copy(project = supportedProject.copy(archivedAt = 1.0)),
            )
            assertFalse(canDragProjectSessions(archivedSection))

            // Still loading -> no drag.
            val loadingSection = supportedSection.copy(
                project = supportedSection.project!!.copy(hostState = supportedSection.project!!.hostState.copy(sessionListPending = true)),
            )
            assertFalse(canDragProjectSessions(loadingSection))

            // Offline host -> no drag.
            val offlineSection = supportedSection.copy(
                project = supportedSection.project!!.copy(
                    hostState = supportedSection.project!!.hostState.copy(linkVisual = HostLinkVisual.Offline),
                ),
            )
            assertFalse(canDragProjectSessions(offlineSection))
        } finally {
            host.stop()
        }
    }

    @Test fun botMainChatCannotBeDraggedAndNonMainReordersLocallyWithZeroRpcs() {
        val channel = FixtureChannel()
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 26 }),
            channel = channel, deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val bot = BotView(
                id = "b1",
                name = "Helper",
                defaultChatId = "main",
                chats = listOf(
                    BotChat(id = "main", sessionId = "s-main", createdAt = 1.0, updatedAt = 1.0),
                    BotChat(id = "a", sessionId = "s-a", createdAt = 2.0, updatedAt = 50.0),
                    BotChat(id = "b", sessionId = "s-b", createdAt = 3.0, updatedAt = 90.0),
                    BotChat(id = "c", sessionId = "s-c", createdAt = 4.0, updatedAt = 70.0),
                ),
            )
            val state = host.state.value.copy(bots = listOf(bot))
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val section = cardHomeRows(snapshot, listOf(HomeBotItem(host, state, bot)), emptyList()).bots.single()
            val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            val allKeys = list.plan.full
            assertEquals(4, allKeys.size)
            assertTrue(allKeys.first().endsWith("/main"))

            var saved: BotChatOrder? = null
            // Trying to move main chat is rejected.
            assertFalse(
                commitBotChatReorder(
                    section = section, list = list,
                    fromIndex = 0, toIndex = 1,
                    initialKeys = allKeys, finalKeys = listOf(allKeys[1], allKeys[0], allKeys[2], allKeys[3]),
                    currentOrder = null, onSaveOrder = { saved = it },
                ),
            )
            assertNull(saved)

            // Moving non-main chat 'a' up to 'b's place saves locally with zero host requests.
            val nonMain = allKeys.drop(1) // [b, c, a]
            channel.clearRecorded()
            assertTrue(
                commitBotChatReorder(
                    section = section, list = list,
                    fromIndex = 2, toIndex = 0,
                    initialKeys = nonMain, finalKeys = listOf(nonMain[2], nonMain[0], nonMain[1]),
                    currentOrder = null, onSaveOrder = { saved = it },
                ),
            )
            assertEquals(BotChatOrder(ids = listOf("main", "a", "b", "c"), newest = 4.0), saved)
            assertEquals(0, channel.recorded.size)

            // Feeding the saved order back into cardHomeRows keeps manual order regardless of newer activity.
            val reorderedSection = cardHomeRows(
                snapshot, listOf(HomeBotItem(host, state, bot)), emptyList(),
                botChatOrders = mapOf("${host.id}/${bot.id}" to saved!!),
            ).bots.single()
            assertTrue(reorderedSection.manualOrder)
            assertEquals(listOf("main", "a", "b", "c"), reorderedSection.rows.map { it.chat!!.id })
        } finally {
            host.stop()
        }
    }

    private data class Quad(
        val from: Int,
        val to: Int,
        val initial: List<String>,
        val final: List<String>,
    )
}
