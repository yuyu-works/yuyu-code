package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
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
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItem
import com.anzhiyu.yuyucode.android.ui.session.groupSessionTimeline
import com.anzhiyu.yuyucode.android.ui.tasks.TaskScreenStateBackend
import com.anzhiyu.yuyucode.android.ui.tasks.TaskScreenStateStore
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.HostEventMessage
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.PatchBatch
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class SessionWorkflowStateSyncTest {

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

    private fun testHost(
        channel: FixtureChannel,
        dispatcher: CoroutineDispatcher = Dispatchers.Unconfined,
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = "Desktop",
            publicKey = ByteArray(32) { 7 },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = dispatcher,
    )

    private fun sessionSnapshotJson(
        sessionId: String = "sess-1",
        entries: JsonArray = buildJsonArray {
            add(
                buildJsonObject {
                    put("kind", "user")
                    put("id", "u1")
                    put("at", 1_000.0)
                    put(
                        "content",
                        buildJsonArray {
                            add(buildJsonObject { put("type", "text"); put("text", "Run workflow") })
                        },
                    )
                },
            )
            add(
                buildJsonObject {
                    put("kind", "tool")
                    put("id", "t1")
                    put("title", "suggest_workflow")
                    put("status", "completed")
                    put(
                        "structured",
                        buildJsonObject {
                            put("suggestion", buildJsonObject { put("id", "wfs-abcdefghijkl") })
                        },
                    )
                },
            )
        },
        seq: Int = 1,
    ): JsonObject = buildJsonObject {
        put(
            "session",
            buildJsonObject {
                put("id", sessionId)
                put("agentId", "claude-code")
                put("projectPath", "/work/app")
                put("status", "ready")
                put("title", "Main session")
                put("createdAt", 1_000.0)
                put("updatedAt", 2_000.0)
                put("origin", "user")
            },
        )
        put("entries", entries)
        put("seq", seq)
    }

    private fun suggestionJson(
        id: String = "wfs-abcdefghijkl",
        sessionId: String = "sess-1",
        answer: JsonObject,
        createdAt: Double = 1_100.0,
    ): JsonObject = buildJsonObject {
        put("id", id)
        put("sessionId", sessionId)
        put("purpose", "start")
        put("source", buildJsonObject { put("kind", "library"); put("workflowId", "wf-1") })
        put(
            "workflow",
            buildJsonObject {
                put("name", "Ship Flow")
                put(
                    "steps",
                    buildJsonArray {
                        add(buildJsonObject { put("id", "implement"); put("name", "Implement") })
                    },
                )
            },
        )
        put("task", "Implement fix")
        put("title", "Ship Flow")
        put("answer", answer)
        put("createdAt", createdAt)
    }

    private fun taskJson(
        id: String = "task-1",
        status: String = "running",
        end: String? = null,
        archivedAt: Double? = null,
        needsYou: Boolean = false,
        updatedAt: Double = 2_000.0,
    ): JsonObject = buildJsonObject {
        put("id", id)
        put("projectPath", "/work/app")
        put("title", "Ship Flow")
        put("workflowId", "wf-1")
        put("workflowName", "Ship Flow")
        put("status", status)
        if (end != null) put("end", end) else put("end", JsonNull)
        put("needsYou", needsYou)
        put("running", status == "running" && archivedAt == null)
        if (archivedAt != null) put("archivedAt", archivedAt) else put("archivedAt", JsonNull)
        put("createdAt", 1_200.0)
        put("updatedAt", updatedAt)
    }

    private fun baseChannel(
        tasksProvider: () -> JsonArray = { buildJsonArray {} },
        suggestionsProvider: suspend () -> JsonArray = { buildJsonArray {} },
        snapshotProvider: () -> JsonObject = { sessionSnapshotJson() },
    ): FixtureChannel = FixtureChannel()
        .handle("sessions.list") { buildJsonObject { put("sessions", buildJsonArray {}) } }
        .handle("projects.list") { buildJsonArray {} }
        .handle("projects.noProject") { buildJsonObject {} }
        .handle("agents.list") { buildJsonArray {} }
        .handle("agents.options") { buildJsonArray {} }
        .handle("tasks.list") { tasksProvider() }
        .handle("bots.list") { buildJsonObject { put("bots", buildJsonArray {}); put("requests", buildJsonArray {}); put("channels", buildJsonArray {}) } }
        .handle("providers.list") { buildJsonArray {} }
        .handle("agentProviders.listAll") { buildJsonObject {} }
        .handle("sessions.show") { buildJsonObject {} }
        .handle("sessions.watch") { buildJsonObject {} }
        .handle("sessions.unwatch") { buildJsonObject {} }
        .handle("browser.tabs") { buildJsonArray {} }
        .handle("sessions.open") { snapshotProvider() }
        .handle("sessions.snapshot") { snapshotProvider() }
        .handle("sessions.context") { buildJsonObject {} }
        .handle("workflows.suggestions") { suggestionsProvider() }

    @Test
    fun `closing and archiving a started workflow on desktop via task changed clears stale card from open session`() = runBlocking {
        val startedSuggestion = suggestionJson(
            answer = buildJsonObject {
                put("kind", "started")
                put("taskId", "task-1")
                put("items", buildJsonArray {})
            },
        )
        val channel = baseChannel(
            tasksProvider = { buildJsonArray { add(taskJson(id = "task-1", status = "running", archivedAt = null)) } },
            suggestionsProvider = { buildJsonArray { add(startedSuggestion) } },
        )
        val host = testHost(channel)
        host.refreshAll()

        val session = host.sessionModel("sess-1")
        session.open()

        assertNotNull(session.state.value.thread)
        assertEquals(1, session.state.value.suggestions.size)
        val beforeTimeline = groupSessionTimeline(session.state.value.entries, session.state.value.suggestions)
        assertTrue(beforeTimeline.any { it is SessionTimelineItem.WorkflowCard })

        // Desktop closes (cancels) and archives the workflow task without bumping updatedAt.
        channel.emitEvent(
            "task.changed",
            buildJsonObject {
                put("type", "task.changed")
                put(
                    "task",
                    taskJson(
                        id = "task-1",
                        status = "cancelled",
                        end = null,
                        archivedAt = 3_000.0,
                        updatedAt = 2_000.0,
                    ),
                )
            },
        )

        assertTrue(session.state.value.suggestions.isEmpty())
        assertTrue(session.state.value.pendingRequests.isEmpty())
        val afterTimeline = groupSessionTimeline(session.state.value.entries, session.state.value.suggestions)
        assertTrue(afterTimeline.none { it is SessionTimelineItem.WorkflowCard })
    }

    @Test
    fun `opening session after workflow was already closed and archived on desktop shows no stale workflow card`() = runBlocking {
        val startedSuggestion = suggestionJson(
            answer = buildJsonObject {
                put("kind", "started")
                put("taskId", "task-archived")
                put("items", buildJsonArray {})
            },
        )
        val channel = baseChannel(
            tasksProvider = {
                buildJsonArray {
                    add(
                        taskJson(
                            id = "task-archived",
                            status = "cancelled",
                            end = null,
                            archivedAt = 5_000.0,
                        ),
                    )
                }
            },
            suggestionsProvider = { buildJsonArray { add(startedSuggestion) } },
        )
        val host = testHost(channel)
        host.refreshAll()

        val session = host.sessionModel("sess-1")
        session.open()

        assertNotNull(session.state.value.thread)
        assertTrue(session.state.value.suggestions.isEmpty())
        assertTrue(session.state.value.pendingRequests.isEmpty())
    }

    @Test
    fun `deleting workflow via task removed or authoritative tasks list clears stale started workflow card`() = runBlocking {
        val startedSuggestion = suggestionJson(
            answer = buildJsonObject {
                put("kind", "started")
                put("taskId", "task-del")
                put("items", buildJsonArray {})
            },
        )
        var tasks: JsonArray = buildJsonArray { add(taskJson(id = "task-del", status = "running")) }
        val channel = baseChannel(
            tasksProvider = { tasks },
            suggestionsProvider = { buildJsonArray { add(startedSuggestion) } },
        )
        val host = testHost(channel)
        host.refreshAll()

        val session = host.sessionModel("sess-1")
        session.open()
        assertNotNull(session.state.value.thread)
        assertEquals(1, session.state.value.suggestions.size)

        // Live task.removed event immediately clears the stale workflow binding.
        channel.emitEvent(
            "task.removed",
            buildJsonObject {
                put("type", "task.removed")
                put("taskId", "task-del")
            },
        )
        assertTrue(session.state.value.suggestions.isEmpty())

        // Re-opening after reconnect when tasks.list no longer contains task-del stays clean.
        tasks = buildJsonArray {}
        host.refreshAll()
        session.onHostReconnected()
        assertTrue(session.state.value.suggestions.isEmpty())
    }

    @Test
    fun `waiting workflow suggestion passed by a subsequent user turn does not hijack RequestDock`() = runBlocking {
        val waitingSuggestion = suggestionJson(
            id = "wfs-abcdefghijkl",
            answer = buildJsonObject { put("kind", "waiting") },
            createdAt = 1_100.0,
        )
        val entriesWithFollowUp = buildJsonArray {
            add(
                buildJsonObject {
                    put("kind", "user")
                    put("id", "u1")
                    put("at", 1_000.0)
                    put("content", buildJsonArray { add(buildJsonObject { put("type", "text"); put("text", "Help") }) })
                },
            )
            add(
                buildJsonObject {
                    put("kind", "tool")
                    put("id", "t1")
                    put("title", "suggest_workflow")
                    put("status", "completed")
                    put("structured", buildJsonObject { put("suggestion", buildJsonObject { put("id", "wfs-abcdefghijkl") }) })
                },
            )
            add(
                buildJsonObject {
                    put("kind", "user")
                    put("id", "u2")
                    put("at", 2_000.0)
                    put("content", buildJsonArray { add(buildJsonObject { put("type", "text"); put("text", "Never mind, continue here") }) })
                },
            )
        }
        val channel = baseChannel(
            suggestionsProvider = { buildJsonArray { add(waitingSuggestion) } },
            snapshotProvider = { sessionSnapshotJson(entries = entriesWithFollowUp) },
        )
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        session.open()

        assertNotNull(session.state.value.thread)
        assertEquals(1, session.state.value.suggestions.size)
        assertTrue(session.state.value.waitingRequests.isEmpty())
        assertTrue(session.state.value.pendingRequests.isEmpty())

        // One taken up again waits at the same place, whatever was said since.
        val stopped = suggestionJson(answer = buildJsonObject {
            put("kind", "started")
            put("taskId", "review")
            put("items", buildJsonArray {})
        })
        val reopened = baseChannel(
            tasksProvider = {
                buildJsonArray {
                    add(buildJsonObject {
                        taskJson(id = "review", status = "cancelled").forEach { (key, value) -> put(key, value) }
                        put("from", buildJsonObject { put("sessionId", "sess-1") })
                    })
                }
            },
            suggestionsProvider = { buildJsonArray { add(stopped) } },
            snapshotProvider = { sessionSnapshotJson(entries = entriesWithFollowUp) },
        ).handle("workflows.answerSuggestion") { waitingSuggestion }
        val linkedHost = testHost(reopened)
        linkedHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        linkedHost.refreshAll()
        val original = linkedHost.sessionModel("sess-1")
        original.open()
        assertEquals(1, original.state.value.suggestions.size)
        assertTrue(original.state.value.pendingRequests.isEmpty())
        original.reconsiderWorkflow("wfs-abcdefghijkl")
        assertEquals(
            listOf<WorkflowSuggestion.Answer>(WorkflowSuggestion.Answer.Waiting),
            original.state.value.suggestions.map { it.answer },
        )
    }

    @Test
    fun `stale in-flight workflow suggestions fetch cannot clobber a newer live revoke event`() = runBlocking {
        val staleWaiting = suggestionJson(
            id = "wfs-abcdefghijkl",
            answer = buildJsonObject { put("kind", "waiting") },
        )
        val revokedEvent = suggestionJson(
            id = "wfs-abcdefghijkl",
            answer = buildJsonObject {
                put("kind", "revoked")
                put("by", "user")
                put("at", 3_000.0)
            },
        )
        val fetchGate = CompletableDeferred<JsonArray>()
        val channel = baseChannel(
            suggestionsProvider = { fetchGate.await() },
        )
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        session.open()

        // While workflows.suggestions is still in flight, host broadcasts live revoke event.
        channel.emitEvent(
            "workflows.suggestion",
            buildJsonObject {
                put("type", "workflows.suggestion")
                put("suggestion", revokedEvent)
            },
        )
        assertTrue(session.state.value.suggestions.isEmpty())

        // Stale RPC response returns the older waiting snapshot; it must NOT resurrect the card.
        fetchGate.complete(buildJsonArray { add(staleWaiting) })

        assertTrue(session.state.value.suggestions.isEmpty())
        assertTrue(session.state.value.pendingRequests.isEmpty())
    }

    @Test
    fun `an in-flight resync catches up to the highest requested sequence without refreshing the list`() = runBlocking {
        val inFlight = CompletableDeferred<JsonObject>()
        var reads = 0
        val channel = baseChannel().handle("sessions.snapshot") {
            if (++reads == 1) inFlight.await() else sessionSnapshotJson(seq = 3)
        }
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            channel.clearRecorded()
            host.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 2))
            host.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 3))
            host.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 2))
            assertEquals(1, reads)
            inFlight.complete(sessionSnapshotJson(seq = 2))
            assertEquals(3, session.state.value.thread?.seq)
            host.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 3))
            assertEquals(2, reads)
            assertTrue(channel.recorded.none { it.method == "sessions.list" })
        } finally {
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a failed show retries even without another screen change`() = runBlocking {
        val reported = CompletableDeferred<JsonElement?>()
        var attempts = 0
        val channel = baseChannel().handle("sessions.show") {
            if (++attempts == 1) error("Busy")
            reported.complete(it["sessionIds"])
            JsonNull
        }
        val host = testHost(channel)
        try {
            host.onSessionShown("sess-1")
            assertEquals(JsonArray(listOf(JsonPrimitive("sess-1"))), withTimeout(5_000) { reported.await() })
        } finally {
            host.stop()
        }
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `a failed window confirmation keeps the chat visibility retry`() = runBlocking {
        val clock = TestCoroutineScheduler()
        var reports = 0
        val channel = baseChannel().handle("sessions.show") {
            if (++reports < 3) error("Busy")
            JsonNull
        }
        val host = testHost(channel, UnconfinedTestDispatcher(clock))
        try {
            host.onSessionShown("sess-1")
            assertTrue(runCatching { host.confirmShowing("sess-1") }.isFailure)
            assertEquals(2, reports)
            clock.advanceTimeBy(1_700)
            assertEquals(3, reports)
            val latest = channel.recorded.last { it.method == "sessions.show" }
            assertEquals(JsonArray(listOf(JsonPrimitive("sess-1"))), latest.params["sessionIds"])
        } finally {
            host.stop()
        }
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `a cancelled window confirmation keeps the chat visibility retry`() = runBlocking {
        val clock = TestCoroutineScheduler()
        var reports = 0
        val channel = baseChannel().handle("sessions.show") {
            when (++reports) {
                1 -> error("Busy")
                2 -> awaitCancellation()
            }
            JsonNull
        }
        val host = testHost(channel, UnconfinedTestDispatcher(clock))
        try {
            host.onSessionShown("sess-1")
            val window = launch(start = CoroutineStart.UNDISPATCHED) { host.confirmShowing("sess-1") }
            assertEquals(2, reports)
            window.cancelAndJoin()
            clock.advanceTimeBy(1_700)
            assertEquals(3, reports)
        } finally {
            host.stop()
        }
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `a stalled visibility report releases the lock and retries the current set`() = runBlocking {
        val clock = TestCoroutineScheduler()
        var reports = 0
        val channel = baseChannel().handle("sessions.show") {
            if (++reports == 1) awaitCancellation()
            JsonNull
        }
        val host = testHost(channel, UnconfinedTestDispatcher(clock))
        try {
            host.onSessionShown("sess-1")
            clock.advanceTimeBy(60_001)
            assertEquals(1, reports)
            clock.advanceTimeBy(1_000)
            assertEquals(2, reports)
            assertTrue(host.confirmShowing("sess-1"))
        } finally {
            host.stop()
        }
    }

    private fun pagedSnapshot(seq: Int, older: Int) =
        JsonObject(sessionSnapshotJson(seq = seq) + ("older" to JsonPrimitive(older)))

    private fun historyPage(id: String) = buildJsonObject {
        put("entries", buildJsonArray {
            add(buildJsonObject {
                put("kind", "user")
                put("id", id)
                put("at", 500)
                put("content", buildJsonArray { add(buildJsonObject { put("type", "text"); put("text", id) }) })
            })
        })
        put("older", 10)
    }

    @Test
    fun `a targeted resync discards loaded history and uses the new page cursor`() = checkHistoryReset {
        it.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 3))
    }

    @Test
    fun `a global resync invalidates loaded history`() = checkHistoryReset {
        it.handleChannelMessage(ChannelMessage.Resync)
    }

    @Test
    fun `a sequence gap invalidates loaded history`() = checkHistoryReset {
        it.sessionModel("sess-1").handleHostEvent(HostEventMessage.SessionPatches(PatchBatch("sess-1", 3)))
    }

    private fun checkHistoryReset(trigger: (HostModel) -> Unit) = runBlocking {
        val channel = baseChannel(snapshotProvider = { pagedSnapshot(seq = 1, older = 20) })
            .handle("sessions.page") { historyPage(if (it["before"] == JsonPrimitive(20)) "old" else "new") }
            .handle("sessions.snapshot") { pagedSnapshot(seq = 3, older = 21) }
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            session.loadOlderPage()?.join()
            assertEquals(listOf("old", "u1", "t1"), session.state.value.entries.map { it.id })
            trigger(host)
            assertEquals(listOf("u1", "t1"), session.state.value.entries.map { it.id })
            assertEquals(21, session.state.value.olderCursor)
            session.loadOlderPage()?.join()
            assertEquals(JsonPrimitive(21), channel.recorded.last { it.method == "sessions.page" }.params["before"])
            assertEquals(listOf("new", "u1", "t1"), session.state.value.entries.map { it.id })
        } finally {
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a page in flight before a targeted resync cannot block or overwrite new history`() = runBlocking {
        val old = CompletableDeferred<JsonObject>()
        val fresh = CompletableDeferred<JsonObject>()
        val channel = baseChannel(snapshotProvider = { pagedSnapshot(seq = 1, older = 20) })
            .handle("sessions.page") { if (it["before"] == JsonPrimitive(20)) old.await() else fresh.await() }
            .handle("sessions.snapshot") { pagedSnapshot(seq = 2, older = 21) }
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            val previous = session.loadOlderPage()
            assertTrue(session.state.value.loadingOlder)
            host.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 2))
            assertFalse(session.state.value.loadingOlder)
            val next = session.loadOlderPage()
            old.complete(historyPage("old"))
            previous?.join()
            assertTrue(session.state.value.loadingOlder)
            fresh.complete(historyPage("new"))
            next?.join()
            assertEquals(listOf("new", "u1", "t1"), session.state.value.entries.map { it.id })
        } finally {
            old.cancel()
            fresh.cancel()
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a stalled snapshot times out and recovers the final gap`() = stalledRead("sessions.snapshot")

    @Test
    fun `a resync during a stalled open survives its deadline`() = stalledRead("sessions.open")

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun stalledRead(method: String) = runBlocking {
        val clock = TestCoroutineScheduler()
        val late = CompletableDeferred<JsonObject>()
        var released = false
        var reads = 0
        val channel = baseChannel().handle(method) {
            if (++reads == 1) {
                try {
                    late.await()
                } finally {
                    released = true
                }
            } else {
                sessionSnapshotJson(seq = 2)
            }
        }
        val host = testHost(channel, UnconfinedTestDispatcher(clock))
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            if (method == "sessions.snapshot") {
                withTimeout(10_000) { session.state.first { it.thread?.seq == 1 } }
            }
            host.handleChannelMessage(ChannelMessage.PatchResync("sess-1", 2))
            assertEquals(1, reads)
            clock.advanceTimeBy(if (method == "sessions.open") 120_001L else 60_001L)
            assertTrue(released, "The expired RPC must release its waiter")
            assertNotNull(session.state.value.error)
            assertEquals(1, reads)
            clock.advanceTimeBy(1_000)
            assertEquals(2, reads)
            val recovered = withTimeout(10_000) { session.state.first { it.thread?.seq == 2 } }
            assertNull(recovered.error)
            late.complete(sessionSnapshotJson(seq = 1))
            clock.advanceTimeBy(61_000)
            assertEquals(2, session.state.value.thread?.seq)
            assertEquals(2, reads)
        } finally {
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a failed open offers manual refresh until the board snapshot loads`() = runBlocking {
        var reads = 0
        val host = testHost(baseChannel(snapshotProvider = {
            check(++reads > 1) { "Snapshot unavailable" }
            sessionSnapshotJson()
        }))
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            assertTrue(session.state.value.snapshotReadFailed)
            session.reloadSnapshot()
            assertFalse(session.state.value.snapshotReadFailed)
            assertTrue(session.state.value.isThreadLive)
        } finally {
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a failed final resync warns and retries without another patch`() = runBlocking {
        var reads = 0
        val channel = baseChannel().handle("sessions.snapshot") {
            if (++reads == 1) error("Transient snapshot failure")
            sessionSnapshotJson(seq = 2)
        }
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            session.resync()
            assertEquals(1, reads)
            assertEquals(1, session.state.value.thread?.seq)
            assertNotNull(session.state.value.error)
            assertFalse(session.state.value.snapshotReadFailed)
            val fresh = withTimeout(10_000) { session.state.first { it.thread?.seq == 2 } }
            assertNull(fresh.error)
            assertEquals(2, reads)
        } finally {
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a resumed connection receives the complete visible set again`() = runBlocking {
        val channel = baseChannel()
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        try {
            session.open()
            channel.clearRecorded()
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
            host.handleChannelMessage(ChannelMessage.Resumed)
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            val reports = channel.recorded.filter { it.method == "sessions.show" }
            assertEquals(1, reports.size)
            assertEquals(JsonArray(listOf(JsonPrimitive("sess-1"))), reports.single().params["sessionIds"])
            assertEquals(JsonPrimitive(true), reports.single().params["patchResync"])
        } finally {
            session.close()
            host.stop()
        }
    }

    @Test
    fun `a quiet resume reasserts even an empty visible set`() = runBlocking {
        val channel = baseChannel()
        val host = testHost(channel)
        try {
            host.onSessionShown("sess-1")
            host.onSessionHidden("sess-1")
            channel.clearRecorded()
            host.handleChannelMessage(ChannelMessage.Resumed)
            val report = channel.recorded.single { it.method == "sessions.show" }
            assertEquals(JsonArray(emptyList()), report.params["sessionIds"])
        } finally {
            host.stop()
        }
    }

    @Test
    fun `chat and computer share one watch until the last page leaves across background and resume`() = runBlocking {
        val channel = baseChannel()
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        fun calls(method: String) = channel.recorded.filter { it.method == method }
        fun shown() = calls("sessions.show").last().params["sessionIds"]

        val leaveChat = session.retainScreen()
        val leaveComputer = session.retainScreen()
        leaveChat()
        assertTrue(session.isOnScreen)
        assertTrue(host.confirmShowing("sess-1"))
        assertEquals(JsonArray(listOf(JsonPrimitive("sess-1"))), shown())
        assertFalse(session.releaseThreadIfIdle())
        assertEquals(1, calls("sessions.watch").size)
        assertEquals(1, calls("sessions.open").size)
        assertTrue(calls("sessions.unwatch").isEmpty())

        host.onEnterBackground()
        assertFalse(host.confirmShowing("sess-1"))
        assertEquals(JsonArray(emptyList()), shown())
        host.onEnterForeground()
        assertTrue(host.confirmShowing("sess-1"))
        assertEquals(JsonArray(listOf(JsonPrimitive("sess-1"))), shown())
        assertEquals(1, calls("sessions.watch").size)
        assertTrue(calls("sessions.unwatch").isEmpty())

        leaveComputer()
        assertFalse(session.isOnScreen)
        assertFalse(host.confirmShowing("sess-1"))
        assertEquals(1, calls("sessions.unwatch").size)
        assertEquals(JsonArray(emptyList()), shown())
    }

    @Test
    fun `onHostResumed refreshes workflow suggestions and releaseThreadIfIdle clears cached workflow state`() = runBlocking {
        var currentSuggestions: JsonArray = buildJsonArray {
            add(suggestionJson(answer = buildJsonObject { put("kind", "waiting") }))
        }
        val channel = baseChannel(
            suggestionsProvider = { currentSuggestions },
        )
        val host = testHost(channel)
        val session = host.sessionModel("sess-1")
        session.open()
        assertNotNull(session.state.value.thread)
        assertEquals(1, session.state.value.suggestions.size)

        // While app was backgrounded, desktop revoked the workflow suggestion.
        currentSuggestions = buildJsonArray {
            add(
                suggestionJson(
                    answer = buildJsonObject {
                        put("kind", "revoked")
                        put("by", "user")
                        put("at", 4_000.0)
                    },
                ),
            )
        }
        session.onHostResumed()
        assertTrue(session.state.value.suggestions.isEmpty())

        // Put back an active waiting card, then close & release idle thread memory.
        currentSuggestions = buildJsonArray {
            add(suggestionJson(answer = buildJsonObject { put("kind", "waiting") }))
        }
        session.onHostResumed()
        assertEquals(1, session.state.value.suggestions.size)

        session.close()
        assertTrue(session.releaseThreadIfIdle())
        assertTrue(session.state.value.suggestions.isEmpty())
    }

    @Test
    fun `RequestStore and TaskScreenStateStore evict stale cached TaskView on archive even when updatedAt is unchanged`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val runningSummary = TaskSummary(
                id = "task-1",
                projectPath = "/work/app",
                title = "Ship Flow",
                workflowId = "wf-1",
                workflowName = "Ship Flow",
                status = TaskStatus.RUNNING,
                needsYou = true,
                running = true,
                archivedAt = null,
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
            )
            val taskView = TaskView(
                summary = runningSummary,
                text = "Implement fix",
                pace = Pace.BALANCED,
                workflow = Workflow(name = "Ship Flow", steps = listOf(WorkflowStep(id = "s1", name = "Step 1"))),
                workflowHash = "hash-1",
            )
            val channel = baseChannel().handle("tasks.get") {
                YuyuJson.encodeToJsonElement<JsonElement>(YuyuJson.encodeToJsonElement(taskView))
            }
            val host = testHost(channel)

            val requestStore = RequestStore(scope, hostById = { host })
            requestStore.refreshTaskViews(listOf(Triple(host, "task-1", 2_000.0)))
            assertNotNull(requestStore.state.value.taskViewFor(host.id, "task-1"))

            val taskStateStore = TaskScreenStateStore(
                object : TaskScreenStateBackend {
                    override fun readDefaultViewMode(): String? = null
                    override fun writeDefaultViewMode(rawValue: String) = Unit
                    override fun readTaskViewModes(): Map<String, String> = emptyMap()
                    override fun writeTaskViewModes(modes: Map<String, String>) = Unit
                },
            )
            val taskRef = TaskRef(host.id, "task-1")
            taskStateStore.saveView(taskRef, taskView)
            assertNotNull(taskStateStore.stateFor(taskRef)?.cachedView)

            // Desktop archive-only update sets archivedAt without modifying updatedAt.
            val archivedSummary = runningSummary.copy(archivedAt = 3_000.0)
            requestStore.onTaskChanged(host.id, archivedSummary)
            taskStateStore.syncTaskSummary(taskRef, archivedSummary)

            assertNull(requestStore.state.value.taskViewFor(host.id, "task-1"))
            assertNull(taskStateStore.stateFor(taskRef)?.cachedView)
        } finally {
            scope.cancel()
        }
    }
}
