package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.SessionSnapshot
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionTaskRef
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadState
import com.anzhiyu.yuyucode.kit.model.UnsentMessage
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File

class HostModelDeleteSessionDraftsTest {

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

    private fun sampleHost(
        channel: FixtureChannel,
        drafts: DraftStore,
        deviceCache: DeviceCache? = null,
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = "WorkPC",
            publicKey = ByteArray(32) { 21 },
        ),
        channel = channel,
        deviceCache = deviceCache,
        dispatcher = Dispatchers.Unconfined,
        drafts = drafts,
    )

    private fun tearDownHost(
        host: HostModel,
        drafts: DraftStore,
        cache: DeviceCache? = null,
    ) {
        host.stop()
        drafts.flushNow()
        drafts.stopWriting()
        cache?.let {
            it.flushNow()
            it.stopWriting()
            it.close()
        }
    }

    private fun sampleSummary(
        id: String,
        parentId: String? = null,
        origin: SessionOrigin = SessionOrigin.USER,
        taskId: String? = null,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work/demo",
        title = "Session $id",
        status = SessionStatus.READY,
        parentId = parentId,
        origin = origin,
        task = taskId?.let { SessionTaskRef(taskId = it, stepId = id, roundId = "round-1") },
        createdAt = 1_000.0,
        updatedAt = 1_000.0,
    )

    private fun channelWithSessions(
        sessions: List<SessionSummary>,
        onDelete: suspend () -> Unit = {},
    ): FixtureChannel = FixtureChannel()
        .handle("sessions.list") { YuyuJson.encodeToJsonElement(sessions) }
        .handle("projects.list") { buildJsonArray {} }
        .handle("projects.noProject") { JsonNull }
        .handle("agents.list") { buildJsonArray {} }
        .handle("agents.options") { buildJsonArray {} }
        .handle("tasks.list") { buildJsonArray {} }
        .handle("bots.list") { buildJsonArray {} }
        .handle("providers.list") { buildJsonArray {} }
        .handle("agentProviders.listAll") { buildJsonObject {} }
        .handle("sessions.delete") {
            onDelete()
            JsonNull
        }

    private fun unsentText(id: String, text: String, createdAt: Long = 100L): UnsentMessage =
        UnsentMessage(
            id = id,
            text = text,
            content = listOf(UserContent.Text(text)),
            createdAt = createdAt,
        )

    private fun cachedThread(id: String): ThreadState = ThreadState.fromSnapshot(
        SessionSnapshot(
            session = buildJsonObject {
                put("id", id)
                put("agentId", "claude-code")
                put("projectPath", "/work/demo")
                put("status", "ready")
                put("title", "Session $id")
                put("createdAt", 1_000.0)
                put("updatedAt", 1_000.0)
                put("origin", "user")
                put("queue", buildJsonArray {})
                put("queuePaused", false)
            },
            entries = emptyList(),
            seq = 1,
        ),
    )

    private fun seedSessionTree(): List<SessionSummary> = listOf(
        sampleSummary("parent"),
        sampleSummary("child", parentId = "parent"),
        sampleSummary("grandchild", parentId = "child"),
        sampleSummary("other"),
    )

    @Test
    fun `deleteSession preserves parent and sub-session drafts on disk and in SessionModel when RPC fails`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val deleteGate = CompletableDeferred<Unit>()
        val channel = channelWithSessions(
            sessions = seedSessionTree(),
            onDelete = { deleteGate.await() },
        )
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("parent", "child", "grandchild")) cache.save(cachedThread(id), host.id)
            cache.flushNow()

            val parentModel = host.sessionModel("parent")
            parentModel.updateDraft("unsent parent draft")
            parentModel.addAnnotation(quote = "quoted line", note = "follow up")
            parentModel.adoptPreSessionDraft(
                text = "",
                attachments = listOf(
                    Attachment(id = "draft-image", type = "image", name = "draft.png", mimeType = "image/png"),
                ),
                unsent = listOf(unsentText("u-parent", "queued parent message")),
            )

            val childModel = host.sessionModel("child")
            childModel.updateDraft("unsent child draft")

            val grandchildModel = host.sessionModel("grandchild")
            grandchildModel.updateDraft("unsent grandchild draft")

            val otherModel = host.sessionModel("other")
            otherModel.updateDraft("unrelated session draft")

            drafts.flushNow()

            // Trigger immediate optimistic delete while RPC remains in flight.
            host.deleteSession("parent")

            assertEquals(setOf("other"), host.state.value.sessions.map { it.id }.toSet())
            assertNotNull(cache.thread("parent", host.id))
            assertNotNull(cache.thread("child", host.id))
            assertFalse(parentModel.isScopeActive)
            assertFalse(childModel.isScopeActive)
            assertFalse(grandchildModel.isScopeActive)
            assertTrue(otherModel.isScopeActive)

            // Drafts must NOT be wiped before the host confirms deletion.
            drafts.flushNow()
            val duringFlightStore = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
            assertEquals("unsent parent draft", duringFlightStore.read(host.id, "parent")?.text)
            assertEquals(listOf("u-parent"), duringFlightStore.read(host.id, "parent")?.unsent?.map { it.id })
            assertEquals("unsent child draft", duringFlightStore.read(host.id, "child")?.text)
            assertEquals("unsent grandchild draft", duringFlightStore.read(host.id, "grandchild")?.text)
            assertEquals("unrelated session draft", duringFlightStore.read(host.id, "other")?.text)

            // Fail sessions.delete and verify rollback restores summaries and keeps every draft intact.
            deleteGate.completeExceptionally(HostRpcException("offline", "Computer is offline"))
            drafts.flushNow()
            cache.flushNow()

            assertEquals(
                setOf("parent", "child", "grandchild", "other"),
                host.state.value.sessions.map { it.id }.toSet(),
            )
            assertNotNull(cache.thread("parent", host.id))
            assertNotNull(cache.thread("child", host.id))
            assertEquals("Computer is offline", host.state.value.actionError)

            val afterRollbackStore = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
            assertEquals("unsent parent draft", afterRollbackStore.read(host.id, "parent")?.text)
            assertEquals(1, afterRollbackStore.read(host.id, "parent")?.annotations?.size)
            assertEquals(
                listOf("draft-image"),
                afterRollbackStore.read(host.id, "parent")?.attachments?.map { it.id },
            )
            assertEquals(listOf("u-parent"), afterRollbackStore.read(host.id, "parent")?.unsent?.map { it.id })
            assertEquals("unsent child draft", afterRollbackStore.read(host.id, "child")?.text)
            assertEquals("unsent grandchild draft", afterRollbackStore.read(host.id, "grandchild")?.text)
            assertEquals("unrelated session draft", afterRollbackStore.read(host.id, "other")?.text)

            // Re-opening sessions after rollback restores all drafts into fresh SessionModels.
            val reopenedParent = host.sessionModel("parent")
            assertEquals("unsent parent draft", reopenedParent.state.value.draft)
            assertEquals(1, reopenedParent.state.value.annotations.size)
            assertEquals(listOf("draft-image"), reopenedParent.state.value.attachments.map { it.id })
            assertEquals(listOf("u-parent"), reopenedParent.state.value.unsent.map { it.id })
            assertEquals("unsent child draft", host.sessionModel("child").state.value.draft)
            assertEquals("unsent grandchild draft", host.sessionModel("grandchild").state.value.draft)
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `deleteSession clears parent and sub-session drafts only after RPC succeeds while preserving unrelated drafts`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val deleteGate = CompletableDeferred<Unit>()
        val channel = channelWithSessions(
            sessions = seedSessionTree(),
            onDelete = { deleteGate.await() },
        )
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("parent", "child", "grandchild", "other")) {
                cache.save(cachedThread(id), host.id)
            }
            cache.flushNow()

            host.sessionModel("parent").updateDraft("parent draft")
            host.sessionModel("child").updateDraft("child draft")
            host.sessionModel("grandchild").updateDraft("grandchild draft")
            host.sessionModel("other").updateDraft("other draft")
            drafts.flushNow()

            host.deleteSession("parent")

            // Still present while in flight.
            assertNotNull(cache.thread("parent", host.id))
            assertNotNull(cache.thread("child", host.id))
            assertEquals("parent draft", host.readDraft("parent")?.text)
            assertEquals("child draft", host.readDraft("child")?.text)
            assertEquals("grandchild draft", host.readDraft("grandchild")?.text)

            // Confirm deletion on host.
            deleteGate.complete(Unit)
            drafts.flushNow()
            cache.flushNow()

            assertEquals(setOf("other"), host.state.value.sessions.map { it.id }.toSet())
            assertNull(cache.thread("parent", host.id))
            assertNull(cache.thread("child", host.id))
            assertNull(cache.thread("grandchild", host.id))
            assertNotNull(cache.thread("other", host.id))
            assertNull(host.readDraft("parent"))
            assertNull(host.readDraft("child"))
            assertNull(host.readDraft("grandchild"))
            assertEquals("other draft", host.readDraft("other")?.text)

            // Confirm disk persistence matches cleared state.
            val reloadedStore = DraftStore(tempDir, delayMillis = 0L)
            assertNull(reloadedStore.read(host.id, "parent"))
            assertNull(reloadedStore.read(host.id, "child"))
            assertNull(reloadedStore.read(host.id, "grandchild"))
            assertEquals("other draft", reloadedStore.read(host.id, "other")?.text)
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `confirmed task removal clears its step thread caches only`(@TempDir tempDir: File) = runBlocking {
        val channel = channelWithSessions(listOf(sampleSummary("other")))
            .handle("tasks.list") {
                YuyuJson.encodeToJsonElement(
                    listOf(
                        TaskSummary(
                            id = "task-1",
                            projectPath = "/work/demo",
                            title = "Task 1",
                            workflowId = "workflow-1",
                            workflowName = "Workflow 1",
                            steps = listOf(
                                TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1"),
                                TaskStepSummary(id = "step-2", name = "Step 2", sessionId = "step-2"),
                            ),
                        ),
                    ),
                )
            }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            assertEquals(setOf("other"), host.state.value.sessions.map { it.id }.toSet())
            for (id in listOf("step-1", "step-2", "other")) cache.save(cachedThread(id), host.id)
            cache.flushNow()

            channel.emitEvent(
                "task.removed",
                buildJsonObject {
                    put("type", "task.removed")
                    put("taskId", "task-1")
                },
            )
            cache.flushNow()

            assertEquals(setOf("other"), host.state.value.sessions.map { it.id }.toSet())
            assertNull(cache.thread("step-1", host.id))
            assertNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `dust-dissolve hold commit settle preserves drafts on failure and clears tree drafts on confirmation`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val channel = channelWithSessions(sessions = seedSessionTree())
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        val host = sampleHost(channel, drafts)
        try {
            host.refreshAll()

            host.sessionModel("parent").updateDraft("parent dust draft")
            host.sessionModel("child").updateDraft("child dust draft")
            host.sessionModel("grandchild").updateDraft("grandchild dust draft")
            host.sessionModel("other").updateDraft("other dust draft")
            drafts.flushNow()

            // 1. Failure after commit restores summaries and keeps all drafts intact.
            val (tokenAfterCommit, heldIds) = host.holdDeleteSession("parent")
            assertEquals(setOf("parent", "child", "grandchild"), heldIds)
            host.commitDeleteSession("parent", tokenAfterCommit)
            assertEquals(setOf("other"), host.state.value.sessions.map { it.id }.toSet())
            assertEquals("parent dust draft", host.readDraft("parent")?.text)
            assertEquals("child dust draft", host.readDraft("child")?.text)
            assertEquals("grandchild dust draft", host.readDraft("grandchild")?.text)

            host.settleDeleteSession("parent", tokenAfterCommit, deleted = false)
            drafts.flushNow()
            assertEquals(
                setOf("parent", "child", "grandchild", "other"),
                host.state.value.sessions.map { it.id }.toSet(),
            )
            assertEquals("parent dust draft", DraftStore(tempDir, delayMillis = 0L).read(host.id, "parent")?.text)
            assertEquals("child dust draft", DraftStore(tempDir, delayMillis = 0L).read(host.id, "child")?.text)
            assertEquals("grandchild dust draft", DraftStore(tempDir, delayMillis = 0L).read(host.id, "grandchild")?.text)

            // 2. Failure before commit (while holding) leaves summaries and drafts untouched even if a late commit fires.
            val (tokenBeforeCommit, _) = host.holdDeleteSession("parent")
            host.settleDeleteSession("parent", tokenBeforeCommit, deleted = false)
            host.commitDeleteSession("parent", tokenBeforeCommit)
            assertEquals(
                setOf("parent", "child", "grandchild", "other"),
                host.state.value.sessions.map { it.id }.toSet(),
            )
            assertEquals("parent dust draft", host.readDraft("parent")?.text)
            assertEquals("child dust draft", host.readDraft("child")?.text)

            // 3. Host emits session.removed for parent while holding (setting hostConfirmed=true so commitDelete pops
            // HostCache.pendingDeletes before settleDeleteSession runs): child & grandchild drafts still clear on settle.
            val (tokenConfirmedDuringHold, _) = host.holdDeleteSession("parent")
            channel.emitEvent(
                "session.removed",
                buildJsonObject {
                    put("sessionId", "parent")
                    put("rev", 10)
                },
            )
            host.commitDeleteSession("parent", tokenConfirmedDuringHold)
            assertEquals(setOf("other"), host.state.value.sessions.map { it.id }.toSet())
            assertEquals("child dust draft", host.readDraft("child")?.text)
            assertEquals("grandchild dust draft", host.readDraft("grandchild")?.text)

            host.settleDeleteSession("parent", tokenConfirmedDuringHold, deleted = true)
            drafts.flushNow()
            val reloadedStore = DraftStore(tempDir, delayMillis = 0L)
            assertNull(reloadedStore.read(host.id, "parent"))
            assertNull(reloadedStore.read(host.id, "child"))
            assertNull(reloadedStore.read(host.id, "grandchild"))
            assertEquals("other dust draft", reloadedStore.read(host.id, "other")?.text)
        } finally {
            tearDownHost(host, drafts)
        }
    }

    @Test
    fun `editing a re-opened session while delete is in flight keeps newest edit on rollback and cleans up on success`(
        @TempDir tempDir: File,
    ) = runBlocking {
        var attempt = 0
        val firstGate = CompletableDeferred<Unit>()
        val secondGate = CompletableDeferred<Unit>()
        val channel = channelWithSessions(
            sessions = seedSessionTree(),
            onDelete = {
                attempt += 1
                if (attempt == 1) firstGate.await() else secondGate.await()
            },
        )
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        val host = sampleHost(channel, drafts)
        try {
            host.refreshAll()
            host.sessionModel("parent").updateDraft("initial parent")
            host.sessionModel("child").updateDraft("initial child")
            drafts.flushNow()

            // First attempt fails after user re-opens parent and edits draft while delete is in flight.
            host.deleteSession("parent")
            val reopenedDuringFirst = host.sessionModel("parent")
            assertEquals("initial parent", reopenedDuringFirst.state.value.draft)
            reopenedDuringFirst.updateDraft("edited while deleting")

            firstGate.completeExceptionally(HostRpcException("timeout", "Request timed out"))
            drafts.flushNow()

            // Newest edit must NOT be overwritten or cleared on rollback.
            assertEquals("edited while deleting", reopenedDuringFirst.state.value.draft)
            assertEquals("edited while deleting", DraftStore(tempDir, delayMillis = 0L).read(host.id, "parent")?.text)
            assertEquals("initial child", DraftStore(tempDir, delayMillis = 0L).read(host.id, "child")?.text)

            // Second attempt succeeds after a transient re-open during delete: zombie model is disposed and drafts cleared.
            host.deleteSession("parent")
            val reopenedDuringSecond = host.sessionModel("parent")
            reopenedDuringSecond.updateDraft("transient edit")
            assertTrue(reopenedDuringSecond.isScopeActive)

            secondGate.complete(Unit)
            drafts.flushNow()

            assertFalse(reopenedDuringSecond.isScopeActive)
            assertNull(DraftStore(tempDir, delayMillis = 0L).read(host.id, "parent"))
            assertNull(DraftStore(tempDir, delayMillis = 0L).read(host.id, "child"))
        } finally {
            tearDownHost(host, drafts)
        }
    }

    @Test
    fun `task missing from a later list clears step thread caches`(@TempDir tempDir: File) = runBlocking {
        var tasks = listOf(
            TaskSummary(
                id = "task-1",
                projectPath = "/work/demo",
                title = "Task 1",
                workflowId = "workflow-1",
                workflowName = "Workflow 1",
                steps = listOf(
                    TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1"),
                    TaskStepSummary(id = "step-2", name = "Step 2", sessionId = "step-2"),
                ),
            ),
        )
        val channel = channelWithSessions(listOf(sampleSummary("other")))
            .handle("tasks.list") { YuyuJson.encodeToJsonElement(tasks) }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("step-1", "step-2", "other")) cache.save(cachedThread(id), host.id)
            cache.flushNow()

            tasks = emptyList()
            host.refreshAll()
            cache.flushNow()

            assertNull(cache.thread("step-1", host.id))
            assertNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `archiving a workflow task removes its step thread caches`(@TempDir tempDir: File) = runBlocking {
        val stepSessions = listOf(sampleSummary("other"))
        val task = TaskSummary(
            id = "task-1",
            projectPath = "/work/demo",
            title = "Task 1",
            workflowId = "workflow-1",
            workflowName = "Workflow 1",
            steps = listOf(
                TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1"),
                TaskStepSummary(id = "step-2", name = "Step 2", sessionId = "step-2"),
            ),
        )
        val channel = channelWithSessions(stepSessions)
            .handle("tasks.list") { YuyuJson.encodeToJsonElement(listOf(task)) }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("step-1", "step-2", "other")) {
                cache.saveReadAhead(
                    cachedThread(id),
                    if (id == "other") stepSessions.single() else sampleSummary(id, origin = SessionOrigin.TASK, taskId = "task-1"),
                    host.id,
                )
            }
            cache.flushNow()

            channel.emitEvent(
                "task.changed",
                buildJsonObject {
                    put("type", "task.changed")
                    put("task", YuyuJson.encodeToJsonElement(task.copy(archivedAt = 2_000.0)))
                },
            )
            cache.flushNow()

            assertNull(cache.thread("step-1", host.id))
            assertNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `rolled back task deletion keeps its step thread caches`(@TempDir tempDir: File) = runBlocking {
        val task = TaskSummary(
            id = "task-1",
            projectPath = "/work/demo",
            title = "Task 1",
            workflowId = "workflow-1",
            workflowName = "Workflow 1",
            steps = listOf(
                TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1"),
                TaskStepSummary(id = "step-2", name = "Step 2", sessionId = "step-2"),
            ),
        )
        val channel = channelWithSessions(
            listOf(
                sampleSummary("step-1", origin = SessionOrigin.TASK, taskId = "task-1"),
                sampleSummary("step-2", origin = SessionOrigin.TASK, taskId = "task-1"),
                sampleSummary("other"),
            ),
        ).handle("tasks.list") { YuyuJson.encodeToJsonElement(listOf(task)) }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("step-1", "step-2", "other")) cache.save(cachedThread(id), host.id)
            cache.flushNow()

            val token = host.deleteTaskNow("task-1")
            host.settleDeleteTask("task-1", token, deleted = false)
            cache.flushNow()

            assertNotNull(cache.thread("step-1", host.id))
            assertNotNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))

            val confirmedToken = host.deleteTaskNow("task-1")
            host.settleDeleteTask("task-1", confirmedToken, deleted = true)
            cache.flushNow()
            assertNull(cache.thread("step-1", host.id))
            assertNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `a session missing from a later list loses its thread but keeps its draft`(@TempDir tempDir: File) = runBlocking {
        var listed = listOf(sampleSummary("gone"))
        val channel = channelWithSessions(listed)
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(listed) }
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            val model = host.sessionModel("gone")
            model.updateDraft("keep this draft")
            model.adoptPreSessionDraft(
                text = "",
                attachments = listOf(
                    Attachment(id = "keep-image", type = "image", name = "keep.png", mimeType = "image/png"),
                ),
            )
            cache.save(cachedThread("gone"), host.id)
            cache.flushNow()
            drafts.flushNow()
            assertNotNull(cache.thread("gone", host.id))

            listed = emptyList()
            host.refreshAll()
            cache.flushNow()

            assertNull(cache.thread("gone", host.id))
            assertEquals("keep this draft", drafts.read(host.id, "gone")?.text)
            assertEquals(listOf("keep-image"), drafts.read(host.id, "gone")?.attachments?.map { it.id })
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `deleteTaskNow and settleDeleteTask clear step caches even when steps are not in sessions list`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val task = TaskSummary(
            id = "task-1",
            projectPath = "/work/demo",
            title = "Task 1",
            workflowId = "workflow-1",
            workflowName = "Workflow 1",
            steps = listOf(
                TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1"),
                TaskStepSummary(id = "step-2", name = "Step 2", sessionId = "step-2"),
            ),
        )
        // Real hosts do not list workflow step sessions in sessions.list.
        val channel = channelWithSessions(listOf(sampleSummary("other")))
            .handle("tasks.list") { YuyuJson.encodeToJsonElement(listOf(task)) }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("step-1", "step-2", "other")) cache.save(cachedThread(id), host.id)
            cache.flushNow()

            val rollbackToken = host.deleteTaskNow("task-1")
            host.settleDeleteTask("task-1", rollbackToken, deleted = false)
            cache.flushNow()
            assertNotNull(cache.thread("step-1", host.id))
            assertNotNull(cache.thread("step-2", host.id))

            val confirmToken = host.deleteTaskNow("task-1")
            host.settleDeleteTask("task-1", confirmToken, deleted = true)
            cache.flushNow()
            assertNull(cache.thread("step-1", host.id))
            assertNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `holdDeleteTask settled before commitDeleteTask clears step caches and ignores stale commits`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val task = TaskSummary(
            id = "task-1",
            projectPath = "/work/demo",
            title = "Task 1",
            workflowId = "workflow-1",
            workflowName = "Workflow 1",
            steps = listOf(TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1")),
        )
        val channel = channelWithSessions(listOf(sampleSummary("other")))
            .handle("tasks.list") { YuyuJson.encodeToJsonElement(listOf(task)) }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            cache.save(cachedThread("step-1"), host.id)
            cache.save(cachedThread("other"), host.id)
            cache.flushNow()

            val (token, heldSteps) = host.holdDeleteTask("task-1")
            assertEquals(setOf("step-1"), heldSteps)
            // Host confirms before the sweep finishes.
            host.settleDeleteTask("task-1", token, deleted = true)
            host.commitDeleteTask("task-1", token)
            cache.flushNow()

            assertNull(cache.thread("step-1", host.id))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `cacheThread skips archived or deleted sessions and blocks writes archived during debounce`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val sessions = listOf(sampleSummary("parent"), sampleSummary("child", parentId = "parent"), sampleSummary("deleted"))
        val channel = channelWithSessions(sessions)
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 60_000L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()

            // Queue child in debounce, then archive its parent before the write flushes.
            host.cacheThread(cachedThread("child"))
            channel.emitEvent(
                "session.summary",
                buildJsonObject {
                    put("type", "session.summary")
                    put("summary", YuyuJson.encodeToJsonElement(sampleSummary("parent").copy(archivedAt = 2_000.0)))
                },
            )
            cache.flushNow()
            assertNull(cache.thread("child", host.id))

            // Opening an archived session later must not write a cache file either.
            host.cacheThread(cachedThread("child"))
            cache.flushNow()
            assertNull(cache.thread("child", host.id))

            // A deleted session must not write a cache file.
            channel.emitEvent(
                "session.removed",
                buildJsonObject {
                    put("type", "session.removed")
                    put("sessionId", "deleted")
                },
            )
            host.cacheThread(cachedThread("deleted"))
            cache.flushNow()
            assertNull(cache.thread("deleted", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `didReadAhead releases idle off-screen thread memory but preserves on-screen and unsent models`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val sessions = listOf(sampleSummary("idle"), sampleSummary("active"), sampleSummary("unsent"))
        val channel = channelWithSessions(sessions)
            .handle("sessions.watch") { JsonNull }
            .respondOk("sessions.unwatch")
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
            .handle("sessions.shown") { JsonNull }
            .handle("sessions.open") { params ->
                val id = params["sessionId"]?.toString()?.trim('"') ?: "idle"
                YuyuJson.encodeToJsonElement(
                    SessionSnapshot(
                        session = buildJsonObject {
                            put("id", id)
                            put("agentId", "claude-code")
                            put("projectPath", "/work/demo")
                            put("status", "ready")
                            put("title", "Session $id")
                            put("createdAt", 1_000.0)
                            put("updatedAt", 1_000.0)
                            put("origin", "user")
                            put("queue", buildJsonArray {})
                            put("queuePaused", false)
                        },
                        entries = emptyList(),
                        seq = 1,
                    ),
                )
            }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()

            val idleModel = host.sessionModel("idle")
            idleModel.open()
            assertNotNull(idleModel.state.value.thread)
            idleModel.close()
            assertNotNull(idleModel.state.value.thread)
            host.didReadAhead("idle")
            assertNull(idleModel.state.value.thread)

            val activeModel = host.sessionModel("active")
            activeModel.open()
            assertNotNull(activeModel.state.value.thread)
            host.didReadAhead("active")
            assertNotNull(activeModel.state.value.thread)
            activeModel.close()

            val unsentModel = host.sessionModel("unsent")
            unsentModel.open()
            unsentModel.adoptPreSessionDraft(text = "", attachments = emptyList(), unsent = listOf(unsentText("u1", "queued")))
            unsentModel.close()
            assertNotNull(unsentModel.state.value.thread)
            host.didReadAhead("unsent")
            assertNotNull(unsentModel.state.value.thread)
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `stopSavingCache blocks subsequent thread writes after host removal`(@TempDir tempDir: File) = runBlocking {
        val channel = channelWithSessions(listOf(sampleSummary("s1")))
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            host.stopSavingCache()
            cache.remove(host.id)
            host.cacheThread(cachedThread("s1"))
            cache.flushNow()
            assertNull(cache.thread("s1", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `stale delete tokens cannot clear drafts after rollback or superseding delete`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val channel = channelWithSessions(sessions = seedSessionTree())
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        val host = sampleHost(channel, drafts)
        try {
            host.refreshAll()
            host.sessionModel("parent").updateDraft("keep parent")
            host.sessionModel("child").updateDraft("keep child")
            drafts.flushNow()

            val token1 = host.deleteSessionNow("parent")
            host.settleDeleteSession("parent", token1, deleted = false)

            // Stale confirmation with already-rolled-back token1 must not wipe drafts.
            host.settleDeleteSession("parent", token1, deleted = true)
            drafts.flushNow()
            assertNotNull(DraftStore(tempDir, delayMillis = 0L).read(host.id, "parent"))
            assertEquals("keep parent", host.readDraft("parent")?.text)
            assertEquals("keep child", host.readDraft("child")?.text)

            // Rapid back-to-back delete attempts allocate distinct tokens; stale token2 cannot settle token3.
            val token2 = host.deleteSessionNow("parent")
            val token3 = host.deleteSessionNow("parent")
            assertNotEquals(token2, token3)

            host.settleDeleteSession("parent", token2, deleted = true)
            assertEquals("keep parent", host.readDraft("parent")?.text)
            assertEquals("keep child", host.readDraft("child")?.text)

            // Confirming token3 still clears both parent and child drafts carried over from token2.
            host.settleDeleteSession("parent", token3, deleted = true)
            drafts.flushNow()
            assertNull(DraftStore(tempDir, delayMillis = 0L).read(host.id, "parent"))
            assertNull(DraftStore(tempDir, delayMillis = 0L).read(host.id, "child"))
        } finally {
            tearDownHost(host, drafts)
        }
    }

    @Test
    fun `late speech cannot recreate a remotely deleted draft but survives ordinary navigation`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val channel = FixtureChannel()
        val drafts = DraftStore(tempDir, delayMillis = 60_000L)
        val host = sampleHost(channel, drafts)
        try {
            val deleted = host.sessionModel("bot-thread")
            val away = host.sessionModel("away")
            deleted.updateDraft("old")
            away.updateDraft("keep")
            drafts.flushNow()

            channel.emitEvent(
                "session.removed",
                buildJsonObject {
                    put("sessionId", "bot-thread")
                    put("rev", 10)
                },
            )
            assertFalse(deleted.isScopeActive)
            away.close()
            assertTrue(away.isScopeActive)
            deleted.updateDraft(deleted.state.value.draft + " late speech")
            away.updateDraft(away.state.value.draft + " late speech")
            drafts.flushNow()

            val reopened = DraftStore(tempDir)
            assertNull(reopened.read(host.id, "bot-thread"))
            assertEquals("keep late speech", reopened.read(host.id, "away")?.text)
            assertEquals("keep late speech", host.sessionModel("away").state.value.draft)
        } finally {
            tearDownHost(host, drafts)
        }
    }

    @Test
    fun `archiveBotChat and deleteBotChat clear thread caches and block archived bot chat writes`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val mainChat = BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "bot-main-1", title = "Main")
        val sideChat = BotChat(id = "side", kind = BotChatKind.USER, sessionId = "bot-side-1", title = "Side")
        val initialBot = BotView(
            id = "bot-1",
            name = "Helper",
            mainSessionId = "bot-main-1",
            defaultChatId = "main",
            chats = listOf(mainChat, sideChat),
        )
        val afterArchiveSide = initialBot.copy(chats = listOf(mainChat, sideChat.copy(archived = true)))
        val afterDeleteMain = afterArchiveSide.copy(mainSessionId = null, defaultChatId = null, chats = listOf(sideChat.copy(archived = true)))
        val sessions = listOf(
            sampleSummary("bot-main-1", origin = SessionOrigin.BOT_MAIN)
                .copy(bot = BotSessionRef(botId = "bot-1", role = BotSessionRef.Role.MAIN)),
            sampleSummary("bot-side-1", origin = SessionOrigin.BOT_MAIN)
                .copy(bot = BotSessionRef(botId = "bot-1", role = BotSessionRef.Role.MAIN)),
            sampleSummary("other"),
        )
        val channel = channelWithSessions(sessions)
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(initialBot))) }
            .handle("bots.archiveChat") { YuyuJson.encodeToJsonElement(afterArchiveSide) }
            .handle("bots.deleteChat") { YuyuJson.encodeToJsonElement(afterDeleteMain) }
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("bot-main-1", "bot-side-1", "other")) {
                cache.save(cachedThread(id), host.id)
            }
            host.sessionModel("bot-main-1").updateDraft("main draft")
            drafts.flushNow()
            cache.flushNow()

            assertTrue(host.archiveBotChat("bot-1", "side").isSuccess)
            cache.flushNow()
            assertNull(cache.thread("bot-side-1", host.id))
            assertNotNull(cache.thread("bot-main-1", host.id))
            assertNotNull(cache.thread("other", host.id))

            // Attempting to re-cache an archived bot chat must be blocked immediately.
            host.cacheThread(cachedThread("bot-side-1"))
            cache.flushNow()
            assertNull(cache.thread("bot-side-1", host.id))

            assertTrue(host.deleteBotChat("bot-1", "main").isSuccess)
            drafts.flushNow()
            cache.flushNow()
            assertNull(cache.thread("bot-main-1", host.id))
            assertNull(drafts.read(host.id, "bot-main-1"))
            assertNotNull(cache.thread("other", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `deleteBot clears cached bot threads only when keepSessions is false`(@TempDir tempDir: File) = runBlocking {
        val botA = BotView(
            id = "bot-a",
            name = "Bot A",
            mainSessionId = "bot-a-main",
            chats = listOf(BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "bot-a-main")),
        )
        val botB = BotView(
            id = "bot-b",
            name = "Bot B",
            mainSessionId = "bot-b-main",
            chats = listOf(BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = "bot-b-main")),
        )
        val sessions = listOf(
            sampleSummary("bot-a-main", origin = SessionOrigin.BOT_MAIN)
                .copy(bot = BotSessionRef(botId = "bot-a", role = BotSessionRef.Role.MAIN)),
            sampleSummary("bot-a-work", origin = SessionOrigin.BOT_WORK)
                .copy(bot = BotSessionRef(botId = "bot-a", role = BotSessionRef.Role.WORK)),
            sampleSummary("bot-b-main", origin = SessionOrigin.BOT_MAIN)
                .copy(bot = BotSessionRef(botId = "bot-b", role = BotSessionRef.Role.MAIN)),
            sampleSummary("other"),
        )
        var failRefresh = false
        val channel = channelWithSessions(sessions)
            .handle("sessions.list") {
                if (failRefresh) throw HostRpcException("offline", "Host is offline")
                YuyuJson.encodeToJsonElement(sessions)
            }
            .handle("bots.list") {
                if (failRefresh) throw HostRpcException("offline", "Host is offline")
                YuyuJson.encodeToJsonElement(BotList(bots = listOf(botA, botB)))
            }
            .handle("bots.delete") { JsonNull }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("bot-a-main", "bot-a-work", "bot-b-main", "other")) {
                cache.save(cachedThread(id), host.id)
            }
            cache.flushNow()

            failRefresh = true
            assertTrue(host.deleteBot("bot-b", keepSessions = true).isSuccess)
            cache.flushNow()
            assertNotNull(cache.thread("bot-b-main", host.id))

            assertTrue(host.deleteBot("bot-a", keepSessions = false).isSuccess)
            cache.flushNow()
            assertNull(cache.thread("bot-a-main", host.id))
            assertNull(cache.thread("bot-a-work", host.id))
            assertNotNull(cache.thread("other", host.id))

            // Deleted Bot sessions must not be written back into cache.
            host.cacheThread(cachedThread("bot-a-main"))
            cache.flushNow()
            assertNull(cache.thread("bot-a-main", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }

    @Test
    fun `archiveTask clears step thread caches immediately even before a refresh succeeds`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val task = TaskSummary(
            id = "task-1",
            projectPath = "/work/demo",
            title = "Task 1",
            workflowId = "workflow-1",
            workflowName = "Workflow 1",
            steps = listOf(
                TaskStepSummary(id = "step-1", name = "Step 1", sessionId = "step-1"),
                TaskStepSummary(id = "step-2", name = "Step 2", sessionId = "step-2"),
            ),
        )
        var failTasksList = false
        val channel = channelWithSessions(listOf(sampleSummary("other")))
            .handle("tasks.list") {
                if (failTasksList) throw HostRpcException("offline", "Host is offline")
                YuyuJson.encodeToJsonElement(listOf(task))
            }
            .handle("tasks.update") {
                YuyuJson.encodeToJsonElement(
                    TaskView(
                        summary = task.copy(archivedAt = 2_000.0),
                        text = "",
                        pace = Pace.BALANCED,
                        workflow = Workflow(name = "Workflow 1"),
                        workflowHash = "hash-1",
                    ),
                )
            }
        val cache = DeviceCache(File(tempDir, "thread-cache"), delayMillis = 0L)
        val drafts = DraftStore(File(tempDir, "drafts"), delayMillis = 0L)
        val host = sampleHost(channel, drafts, cache)
        try {
            host.refreshAll()
            for (id in listOf("step-1", "step-2", "other")) cache.save(cachedThread(id), host.id)
            cache.flushNow()

            failTasksList = true
            host.archiveTask("task-1", archived = true)
            cache.flushNow()

            assertNull(cache.thread("step-1", host.id))
            assertNull(cache.thread("step-2", host.id))
            assertNotNull(cache.thread("other", host.id))

            // Archived step thread must stay blocked from re-caching.
            host.cacheThread(cachedThread("step-1"))
            cache.flushNow()
            assertNull(cache.thread("step-1", host.id))
        } finally {
            tearDownHost(host, drafts, cache)
        }
    }
}
