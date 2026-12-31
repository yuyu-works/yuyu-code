package com.anzhiyu.yuyucode.android.ui.overview

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.waitingRequests
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class OverviewAnswerBatchTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val session = SessionSummary(
        id = "same", agentId = "codex", projectPath = "/work", title = "Read notes",
        status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1, attention = SessionAttention.PERMISSION,
        createdAt = 1.0, updatedAt = 2.0, origin = SessionOrigin.USER,
    )

    internal inner class Computer(val key: Byte, mustAsk: Boolean = false, requestId: String = "original$key") {
        var link: Any? = Any()
        val channel = FixtureChannel().respondOk("permissions.respond")
        val host = HostModel(
            knownHost = KnownHost(name = "Computer $key", publicKey = ByteArray(32) { key }),
            channel = channel, deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        val raw = """{"kind":"tool","id":"entry","title":"Read file","toolKind":"read","status":"pending",
            "locations":[{"path":"notes.txt","line":1}],"rawInput":"{\n  \"file_path\": \"notes.txt\"\n}","content":[],"permission":{"requestId":"$requestId",
            ${if (mustAsk) "\"mustAsk\":true," else ""}"options":[
            {"kind":"allow_always","id":"always","name":"Always"},{"kind":"reject_always","id":"never","name":"Never"},
            {"kind":"allow_once","id":"yes$key","name":"Allow once"},{"kind":"reject_once","id":"no$key","name":"Deny"}]}}"""
        private var request = waitingRequests(listOf(ThreadEntry.fromJson(YuyuJson.parseToJsonElement(raw).jsonObject))).single()
        var entry = WaitingRequestEntry(
            id = host.id + "/same::req::$requestId",
            needItem = NeedItem(
                host = host, hostState = HostUiState(id = host.id, name = "Computer", linkVisual = HostLinkVisual.Online),
                node = null, kind = NeedItem.Kind.Session(session), parentTitle = null, askedAt = session.updatedAt,
            ),
            request = request, askedAt = session.updatedAt,
        )
        val answerer = RequestAnswerer(
            client = host.client, scope = scope, computerName = { "Computer" },
            mayAuthorize = { _, _ -> true }, currentRequest = { _, _ -> request },
        )
        init { setOpen(raw) }
        fun show(kind: String, title: String, input: String? = null) {
            val fields = YuyuJson.parseToJsonElement(raw).jsonObject.toMutableMap()
            fields["toolKind"] = JsonPrimitive(kind)
            fields["title"] = JsonPrimitive(title)
            fields["locations"] = JsonArray(emptyList())
            if (input == null) fields.remove("rawInput") else fields["rawInput"] = JsonPrimitive(input)
            val wire = JsonObject(fields)
            request = waitingRequests(listOf(ThreadEntry.fromJson(wire))).single()
            entry = entry.copy(request = request)
            setOpen(wire.toString())
        }
        fun setOpen(entry: String) { channel.respondJson("sessions.requests", """{"entries":[$entry]}""") }
        fun writes() = channel.recorded.filter { it.method == "permissions.respond" }.map { it.params }
    }

    private val a = Computer(1)
    private val b = Computer(2)
    private val blocked = Computer(3, mustAsk = true)
    internal val computers = listOf(a, blocked, b).associateBy { it.host }

    @AfterEach fun close() {
        scope.cancel()
        computers.keys.forEach { it.stop() }
    }

    private fun open(): OverviewAnswerBatch {
        fun menu(vararg items: Computer) = OverviewAnswerBatch.open(
            items.map { it.entry }, filter = null, current = { original -> computers.getValue(original.host).entry }, connection = { computers.getValue(it).link },
            answerer = { computers.getValue(it).answerer },
        )
        assertNull(menu(a, blocked))
        val page = checkNotNull(menu(a, blocked, b))
        assertEquals(listOf(a.entry, b.entry), page.rows)
        page.rows.forEach { page.toggle(it.id) }
        assertEquals(2, page.selected.size)
        return page
    }

    internal fun expected(id: String, key: Byte) = YuyuJson.parseToJsonElement(
        """{"sessionId":"same","requestId":"original$key","optionId":"$id$key"}""",
    ).jsonObject

    @Test fun duplicateReadPathsAllowEachOwnOption() = runBlocking {
        val page = open()
        page.ask(true)
        page.confirm { true }
        for (host in listOf(a, b)) assertEquals(listOf(expected("yes", host.key)), host.writes())
    }

    @Test fun duplicateReadPathsDenyEachOwnOption() = runBlocking {
        val page = open()
        page.ask(false)
        page.confirm { error("Deny should not authenticate") }
        for (host in listOf(a, b)) assertEquals(listOf(expected("no", host.key)), host.writes())
    }

    @Test fun duplicateReadStillComparesOriginalInput() = runBlocking {
        val page = open()
        page.ask(true)
        b.setOpen(b.raw.replace("file_path\\\":", "file_path\\\": "))
        page.confirm { true }
        assertEquals(listOf(expected("yes", a.key)), a.writes())
        assertTrue(b.writes().isEmpty())
    }

    @Test fun routineAppearingBeforeConfirmationIsSkipped() = runBlocking {
        val page = open()
        page.ask(true)
        page.confirm {
            val routine = NeedItem.Kind.Session(session.copy(origin = SessionOrigin.ROUTINE))
            b.entry = b.entry.copy(needItem = b.entry.needItem.copy(kind = routine))
            true
        }
        assertEquals(listOf(expected("yes", a.key)), a.writes())
        assertTrue(b.writes().isEmpty())
    }

    @Test fun lineGrowingPastSixtyColumnsBeforeConfirmationIsSkipped() = runBlocking {
        b.show("execute", "Run", "x".repeat(58) + "\u2705")
        val page = open()
        page.ask(true)
        page.confirm {
            b.show("execute", "Run", "x".repeat(59) + "\u2705")
            true
        }
        assertEquals(listOf(expected("yes", a.key)), a.writes())
        assertTrue(b.writes().isEmpty())
    }

    @Test fun legacySearchShowsTheWholeOriginalTitleAndSkipsAChangedSearch() = runBlocking {
        for (title in listOf("Search for 'token' in src", "在 src 里搜索 'token'")) {
            b.show("search", title)
            assertEquals(title, overviewAnswerChoices(b.entry, null)?.card?.headline)
        }
        val page = open()
        page.ask(true)
        page.confirm {
            b.show("search", "在 docs 里搜索 'token'")
            true
        }
        assertEquals(listOf(expected("yes", a.key)), a.writes())
        assertTrue(b.writes().isEmpty())
    }

    @Test fun menuToAllowSkipsHandledAndIgnoresDoubleConfirm() = runBlocking {
        val page = open()
        page.ask(true)
        assertTrue(a.writes().isEmpty() && b.writes().isEmpty())
        a.setOpen("")
        page.confirm {
            page.confirm { error("Double confirmation") }
            true
        }
        assertEquals(1, page.result?.gone)
        assertEquals(1, page.result?.sent)
        assertTrue(a.writes().isEmpty())
        assertEquals(listOf(expected("yes", b.key)), b.writes())
    }

    @Test fun cancelThenDenyOnceAcrossComputersDespiteFailure() = runBlocking {
        val page = open()
        page.ask(true)
        page.cancel()
        page.confirm { error("Cancelled") }
        assertTrue(a.writes().isEmpty() && b.writes().isEmpty())
        a.channel.fail("permissions.respond", "offline")
        page.ask(false)
        page.confirm { error("Deny should not authenticate") }
        assertEquals(1, page.result?.failed)
        assertEquals(1, page.result?.sent)
        for (host in listOf(a, b)) assertEquals(listOf(expected("no", host.key)), host.writes())
    }

    @Test fun changedAndReplacementRequestsAreSkippedEvenOnDeny() = runBlocking {
        val page = open()
        page.ask(false)
        a.setOpen(a.raw.replace("original", "later"))
        b.setOpen(b.raw.replace("notes.txt", "other.txt"))
        page.confirm { false }
        assertEquals(0, page.result?.sent)
        assertTrue(a.writes().isEmpty() && b.writes().isEmpty())
    }

    @Test fun offlineOrReconnectedDuringVerification() = runBlocking {
        val page = open()
        page.ask(true)
        page.confirm {
            a.link = null
            b.link = Any()
            true
        }
        a.link = Any()
        assertEquals(2, page.result?.skipped)
        assertTrue(a.writes().isEmpty() && b.writes().isEmpty())
    }

    private fun offered(tool: ToolEntry): Boolean {
        val plain = a.entry.request as ThreadRequest.Permission
        val first = a.entry.copy(request = plain.copy(tool = plain.tool.copy(rawInput = null)))
        val updated = b.entry.copy(request = ThreadRequest.Permission(tool, checkNotNull(tool.permission)))
        return OverviewAnswerBatch.open(
            listOf(first, updated), null, current = { it },
            connection = { computers.getValue(it).link }, answerer = { computers.getValue(it).answerer },
        ) != null
    }

    @Test fun readRequiresAnExactSinglePath() {
        val req = b.entry.request as ThreadRequest.Permission
        assertTrue(offered(req.tool))
        assertTrue(offered(req.tool.copy(rawInput = """{"file_path":"notes.txt"}""")))
        assertTrue(offered(req.tool.copy(rawInput = null)))
        assertTrue(!offered(req.tool.copy(
            locations = listOf(ToolEntry.Location("notes\n.txt")), rawInput = """{"file_path":"notes\n.txt"}""",
        )))
        for (raw in listOf(
            "notes.txt", """{"file_path":"other.txt"}""", """{"file_path":"notes.txt","offset":1}""",
            """{"file_path":"other.txt","file_path":"notes.txt"}""", "{\"file_path\":\"notes.txt\"",
            """{"file_path":123}""", """{"name":"notes.txt"}""",
        )) assertTrue(!offered(req.tool.copy(rawInput = raw)), raw)
        assertTrue(!offered(req.tool.copy(locations = req.tool.locations + ToolEntry.Location("second.txt"))))
    }

    @Test fun legacySearchRequiresACompleteOneLineTitle() {
        val req = b.entry.request as ThreadRequest.Permission
        val search = req.tool.copy(toolKind = ToolEntry.Kind.SEARCH, rawInput = null, locations = emptyList())
        assertTrue(offered(search.copy(title = "Search for 'token' in src")))
        assertTrue(!offered(search.copy(title = "Search for 'token' in src", commandInput = "{}")))
        for (title in listOf(
            "", "Search", "搜索", "Search for '' in src", "Search for 'token' in ", "Search in 'src'",
            "Search for 'token'", "Search for 'token' in src…", "在 src 里搜索 'to…'",
            "Search for 'token' in src\nlib", "Search for 'token' in " + "x".repeat(40),
        )) assertTrue(!offered(search.copy(title = title)), title)
    }

    @Test fun onlyPlainRequestsCanOpenTheMenu() {
        val req = b.entry.request as ThreadRequest.Permission
        val pi = req.permission.copy(options = listOf(
            PendingPermission.Option("choice-0", "A", PermissionKind.ALLOW_ONCE),
            PendingPermission.Option("choice-1", "B", PermissionKind.ALLOW_ONCE),
        ))
        assertTrue(!offered(req.tool.copy(question = "Pick one", permission = pi)))
        assertTrue(!offered(req.tool.copy(permission = pi)))
        assertTrue(!offered(req.tool.copy(question = "Confirm\nPublish?")))
        assertTrue(!offered(req.tool.copy(description = "Extra")))
        assertTrue(!offered(req.tool.copy(content = listOf(ToolContent.Diff("a", "a", "b")))))
        assertTrue(!offered(req.tool.copy(commandInput = "{}")))
        assertTrue(!offered(req.tool.copy(permission = req.permission.copy(commandPreview = "ls"))))
        assertNull(overviewAnswerChoices(b.entry, a.host.id))
        val codex = req.permission.copy(options = listOf(
            PendingPermission.Option("cancel", "Stop", PermissionKind.REJECT_ONCE),
            PendingPermission.Option("once", "Once", PermissionKind.ALLOW_ONCE),
            PendingPermission.Option("decline", "Continue", PermissionKind.REJECT_ONCE),
        ))
        val row = b.entry.copy(request = ThreadRequest.Permission(req.tool.copy(permission = codex), codex))
        assertEquals("decline", overviewAnswerChoices(row, null)?.deny)
    }

    @Test fun menuCountsUntrimmedCommandColumns() {
        val req = b.entry.request as ThreadRequest.Permission
        fun command(line: String) = req.tool.copy(toolKind = ToolEntry.Kind.EXECUTE, rawInput = line,
            locations = emptyList(), permission = req.permission.copy(risky = false))
        assertTrue(offered(command("ls")))
        assertTrue(!offered(command("ls && pwd")))
        assertTrue(offered(command("x".repeat(60))))
        assertTrue(!offered(command("x".repeat(61))))
        assertTrue(offered(command("x".repeat(58) + "\u2705")))
        assertTrue(!offered(command("x".repeat(59) + "\u2705")))
        assertTrue(offered(command("x".repeat(59) + "\u024f")))
        assertTrue(!offered(command("x".repeat(59) + "\u0250")))
        assertTrue(offered(command("宽".repeat(30))))
        assertTrue(!offered(command("宽".repeat(31))))
        for (line in listOf("\nls", "ls\n", "ls\t-a", "ls\u0007", "ls\u0085", "ls\u2028")) {
            assertTrue(!offered(command(line)))
        }
    }

    @Test fun routineAndBotSourcesAreExcludedEvenWithoutABinding() {
        val request = b.entry.request as ThreadRequest.Permission
        val row = b.entry.copy(request = request.copy(tool = request.tool.copy(rawInput = null)))
        assertTrue(overviewAnswerChoices(row, null) != null)
        for (origin in listOf(SessionOrigin.BOT_MAIN, SessionOrigin.BOT_WORK, SessionOrigin.ROUTINE)) {
            val item = row.needItem.copy(kind = NeedItem.Kind.Session(session.copy(origin = origin)))
            assertNull(overviewAnswerChoices(row.copy(needItem = item), null))
        }
        val routine = Routine(
            id = "routine", name = "Daily", prompt = "Read", agentId = "codex", botId = "bot",
            trigger = RoutineTrigger(schedule = Schedule.Every(60, 0.0)),
        )
        val run = RoutineRun("run", routine.id, RunTrigger.Manual, status = RunStatus.Waiting, sessionId = session.id)
        for (source in listOf(routine, routine.copy(botId = null))) {
            val scheduled = row.needItem.copy(kind = NeedItem.Kind.Run(source, run, session.id))
            assertNull(overviewAnswerChoices(row.copy(needItem = scheduled), null))
        }
    }

    @Test fun sameRequestIdOnTwoComputersUsesEachOwnChoice() = runBlocking {
        val other = Computer(4, requestId = "original1")
        try {
            val hosts = listOf(a, other).associateBy { it.host }
            val page = checkNotNull(OverviewAnswerBatch.open(
                listOf(a.entry, other.entry), null, current = { it },
                connection = { hosts.getValue(it).link }, answerer = { hosts.getValue(it).answerer },
            ))
            page.rows.forEach { page.toggle(it.id) }
            page.ask(false)
            page.confirm { error("Deny should not authenticate") }
            assertEquals(listOf(expected("no", a.key)), a.writes())
            val answer = """{"sessionId":"same","requestId":"original1","optionId":"no4"}"""
            assertEquals(listOf(YuyuJson.parseToJsonElement(answer).jsonObject), other.writes())
        } finally {
            other.host.stop()
        }
    }

    @Test fun switchingFilterDuringVerificationDropsTheSelection() = runBlocking {
        val page = open()
        page.ask(true)
        page.confirm {
            page.invalidate()
            true
        }
        assertTrue(page.selected.isEmpty() && page.pending == null)
        assertTrue(a.writes().isEmpty() && b.writes().isEmpty())
    }

    @Test fun failedReadStaysSelectedAndRetryDoesNotResendSuccess() = runBlocking {
        val page = open()
        a.channel.fail("sessions.requests", "offline")
        page.ask(true)
        page.confirm { true }
        assertEquals(setOf(a.entry.id), page.selected)
        assertTrue(page.problems.containsKey(a.entry.id))
        a.setOpen(a.raw)
        page.toggle(b.entry.id)
        page.ask(true)
        page.confirm { true }
        assertEquals(listOf(expected("yes", a.key)), a.writes())
        assertEquals(listOf(expected("yes", b.key)), b.writes())
    }
}
