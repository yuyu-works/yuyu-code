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
}
