package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class DeviceCacheReadAheadTest {
    private fun summary(
        id: String,
        updatedAt: Double = 1.0,
        waits: Boolean = false,
        status: SessionStatus = SessionStatus.READY,
        origin: SessionOrigin = SessionOrigin.USER,
        parentId: String? = null,
        archivedAt: Double? = null,
        botId: String? = null,
        prepared: Boolean = false,
        attention: SessionAttention = SessionAttention.NONE,
    ) = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/project",
        status = status,
        attention = attention,
        permissionCount = if (waits) 1 else 0,
        updatedAt = updatedAt,
        parentId = parentId,
        origin = origin,
        archivedAt = archivedAt,
        bot = botId?.let { BotSessionRef(botId = it, role = BotSessionRef.Role.MAIN) },
        prepared = if (prepared) PreparedInfo(openedAt = updatedAt) else null,
    )

    private fun thread(id: String, updatedAt: Double = 1.0, text: String = "Hi") = ThreadState.fromSnapshot(
        SessionSnapshot(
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
                    add(buildJsonObject { put("kind", "text"); put("text", text) })
                })
            }),
            seq = 1,
        ),
    )

    private fun text(cache: DeviceCache, id: String): String? =
        cache.thread(id, "host")?.entries?.firstOrNull()?.get("content")
            ?.let { (it as? JsonArray)?.firstOrNull() }
            ?.let { (it as? JsonObject)?.get("text") }
            ?.let { (it as? JsonPrimitive)?.content }

    private fun jsonFiles(root: File): List<File> =
        if (!root.exists()) emptyList()
        else root.walkTopDown().filter { it.isFile && it.extension == "json" }.toList()

    @Test
    fun `opened and read-ahead threads have independent limits and do not evict each other`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            val start = 100_000L
            for (index in 0 until 12) {
                cache.save(thread("opened-$index"), "host", start + index * 1_000L)
            }
            cache.flushNow()
            for (index in 0 until 35) {
                cache.saveReadAhead(thread("ahead-$index", updatedAt = index.toDouble()), summary("ahead-$index", updatedAt = index.toDouble()), "host")
            }

            val opened = (0 until 12).filter { cache.thread("opened-$it", "host") != null }
            val ahead = (0 until 35).filter { cache.thread("ahead-$it", "host") != null }
            assertEquals((2 until 12).toList(), opened)
            assertEquals((5 until 35).toList(), ahead)

            // Opening a read-ahead thread takes the place of the oldest opened thread.
            cache.save(thread("ahead-34", text = "opened"), "host", start + 20_000L)
            cache.flushNow()
            assertNull(cache.thread("opened-2", "host"))
            assertTrue((3 until 12).all { cache.thread("opened-$it", "host") != null })
            assertTrue((5 until 35).all { cache.thread("ahead-$it", "host") != null })
        } finally {
            cache.close()
        }
    }

    @Test
    fun `expected sessions displaced from opened slots stay in the read-ahead pool and go last`(@TempDir dir: File) {
        val limits = DeviceCache.Limits(threadsPerHost = 1, threadsAheadPerHost = 2)
        val cache = DeviceCache(dir, limits)
        try {
            cache.expect(listOf("old", "left"), "host")
            cache.save(thread("left"), "host", 10_000L)
            cache.save(thread("last"), "host", 20_000L)
            cache.flushNow()
            assertTrue(cache.saveReadAhead(thread("old", updatedAt = 1.0), summary("old", updatedAt = 1.0), "host"))
            // Not in the expected set, so it is evicted immediately and reported as not kept.
            assertFalse(cache.saveReadAhead(thread("new", updatedAt = 9.0), summary("new", updatedAt = 9.0), "host"))
            assertEquals(
                listOf("left", "last", "old"),
                listOf("left", "last", "old", "new").filter { cache.thread(it, "host") != null },
            )
        } finally {
            cache.close()
        }
    }

    @Test
    fun `read-ahead records both host timestamps and wait state and upgrades old files`(@TempDir dir: File) = runBlocking {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("opened", updatedAt = 5.0), "host", 10_000L)
            cache.flushNow()
            assertTrue(cache.saveReadAhead(thread("ahead", updatedAt = 8.0), summary("ahead", updatedAt = 5.0, waits = true), "host"))
            cache.flushNow()
            val notes = cache.notes("host")
            val note = notes?.get("ahead")
            assertEquals(5.0, note?.listedAt)
            assertEquals(8.0, note?.updatedAt)
            assertTrue(note?.waits == true)
            assertEquals(SessionOrigin.USER, note?.origin)
            assertTrue(note?.isReadAhead == true)
            assertTrue(note?.isCurrent(summary("ahead", updatedAt = 5.0, waits = true)) == true)
            assertTrue(note?.isCurrent(summary("ahead", updatedAt = 8.0, waits = true)) == true)
            assertFalse(note?.isCurrent(summary("ahead", updatedAt = 9.0, waits = true)) == true)
            assertFalse(note?.isCurrent(summary("ahead", updatedAt = 8.0, waits = false)) == true)

            val freshAfterRestart = DeviceCache(dir)
            try {
                assertEquals(notes, freshAfterRestart.notes("host"))
            } finally {
                freshAfterRestart.close()
            }

            // Upgrade from an older version without threads.json metadata.
            assertTrue(cache.notesFileForTest("host").delete())
            val old = cache.threadFileForTest("ahead", "host")
            old.writeText(
                """{"version":1,"content":{"savedAt":1,"session":{"id":"ahead","updatedAt":11,"status":"ready"},"entries":[]}}""",
            )
            val upgraded = DeviceCache(dir)
            try {
                val upgradedNotes = upgraded.notes("host")
                assertEquals(5.0, upgradedNotes?.get("opened")?.updatedAt)
                assertEquals(11.0, upgradedNotes?.get("ahead")?.updatedAt)
                assertFalse(upgradedNotes?.get("ahead")?.isReadAhead ?: true)
            } finally {
                upgraded.close()
            }
        } finally {
            cache.close()
        }
    }

    @Test
    fun `deleting a session voids written pending and in-flight read-ahead copies`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("written"), "host", 10_000L)
            cache.save(thread("keep"), "host", 10_001L)
            cache.flushNow()
            cache.save(thread("written", text = "later"), "host", 10_002L)
            cache.save(thread("waiting"), "host", 10_003L)
            val read = cache.reading("late", "host")
            cache.flush()
            cache.remove(listOf("written", "waiting", "late"), "host")
            assertFalse(cache.saveReadAhead(thread("late"), summary("late"), "host", read))
            cache.flushNow()
            assertEquals(setOf("keep"), cache.notes("host")?.keys)
            val next = DeviceCache(dir)
            try {
                assertEquals(
                    listOf("keep"),
                    listOf("written", "waiting", "late", "keep").filter { next.thread(it, "host") != null },
                )
            } finally {
                next.close()
            }
        } finally {
            cache.close()
        }
    }

    @Test
    fun `removing the host and clearing cache void in-flight reads`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("opened"), "host", 10_000L)
            cache.flushNow()
            val hostRead = cache.reading("late-host", "host")
            cache.cancelReadAhead("host")
            assertFalse(cache.saveReadAhead(thread("late-host"), summary("late-host"), "host", hostRead))
            val resumedRead = cache.reading("resumed", "host")
            assertTrue(cache.saveReadAhead(thread("resumed"), summary("resumed"), "host", resumedRead))
            assertEquals(3, jsonFiles(dir).size)

            val pendingHostRead = cache.reading("late-remove", "host")
            cache.save(thread("waiting"), "host", 10_001L)
            cache.remove("host")
            assertFalse(cache.saveReadAhead(thread("late-remove"), summary("late-remove"), "host", pendingHostRead))
            cache.flushNow()
            assertTrue(jsonFiles(dir).isEmpty())
            assertEquals(emptyMap<String, CachedThreadNote>(), cache.notes("host"))

            assertTrue(cache.saveReadAhead(thread("before-clear"), summary("before-clear"), "host"))
            val clearRead = cache.reading("late-clear", "host")
            cache.removeAll()
            assertEquals(1, cache.clearings)
            assertFalse(cache.saveReadAhead(thread("late-clear"), summary("late-clear"), "host", clearRead))
            assertTrue(jsonFiles(dir).isEmpty())
            assertEquals(emptyMap<String, CachedThreadNote>(), cache.notes("host"))
        } finally {
            cache.close()
        }
    }

    @Test
    fun `unreadable cache metadata is not treated as empty and evicted`(@TempDir dir: File) {
        val limits = DeviceCache.Limits(threadsPerHost = 1, threadsAheadPerHost = 1)
        val cache = DeviceCache(dir, limits)
        try {
            cache.saveReadAhead(thread("keep"), summary("keep"), "host")
            cache.flushNow()
            val sidecar = cache.notesFileForTest("host")
            sidecar.writeText("not valid json")
            cache.forgetNotesForTest("host")
            cache.saveReadAhead(thread("new"), summary("new", 2.0), "host")
            cache.flushNow()
            assertNotNull(cache.thread("keep", "host"))
            assertNotNull(cache.thread("new", "host"))
            assertNull(cache.notes("host"))
        } finally {
            cache.close()
        }
    }

    @Test
    fun `read-ahead bytes do not populate the opened-thread entry size cache`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            assertTrue(cache.saveReadAhead(thread("ahead"), summary("ahead"), "host"))
            assertEquals(0, cache.encodedEntryCountForTest)
        } finally {
            cache.close()
        }
    }

    @Test
    fun `a pending opened thread wins over an older read-ahead result`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("s", text = "opened"), "host", 10_000L)
            val reading = cache.reading("s", "host")
            cache.save(thread("s", text = "read ahead"), "host", 11_000L)
            assertFalse(cache.saveReadAhead(thread("s", text = "stale"), summary("s"), "host", reading))
            cache.flushNow()
            assertEquals("read ahead", text(cache, "s"))
        } finally {
            cache.close()
        }
    }

    @Test
    fun `a read started after an opened save replaces that pending save`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("s", text = "opened"), "host", 10_000L)
            val reading = cache.reading("s", "host")
            assertTrue(cache.saveReadAhead(thread("s", updatedAt = 2.0, text = "newer"), summary("s", 2.0), "host", reading))
            cache.flushNow()
            assertEquals("newer", text(cache, "s"))
            assertEquals(2.0, cache.notes("host")?.get("s")?.updatedAt)
            assertFalse(cache.notes("host")?.get("s")?.isReadAhead ?: true)
        } finally {
            cache.close()
        }
    }

    @Test
    fun `a failed pending write removed before retry stays deleted`(@TempDir dir: File) {
        val blocked = File(dir, "blocked")
        blocked.writeText("file instead of folder")
        val cache = DeviceCache(blocked)
        try {
            cache.save(thread("deleted"), "host")
            cache.save(thread("kept"), "host")
            cache.flushNow()
            cache.remove(listOf("deleted"), "host")
            assertTrue(blocked.delete())
            cache.flushNow()
            assertNull(cache.thread("deleted", "host"))
            assertNotNull(cache.thread("kept", "host"))
        } finally {
            cache.close()
        }
    }

    @Test
    fun `a thread deleted while being written does not come back`(@TempDir dir: File) {
        val blocked = File(dir, "blocked")
        blocked.writeText("file instead of folder")
        val cache = DeviceCache(blocked)
        val large = thread("s", text = "Long. ".repeat(40_000))
        try {
            for (waitMs in 0L until 8L) {
                cache.save(large, "host")
                cache.flush()
                if (waitMs > 0L) Thread.sleep(waitMs)
                cache.remove(listOf("s"), "host")
                cache.notes("host")
                assertNull(cache.thread("s", "host"))
            }
        } finally {
            cache.close()
        }
    }

    @Test
    fun `pending opened thread blocked by shouldWrite during debounce is not written`(@TempDir dir: File) {
        val cache = DeviceCache(dir, delayMillis = 60_000L)
        var allowed = true
        try {
            cache.save(thread("s"), "host", 10_000L, shouldWrite = { allowed })
            allowed = false
            assertNull(cache.thread("s", "host"))
            cache.flushNow()
            assertNull(cache.thread("s", "host"))
            assertTrue(jsonFiles(dir).isEmpty())
        } finally {
            cache.close()
        }
    }

    @Test
    fun `stopWriting prevents read-ahead writes from reaching disk`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            val reading = cache.reading("s", "host")
            cache.stopWriting()
            assertFalse(cache.saveReadAhead(thread("s"), summary("s"), "host", reading))
            assertTrue(jsonFiles(dir).isEmpty())
        } finally {
            cache.close()
        }
    }

    @Test
    fun `read-ahead invalidated while loading host metadata writes nothing and never overwrites user save`(
        @TempDir dir: File,
    ) {
        val callerPool = Executors.newFixedThreadPool(2)
        try {
            // 1. Sign-out (cancelReadAhead) during notesOnExecutor writes zero files.
            run {
                val sub = File(dir, "cancel")
                val cache = DeviceCache(sub)
                try {
                    val reading = cache.reading("s", "host")
                    val entered = CountDownLatch(1)
                    val release = CountDownLatch(1)
                    cache.onAfterReadAheadNotesForTest = {
                        entered.countDown()
                        assertTrue(release.await(5, TimeUnit.SECONDS))
                    }
                    val writeFuture = callerPool.submit<Boolean> {
                        cache.saveReadAhead(thread("s", text = "stale"), summary("s"), "host", reading)
                    }
                    assertTrue(entered.await(5, TimeUnit.SECONDS))
                    cache.cancelReadAhead("host")
                    release.countDown()
                    assertFalse(writeFuture.get(5, TimeUnit.SECONDS))
                    assertEquals(0, cache.readAheadWritesForTest)
                    assertFalse(cache.threadFileForTest("s", "host").exists())
                    assertFalse(cache.notesFileForTest("host").exists())
                } finally {
                    cache.close()
                }
            }

            // 2. Host removal (remove(hostId)) during notesOnExecutor writes zero bytes before deletion.
            run {
                val sub = File(dir, "remove-host")
                val cache = DeviceCache(sub)
                try {
                    val reading = cache.reading("s", "host")
                    val genBefore = cache.hostGenerationForTest("host")
                    val entered = CountDownLatch(1)
                    val release = CountDownLatch(1)
                    cache.onAfterReadAheadNotesForTest = {
                        entered.countDown()
                        assertTrue(release.await(5, TimeUnit.SECONDS))
                    }
                    val writeFuture = callerPool.submit<Boolean> {
                        cache.saveReadAhead(thread("s", text = "stale"), summary("s"), "host", reading)
                    }
                    assertTrue(entered.await(5, TimeUnit.SECONDS))
                    val removeFuture = callerPool.submit { cache.remove("host") }
                    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
                    while (cache.hostGenerationForTest("host") == genBefore && System.nanoTime() < deadline) {
                        Thread.yield()
                    }
                    assertTrue(cache.hostGenerationForTest("host") > genBefore)
                    release.countDown()
                    assertFalse(writeFuture.get(5, TimeUnit.SECONDS))
                    removeFuture.get(5, TimeUnit.SECONDS)
                    assertEquals(0, cache.readAheadWritesForTest)
                    assertTrue(jsonFiles(sub).isEmpty())
                } finally {
                    cache.close()
                }
            }

            // 3. User opens and saves the session during notesOnExecutor: stale read-ahead writes nothing and preserves user copy.
            run {
                val sub = File(dir, "user-save")
                val cache = DeviceCache(sub, delayMillis = 60_000L)
                try {
                    val reading = cache.reading("s", "host")
                    val entered = CountDownLatch(1)
                    val release = CountDownLatch(1)
                    cache.onAfterReadAheadNotesForTest = {
                        entered.countDown()
                        assertTrue(release.await(5, TimeUnit.SECONDS))
                    }
                    val writeFuture = callerPool.submit<Boolean> {
                        cache.saveReadAhead(thread("s", text = "stale read-ahead"), summary("s"), "host", reading)
                    }
                    assertTrue(entered.await(5, TimeUnit.SECONDS))
                    cache.save(thread("s", updatedAt = 2.0, text = "user opened"), "host", 20_000L)
                    release.countDown()
                    assertFalse(writeFuture.get(5, TimeUnit.SECONDS))
                    assertEquals(0, cache.readAheadWritesForTest)
                    assertFalse(cache.threadFileForTest("s", "host").exists())
                    cache.flushNow()
                    assertEquals("user opened", text(cache, "s"))
                    assertFalse(cache.notes("host")?.get("s")?.isReadAhead ?: true)
                } finally {
                    cache.close()
                }
            }

            // 4. Unreadable threads.json fallback branch also rechecks before writing.
            run {
                val sub = File(dir, "unreadable-fallback")
                val cache = DeviceCache(sub)
                try {
                    val sidecar = cache.notesFileForTest("host")
                    sidecar.parentFile?.mkdirs()
                    sidecar.writeText("not valid json")
                    val reading = cache.reading("s", "host")
                    val entered = CountDownLatch(1)
                    val release = CountDownLatch(1)
                    cache.onAfterReadAheadNotesForTest = {
                        entered.countDown()
                        assertTrue(release.await(5, TimeUnit.SECONDS))
                    }
                    val writeFuture = callerPool.submit<Boolean> {
                        cache.saveReadAhead(thread("s", text = "stale"), summary("s"), "host", reading)
                    }
                    assertTrue(entered.await(5, TimeUnit.SECONDS))
                    cache.cancelReadAhead("host")
                    release.countDown()
                    assertFalse(writeFuture.get(5, TimeUnit.SECONDS))
                    assertEquals(0, cache.readAheadWritesForTest)
                    assertFalse(cache.threadFileForTest("s", "host").exists())
                } finally {
                    cache.close()
                }
            }
        } finally {
            callerPool.shutdownNow()
        }
    }

    @Test
    fun `rebuilding read-ahead index skips a damaged thread file and keeps read-ahead working`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("healthy-1", updatedAt = 5.0), "host", 10_000L)
            cache.save(thread("healthy-2", updatedAt = 7.0), "host", 11_000L)
            cache.flushNow()
            assertTrue(cache.notesFileForTest("host").delete())
            val damaged = cache.threadFileForTest("damaged", "host")
            damaged.writeText("{truncated")
        } finally {
            cache.close()
        }

        val rebuilt = DeviceCache(dir)
        try {
            val notes = rebuilt.notes("host")
            assertNotNull(notes)
            assertEquals(setOf("healthy-1", "healthy-2"), notes?.keys)
            assertEquals(5.0, notes?.get("healthy-1")?.updatedAt)
            assertEquals(7.0, notes?.get("healthy-2")?.updatedAt)

            assertTrue(rebuilt.saveReadAhead(thread("ahead-new", updatedAt = 9.0), summary("ahead-new", updatedAt = 9.0), "host"))
            assertTrue(rebuilt.notes("host")?.get("ahead-new")?.isReadAhead == true)
            assertNotNull(rebuilt.thread("ahead-new", "host"))

            // Damaged file is conservatively kept on disk rather than deleted.
            val damaged = rebuilt.threadFileForTest("damaged", "host")
            assertTrue(damaged.exists())
            assertEquals("{truncated", damaged.readText())
        } finally {
            rebuilt.close()
        }
    }

    @Test
    fun `an unreadable thread file aborts index rebuild without writing partial threads json and recovers once readable`(
        @TempDir dir: File,
    ) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("healthy-1", updatedAt = 5.0), "host", 10_000L)
            cache.save(thread("healthy-2", updatedAt = 7.0), "host", 11_000L)
            cache.flushNow()
            assertTrue(cache.notesFileForTest("host").delete())
        } finally {
            cache.close()
        }

        val rebuilt = DeviceCache(dir)
        try {
            val blocked = rebuilt.threadFileForTest("healthy-2", "host")
            rebuilt.readTextForTest = { file ->
                if (file.name == blocked.name) throw IOException("simulated read failure") else null
            }
            assertNull(rebuilt.notes("host"))
            assertFalse(rebuilt.notesFileForTest("host").exists())

            rebuilt.readTextForTest = { file ->
                if (file.name == blocked.name) throw SecurityException("simulated locked storage") else null
            }
            assertNull(rebuilt.notes("host"))
            assertFalse(rebuilt.notesFileForTest("host").exists())

            // Once readable again, rebuilding indexes every thread and persists threads.json.
            rebuilt.readTextForTest = null
            val recovered = rebuilt.notes("host")
            assertNotNull(recovered)
            assertEquals(setOf("healthy-1", "healthy-2"), recovered?.keys)
            assertEquals(5.0, recovered?.get("healthy-1")?.updatedAt)
            assertEquals(7.0, recovered?.get("healthy-2")?.updatedAt)
            assertFalse(recovered?.get("healthy-2")?.isReadAhead ?: true)
            assertTrue(rebuilt.notesFileForTest("host").exists())
        } finally {
            rebuilt.close()
        }
    }

    @Test
    fun `an out-of-memory error while decoding a thread file aborts index rebuild without throwing or writing partial threads json`(
        @TempDir dir: File,
    ) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("healthy-1", updatedAt = 5.0), "host", 10_000L)
            cache.save(thread("healthy-2", updatedAt = 7.0), "host", 11_000L)
            cache.flushNow()
            assertTrue(cache.notesFileForTest("host").delete())
        } finally {
            cache.close()
        }

        val rebuilt = DeviceCache(dir)
        try {
            val blocked = rebuilt.threadFileForTest("healthy-2", "host")
            rebuilt.onBeforeDecodeThreadForTest = { file ->
                if (file.name == blocked.name) throw OutOfMemoryError("simulated decode OOM")
            }
            assertNull(rebuilt.notes("host"))
            assertFalse(rebuilt.notesFileForTest("host").exists())

            // Once decoding can succeed again, rebuilding indexes every thread and persists threads.json.
            rebuilt.onBeforeDecodeThreadForTest = null
            val recovered = rebuilt.notes("host")
            assertNotNull(recovered)
            assertEquals(setOf("healthy-1", "healthy-2"), recovered?.keys)
            assertEquals(5.0, recovered?.get("healthy-1")?.updatedAt)
            assertEquals(7.0, recovered?.get("healthy-2")?.updatedAt)
            assertFalse(recovered?.get("healthy-2")?.isReadAhead ?: true)
            assertTrue(rebuilt.notesFileForTest("host").exists())
        } finally {
            rebuilt.close()
        }
    }
}
