package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.AskingChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

private fun snapshotFor(id: String, updatedAt: Double = 1.0) = SessionSnapshot(
    session = buildJsonObject {
        put("id", id)
        put("agentId", "codex")
        put("projectPath", "/project")
        put("status", "ready")
        put("title", id)
        put("createdAt", 1.0)
        put("updatedAt", updatedAt)
        put("origin", "user")
        put("queue", buildJsonArray {})
        put("queuePaused", false)
    },
    entries = listOf(buildJsonObject {
        put("id", "entry:$id")
        put("kind", "user")
        put("content", buildJsonArray {
            add(buildJsonObject {
                put("kind", "text")
                put("text", "Message $id")
            })
        })
    }),
    seq = 1,
)

@OptIn(ExperimentalCoroutinesApi::class)
class ThreadReadAheadTest {
    private fun thread(id: String, updatedAt: Double = 1.0) = ThreadState.fromSnapshot(snapshotFor(id, updatedAt))

    private fun text(thread: CachedThread?): String? =
        (thread?.entries?.firstOrNull()?.get("content") as? JsonArray)
            ?.firstOrNull()?.jsonObject?.get("text")?.jsonPrimitive?.contentOrNull

    private class Source(
        sessions: Map<String, SessionSummary>,
    ) : ThreadReadAheadSource {
        private var currentSummaries = sessions
        var onSummariesRead: (() -> Unit)? = null
        override var summaries: Map<String, SessionSummary>
            get() {
                onSummariesRead?.invoke()
                return currentSummaries
            }
            set(value) { currentSummaries = value }

        override var isInForeground = true
        override var isAwaited = false
        override var network: ThreadReadAhead.Network? = ThreadReadAhead.Network()
        val followed = mutableSetOf<String>()
        val pendingDeletes = mutableSetOf<String>()
        val completed = mutableListOf<String>()
        override fun follows(sessionId: String) = sessionId in followed
        override fun didReadAhead(sessionId: String) { completed += sessionId }
        override fun isPendingDelete(sessionId: String) = sessionId in pendingDeletes
    }

