package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.AgentInboxStore
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxChangedPayload
import com.anzhiyu.yuyucode.kit.model.AgentInboxDone
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.util.concurrent.atomic.AtomicBoolean

@OptIn(ExperimentalCoroutinesApi::class)
class OverviewDecisionUndoTest {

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
        keyByte: Byte = 42,
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = "Studio",
            publicKey = ByteArray(32) { keyByte },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
        nowMs = { BASE_NOW_MS },
    )

    private fun inboxItemJson(
        id: String,
        status: String,
        updatedAt: Double = 1000.0,
    ) = buildJsonObject {
        put("id", id)
        put("sessionId", "s-1")
        put("kind", "hand_off")
        put("renderKind", "question")
        put("title", "Pick API shape")
        put("status", status)
        put("unread", status == "open")
        put("createdAt", 1000.0)
        put("updatedAt", updatedAt)
    }

    @Test
    fun `a stopped computer cannot publish a pending list after removal`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val host = testHost(FixtureChannel().handle("agentInbox.list") {
            gate.await()
            buildJsonObject { put("items", buildJsonArray { add(inboxItemJson("msg", "open")) }) }
        })
        val store = AgentInboxStore(this)
        store.scheduleLoad(host)
        testScheduler.runCurrent()
        store.removeHost(host.id)
        host.stop()
        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(store.state.value.hostItems(host.id).isEmpty())
        assertFalse(host.id in store.state.value.loadedHosts)
    }

    @Test
    fun `late replies respect answers from another device, reopened messages and removed computers`() = runTest {
        suspend fun checkReply(failed: Boolean, latest: AgentInboxStatus?) {
            val gate = CompletableDeferred<Unit>()
            val channel = FixtureChannel()
                .handle("agentInbox.list") {
                    buildJsonObject { put("items", buildJsonArray { add(inboxItemJson("msg", "open")) }) }
                }
                .handle("agentInbox.answer") {
                    gate.await()
                    if (failed) throw HostRpcException("offline", "Offline")
                    buildJsonObject { put("item", inboxItemJson("msg", "done", 2000.0)) }
                }
            val host = testHost(channel)
            try {
                val store = AgentInboxStore(this)
                store.load(host)
                val original = requireNotNull(store.state.value.itemFor(host.id, "msg"))
                launch { store.answer(host, "msg", AgentInboxAnswer.Decline) }
                advanceUntilIdle()
                assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "msg")?.status)
                val expected = when (latest) {
                    AgentInboxStatus.DONE -> original.copy(
                        status = AgentInboxStatus.DONE,
                        unread = false,
                        updatedAt = 3000.0,
                        done = AgentInboxDone(AgentInboxAnswer.Response(text = "From the desktop"), at = 3000.0),
                    )
                    AgentInboxStatus.OPEN -> original.copy(updatedAt = 3000.0)
                    null -> null
                }
                if (expected == null) store.removeHost(host.id)
                else store.receive(host.id, AgentInboxChangedPayload(item = expected))
                gate.complete(Unit)
                advanceUntilIdle()
                assertEquals(expected, store.state.value.itemFor(host.id, "msg"))
            } finally {
                host.stop()
            }
        }
        for (failed in listOf(false, true)) {
            checkReply(failed, AgentInboxStatus.DONE)
            checkReply(failed, AgentInboxStatus.OPEN)
            checkReply(failed, null)
        }
    }

    @Test
    fun `sender removal undo restores only the original missing drafts`() = runTest {
        val items = buildJsonArray {
            add(inboxItemJson("one", "open"))
            add(inboxItemJson("two", "open"))
        }
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put("items", items)
                    put("muted", buildJsonArray {})
                }
            }
            .handle("agentInbox.removeSender") {
                buildJsonObject {
                    put("removedIds", buildJsonArray {
                        add(JsonPrimitive("one"))
                        add(JsonPrimitive("two"))
                    })
                    put("undoUntil", BASE_NOW_MS + 5_000)
                }
            }
            .handle("agentInbox.restoreSender") { buildJsonObject { put("items", items) } }
        val host = testHost(channel)
        try {
            val store = AgentInboxStore(this)
            store.load(host)
            val thread = store.state.value.senderThreads().single()
            store.editDraft(host.id, "one") { it.copy(text = "First note") }
            store.editDraft(host.id, "two") { it.copy(text = "Second note") }
            val saved = store.removeSender(host, thread).getOrThrow()
            assertTrue(store.state.value.senderThreads().isEmpty())
            assertEquals("", store.draft(host.id, "one").text)
            store.editDraft(host.id, "two") { it.copy(text = "Edited during undo") }
            assertTrue(store.restoreSender(host, thread, saved).isSuccess)
            assertEquals("First note", store.draft(host.id, "one").text)
            assertEquals("Edited during undo", store.draft(host.id, "two").text)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `a tap during a refresh waits for that card and rejects a replacement`() = runTest {
        val original = ThreadRequest.Permission(
            ToolEntry(id = "tool", title = "Read", toolKind = ToolEntry.Kind.READ, rawInput = "one"),
            PendingPermission("p", options = listOf(PendingPermission.Option("once", "Allow", PermissionKind.ALLOW_ONCE))),
        )
        for (same in listOf(true, false)) {
            val refresh = CompletableDeferred<Boolean>()
            val channel = FixtureChannel().respondOk("permissions.respond")
            var current = original
            val answerer = RequestAnswerer(
                client = HostClient(channel), scope = this, mayAuthorize = { _, _ -> true },
                computerName = { "Studio" }, currentRequest = { _, _ -> current },
            )
            fun tap() = answerer.answer(
                sessionId = "s", request = original, decision = "allow_once",
                awaitCurrent = { refresh.await() },
                beforeSend = { refresh.isCompleted && matchesInboxRequest(original, listOf(current)) },
            )
            assertTrue(tap())
            testScheduler.runCurrent()
            assertFalse(tap())
            assertTrue(channel.recorded.isEmpty())
            if (!same) current = original.copy(tool = original.tool.copy(rawInput = "two"))
            refresh.complete(true)
            advanceUntilIdle()
            assertEquals(if (same) 1 else 0, channel.recorded.count { it.method == "permissions.respond" })
            assertEquals(same, answerer.of("s").hides(original))
        }
    }

    @Test
    fun `a changed request cannot be answered on a second computer during a legacy retry`() = runTest {
        val original = ThreadRequest.Permission(
            ToolEntry(id = "tool", title = "Read file", toolKind = ToolEntry.Kind.READ),
            PendingPermission(
                requestId = "permit", options = listOf(PendingPermission.Option("once", "Allow", PermissionKind.ALLOW_ONCE)),
            ),
        )
        var current = listOf(original)
        val primary = FixtureChannel().handle("permissions.respond") {
            current = emptyList()
            throw HostRpcException("restricted", "Restricted")
        }
        val fallback = FixtureChannel().respondOk("permissions.respond")
        val answerer = RequestAnswerer(
            client = HostClient(primary), scope = this, mayAuthorize = { _, _ -> true },
            computerName = { "Studio" }, currentRequest = { _, _ -> original },
        )
        assertTrue(answerer.answerWithFallback(
            trackingSessionId = "work", targetSessionId = "work", request = original,
            decision = "allow_once", payload = mapOf("optionId" to "once"),
            fallbackClient = HostClient(fallback), fallbackSessionId = "main",
            beforeSend = { matchesInboxRequest(original, current) },
        ))
        advanceUntilIdle()
        assertEquals(1, primary.recorded.count { it.method == "permissions.respond" })
        assertTrue(fallback.recorded.isEmpty())
        assertFalse(answerer.of("work").hides(original))
    }

    @Test
    fun `a pending answer is not a new follow up and undo cannot reopen a different answer`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject { put("items", buildJsonArray { add(inboxItemJson("msg", "open")) }) }
            }
            .handle("agentInbox.answer") {
                gate.await()
                buildJsonObject { put("item", inboxItemJson("msg", "done")) }
            }
        val host = testHost(channel)
        try {
            val store = AgentInboxStore(this)
            store.load(host)
            val original = requireNotNull(store.state.value.itemFor(host.id, "msg"))
            store.editDraft(host.id, "msg") { it.copy(text = "Go ahead") }
            val draft = store.draft(host.id, "msg")
            launch { store.answer(host, "msg", AgentInboxAnswer.Response(text = draft.text), reviewed = original) }
            testScheduler.runCurrent()
            val optimistic = requireNotNull(store.state.value.itemFor(host.id, "msg"))
            assertTrue(store.isReplying(host.id, "msg"))
            assertTrue(store.reopen(host, "msg", reviewed = optimistic).isFailure)
            assertTrue(store.sendFollowUp(host, optimistic, draft).isFailure)
            store.receive(host.id, AgentInboxChangedPayload(item = original))
            assertTrue(store.answer(host, "msg", AgentInboxAnswer.Decline, reviewed = original).isFailure)
            gate.complete(Unit)
            advanceUntilIdle()
            assertFalse(store.isReplying(host.id, "msg"))
            assertEquals(1, channel.recorded.count { it.method == "agentInbox.answer" })
            assertFalse(channel.recorded.any { it.method == "sessions.queue" })
            store.receive(host.id, AgentInboxChangedPayload(item = optimistic.copy(title = "New decision")))
            assertTrue(store.reopen(host, "msg", reviewed = optimistic).isFailure)
            assertFalse(channel.recorded.any { it.method == "agentInbox.reopen" })
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun `only the acknowledged draft is consumed across a decline and later edits`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject { put("items", buildJsonArray { add(inboxItemJson("msg", "open")) }) }
            }
            .handle("agentInbox.answer") { params ->
                gate.await()
                val done = buildJsonObject {
                    put("answer", params.getValue("answer"))
                    put("at", 2000.0)
                }
                buildJsonObject { put("item", JsonObject(inboxItemJson("msg", "done", 2000.0) + ("done" to done))) }
            }
        val host = testHost(channel)
        try {
            val store = AgentInboxStore(this)
            store.load(host)
            fun draft() = store.draft(host.id, "msg")
            fun type(text: String) = store.editDraft(host.id, "msg") { it.copy(text = text) }
            val reply = AgentInboxAnswer.Response(text = "Wait")
            type("Wait")
            launch { store.answer(host, "msg", reply) }
            advanceUntilIdle()
            type("")
            type("Wait")
            gate.complete(Unit)
            advanceUntilIdle()
            assertEquals("Wait", draft().text)
            assertEquals("", store.draft("other", "msg").text)

            store.load(host)
            assertTrue(store.answer(host, "msg", AgentInboxAnswer.Decline).isSuccess)
            assertEquals("Wait", draft().text)
            store.load(host)
            store.editDraft(host.id, "msg") { it.copy(suggestion = "Wait") }
            assertTrue(store.answer(host, "msg", reply).isSuccess)
            assertNull(draft().suggestion)
            assertEquals("Wait", draft().text)
            store.load(host)
            assertTrue(store.answer(host, "msg", reply).isSuccess)
            assertEquals("", draft().text)

            store.load(host)
            type("Try again")
            channel.fail("agentInbox.answer", "offline")
            assertTrue(store.answer(host, "msg", AgentInboxAnswer.Decline).isFailure)
            assertEquals("Try again", draft().text)
            store.removeHost(host.id)
            assertEquals("", draft().text)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `a verified reply consumes only the original blocking note`() = runTest {
        val store = AgentInboxStore(this)
        val key = "blocking:h/s::req::approval"
        fun type(text: String) = store.editDraft("h", key, blocking = true) { it.copy(text = text) }
        fun current() = store.draft("h", key, blocking = true)
        type("Check first")
        val submitted = current()
        type("")
        type("Check first")
        store.consumeBlockingNote("h", key, submitted)
        assertEquals("Check first", current().text)
        assertEquals("", store.draft("h", key).text)
        store.consumeBlockingNote("h", key, current())
        assertEquals("", current().text)
    }

    @Test
    fun `agentInbox archive Undo still reopens item after mobile detail stage closes and cancels its scope`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put("items", buildJsonArray { add(inboxItemJson("inb-1", "open")) })
                }
            }
            .handle("agentInbox.archive") {
                buildJsonObject { put("item", inboxItemJson("inb-1", "done", updatedAt = 2000.0)) }
            }
            .handle("agentInbox.reopen") {
                buildJsonObject { put("item", inboxItemJson("inb-1", "open", updatedAt = 3000.0)) }
            }

        val host = testHost(channel, keyByte = 1)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val stageScope = CoroutineScope(SupervisorJob() + dispatcher)
        val store = AgentInboxStore(scope = appActionScope, nowMs = { BASE_NOW_MS })
        val snackbarHostState = SnackbarHostState()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
        )

        try {
            store.load(host)
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)

            val stageActive = AtomicBoolean(true)
            var autoBackCount = 0
            var settledCount = 0
            var inlineError: String? = null

            launchOverviewInboxDecision(
                launchAction = { block -> appActionScope.launch { block() } },
                perform = { store.archive(host, "inb-1") },
                reopen = { store.reopen(host, "inb-1", it) },
                successMessage = YuyuStrings.t("Archived"),
                shouldAutoBack = true,
                isStageStillActive = { stageActive.get() },
                onSettled = { settledCount++ },
                onAutoBack = {
                    autoBackCount++
                    // Mirror OverviewDecisionStage leaving composition when onBack() runs.
                    stageActive.set(false)
                    stageScope.cancel()
                },
                onInlineError = { inlineError = it },
                onShowToast = { msg, undoLabel, onUndo ->
                    controller.show(message = msg, actionLabel = undoLabel, onAction = onUndo)
                },
            )
            advanceUntilIdle()

            assertNull(inlineError)
            assertEquals(1, settledCount)
            assertEquals(1, autoBackCount)
            assertFalse(stageActive.get())
            assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "inb-1")?.status)

            val undoSnackbar = snackbarHostState.currentSnackbarData
            assertNotNull(undoSnackbar)
            assertEquals("Archived", undoSnackbar?.visuals?.message)
            assertEquals("Undo", undoSnackbar?.visuals?.actionLabel)

            // User taps Undo AFTER the detail sheet closed and stageScope was cancelled.
            undoSnackbar!!.performAction()
            advanceUntilIdle()

            val reopenCalls = channel.recorded.filter { it.method == "agentInbox.reopen" }
            assertEquals(1, reopenCalls.size)
            assertEquals("inb-1", reopenCalls.single().params?.jsonObject?.get("id")?.jsonPrimitive?.content)
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)
            assertEquals("Reopened in inbox", snackbarHostState.currentSnackbarData?.visuals?.message)
            assertNull(snackbarHostState.currentSnackbarData?.visuals?.actionLabel)
        } finally {
            stageScope.cancel()
            overviewUiScope.cancel()
            appActionScope.cancel()
            host.stop()
        }
    }

    @Test
    fun `optimistic DONE unmount mid-RPC does not cancel agentInbox archive or drop its Undo Snackbar`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val archiveGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put("items", buildJsonArray { add(inboxItemJson("inb-1", "open")) })
                }
            }
            .handle("agentInbox.archive") {
                archiveGate.await()
                buildJsonObject { put("item", inboxItemJson("inb-1", "done", updatedAt = 2000.0)) }
            }
            .handle("agentInbox.reopen") {
                buildJsonObject { put("item", inboxItemJson("inb-1", "open", updatedAt = 3000.0)) }
            }

        val host = testHost(channel, keyByte = 2)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val stageScope = CoroutineScope(SupervisorJob() + dispatcher)
        val store = AgentInboxStore(scope = appActionScope, nowMs = { BASE_NOW_MS })
        val snackbarHostState = SnackbarHostState()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
        )

        try {
            store.load(host)
            val stageActive = AtomicBoolean(true)
            var autoBackCount = 0

            launchOverviewInboxDecision(
                launchAction = { block -> appActionScope.launch { block() } },
                perform = { store.archive(host, "inb-1") },
                reopen = { store.reopen(host, "inb-1", it) },
                successMessage = YuyuStrings.t("Archived"),
                shouldAutoBack = true,
                isStageStillActive = { stageActive.get() },
                onSettled = {},
                onAutoBack = { autoBackCount++ },
                onInlineError = {},
                onShowToast = { msg, undoLabel, onUndo ->
                    controller.show(message = msg, actionLabel = undoLabel, onAction = onUndo)
                },
            )
            advanceUntilIdle()

            // Optimistic DONE ran immediately and caused OverviewScreen to unmount the stage mid-RPC.
            assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "inb-1")?.status)
            stageActive.set(false)
            stageScope.cancel()

            // Now the archive RPC completes on the host.
            archiveGate.complete(Unit)
            advanceUntilIdle()

            // Stage was already unmounted, so onAutoBack is skipped to avoid closing a newer item,
            // while the Undo Snackbar still appears and works.
            assertEquals(0, autoBackCount)
            val undoSnackbar = snackbarHostState.currentSnackbarData
            assertNotNull(undoSnackbar)
            assertEquals("Archived", undoSnackbar?.visuals?.message)
            assertEquals("Undo", undoSnackbar?.visuals?.actionLabel)

            undoSnackbar!!.performAction()
            advanceUntilIdle()

            assertEquals(1, channel.recorded.count { it.method == "agentInbox.reopen" })
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)
        } finally {
            stageScope.cancel()
            overviewUiScope.cancel()
            appActionScope.cancel()
            host.stop()
        }
    }

    @Test
    fun `agentInbox decision failure after optimistic unmount rolls back and surfaces error Snackbar`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val answerGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put("items", buildJsonArray { add(inboxItemJson("inb-1", "open")) })
                }
            }
            .handle("agentInbox.answer") {
                answerGate.await()
                throw HostRpcException("offline", "Computer offline")
            }

        val host = testHost(channel, keyByte = 3)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val store = AgentInboxStore(scope = appActionScope, nowMs = { BASE_NOW_MS })
        val snackbarHostState = SnackbarHostState()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
        )

        try {
            store.load(host)
            val stageActive = AtomicBoolean(true)
            var inlineError: String? = null

            launchOverviewInboxDecision(
                launchAction = { block -> appActionScope.launch { block() } },
                perform = { store.answer(host, "inb-1", AgentInboxAnswer.Decline) },
                reopen = { store.reopen(host, "inb-1", it) },
                successMessage = YuyuStrings.t("Declined"),
                shouldAutoBack = true,
                isStageStillActive = { stageActive.get() },
                onSettled = {},
                onAutoBack = {},
                onInlineError = { inlineError = it },
                onShowToast = { msg, undoLabel, onUndo ->
                    controller.show(message = msg, actionLabel = undoLabel, onAction = onUndo)
                },
            )
            advanceUntilIdle()

            // Stage leaves composition due to optimistic DONE before RPC fails.
            stageActive.set(false)
            answerGate.complete(Unit)
            advanceUntilIdle()

            assertNull(inlineError)
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)
            assertEquals("Computer offline", snackbarHostState.currentSnackbarData?.visuals?.message)
            assertNull(snackbarHostState.currentSnackbarData?.visuals?.actionLabel)
        } finally {
            overviewUiScope.cancel()
            appActionScope.cancel()
            host.stop()
        }
    }

    @Test
    fun `blocking approval Undo still sends hold-off prompt after detail stage closes`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val channel = FixtureChannel()
            .handle("sessions.queue") { buildJsonObject { put("itemId", "q-undo") } }
            .respondOk("sessions.sendNow")
        val host = testHost(channel, keyByte = 4)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val stageScope = CoroutineScope(SupervisorJob() + dispatcher)
        val snackbarHostState = SnackbarHostState()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
        )

        try {
            // Simulate onAnswered closing the detail stage first, then showing the Undo Snackbar.
            stageScope.cancel()
            controller.show(
                message = YuyuStrings.t("Allow once"),
                actionLabel = YuyuStrings.t("Undo"),
                onAction = {
                    sendOverviewUndoHoldOff(
                        host = host,
                        sessionId = "sess-42",
                        onShowFeedback = { msg -> controller.show(msg) },
                    )
                },
            )
            advanceUntilIdle()

            val snackbar = snackbarHostState.currentSnackbarData
            assertNotNull(snackbar)
            assertEquals("Allow once", snackbar?.visuals?.message)
            assertEquals("Undo", snackbar?.visuals?.actionLabel)

            snackbar!!.performAction()
            advanceUntilIdle()

            val queueCalls = channel.recorded.filter { it.method == "sessions.queue" }
            assertEquals(1, queueCalls.size)
            val params = queueCalls.single().params!!.jsonObject
            assertEquals("sess-42", params["sessionId"]?.jsonPrimitive?.content)
            val contentText = params["content"]!!.jsonArray.single().jsonObject["text"]?.jsonPrimitive?.content
            assertEquals(YuyuStrings.t(OVERVIEW_UNDO_HOLD_OFF_PROMPT_KEY), contentText)
            val sendNow = channel.recorded.filter { it.method == "sessions.sendNow" }
            assertEquals(1, sendNow.size)
            assertEquals("q-undo", sendNow.single().params!!.jsonObject["itemId"]?.jsonPrimitive?.content)
            assertEquals("Undone — asked the agent to hold off", snackbarHostState.currentSnackbarData?.visuals?.message)
        } finally {
            stageScope.cancel()
            overviewUiScope.cancel()
            appActionScope.cancel()
            host.stop()
        }
    }

    @Test
    fun `hold off succeeds when sendNow returns not_found after queueing`() = runTest {
        var queueCalls = 0
        var sendNowCalls = 0
        val feedback = mutableListOf<String>()

        val result = sendOverviewUndoHoldOff(
            sendQueue = { _, _ ->
                queueCalls += 1
                "q-already-sent"
            },
            sendNow = { _, _ ->
                sendNowCalls += 1
                throw HostRpcException("not_found", "The message has already left the queue")
            },
            sessionId = "s-1",
            onShowFeedback = { feedback += it },
        )

        assertTrue(result.isSuccess)
        assertEquals(1, queueCalls)
        assertEquals(1, sendNowCalls)
        assertEquals(listOf("Undone — asked the agent to hold off"), feedback)
    }

    @Test
    fun `note delivery failure snackbar stays open and can be dismissed`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val snackbarHostState = SnackbarHostState()
        val uiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = uiScope,
            actionScope = uiScope,
        )

        try {
            controller.show(
                message = "The decision was saved, but the note wasn't sent.",
                actionLabel = "Send note",
                duration = SnackbarDuration.Indefinite,
                withDismissAction = true,
                onAction = {},
            )
            advanceUntilIdle()

            val visuals = snackbarHostState.currentSnackbarData?.visuals
            assertNotNull(visuals)
            assertEquals(SnackbarDuration.Indefinite, visuals?.duration)
            assertTrue(visuals?.withDismissAction == true)
        } finally {
            uiScope.cancel()
        }
    }

    @Test
    fun `Undo failures surface error message or Undo failed fallback and rethrow CancellationException`() = runTest {
        val feedback = mutableListOf<String>()

        val holdOffFailed = sendOverviewUndoHoldOff(
            sendQueue = { _, _ -> throw HostRpcException("offline", "Host unreachable") },
            sendNow = { _, _ -> error("sendNow must not run after a failed queue") },
            sessionId = "s-1",
            onShowFeedback = { feedback += it },
        )
        assertTrue(holdOffFailed.isFailure)
        assertEquals(listOf("Host unreachable"), feedback)

        feedback.clear()
        val holdOffBlank = sendOverviewUndoHoldOff(
            sendQueue = { _, _ -> throw IllegalStateException("   ") },
            sendNow = { _, _ -> error("sendNow must not run after a failed queue") },
            sessionId = "s-1",
            onShowFeedback = { feedback += it },
        )
        assertTrue(holdOffBlank.isFailure)
        assertEquals(listOf("Undo failed"), feedback)

        var cancellationRethrown = false
        try {
            sendOverviewUndoHoldOff(
                sendQueue = { _, _ -> throw CancellationException("cancelled") },
                sendNow = { _, _ -> error("sendNow must not run after a failed queue") },
                sessionId = "s-1",
                onShowFeedback = { feedback += it },
            )
        } catch (_: CancellationException) {
            cancellationRethrown = true
        }
        assertTrue(cancellationRethrown)

        feedback.clear()
        val reopenBlank = undoOverviewInboxDecision(
            reopen = { Result.failure(RuntimeException("")) },
            onShowFeedback = { feedback += it },
        )
        assertTrue(reopenBlank.isFailure)
        assertEquals(listOf("Undo failed"), feedback)
    }

    @Test
    fun `in-flight Undo survives leaving OverviewScreen and falls back to global toast for feedback`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val sendNowGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("sessions.queue") { buildJsonObject { put("itemId", "q-plan") } }
            .handle("sessions.sendNow") {
                sendNowGate.await()
                JsonNull
            }
        val host = testHost(channel, keyByte = 5)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val snackbarHostState = SnackbarHostState()
        val fallbackToasts = mutableListOf<Triple<String, String?, Boolean>>()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
            onFallbackToast = { msg, label, action ->
                fallbackToasts += Triple(msg, label, action != null)
            },
        )

        try {
            controller.show(
                message = "Approve plan",
                actionLabel = "Undo",
                onAction = {
                    sendOverviewUndoHoldOff(
                        host = host,
                        sessionId = "sess-plan",
                        onShowFeedback = { msg -> controller.show(msg) },
                    )
                },
            )
            advanceUntilIdle()

            // Tap Undo, then immediately leave OverviewScreen while sessions.sendNow is in flight.
            snackbarHostState.currentSnackbarData!!.performAction()
            advanceUntilIdle()
            overviewUiScope.cancel()

            // The queued hold-off finishes on appActionScope and delivers confirmation via fallback toast.
            sendNowGate.complete(Unit)
            advanceUntilIdle()

            assertEquals(1, channel.recorded.count { it.method == "sessions.queue" })
            assertEquals(1, channel.recorded.count { it.method == "sessions.sendNow" })
            assertEquals(
                listOf(Triple("Undone — asked the agent to hold off", null, false)),
                fallbackToasts,
            )

            // Showing an Undo toast after OverviewScreen already left composition also delegates to fallback.
            controller.show(
                message = "Archived",
                actionLabel = "Undo",
                onAction = {},
            )
            assertEquals(
                Triple("Archived", "Undo", true),
                fallbackToasts.last(),
            )
        } finally {
            overviewUiScope.cancel()
            appActionScope.cancel()
            host.stop()
        }
    }

    @Test
    fun `replacing an active Snackbar drops replaced Undo without cancelling an already-running Undo`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val snackbarHostState = SnackbarHostState()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
        )

        try {
            var undo1Calls = 0
            var undo2Calls = 0
            val undo2Gate = CompletableDeferred<Unit>()
            var undo2Completed = false

            // Snackbar 1 is replaced by Snackbar 2 before Undo is tapped.
            controller.show(
                message = "First",
                actionLabel = "Undo",
                onAction = { undo1Calls++ },
            )
            advanceUntilIdle()
            assertEquals("First", snackbarHostState.currentSnackbarData?.visuals?.message)

            controller.show(
                message = "Second",
                actionLabel = "Undo",
                onAction = {
                    undo2Calls++
                    undo2Gate.await()
                    undo2Completed = true
                },
            )
            advanceUntilIdle()
            assertEquals("Second", snackbarHostState.currentSnackbarData?.visuals?.message)

            // Tap Undo on Snackbar 2; while Undo 2 is in flight, show an unrelated Snackbar 3.
            snackbarHostState.currentSnackbarData!!.performAction()
            advanceUntilIdle()
            assertEquals(0, undo1Calls)
            assertEquals(1, undo2Calls)
            assertFalse(undo2Completed)

            controller.show(message = "Overview refreshed")
            advanceUntilIdle()
            assertEquals("Overview refreshed", snackbarHostState.currentSnackbarData?.visuals?.message)

            // Undo 2 must still finish uninterrupted on appActionScope.
            undo2Gate.complete(Unit)
            advanceUntilIdle()
            assertTrue(undo2Completed)
        } finally {
            overviewUiScope.cancel()
            appActionScope.cancel()
        }
    }

    @Test
    fun `AgentInboxStore rolls back optimistic state when archive or reopen is cancelled mid-RPC`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val archiveGate = CompletableDeferred<Unit>()
        val reopenGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put("items", buildJsonArray { add(inboxItemJson("inb-1", "open")) })
                }
            }
            .handle("agentInbox.archive") {
                archiveGate.await()
                buildJsonObject { put("item", inboxItemJson("inb-1", "done", updatedAt = 2000.0)) }
            }
            .handle("agentInbox.reopen") {
                reopenGate.await()
                buildJsonObject { put("item", inboxItemJson("inb-1", "open", updatedAt = 3000.0)) }
            }

        val host = testHost(channel, keyByte = 6)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        val store = AgentInboxStore(scope = storeScope, nowMs = { BASE_NOW_MS })

        try {
            store.load(host)
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)

            val archiveJob = launch(dispatcher) {
                store.archive(host, "inb-1")
            }
            advanceUntilIdle()
            assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "inb-1")?.status)

            archiveJob.cancel()
            advanceUntilIdle()
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)

            // Archive to DONE first, then cancel reopen mid-RPC and verify rollback to DONE.
            archiveGate.complete(Unit)
            assertTrue(store.archive(host, "inb-1").isSuccess)
            assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "inb-1")?.status)

            val reopenJob = launch(dispatcher) {
                store.reopen(host, "inb-1")
            }
            advanceUntilIdle()
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)

            reopenJob.cancel()
            advanceUntilIdle()
            assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "inb-1")?.status)
        } finally {
            storeScope.cancel()
            host.stop()
        }
    }

    @Test
    fun `multi-item stage preserves inline error on failure and survives manual back before Undo`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        var failAnswer = true
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put("items", buildJsonArray { add(inboxItemJson("inb-1", "open")) })
                }
            }
            .handle("agentInbox.answer") {
                if (failAnswer) throw HostRpcException("offline", "Host busy")
                buildJsonObject { put("item", inboxItemJson("inb-1", "done", updatedAt = 2000.0)) }
            }
            .handle("agentInbox.reopen") {
                buildJsonObject { put("item", inboxItemJson("inb-1", "open", updatedAt = 3000.0)) }
            }

        val host = testHost(channel, keyByte = 7)
        val appActionScope = CoroutineScope(SupervisorJob() + dispatcher)
        val overviewUiScope = CoroutineScope(SupervisorJob() + dispatcher)
        val stageScope = CoroutineScope(SupervisorJob() + dispatcher)
        val store = AgentInboxStore(scope = appActionScope, nowMs = { BASE_NOW_MS })
        val snackbarHostState = SnackbarHostState()
        val controller = OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = overviewUiScope,
            actionScope = appActionScope,
        )

        try {
            store.load(host)
            val stageActive = AtomicBoolean(true)
            var inlineError: String? = null
            var draftCleared = false
            var autoBackCount = 0
            var settledCount = 0

            // 1. Failure while stage stays mounted reports inlineError without emitting a Snackbar.
            launchOverviewInboxDecision(
                launchAction = { block -> appActionScope.launch { block() } },
                perform = { store.answer(host, "inb-1", AgentInboxAnswer.Response(text = "Ship it")) },
                reopen = { store.reopen(host, "inb-1", it) },
                successMessage = YuyuStrings.t("Sent — it'll take it from here"),
                shouldAutoBack = false,
                isStageStillActive = { stageActive.get() },
                onSettled = { settledCount++ },
                onSuccessLocalCleanup = { draftCleared = true },
                onAutoBack = { autoBackCount++ },
                onInlineError = { inlineError = it },
                onShowToast = { msg, undoLabel, onUndo ->
                    controller.show(message = msg, actionLabel = undoLabel, onAction = onUndo)
                },
            )
            advanceUntilIdle()

            assertEquals(1, settledCount)
            assertEquals("Host busy", inlineError)
            assertFalse(draftCleared)
            assertNull(snackbarHostState.currentSnackbarData)

            // 2. Retry succeeds without auto-back, clears draft, and Undo still works after manual Back.
            failAnswer = false
            inlineError = null
            launchOverviewInboxDecision(
                launchAction = { block -> appActionScope.launch { block() } },
                perform = { store.answer(host, "inb-1", AgentInboxAnswer.Response(text = "Ship it")) },
                reopen = { store.reopen(host, "inb-1", it) },
                successMessage = YuyuStrings.t("Sent — it'll take it from here"),
                shouldAutoBack = false,
                isStageStillActive = { stageActive.get() },
                onSettled = { settledCount++ },
                onSuccessLocalCleanup = { draftCleared = true },
                onAutoBack = { autoBackCount++ },
                onInlineError = { inlineError = it },
                onShowToast = { msg, undoLabel, onUndo ->
                    controller.show(message = msg, actionLabel = undoLabel, onAction = onUndo)
                },
            )
            advanceUntilIdle()

            assertEquals(2, settledCount)
            assertTrue(draftCleared)
            assertEquals(0, autoBackCount)
            assertNull(inlineError)
            assertEquals("Sent — it'll take it from here", snackbarHostState.currentSnackbarData?.visuals?.message)

            // User presses Back manually before tapping Undo.
            stageActive.set(false)
            stageScope.cancel()

            snackbarHostState.currentSnackbarData!!.performAction()
            advanceUntilIdle()

            assertEquals(1, channel.recorded.count { it.method == "agentInbox.reopen" })
            assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)
            assertEquals("Reopened in inbox", snackbarHostState.currentSnackbarData?.visuals?.message)
        } finally {
            stageScope.cancel()
            overviewUiScope.cancel()
            appActionScope.cancel()
            host.stop()
        }
    }

    companion object {
        private const val BASE_NOW_MS = 1_765_000_000_000L
    }
}
