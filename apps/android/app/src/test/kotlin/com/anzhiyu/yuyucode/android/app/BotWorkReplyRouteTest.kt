package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.bots.BotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.findBotWorkRequest
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkApprovalRoute
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PendingQuestion
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotWorkReplyRouteTest {
    private val chatPermissionId = "remote-" + java.security.MessageDigest.getInstance("SHA-256")
        .digest("""["work","work-session","work-ask"]""".toByteArray()).joinToString("") { "%02x".format(it) }
    private val questions = listOf(PendingQuestion("Name", "What name?", allowsText = true))
    private val ask = PendingPermission("work-ask", questions = questions)
    private val workQuestion = ThreadRequest.Questions(ToolEntry(id = "tool", title = "Ask", permission = ask), ask, questions)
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
    fun `a forwarded question hides only its original work request on the same computer`() {
        val card = forwarded.copy(toolTitle = "Ask", permission = ask.copy(requestId = chatPermissionId))
        val passed = collectPassedOnBotWorkTokens(listOf("home" to "chat")) { _, _ ->
            listOf(ThreadRequest.BotWorkRequest(card))
        }
        val other = ask.copy(requestId = "another")
        val next = workQuestion.copy(permission = other, tool = workQuestion.tool.copy(permission = other))
        val all = listOf(workQuestion, next)
        assertEquals(listOf(next), unpassedBotWorkRequests("work", "work-session", all, passed))
        assertEquals(all, unpassedBotWorkRequests("another", "work-session", all, passed))
        assertEquals(all, unpassedBotWorkRequests("work", "another", all, passed))
        assertEquals(card, match(workQuestion, listOf(card)))
        assertNull(match(next, listOf(card)))
        assertNull(match(workQuestion, listOf(card.copy(permission = ask.copy(requestId = "another")))))
        assertNull(match(workQuestion, listOf(card.copy(toolTitle = "Changed"))))
    }

    @Test
    fun `direct and fallback answers use the remote chat question id while tracking the work id`() {
        val entries = """
            {"entries":[{"kind":"bot_work_request","id":"card","workHostId":"work",
            "workSessionId":"work-session","toolTitle":"Ask","permission":{"requestId":"$chatPermissionId",
            "questions":[{"header":"Name","question":"What name?","allowsText":true}]}}]}
        """.trimIndent()
        for (fallback in listOf(false, true)) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val work = HostClient(FixtureChannel().fail("permissions.respond", "restricted"))
            val channel = FixtureChannel().respondJson("sessions.requests", entries).respondOk("permissions.respond")
            val home = HostClient(channel)
            val accepted = mutableListOf<String>()
            val answers = RequestAnswerer(
                client = work, scope = scope, mayAuthorize = { _, _ -> true }, computerName = { "Studio" },
                currentRequest = { _, _ -> workQuestion }, answered = { sid, id -> accepted += "$sid/$id" },
            )
            try {
                assertTrue(answers.answerWithFallback(
                    trackingSessionId = "work-session", targetSessionId = if (fallback) "work-session" else "chat",
                    targetClient = if (fallback) work else home, request = workQuestion, botWork = route(work, home),
                    decision = "answer", payload = mapOf("answers" to listOf(QuestionAnswer(0, emptyList(), "Demo"))),
                    fallbackClient = if (fallback) home else null, fallbackSessionId = if (fallback) "chat" else null,
                ))
                val sent = channel.recorded.single { it.method == "permissions.respond" }
                assertEquals("chat", sent.params["sessionId"]?.jsonPrimitive?.content)
                assertEquals(chatPermissionId, sent.params["requestId"]?.jsonPrimitive?.content)
                assertEquals(listOf("work-session/work-ask"), accepted)
            } finally {
                scope.cancel()
            }
        }
    }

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
                    botWork = route(work, home),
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

    @Test
    fun `a forwarded card that vanished in flight leaves the work request available`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val work = HostClient(FixtureChannel())
        val home = HostClient(
            FixtureChannel().respondJson("sessions.requests", snapshot).fail("permissions.respond", "not_found"),
        )
        val actions = mutableListOf<String>()
        val answers = RequestAnswerer(
            client = work, scope = scope, mayAuthorize = { _, _ -> true }, computerName = { "Studio" },
            currentRequest = { _, _ -> request }, openLink = { actions += "browser" },
            gone = { _, _ -> actions += "gone" }, answered = { _, _ -> actions += "answered" },
        )
        try {
            assertTrue(answers.answerWithFallback(
                trackingSessionId = "work-session", targetSessionId = "chat", targetClient = home,
                request = request, botWork = route(work, home) { actions += "chat" },
                decision = "allow_once", payload = mapOf("optionId" to "yes", "openUrl" to link.url),
            ))
            assertEquals(listOf("chat"), actions)
            assertFalse(answers.of("work-session").hides(request))
            assertFalse(answers.of("work-session").failure(request).isNullOrBlank())
        } finally {
            scope.cancel()
        }
    }

    private fun route(
        work: HostClient,
        home: HostClient,
        paired: () -> Boolean = { true },
        show: () -> Unit = {},
    ) = BotWorkReplyRoute(
        work, home, "work-session", "chat", paired,
        match = { ask, cards -> match(ask, cards) },
        show = show,
    )

    private fun match(
        ask: ThreadRequest = request,
        cards: List<BotWorkRequestEntry> = listOf(forwarded),
        jobs: List<BotRequest> = listOf(job),
        task: String? = job.id,
        entry: String? = job.escalatedEntryId,
    ) = matchingBotWorkReply(
        request = ask, cards = cards, jobs = jobs, workHostId = "work", workSessionId = "work-session",
        homeHostId = "home", chatSessionId = "chat", botId = "bot", taskId = task, entryId = entry,
    )

    @Test
    fun `another computer or Bot cannot redirect a work session with the same id`() {
        val other = job.copy(id = "other", targetHostId = "different", updatedAt = 20.0)
        val otherBot = job.copy(id = "other-bot", botId = "another", updatedAt = 10.0)
        val jobs = listOf(job, otherBot, other)
        assertEquals(job, findBotWorkRequest(jobs, "work-session", workHostId = "work", botId = "bot"))
        assertNull(findBotWorkRequest(jobs, "work-session", other.id, workHostId = "work", botId = "bot"))
    }

    @Test
    fun `a webhook link stays in the work session even when its Bot is online`() {
        val webhook = job.copy(
            source = job.source.copy(kind = BotRequestSourceKind.Webhook),
            escalatedEntryId = permission.requestId,
            escalatedSessionId = null,
        )
        val target = resolveBotWorkApprovalRoute(
            isBotWorkSession = true, request = request, workHostId = "work", workSessionId = "work-session",
            workRequest = webhook, botHomeHostId = "home", botHomeHostOnline = true, botMainSessionId = "chat",
        )
        assertEquals(BotWorkApprovalRoute.Direct("work", "work-session", "home", "chat"), target)
    }

    @Test
    fun `a forwarded link without a named receiving session uses the main chat`() {
        val target = resolveBotWorkApprovalRoute(
            isBotWorkSession = true, request = request, workHostId = "work", workSessionId = "work-session",
            workRequest = job.copy(escalatedSessionId = null), botHomeHostId = "home",
            botHomeHostOnline = true, botMainSessionId = "chat",
        )
        assertEquals(BotWorkApprovalRoute.Direct("home", "chat"), target)
    }

    @Test
    fun `only one matching job and one fully matching card can supply the reply id`() {
        assertEquals("chat-ask", match()?.permission?.requestId)
        for (other in listOf(
            forwarded.copy(id = "different"),
            forwarded.copy(workHostId = null),
            forwarded.copy(workHostId = "another"),
            forwarded.copy(workSessionId = "other"),
            forwarded.copy(toolTitle = "Changed"),
            forwarded.copy(rawInput = "Changed"),
            forwarded.copy(permission = null),
            forwarded.copy(permission = permission.copy(requestId = "")),
            forwarded.copy(permission = permission.copy(elicitation = link.copy(url = "https://example.org/other"))),
            forwarded.copy(permission = permission.copy(options = emptyList())),
            forwarded.copy(permission = permission.copy(reason = "Changed")),
        )) {
            assertNull(match(cards = listOf(other)))
        }
        for (other in listOf(
            job.copy(id = "different"),
            job.copy(botId = "another"),
            job.copy(sessionId = "other"),
            job.copy(targetHostId = "another"),
            job.copy(escalatedEntryId = "another"),
            job.copy(escalatedSessionId = "other"),
            job.copy(status = BotRequestStatus.Queued),
        )) {
            assertNull(match(jobs = listOf(other)))
        }
        assertNull(match(cards = listOf(forwarded, forwarded)))
        assertNull(match(jobs = listOf(job.copy(escalatedEntryId = null)), entry = null))
        assertNull(match(jobs = listOf(job, job.copy(id = "second")), task = null))
    }

    @Test
    fun `a missing or replaced chat card opens the chat without reporting withdrawal`() = runBlocking {
        for (mode in listOf("absent", "changed", "race", "repaired", "expired", "late")) {
            var paired = true
            var current = true
            var jumps = 0
            val channel = FixtureChannel().handle("sessions.requests") {
                if (mode == "repaired") paired = false
                if (mode == "expired") current = false
                val json = when (mode) {
                    "absent" -> """{"entries":[]}"""
                    "changed" -> snapshot.replace("work-session", "other")
                    else -> snapshot
                }
                kotlinx.serialization.json.Json.parseToJsonElement(json)
            }.handle("permissions.respond") {
                if (mode == "late") current = false
                throw HostRpcException("not_found", "Gone")
            }
            val home = HostClient(channel)
            val route = route(HostClient(FixtureChannel()), home, paired = { paired }) { jumps++ }
            val error = runCatching {
                route.submit(home, "chat", request, "allow_once", mapOf("optionId" to "yes")) { current }
            }.exceptionOrNull()
            assertTrue(error is HostRpcException && error.code == "request_changed")
            val sent = channel.recorded.count { it.method == "permissions.respond" }
            assertEquals(if (mode == "race" || mode == "late") 1 else 0, sent)
            assertEquals(if (mode in listOf("absent", "changed", "race")) 1 else 0, jumps)
        }
    }

    @Test
    fun `reconnect refreshes the route but keeps the original receiving card`() {
        for (replaced in listOf(false, true)) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val work = HostClient(FixtureChannel())
            val channel = FixtureChannel().respondJson("sessions.requests", snapshot)
                .fail("permissions.respond", "timeout")
            val home = HostClient(channel)
            val opened = mutableListOf<String>()
            val answers = RequestAnswerer(
                client = work, scope = scope, mayAuthorize = { _, _ -> true }, computerName = { "Studio" },
                currentRequest = { _, _ -> request }, openLink = { opened += it },
            )
            fun submit(path: BotWorkReplyRoute) = answers.answerWithFallback(
                trackingSessionId = "work-session", targetSessionId = "chat", targetClient = home,
                request = request, botWork = path, decision = "allow_once",
                payload = mapOf("optionId" to "yes", "openUrl" to link.url),
            )
            try {
                var connected = true
                assertTrue(submit(route(work, home, paired = { connected })))
                assertTrue(opened.isEmpty())
                connected = false
                if (replaced) channel.respondJson("sessions.requests", snapshot.replace("chat-ask", "another"))
                channel.respondOk("permissions.respond")
                assertTrue(submit(route(work, home)))
                assertEquals(if (replaced) 1 else 2, channel.recorded.count { it.method == "permissions.respond" })
                assertEquals(if (replaced) emptyList<String>() else listOf(link.url), opened)
            } finally {
                scope.cancel()
            }
        }
    }

    @Test
    fun `rechecking a pending answer reads the same card and never sends`() = runBlocking {
        val channel = FixtureChannel().respondJson("sessions.requests", snapshot)
        val home = HostClient(channel)
        val route = route(HostClient(FixtureChannel()), home)
        assertTrue(route.stillWaiting(home, "chat", request))
        channel.respondJson("sessions.requests", snapshot.replace("chat-ask", "another"))
        assertFalse(route.stillWaiting(home, "chat", request))
        assertEquals(listOf("sessions.requests", "sessions.requests"), channel.recorded.map { it.method })
    }
}
