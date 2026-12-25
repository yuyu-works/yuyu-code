package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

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
        private var summariesRead = 0
        var onSummariesRead: ((Int) -> Unit)? = null
        override var summaries: Map<String, SessionSummary>
            get() {
                summariesRead += 1
                onSummariesRead?.invoke(summariesRead)
                return currentSummaries
            }
            set(value) { currentSummaries = value }
        fun resetSummaryReads() { summariesRead = 0 }
        override var isInForeground = true
        override var isAwaited = false
        override var network: ThreadReadAhead.Network? = ThreadReadAhead.Network()
        val followed = mutableSetOf<String>()
        val completed = mutableListOf<String>()
        override fun follows(sessionId: String) = sessionId in followed
        override fun didReadAhead(sessionId: String) { completed += sessionId }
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
    ) = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/project",
        status = status,
        attention = attention,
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
        val readAhead = ThreadReadAhead("host", cache, source, scope, { id ->
            asked += id
            readStarted.complete(Unit)
            try {
                readDelay(id)
                onRead(id)
                snapshotFor(id)
            } catch (error: CancellationException) {
                cancelled += id
                throw error
            }
        })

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
        val sessionIds = listOf("new-1", "new-2", "new-3")
        val harness = Harness(this, dir, sessionIds.map { summary(it) })
        try {
            harness.connect()
            idle(harness.readAhead)
            harness.readAhead.disconnected()
            val next = DeviceCache(dir)
            for (id in sessionIds) {
                val cached = next.thread(id, "host")
                assertEquals(id, cached?.session?.get("id")?.toString()?.trim('"'))
                assertEquals("Message $id", text(cached))
            }
            next.close()
        } finally { harness.close() }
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
        } finally { harness.close() }
    }

    @Test
    fun `raw snapshot request is cancelled on the channel and restarted after the user reply`(@TempDir dir: File) = runTest {
        val channel = FixtureChannel()
        var first = true
        val cache = DeviceCache(dir)
        val source = Source(mapOf("s" to summary("s")))
        val client = HostClient(channel)
        val cancelled = CompletableDeferred<Unit>()
        val snapshotStarted = CompletableDeferred<Unit>()
        channel.handle("sessions.snapshot") { params ->
            snapshotStarted.complete(Unit)
            if (first) {
                first = false
                kotlinx.coroutines.suspendCancellableCoroutine<Unit> { continuation ->
                    continuation.invokeOnCancellation { cancelled.complete(Unit) }
                }
            }
            YuyuJson.encodeToJsonElement(SessionSnapshot.serializer(), snapshotFor(params["sessionId"]?.toString()?.trim('"') ?: "s"))
        }
        val ahead = ThreadReadAhead("host", cache, source, this, { client.snapshot(it) })
        try {
            ahead.connected()
            ahead.synced()
            advanceTimeBy(2_000)
            runCurrent()
            snapshotStarted.await()
            assertEquals("sessions.snapshot", channel.recorded.single().method)
            source.isAwaited = true
            ahead.update()
            runCurrent()
            assertTrue(cancelled.isCompleted)
            assertFalse(ahead.isReadingForTest())
            source.isAwaited = false
            ahead.update()
            idle(ahead)
            assertEquals(2, channel.recorded.size)
            assertEquals("s", cache.thread("s", "host")?.session?.get("id")?.toString()?.trim('"'))
        } finally {
            ahead.stop()
            cache.close()
        }
    }

    @Test
    fun `slow reads rest for ten minutes and a network change retries immediately`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(summary("a")), readDelay = { delay(4_000) })
        try {
            harness.connect()
            advanceTimeBy(2_000)
            runCurrent()
            harness.readStarted.await()
            advanceTimeBy(3_000)
            runCurrent()
            assertEquals(listOf("a"), harness.asked)
            harness.source.summaries = mapOf("a" to summary("a", 2.0))
            harness.readDelay = {}
            harness.readAhead.update()
            runCurrent()
            assertEquals(listOf("a"), harness.asked)
            harness.source.network = ThreadReadAhead.Network(isExpensive = true, identity = "other")
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(listOf("a", "a"), harness.asked)
        } finally { harness.close() }
    }

    @Test
    fun `paid network reads ten foreground reads thirty and unknown constrained or background reads none`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, (0 until 40).map { summary("s$it", it.toDouble()) })
        try {
            harness.source.network = null
            harness.connect()
            runCurrent()
            assertTrue(harness.asked.isEmpty())
            harness.source.network = ThreadReadAhead.Network(isExpensive = true)
            harness.source.isInForeground = false
            harness.readAhead.update()
            runCurrent()
            assertTrue(harness.asked.isEmpty())
            harness.source.isInForeground = true
            harness.source.network = ThreadReadAhead.Network(isExpensive = true, isConstrained = true)
            harness.readAhead.update()
            runCurrent()
            assertTrue(harness.asked.isEmpty())
            harness.source.network = ThreadReadAhead.Network(isExpensive = true)
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(10, harness.asked.size)
            harness.source.network = ThreadReadAhead.Network()
            harness.readAhead.update()
            idle(harness.readAhead)
            assertEquals(30, harness.asked.size)
        } finally { harness.close() }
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
        } finally { harness.close() }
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
        } finally { harness.close() }
    }

    @Test
    fun `archived subagent and unknown sessions are filtered while task runs remain eligible`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(
            summary("archived", archivedAt = 5.0),
            summary("child", parentId = "parent"),
            summary("parent", archivedAt = 5.0),
            summary("unknown", origin = SessionOrigin.UNKNOWN),
            summary("prepared", prepared = true),
            summary("routine", origin = SessionOrigin.ROUTINE),
            summary("task", origin = SessionOrigin.TASK),
            summary("keep"),
        ))
        try {
            harness.connect()
            idle(harness.readAhead)
            assertEquals(listOf("keep", "routine", "task"), harness.asked)
            harness.cache.remove(listOf("keep"), "host")
            harness.cache.flushNow()
            assertTrue(harness.cache.thread("keep", "host") == null)
        } finally { harness.close() }
    }

    @Test
    fun `sync removes missing ordinary read-ahead but keeps task routine and unknown entries`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, emptyList())
        try {
            for ((id, origin) in listOf(
                "gone" to SessionOrigin.USER,
                "routine" to SessionOrigin.ROUTINE,
                "task" to SessionOrigin.TASK,
                "unknown" to SessionOrigin.UNKNOWN,
            )) {
                assertTrue(harness.cache.saveReadAhead(thread(id), summary(id, origin = origin), "host"))
            }
            harness.cache.flushNow()
            harness.connect()
            harness.readAhead.tidyForTest()
            harness.cache.flushNow()
            assertNull(harness.cache.thread("gone", "host"))
            assertTrue(harness.cache.thread("routine", "host") != null)
            assertTrue(harness.cache.thread("task", "host") != null)
            assertTrue(harness.cache.thread("unknown", "host") != null)
        } finally { harness.close() }
    }

    @Test
    fun `sync removes cached sessions archived directly or through a parent`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(
            summary("child", parentId = "parent"),
            summary("parent", archivedAt = 9.0),
            summary("other"),
        ))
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
            assertTrue(harness.cache.thread("other", "host") != null)
        } finally { harness.close() }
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
        } finally { harness.close() }
    }

    @Test
    fun `archiving or deleting the active session cancels the snapshot request`(@TempDir dir: File) = runTest {
        for (target in listOf("self", "parent", "delete")) {
            val activeId = if (target == "parent") "child" else "self"
            val sessions = if (target == "parent") {
                listOf(summary("child", parentId = "parent"), summary("parent"))
            } else {
                listOf(summary("self"))
            }
            val harness = Harness(this, File(dir, target), sessions, readDelay = { awaitCancellation() })
            try {
                harness.connect()
                advanceTimeBy(2_000)
                runCurrent()
                harness.readStarted.await()
                if (target == "delete") {
                    harness.source.summaries = emptyMap()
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

                assertEquals(listOf(activeId), harness.cancelled)
                assertFalse(harness.readAhead.isReadingForTest())
                assertNull(harness.cache.thread(activeId, "host"))
            } finally { harness.close() }
        }
    }

    @Test
    fun `archive tidy invalidates a queued cache write before it reaches disk`(@TempDir dir: File) = runTest {
        val harness = Harness(this, dir, listOf(
            summary("parent", archivedAt = 5.0),
            summary("child", parentId = "parent"),
        ))
        try {
            harness.cache.save(thread("child"), "host")
            harness.readAhead.tidyForTest()
            harness.cache.flushNow()
            assertNull(harness.cache.thread("child", "host"))
        } finally { harness.close() }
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
        } finally { harness.close() }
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
        } finally { harness.close() }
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
            summary("wait", 0.0, status = SessionStatus.AWAITING_PERMISSION),
        ).map { if (it.id == "wait") it.copy(permissionCount = 1) else it }.associateBy { it.id }
        assertEquals(
            listOf("wait", "running", "failed", "unread", "bot", "new", "bot-old", "old"),
            ThreadReadAhead.likelyForTest(all, 30),
        )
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
        } finally { harness.close() }
    }

    @Test
    fun `parent and self archive or confirmed removal during a read leave no file`(@TempDir dir: File) = runTest {
        for (change in listOf("self", "parent", "delete")) {
            val sessions = if (change == "parent") {
                listOf(summary("child", parentId = "parent"), summary("parent"))
            } else {
                listOf(summary("self"))
            }
            val harness = Harness(this, File(dir, change), sessions)
            try {
                harness.onRead = { id ->
                    if (change == "delete") {
                        harness.source.summaries = emptyMap()
                        harness.cache.remove(listOf(id), "host")
                    } else {
                        val changed = harness.source.summaries.toMutableMap()
                        val target = if (change == "parent") "parent" else id
                        changed[target] = changed.getValue(target).copy(archivedAt = 9.0)
                        harness.source.summaries = changed
                        harness.readAhead.tidy()
                    }
                }
                harness.connect()
                idle(harness.readAhead)
                assertTrue(harness.cache.thread(if (change == "parent") "child" else "self", "host") == null)
            } finally { harness.close() }
        }
    }

    @Test
    fun `archiving self parent or another session during cache write is rechecked`(@TempDir dir: File) = runTest {
        for (target in listOf("child", "parent", "other")) {
            val harness = Harness(this, File(dir, target), listOf(
                summary("child", parentId = "parent"),
                summary("parent"),
                summary("other"),
            ))
            try {
                harness.source.followed += setOf("parent", "other")
                harness.connect()
                harness.source.resetSummaryReads()
                harness.source.onSummariesRead = { count ->
                    if (count == 4) {
                        harness.source.summaries = harness.source.summaries.toMutableMap().apply {
                            this[target] = getValue(target).copy(archivedAt = 5.0)
                        }
                        harness.source.onSummariesRead = null
                    }
                }
                idle(harness.readAhead)
                harness.cache.flushNow()
                val expected = if (target == "other") "child" else null
                assertEquals(expected, harness.cache.thread("child", "host")?.session?.get("id")?.toString()?.trim('"'))
            } finally { harness.close() }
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
        } finally { harness.close() }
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
        } finally { harness.close() }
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
            harness.readAhead.disconnected()
            harness.readDelay = {}
            harness.connect()
            idle(harness.readAhead)
            assertEquals(listOf("a", "a"), harness.asked)
            assertTrue(harness.cache.thread("a", "host") != null)
        } finally { harness.close() }
    }

    @Test
    fun `host timestamps including a ten-minute phone clock skew determine whether to reread`(@TempDir dir: File) = runTest {
        for (offset in listOf(-600_000.0, 600_000.0)) {
            val timestamp = System.currentTimeMillis().toDouble() + offset
            val seed = DeviceCache(File(dir, offset.toLong().toString()))
            try {
                assertTrue(seed.saveReadAhead(thread("same", timestamp), summary("same", timestamp), "host"))
                seed.flushNow()
                val harness = Harness(this, seed.folder, listOf(summary("same", timestamp)))
                try {
                    harness.connect()
                    idle(harness.readAhead)
                    assertTrue(harness.asked.isEmpty())
                    harness.source.summaries = mapOf("same" to summary("same", timestamp + 1))
                    harness.readAhead.update()
                    idle(harness.readAhead)
                    assertEquals(listOf("same"), harness.asked)
                } finally { harness.close() }
            } finally { seed.close() }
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
        } finally { harness.close() }
    }

}
