package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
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
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.isRequestGone
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_OPEN_MS
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.overview.matchesInboxRequest
import com.anzhiyu.yuyucode.android.ui.routines.cards.routineQuickPermission
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** What a session or task waits for is read when its computer comes online, once per connection. */
class WaitingRequestReadsTest {

    private var reading by mutableStateOf(true)
    private var overviewShown by mutableStateOf(false)
    private var sheetShown by mutableStateOf(false)

    private val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val computers = mutableListOf<Computer>()

    @AfterEach
    fun tearDown() {
        storeScope.cancel()
        computers.forEach { it.host.stop() }
    }

    private val task = TaskSummary(
        id = "task-1",
        projectPath = "/work/app",
        title = "Ship",
        workflowId = "wf-1",
        workflowName = "Ship",
        status = TaskStatus.RUNNING,
        steps = listOf(TaskStepSummary(id = "s1", name = "Review", state = StepState.NEEDS_YOU)),
        needsYou = true,
        running = true,
        createdAt = 1_000.0,
        updatedAt = 2_000.0,
    )
    private val session = SessionSummary(
        id = "session-1",
        agentId = "codex",
        projectPath = "/work/app",
        title = "Session",
        status = SessionStatus.RUNNING,
        permissionCount = 1,
        createdAt = 1_000.0,
        updatedAt = 2_000.0,
    )

