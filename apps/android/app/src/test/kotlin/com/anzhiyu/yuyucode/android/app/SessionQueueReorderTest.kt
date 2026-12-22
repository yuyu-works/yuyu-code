package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.composer.formatQueueMovedAnnouncement
import com.anzhiyu.yuyucode.android.ui.composer.queueDragHandleLabel
import com.anzhiyu.yuyucode.android.ui.composer.queueReorderActionLabel
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.QueueMoveOutcome
import com.anzhiyu.yuyucode.kit.model.QueueReorderAction
import com.anzhiyu.yuyucode.kit.model.QueuedPrompt
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.planQueueAction
import com.anzhiyu.yuyucode.kit.model.planQueueMoveById
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.QUEUE_REORDER_FEATURE

class SessionQueueReorderTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    private fun prompt(id: String, text: String): QueuedPrompt = QueuedPrompt(
        id = id,
        content = listOf(UserContent.Text(text)),
        at = 1_000.0,
    )

    private fun snapshotJson(
        sessionId: String,
        seq: Int,
        queue: List<QueuedPrompt>,
        queuePaused: Boolean = false,
        status: SessionStatus = SessionStatus.RUNNING,
    ): JsonObject {
        val view = SessionView(
            id = sessionId,
            agentId = "claude-code",
            projectPath = "/work/demo",
            status = status,
            title = "Queue session",
            queue = queue,
            queuePaused = queuePaused,
        )
        return buildJsonObject {
            put("session", YuyuJson.encodeToJsonElement(view))
            put("entries", buildJsonArray {})
            put("seq", seq)
        }
    }

    private fun sampleHost(
        channel: FixtureChannel,
        toasts: MutableList<String> = mutableListOf(),
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = "WorkPC",
            publicKey = ByteArray(32) { 9 },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
        onToast = { toasts += it },
    )

    private fun sessionUpdatePatchEvent(
        sessionId: String,
        seq: Int,
        changes: JsonObject,
    ): JsonObject = buildJsonObject {
        put(
            "batch",
            buildJsonObject {
                put("sessionId", sessionId)
                put("first", seq)
                put("seq", seq)
                put(
                    "patches",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("op", "session.update")
                                put("changes", changes)
                            },
                        )
                    },
                )
            },
        )
    }

    @Test
    fun `optimistic reorder updates immediately and adopts host-pushed queue order`() = runBlocking {
        val q1 = prompt("q1", "First")
        val q2 = prompt("q2", "Second")
        val q3 = prompt("q3", "Third")
        val moveGate = CompletableDeferred<JsonObject>()
        val toasts = mutableListOf<String>()

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-q", seq = 1, queue = listOf(q1, q2, q3)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") { moveGate.await() }

        val host = sampleHost(channel, toasts)
        try {
            val session = host.sessionModel("s-q")
            session.open()
            assertEquals(listOf("q1", "q2", "q3"), session.state.value.queuedPrompts.map { it.id })

            val plan = planQueueAction(
                prompts = session.state.value.queuedPrompts,
                itemId = "q3",
                action = QueueReorderAction.MOVE_TO_FRONT,
                supportsQueueReorder = host.state.value.supportsQueueReorder,
            )
            assertNotNull(plan)
            session.moveQueuedPrompt(plan!!)

            // Optimistic order takes effect before RPC returns.
            assertEquals(listOf("q3", "q1", "q2"), session.state.value.queuedPrompts.map { it.id })

            val moveReq = channel.recorded.last { it.method == "sessions.moveQueued" }
            assertEquals(JsonPrimitive("s-q"), moveReq.params["sessionId"])
            assertEquals(JsonPrimitive("q3"), moveReq.params["itemId"])
            assertEquals(JsonPrimitive("q1"), moveReq.params["beforeItemId"])

            // Unrelated patch keeps optimistic order until the host pushes a queue change.
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-q",
                    seq = 2,
                    changes = buildJsonObject { put("title", "Updated title") },
                ),
            )
            assertEquals(listOf("q3", "q1", "q2"), session.state.value.queuedPrompts.map { it.id })

            // Host pushes authoritative queue before returning moved=true (matches host PR #574).
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-q",
                    seq = 3,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(q3, q2)))
                    },
                ),
            )
            moveGate.complete(buildJsonObject { put("moved", true) })
            assertEquals(listOf("q3", "q2"), session.state.value.queuedPrompts.map { it.id })
            assertTrue(toasts.isEmpty())
        } finally {
            host.stop()
        }
    }

    @Test
    fun `clearing optimistic order after move prevents stale order from resurrecting when queue returns to prior order`() = runBlocking {
        val q1 = prompt("q1", "First")
        val q2 = prompt("q2", "Second")
        val q3 = prompt("q3", "Third")

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-resurrect", seq = 1, queue = listOf(q1, q2, q3)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") {
                buildJsonObject { put("moved", true) }
            }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-resurrect")
            session.open()

            val plan = planQueueAction(
                prompts = session.state.value.queuedPrompts,
                itemId = "q3",
                action = QueueReorderAction.MOVE_TO_FRONT,
                supportsQueueReorder = true,
            )!!
            session.moveQueuedPrompt(plan)

            // Even if the host later pushes the new order and then reverts back to [q1, q2, q3],
            // the old optimistic [q3, q1, q2] override has been cleared and never resurrects.
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-resurrect",
                    seq = 2,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(q3, q1, q2)))
                    },
                ),
            )
            assertEquals(listOf("q3", "q1", "q2"), session.state.value.queuedPrompts.map { it.id })

            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-resurrect",
                    seq = 3,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(q1, q2, q3)))
                    },
                ),
            )
            assertEquals(listOf("q1", "q2", "q3"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)

            // Also verify coalesced patches that round-trip back to [q1, q2, q3] clear an in-flight optimistic order.
            val pendingMove = CompletableDeferred<JsonObject>()
            channel.handle("sessions.moveQueued") { pendingMove.await() }
            val secondPlan = planQueueAction(
                prompts = session.state.value.queuedPrompts,
                itemId = "q2",
                action = QueueReorderAction.MOVE_TO_FRONT,
                supportsQueueReorder = true,
            )!!
            session.moveQueuedPrompt(secondPlan)
            assertEquals(listOf("q2", "q1", "q3"), session.state.value.queuedPrompts.map { it.id })

            // Host emits a queue patch whose final order matches baseHostIds [q1, q2, q3].
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-resurrect",
                    seq = 4,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(q1, q2, q3)))
                    },
                ),
            )
            assertEquals(listOf("q1", "q2", "q3"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)
            pendingMove.complete(buildJsonObject { put("moved", true) })
            assertEquals(listOf("q1", "q2", "q3"), session.state.value.queuedPrompts.map { it.id })
        } finally {
            host.stop()
        }
    }

    @Test
    fun `moved false settles back to host queue without showing an error`() = runBlocking {
        val q1 = prompt("q1", "First")
        val q2 = prompt("q2", "Second")
        val toasts = mutableListOf<String>()

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-noop", seq = 1, queue = listOf(q1, q2)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") { buildJsonObject { put("moved", false) } }

        val host = sampleHost(channel, toasts)
        try {
            val session = host.sessionModel("s-noop")
            session.open()

            val plan = planQueueMoveById(
                prompts = session.state.value.queuedPrompts,
                itemId = "q1",
                toIndex = 1,
                supportsQueueReorder = host.state.value.supportsQueueReorder,
            )!!
            assertEquals(null, plan.beforeItemId)
            session.moveQueuedPrompt(plan)

        // With Unconfined dispatcher, moved=false settles back to host queue silently.
        assertEquals(listOf("q1", "q2"), session.state.value.queuedPrompts.map { it.id })
        assertTrue(toasts.isEmpty())
        assertEquals(null, host.state.value.actionError)
        val moveReq = channel.recorded.last { it.method == "sessions.moveQueued" }
        assertEquals(JsonNull, moveReq.params["beforeItemId"])
        } finally {
            host.stop()
        }
    }

    @Test
    fun `transport failure rolls back optimistic order and surfaces an action error`() = runBlocking {
        val q1 = prompt("q1", "First")
        val q2 = prompt("q2", "Second")
        var nextError: Throwable = HostRpcException("offline", "Computer is offline")

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-err", seq = 1, queue = listOf(q1, q2)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") { throw nextError }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-err")
            session.open()

            val plan = planQueueAction(
                prompts = session.state.value.queuedPrompts,
                itemId = "q2",
                action = QueueReorderAction.MOVE_UP,
                supportsQueueReorder = true,
            )!!
            session.moveQueuedPrompt(plan)

            // Optimistic order rolled back and transport error is surfaced.
            assertEquals(listOf("q1", "q2"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)
            assertEquals("Computer is offline", host.state.value.actionError)

            // Blank transport error message falls back to localized Action failed copy.
            host.clearActionError()
            YuyuStrings.currentLocale = "zh-CN"
            nextError = HostRpcException("offline", "")
            session.moveQueuedPrompt(plan)
            assertEquals(listOf("q1", "q2"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(YuyuStrings.t("Action failed"), host.state.value.actionError)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `paused queue remains reorderable and missing feature blocks RPC`() = runBlocking {
        val q1 = prompt("q1", "First")
        val q2 = prompt("q2", "Second")

        val pausedChannel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") {
                snapshotJson("s-paused", seq = 1, queue = listOf(q1, q2), queuePaused = true)
            }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
        pausedChannel.handle("sessions.moveQueued") {
            pausedChannel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-paused",
                    seq = 2,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(q2, q1)))
                    },
                ),
            )
            buildJsonObject { put("moved", true) }
        }

        val pausedHost = sampleHost(pausedChannel)
        try {
            val pausedSession = pausedHost.sessionModel("s-paused")
            pausedSession.open()
            assertTrue(pausedSession.state.value.sessionView?.queuePaused == true)

            val pausedPlan = planQueueAction(
                prompts = pausedSession.state.value.queuedPrompts,
                itemId = "q2",
                action = QueueReorderAction.MOVE_UP,
                supportsQueueReorder = pausedHost.state.value.supportsQueueReorder,
            )!!
            pausedSession.moveQueuedPrompt(pausedPlan)
            assertEquals(listOf("q2", "q1"), pausedSession.state.value.queuedPrompts.map { it.id })
            assertTrue(pausedChannel.recorded.any { it.method == "sessions.moveQueued" })

            // Legacy host without queue-reorder feature sends no RPC and updates feature flag dynamically.
            val legacyChannel = FixtureChannel(features = emptySet())
                .handle("sessions.watch") { JsonNull }
                .handle("sessions.open") { snapshotJson("s-legacy", seq = 1, queue = listOf(q1, q2)) }
                .handle("sessions.context") { JsonNull }
                .handle("workflows.suggestions") { buildJsonArray {} }
                .handle("browser.tabs") { buildJsonArray {} }

            val legacyHost = sampleHost(legacyChannel)
            try {
                assertFalse(legacyHost.state.value.supportsQueueReorder)
                val legacySession = legacyHost.sessionModel("s-legacy")
                legacySession.open()
                legacySession.moveQueuedPrompt(pausedPlan)
                assertEquals(listOf("q1", "q2"), legacySession.state.value.queuedPrompts.map { it.id })
                assertFalse(legacyChannel.recorded.any { it.method == "sessions.moveQueued" })

                legacyHost.handleChannelMessage(ChannelMessage.Features(setOf(QUEUE_REORDER_FEATURE)))
                assertTrue(legacyHost.state.value.supportsQueueReorder)
                legacyHost.handleChannelMessage(ChannelMessage.Features(emptySet()))
                assertFalse(legacyHost.state.value.supportsQueueReorder)
            } finally {
                legacyHost.stop()
            }
        } finally {
            pausedHost.stop()
        }
    }

    @Test
    fun `localized reorder menu labels and TalkBack announcements match zh-CN and en copy`() {
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("拖动调整顺序", queueDragHandleLabel())
        assertEquals("上移", queueReorderActionLabel(QueueReorderAction.MOVE_UP))
        assertEquals("下移", queueReorderActionLabel(QueueReorderAction.MOVE_DOWN))
        assertEquals("移到最前", queueReorderActionLabel(QueueReorderAction.MOVE_TO_FRONT))
        assertEquals("已移到第 2 条", formatQueueMovedAnnouncement(2))

        YuyuStrings.currentLocale = "en"
        assertEquals("Drag to reorder", queueDragHandleLabel())
        assertEquals("Move up", queueReorderActionLabel(QueueReorderAction.MOVE_UP))
        assertEquals("Move down", queueReorderActionLabel(QueueReorderAction.MOVE_DOWN))
        assertEquals("Move to front", queueReorderActionLabel(QueueReorderAction.MOVE_TO_FRONT))
        assertEquals("Moved to position 2", formatQueueMovedAnnouncement(2))
    }

    @Test
    fun `rapid move to front drops second move when head dispatches and first returns moved false`() = runBlocking {
        val a = prompt("A", "First")
        val b = prompt("B", "Second")
        val c = prompt("C", "Third")
        val d = prompt("D", "Fourth")
        var hostQueue = listOf(a, b, c, d)
        var nextSeq = 2
        val moveCalls = mutableListOf<Pair<String, String?>>()
        val firstGate = CompletableDeferred<JsonObject>()

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-race", seq = 1, queue = hostQueue) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
        channel.handle("sessions.moveQueued") { params ->
            val itemId = (params["itemId"] as JsonPrimitive).content
            val beforeElem = params["beforeItemId"]
            val beforeItemId = if (beforeElem is JsonNull || beforeElem == null) null else (beforeElem as JsonPrimitive).content
            moveCalls += itemId to beforeItemId
            if (moveCalls.size == 1) {
                firstGate.await()
            } else {
                // Simulate authoritative host executing a subsequent moveQueued RPC.
                val item = hostQueue.firstOrNull { it.id == itemId }
                val remaining = hostQueue.filterNot { it.id == itemId }
                val insertAt = if (beforeItemId == null) remaining.size else remaining.indexOfFirst { it.id == beforeItemId }
                if (item != null && insertAt >= 0) {
                    hostQueue = remaining.toMutableList().apply { add(insertAt, item) }
                    channel.emitEvent(
                        "session.patches",
                        sessionUpdatePatchEvent(
                            sessionId = "s-race",
                            seq = nextSeq++,
                            changes = buildJsonObject {
                                put("queue", YuyuJson.encodeToJsonElement(hostQueue))
                            },
                        ),
                    )
                    buildJsonObject { put("moved", true) }
                } else {
                    buildJsonObject { put("moved", false) }
                }
            }
        }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-race")
            session.open()
            assertEquals(listOf("A", "B", "C", "D"), session.state.value.queuedPrompts.map { it.id })

            // 1. User moves D to front (before A) -> UI optimistically shows [D, A, B, C].
            val moveDToFront = planQueueAction(
                prompts = session.state.value.queuedPrompts,
                itemId = "D",
                action = QueueReorderAction.MOVE_TO_FRONT,
                supportsQueueReorder = true,
            )!!
            assertEquals("A", moveDToFront.beforeItemId)
            session.moveQueuedPrompt(moveDToFront)
            assertEquals(listOf("D", "A", "B", "C"), session.state.value.queuedPrompts.map { it.id })

            // 2. Before RPC 1 settles, user moves B to front (before D) -> UI shows [B, D, A, C].
            val moveBToFront = planQueueAction(
                prompts = session.state.value.queuedPrompts,
                itemId = "B",
                action = QueueReorderAction.MOVE_TO_FRONT,
                supportsQueueReorder = true,
            )!!
            assertEquals("D", moveBToFront.beforeItemId)
            session.moveQueuedPrompt(moveBToFront)
            assertEquals(listOf("B", "D", "A", "C"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(listOf("D" to "A"), moveCalls)

            // 3. Current turn ends and host dispatches A -> host queue becomes [B, C, D],
            //    and RPC 1 returns moved=false because A is gone. B is already first and must stay first.
            hostQueue = listOf(b, c, d)
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-race",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(hostQueue))
                    },
                ),
            )
            firstGate.complete(buildJsonObject { put("moved", false) })

            assertEquals(listOf("D" to "A"), moveCalls)
            assertEquals(listOf("B", "C", "D"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)
            assertEquals(null, host.state.value.actionError)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `rapid chained moves abort follow-up on rejection or transport failure without announcing success`() = runBlocking {
        val a = prompt("A", "First")
        val b = prompt("B", "Second")
        val c = prompt("C", "Third")
        val d = prompt("D", "Fourth")
        val moveCalls = mutableListOf<Pair<String, String?>>()
        val gates = mutableListOf<CompletableDeferred<JsonObject>>()

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-abort", seq = 1, queue = listOf(a, b, c, d)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") { params ->
                val itemId = (params["itemId"] as JsonPrimitive).content
                val beforeElem = params["beforeItemId"]
                val beforeItemId = if (beforeElem is JsonNull || beforeElem == null) null else (beforeElem as JsonPrimitive).content
                moveCalls += itemId to beforeItemId
                CompletableDeferred<JsonObject>().also { gates += it }.await()
            }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-abort")
            session.open()

            // Case 1: Move 1 returns moved=false without emitting a patch (e.g. sendNext lock).
            val settlements = mutableListOf<Pair<QueueMoveOutcome, Int?>>()
            val plan1 = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(plan1) { outcome, pos -> settlements += outcome to pos }
            val plan2 = planQueueAction(session.state.value.queuedPrompts, "B", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(plan2) { outcome, pos -> settlements += outcome to pos }
            assertEquals(1, moveCalls.size)
            assertTrue(settlements.isEmpty())

            gates[0].complete(buildJsonObject { put("moved", false) })
            assertEquals(1, moveCalls.size)
            assertEquals(listOf("A", "B", "C", "D"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)
            assertEquals(null, host.state.value.actionError)
            assertEquals(
                listOf(QueueMoveOutcome.UNCHANGED to null, QueueMoveOutcome.UNCHANGED to null),
                settlements,
            )

            // Case 2: Move 1 throws a transport error -> Move 2 never fires and neither announces success.
            moveCalls.clear()
            gates.clear()
            settlements.clear()
            val errPlan1 = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(errPlan1) { outcome, pos -> settlements += outcome to pos }
            val errPlan2 = planQueueAction(session.state.value.queuedPrompts, "B", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(errPlan2) { outcome, pos -> settlements += outcome to pos }
            assertEquals(1, moveCalls.size)

            gates[0].completeExceptionally(HostRpcException("offline", "Computer is offline"))
            assertEquals(1, moveCalls.size)
            assertEquals(listOf("A", "B", "C", "D"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)
            assertEquals("Computer is offline", host.state.value.actionError)
            assertEquals(
                listOf(QueueMoveOutcome.FAILED to null, QueueMoveOutcome.UNCHANGED to null),
                settlements,
            )
        } finally {
            host.stop()
        }
    }

    @Test
    fun `back to back moves succeed sequentially without snap-back and announce only after host confirmation`() = runBlocking {
        val a = prompt("A", "First")
        val b = prompt("B", "Second")
        val c = prompt("C", "Third")
        val d = prompt("D", "Fourth")
        val moveCalls = mutableListOf<Pair<String, String?>>()
        val gates = mutableListOf<CompletableDeferred<JsonObject>>()

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-serial-ok", seq = 1, queue = listOf(a, b, c, d), queuePaused = true) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") { params ->
                val itemId = (params["itemId"] as JsonPrimitive).content
                val beforeElem = params["beforeItemId"]
                val beforeItemId = if (beforeElem is JsonNull || beforeElem == null) null else (beforeElem as JsonPrimitive).content
                moveCalls += itemId to beforeItemId
                CompletableDeferred<JsonObject>().also { gates += it }.await()
            }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-serial-ok")
            session.open()

            val announced = mutableListOf<Pair<String, Pair<QueueMoveOutcome, Int?>>>()
            val plan1 = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(plan1) { outcome, pos -> announced += "D" to (outcome to pos) }
            val plan2 = planQueueAction(session.state.value.queuedPrompts, "B", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(plan2) { outcome, pos -> announced += "B" to (outcome to pos) }

            assertEquals(listOf("D" to "A"), moveCalls)
            assertEquals(listOf("B", "D", "A", "C"), session.state.value.queuedPrompts.map { it.id })
            // Neither move announces before host confirmation.
            assertTrue(announced.isEmpty())

            // Move 1's host push [D, A, B, C] arrives while Move 2 is still queued -> zero snap-back.
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-serial-ok",
                    seq = 2,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(d, a, b, c)))
                    },
                ),
            )
            assertEquals(listOf("B", "D", "A", "C"), session.state.value.queuedPrompts.map { it.id })
            assertTrue(announced.isEmpty())

            // Move 1 settles -> confirms position 1 and dispatches Move 2.
            gates[0].complete(buildJsonObject { put("moved", true) })
            assertEquals(listOf("D" to (QueueMoveOutcome.MOVED to 1)), announced)
            assertEquals(listOf("D" to "A", "B" to "D"), moveCalls)
            assertEquals(listOf("B", "D", "A", "C"), session.state.value.queuedPrompts.map { it.id })

            // Move 2's host push [B, D, A, C] and confirmation arrive.
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-serial-ok",
                    seq = 3,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(b, d, a, c)))
                    },
                ),
            )
            gates[1].complete(buildJsonObject { put("moved", true) })
            assertEquals(
                listOf(
                    "D" to (QueueMoveOutcome.MOVED to 1),
                    "B" to (QueueMoveOutcome.MOVED to 1),
                ),
                announced,
            )
            assertEquals(listOf("B", "D", "A", "C"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(null, session.state.value.optimisticQueueOrder)

            // Returning to original order [A, B, C, D] later never resurrects stale optimistic state.
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-serial-ok",
                    seq = 4,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(a, b, c, d)))
                    },
                ),
            )
            assertEquals(listOf("A", "B", "C", "D"), session.state.value.queuedPrompts.map { it.id })
        } finally {
            host.stop()
        }
    }

    @Test
    fun `host divergence feature revocation or sendNow aborts waiting chained move and newer epoch stays intact`() = runBlocking {
        val a = prompt("A", "First")
        val b = prompt("B", "Second")
        val c = prompt("C", "Third")
        val d = prompt("D", "Fourth")
        val moveCalls = mutableListOf<Pair<String, String?>>()
        val moveGates = mutableListOf<CompletableDeferred<JsonObject>>()
        var sendNowGate = CompletableDeferred<JsonObject>()
        var nextSeq = 2

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-guards", seq = 1, queue = listOf(a, b, c, d)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.sendNow") { sendNowGate.await() }
            .handle("sessions.moveQueued") { params ->
                val itemId = (params["itemId"] as JsonPrimitive).content
                val beforeElem = params["beforeItemId"]
                val beforeItemId = if (beforeElem is JsonNull || beforeElem == null) null else (beforeElem as JsonPrimitive).content
                moveCalls += itemId to beforeItemId
                CompletableDeferred<JsonObject>().also { moveGates += it }.await()
            }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-guards")
            session.open()

            // 1. Host diverges externally ([D, B, C]) before Move 1 returns moved=true -> Move 2 aborts.
            val outcomes = mutableListOf<Pair<QueueMoveOutcome, Int?>>()
            val d1 = planQueueMoveById(session.state.value.queuedPrompts, "D", toIndex = 1, supportsQueueReorder = true)!!
            session.moveQueuedPrompt(d1) { o, p -> outcomes += o to p }
            val d2 = planQueueMoveById(session.state.value.queuedPrompts, "C", toIndex = 1, supportsQueueReorder = true)!!
            session.moveQueuedPrompt(d2) { o, p -> outcomes += o to p }
            assertEquals(1, moveCalls.size)

            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(d, b, c)))
                    },
                ),
            )
            moveGates[0].complete(buildJsonObject { put("moved", true) })
            assertEquals(1, moveCalls.size)
            assertEquals(listOf("D", "B", "C"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(
                listOf(QueueMoveOutcome.MOVED to 1, QueueMoveOutcome.UNCHANGED to null),
                outcomes,
            )

            // 2. Host revokes queue-reorder before Move 2 acquires lock -> Move 2 aborts.
            moveCalls.clear()
            moveGates.clear()
            outcomes.clear()
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(a, b, c, d)))
                    },
                ),
            )
            val f1 = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(f1) { o, p -> outcomes += o to p }
            val f2 = planQueueAction(session.state.value.queuedPrompts, "B", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(f2) { o, p -> outcomes += o to p }
            host.handleChannelMessage(ChannelMessage.Features(emptySet()))
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(d, a, b, c)))
                    },
                ),
            )
            moveGates[0].complete(buildJsonObject { put("moved", true) })
            assertEquals(1, moveCalls.size)
            assertEquals(listOf("D", "A", "B", "C"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(
                listOf(QueueMoveOutcome.MOVED to 1, QueueMoveOutcome.UNCHANGED to null),
                outcomes,
            )

            // 3. Target item becomes sendingQueuedPromptId before Move 2 acquires lock -> Move 2 aborts.
            host.handleChannelMessage(ChannelMessage.Features(setOf(QUEUE_REORDER_FEATURE)))
            moveCalls.clear()
            moveGates.clear()
            outcomes.clear()
            sendNowGate = CompletableDeferred()
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(a, b, c, d)))
                    },
                ),
            )
            val s1 = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(s1) { o, p -> outcomes += o to p }
            val s2 = planQueueAction(session.state.value.queuedPrompts, "B", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(s2) { o, p -> outcomes += o to p }
            session.sendQueuedNow("B")
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(d, a, b, c)))
                    },
                ),
            )
            moveGates[0].complete(buildJsonObject { put("moved", true) })
            assertEquals(1, moveCalls.size)
            assertEquals(listOf("D", "A", "B", "C"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(
                listOf(QueueMoveOutcome.MOVED to 1, QueueMoveOutcome.UNCHANGED to null),
                outcomes,
            )
            sendNowGate.complete(buildJsonObject {})

            // 4. Fresh move started after host divergence (new epoch) is NOT cancelled when stale move returns moved=false.
            moveCalls.clear()
            moveGates.clear()
            outcomes.clear()
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(a, b, c, d)))
                    },
                ),
            )
            val stale1 = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(stale1) { o, p -> outcomes += o to p }
            // Host pops A -> epoch advances and overlay clears while stale1 is still in flight.
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(b, c, d)))
                    },
                ),
            )
            val freshMove = planQueueAction(session.state.value.queuedPrompts, "D", QueueReorderAction.MOVE_TO_FRONT, true)!!
            assertEquals("B", freshMove.beforeItemId)
            session.moveQueuedPrompt(freshMove) { o, p -> outcomes += o to p }
            assertEquals(listOf("D", "B", "C"), session.state.value.queuedPrompts.map { it.id })

            // Stale RPC 1 now finishes with moved=false -> freshMove still runs on [B, C, D] and succeeds!
            moveGates[0].complete(buildJsonObject { put("moved", false) })
            assertEquals(listOf("D" to "A", "D" to "B"), moveCalls)
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-guards",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(d, b, c)))
                    },
                ),
            )
            moveGates[1].complete(buildJsonObject { put("moved", true) })
            assertEquals(listOf("D", "B", "C"), session.state.value.queuedPrompts.map { it.id })
            assertEquals(
                listOf(QueueMoveOutcome.UNCHANGED to null, QueueMoveOutcome.MOVED to 1),
                outcomes,
            )
        } finally {
            host.stop()
        }
    }

    @Test
    fun `confirmed announcement position handles delayed patches and already-dispatched items`() = runBlocking {
        val a = prompt("A", "First")
        val b = prompt("B", "Second")
        val c = prompt("C", "Third")
        val gates = mutableListOf<CompletableDeferred<JsonObject>>()
        var nextSeq = 2

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { snapshotJson("s-a11y", seq = 1, queue = listOf(a, b, c)) }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.moveQueued") {
                CompletableDeferred<JsonObject>().also { gates += it }.await()
            }

        val host = sampleHost(channel)
        try {
            val session = host.sessionModel("s-a11y")
            session.open()

            // 1. RPC returns moved=true BEFORE patch arrives -> uses planned destination position (1), not pre-move index (3).
            val settled = mutableListOf<Pair<QueueMoveOutcome, Int?>>()
            val toFront = planQueueAction(session.state.value.queuedPrompts, "C", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(toFront) { o, p -> settled += o to p }
            assertTrue(settled.isEmpty())
            gates[0].complete(buildJsonObject { put("moved", true) })
            assertEquals(listOf(QueueMoveOutcome.MOVED to 1), settled)

            // Patch catches up to [C, A, B].
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-a11y",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(c, a, b)))
                    },
                ),
            )

            // 2. Moved item is already dispatched out of queue before RPC returns moved=true -> null position (no bogus announcement).
            settled.clear()
            val moveB = planQueueAction(session.state.value.queuedPrompts, "B", QueueReorderAction.MOVE_TO_FRONT, true)!!
            session.moveQueuedPrompt(moveB) { o, p -> settled += o to p }
            channel.emitEvent(
                "session.patches",
                sessionUpdatePatchEvent(
                    sessionId = "s-a11y",
                    seq = nextSeq++,
                    changes = buildJsonObject {
                        put("queue", YuyuJson.encodeToJsonElement(listOf(c, a)))
                    },
                ),
            )
            gates[1].complete(buildJsonObject { put("moved", true) })
            assertEquals(listOf(QueueMoveOutcome.MOVED to null), settled)
        } finally {
            host.stop()
        }
    }
}
