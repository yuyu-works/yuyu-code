package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.HostFsEntry
import com.anzhiyu.yuyucode.kit.model.HostFsRoot
import com.anzhiyu.yuyucode.kit.model.HostFsRootsResult
import java.io.File
import java.io.IOException
import java.nio.file.Path
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

class HostRemoteFilesTest {

    private class RecordingHostChannel(
        private val handler: suspend (method: String, params: JsonObject) -> JsonElement?,
    ) : HostChannel {
        val requests = mutableListOf<Pair<String, JsonObject>>()
        override val events: Flow<HostEvent> = emptyFlow()

        override suspend fun request(method: String, params: JsonObject): JsonElement? {
            requests += method to params
            return handler(method, params)
        }
    }

    private fun encodedBytesObject(slice: ByteArray): JsonObject = buildJsonObject {
        put("\$bytes", Base64.getUrlEncoder().withoutPadding().encodeToString(slice))
        put("size", slice.size)
    }

    private fun fileReadResponse(
        name: String,
        fullBytes: ByteArray,
        offset: Long,
        length: Int,
        mimeType: String? = "application/pdf",
        mtimeMs: Double? = 1_734_192_837_123.5,
        kind: String? = "granted",
        reportedSize: Long = fullBytes.size.toLong(),
    ): JsonObject {
        val start = offset.toInt().coerceIn(0, fullBytes.size)
        val end = (start + length).coerceIn(start, fullBytes.size)
        val slice = fullBytes.copyOfRange(start, end)
        return buildJsonObject {
            if (kind != null) put("kind", kind)
            put("name", name)
            put("size", reportedSize)
            if (mimeType != null) put("mimeType", mimeType)
            put("offset", offset)
            put("length", slice.size)
            if (mtimeMs != null) put("mtimeMs", mtimeMs)
            put("bytes", encodedBytesObject(slice))
        }
    }

    // ------------------------------------------------------------------------
    // Issue #270: HostFsRoot / HostFsRootsResult deserialization
    // ------------------------------------------------------------------------

    @Test
    fun `fsRoots decodes desktop Windows payload omitting HostFsRoot id`() = runTest {
        val payload = """
            {
              "home": "C:\\Users\\Alice",
              "sep": "\\",
              "roots": [
                { "label": "Home", "path": "C:\\Users\\Alice", "kind": "home" },
                { "label": "C:", "path": "C:\\", "kind": "drive" }
              ]
            }
        """.trimIndent()
        val channel = RecordingHostChannel { method, _ ->
            assertEquals("fs.roots", method)
            YuyuJson.parseToJsonElement(payload)
        }

        val result = HostClient(channel).fsRoots()

        assertEquals("C:\\Users\\Alice", result.home)
        assertEquals("\\", result.sep)
        assertEquals("\\", result.effectiveSeparator)
        assertEquals(2, result.roots.size)

        val homeRoot = result.roots[0]
        assertNull(homeRoot.id)
        assertEquals("C:\\Users\\Alice", homeRoot.stableId)
        assertEquals("Home", homeRoot.label)
        assertEquals("C:\\Users\\Alice", homeRoot.path)
        assertEquals("home", homeRoot.kind)

        val driveRoot = result.roots[1]
        assertNull(driveRoot.id)
        assertEquals("C:\\", driveRoot.stableId)
        assertEquals("C:", driveRoot.label)
        assertEquals("C:\\", driveRoot.path)
        assertEquals("drive", driveRoot.kind)
    }

