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

    private inner class Computer(key: Byte, mustAsk: Boolean = false) {
        var link: Any? = Any()
        val channel = FixtureChannel().respondOk("permissions.respond")
        val host = HostModel(
            knownHost = KnownHost(name = "Computer $key", publicKey = ByteArray(32) { key }),
            channel = channel, deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        val raw = """{"kind":"tool","id":"entry","title":"Read file","toolKind":"read","status":"pending",
            "locations":[{"path":"notes.txt"}],"content":[],"permission":{"requestId":"original",
            ${if (mustAsk) "\"mustAsk\":true," else ""}"options":[
            {"kind":"allow_always","id":"always","name":"Always"},{"kind":"reject_always","id":"never","name":"Never"},
            {"kind":"allow_once","id":"yes","name":"Allow once"},{"kind":"reject_once","id":"no","name":"Deny"}]}}"""
        val request = waitingRequests(listOf(ThreadEntry.fromJson(YuyuJson.parseToJsonElement(raw).jsonObject))).single()
        val entry = WaitingRequestEntry(
            id = host.id + "/same::req::original",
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
    private val computers = listOf(a, blocked, b).associateBy { it.host }

    @AfterEach fun close() {
        scope.cancel()
        computers.keys.forEach { it.stop() }
    }

    private fun open(): OverviewAnswerBatch {
        fun menu(vararg items: Computer) = OverviewAnswerBatch.open(
            items.map { it.entry }, connection = { computers.getValue(it).link },
            answerer = { computers.getValue(it).answerer },
        )
        assertNull(menu(a, blocked))
        val page = checkNotNull(menu(a, blocked, b))
        assertEquals(listOf(a.entry, b.entry), page.rows)
        page.rows.forEach { page.toggle(it.id) }
        assertEquals(2, page.selected.size)
        return page
    }

    private fun expected(id: String) = YuyuJson.parseToJsonElement(
        """{"sessionId":"same","requestId":"original","optionId":"$id"}""",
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
        assertEquals(listOf(expected("yes")), b.writes())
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
        for (host in listOf(a, b)) assertEquals(listOf(expected("no")), host.writes())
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
}
