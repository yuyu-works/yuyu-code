package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.waitingRequests
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** A long request card stays where the user scrolled it until it says something else. */
class RequestCardScrollTest {
    private val host = HostModel(
        knownHost = KnownHost(name = "Work", publicKey = ByteArray(32) { 1 }),
        channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
    )
    private val session = SessionSummary(
        id = "s", agentId = "codex", projectPath = "/work", title = "Release",
        status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1, attention = SessionAttention.PERMISSION,
        createdAt = 1.0, updatedAt = 2.0, origin = SessionOrigin.USER,
    )
    private val snapshot = RequestStore.Snapshot()

    @AfterEach
    fun close() = host.stop()

    private fun card(
        command: String = "make release",
        requestId: String = "ask-1",
        status: String = "pending",
        output: String = "",
        link: HostLinkVisual = HostLinkVisual.Online,
        askedAt: Double = 2.0,
    ): WaitingRequestEntry {
        val raw = """{"kind":"tool","id":"entry","title":"Run command","toolKind":"execute","status":"$status",
            "rawInput":"$command","content":[{"type":"markdown","markdown":"$output"}],
            "permission":{"requestId":"$requestId","options":[
            {"kind":"allow_once","id":"yes","name":"Allow once"},{"kind":"reject_once","id":"no","name":"Deny"}]}}"""
        return WaitingRequestEntry(
            id = "${host.id}/s::req::$requestId",
            needItem = NeedItem(
                host = host, hostState = HostUiState(id = host.id, name = "Work", linkVisual = link),
                node = null, kind = NeedItem.Kind.Session(session), parentTitle = null, askedAt = askedAt,
            ),
            request = waitingRequests(listOf(ThreadEntry.fromJson(YuyuJson.parseToJsonElement(raw).jsonObject))).single(),
            askedAt = askedAt,
        )
    }

    @Test
    fun `a refresh keeps the place and a new version goes back to the top`() = runTest {
        var entry by mutableStateOf(card())
        lateinit var scroll: ScrollState
        withComposition(
            content = { scroll = rememberCardScrollState(entry.cardVersion(snapshot), writing = false) },
        ) { pumpFrame ->
            scroll.scrollTo(600)

            entry = card(link = HostLinkVisual.Offline)
            pumpFrame()
            assertEquals(600, scroll.value, "the connection")
            entry = card(status = "in_progress", output = "Compiling", askedAt = 9.0)
            pumpFrame()
            assertEquals(600, scroll.value, "progress and time")

            entry = card(command = "make release --force")
            pumpFrame()
            assertEquals(0, scroll.value, "other content under the same request")

            scroll.scrollTo(600)
            entry = card(command = "make release --force", requestId = "ask-2")
            pumpFrame()
            assertEquals(0, scroll.value, "another request on the same card")
        }
    }

    @Test
    fun `a new version waits until the note is written`() = runTest {
        var entry by mutableStateOf(card())
        var writing by mutableStateOf(true)
        lateinit var scroll: ScrollState
        withComposition(
            content = { scroll = rememberCardScrollState(entry.cardVersion(snapshot), writing) },
        ) { pumpFrame ->
            scroll.scrollTo(600)
            entry = card(command = "make release --force")
            pumpFrame()
            assertEquals(600, scroll.value)
            writing = false
            pumpFrame()
            assertEquals(0, scroll.value)

            // Writing alone moves nothing.
            scroll.scrollTo(600)
            writing = true
            pumpFrame()
            writing = false
            pumpFrame()
            assertEquals(600, scroll.value)
        }
    }

    @Test
    fun `turning to another card and back keeps the place`() = runTest {
        val cards = mutableMapOf("a" to card(), "b" to card(command = "make check", requestId = "ask-2"))
        var shown by mutableStateOf("a")
        lateinit var scroll: ScrollState
        withComposition(
            content = {
                // The pager keeps the saved state of each page in the same way.
                rememberSaveableStateHolder().SaveableStateProvider(shown) {
                    scroll = rememberCardScrollState(cards.getValue(shown).cardVersion(snapshot), writing = false)
                }
            },
        ) { pumpFrame ->
            scroll.scrollTo(600)
            shown = "b"
            pumpFrame()
            assertEquals(0, scroll.value)
            shown = "a"
            pumpFrame()
            assertEquals(600, scroll.value)

            shown = "b"
            pumpFrame()
            cards["a"] = card(command = "make release --force")
            shown = "a"
            pumpFrame()
            assertEquals(0, scroll.value)
        }
    }

    @Test
    fun `deliveries and messages are told apart by what they say`() {
        val delivery = BotDelivery(summary = "Ready", files = 2, reportedAt = 1.0)
        assertEquals(delivery.cardContent(), delivery.copy(reportedAt = 2.0, triaging = true).cardContent())
        assertNotEquals(delivery.cardContent(), delivery.copy(summary = "Ready again").cardContent())

        val message = AgentInboxItem(
            id = "m", sessionId = "s", kind = AgentInboxKind.HAND_OFF, renderKind = AgentInboxRenderKind.QUESTION,
            title = "Pick one", unread = true,
        )
        assertEquals(
            message.cardContent(),
            message.copy(unread = false, updatedAt = 5.0, laterAt = 5.0, status = AgentInboxStatus.DONE).cardContent(),
        )
        assertNotEquals(message.cardContent(), message.copy(context = "Changed").cardContent())
    }

    @Test
    fun `the inbox and the request sheet scroll their cards by version`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui")
        val sheet = File(root, "requests/RequestBarAndSheet.kt").readText().substringAfter("private fun RequestSheetPage(")
        assertTrue(sheet.contains(".verticalScroll(rememberCardScrollState(entry.cardVersion(snapshot), writing = "))
        val stage = File(root, "overview/OverviewDecisionStage.kt").readText().substringAfter("fun OverviewDecisionStage(")
        assertTrue(stage.contains("val scroll = rememberCardScrollState("))
        assertTrue(stage.contains(".verticalScroll(scroll)"))
    }
}
