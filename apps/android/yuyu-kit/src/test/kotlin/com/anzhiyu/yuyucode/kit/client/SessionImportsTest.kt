package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.ImportableSession
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class SessionImportsTest {
    @TempDir lateinit var folder: File
    private val row = ImportCandidate("key", "codex", "session", agentId = "slot", held = true, imported = false)
    private val summary = """{"id":"done","agentId":"slot","projectPath":"/","status":"ready"}"""
    private val ok = """{"results":[{"ok":true,"clientKey":"0"}]}"""
    private val drafts by lazy { DraftStore(folder) }
    private fun history(id: String = "host") = SessionCopyHistory(drafts, id, null)

    @Test
    fun `legacy hosts do not discover sessions and new hosts page by cursor without losing warnings`() = runTest {
        val channel = FixtureChannel().respondJson("host.info", """{"name":"pc","version":"1","system":"mac"}""")
        val client = HostClient(channel)
        assertNull(client.discoverSessionImports())
        assertEquals(1, channel.recorded.size)
        channel.respondJson("host.info", """{"name":"pc","version":"1","system":"mac","sessionImportV2":true}""")
        val first = """{"dedupeKey":"a","harnessId":"codex","acpSessionId":"one","imported":false}"""
        val last = """{"dedupeKey":"b","harnessId":"codex","acpSessionId":"two","imported":false,"tooLarge":true}"""
        channel.handle("sessions.discoverImportable") { args ->
            assertEquals(true, args.bool("hideImported"))
            assertEquals(true, args.bool("hideEmpty"))
            assertFalse("projectPath" in args)
            Json.parseToJsonElement(
                if (args.str("cursor") == null) {
                    """{"sessions":[$first],"total":2,"nextCursor":"next","warnings":[{"harnessId":"pi"}]}"""
                } else {
                    """{"sessions":[$first,$last],"total":2}"""
                },
            )
        }
        val listing = requireNotNull(client.discoverSessionImports())
        assertTrue(listing.incomplete)
        assertEquals(listOf("a", "b"), listing.rows.map { it.dedupeKey })
        assertEquals(true, listing.rows.last().tooLarge)
    }

    @Test
    fun `history uses the owning project and short keys independent of receipt order`() = runTest {
        val channel = FixtureChannel().respondJson(
            "sessions.importBatch",
            """{"results":[{"ok":false,"clientKey":"1","error":{"code":"busy"}},{"ok":true,"clientKey":"0"}]}""",
        )
        val first = row.copy(cwd = "/tree", attributedProjectPath = "/repo", configDir = "/private")
        val other = row.copy(dedupeKey = "other", acpSessionId = "two", held = false)
        val result = HostClient(channel).runSessionImports(listOf(first, other), history())
        val params = channel.recorded.single().params
        assertEquals(true, params.bool("autoAddProject"))
        val items = params.getValue("items").jsonArray
        val item = items[0].jsonObject
        assertEquals("/repo", item.str("projectPath"))
        assertEquals("/private", item.str("configDir"))
        assertEquals("0", item.str("clientKey"))
        assertEquals(true, item.bool("fork"))
        assertFalse("fork" in items[1].jsonObject)
        assertEquals(setOf("key"), result.imported)
        assertEquals("busy", result.errors["other"]?.code)
        assertEquals(CopyStatus.CONFIRMED, history().read()[first])
        assertNull(history("another").read()[first])
        assertFalse(folder.walk().filter { it.isFile }.any { it.readText().contains("/private") })
    }

    @Test
    fun `a lost project copy receipt is remembered across reopening and both import paths`() = runTest {
        val project = ImportableSession("session", held = true).candidate("slot", "/project")
        val channel = FixtureChannel().fail("sessions.import", "timeout")
        val second = project.copy(dedupeKey = "second", acpSessionId = "next")
        val result = HostClient(channel).runSessionImports(listOf(project, second), history(), projectOnly = true)
        assertTrue(result.interrupted)
        assertTrue(result.errors.isEmpty())
        assertEquals("sessions.import", channel.recorded.single().method)
        assertEquals(CopyStatus.POSSIBLE, history().read()[row])
        assertNull(history().read()[second])
    }

    @Test
    fun `missing and duplicate receipts cannot confirm a batch or continue to the next one`() = runTest {
        for (bad in listOf(ok, """{"results":[{"ok":true,"clientKey":"0"},{"ok":true,"clientKey":"0"}]}""")) {
            val channel = FixtureChannel().respondJson("sessions.importBatch", bad)
            val rows = (0..20).map { row.copy(dedupeKey = "item$it", acpSessionId = "id$it") }
            val result = HostClient(channel).runSessionImports(rows, history())
            assertTrue(result.interrupted)
            assertTrue(result.imported.isEmpty())
            assertEquals(1, channel.recorded.size)
            assertEquals(CopyStatus.POSSIBLE, history().read()[rows.first()])
            assertNull(history().read()[rows.last()])
        }
    }

    @Test
    fun `stop cancels a pending batch immediately and leaves its copy warning`() = runTest {
        val started = CompletableDeferred<Unit>()
        val channel = FixtureChannel().handle("sessions.importBatch") {
            started.complete(Unit)
            awaitCancellation()
        }
        val rows = (0..20).map { row.copy(dedupeKey = "item$it", acpSessionId = "id$it") }
        val job = launch { HostClient(channel).runSessionImports(rows, history()) }
        started.await()
        job.cancelAndJoin()
        assertEquals(0L, testScheduler.currentTime)
        assertEquals(1, channel.recorded.size)
        assertEquals(CopyStatus.POSSIBLE, history().read()[rows.first()])
        assertNull(history().read()[rows.last()])
    }

    @Test
    fun `only preflight refusals exclude a possible copy and a later success keeps the warning`() = runTest {
        val channel = FixtureChannel()
        val client = HostClient(channel)
        for (code in listOf("cwd_missing", "held_outside", "unregistered_config_dir", "invalid_params")) {
            channel.respondJson("sessions.importBatch", """{"results":[{"ok":false,"clientKey":"0","error":{"code":"$code"}}]}""")
            client.runSessionImports(listOf(row), history())
            assertEquals(if (code == "invalid_params") CopyStatus.POSSIBLE else null, history().read()[row])
        }
        channel.respondJson("sessions.importBatch", ok)
        client.runSessionImports(listOf(row), history())
        assertEquals(CopyStatus.POSSIBLE, history().read()[row])
    }

    @Test
    fun `a rejected batch splits but never resubmits successful rows`() = runTest {
        val channel = FixtureChannel().handle("sessions.importBatch") { args ->
            if (args.getValue("items").jsonArray.size > 1) {
                throw HostRpcException("invalid_params", "invalid")
            }
            Json.parseToJsonElement(ok)
        }
        val rows = listOf(row, row.copy(dedupeKey = "two", acpSessionId = "two"))
        val result = HostClient(channel).runSessionImports(rows, history())
        assertEquals(3, channel.recorded.size)
        assertEquals(2, result.imported.size)
        assertEquals(CopyStatus.CONFIRMED, history().read()[row])
    }

    @Test
    fun `an incomplete scan never reuses missing paths or turns a selection into a fork`() = runTest {
        val prior = listOf(row.copy(held = false), row.copy(dedupeKey = "missing", held = false))
        val fresh = ImportListing(listOf(row), incomplete = true)
        val reconciled = fresh.reconcile(prior, setOf("key", "missing"), history().read())
        assertEquals(listOf(row), reconciled.rows)
        assertEquals(listOf("missing"), reconciled.unavailable.map { it.dedupeKey })
        assertEquals(emptySet<String>(), reconciled.selected)
    }

    @Test
    fun `a failed session becoming held requires an individual choice even with clean history`() = runTest {
        val failures = mapOf(row.dedupeKey to ImportFailure("held_outside"))
        assertFalse(row.canSelectAll(history().read(), failures))
        assertFalse(row.canSelectAll(null, emptyMap()))
        assertTrue(ImportListing(listOf(row), false).reconcile(listOf(row), setOf("key"), null).selected.isEmpty())
        assertTrue(row.copy(held = false).canSelectAll(null, emptyMap()))
    }

    @Test
    fun `a changed connection after journaling must not send the first request`() = runTest {
        val channel = FixtureChannel()
        var visits = 0
        val result = HostClient(channel).runSessionImports(listOf(row), history(), current = { ++visits == 1 })
        assertTrue(result.interrupted)
        assertTrue(channel.recorded.isEmpty())
        assertNull(history().read()[row])
    }

    @Test
    fun `another sheet cannot fork again using a stale selection`() = runTest {
        val old = history().read()
        val channel = FixtureChannel().respondJson("sessions.importBatch", ok)
        val client = HostClient(channel)
        client.runSessionImports(listOf(row), history(), expectedCopies = old)
        val stale = client.runSessionImports(listOf(row), history(), expectedCopies = old)
        assertTrue(stale.interrupted)
        assertEquals(1, channel.recorded.size)
        val explicit = client.runSessionImports(listOf(row), history(), expectedCopies = history().read())
        assertEquals(setOf("key"), explicit.imported)
        assertEquals(2, channel.recorded.size)
    }

    @Test
    fun `project refusals prefer importCode and unknown reasons keep a short host message`() = runTest {
        val item = row.copy(cwd = "/repo")
        for ((outer, code) in listOf("busy" to "held_outside", "not_found" to "cwd_missing", "busy" to "new_code")) {
            val error = """{"code":"$outer","message":"Moved.\nDetails","data":{"importCode":"$code"}}"""
            val channel = FixtureChannel().handle("sessions.import") {
                throw HostRpcException.fromHostError(Json.parseToJsonElement(error), "fallback")
            }
            val result = HostClient(channel).runSessionImports(listOf(item), history(), projectOnly = true)
            val failure = result.errors.getValue("key")
            assertEquals(code, failure.code)
            if (code == "new_code") assertEquals("Moved.", failure.detail) else assertNull(history().read()[item])
        }
    }

    @Test
    fun `a slow agent does not block another and each list request expires in two minutes`() = runTest {
        val channel = FixtureChannel { _, _ -> withTimeout(121_000) { awaitCancellation() } }
        val client = HostClient(channel)
        channel.respondJson("host.info", """{"name":"pc","version":"1","system":"mac","sessionImportV2":true}""")
        val slow = launch(start = CoroutineStart.UNDISPATCHED) {
            assertTrue(runCatching { client.importableSessions("slow", "/", "more") }.isFailure)
        }
        channel.respondJson("sessions.import", summary)
        val ready = row.copy(held = false, cwd = "/")
        assertEquals(setOf("key"), client.runSessionImports(listOf(ready), null, projectOnly = true).imported)
        assertTrue(slow.isActive)
        assertTrue(runCatching { client.discoverSessionImports() }.isFailure)
        slow.join()
        assertEquals(120_000L, testScheduler.currentTime)
    }

    @Test
    fun `a missing reply keeps earlier receipts and the pending copy on both paths`() = runTest {
        for (project in listOf(true, false)) {
            val channel = FixtureChannel { _, _ -> withTimeout(121_000) { awaitCancellation() } }
            if (project) channel.handle("sessions.import") {
                if (it.str("acpSessionId") == "first") Json.parseToJsonElement(summary) else awaitCancellation()
            }
            val first = row.copy(dedupeKey = "first", acpSessionId = "first", held = false, cwd = "/")
            val items = listOfNotNull(first.takeIf { project }, row.copy(cwd = "/"))
            val before = testScheduler.currentTime
            val result = HostClient(channel).runSessionImports(items, history(), projectOnly = project)
            assertEquals(120_000L, testScheduler.currentTime - before)
            assertTrue(result.interrupted)
            if (project) assertEquals(setOf("first"), result.imported)
            assertEquals(CopyStatus.POSSIBLE, history().read()[row])
        }
    }
}

class SessionCopyHistoryTest {
    @TempDir lateinit var folder: File
    private val row = ImportCandidate("key", "codex", "id", imported = false, held = true)
    private val drafts by lazy { DraftStore(folder.resolve("files/drafts")) }
    private fun history(account: String? = null) = SessionCopyHistory(drafts, "pc", account)

    @Test
    fun `clearing cache preserves attempts until the owning computer is forgotten`() = runTest {
        history().begin(listOf(row), "one", null)
        DeviceCache(folder.resolve("cache")).removeAll()
        assertEquals(CopyStatus.POSSIBLE, history().read()[row])
        assertNull(history("other").read()[row])
        assertNotNull(drafts.referencedFilePaths())
        drafts.remove("pc")
        assertNull(history().read()[row])
    }

    @Test
    fun `corrupt records are preserved separately and new attempts start fresh`() = runTest {
        history().begin(listOf(row), "old", null)
        val file = folder.walk().single { it.isFile }
        file.writeText("{")
        assertNull(history().read()[row])
        history().begin(listOf(row), "new", null)
        assertEquals(CopyStatus.POSSIBLE, history().read()[row])
        assertEquals("{", folder.walk().single { it.isFile && it != file }.readText())
    }
}
