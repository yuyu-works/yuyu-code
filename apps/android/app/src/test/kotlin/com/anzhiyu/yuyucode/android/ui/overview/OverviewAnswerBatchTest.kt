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
            "locations":[{"path":"notes.txt"}],"content":[],"permission":{"requestId":"$requestId",
            ${if (mustAsk) "\"mustAsk\":true," else ""}"options":[
            {"kind":"allow_always","id":"always","name":"Always"},{"kind":"reject_always","id":"never","name":"Never"},
            {"kind":"allow_once","id":"yes$key","name":"Allow once"},{"kind":"reject_once","id":"no$key","name":"Deny"}]}}"""
        val request = waitingRequests(listOf(ThreadEntry.fromJson(YuyuJson.parseToJsonElement(raw).jsonObject))).single()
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

    @Test fun onlyPlainRequestsCanOpenTheMenu() {
        val req = b.entry.request as ThreadRequest.Permission
        fun offered(tool: ToolEntry): Boolean {
            val updated = b.entry.copy(request = ThreadRequest.Permission(tool, checkNotNull(tool.permission)))
            return OverviewAnswerBatch.open(
                listOf(a.entry, updated), null, current = { it },
                connection = { computers.getValue(it).link }, answerer = { computers.getValue(it).answerer },
            ) != null
        }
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
        fun command(line: String) = req.tool.copy(toolKind = ToolEntry.Kind.EXECUTE, rawInput = line,
            locations = emptyList(), permission = req.permission.copy(risky = false))
        assertTrue(offered(command("ls")))
        assertTrue(!offered(command("ls && pwd")))
        assertTrue(offered(command("x".repeat(60))))
        assertTrue(!offered(command("x".repeat(61))))
        assertTrue(!offered(command("宽".repeat(31))))
        for (origin in listOf(SessionOrigin.BOT_MAIN, SessionOrigin.BOT_WORK)) {
            val bot = b.entry.needItem.copy(kind = NeedItem.Kind.Session(session.copy(origin = origin)))
            assertNull(overviewAnswerChoices(b.entry.copy(needItem = bot), null))
        }
        val routine = Routine(
            id = "routine", name = "Daily", prompt = "Read", agentId = "codex", botId = "bot",
            trigger = RoutineTrigger(schedule = Schedule.Every(60, 0.0)),
        )
        val run = RoutineRun("run", routine.id, RunTrigger.Manual, status = RunStatus.Waiting, sessionId = session.id)
        val botRun = b.entry.needItem.copy(kind = NeedItem.Kind.Run(routine, run, session.id))
        assertNull(overviewAnswerChoices(b.entry.copy(needItem = botRun), null))
        assertNull(overviewAnswerChoices(b.entry, a.host.id))
        val codex = req.permission.copy(options = listOf(
            PendingPermission.Option("cancel", "Stop", PermissionKind.REJECT_ONCE),
            PendingPermission.Option("once", "Once", PermissionKind.ALLOW_ONCE),
            PendingPermission.Option("decline", "Continue", PermissionKind.REJECT_ONCE),
        ))
        val row = b.entry.copy(request = ThreadRequest.Permission(req.tool.copy(permission = codex), codex))
        assertEquals("decline", overviewAnswerChoices(row, null)?.deny)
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
