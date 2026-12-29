package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotWorkReplyRouteTest {
    private val link = PendingElicitation.Url("Demo", "Open", "https://example.org/start")
    private val permission = PendingPermission(
        requestId = "work-ask",
        options = listOf(PendingPermission.Option("yes", "Open", PermissionKind.ALLOW_ONCE)),
        elicitation = link,
    )
    private val request = ThreadRequest.Elicitation(
        ToolEntry(id = "tool", title = "Open", permission = permission), permission, link,
    )
    private val job = BotRequest(
        id = "job", botId = "bot", targetHostId = "work", sessionId = "work-session",
        status = BotRequestStatus.WaitingUser, escalatedEntryId = "card", escalatedSessionId = "chat",
    )
    private val forwarded = BotWorkRequestEntry(
        id = "card", workSessionId = "work-session", workHostId = "work", toolTitle = "Open",
        permission = permission.copy(requestId = "chat-ask"),
    )
    private val snapshot = """
        {"entries":[{"kind":"bot_work_request","id":"card","workHostId":"work",
        "workSessionId":"work-session","toolTitle":"Open","permission":{"requestId":"chat-ask",
        "options":[{"id":"yes","name":"Open","kind":"allow_once"}],
        "elicitation":{"kind":"url","server":"Demo","message":"Open","url":"https://example.org/start"}}}]}
    """.trimIndent()

    @Test
    fun `both cross computer routes answer the chat card and track the original request`() {
        for (fallback in listOf(false, true)) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val opened = mutableListOf<String>()
            val accepted = mutableListOf<String>()
            val work = HostClient(FixtureChannel().fail("permissions.respond", "restricted"))
            val channel = FixtureChannel().respondJson("sessions.requests", snapshot).handle("permissions.respond") {
                if (it["requestId"]?.jsonPrimitive?.content != "chat-ask") throw HostRpcException("not_found", "Gone")
                JsonNull
            }
            val home = HostClient(channel)
            val answers = RequestAnswerer(
                client = work, scope = scope, mayAuthorize = { _, _ -> true }, computerName = { "Studio" },
                currentRequest = { _, _ -> request }, openLink = { opened += it },
                answered = { sid, rid -> accepted += "$sid/$rid" },
            )
            try {
                assertTrue(answers.answerWithFallback(
                    trackingSessionId = "work-session",
                    targetSessionId = if (fallback) "work-session" else "chat",
                    targetClient = if (fallback) work else home,
                    request = request,
                    decision = "allow_once",
                    payload = mapOf("optionId" to "yes", "openUrl" to link.url),
                    fallbackClient = if (fallback) home else null,
                    fallbackSessionId = if (fallback) "chat" else null,
                ))
                val sent = channel.recorded.single { it.method == "permissions.respond" }
                assertEquals("chat", sent.params["sessionId"]?.jsonPrimitive?.content)
                assertEquals("chat-ask", sent.params["requestId"]?.jsonPrimitive?.content)
                assertEquals(listOf("work-session/work-ask"), accepted)
                assertEquals(listOf(link.url), opened)
            } finally {
                scope.cancel()
            }
        }
    }
}