    /** A computer whose waiting items are known from the cache, before any connection. */
    private inner class Computer(keyByte: Byte) {
        var askReply: suspend () -> JsonElement = { buildJsonObject { put("entries", buildJsonArray {}) } }
        val channel = FixtureChannel()
            .handle("sessions.requests") { askReply() }
            .handle("tasks.get") {
                YuyuJson.encodeToJsonElement(
                    TaskView(
                        summary = task,
                        text = "Ship it",
                        pace = Pace.BALANCED,
                        workflow = Workflow(name = "Ship", steps = listOf(WorkflowStep(id = "s1", name = "Review"))),
                        workflowHash = "hash",
                    ),
                )
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Computer $keyByte", publicKey = ByteArray(32) { keyByte }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val asks get() = channel.recorded.count { it.method == "sessions.requests" }
        val taskReads get() = channel.recorded.count { it.method == "tasks.get" }

        init {
            computers += this
            become(ConnectionState.Connecting)
        }

        fun become(state: ConnectionState) = host.handleChannelMessage(ChannelMessage.State(state))

        /** The session as the computer last said it is. */
        var said = session

        /** The requests that wait on the computer now. */
        fun asks(vararg ids: String) {
            askReply = { requests(*ids) }
        }

        /** A `session.summary` event, which leaves `updatedAt` as it was. */
        fun says(store: RequestStore, count: Int) {
            said = session.copy(permissionCount = count)
            store.onSessionSummary(host, said)
        }

        // Update the host cache just as a real summary does before notifying the store.
        suspend fun reportZero(
            store: RequestStore,
            attention: SessionAttention = SessionAttention.NONE,
            origin: SessionOrigin = SessionOrigin.USER,
        ) {
            said = session.copy(permissionCount = 0, attention = attention, origin = origin)
            channel.emitEvent("session.summary", buildJsonObject {
                put("type", "session.summary")
                put("summary", YuyuJson.encodeToJsonElement(said))
            })
            assertEquals(attention, host.sessionSummary(session.id)?.attention)
            store.onSessionSummary(host, said)
        }

        fun ui(): HostUiState = host.state.value.copy(sessions = listOf(said), tasks = listOf(task))
    }

    private fun requests(vararg ids: String): JsonElement = buildJsonObject {
        put(
            "entries",
            buildJsonArray {
                for (id in ids) {
                    add(
                        YuyuJson.parseToJsonElement(
                            """
                            {
                              "kind": "tool",
                              "id": "tool-$id",
                              "title": "Run",
                              "permission": {
                                "requestId": "$id",
                                "options": [{ "id": "allow", "name": "Allow", "kind": "allow_once" }]
                              }
                            }
                            """.trimIndent(),
                        ),
                    )
                }
            },
        )
    }

    /** What Overview and "Needs you" list for the session. */
    private fun RequestStore.shows(
        computer: Computer,
        answerer: RequestAnswerer = computer.host.answers,
    ): List<WaitingRequestEntry> {
        val states = mapOf(computer.host.id to computer.ui())
        val answers = mapOf(computer.host.id to answerer.state.value)
        return collectEntries(listOf(computer.host), states, answers).filter { it.sessionId == session.id }
    }

    private fun RequestStore.ids(computer: Computer) = shows(computer).map { it.request?.answerKey }

    private fun check(
        vararg shown: Computer,
        block: suspend (store: RequestStore, recompose: () -> Unit) -> Unit,
    ) = runTest {
        val store = RequestStore(storeScope, hostById = { id -> shown.firstOrNull { it.host.id == id }?.host })
        fun states() = shown.associate { it.host.id to it.ui() }
        var hostStates by mutableStateOf(states())
        withComposition(
            content = {
                WaitingRequestReads(
                    store,
                    shown.map { it.host },
                    hostStates,
                    reading = reading,
                    overviewShown = overviewShown,
                    sheetShown = sheetShown,
                )
            },
        ) { pumpFrame ->
            block(store) {
                hostStates = states()
                pumpFrame()
                pumpFrame()
            }
        }
    }

    @Test
    fun `cached waiting items are read once their computer connects`() {
        val computer = Computer(1)
        check(computer) { store, recompose ->
            assertEquals(0, computer.asks)
            assertEquals(0, computer.taskReads)

            computer.become(ConnectionState.Online)
            recompose()

            assertNotNull(store.state.value.asksByKey["${computer.host.id}/session-1"])
            assertNotNull(store.state.value.taskViewFor(computer.host.id, "task-1"))
            recompose()
            assertEquals(1, computer.asks)
            assertEquals(1, computer.taskReads)
        }
    }

    @Test
    fun `computers that connect one after another are each read once`() {
        val first = Computer(1)
        val second = Computer(2)
        check(first, second) { _, recompose ->
            first.become(ConnectionState.Online)
            recompose()
            assertEquals(listOf(1, 1, 0, 0), listOf(first.asks, first.taskReads, second.asks, second.taskReads))

            second.become(ConnectionState.Online)
            recompose()
            assertEquals(listOf(1, 1, 1, 1), listOf(first.asks, first.taskReads, second.asks, second.taskReads))
        }
    }

    @Test
    fun `a new connection reads again and keeps what is shown until then`() {
        val computer = Computer(1)
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()

            computer.become(ConnectionState.Reconnecting)
            recompose()
            assertNotNull(store.state.value.asksByKey["${computer.host.id}/session-1"])
            assertNotNull(store.state.value.taskViewFor(computer.host.id, "task-1"))
            assertEquals(1, computer.asks)

            computer.become(ConnectionState.Online)
            recompose()
            assertEquals(2, computer.asks)
            assertEquals(2, computer.taskReads)
        }
    }