    private fun summary(
        id: String,
        updatedAt: Double = 1.0,
        status: SessionStatus = SessionStatus.READY,
        attention: SessionAttention = SessionAttention.NONE,
        origin: SessionOrigin = SessionOrigin.USER,
        parentId: String? = null,
        archivedAt: Double? = null,
        prepared: Boolean = false,
        botId: String? = null,
        permissionCount: Int = if (attention == SessionAttention.PERMISSION) 1 else 0,
    ) = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/project",
        status = status,
        attention = attention,
        permissionCount = permissionCount,
        updatedAt = updatedAt,
        origin = origin,
        parentId = parentId,
        archivedAt = archivedAt,
        prepared = if (prepared) PreparedInfo(openedAt = updatedAt) else null,
        bot = botId?.let { BotSessionRef(botId = it, role = BotSessionRef.Role.MAIN) },
    )

    private class Harness(
        scope: CoroutineScope,
        folder: File,
        sessions: List<SessionSummary>,
        var readDelay: suspend (String) -> Unit = {},
        var onRead: suspend (String) -> Unit = {},
        cacheLimits: DeviceCache.Limits = DeviceCache.Limits(),
    ) {
        val cache = DeviceCache(folder, cacheLimits)
        val source = Source(sessions.associateBy { it.id })
        val asked = mutableListOf<String>()
        val cancelled = mutableListOf<String>()
        val readStarted = CompletableDeferred<Unit>()
        val computeDispatcher = (scope.coroutineContext[ContinuationInterceptor] as? CoroutineDispatcher)
            ?: Dispatchers.Unconfined
        val readAhead = ThreadReadAhead(
            "host",
            cache,
            source,
            scope,
            read = { id ->
                asked += id
                readStarted.complete(Unit)
                try {
                    readDelay(id)
                    onRead(id)
                    val updatedAt = source.summaries[id]?.updatedAt ?: 1.0
                    snapshotFor(id, updatedAt = updatedAt)
                } catch (error: CancellationException) {
                    cancelled += id
                    throw error
                }
            },
            computeDispatcher = computeDispatcher,
        )

        fun connect() {
            readAhead.connected()
            readAhead.synced()
        }

        fun close() {
            readAhead.stop()
            cache.close()
        }
    }

    private suspend fun TestScope.idle(readAhead: ThreadReadAhead) {
        advanceTimeBy(2_000)
        runCurrent()
        readAhead.awaitIdleForTest()
    }

    @Test
    fun `unopened sessions are saved and open from disk after the computer disconnects`(@TempDir dir: File) = runTest {
        val opened = (0 until 10).map { "opened-$it" }
        val unopened = (0 until 12).map { "unopened-$it" }
        val channel = FixtureChannel().handle("sessions.snapshot") { params ->
            val id = params["sessionId"]?.jsonPrimitive?.contentOrNull ?: ""
            YuyuJson.encodeToJsonElement(SessionSnapshot.serializer(), snapshotFor(id))
        }
        val cache = DeviceCache(dir)
        val source = Source((opened + unopened).associateWith { summary(it) })
        val client = HostClient(channel)
        val testDispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
        val ahead = ThreadReadAhead("host", cache, source, this, { client.snapshot(it) }, computeDispatcher = testDispatcher)
        try {
            for ((idx, id) in opened.withIndex()) {
                cache.save(thread(id), "host", 10_000L + idx)
            }
            cache.flushNow()

            ahead.connected()
            ahead.synced()
            idle(ahead)
            ahead.disconnected()

            val requestedIds = channel.recorded.mapNotNull { it.params["sessionId"]?.jsonPrimitive?.contentOrNull }
            assertEquals(unopened.toSet(), requestedIds.toSet())
            assertEquals(12, requestedIds.size)
            assertEquals(setOf("sessions.snapshot"), channel.recorded.map { it.method }.toSet())

            val next = DeviceCache(dir)
            try {
                for (id in opened + unopened) {
                    val cached = next.thread(id, "host")
                    assertEquals(id, cached?.session?.get("id")?.jsonPrimitive?.contentOrNull)
                    assertEquals("Message $id", text(cached))
                }
            } finally {
                next.close()
            }
        } finally {
            ahead.stop()
            cache.close()
        }
    }

    @Test
    fun `user requests cancel the in-flight snapshot and reading resumes after idle`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("a"), summary("b", 2.0)), readDelay = { delay(60_000) })
        try {
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            assertEquals(listOf("b"), harness.asked)
            harness.source.isAwaited = true
            harness.readAhead.update()
            runCurrent()
            assertEquals(listOf("b"), harness.cancelled)
            assertFalse(harness.readAhead.isReadingForTest())
            assertNull(harness.cache.thread("b", "host"))
            harness.source.isAwaited = false
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("b", "b"), harness.asked)
        } finally {
            harness.close()
        }
    }

    @Test
    fun `raw snapshot request is cancelled on the channel and restarted after the user reply`(@TempDir dir: File) = runTest {
        val channel = FixtureChannel()
        var first = true
        val cache = DeviceCache(dir)
        val source = Source(mapOf("s" to summary("s")))
        val rawClient = HostClient(channel)
        val asking = AskingChannel(channel, this)
        val userClient = HostClient(asking)
        val cancelled = CompletableDeferred<Unit>()
        val snapshotStarted = CompletableDeferred<Unit>()
        val openReply = CompletableDeferred<Unit>()
        channel.handle("sessions.snapshot") { params ->
            snapshotStarted.complete(Unit)
            if (first) {
                first = false
                suspendCancellableCoroutine<Unit> { continuation ->
                    continuation.invokeOnCancellation { cancelled.complete(Unit) }
                }
            }
            YuyuJson.encodeToJsonElement(
                SessionSnapshot.serializer(),
                snapshotFor(params["sessionId"]?.jsonPrimitive?.contentOrNull ?: "s"),
            )
        }
        channel.handle("sessions.open") { params ->
            openReply.await()
            YuyuJson.encodeToJsonElement(
                SessionSnapshot.serializer(),
                snapshotFor(params["sessionId"]?.jsonPrimitive?.contentOrNull ?: "s-2"),
            )
        }
        val testDispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
        val ahead = ThreadReadAhead("host", cache, source, this, { rawClient.snapshot(it) }, computeDispatcher = testDispatcher)
        val waitObserver = launch {
            asking.awaited.collect { awaited ->
                source.isAwaited = awaited
                ahead.update()
            }
        }
        try {
            ahead.connected()
            ahead.synced()
            advanceTimeBy(2_000)
            runCurrent()
            snapshotStarted.await()
            assertEquals(listOf("sessions.snapshot"), channel.recorded.map { it.method })

            val opening = async { userClient.open("s-2") }
            runCurrent()
            assertTrue(cancelled.isCompleted)
            assertEquals(listOf("sessions.snapshot", "sessions.open"), channel.recorded.map { it.method })
            assertFalse(ahead.isReadingForTest())

            openReply.complete(Unit)
            opening.await()
            runCurrent()
            idle(ahead)
            assertEquals(listOf("sessions.snapshot", "sessions.open", "sessions.snapshot"), channel.recorded.map { it.method })
            assertEquals(listOf("s"), source.completed)
            assertEquals("s", cache.thread("s", "host")?.session?.get("id")?.jsonPrimitive?.contentOrNull)
        } finally {
            waitObserver.cancel()
            ahead.stop()
            cache.close()
        }
    }

    @Test
    fun `slow reads rest for ten minutes and a network change retries immediately`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("a", 2.0), summary("b", 1.0)), readDelay = { delay(4_000) })
        try {
            harness.source.network = ThreadReadAhead.Network(isExpensive = false, isConstrained = false, identity = "net-1")
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            advanceTimeBy(3_000)
            runCurrent()
            assertEquals(listOf("a"), harness.asked)
            assertEquals(listOf("a"), harness.cancelled)

            // Updates, disconnects/reconnects, and cost-only changes on the same network keep resting.
            harness.source.summaries = harness.source.summaries + ("a" to summary("a", 3.0))
            harness.readDelay = {}
            harness.readAhead.disconnected()
            harness.connect()
            harness.source.network = ThreadReadAhead.Network(isExpensive = true, isConstrained = false, identity = "net-1")
            harness.readAhead.update()
            runCurrent()
            assertFalse(harness.readAhead.isReadingForTest())
            assertEquals(listOf("a"), harness.asked)

            // An actual network change clears the rest immediately.
            harness.source.network = ThreadReadAhead.Network(isExpensive = false, isConstrained = false, identity = "net-2")
            harness.readAhead.networkChanged()
            idle(harness.readAhead)
            assertNotNull(harness.cache.thread("a", "host"))
            assertNotNull(harness.cache.thread("b", "host"))
            assertFalse(harness.readAhead.isReadingForTest())
        } finally {
            harness.close()
        }
    }

    @Test
    fun `paid network reads ten foreground reads thirty and unknown constrained or background reads none`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, (0 until 40).map { summary("s$it", it.toDouble()) })
        try {
            harness.source.network = null
            harness.connect()
            runCurrent()
            assertFalse(harness.readAhead.isReadingForTest())
            assertTrue(harness.asked.isEmpty())

            harness.source.network = ThreadReadAhead.Network(isExpensive = true, isConstrained = true)
            harness.readAhead.update()
            runCurrent()
            assertFalse(harness.readAhead.isReadingForTest())

            harness.source.network = ThreadReadAhead.Network(isExpensive = true)
            harness.source.isInForeground = false
            harness.readAhead.update()
            runCurrent()
            assertFalse(harness.readAhead.isReadingForTest())
            assertTrue(harness.asked.isEmpty())

            harness.source.isInForeground = true
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals((39 downTo 30).map { "s$it" }, harness.asked)

            harness.source.network = ThreadReadAhead.Network()
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals((39 downTo 10).map { "s$it" }, harness.asked)
        } finally {
            harness.close()
        }
    }

    @Test
    fun `computer timestamps avoid phone clock skew and running threads are read once`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("run", status = SessionStatus.RUNNING)))
        try {
            harness.connect()
            idle(harness.readAhead)
            harness.source.summaries = mapOf("run" to summary("run", updatedAt = 999_999.0, status = SessionStatus.RUNNING))
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("run"), harness.asked)
        } finally {
            harness.close()
        }
    }

    @Test
    fun `already current session on connect is not chased once it starts running`(@TempDir dir: File) = runTest {
        val seed = DeviceCache(dir)
        try {
            seed.save(thread("s", updatedAt = 5.0), "host", 10_000L)
            seed.flushNow()
        } finally {
            seed.close()
        }
        val harness = Harness(this, dir, listOf(summary("s", updatedAt = 5.0, status = SessionStatus.READY)))
        try {
            harness.connect()
            idle(harness.readAhead)
            assertTrue(harness.asked.isEmpty())

            val old = harness.source.summaries.getValue("s")
            val running = old.copy(status = SessionStatus.RUNNING, updatedAt = 6.0)
            harness.source.summaries = mapOf("s" to running)
            harness.readAhead.changed(old, running)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertTrue(harness.asked.isEmpty())
        } finally {
            harness.close()
        }
    }

    @Test
    fun `session updates are reread while running sessions are caught up until they stop or wait`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("s")))
        try {
            harness.connect()
            idle(harness.readAhead)
            assertEquals(listOf("s"), harness.asked)

            var old = harness.source.summaries.getValue("s")
            var new = old.copy(updatedAt = 2.0)
            harness.source.summaries = mapOf("s" to new)
            harness.readAhead.changed(old, new)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(2, harness.asked.size)
            assertEquals(2.0, harness.cache.notes("host")?.get("s")?.updatedAt)

            for (updatedAt in 3..8) {
                old = harness.source.summaries.getValue("s")
                new = old.copy(status = SessionStatus.RUNNING, updatedAt = updatedAt.toDouble())
                harness.source.summaries = mapOf("s" to new)
                harness.readAhead.changed(old, new)
                harness.readAhead.update()
                idle(harness.readAhead)
            }
            assertEquals(2, harness.asked.size)

            for (expected in 3..4) {
                old = harness.source.summaries.getValue("s")
                new = old.copy(
                    status = SessionStatus.AWAITING_PERMISSION,
                    attention = SessionAttention.PERMISSION,
                    permissionCount = 1,
                )
                harness.source.summaries = mapOf("s" to new)
                harness.readAhead.changed(old, new)
                harness.readAhead.update()
                idle(harness.readAhead)
                assertEquals(expected, harness.asked.size)

                old = new
                new = old.copy(status = SessionStatus.RUNNING, attention = SessionAttention.NONE, permissionCount = 0)
                harness.source.summaries = mapOf("s" to new)
                harness.readAhead.changed(old, new)
                harness.readAhead.update()
                idle(harness.readAhead)
                assertEquals(expected, harness.asked.size)
            }

            old = harness.source.summaries.getValue("s")
            new = old.copy(status = SessionStatus.READY, updatedAt = 30.0)
            harness.source.summaries = mapOf("s" to new)
            harness.readAhead.changed(old, new)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(5, harness.asked.size)
        } finally {
            harness.close()
        }
    }

    @Test
    fun `archived subagent and unknown sessions are filtered while task runs remain eligible`(@TempDir dir: File) = runTest {
        val harness = Harness(
            this,
            dir,
            listOf(
                summary("archived", archivedAt = 5.0),
                summary("child", parentId = "parent"),
                summary("parent", archivedAt = 5.0),
                summary("unknown", origin = SessionOrigin.UNKNOWN),
                summary("prepared", prepared = true),
                summary("routine", origin = SessionOrigin.ROUTINE),
                summary("task", origin = SessionOrigin.TASK),
                summary("keep"),
            ),
        )
        try {
            harness.connect()
            idle(harness.readAhead)
            assertEquals(listOf("keep", "routine", "task"), harness.asked)
            harness.cache.remove(listOf("keep"), "host")
            harness.cache.flushNow()
            assertNull(harness.cache.thread("keep", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `sync removes missing ordinary read-ahead but keeps task routine unknown and pending deletes`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, emptyList())
        try {
            for ((id, origin) in listOf(
                "gone" to SessionOrigin.USER,
                "deleting" to SessionOrigin.USER,
                "routine" to SessionOrigin.ROUTINE,
                "task" to SessionOrigin.TASK,
                "unknown" to SessionOrigin.UNKNOWN,
            )) {
                assertTrue(harness.cache.saveReadAhead(thread(id), summary(id, origin = origin), "host"))
            }
            harness.cache.flushNow()
            harness.source.pendingDeletes += "deleting"
            harness.connect()
            harness.readAhead.tidyForTest()
            harness.cache.flushNow()
            assertNull(harness.cache.thread("gone", "host"))
            assertNotNull(harness.cache.thread("deleting", "host"))
            assertNotNull(harness.cache.thread("routine", "host"))
            assertNotNull(harness.cache.thread("task", "host"))
            assertNotNull(harness.cache.thread("unknown", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `sync removes cached sessions archived directly or through a parent`(@TempDir dir: File) = runTest {
        val harness = Harness(
            this,
            dir,
            listOf(
                summary("child", parentId = "parent"),
                summary("parent", archivedAt = 9.0),
                summary("other"),
            ),
        )
        try {
            for (id in listOf("child", "parent", "other")) {
                assertTrue(harness.cache.saveReadAhead(thread(id), harness.source.summaries.getValue(id), "host"))
            }
            harness.cache.flushNow()
            harness.connect()
            harness.readAhead.tidyForTest()
            harness.cache.flushNow()
            assertNull(harness.cache.thread("child", "host"))
            assertNull(harness.cache.thread("parent", "host"))
            assertNotNull(harness.cache.thread("other", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `sync keeps archived files when cache metadata cannot be read`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("archived", archivedAt = 9.0)))
        try {
            assertTrue(harness.cache.saveReadAhead(thread("archived"), summary("archived", archivedAt = 9.0), "host"))
            harness.cache.flushNow()
            harness.cache.notesFileForTest("host").writeText("not valid json")
            harness.cache.forgetNotesForTest("host")

            harness.connect()
            harness.readAhead.tidyForTest()
            harness.cache.flushNow()

            assertNotNull(harness.cache.thread("archived", "host"))
            assertNull(harness.cache.notes("host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `archiving or deleting the active session cancels the snapshot request and continues to the next`(@TempDir dir: File) = runTest {
        for (target in listOf("self", "parent", "delete")) {
            val activeId = if (target == "parent") "child" else "self"
            val sessions = if (target == "parent") {
                listOf(
                    summary("child", updatedAt = 5.0, parentId = "parent"),
                    summary("parent", updatedAt = 4.0),
                    summary("next", updatedAt = 1.0),
                )
            } else {
                listOf(summary("self", updatedAt = 5.0), summary("next", updatedAt = 1.0))
            }
            val harness = Harness(
                this,
                File(dir, target),
                sessions,
                readDelay = { id -> if (id == activeId) awaitCancellation() },
            )
            try {
                harness.connect()
                advanceTimeBy(2_000)
                runCurrent()
                harness.readStarted.await()
                if (target == "delete") {
                    harness.source.summaries = harness.source.summaries - activeId
                    harness.readAhead.cancelSessions(setOf(activeId))
                    harness.cache.remove(listOf(activeId), "host")
                } else {
                    val old = harness.source.summaries.getValue(target)
                    val archived = old.copy(archivedAt = 5.0)
                    harness.source.summaries = harness.source.summaries + (target to archived)
                    harness.readAhead.changed(old, archived)
                    harness.readAhead.tidy()
                }
                runCurrent()
                harness.readAhead.awaitIdleForTest()

                assertEquals(listOf(activeId), harness.cancelled)
                assertFalse(harness.readAhead.isReadingForTest())
                assertNull(harness.cache.thread(activeId, "host"))
                assertNotNull(harness.cache.thread("next", "host"))
            } finally {
                harness.close()
            }
        }
    }

    @Test
    fun `archive tidy invalidates a queued cache write before it reaches disk`(@TempDir dir: File) = runTest {
        val harness = Harness(
            this,
            dir,
            listOf(
                summary("parent", archivedAt = 5.0),
                summary("child", parentId = "parent"),
            ),
        )
        try {
            harness.cache.save(thread("child"), "host")
            harness.readAhead.tidyForTest()
            harness.cache.flushNow()
            assertNull(harness.cache.thread("child", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `a refused snapshot is retried only after its list entry changes`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("refused")), onRead = {
            throw HostRpcException("not_found", "No such session")
        })
        try {
            harness.connect()
            idle(harness.readAhead)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("refused"), harness.asked)

            harness.onRead = {}
            val old = harness.source.summaries.getValue("refused")
            val new = old.copy(updatedAt = 2.0)
            harness.source.summaries = mapOf("refused" to new)
            harness.readAhead.changed(old, new)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("refused", "refused"), harness.asked)
        } finally {
            harness.close()
        }
    }

    @Test
    fun `a snapshot too large for the cache is not requested again until the next connection`(@TempDir dir: File) = runTest {
        val harness = Harness(
            this,
            dir,
            listOf(summary("too-large")),
            cacheLimits = DeviceCache.Limits(bytesPerThread = 1),
        )
        try {
            harness.connect()
            idle(harness.readAhead)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("too-large"), harness.asked)
            assertNull(harness.cache.thread("too-large", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `priority is waiting running unseen finished latest bot main then updated time`() = runTest {
        val all = listOf(
            summary("old", 1.0),
            summary("new", 9.0),
            summary("bot", 3.0, origin = SessionOrigin.BOT_MAIN, botId = "bot-id"),
            summary("bot-old", 2.0, origin = SessionOrigin.BOT_MAIN, botId = "bot-id"),
            summary("unread", 4.0, attention = SessionAttention.UNREAD),
            summary("failed", 5.0, status = SessionStatus.FAILED, attention = SessionAttention.ERROR),
            summary("running", 6.0, status = SessionStatus.RUNNING),
            summary("wait", 0.0, status = SessionStatus.AWAITING_PERMISSION, attention = SessionAttention.PERMISSION),
            summary("archived", 10.0, archivedAt = 11.0),
            summary("below", 10.0, parentId = "archived"),
            summary("sub-agent", 10.0, origin = SessionOrigin.SUBAGENT, parentId = "new"),
            summary("prepared", 10.0, prepared = true),
            summary("unknown", 10.0, origin = SessionOrigin.UNKNOWN),
        ).associateBy { it.id }
        val expectedOrder = listOf("wait", "running", "failed", "unread", "bot", "new", "bot-old", "old")
        assertEquals(expectedOrder, ThreadReadAhead.likelyForTest(all, 30))
        assertEquals(expectedOrder.take(3), ThreadReadAhead.likelyForTest(all, 3))
    }

    @Test
    fun `read-ahead waits the full ten-minute rest after a slow response`(@TempDir dir: File) = runTest {
        val harness = Harness(
            this,
            dir,
            listOf(summary("slow", 2.0), summary("other", 1.0)),
            readDelay = { delay(30_000) },
        )
        try {
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            advanceTimeBy(3_000)
            runCurrent()
            assertEquals(listOf("slow"), harness.asked)
            harness.readDelay = {}
            advanceTimeBy(599_999)
            runCurrent()
            assertEquals(listOf("slow"), harness.asked)
            advanceTimeBy(1)
            runCurrent()
            advanceTimeBy(1_999)
            runCurrent()
            assertEquals(listOf("slow"), harness.asked)
            advanceTimeBy(1)
            runCurrent()
            harness.readAhead.awaitIdleForTest()
            assertEquals(listOf("slow", "other", "slow"), harness.asked)
        } finally {
            harness.close()
        }
    }

    @Test
    fun `parent self other archive or confirmed removal during a read behaves consistently and restores`(@TempDir dir: File) = runTest {
        for (change in listOf("child", "parent", "other", "delete")) {
            val sessions = listOf(
                summary("child", parentId = "parent"),
                summary("parent"),
                summary("other"),
            )
            val harness = Harness(this, File(dir, change), sessions)
            try {
                harness.source.followed += setOf("parent", "other")
                harness.onRead = { id ->
                    if (change == "delete") {
                        harness.source.summaries = harness.source.summaries - id
                        harness.cache.remove(listOf(id), "host")
                    } else {
                        val old = harness.source.summaries.getValue(change)
                        val archived = old.copy(archivedAt = 9.0)
                        harness.source.summaries = harness.source.summaries + (change to archived)
                        harness.readAhead.changed(old, archived)
                        harness.readAhead.tidy()
                    }
                }
                harness.connect()
                idle(harness.readAhead)
                harness.cache.flushNow()
                val kept = change == "other"
                assertEquals(listOf("child"), harness.asked)
                assertEquals(kept, harness.cache.thread("child", "host") != null)
                assertEquals(if (kept) listOf("child") else emptyList(), harness.source.completed)

                // Restoring without changing updatedAt must read the session again.
                if (change == "child" || change == "parent") {
                    harness.onRead = {}
                    val old = harness.source.summaries.getValue(change)
                    val restored = old.copy(archivedAt = null)
                    harness.source.summaries = harness.source.summaries + (change to restored)
                    harness.readAhead.changed(old, restored)
                    harness.readAhead.update()
                    idle(harness.readAhead)
                    assertNotNull(harness.cache.thread("child", "host"))
                    assertEquals(listOf("child"), harness.source.completed)
                }
            } finally {
                harness.close()
            }
        }
    }

    @Test
    fun `archiving self parent or another session during cache write is rechecked`(@TempDir dir: File) = runTest {
        for (target in listOf("child", "parent", "other")) {
            val harness = Harness(
                this,
                File(dir, target),
                listOf(
                    summary("child", parentId = "parent"),
                    summary("parent"),
                    summary("other"),
                ),
            )
            try {
                harness.source.followed += setOf("parent", "other")
                var archivedAfterWrite = false
                harness.source.onSummariesRead = {
                    if (!archivedAfterWrite && harness.cache.threadFileForTest("child", "host").exists()) {
                        archivedAfterWrite = true
                        harness.source.summaries = harness.source.summaries.toMutableMap().apply {
                            this[target] = getValue(target).copy(archivedAt = 5.0)
                        }
                    }
                }
                harness.connect()
                idle(harness.readAhead)
                harness.cache.flushNow()
                assertTrue(archivedAfterWrite)
                val kept = target == "other"
                assertEquals(kept, harness.cache.thread("child", "host") != null)
                assertEquals(if (kept) listOf("child") else emptyList(), harness.source.completed)
            } finally {
                harness.close()
            }
        }
    }

    @Test
    fun `stop cancels a snapshot that is already on the wire`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("late")), readDelay = { delay(60_000) })
        try {
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            harness.readAhead.stop()
            runCurrent()
            assertEquals(listOf("late"), harness.cancelled)
            assertNull(harness.cache.thread("late", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `snapshot arriving after stop is not saved`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("late")))
        try {
            harness.onRead = { harness.readAhead.stop() }
            harness.connect()
            idle(harness.readAhead)
            harness.cache.flushNow()
            assertEquals(listOf("late"), harness.asked)
            assertNull(harness.cache.thread("late", "host"))
            assertTrue(harness.source.completed.isEmpty())
        } finally {
            harness.close()
        }
    }

    @Test
    fun `leaving the foreground cancels the current snapshot without caching it`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("a")), readDelay = { delay(60_000) })
        try {
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            harness.source.isInForeground = false
            harness.readAhead.update()
            runCurrent()
            assertEquals(listOf("a"), harness.cancelled)
            assertNull(harness.cache.thread("a", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `clearing storage cancels a read until the next connection`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("a")), readDelay = { delay(60_000) })
        try {
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            harness.cache.removeAll()
            harness.readAhead.update()
            runCurrent()
            assertEquals(listOf("a"), harness.cancelled)
            assertNull(harness.cache.thread("a", "host"))

            // Updates on the same connection must not start reading again.
            harness.readDelay = {}
            val old = harness.source.summaries.getValue("a")
            val updated = old.copy(updatedAt = 2.0)
            harness.source.summaries = mapOf("a" to updated)
            harness.readAhead.changed(old, updated)
            harness.readAhead.update()
            runCurrent()
            assertFalse(harness.readAhead.isReadingForTest())
            assertNull(harness.cache.thread("a", "host"))

            harness.readAhead.disconnected()
            harness.connect()
            idle(harness.readAhead)
            assertEquals(listOf("a", "a"), harness.asked)
            assertNotNull(harness.cache.thread("a", "host"))
        } finally {
            harness.close()
        }
    }

    @Test
    fun `host timestamps including a ten-minute phone clock skew determine whether to reread`(@TempDir dir: File) = runTest {
        for (offset in listOf(-600_000.0, 600_000.0)) {
            val timestamp = System.currentTimeMillis().toDouble() + offset
            val folder = File(dir, offset.toLong().toString())
            val first = Harness(this, folder, listOf(summary("same", timestamp)))
            try {
                first.connect()
                idle(first.readAhead)
                assertEquals(listOf("same"), first.asked)
                first.readAhead.disconnected()
                first.connect()
                idle(first.readAhead)
                assertEquals(listOf("same"), first.asked)
            } finally {
                first.close()
            }

            val next = Harness(this, folder, listOf(summary("same", timestamp)))
            try {
                next.connect()
                idle(next.readAhead)
                assertTrue(next.asked.isEmpty())
                next.source.summaries = mapOf("same" to summary("same", timestamp + 1))
                next.readAhead.update()
                idle(next.readAhead)
                assertEquals(listOf("same"), next.asked)
            } finally {
                next.close()
            }
        }
    }

    @Test
    fun `sessions already followed by a live screen are left to the normal cache writer`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("open"), summary("other")))
        try {
            harness.source.followed += "open"
            harness.connect()
            idle(harness.readAhead)
            assertEquals(listOf("other"), harness.asked)

            // Its screen saves it while awaiting permission, then leaves once answered and running.
            val awaiting = summary(
                "open",
                status = SessionStatus.AWAITING_PERMISSION,
                attention = SessionAttention.PERMISSION,
                permissionCount = 1,
            )
            val prev = harness.source.summaries.getValue("open")
            harness.source.summaries = harness.source.summaries + ("open" to awaiting)
            harness.readAhead.changed(prev, awaiting)
            harness.cache.save(thread("open"), "host", 10_000L)
            harness.cache.flushNow()

            val running = awaiting.copy(
                status = SessionStatus.RUNNING,
                attention = SessionAttention.NONE,
                permissionCount = 0,
            )
            harness.source.summaries = harness.source.summaries + ("open" to running)
            harness.readAhead.changed(awaiting, running)
            harness.source.followed.clear()
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("other"), harness.asked)
        } finally {
            harness.close()
        }
    }

    private fun currentThreadBaseName(): String =
        Thread.currentThread().name.substringBefore(" @")

    private class CountingDispatcher(
        private val delegate: CoroutineDispatcher,
        private val onBeforeDispatch: ((Int) -> Unit)? = null,
    ) : CoroutineDispatcher() {
        val dispatches = AtomicInteger(0)

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            val count = dispatches.incrementAndGet()
            delegate.dispatch(
                context,
                Runnable {
                    onBeforeDispatch?.invoke(count)
                    block.run()
                },
            )
        }
    }

    @Test
    fun `likely ranking snapshot read and thread decoding run off the main scope dispatcher`(@TempDir dir: File) = runBlocking {
        val mainDispatcher = Executors.newSingleThreadExecutor { Thread(it, "read-ahead-main") }.asCoroutineDispatcher()
        val rawCompute = Executors.newSingleThreadExecutor { Thread(it, "read-ahead-compute") }.asCoroutineDispatcher()
        val computeDispatcher = CountingDispatcher(rawCompute)
        val scope = CoroutineScope(SupervisorJob() + mainDispatcher)
        val cache = DeviceCache(dir)
        val sourceThreads = CopyOnWriteArrayList<String>()
        val readThreads = CopyOnWriteArrayList<String>()
        val source = object : ThreadReadAheadSource {
            private val backing = mapOf("s" to summary("s"))
            override val summaries: Map<String, SessionSummary>
                get() {
                    sourceThreads += currentThreadBaseName()
                    return backing
                }
            override val isInForeground: Boolean
                get() {
                    sourceThreads += currentThreadBaseName()
                    return true
                }
            override val isAwaited: Boolean
                get() {
                    sourceThreads += currentThreadBaseName()
                    return false
                }
            override val network: ThreadReadAhead.Network?
                get() {
                    sourceThreads += currentThreadBaseName()
                    return ThreadReadAhead.Network()
                }
            val completed = CopyOnWriteArrayList<String>()
            override fun follows(sessionId: String): Boolean {
                sourceThreads += currentThreadBaseName()
                return false
            }
            override fun didReadAhead(sessionId: String) {
                sourceThreads += currentThreadBaseName()
                completed += sessionId
            }
        }
        val ahead = ThreadReadAhead(
            hostId = "host",
            cache = cache,
            source = source,
            scope = scope,
            read = { id ->
                readThreads += currentThreadBaseName()
                snapshotFor(id)
            },
            sleep = { ms -> if (ms == 3_000L) awaitCancellation() },
            computeDispatcher = computeDispatcher,
        )
        try {
            withContext(mainDispatcher) {
                ahead.connected()
                ahead.synced()
            }
            withContext(mainDispatcher) {
                ahead.awaitIdleForTest()
            }
            assertEquals(listOf("s"), source.completed.toList())
            assertEquals(listOf("read-ahead-compute"), readThreads.toList())
            assertTrue(sourceThreads.isNotEmpty())
            assertTrue(sourceThreads.all { it == "read-ahead-main" })
            // 1: likely (first pass), 2: read(id), 3: ThreadState.fromSnapshot, 4: likely (second pass).
            assertEquals(4, computeDispatcher.dispatches.get())
            assertNotNull(cache.thread("s", "host"))
        } finally {
            withContext(mainDispatcher) { ahead.stop() }
            scope.cancel()
            cache.close()
            mainDispatcher.close()
            rawCompute.close()
        }
    }

    @Test
    fun `archiving or stopping while decoding off the main dispatcher skips writing to disk`(@TempDir dir: File) = runBlocking {
        for (mode in listOf("archive", "stop")) {
            val mainDispatcher = Executors.newSingleThreadExecutor { Thread(it, "read-ahead-main-$mode") }.asCoroutineDispatcher()
            val rawCompute = Executors.newSingleThreadExecutor { Thread(it, "read-ahead-compute-$mode") }.asCoroutineDispatcher()
            val scope = CoroutineScope(SupervisorJob() + mainDispatcher)
            val cache = DeviceCache(File(dir, mode))
            val source = Source(mapOf("s" to summary("s")))
            lateinit var ahead: ThreadReadAhead
            val computeDispatcher = CountingDispatcher(rawCompute) { count ->
                // Dispatch #3 is ThreadState.fromSnapshot(snapshot); mutate state on main while decoding runs off-main.
                if (count == 3) {
                    val mutated = CompletableDeferred<Unit>()
                    scope.launch {
                        if (mode == "archive") {
                            source.summaries = mapOf("s" to summary("s", archivedAt = 5.0))
                        } else {
                            ahead.stop()
                        }
                        mutated.complete(Unit)
                    }
                    runBlocking { mutated.await() }
                }
            }
            ahead = ThreadReadAhead(
                hostId = "host",
                cache = cache,
                source = source,
                scope = scope,
                read = { id -> snapshotFor(id) },
                sleep = { ms -> if (ms == 3_000L) awaitCancellation() },
                computeDispatcher = computeDispatcher,
            )
            try {
                withContext(mainDispatcher) {
                    ahead.connected()
                    ahead.synced()
                }
                withContext(mainDispatcher) {
                    ahead.awaitIdleForTest()
                }
                cache.flushNow()
                assertEquals(0, cache.readAheadWritesForTest)
                assertNull(cache.thread("s", "host"))
                assertTrue(source.completed.isEmpty())
            } finally {
                withContext(mainDispatcher) { ahead.stop() }
                scope.cancel()
                cache.close()
                mainDispatcher.close()
                rawCompute.close()
            }
        }
    }
}
