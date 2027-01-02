package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.evaluateBotChatOrderAccountChange
import com.anzhiyu.yuyucode.android.app.pruneBotChatOrdersForHostMap
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragItemSlot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragLayoutSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.NoProject
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskFrom
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.stepHomeRowOrder
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CardHomeReorderTest {
    private fun session(
        id: String,
        updatedAt: Double,
        projectPath: String = "/p",
        status: SessionStatus = SessionStatus.READY,
    ) = SessionSummary(
        id = id, agentId = "claude", projectPath = projectPath, title = "Session $id",
        status = status, createdAt = updatedAt, updatedAt = updatedAt,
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

    @Test fun projectHeadingIsOnlyDraggableInCustomSort() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 27 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val p1 = Project(path = "/a", name = "A", movable = true, sessionSort = SessionSort.ACTIVITY)
            val p2 = Project(path = "/b", name = "B", movable = true, sessionSort = SessionSort.ACTIVITY)
            val state = host.state.value.copy(projects = listOf(p1, p2), loaded = true, sessionListPending = false)
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val section = cardHomeRows(snapshot, emptyList(), emptyList()).projects.first { it.project?.project?.path == "/a" }

            assertTrue(canDragProjectHeading(section, HomeProjectSort.CUSTOM, grouped = true, online = true, showComputerPlace = false, bucketSize = 2))
            assertTrue(canDragProjectHeading(section, HomeProjectSort.CUSTOM, grouped = false, online = false, showComputerPlace = false, bucketSize = 2))
            assertFalse(canDragProjectHeading(section, HomeProjectSort.RECENT, grouped = true, online = true, showComputerPlace = false, bucketSize = 2))
            assertFalse(canDragProjectHeading(section, HomeProjectSort.RECENT, grouped = false, online = true, showComputerPlace = false, bucketSize = 2))
            assertFalse(canDragProjectHeading(section, HomeProjectSort.NAME, grouped = true, online = true, showComputerPlace = false, bucketSize = 2))
            assertFalse(canDragProjectHeading(section, HomeProjectSort.NAME, grouped = false, online = true, showComputerPlace = false, bucketSize = 2))
            // Sessions inside that project remain draggable even in non-custom sessionSort.
            assertTrue(canDragProjectSessions(section))
        } finally {
            host.stop()
        }
    }

    @Test fun firstBotChatDragUsesExactOnScreenOrderWithoutResortingOthers() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 28 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val bot = BotView(
                id = "b1",
                name = "Helper",
                defaultChatId = "main",
                chats = listOf(
                    BotChat(id = "main", sessionId = "s-main", createdAt = 1.0, updatedAt = 1.0),
                    BotChat(id = "wait-old", sessionId = "s-wait", createdAt = 2.0, updatedAt = 10.0),
                    BotChat(id = "run-old", sessionId = "s-run", createdAt = 3.0, updatedAt = 20.0),
                    BotChat(id = "fresh-mid", sessionId = "s-fresh", createdAt = 4.0, updatedAt = 30.0, unread = true),
                    BotChat(id = "read-new", sessionId = "s-read-new", createdAt = 5.0, updatedAt = 100.0),
                    BotChat(id = "read-old", sessionId = "s-read-old", createdAt = 6.0, updatedAt = 5.0),
                ),
            )
            val sessions = listOf(
                session("s-main", 1.0),
                session("s-wait", 10.0, status = SessionStatus.AWAITING_PERMISSION).copy(permissionCount = 1),
                session("s-run", 20.0, status = SessionStatus.RUNNING),
                session("s-fresh", 30.0),
                session("s-read-new", 100.0),
                session("s-read-old", 5.0),
            )
            val state = host.state.value.copy(bots = listOf(bot), sessions = sessions)
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val waitSession = sessions[1]
            val waitEntry = WaitingRequestEntry(
                id = "req-wait",
                needItem = NeedItem(host, state, null, NeedItem.Kind.Session(waitSession), null, 10.0),
                askedAt = 10.0,
            )
            val botItem = HomeBotItem(host, state, bot)
            val section = cardHomeRows(snapshot, listOf(botItem), listOf(waitEntry)).bots.single()
            val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())

            // Full on-screen order puts WAIT > RUN > NEW > READ (NOT pure updatedAt order!).
            val beforeScreenIds = list.allKeys.map { list.byKey.getValue(it).chat!!.id }
            assertEquals(listOf("main", "wait-old", "run-old", "fresh-mid", "read-new", "read-old"), beforeScreenIds)

            // Drag read-new (nonMain index 3) up to run-old's slot (nonMain index 1):
            // only read-new moves; every other chat keeps its exact prior on-screen position.
            val nonMain = list.plan.full.drop(1) // [wait-old, run-old, fresh-mid, read-new]
            val afterKeys = listOf(nonMain[0], nonMain[3], nonMain[1], nonMain[2])
            var saved: BotChatOrder? = null
            assertTrue(
                commitBotChatReorder(
                    section = section, list = list,
                    fromIndex = 3, toIndex = 1,
                    initialKeys = nonMain, finalKeys = afterKeys,
                    currentOrder = null, onSaveOrder = { saved = it },
                ),
            )
            assertEquals(
                listOf("main", "wait-old", "read-new", "run-old", "fresh-mid", "read-old"),
                saved?.ids,
            )

            // Feeding the saved order back renders the exact same order without re-sorting others.
            val afterSection = cardHomeRows(
                snapshot, listOf(botItem), listOf(waitEntry),
                botChatOrders = mapOf(botItem.key to saved!!),
            ).bots.single()
            val afterList = afterSection.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            assertEquals(
                listOf("main", "wait-old", "read-new", "run-old", "fresh-mid", "read-old"),
                afterList.allKeys.map { afterList.byKey.getValue(it).chat!!.id },
            )
        } finally {
            host.stop()
        }
    }

    @Test fun accessibilityStepMovesSessionAndTrailingWorkflowsAsOneBlock() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 29 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val project = Project(path = "/p", name = "Project", sessionSort = SessionSort.ACTIVITY)
            val sessions = listOf(
                session("a", 300.0),
                session("b", 200.0),
                session("c", 100.0),
            )
            val tasks = listOf(
                TaskSummary(
                    id = "run-a", projectPath = "/p", title = "Run A",
                    workflowId = "wf", workflowName = "WF",
                    status = TaskStatus.RUNNING, running = true,
                    updatedAt = 250.0, from = TaskFrom("a"),
                ),
                TaskSummary(
                    id = "run-b", projectPath = "/p", title = "Run B",
                    workflowId = "wf", workflowName = "WF",
                    status = TaskStatus.RUNNING, running = true,
                    updatedAt = 150.0, from = TaskFrom("b"),
                ),
            )
            val state = host.state.value.copy(projects = listOf(project), sessions = sessions, tasks = tasks, loaded = true)
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val section = cardHomeRows(snapshot, emptyList(), emptyList()).projects.single()
            val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            val visible = list.plan.full
            val followsByKey = projectFollowsByKey(section)
            assertEquals(listOf("a", "run-a", "b", "run-b", "c"), visible.map { list.byKey.getValue(it).itemId })

            // Move session 'a' down -> skips its own workflow and 'b'+'run-b' block.
            val keyA = visible[0]
            val afterDown = checkNotNull(stepHomeRowOrder(visible, followsByKey, keyA, 1))
            val dropDown = computeProjectSessionDropOrder(
                section, list, fromIndex = 0, toIndex = afterDown.indexOf(keyA),
                initialKeys = visible, finalKeys = afterDown,
            )
            assertEquals(listOf("b", "run-b", "a", "run-a", "c"), dropDown)

            // Move session 'b' up -> jumps past 'a'+'run-a' block to index 0 without turning into a no-op.
            val keyB = visible[2]
            val afterUp = checkNotNull(stepHomeRowOrder(visible, followsByKey, keyB, -1))
            val dropUp = computeProjectSessionDropOrder(
                section, list, fromIndex = 2, toIndex = afterUp.indexOf(keyB),
                initialKeys = visible, finalKeys = afterUp,
            )
            assertEquals(listOf("b", "run-b", "a", "run-a", "c"), dropUp)

            // Two+ workflows under the same session: every workflow's Move up and Move down produces a new order.
            val multiSessions = listOf(
                session("x", 400.0, status = SessionStatus.RUNNING),
                session("a", 300.0),
                session("b", 100.0),
            )
            val multiTasks = listOf(
                TaskSummary(
                    id = "run-1", projectPath = "/p", title = "Run 1", workflowId = "wf", workflowName = "WF",
                    status = TaskStatus.RUNNING, running = true, updatedAt = 290.0, from = TaskFrom("a"),
                ),
                TaskSummary(
                    id = "run-2", projectPath = "/p", title = "Run 2", workflowId = "wf", workflowName = "WF",
                    status = TaskStatus.RUNNING, running = true, updatedAt = 280.0, from = TaskFrom("a"),
                ),
                TaskSummary(
                    id = "run-3", projectPath = "/p", title = "Run 3", workflowId = "wf", workflowName = "WF",
                    status = TaskStatus.RUNNING, running = true, updatedAt = 270.0, from = TaskFrom("a"),
                ),
            )
            val multiState = host.state.value.copy(projects = listOf(project), sessions = multiSessions, tasks = multiTasks, loaded = true)
            val multiSnap = HomeProjectsSnapshot.build(
                listOf(host to multiState), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val multiSection = cardHomeRows(multiSnap, emptyList(), emptyList()).projects.single()
            val multiList = multiSection.plan(HomeListLimits(max = 10, short = 1), emptyMap())
            val multiVisible = multiList.plan.full
            val multiFollows = projectFollowsByKey(multiSection)
            assertEquals(listOf("x", "a", "run-1", "run-2", "run-3", "b"), multiVisible.map { multiList.byKey.getValue(it).itemId })
            for (wfIndex in 2..4) {
                val wfKey = multiVisible[wfIndex]
                val upKeys = checkNotNull(stepHomeRowOrder(multiVisible, multiFollows, wfKey, -1))
                val upOrder = computeProjectSessionDropOrder(
                    multiSection, multiList, fromIndex = wfIndex, toIndex = upKeys.indexOf(wfKey),
                    initialKeys = multiVisible, finalKeys = upKeys,
                )
                assertNotNull(upOrder, "Move up for ${multiVisible[wfIndex]} must produce a new order")

                val downKeys = checkNotNull(stepHomeRowOrder(multiVisible, multiFollows, wfKey, 1))
                val downOrder = computeProjectSessionDropOrder(
                    multiSection, multiList, fromIndex = wfIndex, toIndex = downKeys.indexOf(wfKey),
                    initialKeys = multiVisible, finalKeys = downKeys,
                )
                assertNotNull(downOrder, "Move down for ${multiVisible[wfIndex]} must produce a new order")
            }
        } finally {
            host.stop()
        }
    }

    @Test fun midDragArchivedNeighborAboveWalksUpwardForProjectSessionsAndBotChats() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 30 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            // 1. Project sessions: user drags s4 between s2 and s3 -> finalKeys=[s1, s2, s4, s3],
            //    while s2 is archived mid-drag so live list only contains [s1, s3, s4].
            val project = Project(
                path = "/p", name = "Project",
                sessionSort = SessionSort.CUSTOM,
                sessionOrder = listOf("s1", "s2", "s3", "s4"),
            )
            val beforeSessions = listOf(session("s1", 40.0), session("s2", 30.0), session("s3", 20.0), session("s4", 10.0))
            val beforeState = host.state.value.copy(projects = listOf(project), sessions = beforeSessions, loaded = true)
            val beforeSnap = HomeProjectsSnapshot.build(
                listOf(host to beforeState), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val beforeList = cardHomeRows(beforeSnap, emptyList(), emptyList()).projects.single()
                .plan(HomeListLimits(max = 5, short = 1), emptyMap())
            val initialKeys = beforeList.plan.full // [s1, s2, s3, s4]
            val finalKeys = listOf(initialKeys[0], initialKeys[1], initialKeys[3], initialKeys[2]) // [s1, s2, s4, s3]

            // Now s2 is archived mid-drag -> live section/list only has [s1, s3, s4].
            val liveState = host.state.value.copy(
                projects = listOf(project.copy(sessionOrder = listOf("s1", "s3", "s4"))),
                sessions = listOf(session("s1", 40.0), session("s3", 20.0), session("s4", 10.0)),
                loaded = true,
            )
            val liveSnap = HomeProjectsSnapshot.build(
                listOf(host to liveState), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val liveSection = cardHomeRows(liveSnap, emptyList(), emptyList()).projects.single()
            val liveList = liveSection.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            val nextOrder = computeProjectSessionDropOrder(
                section = liveSection, list = liveList,
                fromIndex = 3, toIndex = 2,
                initialKeys = initialKeys, finalKeys = finalKeys,
            )
            assertEquals(listOf("s1", "s4", "s3"), nextOrder)

            // 2. Bot chats: user drags d between b and c -> finalKeys=[a, b, d, c], while b is archived mid-drag.
            val botBefore = BotView(
                id = "b1", name = "Helper", defaultChatId = "main",
                chats = listOf(
                    BotChat(id = "main", sessionId = "s0", createdAt = 1.0, updatedAt = 1.0),
                    BotChat(id = "a", sessionId = "sa", createdAt = 2.0, updatedAt = 40.0),
                    BotChat(id = "b", sessionId = "sb", createdAt = 3.0, updatedAt = 30.0),
                    BotChat(id = "c", sessionId = "sc", createdAt = 4.0, updatedAt = 20.0),
                    BotChat(id = "d", sessionId = "sd", createdAt = 5.0, updatedAt = 10.0),
                ),
            )
            val botStateBefore = host.state.value.copy(bots = listOf(botBefore))
            val botSnapBefore = HomeProjectsSnapshot.build(
                listOf(host to botStateBefore), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val botInitNonMain = cardHomeRows(botSnapBefore, listOf(HomeBotItem(host, botStateBefore, botBefore)), emptyList())
                .bots.single().plan(HomeListLimits(max = 5, short = 1), emptyMap()).plan.full.drop(1)
            // Drag d (idx 3) to idx 2 -> [a, b, d, c]
            val botFinalNonMain = listOf(botInitNonMain[0], botInitNonMain[1], botInitNonMain[3], botInitNonMain[2])

            val botLive = botBefore.copy(chats = botBefore.chats.orEmpty().filterNot { it.id == "b" })
            val botStateLive = host.state.value.copy(bots = listOf(botLive))
            val botSnapLive = HomeProjectsSnapshot.build(
                listOf(host to botStateLive), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val botLiveSection = cardHomeRows(botSnapLive, listOf(HomeBotItem(host, botStateLive, botLive)), emptyList()).bots.single()
            val botLiveList = botLiveSection.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            var savedBotOrder: BotChatOrder? = null
            assertTrue(
                commitBotChatReorder(
                    section = botLiveSection, list = botLiveList,
                    fromIndex = 3, toIndex = 2,
                    initialKeys = botInitNonMain, finalKeys = botFinalNonMain,
                    currentOrder = null, onSaveOrder = { savedBotOrder = it },
                ),
            )
            assertEquals(listOf("main", "a", "d", "c"), savedBotOrder?.ids)
        } finally {
            host.stop()
        }
    }

    @Test fun pruneBotChatOrdersForHostMapRunsOnSyncAndPreservesInstanceWhenUnchanged() {
        val orders = mapOf(
            "h1/b1" to BotChatOrder(listOf("main", "c1"), 10.0),
            "h1/b2" to BotChatOrder(listOf("main", "c2"), 20.0),
            "h2/b1" to BotChatOrder(listOf("main", "c3"), 30.0),
        )
        // When all bots on h1 are still valid, returns the exact same map instance (no state churn).
        assertSame(orders, pruneBotChatOrdersForHostMap(orders, "h1", setOf("b1", "b2", "b3")))
        // When b2 disappeared from h1's synced Bot list, only h1/b2 is removed; h2/b1 stays intact.
        val pruned = pruneBotChatOrdersForHostMap(orders, "h1", setOf("b1"))
        assertEquals(setOf("h1/b1", "h2/b1"), pruned.keys)
    }

    @Test fun botChatOrderAccountPolicyKeepsOrdersOnSignInAndColdStartAndClearsOnlyOnAccountSwitch() {
        val alice = AccountStatus.SignedIn(
            SignedInAccount(AccountProfile(id = "alice", email = "a@test", name = "Alice"), subscription = "none"),
        )
        val bob = AccountStatus.SignedIn(
            SignedInAccount(AccountProfile(id = "bob", email = "b@test", name = "Bob"), subscription = "none"),
        )

        // Anonymous -> signed in as Alice: keeps orders and adopts Alice as owner.
        val firstSignIn = evaluateBotChatOrderAccountChange(ownerAccountId = null, nextStatus = alice)
        assertFalse(firstSignIn.clearOrders)
        assertEquals("alice", firstSignIn.nextOwnerAccountId)

        // Cold start while login info is not read yet (SignedOut / SigningIn): keeps orders & owner.
        val coldUnread = evaluateBotChatOrderAccountChange(ownerAccountId = "alice", nextStatus = AccountStatus.PlainSignedOut)
        assertFalse(coldUnread.clearOrders)
        assertEquals("alice", coldUnread.nextOwnerAccountId)
        val midSignIn = evaluateBotChatOrderAccountChange(ownerAccountId = "alice", nextStatus = AccountStatus.SigningIn)
        assertFalse(midSignIn.clearOrders)
        assertEquals("alice", midSignIn.nextOwnerAccountId)

        // Re-reading / re-signing-in as the same account Alice: keeps orders.
        val sameAccount = evaluateBotChatOrderAccountChange(ownerAccountId = "alice", nextStatus = alice)
        assertFalse(sameAccount.clearOrders)
        assertEquals("alice", sameAccount.nextOwnerAccountId)

        // Explicit sign-out keeps orders; signing back into Alice keeps orders, while signing into Bob clears them.
        val signedOut = evaluateBotChatOrderAccountChange(
            ownerAccountId = "alice",
            nextStatus = AccountStatus.SignedOut(reason = SignedOutReason.ACCOUNT_PAGE),
        )
        assertFalse(signedOut.clearOrders)
        assertEquals("alice", signedOut.nextOwnerAccountId)
        val backToAlice = evaluateBotChatOrderAccountChange(ownerAccountId = signedOut.nextOwnerAccountId, nextStatus = alice)
        assertFalse(backToAlice.clearOrders)
        assertEquals("alice", backToAlice.nextOwnerAccountId)
        val switchToBob = evaluateBotChatOrderAccountChange(ownerAccountId = signedOut.nextOwnerAccountId, nextStatus = bob)
        assertTrue(switchToBob.clearOrders)
        assertEquals("bob", switchToBob.nextOwnerAccountId)
    }

    @Test fun homeLazyItemsLayoutComputesCollapsedAndExpandedIndicesForScrollAnchoring() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 31 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val state = host.state.value.copy(
                projects = listOf(Project(path = "/a", name = "A"), Project(path = "/b", name = "B")),
                sessions = listOf(
                    session("s1", 30.0, "/a"),
                    session("s2", 20.0, "/a"),
                    session("s3", 10.0, "/a"),
                ),
                loaded = true,
            )
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val sections = cardHomeRows(snapshot, emptyList(), emptyList()).projects
            val lists = sections.associate { it.key to it.plan(HomeListLimits(max = 5, short = 1), emptyMap()) }
            val groupKey = "host:${host.id}"
            val orders = mapOf(groupKey to CardSectionsOrder(sections, mapOf("projects" to sections.map { it.key })))

            val collapsed = computeHomeLazyItemsLayout(
                grouped = true,
                groups = snapshot.groups,
                sectionOrders = orders,
                folds = emptyMap(),
                expandedMap = emptyMap(),
                lists = lists,
                showAll = emptyMap(),
                recordSince = 0L,
                pinnedKeys = emptyList(),
                shareHostIds = emptyList(),
                showBots = false,
                nowMs = 1_000L,
                collapsed = true,
            )
            // Collapsed: 0=notices, 1=host stickyHeader, 2=/a, 3=/b.
            assertEquals(2, collapsed.indexByKey[sections[0].key])
            assertEquals(3, collapsed.indexByKey[sections[1].key])

            val expanded = computeHomeLazyItemsLayout(
                grouped = true,
                groups = snapshot.groups,
                sectionOrders = orders,
                folds = emptyMap(),
                expandedMap = mapOf(sections[0].key to true),
                lists = lists,
                showAll = emptyMap(),
                recordSince = 0L,
                pinnedKeys = emptyList(),
                shareHostIds = emptyList(),
                showBots = false,
                nowMs = 1_000L,
                collapsed = false,
            )
            // Expanded: 0=notices, 1=host stickyHeader, 2=/a, 3..5=s1..s3, 6=tail(/a shorten), 7=/b.
            assertEquals(2, expanded.indexByKey[sections[0].key])
            assertEquals(7, expanded.indexByKey[sections[1].key])
        } finally {
            host.stop()
        }
    }

    @Test fun resolveDisplayHomeRowsKeepsBotMainChatFirstAndRetainsBumpedDraggedRow() {
        val layout = VerticalDragLayoutSnapshot(
            visibleItems = listOf("A", "B", "C", "D").mapIndexed { i, k ->
                VerticalDragItemSlot(key = k, index = i + 1, offset = (i + 1) * 80, size = 80)
            },
            viewportStartOffset = 0,
            viewportEndOffset = 800,
        )
        val reorder = VerticalDragReorderState({ layout }, {}, {}, {})
        reorder.startDrag("rows:bot", "B", listOf("A", "B", "C", "D")) { _, _, _, _ -> }
        reorder.onDragDelta(-85f, 68f)
        assertEquals(listOf("B", "A", "C", "D"), reorder.workingOrder)

        // Main chat stays at index 0 while non-main rows follow live drag order.
        val botDrawn = resolveDisplayHomeRows(
            baseRows = listOf("main", "A", "B", "C", "D"),
            existingKeys = setOf("main", "A", "B", "C", "D"),
            mainChatKey = "main",
            rowGroupKey = "rows:bot",
            reorder = reorder,
        )
        assertEquals(listOf("main", "B", "A", "C", "D"), botDrawn)

        // If the dragged row is bumped out of top-N by a newly active row, it stays mounted while dragging.
        val retained = resolveDisplayHomeRows(
            baseRows = listOf("main", "E", "A", "C", "D"),
            existingKeys = setOf("main", "A", "B", "C", "D", "E"),
            mainChatKey = "main",
            rowGroupKey = "rows:bot",
            reorder = reorder,
        )
        assertEquals(listOf("main", "B", "A", "C", "D", "E"), retained)

        // If the dragged row was genuinely deleted (absent from existingKeys), it is not fabricated.
        val deleted = resolveDisplayHomeRows(
            baseRows = listOf("main", "E", "A", "C", "D"),
            existingKeys = setOf("main", "A", "C", "D", "E"),
            mainChatKey = "main",
            rowGroupKey = "rows:bot",
            reorder = reorder,
        )
        assertEquals(listOf("main", "A", "C", "D", "E"), deleted)
        reorder.endDrag(cancelled = true)
    }

    @Test fun savePinnedProjectOrderUpdatesOptimisticallyAndRollsBackOnFailure() = runTest {
        val channel = FixtureChannel()
            .handle("projects.list") { YuyuJson.encodeToJsonElement(emptyList<Project>()) }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(emptyList<SessionSummary>()) }
            .respondOk("projects.setPinnedOrder")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 33 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            channel.clearRecorded()

            val ok = host.savePinnedProjectOrder(listOf("/b", "/a"))
            runCurrent()
            assertTrue(ok.isSuccess)
            assertEquals(listOf("/b", "/a"), host.state.value.noProject?.pinnedProjectOrder)
            assertEquals(1, channel.recorded.count { it.method == "projects.setPinnedOrder" })
            assertEquals(0, channel.recorded.count { it.method == "projects.list" })

            // Failure rolls back to the prior order.
            channel.fail("projects.setPinnedOrder", "internal", "Denied")
            val failed = host.savePinnedProjectOrder(listOf("/a", "/b"))
            runCurrent()
            assertTrue(failed.isFailure)
            assertEquals(listOf("/b", "/a"), host.state.value.noProject?.pinnedProjectOrder)
        } finally {
            host.stop()
        }
    }

    @Test fun lateFailureDoesNotOverwriteNewerOrderForPinnedProjectsBotsAndSessions() = runTest {
        var hostProjects = listOf(
            Project(path = "/p", name = "Project", sessionSort = SessionSort.CUSTOM, sessionOrder = listOf("s1", "s2", "s3")),
        )
        var hostNoProject = NoProject(
            pinnedProjectOrder = listOf("/a", "/b", "/c"),
            pinnedBotOrder = listOf("b1", "b2", "b3"),
        )
        var refreshGate: CompletableDeferred<Unit>? = null
        val firstPinnedProjectGate = CompletableDeferred<Unit>()
        val firstPinnedBotGate = CompletableDeferred<Unit>()
        val firstSessionSortGate = CompletableDeferred<Unit>()
        var pinnedProjectCalls = 0
        var pinnedBotCalls = 0
        var sessionSortCalls = 0

        val channel = FixtureChannel()
            .handle("projects.list") {
                refreshGate?.await()
                YuyuJson.encodeToJsonElement(hostProjects)
            }
            .handle("projects.noProject") {
                refreshGate?.await()
                YuyuJson.encodeToJsonElement(hostNoProject)
            }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(emptyList<SessionSummary>()) }
            .handle("projects.setPinnedOrder") {
                val n = ++pinnedProjectCalls
                if (n == 1) {
                    firstPinnedProjectGate.await()
                    throw HostRpcException("internal", "First failed late")
                }
                hostNoProject = hostNoProject.copy(pinnedProjectOrder = listOf("/c", "/a", "/b"))
                JsonPrimitive(true)
            }
            .handle("projects.setPinnedBotOrder") {
                val n = ++pinnedBotCalls
                if (n == 1) {
                    firstPinnedBotGate.await()
                    throw HostRpcException("internal", "First failed late")
                }
                hostNoProject = hostNoProject.copy(pinnedBotOrder = listOf("b3", "b1", "b2"))
                JsonPrimitive(true)
            }
            .handle("projects.setSessionSort") {
                val n = ++sessionSortCalls
                if (n == 1) {
                    firstSessionSortGate.await()
                    throw HostRpcException("internal", "First failed late")
                }
                hostProjects = listOf(hostProjects.single().copy(sessionOrder = listOf("s3", "s1", "s2")))
                JsonPrimitive(true)
            }

        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 34 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            channel.clearRecorded()

            // 1. Pinned project order: drag 1 hangs, drag 2 succeeds, drag 1 fails late ->
            // even BEFORE refreshAll() returns, local state must keep drag 2 (never roll back to drag 0).
            val p1 = async { host.savePinnedProjectOrder(listOf("/b", "/a", "/c")) }
            runCurrent()
            val p2 = async { host.savePinnedProjectOrder(listOf("/c", "/a", "/b")) }
            runCurrent()
            assertTrue(p2.await().isSuccess)
            refreshGate = CompletableDeferred()
            firstPinnedProjectGate.complete(Unit)
            runCurrent()
            assertTrue(p1.await().isFailure)
            assertEquals(listOf("/c", "/a", "/b"), host.state.value.noProject?.pinnedProjectOrder)
            refreshGate!!.complete(Unit)
            refreshGate = null
            runCurrent()
            assertTrue(channel.recorded.any { it.method == "projects.noProject" })

            // 2. Pinned Bot order: drag 1 hangs, drag 2 succeeds, drag 1 fails late -> keeps drag 2 immediately.
            channel.clearRecorded()
            val b1 = async { host.savePinnedBotOrder(listOf("b2", "b1", "b3")) }
            runCurrent()
            val b2 = async { host.savePinnedBotOrder(listOf("b3", "b1", "b2")) }
            runCurrent()
            assertTrue(b2.await().isSuccess)
            refreshGate = CompletableDeferred()
            firstPinnedBotGate.complete(Unit)
            runCurrent()
            assertTrue(b1.await().isFailure)
            assertEquals(listOf("b3", "b1", "b2"), host.state.value.noProject?.pinnedBotOrder)
            refreshGate!!.complete(Unit)
            refreshGate = null
            runCurrent()
            assertTrue(channel.recorded.any { it.method == "projects.noProject" })

            // 3. Session order: drag 1 hangs, drag 2 succeeds, drag 1 fails late -> keeps drag 2 immediately.
            channel.clearRecorded()
            val s1 = async { host.saveSessionSortOrder("/p", SessionSort.CUSTOM, listOf("s2", "s1", "s3")) }
            runCurrent()
            val s2 = async { host.saveSessionSortOrder("/p", SessionSort.CUSTOM, listOf("s3", "s1", "s2")) }
            runCurrent()
            assertTrue(s2.await().isSuccess)
            refreshGate = CompletableDeferred()
            firstSessionSortGate.complete(Unit)
            runCurrent()
            assertTrue(s1.await().isFailure)
            assertEquals(listOf("s3", "s1", "s2"), host.state.value.projects.single().sessionOrder)
            refreshGate!!.complete(Unit)
            refreshGate = null
            runCurrent()
            assertTrue(channel.recorded.any { it.method == "projects.list" })

            // 4. Both consecutive drags fail -> refreshAll reconciles back to the computer's true order.
            val bothFailGate1 = CompletableDeferred<Unit>()
            val bothFailGate2 = CompletableDeferred<Unit>()
            var bothCalls = 0
            channel.handle("projects.setPinnedOrder") {
                if (++bothCalls == 1) bothFailGate1.await() else bothFailGate2.await()
                throw HostRpcException("internal", "Denied")
            }
            val d1 = async { host.savePinnedProjectOrder(listOf("/a", "/c", "/b")) }
            runCurrent()
            val d2 = async { host.savePinnedProjectOrder(listOf("/b", "/c", "/a")) }
            runCurrent()
            bothFailGate1.complete(Unit)
            bothFailGate2.complete(Unit)
            runCurrent()
            assertTrue(d1.await().isFailure)
            assertTrue(d2.await().isFailure)
            assertEquals(listOf("/c", "/a", "/b"), host.state.value.noProject?.pinnedProjectOrder)
        } finally {
            host.stop()
        }
    }

    @Test fun remotePushBeforeFailureIsPreservedForPinnedProjectsBotsAndSessions() = runTest {
        var hostProjects = listOf(
            Project(path = "/p", name = "Project", sessionSort = SessionSort.CUSTOM, sessionOrder = listOf("s1", "s2", "s3")),
        )
        var hostNoProject = NoProject(
            pinnedProjectOrder = listOf("/a", "/b", "/c"),
            pinnedBotOrder = listOf("b1", "b2", "b3"),
        )
        var refreshGate: CompletableDeferred<Unit>? = null
        val projectFailGate = CompletableDeferred<Unit>()
        val botFailGate = CompletableDeferred<Unit>()
        val sessionFailGate = CompletableDeferred<Unit>()

        val channel = FixtureChannel()
            .handle("projects.list") {
                refreshGate?.await()
                YuyuJson.encodeToJsonElement(hostProjects)
            }
            .handle("projects.noProject") {
                refreshGate?.await()
                YuyuJson.encodeToJsonElement(hostNoProject)
            }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(emptyList<SessionSummary>()) }
            .handle("projects.setPinnedOrder") {
                projectFailGate.await()
                throw HostRpcException("internal", "Denied")
            }
            .handle("projects.setPinnedBotOrder") {
                botFailGate.await()
                throw HostRpcException("internal", "Denied")
            }
            .handle("projects.setSessionSort") {
                sessionFailGate.await()
                throw HostRpcException("internal", "Denied")
            }

        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 35 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()

            // Start all three local drags, then receive an authoritative remote push R from the host.
            val pDrag = async { host.savePinnedProjectOrder(listOf("/b", "/a", "/c")) }
            val bDrag = async { host.savePinnedBotOrder(listOf("b2", "b1", "b3")) }
            val sDrag = async { host.saveSessionSortOrder("/p", SessionSort.CUSTOM, listOf("s2", "s1", "s3")) }
            runCurrent()

            hostProjects = listOf(hostProjects.single().copy(sessionOrder = listOf("s3", "s2", "s1")))
            hostNoProject = NoProject(
                pinnedProjectOrder = listOf("/c", "/b", "/a"),
                pinnedBotOrder = listOf("b3", "b2", "b1"),
            )
            channel.emitEvent(
                "projects.changed",
                buildJsonObject {
                    put("projects", YuyuJson.encodeToJsonElement(hostProjects))
                    put("noProject", YuyuJson.encodeToJsonElement(hostNoProject))
                },
            )
            runCurrent()

            // Hold refreshAll so we verify local rollback guard itself preserves remote order R immediately.
            refreshGate = CompletableDeferred()
            projectFailGate.complete(Unit)
            botFailGate.complete(Unit)
            sessionFailGate.complete(Unit)
            runCurrent()

            assertTrue(pDrag.await().isFailure)
            assertTrue(bDrag.await().isFailure)
            assertTrue(sDrag.await().isFailure)
            assertEquals(listOf("/c", "/b", "/a"), host.state.value.noProject?.pinnedProjectOrder)
            assertEquals(listOf("b3", "b2", "b1"), host.state.value.noProject?.pinnedBotOrder)
            assertEquals(listOf("s3", "s2", "s1"), host.state.value.projects.single().sessionOrder)

            refreshGate!!.complete(Unit)
            refreshGate = null
            runCurrent()
            assertEquals(listOf("/c", "/b", "/a"), host.state.value.noProject?.pinnedProjectOrder)
            assertEquals(listOf("b3", "b2", "b1"), host.state.value.noProject?.pinnedBotOrder)
            assertEquals(listOf("s3", "s2", "s1"), host.state.value.projects.single().sessionOrder)
        } finally {
            host.stop()
        }
    }
}