    @Test
    fun `HostFsRoot decodes both with and without id across YuyuJson`() {
        val withoutId = YuyuJson.decodeFromString<HostFsRoot>(
            """{"label":"Home","path":"/home/alice","kind":"home"}""",
        )
        assertNull(withoutId.id)
        assertEquals("/home/alice", withoutId.stableId)

        val withNullId = YuyuJson.decodeFromString<HostFsRoot>(
            """{"id":null,"label":"Root","path":"/","kind":"root"}""",
        )
        assertNull(withNullId.id)
        assertEquals("/", withNullId.stableId)

        val withBlankId = YuyuJson.decodeFromString<HostFsRoot>(
            """{"id":"   ","label":"Downloads","path":"/home/alice/Downloads","kind":"downloads"}""",
        )
        assertEquals("/home/alice/Downloads", withBlankId.stableId)

        val withExplicitId = YuyuJson.decodeFromString<HostFsRoot>(
            """{"id":"root-home","label":"Home","path":"/home/alice","kind":"home"}""",
        )
        assertEquals("root-home", withExplicitId.id)
        assertEquals("root-home", withExplicitId.stableId)

        val legacyResult = YuyuJson.decodeFromString<HostFsRootsResult>(
            """{"platform":"linux","separator":"/","roots":[{"id":"home","label":"Home","path":"/home/alice"}]}""",
        )
        assertEquals("/", legacyResult.effectiveSeparator)
        assertEquals(1, legacyResult.roots.size)
        assertEquals("home", legacyResult.roots[0].stableId)

        val symlinkDir = YuyuJson.decodeFromString<HostFsEntry>(
            """{"name":"link","path":"/tmp/link","kind":"symlink","targetKind":"dir","size":0,"mtimeMs":1000}""",
        )
        assertTrue(symlinkDir.isDirectory)
    }

    // ------------------------------------------------------------------------
    // Issue #265: Completed-download cache reuse, invalidation, atomicity & LRU
    // ------------------------------------------------------------------------

    @Test
    fun `downloadFileToDir reuses completed cached file with zero file_read calls`(@TempDir tempDir: Path) = runTest {
        val cacheRoot = tempDir.toFile()
        val payload = ByteArray(100) { i -> ((i * 31) and 0xff).toByte() }
        val mtimeMs = 1_734_192_837_123.5
        val readCalls = AtomicInteger(0)

        val channel = RecordingHostChannel { method, params ->
            assertEquals("file.read", method)
            readCalls.incrementAndGet()
            fileReadResponse(
                name = "report (final).pdf",
                fullBytes = payload,
                offset = params.long("offset") ?: 0L,
                length = params.int("length") ?: 32,
                mimeType = "application/pdf",
                mtimeMs = mtimeMs,
            )
        }
        val client = HostClient(channel)

        val firstProgress = mutableListOf<Pair<Long, Long>>()
        val (firstFile, firstName, firstMime) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/var/reports/report (final).pdf",
            chunkSize = 32,
            onProgress = { got, total -> firstProgress += got to total },
            hostId = "host-vps-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )

        assertEquals(4, readCalls.get())
        assertEquals("report (final).pdf", firstName)
        assertEquals("report (final).pdf", firstFile.name)
        assertEquals("application/pdf", firstMime)
        assertArrayEquals(payload, firstFile.readBytes())
        assertTrue(firstFile.canonicalPath.startsWith(cacheRoot.canonicalPath))
        assertEquals(payload.size.toLong() to payload.size.toLong(), firstProgress.last())

        // Simulate dismissing share sheet, leaving screen, and tapping the same unchanged file again.
        readCalls.set(0)
        val secondProgress = mutableListOf<Pair<Long, Long>>()
        val (secondFile, secondName, secondMime) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/var/reports/report (final).pdf",
            chunkSize = 32,
            onProgress = { got, total -> secondProgress += got to total },
            hostId = "host-vps-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )

        assertEquals(0, readCalls.get(), "Expected zero file.read RPCs on cache hit")
        assertEquals(firstFile.canonicalPath, secondFile.canonicalPath)
        assertEquals("report (final).pdf", secondName)
        assertEquals("report (final).pdf", secondFile.name)
        assertEquals("application/pdf", secondMime)
        assertArrayEquals(payload, secondFile.readBytes())
        assertEquals(listOf(payload.size.toLong() to payload.size.toLong()), secondProgress)
    }

