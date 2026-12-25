package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.runBlocking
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
            ?.let { (it as? kotlinx.serialization.json.JsonArray)?.firstOrNull() }
            ?.let { (it as? kotlinx.serialization.json.JsonObject)?.get("text") }
            ?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }

    @Test
    fun `opened and read-ahead threads have independent limits and expected threads survive`(@TempDir dir: File) {
        val cache = DeviceCache(dir, DeviceCache.Limits(threadsPerHost = 2, threadsAheadPerHost = 3))
        try {
            repeat(4) { index -> cache.save(thread("opened-$index"), "host", 10_000L + index) }
            cache.expect((0..2).map { "ahead-$it" }, "host")
            repeat(5) { index ->
                assertEquals(index < 3, cache.saveReadAhead(thread("ahead-$index"), summary("ahead-$index"), "host"))
            }
            cache.flushNow()

            assertEquals(listOf("opened-2", "opened-3").filter { cache.thread(it, "host") != null }, listOf("opened-2", "opened-3"))
            assertEquals(listOf("ahead-0", "ahead-1", "ahead-2").filter { cache.thread(it, "host") != null }, listOf("ahead-0", "ahead-1", "ahead-2"))
            cache.save(thread("ahead-4", text = "opened"), "host", 20_000L)
            cache.flushNow()
            assertNotNull(cache.thread("opened-3", "host"))
            assertNotNull(cache.thread("ahead-0", "host"))
        } finally {
            cache.close()
        }
    }

    @Test
    fun `read-ahead records both host timestamps and wait state and upgrades old files`(@TempDir dir: File) = runBlocking {
        val cache = DeviceCache(dir)
        try {
            cache.saveReadAhead(thread("ahead", 8.0), summary("ahead", 5.0, waits = true), "host")
            cache.flushNow()
            val note = cache.notes("host")?.get("ahead")
            assertEquals(5.0, note?.listedAt)
            assertEquals(8.0, note?.updatedAt)
            assertTrue(note?.waits == true)
            assertEquals(SessionOrigin.USER, note?.origin)
            assertTrue(note?.isReadAhead == true)
            assertTrue(note?.isCurrent(summary("ahead", 8.0, waits = true)) == true)
            assertFalse(note?.isCurrent(summary("ahead", 9.0, waits = true)) == true)

            cache.notesFileForTest("host").delete()
            cache.forgetNotesForTest("host")
            val old = cache.threadFileForTest("ahead", "host")
            old.writeText("""{"version":1,"content":{"savedAt":1,"session":{"id":"ahead","updatedAt":11,"status":"ready"},"entries":[]}}""")
            cache.forgetNotesForTest("host")
            assertEquals(11.0, cache.notes("host")?.get("ahead")?.updatedAt)
        } finally {
            cache.close()
        }
    }

    @Test
    fun `deleting a session voids pending read-ahead writes without affecting another thread`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("keep"), "host", 10_000)
            val read = cache.reading("late", "host")
            cache.save(thread("waiting"), "host", 10_001)
            val pendingRead = cache.reading("waiting", "host")
            cache.remove(listOf("late"), "host")
            cache.remove(listOf("waiting"), "host")
            assertFalse(cache.saveReadAhead(thread("late"), summary("late"), "host", read))
            assertFalse(cache.saveReadAhead(thread("waiting"), summary("waiting"), "host", pendingRead))
            cache.flushNow()
            assertNull(cache.thread("late", "host"))
            assertNull(cache.thread("waiting", "host"))
            assertNotNull(cache.thread("keep", "host"))
        } finally {
            cache.close()
        }
    }

    @Test
    fun `removing the host and clearing cache void in-flight reads`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            val hostRead = cache.reading("late-host", "host")
            cache.cancelReadAhead("host")
            assertFalse(cache.saveReadAhead(thread("late-host"), summary("late-host"), "host", hostRead))
            val resumedRead = cache.reading("resumed", "host")
            assertTrue(cache.saveReadAhead(thread("resumed"), summary("resumed"), "host", resumedRead))
            cache.remove("host")
            assertFalse(cache.saveReadAhead(thread("resumed"), summary("resumed"), "host", resumedRead))
            val clearRead = cache.reading("late-clear", "host")
            cache.removeAll()
            assertFalse(cache.saveReadAhead(thread("late-clear"), summary("late-clear"), "host", clearRead))
            assertTrue(cache.clearings > 0)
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
        } finally { cache.close() }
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
        } finally { cache.close() }
    }

    @Test
    fun `a read started after an opened save replaces that pending save`(@TempDir dir: File) {
        val cache = DeviceCache(dir)
        try {
            cache.save(thread("s", text = "opened"), "host", 10_000L)
            val reading = cache.reading("s", "host")
            assertTrue(cache.saveReadAhead(thread("s", text = "newer"), summary("s", 2.0), "host", reading))
            cache.flushNow()
            assertEquals("newer", text(cache, "s"))
            assertFalse(cache.notes("host")?.get("s")?.isReadAhead ?: true)
        } finally { cache.close() }
    }

    @Test
    fun `a failed pending write removed before retry stays deleted`(@TempDir dir: File) {
        val blocked = File(dir, "blocked")
        blocked.writeText("file instead of folder")
        val cache = DeviceCache(blocked)
        try {
            cache.save(thread("deleted"), "host")
            cache.flushNow()
            cache.remove(listOf("deleted"), "host")
            blocked.delete()
            cache.flushNow()
            assertNull(cache.thread("deleted", "host"))
        } finally { cache.close() }
    }

}