    @Test
    fun `a read that dies with its connection does not swallow the next one`() {
        val computer = Computer(1)
        val firstReply = CompletableDeferred<JsonElement>()
        val reply = computer.askReply
        computer.askReply = { firstReply.await() }
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()
            computer.askReply = reply
            computer.become(ConnectionState.Reconnecting)
            recompose()
            computer.become(ConnectionState.Online)
            recompose()

            firstReply.completeExceptionally(HostRpcException("closed", "closed"))
            recompose()

            assertEquals(2, computer.asks)
            assertNotNull(store.state.value.asksByKey["${computer.host.id}/session-1"])
        }
    }

    @Test
    fun `a request has ended only once its computer says so`() {
        val computer = Computer(1)
        computer.asks("first", "second")
        check(computer) { store, recompose ->
            val host = computer.host
            assertFalse(store.hasEnded(host, session.id, "second"))
            computer.become(ConnectionState.Online)
            recompose()
            assertFalse(store.hasEnded(host, session.id, "second"))

            // Another device answers the second one.
            computer.asks("first")
            computer.says(store, 0)
            computer.says(store, 1)
            recompose()
            assertTrue(store.hasEnded(host, session.id, "second"))
            assertFalse(store.hasEnded(host, session.id, "first"))

            computer.become(ConnectionState.Reconnecting)
            recompose()
            assertFalse(store.hasEnded(host, session.id, "second"))
            assertTrue(computer.channel.recorded.none { it.method == "permissions.respond" })
        }
    }

    @Test
    fun `a request replaced by another is read again although nothing else changed`() {
        val computer = Computer(1)
        computer.asks("first")
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()
            assertEquals(listOf("first"), store.ids(computer))
            computer.says(store, 1)
            assertEquals(1, computer.asks)

            // Another page is open; the list of sessions never shows the moment with none waiting.
            reading = false
            recompose()
            computer.asks("second")
            computer.says(store, 0)
            computer.says(store, 1)
            assertEquals(listOf("second"), store.ids(computer))

            reading = true
            recompose()
            assertEquals(listOf("second"), store.ids(computer))
        }
    }

    @Test
    fun `answering A during the read of B refreshes once even when the UI misses the count change`() {
        val computer = Computer(1)
        computer.asks("A")
        check(computer) { store, recompose ->
            val host = computer.host
            computer.become(ConnectionState.Online)
            recompose()
            computer.says(store, 1)
            assertEquals(listOf("A"), store.ids(computer))
            val epoch = host.state.value.connectionEpoch

            // No frame between the two summaries. The timestamp and final count stay the same.
            val both = CompletableDeferred<JsonElement>()
            val beforeReceipt = CompletableDeferred<JsonElement>()
            val afterReceipt = CompletableDeferred<JsonElement>()
            computer.askReply = { both.await() }
            computer.says(store, 2)
            computer.says(store, 1)
            computer.askReply = { beforeReceipt.await() }
            both.complete(requests("A", "B"))
            assertEquals(3, computer.asks)
            val tap = storeScope.async { store.waitUntilCurrent(host, session.id, epoch) }
            assertFalse(tap.isCompleted)

            store.invalidateSession(host.id, session.id)
            assertTrue(tap.isCompleted)
            assertFalse(tap.await())
            assertFalse("${host.id}/${session.id}" in store.answerSessions.value)
            assertEquals(3, computer.asks)
            computer.askReply = { afterReceipt.await() }
            beforeReceipt.complete(requests("B"))
            assertEquals(4, computer.asks)
            assertEquals(listOf("A"), store.ids(computer))
            assertFalse(store.isCurrent(host, session.id, epoch))

            afterReceipt.complete(YuyuJson.parseToJsonElement(
                """{"entries":[{"kind":"tool","id":"tool-B","title":"Shell","toolKind":"execute",
                    "rawInput":"pnpm test","permission":{"requestId":"B","options":[
                        {"id":"allow","name":"Allow","kind":"allow_once"},
                        {"id":"deny","name":"Deny","kind":"reject_once"}
                    ]}}]}""",
            ))
            recompose()
            val hidden = SessionAnswers(hidden = setOf("A"))
            val items = store.collectEntries(
                listOf(host), mapOf(host.id to computer.ui()), mapOf(host.id to mapOf(session.id to hidden)),
            ).filter { it.sessionId == session.id }
            assertEquals(listOf("B"), items.map { it.request?.answerKey })
            assertTrue(store.waitUntilCurrent(host, session.id, epoch))
            assertEquals("B", routineQuickPermission(items.mapNotNull { it.request })?.answerKey)
            assertEquals(4, computer.asks)
        }
    }

    @Test
    fun `the second visible approval joins the refresh after answering the first`() = runTest {
        for (remaining in listOf("B", "replacement", null)) {
            val computer = Computer(1)
            val host = computer.host
            val store = RequestStore(storeScope, hostById = { host })
            computer.channel.respondOk("permissions.respond")
            computer.become(ConnectionState.Online)
            computer.asks("A", "B")
            computer.says(store, 2)
            val epoch = host.state.value.connectionEpoch
            fun waiting() = store.state.value.waitingRequestsFor(host.id, session.id)
            val (first, second) = waiting()
            val refresh = CompletableDeferred<JsonElement>()
            computer.askReply = { refresh.await() }
            assertTrue(host.answers.answer(session.id, first, "allow_once", onAnsweredSuspend = {
                store.invalidateSession(host.id, session.id)
            }))
            assertEquals(listOf("B"), store.ids(computer))
            assertFalse(store.isCurrent(host, session.id, epoch))
            assertTrue(host.answers.answer(
                session.id, second, "allow_once",
                awaitCurrent = { store.waitUntilCurrent(host, session.id, epoch) },
                beforeSend = { store.isCurrent(host, session.id, epoch) && matchesInboxRequest(second, waiting()) },
            ))
            assertTrue(host.answers.isSending(session.id, "B"))
            assertEquals(1, computer.channel.recorded.count { it.method == "permissions.respond" })
            if (remaining == null) refresh.completeExceptionally(HostRpcException("closed", "closed"))
            else refresh.complete(requests(remaining))
            assertFalse(host.answers.isSending(session.id, "B"))
            assertEquals(2, computer.asks)
            assertEquals(if (remaining == "B") 2 else 1, computer.channel.recorded.count { it.method == "permissions.respond" })
            assertEquals(remaining == "B", host.answers.of(session.id).hides(second))
        }
    }

    @Test
    fun `an idle session still waiting reads once on success and not again at zero`() {
        val computer = Computer(1)
        computer.asks("A")
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()
            assertEquals(1, computer.asks)
            computer.asks("B")
            store.invalidateSession(computer.host.id, session.id)
            recompose()
            assertEquals(listOf("B"), store.ids(computer))
            assertEquals(2, computer.asks)
            computer.says(store, 0)
            store.invalidateSession(computer.host.id, session.id)
            recompose()
            assertEquals(2, computer.asks)
            assertNull(store.state.value.asksByKey["${computer.host.id}/${session.id}"])
        }
    }

    private val folderQuestion = YuyuJson.parseToJsonElement(
        """{"entries":[{"kind":"project_mcp","id":"B","instructions":true}]}""",
    )

    @Test
    fun `answer receipt during a zero-count folder question read keeps the next card`() {
        val computer = Computer(1)
        computer.asks("A")
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()
            computer.says(store, 1)
            val early = CompletableDeferred<JsonElement>()
            computer.askReply = { early.await() }
            computer.reportZero(store, SessionAttention.PERMISSION)
            recompose()
            assertEquals(2, computer.asks)
            store.invalidateSession(computer.host.id, session.id)
            computer.askReply = { folderQuestion }
            early.complete(requests("A"))
            recompose()
            assertEquals(listOf("B"), store.ids(computer))
            assertEquals(3, computer.asks)
        }
    }

    @Test
    fun `an idle zero-count session refreshes only when it still needs the user`() = runTest {
        val computer = Computer(1)
        val host = computer.host
        val store = RequestStore(storeScope, hostById = { host })
        computer.become(ConnectionState.Online)
        computer.askReply = { folderQuestion }
        computer.reportZero(store, SessionAttention.PERMISSION)
        store.invalidateSession(host.id, session.id)
        assertEquals(1, computer.asks)
        assertEquals(listOf("B"), store.ids(computer))

        computer.reportZero(store)
        store.invalidateSession(host.id, session.id)
        assertEquals(1, computer.asks)
    }

    @Test
    fun `target conflict rereads the same Bot chat once in Overview and Needs you before a new approval`() = runTest {
        for (inbox in listOf(true, false)) for (register in listOf(true, false)) {
            val computer = Computer(1)
            val host = computer.host
            val store = RequestStore(storeScope, hostById = { host })
            computer.said = session.copy(origin = SessionOrigin.BOT_MAIN, attention = SessionAttention.PERMISSION)
            computer.become(ConnectionState.Online)
            host.holdPrepared(computer.said, session.id)
            val epoch = host.state.value.connectionEpoch
            val first = if (register) null else 1L
            val next = if (register) 1L else 2L
            var revision = first
            computer.askReply = {
                buildJsonObject {
                    put("entries", buildJsonArray {
                        add(buildJsonObject {
                            put("kind", "bot_target_access")
                            put("id", "target")
                            put("requestedProjectPath", "/repo")
                            put("requestedFolder", register)
                            put("grantsChecked", true)
                            put("level", "commands")
                            put("existingFolderGrantLevel", "write")
                            if (revision == first) put("existingComputerGrantLevel", "full")
                            revision?.let { put("grantRevision", it) }
                        })
                    })
                }
            }
            val method = "sessions.answerBotTargetAccess"
            fun sent() = computer.channel.recorded.filter { it.method == method }.map { it.params }
            computer.channel.handle(method) {
                if (sent().size == 1) {
                    revision = next
                    throw HostRpcException("conflict", "Access changed")
                }
                null
            }
            fun waiting() = store.state.value.waitingRequestsFor(host.id, session.id)
            var answered = 0
            val answerer = RequestAnswerer(
                client = host.client, scope = storeScope, mayAuthorize = { _, _ -> true }, computerName = { "Mac" },
                currentRequest = { _, id -> waiting().singleOrNull { it.answerKey == id } },
                refreshRequests = { store.rereadSession(host, it) },
            )
            fun approve(card: ThreadRequest.BotTargetAccess, level: BotGrantLevel) {
                val summary = buildBotTargetAccessCardSummary(card.entry, level)
                answerer.answerWithFallback(
                    trackingSessionId = session.id, targetSessionId = session.id, request = card,
                    decision = "allow_permanent",
                    payload = mapOf(
                        "level" to level, "registerProject" to register, "grantPreview" to summary.preview,
                        "projectMode" to BotHostProjectMode.SELECTED_PROJECTS, "projectPaths" to listOf("/repo"),
                    ),
                    awaitCurrent = if (inbox) suspend { store.waitUntilCurrent(host, session.id, epoch) } else null,
                    beforeSend = if (inbox) {
                        { store.isCurrent(host, session.id, epoch) && matchesInboxRequest(card, waiting()) }
                    } else null,
                    onAnswered = { answered++ },
                )
            }
            lateinit var selection: MutableState<BotGrantLevel>
            withComposition(content = {
                WaitingRequestReads(
                    store, listOf(host), mapOf(host.id to computer.ui()), reading = true,
                    overviewShown = inbox, sheetShown = !inbox,
                )
                val snapshot by store.state.collectAsState()
                val card = snapshot.waitingRequestsFor(host.id, session.id).singleOrNull() as? ThreadRequest.BotTargetAccess
                if (card != null) selection = rememberTargetGrantLevel(card.entry)
            }) { pump ->
                pump()
                val old = store.shows(computer, answerer).single().request as ThreadRequest.BotTargetAccess
                assertEquals(1, computer.asks)
                assertTrue(store.isCurrent(host, session.id, epoch))
                assertEquals(first, old.entry.grantRevision)
                selection.value = BotGrantLevel.READ
                pump()
                assertTrue(buildBotTargetAccessCardSummary(old.entry, selection.value).preview!!.computer)
                if (!register) revision = next
                approve(old, selection.value)
                pump()
                pump()
                assertEquals(2, computer.asks)
                assertEquals(0, answered)
                assertTrue(store.isCurrent(host, session.id, epoch))
                assertEquals(first?.let { JsonPrimitive(it) }, sent().single()["grantRevision"])
                assertEquals(JsonPrimitive("read"), sent().single()["level"])
                assertEquals(if (register) JsonPrimitive(true) else null, sent().single()["registerProject"])
                val state = answerer.state.value.getValue(session.id)
                assertFalse(state.hides(old))
                assertNotNull(state.failure(old))
                val fresh = store.shows(computer, answerer).single().request as ThreadRequest.BotTargetAccess
                assertEquals(next, fresh.entry.grantRevision)
                assertNull(fresh.entry.existingComputerGrantLevel)
                assertEquals(BotGrantLevel.COMMANDS, selection.value)
                approve(old, BotGrantLevel.READ)
                assertEquals(1, sent().size)
                approve(fresh, selection.value)
                assertEquals(1, answered)
                assertEquals(
                    listOf(first?.let { JsonPrimitive(it) }, JsonPrimitive(next)),
                    sent().map { it["grantRevision"] },
                )
                assertEquals(JsonPrimitive("commands"), sent().last()["level"])
                assertEquals(2, computer.asks)
                assertEquals(computer.said.updatedAt, host.sessionSummary(session.id)?.updatedAt)
                assertEquals(1, host.sessionSummary(session.id)?.permissionCount)
                assertEquals(epoch, host.state.value.connectionEpoch)
            }
        }
    }

    @Test
    fun `a bot main chat can have requests in flight outside its own count`() = runTest {
        val computer = Computer(1)
        val host = computer.host
        val store = RequestStore(storeScope, hostById = { host })
        computer.become(ConnectionState.Online)
        computer.asks("A")
        computer.says(store, 1)
        val early = CompletableDeferred<JsonElement>()
        computer.askReply = { early.await() }
        computer.reportZero(store, origin = SessionOrigin.BOT_MAIN)
        assertEquals(2, computer.asks)
        store.invalidateSession(host.id, session.id)
        computer.asks("B")
        early.complete(requests("A"))
        assertEquals(listOf("B"), store.state.value.waitingRequestsFor(host.id, session.id).map { it.answerKey })
        assertEquals(3, computer.asks)
    }

    @Test
    fun `clearing or removing a session with a refresh pending drops its reply and the refresh`() {
        for (remove in listOf(false, true)) {
            val computer = Computer(if (remove) 1 else 2)
            val late = CompletableDeferred<JsonElement>()
            computer.askReply = { late.await() }
            check(computer) { store, recompose ->
                computer.become(ConnectionState.Online)
                recompose()
                store.invalidateSession(computer.host.id, session.id)
                if (remove) store.removeHost(computer.host.id) else computer.says(store, 0)
                late.complete(requests("late"))
                assertEquals(1, computer.asks)
                val key = "${computer.host.id}/${session.id}"
                assertNull(store.state.value.asksByKey[key])
                assertFalse(key in store.answerSessions.value)
            }
        }
    }

    @Test
    fun `a queued read cannot follow a disconnect or an account switch`() = runTest {
        for (disconnect in listOf(true, false)) {
            val computer = Computer(1)
            val host = computer.host
            var active = host
            val store = RequestStore(storeScope, hostById = { active })
            val late = CompletableDeferred<JsonElement>()
            computer.askReply = { late.await() }
            computer.become(ConnectionState.Online)
            computer.says(store, 1)
            store.invalidateSession(host.id, session.id)
            if (disconnect) {
                computer.become(ConnectionState.Reconnecting)
            } else {
                active = Computer(1).host
            }
            late.complete(requests("late"))
            assertEquals(1, computer.asks)
            assertNull(store.state.value.asksByKey["${host.id}/${session.id}"])
            assertFalse(store.isCurrent(host, session.id, host.state.value.connectionEpoch))
        }
    }

    @Test
    fun `one of two answered elsewhere leaves the list although nothing else changed`() {
        val computer = Computer(1)
        computer.asks("tests", "status")
        check(computer) { store, recompose ->
            computer.said = session.copy(permissionCount = 2)
            computer.become(ConnectionState.Online)
            recompose()
            assertEquals(setOf("tests", "status"), store.ids(computer).toSet())

            // By the list of sessions alone, as after an event was missed.
            computer.asks("status")
            computer.said = session.copy(permissionCount = 1)
            recompose()
            assertEquals(listOf("status"), store.ids(computer))
            assertEquals(2, computer.asks)

            // By the event alone, as while the app shows nothing.
            reading = false
            recompose()
            computer.says(store, 2)
            computer.asks("other")
            computer.says(store, 1)
            assertEquals(listOf("other"), store.ids(computer))
        }
    }

    @Test
    fun `Overview and Needs you read again each time they come up, the app's return does too`() {
        val computer = Computer(1)
        computer.asks("first")
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()

            computer.asks("second")
            overviewShown = true
            recompose()
            assertEquals(listOf("second"), store.ids(computer))
            assertEquals(2, computer.asks)

            computer.asks("third")
            sheetShown = true
            recompose()
            assertEquals(listOf("third"), store.ids(computer))
            assertEquals(3, computer.asks)

            computer.asks("fourth")
            store.rereadSessionAsks(
                store.collectAskTargets(listOf(computer.host), mapOf(computer.host.id to computer.ui())),
            )
            assertEquals(listOf("fourth"), store.ids(computer))
        }
    }

    @Test
    fun `a read from before the change is not shown, and is done again`() {
        val computer = Computer(1)
        val early = CompletableDeferred<JsonElement>()
        computer.askReply = { early.await() }
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()
            store.rereadSession(computer.host, session.id)

            // The second read is held, so that what the first one brought would stay on show.
            val late = CompletableDeferred<JsonElement>()
            computer.askReply = { late.await() }
            early.complete(requests("first"))
            recompose()
            assertEquals(2, computer.asks)
            assertNull(store.state.value.asksByKey["${computer.host.id}/${session.id}"])

            late.complete(requests("second"))
            recompose()
            assertEquals(listOf("second"), store.ids(computer))
        }
    }

    @Test
    fun `what a read puts in place of the shown request holds answers, the same request does not`() {
        val computer = Computer(1)
        computer.asks("first")
        var time = 1_000L
        val pause = AnswerPause { time }
        check(computer) { store, recompose ->
            fun show() {
                val entries = store.shows(computer)
                pause.show(entries.firstOrNull()?.answerable(), entries.map { it.id })
            }
            computer.become(ConnectionState.Online)
            recompose()
            show()
            assertTrue(pause.active)
            time += ANSWER_PAUSE_OPEN_MS
            val openCount = pause.count
            val before = store.shows(computer).map { it.id }

            overviewShown = true
            recompose()
            show()
            assertEquals(2, computer.asks)
            assertEquals(before, store.shows(computer).map { it.id })
            assertEquals(openCount, pause.count)

            computer.asks("second")
            sheetShown = true
            recompose()
            show()
            assertTrue(pause.active)
            time += ANSWER_PAUSE_MS

            // The page may also see the moment with none waiting.
            computer.asks("third")
            computer.says(store, 0)
            show()
            assertFalse(pause.active)
            computer.says(store, 1)
            show()
            assertEquals(listOf("third"), store.ids(computer))
            assertTrue(pause.active)
        }
    }

    @Test
    fun `a request shown on a widget or notification is gone once others were read without it`() {
        val computer = Computer(1)
        computer.asks("status")
        check(computer) { store, recompose ->
            computer.become(ConnectionState.Online)
            recompose()
            val waiting = store.state.value.waitingRequestsFor(computer.host.id, session.id)
            assertTrue(isRequestGone("tests", waiting))
            assertFalse(isRequestGone("status", waiting))
            assertFalse(isRequestGone(null, waiting))
            assertFalse(isRequestGone("tests", emptyList()))
        }
    }
}