    @Test
    fun `downloadFileToDir re-fetches and updates cache when mtime or size changes`(@TempDir tempDir: Path) = runTest {
        val cacheRoot = tempDir.toFile()
        var currentBytes = "version-one-bytes".encodeToByteArray()
        var currentMtime = 1_700_000_000_000.0
        val readCalls = AtomicInteger(0)

        val channel = RecordingHostChannel { _, params ->
            readCalls.incrementAndGet()
            fileReadResponse(
                name = "notes.txt",
                fullBytes = currentBytes,
                offset = params.long("offset") ?: 0L,
                length = params.int("length") ?: 1024,
                mimeType = "text/plain",
                mtimeMs = currentMtime,
            )
        }
        val client = HostClient(channel)

        val (v1File, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/srv/notes.txt",
            hostId = "host-1",
            expectedSize = currentBytes.size.toLong(),
            expectedMtimeMs = currentMtime,
        )
        assertEquals(1, readCalls.get())
        assertArrayEquals(currentBytes, v1File.readBytes())

        // Same size, new mtime -> must re-download and supersede old cached file.
        currentBytes = "version-two-bytes".encodeToByteArray()
        currentMtime = 1_700_000_005_000.0
        readCalls.set(0)
        val (v2File, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/srv/notes.txt",
            hostId = "host-1",
            expectedSize = currentBytes.size.toLong(),
            expectedMtimeMs = currentMtime,
        )
        assertEquals(1, readCalls.get())
        assertArrayEquals(currentBytes, v2File.readBytes())
        assertFalse(v1File.exists(), "Superseded cached version should be removed")

        // New size -> must re-download and cache new version.
        currentBytes = "version-three-is-longer-than-before".encodeToByteArray()
        currentMtime = 1_700_000_010_000.0
        readCalls.set(0)
        val (v3File, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/srv/notes.txt",
            hostId = "host-1",
            expectedSize = currentBytes.size.toLong(),
            expectedMtimeMs = currentMtime,
        )
        assertEquals(1, readCalls.get())
        assertArrayEquals(currentBytes, v3File.readBytes())
        assertFalse(v2File.exists())

        // Subsequent tap on v3 hits cache with zero RPCs.
        readCalls.set(0)
        val (v3Again, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/srv/notes.txt",
            hostId = "host-1",
            expectedSize = currentBytes.size.toLong(),
            expectedMtimeMs = currentMtime,
        )
        assertEquals(0, readCalls.get())
        assertEquals(v3File.canonicalPath, v3Again.canonicalPath)
    }

    @Test
    fun `downloadFileToDir re-fetches when cached file is deleted or truncated or metadata unavailable`(@TempDir tempDir: Path) = runTest {
        val cacheRoot = tempDir.toFile()
        val payload = ByteArray(64) { it.toByte() }
        val mtimeMs = 1_710_000_000_000.0
        val readCalls = AtomicInteger(0)

        val channel = RecordingHostChannel { _, params ->
            readCalls.incrementAndGet()
            fileReadResponse(
                name = "archive.bin",
                fullBytes = payload,
                offset = params.long("offset") ?: 0L,
                length = params.int("length") ?: 1024,
                mimeType = "application/octet-stream",
                mtimeMs = mtimeMs,
            )
        }
        val client = HostClient(channel)

        val (cachedFile, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/tmp/archive.bin",
            hostId = "host-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )
        assertEquals(1, readCalls.get())

        // Case 1: Truncate cached file on disk -> integrity check fails, fresh download occurs.
        cachedFile.writeBytes(payload.copyOf(10))
        readCalls.set(0)
        val (repairedFile, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/tmp/archive.bin",
            hostId = "host-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )
        assertEquals(1, readCalls.get())
        assertArrayEquals(payload, repairedFile.readBytes())

        // Case 2: Delete cached file on disk -> fresh download occurs.
        assertTrue(repairedFile.delete())
        readCalls.set(0)
        val (restoredFile, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/tmp/archive.bin",
            hostId = "host-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )
        assertEquals(1, readCalls.get())
        assertArrayEquals(payload, restoredFile.readBytes())

        // Case 3: Unavailable metadata (mtimeMs == 0.0) -> must not blindly reuse cache.
        readCalls.set(0)
        val (freshWhenNoMeta, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/tmp/archive.bin",
            hostId = "host-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = 0.0,
        )
        assertEquals(1, readCalls.get())
        assertArrayEquals(payload, freshWhenNoMeta.readBytes())
    }

    @Test
    fun `partial or failed transfers are cleaned up and never indexed as completed`(@TempDir tempDir: Path) = runTest {
        val cacheRoot = tempDir.toFile()
        val payload = ByteArray(90) { (it + 1).toByte() }
        val mtimeMs = 1_720_000_000_000.0
        var failSecondChunk = true
        val readCalls = AtomicInteger(0)

        val channel = RecordingHostChannel { _, params ->
            val callNum = readCalls.incrementAndGet()
            val offset = params.long("offset") ?: 0L
            if (failSecondChunk && offset > 0L) {
                throw HostRpcException("disconnected", "Connection lost on chunk $callNum")
            }
            fileReadResponse(
                name = "dataset.csv",
                fullBytes = payload,
                offset = offset,
                length = params.int("length") ?: 30,
                mimeType = "text/csv",
                mtimeMs = mtimeMs,
            )
        }
        val client = HostClient(channel)
        val cache = RemoteDownloadCache(cacheRoot)

        var failure: Throwable? = null
        try {
            client.downloadFileToDir(
                cacheRoot = cacheRoot,
                path = "/data/dataset.csv",
                chunkSize = 30,
                hostId = "host-1",
                expectedSize = payload.size.toLong(),
                expectedMtimeMs = mtimeMs,
                downloadCache = cache,
            )
        } catch (err: HostRpcException) {
            failure = err
        }
        assertTrue(failure is HostRpcException)
        assertTrue(cache.snapshotEntries().isEmpty(), "Failed transfer must not be indexed")
        val stagingLeftovers = File(cache.baseDir, "staging").listFiles().orEmpty()
        assertTrue(stagingLeftovers.isEmpty(), "Partial staging files must be deleted on failure")

        // Retry after connection recovers -> full download succeeds and caches cleanly.
        failSecondChunk = false
        readCalls.set(0)
        val (completedFile, _, _) = client.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/data/dataset.csv",
            chunkSize = 30,
            hostId = "host-1",
            expectedSize = payload.size.toLong(),
            expectedMtimeMs = mtimeMs,
            downloadCache = cache,
        )
        assertEquals(3, readCalls.get())
        assertArrayEquals(payload, completedFile.readBytes())
        assertEquals(1, cache.snapshotEntries().size)

        // Short/truncated EOF response also fails without caching.
        val truncatedChannel = RecordingHostChannel { _, params ->
            val offset = params.long("offset") ?: 0L
            if (offset == 0L) {
                fileReadResponse(
                    name = "short.bin",
                    fullBytes = payload,
                    offset = 0L,
                    length = 30,
                    mtimeMs = mtimeMs,
                    reportedSize = payload.size.toLong(),
                )
            } else {
                fileReadResponse(
                    name = "short.bin",
                    fullBytes = ByteArray(0),
                    offset = offset,
                    length = 30,
                    mtimeMs = mtimeMs,
                    reportedSize = payload.size.toLong(),
                )
            }
        }
        var shortError: Throwable? = null
        try {
            HostClient(truncatedChannel).downloadFileToDir(
                cacheRoot = cacheRoot,
                path = "/data/short.bin",
                chunkSize = 30,
                hostId = "host-1",
                expectedSize = payload.size.toLong(),
                expectedMtimeMs = mtimeMs,
                downloadCache = cache,
            )
        } catch (err: IOException) {
            shortError = err
        }
        assertTrue(shortError is IOException)
        assertEquals(1, cache.snapshotEntries().size)

        // Non-granted kind response throws instead of writing an empty file.
        val notFoundChannel = RecordingHostChannel { _, _ ->
            buildJsonObject { put("kind", "not_found") }
        }
        var notFoundErr: Throwable? = null
        try {
            HostClient(notFoundChannel).downloadFileToDir(
                cacheRoot = cacheRoot,
                path = "/data/missing.bin",
                hostId = "host-1",
                expectedSize = 10L,
                expectedMtimeMs = mtimeMs,
                downloadCache = cache,
            )
        } catch (err: HostRpcException) {
            notFoundErr = err
        }
        assertEquals("not_found", (notFoundErr as? HostRpcException)?.code)
    }

    @Test
    fun `cache isolates identical paths across hosts and supports empty files`(@TempDir tempDir: Path) = runTest {
        val cacheRoot = tempDir.toFile()
        val mtimeMs = 1_730_000_000_000.0
        val bytesA = "host-a-content".encodeToByteArray()
        val bytesB = "host-b-content".encodeToByteArray()

        val clientA = HostClient(
            RecordingHostChannel { _, params ->
                fileReadResponse("hosts", bytesA, params.long("offset") ?: 0L, params.int("length") ?: 1024, mtimeMs = mtimeMs)
            },
        )
        val clientB = HostClient(
            RecordingHostChannel { _, params ->
                fileReadResponse("hosts", bytesB, params.long("offset") ?: 0L, params.int("length") ?: 1024, mtimeMs = mtimeMs)
            },
        )

        val (fileA, _, _) = clientA.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/etc/hosts",
            hostId = "host-a",
            expectedSize = bytesA.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )
        val (fileB, _, _) = clientB.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/etc/hosts",
            hostId = "host-b",
            expectedSize = bytesB.size.toLong(),
            expectedMtimeMs = mtimeMs,
        )
        assertNotEquals(fileA.canonicalPath, fileB.canonicalPath)
        assertArrayEquals(bytesA, fileA.readBytes())
        assertArrayEquals(bytesB, fileB.readBytes())

        // Empty 0-byte file with valid mtime is also cached and reused cleanly.
        val emptyReads = AtomicInteger(0)
        val emptyClient = HostClient(
            RecordingHostChannel { _, params ->
                emptyReads.incrementAndGet()
                fileReadResponse("empty.txt", ByteArray(0), params.long("offset") ?: 0L, params.int("length") ?: 1024, mtimeMs = mtimeMs)
            },
        )
        val (empty1, _, _) = emptyClient.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/tmp/empty.txt",
            hostId = "host-a",
            expectedSize = 0L,
            expectedMtimeMs = mtimeMs,
        )
        val (empty2, _, _) = emptyClient.downloadFileToDir(
            cacheRoot = cacheRoot,
            path = "/tmp/empty.txt",
            hostId = "host-a",
            expectedSize = 0L,
            expectedMtimeMs = mtimeMs,
        )
        assertEquals(1, emptyReads.get())
        assertEquals(empty1.canonicalPath, empty2.canonicalPath)
        assertEquals(0L, empty2.length())
    }

    @Test
    fun `bounded LRU eviction removes oldest entries without corrupting active ones`(@TempDir tempDir: Path) {
        val cacheRoot = tempDir.toFile()
        var now = 1_000L
        val cache = RemoteDownloadCache(
            cacheRoot = cacheRoot,
            maxEntries = 2,
            maxTotalBytes = 100L,
            clock = { now },
        )

        fun putEntry(path: String, fileName: String, content: ByteArray): CachedRemoteDownload {
            val version = RemoteFileVersion(
                hostId = "host-1",
                remotePath = path,
                expectedSize = content.size.toLong(),
                mtimeMs = 1_700_000_000_000.0,
            )
            val staging = cache.createStagingFile().apply { writeBytes(content) }
            return cache.commit(version, staging, fileName, "application/octet-stream")
        }

        val bytesA = ByteArray(40) { 1 }
        val bytesB = ByteArray(40) { 2 }
        val bytesC = ByteArray(40) { 3 }
        val bytesOversize = ByteArray(120) { 4 }
        val bytesD = ByteArray(30) { 5 }

        val entryA = putEntry("/a.bin", "a.bin", bytesA)
        now += 100L
        val entryB = putEntry("/b.bin", "b.bin", bytesB)
        now += 100L

        // Touch A so B becomes the least-recently-used entry.
        val versionA = RemoteFileVersion("host-1", "/a.bin", expectedSize = 40L, mtimeMs = 1_700_000_000_000.0)
        val versionB = RemoteFileVersion("host-1", "/b.bin", expectedSize = 40L, mtimeMs = 1_700_000_000_000.0)
        assertEquals(entryA.file.canonicalPath, cache.lookup(versionA)?.file?.canonicalPath)
        now += 100L

        // Adding C exceeds maxEntries=2 and maxTotalBytes=100 -> evicts B, keeps A and C intact.
        val entryC = putEntry("/c.bin", "c.bin", bytesC)
        assertFalse(entryB.file.exists(), "Oldest unused entry B should be evicted from disk")
        assertNull(cache.lookup(versionB))
        assertTrue(entryA.file.exists())
        assertArrayEquals(bytesA, entryA.file.readBytes())
        assertTrue(entryC.file.exists())
        assertArrayEquals(bytesC, entryC.file.readBytes())
        assertEquals(2, cache.snapshotEntries().size)

        // Adding an entry larger than maxTotalBytes evicts older entries but preserves the active file.
        now += 100L
        val entryBig = putEntry("/big.bin", "big.bin", bytesOversize)
        assertFalse(entryA.file.exists())
        assertFalse(entryC.file.exists())
        assertTrue(entryBig.file.exists(), "Active entry being committed must not be evicted")
        assertArrayEquals(bytesOversize, entryBig.file.readBytes())
        assertEquals(1, cache.snapshotEntries().size)

        // Next smaller commit evicts the oversize entry to restore byte budget.
        now += 100L
        val entryD = putEntry("/d.bin", "d.bin", bytesD)
        assertFalse(entryBig.file.exists())
        assertTrue(entryD.file.exists())
        assertArrayEquals(bytesD, entryD.file.readBytes())
        assertEquals(1, cache.snapshotEntries().size)

        // Logical eviction cleans up the entry cleanly.
        cache.evictLogicalFile("host-1", "/d.bin")
        assertFalse(entryD.file.exists())
        assertTrue(cache.snapshotEntries().isEmpty())
    }

    @Test
    fun `cache recovers gracefully from corrupted index json`(@TempDir tempDir: Path) {
        val cacheRoot = tempDir.toFile()
        val cache = RemoteDownloadCache(cacheRoot)
        cache.baseDir.mkdirs()
        File(cache.baseDir, "index.json").writeText("{not valid json", Charsets.UTF_8)

        val version = RemoteFileVersion(
            hostId = "host-1",
            remotePath = "/hello.txt",
            expectedSize = 5L,
            mtimeMs = 1_700_000_000_000.0,
        )
        assertNull(cache.lookup(version))

        val staging = cache.createStagingFile().apply { writeBytes("hello".encodeToByteArray()) }
        val committed = cache.commit(version, staging, "hello.txt", "text/plain")
        assertEquals("hello", committed.file.readText())
        assertEquals(committed.file.canonicalPath, cache.lookup(version)?.file?.canonicalPath)
    }

    @Test
    fun `cache rejects invalid bounds and sanitizes unsafe filenames`(@TempDir tempDir: Path) {
        assertThrows(IllegalArgumentException::class.java) {
            RemoteDownloadCache(tempDir.toFile(), maxEntries = 0)
        }
        assertThrows(IllegalArgumentException::class.java) {
            RemoteDownloadCache(tempDir.toFile(), maxTotalBytes = -1L)
        }
        assertEquals("file", sanitizeDownloadedFileName(".."))
        assertEquals("file", sanitizeDownloadedFileName("."))
        assertEquals("file", sanitizeDownloadedFileName("   "))
        assertEquals("a_b_c.pdf", sanitizeDownloadedFileName("a/b\\c.pdf"))
        assertEquals("report (final).pdf", sanitizeDownloadedFileName("report (final).pdf"))
    }
}
