package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_SESSION_OPTION_ID
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.system.ApprovalGate
import com.anzhiyu.yuyucode.android.system.approvalGatePromptTitle
import com.anzhiyu.yuyucode.android.system.authorizeApprovalGate
import com.anzhiyu.yuyucode.android.system.requiredApprovalGate
import com.anzhiyu.yuyucode.kit.account.AccountNetworkException
import com.anzhiyu.yuyucode.kit.account.AccountNotSignedInException
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.SignInCancelledException
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.PluginsUnavailable
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.FormValue
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotSshAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.android.ui.requests.buildBotTargetAccessCardSummary
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry
import com.anzhiyu.yuyucode.kit.model.DecisionAnswerKind
import com.anzhiyu.yuyucode.kit.model.DecisionEntry
import com.anzhiyu.yuyucode.kit.model.DecisionOption
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PendingQuestion
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.ProblemReportEntry
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.RoutineChangeEntry
import com.anzhiyu.yuyucode.kit.model.SettingsChangeEntry
import com.anzhiyu.yuyucode.kit.model.ThemeCacheError
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import com.anzhiyu.yuyucode.kit.remote.P2pPunchException
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.TransportException
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText

class RequestAnswererTest {

    private val options = listOf(
        PendingPermission.Option(id = "allow-once", name = "Allow", kind = PermissionKind.ALLOW_ONCE),
        PendingPermission.Option(id = "reject-once", name = "Deny", kind = PermissionKind.REJECT_ONCE),
    )
    private val permission = PendingPermission(requestId = "p1-7", options = options)
    private val request = ThreadRequest.Permission(ToolEntry(id = "tool-1", title = "Run tests", permission = permission), permission)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private lateinit var locale: String

    @BeforeEach
    fun english() {
        locale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun restore() {
        YuyuStrings.currentLocale = locale
        scope.cancel()
    }

    private fun linkCard(url: String): ThreadRequest.Elicitation {
        val link = PendingElicitation.Url("Demo", "Sign in", url)
        val pending = permission.copy(elicitation = link)
        return ThreadRequest.Elicitation(request.tool.copy(permission = pending), pending, link)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `a link reply and its fallback share one deadline and a late success never opens`() = runTest {
        val url = "https://example.org/start"
        val card = linkCard(url)
        for (fallback in listOf(false, true)) {
            val gate = CompletableDeferred<Unit>()
            val channel = FixtureChannel().handle("permissions.respond") {
                if (fallback) {
                    kotlinx.coroutines.delay(10_000)
                    throw HostRpcException("restricted", "Restricted")
                }
                gate.await()
                JsonNull
            }
            val home = FixtureChannel().handle("permissions.respond") { gate.await(); JsonNull }
            val opened = mutableListOf<String>()
            val approvals = mutableListOf<String>()
            var settled = 0
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = backgroundScope,
                mayAuthorize = { _, _ -> true },
                computerName = { "Studio" },
                currentRequest = { _, _ -> card },
                openLink = { opened += it },
                answered = { _, id -> approvals += id },
            )
            assertTrue(answers.answerWithFallback(
                trackingSessionId = "s",
                targetSessionId = "s",
                request = card,
                decision = "allow_once",
                payload = mapOf("optionId" to "allow-once", "openUrl" to url),
                fallbackClient = HostClient(home),
                fallbackSessionId = "home",
                onSettled = { settled++ },
            ))
            advanceTimeBy(14_999)
            assertTrue(answers.isSending("s", card.answerKey))
            advanceTimeBy(2)
            runCurrent()
            assertFalse(answers.isSending("s", card.answerKey))
            assertFalse(answers.of("s").hides(card))
            assertTrue(!answers.of("s").failure(card).isNullOrBlank())
            assertEquals(1, settled)
            gate.complete(Unit)
            runCurrent()
            assertTrue(opened.isEmpty())
            assertEquals(listOf(card.answerKey), approvals)
            assertEquals(1, settled)
        }
    }

    @Test
    fun `a notification can decline a link without a foreground session`() {
        val card = linkCard("https://example.org/start")
        val channel = FixtureChannel().respondOk("permissions.respond")
        val answers = RequestAnswerer(
            client = HostClient(channel), scope = scope, mayAuthorize = { _, _ -> error("Unexpected prompt") },
            computerName = { "Studio" }, linkOrigin = { { false } },
            openLink = { error("A denial must never open a link") },
        )
        assertTrue(answers.answer("s", card, "reject_once"))
        val answer = channel.recorded.single { it.method == "permissions.respond" }
        assertEquals("reject-once", answer.params["optionId"]?.jsonPrimitive?.content)
        assertEquals(card.answerKey, answer.params["requestId"]?.jsonPrimitive?.content)
    }

    @Test
    fun `leaving and returning to the original page does not reopen a link`() {
        val card = linkCard("https://example.org/start")
        val gate = CompletableDeferred<Unit>()
        val channel = FixtureChannel().handle("permissions.respond") { gate.await(); JsonNull }
        var page = 1
        val opened = mutableListOf<String>()
        val answers = RequestAnswerer(
            client = HostClient(channel), scope = scope, mayAuthorize = { _, _ -> true }, computerName = { "Studio" },
            currentRequest = { _, _ -> card },
            linkOrigin = { _ ->
                val origin = page
                val active = { page == origin }
                active
            },
            openLink = { opened += it },
        )
        val payload = mapOf("optionId" to "allow-once", "openUrl" to "https://example.org/start")
        assertTrue(answers.answer("s", card, "allow_once", payload))
        assertFalse(answers.answer("s", card, "allow_once", payload))
        page++
        gate.complete(Unit)
        assertTrue(answers.of("s").hides(card))
        assertTrue(opened.isEmpty())
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `a timeout only rechecks and another tap requires the identical waiting link`() = runTest {
        for (stillWaiting in listOf(true, false)) {
            val url = "https://example.org/start"
            val card = linkCard(url)
            val gate = CompletableDeferred<Unit>()
            val other = if (stillWaiting) url else "$url-changed"
            val entries = """{"entries":[{"kind":"tool","id":"tool-1","title":"Run tests",
                "permission":{"requestId":"p1-7","options":[{"id":"allow-once","name":"Allow","kind":"allow_once"},
                {"id":"reject-once","name":"Deny","kind":"reject_once"}],
                "elicitation":{"kind":"url","server":"Demo","message":"Sign in","url":"$other"}}}]}"""
            val channel = FixtureChannel().handle("permissions.respond") { gate.await(); JsonNull }
                .respondJson("sessions.requests", entries)
            val opened = mutableListOf<String>()
            val answers = RequestAnswerer(
                client = HostClient(channel), scope = backgroundScope, mayAuthorize = { _, _ -> true },
                computerName = { "Studio" }, currentRequest = { _, _ -> card }, openLink = { opened += it },
            )
            fun tap() = answers.answer("s", card, "allow_once", mapOf("optionId" to "allow-once", "openUrl" to url))
            assertTrue(tap())
            advanceTimeBy(15_001)
            runCurrent()
            assertEquals(listOf("permissions.respond", "sessions.requests"), channel.recorded.map { it.method })
            channel.respondOk("permissions.respond")
            assertTrue(tap())
            runCurrent()
            assertEquals(if (stillWaiting) 2 else 1, channel.recorded.count { it.method == "permissions.respond" })
            gate.complete(Unit)
            runCurrent()
            assertEquals(if (stillWaiting) listOf(url) else emptyList<String>(), opened)
        }
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `confirmation during a retry check wins over a stale pending card`() = runTest {
        for (checkTimesOut in listOf(false, true)) {
            val url = "https://example.org/start"
            val card = linkCard(url)
            val receipt = CompletableDeferred<Unit>()
            val lookup = CompletableDeferred<Unit>()
            val events = mutableListOf<String>()
            val channel = FixtureChannel().handle("permissions.respond") { receipt.await(); JsonNull }
                .handle("sessions.requests") { lookup.await(); Json.parseToJsonElement("""{"entries":[]}""") }
            val answers = RequestAnswerer(
                client = HostClient(channel), scope = backgroundScope, mayAuthorize = { _, _ -> true },
                computerName = { "Studio" }, currentRequest = { _, _ -> card },
                openLink = { events += "opened" }, answered = { _, _ -> events += "confirmed" },
            )
            fun tap() = answers.answer("s", card, "allow_once", mapOf("optionId" to "allow-once", "openUrl" to url))
            assertTrue(tap())
            advanceTimeBy(15_001)
            assertTrue(tap())
            runCurrent()
            if (checkTimesOut) advanceTimeBy(15_001)
            receipt.complete(Unit)
            runCurrent()
            lookup.complete(Unit)
            runCurrent()
            assertEquals(listOf("confirmed"), events)
            assertTrue(answers.of("s").hides(card))
            assertNull(answers.of("s").failure(card))
            assertFalse(tap())
            assertEquals(1, channel.recorded.count { it.method == "permissions.respond" })
        }
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `late restricted replies cannot start a fallback`() = runTest {
        val card = linkCard("https://example.org/start")
        val gate = CompletableDeferred<Unit>()
        val work = FixtureChannel().handle("permissions.respond") {
            gate.await()
            throw HostRpcException("restricted", "Restricted")
        }
        val home = FixtureChannel().respondOk("permissions.respond")
        val answers = RequestAnswerer(
            client = HostClient(work), scope = backgroundScope, mayAuthorize = { _, _ -> true },
            computerName = { "Studio" }, currentRequest = { _, _ -> card },
        )
        assertTrue(answers.answerWithFallback(
            trackingSessionId = "s", targetSessionId = "s", request = card, decision = "allow_once",
            fallbackClient = HostClient(home), fallbackSessionId = "chat",
        ))
        advanceTimeBy(15_001)
        gate.complete(Unit)
        runCurrent()
        assertTrue(home.recorded.isEmpty())
        assertFalse(answers.of("s").hides(card))
        assertFalse(answers.isSending("s", card.answerKey))
    }

    @Test
    fun `link approval verifies the reviewed address even with instant authorization`() {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val card = linkCard("https://example.org/start")
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> true },
            computerName = { "Studio" },
            currentRequest = { _, _ -> linkCard("https://example.org/other") },
        )
        assertTrue(answers.answer("s", card, "allow_once"))
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s").hides(card))
    }

    @Test
    fun `links open once on the acknowledging route after the response`() {
        val url = "https://example.org/start"
        val card = linkCard(url)
        for (scenario in listOf("denied", "gone", "fallback", "direct")) {
            val gate = CompletableDeferred<Unit>()
            val channel = FixtureChannel().handle("permissions.respond") {
                gate.await()
                when (scenario) {
                    "gone" -> throw HostRpcException("not_found", "Gone")
                    "fallback" -> throw HostRpcException("restricted", "Restricted")
                    else -> JsonNull
                }
            }
            val opened = mutableListOf<String>()
            val accepted = mutableListOf<String>()
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = scope,
                mayAuthorize = { _, _ -> scenario != "denied" },
                computerName = { "Studio" },
                currentRequest = { _, _ -> card },
                openLink = { opened += it },
                answered = { sid, rid -> accepted += "$sid/$rid" },
            )
            assertTrue(answers.answerWithFallback(
                trackingSessionId = "s",
                targetSessionId = "s",
                request = card,
                decision = "allow_once",
                payload = mapOf("optionId" to "allow-once", "openUrl" to url),
                fallbackClient = HostClient(FixtureChannel().respondOk("permissions.respond")),
                fallbackSessionId = "home",
            ))
            assertTrue(opened.isEmpty())
            gate.complete(Unit)
            val success = scenario == "direct" || scenario == "fallback"
            assertEquals(if (success) listOf(url) else emptyList<String>(), opened)
            assertEquals(if (success) listOf("s/p1-7") else emptyList<String>(), accepted)
        }
    }

    @Test
    fun `handoff allows only the displayed job once with no project access`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)
        val reason = "题\n\n" + "甲".repeat(496)
        val ask = BotTargetAccessEntry.HandoffAsk(botId = "b2", text = reason + "🐟尾\n\n附注")
        val entry = BotTargetAccessEntry(id = "e", botId = "b1", level = BotGrantLevel.READ, reason = reason, handoff = ask)
        val card = ThreadRequest.BotTargetAccess(entry)
        val payload = requireNotNull(entry.afterHandoffDraw())
        assertNull(answerCall("s", card, "allow_once", emptyMap()))
        assertNull(answerCall("s", card, "allow_permanent", payload))
        val project = ThreadRequest.BotTargetAccess(entry.copy(handoff = null, requestedProjectPath = "/one"))
        assertNull(answerCall("s", project, "allow_once", payload - "handoff"))
        assertNull(
            answerCall(
                "s",
                project,
                "allow_once",
                mapOf(
                    "projectMode" to BotHostProjectMode.SELECTED_PROJECTS,
                    "projectPaths" to emptyList<String>(),
                    "level" to BotGrantLevel.READ,
                ),
            ),
        )
        assertNull(answerCall("s", card, "allow_once", payload + ("projectPaths" to listOf("/other"))))
        assertNull(answerCall("s", card, "allow_once", payload + ("level" to BotGrantLevel.FULL)))
        assertNull(answerCall("s", card, "allow_once", payload + ("registerProject" to true)))
        assertNull(entry.copy(requestedProjectPath = "/other").afterHandoffDraw())
        assertNull(entry.copy(handoff = ask.copy(botId = "")).afterHandoffDraw())
        assertNull(entry.copy(handoff = ask.copy(text = "题")).afterHandoffDraw())
        val incomplete = ThreadRequest.BotTargetAccess(entry.copy(handoff = ask.copy(text = "")))
        assertNull(incomplete.entry.afterHandoffDraw())
        assertNull(answerCall("s", incomplete, "allow_once", payload))

        requireNotNull(answerCall("s", card, "allow_once", payload))(client)
        val params = channel.recorded.single().params
        assertEquals(
            Json.parseToJsonElement(
                """{"sessionId":"s","entryId":"e","decision":"allow_once","projectMode":"all_projects","level":"read","shown":["handoff"]}""",
            ),
            params,
        )
        requireNotNull(answerCall("s", incomplete, "decline", payload))(client)
        assertEquals(Json.parseToJsonElement("""{"sessionId":"s","entryId":"e","decision":"decline"}"""), channel.lastRequest!!.params)
    }

    @Test
    fun `restricted handoffs give the timeline and dock the same safe failure`() {
        fun checkFailure(entry: BotTargetAccessEntry, error: HostRpcException, expected: String) {
            val card = ThreadRequest.BotTargetAccess(entry)
            val payload = if (entry.handoff != null) {
                requireNotNull(entry.afterHandoffDraw())
            } else {
                mapOf("projectMode" to BotHostProjectMode.ALL_PROJECTS, "level" to entry.requestedLevel)
            }
            val channel = FixtureChannel().handle("sessions.answerBotTargetAccess") { throw error }
            var timeline: String? = null
            var dock = SessionAnswers()
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = scope,
                mayAuthorize = { _, full -> !full },
                computerName = { "Studio" },
                currentRequest = { _, _ -> card },
                changed = { _, state -> dock = state },
            )
            assertTrue(answers.answer("s", card, "allow_once", payload, onFailed = { timeline = it }))
            assertEquals(1, channel.recorded.size)
            assertEquals(expected, timeline)
            assertFalse(dock.hides(card))
            assertEquals(expected, dock.failure(card))
        }

        val ask = BotTargetAccessEntry.HandoffAsk(botId = "target", text = "a".repeat(501))
        val handoff = BotTargetAccessEntry(id = "e", level = BotGrantLevel.READ, reason = ask.text.take(500), handoff = ask)
        val restricted = HostRpcException("restricted", "Raw host detail")
        checkFailure(handoff, restricted, "Failed to hand off to Bot. Check the full task description again.")
        checkFailure(
            handoff, ClientDataLane.officialRelayRestrictedError(), YuyuServiceText.desktopRestriction(chinese = false),
        )
        checkFailure(handoff, HostRpcException("timeout", "Timeout"), "Studio took too long to answer. Try again.")
        checkFailure(handoff.copy(handoff = null), restricted, failureWords(restricted, "Studio"))

        YuyuStrings.currentLocale = "zh-CN"
        checkFailure(handoff.copy(handoff = ask.copy(textLength = 501)), restricted, "转交给 Bot 失败。请重新核对任务全文。")
    }

    @Test
    fun `target grant revisions follow the reviewed registration and migration in both send paths`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 9 }),
            channel = channel, deviceCache = null, dispatcher = Dispatchers.Unconfined,
            mayAllowOverride = { true }, mayChooseFullAccessOverride = { true },
        )
        try {
            for (register in listOf(true, false)) {
                fun card(revision: String): ThreadRequest.BotTargetAccess {
                    val raw = Json.parseToJsonElement(
                        """{"id":"target","kind":"bot_target_access","requestedProjectPath":"/repo","level":"write",
                            "requestedFolder":$register,"registerProjectOnly":$register,
                            "existingFolderGrantLevel":${if (register) "null" else "\"write\""},"grantRevision":$revision}""",
                    )
                    return ThreadEntry.fromJson(raw.jsonObject).toPendingRequest() as ThreadRequest.BotTargetAccess
                }
                for (invalid in listOf("0", "-1", "1.5", "\"1\"", "true", "9007199254740992")) {
                    assertNull(card(invalid).entry.grantRevision)
                }
                val payload = mapOf(
                    "level" to BotGrantLevel.WRITE, "registerProject" to register,
                    "projectMode" to BotHostProjectMode.SELECTED_PROJECTS, "projectPaths" to listOf("/repo"),
                )
                for (revision in listOf(null, 1L, 2L)) {
                    val request = card(revision.toString())
                    val entry = request.entry
                    val expected = revision?.let { Json.parseToJsonElement(it.toString()) }
                    host.answerBotTargetAccess(
                        "s", entry.id, BotTargetAccessDecision.ALLOW_PERMANENT,
                        BotHostProjectMode.SELECTED_PROJECTS, listOf("/repo"), BotGrantLevel.WRITE,
                        registerProject = register, grantRevision = entry.grantRevision,
                    )!!.getOrThrow()
                    assertEquals(expected, channel.lastRequest!!.params["grantRevision"])
                    requireNotNull(answerCall("s", request, "allow_permanent", payload))(HostClient(channel))
                    assertEquals(expected, channel.lastRequest!!.params["grantRevision"])
                }
                val gate = CompletableDeferred<Boolean>()
                var current = card("1")
                val answers = RequestAnswerer(
                    client = HostClient(channel), scope = scope, computerName = { "Studio" },
                    mayAuthorize = { _, _ -> gate.await() }, currentRequest = { _, _ -> current },
                )
                val count = channel.recorded.size
                assertTrue(answers.answer("s", current, "allow_permanent", payload))
                current = card("2")
                gate.complete(true)
                assertEquals(count, channel.recorded.size)
                assertTrue(answers.answer("s", current, "allow_permanent", payload))
                assertEquals("2", channel.lastRequest!!.params["grantRevision"]?.jsonPrimitive?.content)
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `target grant preview binds the displayed outcome to the selection and revision`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)
        for (register in listOf(true, false)) {
            val one = BotTargetAccessEntry(
                id = "target", requestedProjectPath = "/repo", level = BotGrantLevel.COMMANDS,
                requestedFolder = register, registerProjectOnly = register, grantRevision = 1,
                grantsChecked = true, existingFolderGrantLevel = BotGrantLevel.WRITE,
                existingComputerGrantLevel = BotGrantLevel.FULL,
            )
            val old = buildBotTargetAccessCardSummary(one, BotGrantLevel.READ)
            assertTrue(old.displayLines.any { it.contains("Full access") && it.contains("computer grant") })
            val two = one.copy(grantRevision = 2, existingComputerGrantLevel = null)
            val selected = buildBotTargetAccessCardSummary(two)
            val lower = buildBotTargetAccessCardSummary(two, BotGrantLevel.READ)
            assertTrue(lower.displayLines.any { it.contains("Write") && it.contains("path grant") })
            val request = ThreadRequest.BotTargetAccess(two)
            val payload = mapOf(
                "projectMode" to BotHostProjectMode.SELECTED_PROJECTS, "projectPaths" to listOf("/repo"),
                "level" to BotGrantLevel.READ, "registerProject" to register,
            )
            val first = payload + ("grantPreview" to old.preview)
            requireNotNull(answerCall("s", ThreadRequest.BotTargetAccess(one), "allow_permanent", first))(client)
            assertTrue(channel.lastRequest!!.params["shown"].toString().contains("grantOutcome"))
            for (review in listOf(null, old.preview, selected.preview, lower.preview)) {
                val params = if (review == null) payload else payload + ("grantPreview" to review)
                requireNotNull(answerCall("s", request, "allow_permanent", params))(client)
                val sent = channel.lastRequest!!.params
                assertEquals("2", sent["grantRevision"]?.jsonPrimitive?.content)
                assertEquals(review == lower.preview, sent["shown"].toString().contains("grantOutcome"))
            }
            for (decision in listOf("allow_once", "decline", "allow_permanent")) {
                val same = payload + mapOf("level" to BotGrantLevel.COMMANDS, "grantPreview" to selected.preview)
                requireNotNull(answerCall("s", request, decision, same))(client)
                assertFalse(channel.lastRequest!!.params["shown"].toString().contains("grantOutcome"))
            }
        }
    }

    @Test
    fun `replacing handoff text under the same id while verifying cancels the approval`() {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val ask = BotTargetAccessEntry.HandoffAsk(botId = "b2", text = "First")
        val entry = BotTargetAccessEntry(id = "e", level = BotGrantLevel.READ, handoff = ask)
        val card = ThreadRequest.BotTargetAccess(entry)
        var current = card
        val gate = CompletableDeferred<Boolean>()
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> gate.await() },
            computerName = { "Studio" },
            currentRequest = { _, _ -> current },
        )
        val payload = requireNotNull(entry.afterHandoffDraw())
        assertFalse(answers.answer("s", card, "allow_once", payload, skipVerification = true))
        assertTrue(answers.answer("s", card, "allow_once", payload))
        current = ThreadRequest.BotTargetAccess(entry.copy(handoff = ask.copy(text = "Changed")))
        gate.complete(true)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s").hides(current))
        assertTrue(answers.answer("s", current, "allow_once", requireNotNull(current.entry.afterHandoffDraw())))
        assertEquals(1, channel.recorded.size)
    }

    private fun answerer(
        channel: FixtureChannel,
        mayAllow: suspend () -> Boolean = { true },
        answered: MutableList<String> = mutableListOf(),
        changed: MutableList<SessionAnswers> = mutableListOf(),
        gone: MutableList<String> = mutableListOf(),
    ) = RequestAnswerer(
        client = HostClient(channel),
        scope = scope,
        mayAllow = mayAllow,
        computerName = { "Studio" },
        answered = { answered += it },
        changed = { _, answers -> changed += answers },
        gone = { gone += it },
    )

    @Test
    fun batchKeepsFileDetailsAndSessionDecisionsOnTheirCards() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val item = request.copy(tool = request.tool.copy(
            toolKind = ToolEntry.Kind.EDIT,
            rawInput = """{"changes":["a.ts","b.ts"]}""",
            locations = listOf(ToolEntry.Location("a.ts")),
        ))
        val session = PendingPermission.Option(KETTU_ALLOW_SESSION_OPTION_ID, "Allow", PermissionKind.ALLOW_ALWAYS)
        val sessionOnly = request.copy(permission = permission.copy(options = listOf(session)))
        val targets = listOf(item, sessionOnly).map { BatchPermissionTarget(it.id, "s", it, answerer(channel)) }
        val result = executeBatchPermissionAnswers(targets, allow = true, verifyBatchAllow = { true })
        assertTrue(result.dispatchedIds.isEmpty())
        assertTrue(channel.recorded.isEmpty())
    }

    @Test
    fun notificationAllowReportsAMissingRequestOnceWithoutSending() {
        val next = """{"kind":"tool","id":"tool-1","title":"Run tests","permission":{"requestId":"next"}}"""
        for (entries in listOf("[]", "[$next]")) {
            val channel = FixtureChannel().respondJson("sessions.requests", """{"entries":$entries}""")
            val gone = mutableListOf<String>()
            val answered = mutableListOf<String>()
            val failed = mutableListOf<String>()
            val answers = answerer(channel, answered = answered, gone = gone)
            assertTrue(answers.answerPermissionOption("s1", "p1-7", "allow-once", allows = true, onFailed = { failed += it }))
            assertEquals(listOf("sessions.requests"), channel.recorded.map { it.method })
            assertEquals(listOf("s1"), gone)
            assertTrue(answered.isEmpty() && failed.isEmpty())
            assertEquals(setOf("p1-7"), answers.of("s1").hidden)
            assertNull(answers.of("s1").failure(request))
        }
    }

    @Test
    fun notificationAllowKeepsChangedOrUnreadableRequestsForReview() {
        val changed = """{"kind":"tool","id":"tool-1","title":"Confirm",
            "permission":{"requestId":"p1-7","questions":[{"header":"Plan","question":"Continue?"}]}}"""
        for (channel in listOf(
            FixtureChannel().respondJson("sessions.requests", """{"entries":[$changed]}"""),
            FixtureChannel().respondJson("sessions.requests", """{"entries":[${changed.replace("p1-7", "")}]}"""),
            FixtureChannel().respondJson("sessions.requests", """{"entries":[{}]}"""),
            FixtureChannel().respondJson("sessions.requests", "{}"),
            FixtureChannel().fail("sessions.requests", "offline"),
            FixtureChannel().fail("sessions.requests", "unknown_method")
                .respondJson("sessions.snapshot", """{"session":{},"seq":1,"older":2,"entries":[]}"""),
        )) {
            val gone = mutableListOf<String>()
            val failed = mutableListOf<String>()
            val answers = answerer(channel, gone = gone)
            assertTrue(answers.answerPermissionOption("s1", "p1-7", "allow-once", allows = true, onFailed = { failed += it }))
            assertTrue(channel.recorded.none { it.method == "permissions.respond" })
            assertTrue(gone.isEmpty())
            assertEquals(1, failed.size)
            assertFalse(answers.of("s1").hides(request))
        }
    }

    @Test
    fun commandContextInvalidatesAnOldNotificationButPlainCommandsStillWork() {
        for (legacy in listOf(false, true)) {
            val context = if (legacy) "" else ""","commandInput":"{\"command\":\"pwd\",\"cwd\":\"/demo\"}" """
            val entries = """[{"kind":"tool","id":"t","title":"Run","toolKind":"execute","rawInput":"pwd"$context,
                "permission":{"requestId":"r","options":[{"id":"yes","name":"Allow once","kind":"allow_once"}]}}]"""
            val channel = FixtureChannel().respondOk("permissions.respond")
            if (legacy) {
                channel.fail("sessions.requests", "unknown_method")
                    .respondJson("sessions.snapshot", """{"session":{},"seq":1,"entries":$entries}""")
            } else {
                channel.respondJson("sessions.requests", """{"entries":$entries}""")
            }
            answerer(channel).answerPermissionOption("s", "r", "yes", allows = true)
            assertEquals(legacy, channel.recorded.any { it.method == "permissions.respond" })
        }
    }

    @Test
    fun commandContextMustMatchEvenWithoutAnAuthenticationPrompt() {
        val channel = FixtureChannel().respondOk("permissions.respond")
        fun at(path: String) = request.copy(tool = request.tool.copy(
            toolKind = ToolEntry.Kind.EXECUTE,
            rawInput = "pwd",
            commandInput = """{"command":"pwd","cwd":"$path"}""",
        ))
        val current = at("/demo/sub")
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> true },
            computerName = { "Test" },
            currentRequest = { _, _ -> current },
        )
        val shown = at("/demo")
        for (language in listOf("en", "zh-CN")) {
            YuyuStrings.currentLocale = language
            val failures = mutableListOf<String>()
            assertTrue(answers.answer("s", shown, "allow_once", onFailed = { failures += it }))
            assertEquals(YuyuStrings.t("Couldn't send your answer"), failures.single())
            assertEquals(failures.single(), answers.of("s").failure(shown))
            assertFalse(answers.of("s").hides(shown))
        }
        assertTrue(channel.recorded.isEmpty())
        answers.answer("s", current, "allow_once")
        assertEquals(listOf("permissions.respond"), channel.recorded.map { it.method })
        assertNull(answers.of("s").failure(current))
    }

    @Test
    fun batchRechecksEachPermissionBeforeDispatch() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val current = mutableMapOf<String, ThreadRequest.Permission>()
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> error("Already verified") },
            computerName = { "Test" },
            currentRequest = { session, _ -> current[session] },
        )
        val targets = listOf("changed", "gone", "progress").map { id ->
            current[id] = request
            BatchPermissionTarget(id, id, request, answers)
        }
        var checks = 0
        val result = executeBatchPermissionAnswers(targets, allow = true, verifyBatchAllow = {
            checks++
            current["changed"] = request.copy(tool = request.tool.copy(rawInput = """{"path":"other"}"""))
            current.remove("gone")
            current["progress"] = request.copy(tool = request.tool.copy(
                status = ToolEntry.Status.IN_PROGRESS, content = listOf(ToolContent.Markdown("Running")),
            ))
            true
        })
        assertEquals(1, checks)
        assertEquals(listOf("progress"), result.dispatchedIds)
        assertEquals(1, channel.recorded.size)
        assertFalse(answers.of("changed").hides(request))
        assertNull(answers.of("changed").failure(request))
        assertFalse(answers.of("gone").hides(request))
        assertTrue(answers.of("progress").hides(request))
    }

    @Test
    fun memberOptionsRecheckTheOriginalCardAfterVerification() {
        val progress = request.copy(tool = request.tool.copy(content = listOf(ToolContent.Markdown("Reading"))))
        val changed = request.copy(tool = request.tool.copy(rawInput = """{"path":"docs/b"}"""))
        for (current in listOf(changed, null, progress)) {
            val gate = CompletableDeferred<Boolean>()
            val channel = FixtureChannel().respondOk("permissions.respond")
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = scope,
                mayAuthorize = { _, _ -> gate.await() },
                computerName = { "Test" },
                currentRequest = { _, _ -> current },
            )
            assertTrue(answers.answerPermissionOption(
                "member", permission.requestId, options.first().id, allows = true, request = request,
            ))
            gate.complete(true)
            assertEquals(if (current == progress) 1 else 0, channel.recorded.size)
            assertEquals(current == progress, answers.of("member").hides(request))
        }
    }

    @Test
    fun botChangeVerifiesTheDisplayedSshTarget() {
        val grant = BotGrant.Ssh("one", level = BotSshGrantLevel.EXEC)
        val entry = BotChangeEntry(
            id = "change", action = BotChangeEntry.Action.CREATE,
            bot = BotChangeEntry.CardFields(name = "Helper", grants = listOf(grant)),
        )
        val change = ThreadRequest.BotChange(entry)
        val server = ManagedSshServer("one", alias = "Gateway", username = "ops", host = "first.example")
        val original = HostUiState(id = "home", name = "Home", sshServers = listOf(server))
        val shown = mapOf("sshTargets" to entry.sshTargets(original.id, original.sshServers))
        val changed = listOf(
            original.copy(id = "other"),
            original.copy(sshServers = emptyList()),
            original.copy(sshServers = listOf(server.copy(id = "two"))),
            original.copy(sshServers = listOf(server.copy(alias = "New name"))),
            original.copy(sshServers = listOf(server.copy(username = "admin"))),
            original.copy(sshServers = listOf(server.copy(host = "second.example"))),
            original.copy(sshServers = listOf(server.copy(port = 2222))),
            original,
        )
        for (next in changed) {
            val gate = CompletableDeferred<Boolean>()
            var host = original
            val channel = FixtureChannel().respondOk("bots.answerChange")
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = scope,
                mayAuthorize = { _, _ -> gate.await() },
                computerName = { "Test" },
                currentRequest = { _, _ -> change },
                currentHost = { host },
            )
            assertTrue(answers.answer("s", change, "confirm", shown))
            host = next
            gate.complete(true)
            assertEquals(if (next == original) 1 else 0, channel.recorded.size)
            assertEquals(next == original, answers.of("s").hides(change))
        }
    }

    @Test
    fun sessionOptionFromNotificationStillNeedsVerification() {
        val channel = FixtureChannel().respondOk("permissions.respond")
        var checks = 0
        val host = HostModel(
            knownHost = KnownHost(name = "Test", publicKey = ByteArray(32) { 1 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
            mayChooseFullAccessOverride = { checks++; false },
        )
        try {
            channel.clearRecorded()
            host.answerFromNotification("s", "req", KETTU_ALLOW_SESSION_OPTION_ID, allow = true)
            assertEquals(1, checks)
            assertEquals(emptyList<String>(), channel.recorded.map { it.method })
            assertTrue(host.answers.answerWithFallback(
                trackingSessionId = "s",
                targetSessionId = "t",
                request = request,
                decision = "allow_always",
                payload = mapOf("optionId" to KETTU_ALLOW_SESSION_OPTION_ID),
            ))
            assertEquals(2, checks)
            assertEquals(emptyList<String>(), channel.recorded.map { it.method })
        } finally {
            host.stop()
        }
    }

    @Test
    fun verifiedBotWorkAnswerReportsMissingRequestAndCanRetry() {
        val work = ThreadRequest.BotWorkRequest(BotWorkRequestEntry(id = "work", permission = permission))
        val channel = FixtureChannel().respondOk("permissions.respond")
        var gate = CompletableDeferred<Boolean>()
        var current: ThreadRequest? = null
        val failures = mutableListOf<String>()
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> gate.await() },
            computerName = { "Test" },
            currentRequest = { _, _ -> current },
        )
        fun tap() = answers.answer("main", work, "allow_once", onFailed = { failures += it })

        assertTrue(tap())
        gate.complete(false)
        assertNull(answers.of("main").failure(work))
        assertTrue(failures.isEmpty())

        gate = CompletableDeferred()
        assertTrue(tap())
        gate.complete(true)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("main").hides(work))
        assertFalse(answers.isSending("main", work.answerKey))
        assertTrue(!answers.of("main").failure(work).isNullOrBlank())
        assertEquals(answers.of("main").failure(work), failures.single())

        gate = CompletableDeferred()
        assertTrue(tap())
        current = work
        gate.complete(true)
        assertEquals("permissions.respond", channel.recorded.single().method)
        assertNull(answers.of("main").failure(work))
        assertTrue(answers.of("main").hides(work))
    }

    @Test
    fun verifiedCommandRequiresTheSameExecutionArguments() {
        val gate = CompletableDeferred<Boolean>()
        val channel = FixtureChannel().respondOk("permissions.respond")
        var current = request.copy(tool = request.tool.copy(toolKind = ToolEntry.Kind.EXECUTE, rawInput = "pnpm test"))
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> gate.await() },
            computerName = { "Test" },
            currentRequest = { _, _ -> current },
        )
        assertTrue(answers.answer("s", current, "allow_once", mapOf("optionId" to options.first().id)))
        current = current.copy(tool = current.tool.copy(commandInput = """{"command":"pnpm test","cwd":"/other"}"""))
        gate.complete(true)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s").hides(current))
        assertFalse(answers.isSending("s", permission.requestId))
    }

    @Test
    fun routineGuardRechecksTextAndSuggestionsAfterVerification() {
        for (addNote in listOf(true, false)) {
            val gate = CompletableDeferred<Boolean>()
            val channel = FixtureChannel().respondOk("permissions.respond")
            var current = request
            var suggestions = 0
            val failures = mutableListOf<String>()
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = scope,
                mayAuthorize = { _, _ -> gate.await() },
                computerName = { "Test" },
                currentRequest = { _, _ -> current },
            )
            fun tap() = answers.answer(
                "s", request, "allow_once", mapOf("optionId" to options.first().id),
                beforeSend = { current == request && suggestions == 0 },
                onFailed = { failures += it },
            )
            assertTrue(tap())
            assertFalse(tap())
            if (addNote) {
                current = request.copy(tool = request.tool.copy(content = listOf(ToolContent.Markdown("New note"))))
            } else {
                suggestions = 1
            }
            gate.complete(true)
            assertTrue(channel.recorded.isEmpty())
            assertFalse(answers.of("s").hides(request))
            assertFalse(answers.isSending("s", request.answerKey))
            assertEquals(1, failures.size)
            current = request
            suggestions = 0
            assertTrue(tap())
            assertEquals("permissions.respond", channel.recorded.single().method)
        }
    }

    @Test
    fun routineGuardRunsEvenForAnImmediateDenial() {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val answers = answerer(channel)
        var failed = false
        assertTrue(answers.answer(
            "s", request, "reject_once", mapOf("optionId" to options.last().id),
            beforeSend = { false }, onFailed = { failed = true },
        ))
        assertTrue(failed)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s").hides(request))
    }

    @Test
    fun verifiedAnswerRequiresTheSameDestination() {
        val gate = CompletableDeferred<Boolean>()
        val channel = FixtureChannel().respondOk("permissions.respond")
        val session = PendingPermission.Option(KETTU_ALLOW_SESSION_OPTION_ID, "Allow", PermissionKind.ALLOW_ALWAYS)
        val pending = permission.copy(options = options + session)
        fun move(to: String) = request.copy(
            permission = pending,
            tool = request.tool.copy(permission = pending, toolKind = ToolEntry.Kind.MOVE, rawInput = """{"to":"$to"}"""),
        )
        var current = move("docs")
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> gate.await() },
            computerName = { "Test" },
            currentRequest = { _, _ -> current },
        )
        fun tap() = answers.answer("s", current, "allow_always", mapOf("optionId" to session.id))

        assertTrue(tap())
        assertTrue(answers.isSending("s", pending.requestId))
        current = move("archive")
        gate.complete(true)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s").hides(current))
        assertFalse(answers.isSending("s", pending.requestId))
        assertTrue(tap())
        assertEquals(listOf("permissions.respond"), channel.recorded.map { it.method })
    }

    private fun requestsGainingCommandContext(): List<Pair<ThreadRequest, ThreadRequest>> {
        val read = request.copy(tool = request.tool.copy(
            title = "List files", toolKind = ToolEntry.Kind.READ, commandInput = null,
        ))
        val search = ThreadRequest.BotWorkRequest(BotWorkRequestEntry(
            id = "work", permission = permission, toolTitle = "Search for term",
            toolKind = ToolEntry.Kind.SEARCH, commandInput = null,
        ))
        return listOf(
            read to read.copy(tool = read.tool.copy(commandInput = """{"command":"ls","cwd":"/demo/sub"}""")),
            search to search.copy(entry = search.entry.copy(
                commandInput = """{"command":"rg term","cwd":"/demo/sub"}""",
            )),
        )
    }

    @Test
    fun immediateAnswerRechecksNewCommandContext() {
        for ((initial, updated) in requestsGainingCommandContext()) {
            val channel = FixtureChannel().respondOk("permissions.respond")
            var current = updated
            val answers = RequestAnswerer(
                client = HostClient(channel), scope = scope, mayAuthorize = { _, _ -> true },
                computerName = { "Test" }, currentRequest = { _, _ -> current },
            )
            assertTrue(answers.answer("s", initial, "allow_once"))
            assertTrue(channel.recorded.isEmpty())
            assertFalse(answers.of("s").hides(updated))
            assertFalse(answers.isSending("s", initial.answerKey))

            current = initial
            assertTrue(answers.answer("s", initial, "allow_once"))
            assertEquals("permissions.respond", channel.recorded.single().method)
            assertNull(answers.of("s").failure(initial))
        }
    }

    @Test
    fun restrictedFallbackRechecksNewCommandContext() {
        for ((initial, updated) in requestsGainingCommandContext()) {
            for (next in listOf(initial, updated)) {
                var current = initial
                val primary = FixtureChannel().handle("permissions.respond") {
                    current = next
                    throw HostRpcException("restricted", "restricted")
                }
                val fallback = FixtureChannel().respondOk("permissions.respond")
                val answers = RequestAnswerer(
                    client = HostClient(primary), scope = scope, mayAuthorize = { _, _ -> true },
                    computerName = { "Test" }, currentRequest = { _, _ -> current },
                )
                assertTrue(answers.answerWithFallback(
                    trackingSessionId = "chat", targetSessionId = "work", request = initial, decision = "allow_once",
                    fallbackClient = HostClient(fallback), fallbackSessionId = "chat",
                ))
                assertEquals(1, primary.recorded.size)
                assertEquals(if (next == initial) 1 else 0, fallback.recorded.size)
                assertEquals(next == initial, answers.of("chat").hides(next))
                assertEquals(next == initial, answers.of("chat").failure(next) == null)
                assertFalse(answers.isSending("chat", initial.answerKey))
            }
        }
    }

    @Test
    fun restrictedFallbackRestoresTheCardAndReportsChangedCommand() {
        val initial = request.copy(tool = request.tool.copy(
            toolKind = ToolEntry.Kind.READ, commandInput = """{"command":"ls","cwd":"/demo"}""",
        ))
        val updated = initial.copy(tool = initial.tool.copy(commandInput = """{"command":"ls","cwd":"/other"}"""))
        for (language in listOf("en", "zh-CN")) {
            YuyuStrings.currentLocale = language
            var current = initial
            val failures = mutableListOf<String>()
            val primary = FixtureChannel().handle("permissions.respond") {
                current = updated
                throw HostRpcException("restricted", "restricted")
            }
            val fallback = FixtureChannel().respondOk("permissions.respond")
            val answers = RequestAnswerer(
                client = HostClient(primary), scope = scope, mayAuthorize = { _, _ -> true },
                computerName = { "Test" }, currentRequest = { _, _ -> current },
            )
            fun tap() = answers.answerWithFallback(
                trackingSessionId = "chat", targetSessionId = "work", request = current, decision = "allow_once",
                fallbackClient = HostClient(fallback), fallbackSessionId = "chat", onFailed = { failures += it },
            )
            assertTrue(tap())
            assertEquals(1, primary.recorded.size)
            assertTrue(fallback.recorded.isEmpty())
            assertFalse(answers.of("chat").hides(updated))
            assertFalse(answers.isSending("chat", permission.requestId))
            val expected = if (language == "en") {
                "This request changed. Review it and confirm again."
            } else {
                "请求已变更，请重新核对并确认。"
            }
            assertEquals(expected, failures.single())
            assertEquals(failures.single(), answers.of("chat").failure(updated))
            assertTrue(tap())
            assertEquals(1, fallback.recorded.size)
            assertNull(answers.of("chat").failure(updated))
        }
    }

    @Test
    fun verifiedFallbackRechecksChoicesAndDiffsButIgnoresProgress() {
        val diff = ToolContent.Diff(path = "file", newText = "one")
        val initial = request.copy(tool = request.tool.copy(content = listOf(diff)))
        val progress = initial.copy(tool = initial.tool.copy(
            status = ToolEntry.Status.IN_PROGRESS, content = listOf(diff, ToolContent.Markdown("Running")),
        ))
        val changed = listOf(
            initial.copy(permission = permission.copy(options = options.take(1))),
            initial.copy(tool = initial.tool.copy(content = listOf(diff.copy(newText = "two")))),
            null,
            progress,
        )
        for (next in changed) {
            var current: ThreadRequest? = progress
            val gate = CompletableDeferred<Boolean>()
            val fallback = FixtureChannel().respondOk("permissions.respond")
            val primary = FixtureChannel().handle("permissions.respond") {
                current = next
                throw HostRpcException("restricted", "restricted")
            }
            val answers = RequestAnswerer(
                client = HostClient(primary),
                scope = scope,
                mayAuthorize = { _, _ -> gate.await() },
                currentRequest = { sid, key ->
                    assertEquals("chat", sid)
                    assertEquals(permission.requestId, key)
                    current
                },
                computerName = { "Test" },
            )
            assertTrue(answers.answerWithFallback(
                trackingSessionId = "chat", targetSessionId = "work", request = initial, decision = "allow_once",
                fallbackClient = HostClient(fallback), fallbackSessionId = "chat",
            ))
            gate.complete(true)
            assertEquals(1, primary.recorded.size)
            assertEquals(if (next == progress) 1 else 0, fallback.recorded.size)
            assertEquals(next == progress, answers.of("chat").hides(initial))
            assertFalse(answers.isSending("chat", permission.requestId))
        }
    }

    @Test
    fun sessionOptionChecksFullAccessOnce() = runBlocking {
        for (template in listOf("permission.allowSessionDescription", "permission.allowSessionMode")) {
            val opt = PendingPermission.Option(
                KETTU_ALLOW_SESSION_OPTION_ID, "Allow", PermissionKind.ALLOW_ALWAYS,
                nameTemplate = HostMessage("permission.allowSession"), descriptionTemplate = HostMessage(template),
            )
            val perm = permission.copy(options = options + opt)
            val regular = request.copy(permission = perm)
            val bot = ThreadRequest.BotWorkRequest(BotWorkRequestEntry(id = "work", permission = perm))
            for (approval in listOf(false, true)) for (full in listOf(false, true)) {
                for (item in listOf(regular, bot)) {
                    val channel = FixtureChannel().respondOk("permissions.respond")
                    val prompts = mutableListOf<String>()
                    var accept = false
                    val answers = RequestAnswerer(
                        client = HostClient(channel),
                        scope = scope,
                        mayAuthorize = { allow, grantsFull ->
                            authorizeApprovalGate(allow, grantsFull, approval, full, verify = {
                                prompts += it
                                accept
                            })
                        },
                        computerName = { "Test" },
                    )
                    val expected = when {
                        full -> ApprovalGate.FULL_ACCESS
                        approval -> ApprovalGate.ALLOW
                        else -> ApprovalGate.NONE
                    }
                    val payload = mapOf("optionId" to opt.id)
                    assertTrue(answers.answer("s", item, "allow_always", payload))
                    assertEquals(listOfNotNull(approvalGatePromptTitle(expected)), prompts)
                    if (expected != ApprovalGate.NONE) {
                        assertTrue(channel.recorded.isEmpty())
                        assertFalse(answers.of("s").hides(item))
                        accept = true
                        prompts.clear()
                        assertTrue(answers.answer("s", item, "allow_always"))
                        assertEquals(1, prompts.size)
                    }
                    assertEquals(opt.id, channel.recorded.single().params["optionId"]!!.jsonPrimitive.content)
                    prompts.clear()
                    accept = true
                    answers.answer("other", item, "allow_once")
                    assertEquals(if (approval) 1 else 0, prompts.size)
                    assertEquals("allow-once", channel.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)
                    prompts.clear()
                    answers.answer("third", item, "reject_once")
                    assertTrue(prompts.isEmpty())
                    assertEquals("reject-once", channel.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)
                }
            }
        }
    }

    @Test
    fun `an answer hides its request at once and sends the request's own option`() = runBlocking {
        val taken = CompletableDeferred<Unit>()
        val channel = FixtureChannel().handle("permissions.respond") {
            taken.await()
            JsonNull
        }
        val answered = mutableListOf<String>()
        var succeeded = 0
        val answers = answerer(channel, answered = answered)

        assertTrue(answers.answer("s1", request, "allow_once", onAnswered = { succeeded += 1 }))

        assertTrue(answers.of("s1").hides(request))
        assertEquals(0, succeeded)
        val sent = channel.lastRequest!!.params
        assertEquals("p1-7", sent["requestId"]!!.jsonPrimitive.content)
        assertEquals("allow-once", sent["optionId"]!!.jsonPrimitive.content)

        taken.complete(Unit)
        assertEquals(1, succeeded)
        assertEquals(listOf("s1"), answered)
        assertTrue(answers.of("s1").hides(request))
        assertEquals(emptyList<ThreadRequest>(), answers.of("s1").showing(listOf(request)))
    }

    @Test
    fun `a second tap while the answer is on its way sends nothing`() = runBlocking {
        val taken = CompletableDeferred<Unit>()
        val channel = FixtureChannel().handle("permissions.respond") {
            taken.await()
            JsonNull
        }
        val answers = answerer(channel)

        assertTrue(answers.answer("s1", request, "reject_once"))
        assertFalse(answers.answer("s1", request, "reject_once"))
        taken.complete(Unit)

        assertEquals(1, channel.recorded.count { it.method == "permissions.respond" })
        assertEquals("reject-once", channel.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a failed answer puts the request back with why on its card`() = runBlocking {
        val channel = FixtureChannel().fail("permissions.respond", "offline", "主机当前离线")
        val failed = mutableListOf<String>()
        var succeeded = 0
        var postAnswerCalls = 0
        val changed = mutableListOf<SessionAnswers>()
        val answers = answerer(channel, changed = changed)

        answers.answer(
            "s1",
            request,
            "allow_once",
            onFailed = { failed += it },
            onAnswered = { succeeded += 1 },
            onAnsweredSuspend = { postAnswerCalls += 1 },
        )

        val now = answers.of("s1")
        assertFalse(now.hides(request))
        assertEquals("Studio isn't connected. Try again once it's back.", now.failure(request))
        assertEquals(listOf("Studio isn't connected. Try again once it's back."), failed)
        assertEquals(0, succeeded)
        assertEquals(0, postAnswerCalls)
        assertEquals(listOf(true, false), changed.map { it.hides(request) })
    }

    @Test
    fun `answering again clears the earlier failure`() = runBlocking {
        var fails = true
        val channel = FixtureChannel().handle("permissions.respond") {
            if (fails) throw HostRpcException("host_restarted", "与主机的连接已断开")
            JsonNull
        }
        val answers = answerer(channel)

        answers.answer("s1", request, "allow_once")
        assertEquals("The connection to Studio dropped. Try again once it's back.", answers.of("s1").failure(request))

        fails = false
        answers.answer("s1", request, "allow_once")
        assertNull(answers.of("s1").failure(request))
        assertTrue(answers.of("s1").hides(request))
    }

    @Test
    fun `a request another device answered first stays hidden, and is said to be gone`() = runBlocking {
        val channel = FixtureChannel().fail("permissions.respond", "not_found", "This request was answered already.")
        val failed = mutableListOf<String>()
        val answered = mutableListOf<String>()
        val gone = mutableListOf<String>()
        val answers = answerer(channel, answered = answered, gone = gone)

        answers.answer("s1", request, "allow_once", onFailed = { failed += it })

        assertEquals(listOf("s1"), gone)
        assertTrue(answers.of("s1").hides(request))
        assertNull(answers.of("s1").failure(request))
        assertEquals(emptyList<String>(), failed)
        assertEquals(emptyList<String>(), answered)
    }

    @Test
    fun `allowing waits for verification, and an answer not verified neither goes nor hides`() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        var verified = false
        var asked = 0
        val answers = answerer(channel, mayAllow = {
            asked += 1
            verified
        })

        answers.answer("s1", request, "allow_once")
        assertEquals(1, asked)
        assertFalse(answers.of("s1").hides(request))
        assertTrue(channel.recorded.isEmpty())

        verified = true
        assertTrue(answers.answer("s1", request, "allow_once"))
        assertEquals(1, channel.recorded.size)
    }

    @Test
    fun `denying never waits for verification`() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        var asked = 0
        val answers = answerer(channel, mayAllow = {
            asked += 1
            false
        })

        answers.answer("s1", request, "reject_once")

        assertEquals(0, asked)
        assertEquals("reject-once", channel.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `session permission cards preserve notes for the host to validate`() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val answers = answerer(channel)
        val noteFreePermission = permission.copy(
            requestId = "p-note-free",
            options = listOf(
                options.first().copy(note = false),
                options.last().copy(note = false),
                PendingPermission.Option(
                    id = "allow-always",
                    name = "Always allow",
                    kind = PermissionKind.ALLOW_ALWAYS,
                    note = false,
                ),
            ),
        )
        val noteFreeRequest = ThreadRequest.Permission(
            ToolEntry(id = "tool-note-free", title = "Run tests", permission = noteFreePermission),
            noteFreePermission,
        )
        for ((decision, optionId) in listOf(
            "allow_once" to "allow-once",
            "reject_once" to "reject-once",
            "allow_always" to "allow-always",
        )) {
            assertTrue(
                answers.answer(
                    "s1",
                    noteFreeRequest,
                    decision,
                    payload = mapOf("optionId" to optionId, "note" to "Please keep this in mind"),
                ),
            )
            assertEquals(
                "Please keep this in mind",
                channel.lastRequest!!.params["note"]!!.jsonPrimitive.content,
                "$decision must preserve the session card note",
            )
        }

        val planPermission = permission.copy(
            requestId = "p-plan-note",
            plan = PendingPermission.Plan(markdown = "# Plan"),
            options = listOf(options.first().copy(note = false)),
        )
        val planRequest = ThreadRequest.PlanApproval(
            ToolEntry(id = "tool-plan-note", title = "Run plan", permission = planPermission),
            planPermission,
            planPermission.plan!!,
        )
        assertTrue(answers.answer(
            "s1",
            planRequest,
            "allow_once",
            payload = mapOf("optionId" to "allow-once", "note" to "Please keep this in mind"),
        ))
        assertEquals("Please keep this in mind", channel.lastRequest!!.params["note"]!!.jsonPrimitive.content)
    }

    @Test
    fun `an answer that names nothing the request offers sends nothing`() = runBlocking {
        val allowOnly = PendingPermission(requestId = "p1-8", options = options.filter { it.kind.allows })
        val denyLess = ThreadRequest.Permission(ToolEntry(id = "tool-2", title = "Edit", permission = allowOnly), allowOnly)
        val channel = FixtureChannel().respondOk("permissions.respond")
        val answers = answerer(channel)

        assertFalse(answers.answer("s1", denyLess, "reject_once"))
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s1").hides(denyLess))
    }

    @Test
    fun `a new ask on the same tool call is not hidden by the answer to the last one`() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val answers = answerer(channel)
        answers.answer("s1", request, "allow_once")

        val again = PendingPermission(requestId = "p1-9", options = options)
        val reasked = ThreadRequest.Permission(ToolEntry(id = "tool-1", title = "Run tests", permission = again), again)

        assertEquals(listOf<ThreadRequest>(reasked), answers.of("s1").showing(listOf(reasked)))
    }

    @Test
    fun `extension approval needs verification and decline uses the same dedicated method`() = runBlocking {
        val json = """{"kind":"extension_change","id":"e","action":"switch","install":null,
            "items":[{"kind":"plugin","id":"p","field":"enabled","title":"Lint","from":false,"to":true}],
            "expiresAt":12345,"outcome":null}"""
        val change = requireNotNull(ThreadEntry.fromJson(Json.parseToJsonElement(json).jsonObject).toPendingRequest())
        val channel = FixtureChannel().respondOk("market.answerExtensionChange")
        val locked = answerer(channel, mayAllow = { false })
        locked.answer("s", change, "confirm")
        assertTrue(channel.recorded.isEmpty())
        assertFalse(locked.answer("s", change, "allow"))
        locked.answer("s", change, "decline")
        answerer(channel).answer("s", change, "confirm")
        assertEquals(listOf("decline", "confirm"), channel.recorded.map { it.params["decision"]!!.jsonPrimitive.content })
        assertTrue(channel.recorded.all { it.method == "market.answerExtensionChange" })
    }

    @Test
    fun `entry requests are answered through their own calls`() = runBlocking {
        val channel = FixtureChannel().respondOk("settings.answerChange")
        val answers = answerer(channel)
        val change = ThreadRequest.SettingsChange(SettingsChangeEntry(id = "e4", items = emptyList(), asked = true))

        answers.answer("s1", change, "keep")

        val sent = channel.recorded.single()
        assertEquals("e4", sent.params["entryId"]!!.jsonPrimitive.content)
        assertTrue(answers.of("s1").hides(change))
    }

    @Test
    fun `answering an option-only question omits text from permissions respond payload`() = runBlocking {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val answers = answerer(channel)
        val question = PendingQuestion(
            header = "Choice",
            question = "Pick an option",
            options = listOf(PendingQuestion.Choice("A"), PendingQuestion.Choice("B")),
        )
        val ask = ThreadRequest.Questions(
            tool = ToolEntry(id = "tool-q1", title = "Ask", permission = permission),
            permission = permission,
            questions = listOf(question),
        )

        assertTrue(
            answers.answer(
                sessionId = "s1",
                request = ask,
                decision = "questions",
                payload = mapOf("answers" to listOf(QuestionAnswer(question = 0, choices = listOf(0), text = null))),
            ),
        )

        val sent = channel.recorded.single()
        assertEquals("permissions.respond", sent.method)
        val answerObj = sent.params["answers"]!!.jsonArray.single().jsonObject
        assertEquals("0", answerObj["question"]!!.jsonPrimitive.content)
        assertFalse("text" in answerObj)
        assertTrue(answers.of("s1").hides(ask))
    }

    @Test
    fun `a notification's Deny reads the request's own options before it answers`() = runBlocking {
        val channel = FixtureChannel()
            .respondJson(
                "sessions.requests",
                """
                {
                  "entries": [
                    {
                      "kind": "tool",
                      "id": "tool-1",
                      "title": "Run tests",
                      "permission": {
                        "requestId": "p1-7",
                        "options": [
                          { "id": "allow-once", "name": "Allow", "kind": "allow_once" },
                          { "id": "reject-once", "name": "Deny", "kind": "reject_once" }
                        ]
                      }
                    }
                  ]
                }
                """.trimIndent(),
            )
            .respondOk("permissions.respond")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            host.answerFromNotification("s1", "p1-7", allowOptionId = null, allow = false)

            val sent = channel.recorded.last { it.method == "permissions.respond" }.params
            assertEquals("p1-7", sent["requestId"]!!.jsonPrimitive.content)
            assertEquals("reject-once", sent["optionId"]!!.jsonPrimitive.content)
            assertTrue(host.answers.of("s1").hidden.contains("p1-7"))
        } finally {
            host.stop()
        }
    }

    @Test
    fun `a problem report is answered as sent only with the id Kettu gave it`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerReport")
        val answers = answerer(channel)
        val report = ThreadRequest.ProblemReport(
            ProblemReportEntry(id = "report-1", title = "Sessions stop loading", details = "Opening any session fails."),
        )

        assertFalse(answers.answer("s1", report, "sent"))
        assertFalse(answers.answer("s1", report, "sent", mapOf("reportId" to "")))
        assertTrue(channel.recorded.none { it.method == "sessions.answerReport" })

        assertTrue(answers.answer("s1", report, "sent", mapOf("reportId" to "KR-7Q2M4X")))
        val outcome = channel.lastRequest!!.params["outcome"]!!.jsonObject
        assertEquals("sent", outcome["kind"]!!.jsonPrimitive.content)
        assertEquals("KR-7Q2M4X", outcome["reportId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a notification's Deny for a request answered meanwhile sends nothing`() = runBlocking {
        val channel = FixtureChannel()
            .respondJson("sessions.requests", """{ "entries": [] }""")
            .respondOk("permissions.respond")
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            host.answerFromNotification("s1", "p1-7", allowOptionId = null, allow = false)

            assertTrue(channel.recorded.none { it.method == "permissions.respond" })
        } finally {
            host.stop()
        }
    }

    @Test
    fun `routine change requests send routines answerChange and enforce verification on confirm`() = runBlocking {
        val channel = FixtureChannel().respondOk("routines.answerChange")
        var verifyCalls = 0
        var allowVerify = false
        val answers = answerer(channel, mayAllow = {
            verifyCalls += 1
            allowVerify
        })
        val change = ThreadRequest.RoutineChange(
            RoutineChangeEntry(
                id = "e:rc-1",
                action = RoutineChangeEntry.Action.CREATE,
                routine = RoutineChangeEntry.CardFields(name = "Morning triage"),
            ),
        )

        // Declining sends immediately without biometric verification.
        assertTrue(answers.answer("s1", change, "decline"))
        assertEquals(0, verifyCalls)
        assertEquals("routines.answerChange", channel.lastRequest!!.method)
        assertEquals("s1", channel.lastRequest!!.params["sessionId"]!!.jsonPrimitive.content)
        assertEquals("e:rc-1", channel.lastRequest!!.params["entryId"]!!.jsonPrimitive.content)
        assertEquals("decline", channel.lastRequest!!.params["decision"]!!.jsonPrimitive.content)
        assertTrue(answers.of("s1").hides(change))

        // Confirming checks biometric verification first.
        val change2 = ThreadRequest.RoutineChange(
            RoutineChangeEntry(
                id = "e:rc-2",
                action = RoutineChangeEntry.Action.RUN,
                routineId = "r-1",
                routine = RoutineChangeEntry.CardFields(name = "Nightly sweep"),
            ),
        )
        answers.answer("s1", change2, "confirm")
        assertEquals(1, verifyCalls)
        assertFalse(answers.of("s1").hides(change2))

        allowVerify = true
        assertTrue(answers.answer("s1", change2, "confirm"))
        assertEquals(2, verifyCalls)
        assertEquals("routines.answerChange", channel.lastRequest!!.method)
        assertEquals("e:rc-2", channel.lastRequest!!.params["entryId"]!!.jsonPrimitive.content)
        assertEquals("confirm", channel.lastRequest!!.params["decision"]!!.jsonPrimitive.content)
        assertTrue(answers.of("s1").hides(change2))
    }

    @Test
    fun `batch permission allow runs biometric verification once across items and preserves failures`() = runBlocking {
        val channelA = FixtureChannel().respondOk("permissions.respond")
        val channelB = FixtureChannel().fail("permissions.respond", "offline", "Computer offline")
        var perItemMayAllowCalls = 0
        val permA = ThreadRequest.Permission(
            tool = ToolEntry(id = "t-a", title = "Edit A", toolKind = ToolEntry.Kind.EDIT),
            permission = PendingPermission(requestId = "req-a", options = options),
        )
        val permB = ThreadRequest.Permission(
            tool = ToolEntry(id = "t-b", title = "Edit B", toolKind = ToolEntry.Kind.EDIT),
            permission = PendingPermission(requestId = "req-b", options = options),
        )
        fun batchAnswerer(channel: FixtureChannel, card: ThreadRequest.Permission) = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { _, _ -> perItemMayAllowCalls++; true },
            currentRequest = { _, _ -> card },
            computerName = { "Test" },
        )
        val answererA = batchAnswerer(channelA, permA)
        val answererB = batchAnswerer(channelB, permB)
        val targets = listOf(
            BatchPermissionTarget("e-a", "s-a", permA, answererA),
            BatchPermissionTarget("e-b", "s-b", permB, answererB),
        )

        // Cancelled batch verification sends nothing.
        var batchVerifyCalls = 0
        val cancelled = executeBatchPermissionAnswers(
            targets = targets,
            allow = true,
            verifyBatchAllow = {
                batchVerifyCalls += 1
                false
            },
        )
        assertFalse(cancelled.verified)
        assertEquals(1, batchVerifyCalls)
        assertEquals(0, channelA.recorded.size)
        assertEquals(0, channelB.recorded.size)

        // Approved batch verification runs once, skips per-item prompts, hides succeeded, and keeps failed with reason.
        val approved = executeBatchPermissionAnswers(
            targets = targets,
            allow = true,
            verifyBatchAllow = {
                batchVerifyCalls += 1
                true
            },
        )
        assertTrue(approved.verified)
        assertEquals(2, batchVerifyCalls)
        assertEquals(0, perItemMayAllowCalls)
        assertEquals(listOf("e-a", "e-b"), approved.dispatchedIds)
        assertTrue(answererA.of("s-a").hides(permA))
        assertFalse(answererB.of("s-b").hides(permB))
        assertTrue(approved.failedIds.containsKey("e-b"))
        assertTrue(answererB.of("s-b").failure(permB)!!.isNotBlank())
        assertEquals("allow-once", channelA.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)

        // Batch deny never prompts for biometric verification.
        val channelC = FixtureChannel().respondOk("permissions.respond")
        val answererC = answerer(channelC, mayAllow = {
            perItemMayAllowCalls += 1
            false
        })
        val permC = ThreadRequest.Permission(
            tool = ToolEntry(id = "t-c", title = "Edit C", toolKind = ToolEntry.Kind.EDIT),
            permission = PendingPermission(requestId = "req-c", options = options),
        )
        val denied = executeBatchPermissionAnswers(
            targets = listOf(BatchPermissionTarget("e-c", "s-c", permC, answererC)),
            allow = false,
            verifyBatchAllow = {
                batchVerifyCalls += 1
                false
            },
        )
        assertTrue(denied.verified)
        assertEquals(2, batchVerifyCalls)
        assertEquals(0, perItemMayAllowCalls)
        assertEquals("reject-once", channelC.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)
        assertTrue(answererC.of("s-c").hides(permC))
    }

    @Test
    fun `notification quick answers only dismiss after acceptance and notify on in-flight conflicts`(): Unit = runBlocking {
        val inFlight = CompletableDeferred<Unit>()
        val channel = FixtureChannel().handle("permissions.respond") {
            inFlight.await()
            JsonNull
        }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            // Start an in-flight answer for (s1, p1-7).
            assertTrue(host.answers.answer("s1", request, "allow_once"))

            // Concurrent Allow from notification must not trigger onAccepted and must surface onNotSent.
            var allowAccepted = 0
            val allowNotSent = mutableListOf<String>()
            host.answerFromNotification(
                sessionId = "s1",
                requestId = "p1-7",
                allowOptionId = "allow-once",
                allow = true,
                onAccepted = { allowAccepted += 1 },
                onNotSent = { allowNotSent += it },
            )
            assertEquals(0, allowAccepted)
            assertEquals(1, allowNotSent.size)

            // Concurrent Deny from notification must not trigger onAccepted or fetch sessions.requests.
            var denyAccepted = 0
            val denyNotSent = mutableListOf<String>()
            host.answerFromNotification(
                sessionId = "s1",
                requestId = "p1-7",
                allowOptionId = null,
                allow = false,
                onAccepted = { denyAccepted += 1 },
                onNotSent = { denyNotSent += it },
            )
            assertEquals(0, denyAccepted)
            assertEquals(1, denyNotSent.size)
            assertTrue(channel.recorded.none { it.method == "sessions.requests" })

            // Concurrent question reply from notification returns false, does not trigger onAccepted, and calls onNotSent.
            var questionAccepted = 0
            val questionNotSent = mutableListOf<String>()
            val acceptedQuestion = host.answerQuestionFromNotification(
                sessionId = "s1",
                requestId = "p1-7",
                answer = QuestionAnswer(question = 0, choices = listOf(0), text = null),
                onAccepted = { questionAccepted += 1 },
                onNotSent = { questionNotSent += it },
            )
            assertFalse(acceptedQuestion)
            assertEquals(0, questionAccepted)
            assertEquals(1, questionNotSent.size)
            assertEquals(1, channel.recorded.count { it.method == "permissions.respond" })

            inFlight.complete(Unit)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `notification acceptance runs before synchronous failure notice and handles Deny race after fetch`(): Unit = runBlocking {
        // 1. Synchronous offline failure must run onAccepted BEFORE onNotSent so dismissal cannot clobber the error notice.
        val offlineChannel = FixtureChannel().fail("permissions.respond", "offline", "Computer offline")
        val offlineHost = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 2 }),
            channel = offlineChannel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val events = mutableListOf<String>()
            offlineHost.answerFromNotification(
                sessionId = "s1",
                requestId = "p1-7",
                allowOptionId = "allow-once",
                allow = true,
                onAccepted = { events += "accepted" },
                onNotSent = { events += "not_sent" },
            )
            assertEquals(listOf("accepted", "not_sent"), events)
        } finally {
            offlineHost.stop()
        }

        // 2. Deny racing with another answer that starts while sessions.requests is in flight must not dismiss.
        val fetchGate = CompletableDeferred<Unit>()
        val respondGate = CompletableDeferred<Unit>()
        val racingChannel = FixtureChannel()
            .handle("sessions.requests") {
                fetchGate.await()
                com.anzhiyu.yuyucode.kit.core.YuyuJson.parseToJsonElement(
                    """
                    {
                      "entries": [
                        {
                          "kind": "tool",
                          "id": "tool-1",
                          "title": "Run tests",
                          "permission": {
                            "requestId": "p1-7",
                            "options": [
                              { "id": "allow-once", "name": "Allow", "kind": "allow_once" },
                              { "id": "reject-once", "name": "Deny", "kind": "reject_once" }
                            ]
                          }
                        }
                      ]
                    }
                    """.trimIndent(),
                )
            }
            .handle("permissions.respond") {
                respondGate.await()
                JsonNull
            }
        val racingHost = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
            channel = racingChannel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            var denyAccepted = 0
            val denyNotSent = mutableListOf<String>()
            racingHost.answerFromNotification(
                sessionId = "s1",
                requestId = "p1-7",
                allowOptionId = null,
                allow = false,
                onAccepted = { denyAccepted += 1 },
                onNotSent = { denyNotSent += it },
            )
            // Another answer starts while Deny is awaiting sessions.requests.
            assertTrue(racingHost.answers.answer("s1", request, "allow_once"))

            // Now sessions.requests resolves and Deny attempts answers.answer -> conflict.
            fetchGate.complete(Unit)
            assertEquals(0, denyAccepted)
            assertEquals(1, denyNotSent.size)
            assertEquals(1, racingChannel.recorded.count { it.method == "permissions.respond" })

            respondGate.complete(Unit)
        } finally {
            racingHost.stop()
        }
    }

    @Test
    fun `failureWords localizes timeout and structured yuyu-kit errors in both English and Chinese`() {
        val cjkRegex = Regex("[\\u4e00-\\u9fff]")

        val samples: List<Pair<Throwable, Pair<String, String>>> = listOf(
            HostRpcException("timeout", "Request timed out") to (
                "Studio took too long to answer. Try again." to "Studio 响应超时，请重试。"
            ),
            HostRpcException("host_offline", "The host is unreachable.") to (
                "Studio isn't connected. Try again once it's back." to "Studio 没有连上，连上后再试。"
            ),
            HostRpcException("internal", "Host returned an empty response", reason = HostRpcException.REASON_MALFORMED_RESPONSE) to (
                "Studio sent an answer this phone can't read. Updating Yuyu Code on both may fix it." to
                    "Studio 发来的回应这台手机无法读取，把两边的鱼鱼 Code 都更新后也许能解决。"
            ),
            HostRpcException("unknown_method", PluginsUnavailable.MESSAGE, reason = PluginsUnavailable.REASON) to (
                "Yuyu Code on this computer does not support plugins yet. Update Yuyu Code on the host and try again." to
                    "当前电脑上的鱼鱼 Code 版本不支持插件功能，请先更新主机端鱼鱼 Code 后重试。"
            ),
            HostRpcException("invalid_params", "Attachment exceeds the 20 MB limit.", reason = HostRpcException.REASON_ATTACHMENT_TOO_LARGE) to (
                "Attachment exceeds the 20 MB limit." to "附件超过 20 MB 限制。"
            ),
            HostRpcException("invalid_params", "Request payload is too large.", reason = HostRpcException.REASON_REQUEST_TOO_LARGE) to (
                "Request is too large to send." to "请求体过大，无法发送。"
            ),
            HostRpcException("invalid_params", "Device name is empty.", reason = HostRpcException.REASON_EMPTY_DEVICE_NAME) to (
                "Device name can't be empty." to "设备名称不能为空。"
            ),
            HostRpcException("forbidden", "Host-only setting", reason = HostRpcException.REASON_HOST_ONLY_SETTING) to (
                "Change remote access, permissions, direct connections and relays on the computer." to
                    "请在电脑上修改远程访问开关、权限、直连和中继设置。"
            ),
            HostRpcException("not_found", "File not found", reason = HostRpcException.REASON_FILE_NOT_FOUND) to (
                "File not found on the host." to "在电脑上找不到这个文件。"
            ),
            HostRpcException("forbidden", "Access denied", reason = HostRpcException.REASON_FILE_ACCESS_DENIED) to (
                "Access to this file was refused." to "没有权限访问这个文件。"
            ),
            HostRpcException("invalid_params", "Path is a directory", reason = HostRpcException.REASON_PATH_IS_DIRECTORY) to (
                "That path is a folder." to "这个路径是文件夹。"
            ),
            HostRpcException("invalid", "No frame", reason = HostRpcException.REASON_ARTIFACT_FRAME_UNAVAILABLE) to (
                "Couldn't open this page. Try again." to "无法打开此页面，请重试。"
            ),
            HostRpcException("unavailable", "Data lane closed", reason = HostRpcException.REASON_DATA_LANE_CLOSED) to (
                "The connection to Studio dropped. Try again once it's back." to "和 Studio 的连接断了，连上后再试。"
            ),
            HostRpcException("unavailable", "Dial failed", reason = HostRpcException.REASON_DATA_LANE_UNAVAILABLE) to (
                "Couldn't connect to Studio. Try again." to "无法连接到 Studio，请重试。"
            ),
            HostRpcException("forbidden", "Forbidden", reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN) to (
                "This device isn't allowed to open that connection." to "这台设备无权建立此连接。"
            ),
            HostRpcException("busy", "Max streams", reason = HostRpcException.REASON_STREAM_LIMIT_REACHED) to (
                "Studio is busy with this right now. Try again in a moment." to "Studio 正在处理这件事，请稍后再试。"
            ),
            ClientDataLane.officialRelayRestrictedError() to (
                YuyuServiceText.desktopRestriction(chinese = false) to YuyuServiceText.desktopRestriction(chinese = true)
            ),
            AccountNetworkException("offline") to (
                "Couldn't reach Yuyu Code. Try again." to "连不上鱼鱼 Code，再试一次。"
            ),
            AccountNotSignedInException() to (
                "Sign in to your Yuyu Code account to continue." to "请先登录鱼鱼 Code 账号。"
            ),
            SignInCancelledException() to (
                "Sign-in was cancelled." to "已取消登录。"
            ),
            AccountServiceException("server_error", "/api/v1/me returned HTTP 500", 500, reason = "http_status") to (
                "Account service returned an unexpected error. Try again." to "账号服务返回异常，请稍后重试。"
            ),
            AccountServiceException("server_error", "/api/v1/me returned unreadable data", 200, reason = "invalid_response") to (
                "Account service returned an unexpected error. Try again." to "账号服务返回异常，请稍后重试。"
            ),
            PairingException.CodeNotValid() to (
                "This pairing code expired or was replaced. Show a new code on the computer." to
                    "此配对码已过期或被替换，请在电脑上重新显示配对码。"
            ),
            PairingException.Closing(ClosingReason.REJECTED) to (
                "Computer declined pairing." to "电脑拒绝了这次配对。"
            ),
            P2pPunchException(P2pFailureReason.ICE_FAILED) to (
                "Peer-to-peer connection failed. Try again." to "点对点连接失败，请重试。"
            ),
            TransportException(TransportException.Reason.CLOSED, "TCP connection is closed") to (
                "The connection to Studio dropped. Try again once it's back." to "和 Studio 的连接断了，连上后再试。"
            ),
            NoiseChannel.Failure(NoiseChannel.Failure.Reason.ENDED, message = "Channel has ended") to (
                "The connection to Studio dropped. Try again once it's back." to "和 Studio 的连接断了，连上后再试。"
            ),
        )

        val previousLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            for ((err, expected) in samples) {
                val actual = failureWords(err, "Studio")
                assertEquals(expected.first, actual, "EN mismatch for ${err.javaClass.simpleName}: ${err.message}")
                assertFalse(cjkRegex.containsMatchIn(actual), "EN leaked Chinese: $actual")
            }
            assertEquals("Cached theme snapshot could not be read.", themeCacheErrorWords(ThemeCacheError.CORRUPT_SNAPSHOT))
            assertEquals(
                "Service is under maintenance.",
                failureWords(AccountServiceException("server_error", "Service is under maintenance.", 503), "Studio"),
            )
            assertEquals("Custom host refusal", failureWords(HostRpcException("invalid_params", "Custom host refusal"), "Studio"))

            YuyuStrings.currentLocale = "zh-CN"
            for ((err, expected) in samples) {
                val actual = failureWords(err, "Studio")
                assertEquals(expected.second, actual, "ZH mismatch for ${err.javaClass.simpleName}: ${err.message}")
                assertTrue(cjkRegex.containsMatchIn(actual), "ZH missing Chinese: $actual")
            }
            assertEquals("无法读取已缓存的主题快照。", themeCacheErrorWords(ThemeCacheError.CORRUPT_SNAPSHOT))
            assertEquals(
                "服务维护中，请稍后再试。",
                failureWords(AccountServiceException("server_error", "服务维护中，请稍后再试。", 503), "Studio"),
            )
        } finally {
            YuyuStrings.currentLocale = previousLocale
        }
    }

    @Test
    fun `only an answer that went from here counts as given here`() = runBlocking {
        var time = 0L
        val answerer = RequestAnswerer(
            client = HostClient(FixtureChannel().handle("permissions.respond") { JsonNull }),
            scope = scope,
            mayAllow = { true },
            computerName = { "Studio" },
            now = { time },
        )
        assertFalse(answerer.answeredHere("s", request))
        answerer.answer("s", request, "allow_once", mapOf("optionId" to "allow-once"))
        assertTrue(answerer.answeredHere("s", request))
        assertFalse(answerer.answeredHere("other", request))

        assertFalse(answerer.wasGivenHere("delivery"))
        answerer.givenHere("delivery") {
            assertTrue(answerer.wasGivenHere("delivery"))
            Result.failure<Unit>(IllegalStateException("refused"))
        }
        assertFalse(answerer.wasGivenHere("delivery"))
        answerer.givenHere("delivery") { Result.success(Unit) }
        assertTrue(answerer.wasGivenHere("delivery"))
        time += 60_000
        assertFalse(answerer.wasGivenHere("delivery"))
    }

    @Test
    fun `Bot access and channel reply helpers verify allowing answers and Full access, while declining never asks`() = runBlocking {
        val answerMethods = setOf(
            "sessions.answerBotTargetAccess",
            "sessions.answerBotSshAccess",
            "bots.channelReplyAnswer",
            "bots.channelGroupAnswer",
        )
        val channel = FixtureChannel()
            .respondOk("sessions.answerBotTargetAccess")
            .respondOk("sessions.answerBotSshAccess")
            .respondJson("bots.channelReplyAnswer", "{\"id\":\"b1\",\"name\":\"Bot\"}")
            .respondOk("bots.channelGroupAnswer")
        fun sentAnswers() = channel.recorded.filter { it.method in answerMethods }
        var allowOk = false
        var fullOk = false
        var allowChecks = 0
        var fullChecks = 0
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 9 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
            mayAllowOverride = {
                allowChecks += 1
                allowOk
            },
            mayChooseFullAccessOverride = {
                fullChecks += 1
                fullOk
            },
        )
        try {
            // Cancelled mayAllow blocks all allowing Bot calls and sends nothing.
            assertNull(
                host.answerBotTargetAccess(
                    sessionId = "s1",
                    entryId = "e-target",
                    decision = BotTargetAccessDecision.ALLOW_ONCE,
                    level = BotGrantLevel.COMMANDS,
                ),
            )
            assertNull(
                host.answerBotSshAccess(
                    sessionId = "s1",
                    entryId = "e-ssh",
                    decision = BotSshAccessDecision.ALLOW_ONCE,
                    level = BotSshGrantLevel.READ,
                ),
            )
            assertNull(host.answerBotChannelReply(botId = "b1", replyId = "rep-1", sendToChannel = true))
            assertNull(host.answerBotChannelGroup(botId = "b1", channelKey = "tg", chatId = "c1", join = true))
            assertEquals(4, allowChecks)
            assertEquals(0, fullChecks)
            assertTrue(sentAnswers().isEmpty())

            // Declining never calls mayAllow or mayChooseFullAccess and sends immediately.
            assertTrue(
                host.answerBotTargetAccess(
                    sessionId = "s1",
                    entryId = "e-target-decline",
                    decision = BotTargetAccessDecision.DECLINE,
                    level = BotGrantLevel.FULL,
                )!!.isSuccess,
            )
            assertTrue(
                host.answerBotSshAccess(
                    sessionId = "s1",
                    entryId = "e-ssh-decline",
                    decision = BotSshAccessDecision.DECLINE,
                )!!.isSuccess,
            )
            assertTrue(host.answerBotChannelReply(botId = "b1", replyId = "rep-decline", sendToChannel = false)!!.isSuccess)
            assertTrue(host.answerBotChannelGroup(botId = "b1", channelKey = "tg", chatId = "c1", join = false)!!.isSuccess)
            assertEquals(4, allowChecks)
            assertEquals(0, fullChecks)
            assertEquals(4, sentAnswers().size)

            // When both overrides are set, granting Full access collapses to the Full access gate once.
            allowOk = true
            fullOk = false
            assertNull(
                host.answerBotTargetAccess(
                    sessionId = "s1",
                    entryId = "e-full",
                    decision = BotTargetAccessDecision.ALLOW_PERMANENT,
                    level = BotGrantLevel.FULL,
                ),
            )
            assertEquals(4, allowChecks)
            assertEquals(1, fullChecks)
            assertEquals(4, sentAnswers().size)

            // RequestAnswerer.answer on BotTargetAccess with FULL also asks only the Full access gate once.
            val fullReq = ThreadRequest.BotTargetAccess(
                BotTargetAccessEntry(id = "e-dock-full", level = BotGrantLevel.FULL),
            )
            host.answers.answer("s1", fullReq, "allow_permanent", mapOf("level" to BotGrantLevel.FULL))
            assertEquals(4, allowChecks)
            assertEquals(2, fullChecks)
            assertEquals(4, sentAnswers().size)

            // Once Full access verification passes, Full access goes through without an extra allow prompt.
            fullOk = true
            assertTrue(
                host.answerBotTargetAccess(
                    sessionId = "s1",
                    entryId = "e-full",
                    decision = BotTargetAccessDecision.ALLOW_PERMANENT,
                    level = BotGrantLevel.FULL,
                )!!.isSuccess,
            )
            assertEquals(4, allowChecks)
            assertEquals(3, fullChecks)
            assertEquals(5, sentAnswers().size)
        } finally {
            host.stop()
        }
    }

    private data class ApprovalGateCase(
        val allows: Boolean,
        val grantsFullAccess: Boolean,
        val confirmApprovals: Boolean,
        val confirmFullAccess: Boolean,
        val expected: ApprovalGate,
    )

    @Test
    fun `requiredApprovalGate covers all 16 combinations and collapses dual checks to full access`() {
        val cases = listOf(
            // Both toggles off (4)
            ApprovalGateCase(allows = false, grantsFullAccess = false, confirmApprovals = false, confirmFullAccess = false, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = false, grantsFullAccess = true, confirmApprovals = false, confirmFullAccess = false, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = true, grantsFullAccess = false, confirmApprovals = false, confirmFullAccess = false, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = true, grantsFullAccess = true, confirmApprovals = false, confirmFullAccess = false, expected = ApprovalGate.NONE),
            // Only confirmApprovals on (4)
            ApprovalGateCase(allows = false, grantsFullAccess = false, confirmApprovals = true, confirmFullAccess = false, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = false, grantsFullAccess = true, confirmApprovals = true, confirmFullAccess = false, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = true, grantsFullAccess = false, confirmApprovals = true, confirmFullAccess = false, expected = ApprovalGate.ALLOW),
            ApprovalGateCase(allows = true, grantsFullAccess = true, confirmApprovals = true, confirmFullAccess = false, expected = ApprovalGate.ALLOW),
            // Only confirmFullAccess on (4)
            ApprovalGateCase(allows = false, grantsFullAccess = false, confirmApprovals = false, confirmFullAccess = true, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = false, grantsFullAccess = true, confirmApprovals = false, confirmFullAccess = true, expected = ApprovalGate.FULL_ACCESS),
            ApprovalGateCase(allows = true, grantsFullAccess = false, confirmApprovals = false, confirmFullAccess = true, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = true, grantsFullAccess = true, confirmApprovals = false, confirmFullAccess = true, expected = ApprovalGate.FULL_ACCESS),
            // Both toggles on (4)
            ApprovalGateCase(allows = false, grantsFullAccess = false, confirmApprovals = true, confirmFullAccess = true, expected = ApprovalGate.NONE),
            ApprovalGateCase(allows = false, grantsFullAccess = true, confirmApprovals = true, confirmFullAccess = true, expected = ApprovalGate.FULL_ACCESS),
            ApprovalGateCase(allows = true, grantsFullAccess = false, confirmApprovals = true, confirmFullAccess = true, expected = ApprovalGate.ALLOW),
            ApprovalGateCase(allows = true, grantsFullAccess = true, confirmApprovals = true, confirmFullAccess = true, expected = ApprovalGate.FULL_ACCESS),
        )

        assertEquals(16, cases.size)
        assertEquals(
            16,
            cases.map { listOf(it.allows, it.grantsFullAccess, it.confirmApprovals, it.confirmFullAccess) }.toSet().size,
        )
        for (c in cases) {
            val actual = requiredApprovalGate(
                allows = c.allows,
                grantsFullAccess = c.grantsFullAccess,
                confirmApprovals = c.confirmApprovals,
                confirmFullAccess = c.confirmFullAccess,
            )
            assertEquals(c.expected, actual, "Mismatch for $c")
            val previouslyPrompted = (c.allows && c.confirmApprovals) || (c.grantsFullAccess && c.confirmFullAccess)
            assertEquals(previouslyPrompted, actual != ApprovalGate.NONE, "Never weaken gate for $c")
            if (!c.allows && !c.grantsFullAccess) {
                assertEquals(ApprovalGate.NONE, actual, "Denying never prompts for $c")
            }
        }
    }

    @Test
    fun `when both checks are enabled granting Full access prompts once for Full access and sends nothing when cancelled`() = runBlocking {
        val channel = FixtureChannel()
            .respondOk("sessions.answerBotTargetAccess")
            .respondOk("permissions.respond")
        val prompts = mutableListOf<String>()
        var confirmApprovals = true
        var confirmFullAccess = true
        var confirmResult = false
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { allows, grantsFullAccess ->
                authorizeApprovalGate(
                    allows = allows,
                    grantsFullAccess = grantsFullAccess,
                    confirmApprovals = confirmApprovals,
                    confirmFullAccess = confirmFullAccess,
                    verify = { title ->
                        prompts += title
                        confirmResult
                    },
                )
            },
            computerName = { "Studio" },
            currentRequest = { _, id -> request.takeIf { it.answerKey == id } },
        )

        val fullReq = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(id = "e-full-once", level = BotGrantLevel.FULL),
        )
        val allowTitle = approvalGatePromptTitle(ApprovalGate.ALLOW)!!
        val fullTitle = approvalGatePromptTitle(ApprovalGate.FULL_ACCESS)!!
        assertEquals("Allow the agent's request", allowTitle)
        assertEquals("Choose Full access", fullTitle)

        // 1. Both toggles on + Full access cancelled: prompts once with Full access wording, sends nothing, stays visible.
        assertTrue(answers.answer("s1", fullReq, "allow_permanent", mapOf("level" to BotGrantLevel.FULL)))
        assertEquals(listOf(fullTitle), prompts)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s1").hides(fullReq))

        // 2. Both toggles on + verifyAllow(allows=true, grantsFullAccess=true) cancelled: prompts once with Full access wording.
        prompts.clear()
        assertFalse(answers.verifyAllow(allows = true, grantsFullAccess = true))
        assertEquals(listOf(fullTitle), prompts)
        assertTrue(channel.recorded.isEmpty())

        // 3. Both toggles on + Full access confirmed: prompts once with Full access wording and sends once.
        prompts.clear()
        confirmResult = true
        assertTrue(answers.answer("s1", fullReq, "allow_permanent", mapOf("level" to BotGrantLevel.FULL)))
        assertEquals(listOf(fullTitle), prompts)
        assertEquals(1, channel.recorded.size)
        assertEquals("sessions.answerBotTargetAccess", channel.recorded.single().method)
        assertTrue(answers.of("s1").hides(fullReq))

        // 4. skipVerification skips the Allow gate for normal permissions, but keeps the Full access gate for Full access.
        prompts.clear()
        assertTrue(answers.answer("s1", request, "allow_once", skipVerification = true))
        assertTrue(prompts.isEmpty())
        assertEquals(2, channel.recorded.size)

        val fullSkipReq = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(id = "e-full-skip", level = BotGrantLevel.FULL),
        )
        confirmResult = false
        assertTrue(answers.answer("s1", fullSkipReq, "allow_permanent", mapOf("level" to BotGrantLevel.FULL), skipVerification = true))
        assertEquals(listOf(fullTitle), prompts)
        assertEquals(2, channel.recorded.size)
        assertFalse(answers.of("s1").hides(fullSkipReq))

        // 5. Only confirmApprovals on + Full access: still prompts once with Allow wording (never weaker).
        prompts.clear()
        confirmApprovals = true
        confirmFullAccess = false
        confirmResult = false
        val fullAllowOnlyReq = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(id = "e-full-allow-only", level = BotGrantLevel.FULL),
        )
        assertTrue(answers.answer("s1", fullAllowOnlyReq, "allow_permanent", mapOf("level" to BotGrantLevel.FULL)))
        assertEquals(listOf(allowTitle), prompts)
        assertEquals(2, channel.recorded.size)

        // 6. Declining never prompts even when both toggles are on.
        prompts.clear()
        confirmApprovals = true
        confirmFullAccess = true
        confirmResult = false
        val declineReq = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(id = "e-full-decline", level = BotGrantLevel.FULL),
        )
        assertTrue(answers.answer("s1", declineReq, "decline", mapOf("level" to BotGrantLevel.FULL)))
        assertTrue(prompts.isEmpty())
        assertEquals(3, channel.recorded.size)
        assertTrue(answers.of("s1").hides(declineReq))
    }

    @Test
    fun `workflow proposal start and save, market publish and unlist, and decision pick require verification`() = runBlocking {
        val channel = FixtureChannel()
            .respondJson("workflows.answerSuggestion", """{"id":"ws-1","sessionId":"s1","workflow":{"name":"Deploy"}}""")
            .respondOk("market.answerPublish")
            .respondJson("decisions.answer", """{"answeredAt":1000}""")
        var mayAllowResult = false
        var verifyCalls = 0
        val answers = answerer(channel, mayAllow = {
            verifyCalls += 1
            mayAllowResult
        })

        // 1. WorkflowProposal: start and save verify; decline, not_save, and another never verify.
        val wfStart = ThreadRequest.WorkflowProposal(
            WorkflowSuggestion(id = "ws-start", sessionId = "s1", workflow = Workflow(name = "Deploy")),
        )
        answers.answer("s1", wfStart, WorkflowSuggestion.Reply.START.rawValue)
        assertEquals(1, verifyCalls)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s1").hides(wfStart))

        val wfSave = ThreadRequest.WorkflowProposal(
            WorkflowSuggestion(
                id = "ws-save",
                sessionId = "s1",
                purpose = WorkflowSuggestion.Purpose.SAVE,
                workflow = Workflow(name = "Deploy"),
            ),
        )
        answers.answer("s1", wfSave, WorkflowSuggestion.Reply.SAVE.rawValue)
        assertEquals(2, verifyCalls)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s1").hides(wfSave))

        assertTrue(answers.answer("s1", wfSave, WorkflowSuggestion.Reply.NOT_SAVE.rawValue))
        assertEquals(2, verifyCalls)
        assertEquals(1, channel.recorded.size)

        mayAllowResult = true
        assertTrue(answers.answer("s1", wfStart, WorkflowSuggestion.Reply.START.rawValue))
        assertEquals(3, verifyCalls)
        assertEquals(2, channel.recorded.size)
        assertTrue(answers.of("s1").hides(wfStart))

        // 2. MarketPublish: confirm/publish (for both publish and unlist) verify; later never verifies.
        mayAllowResult = false
        val pubReq = ThreadRequest.MarketPublish(
            MarketPublishEntry(
                id = "mp-pub",
                action = MarketPublishEntry.Action.PUBLISH,
                item = MarketPublishEntry.Item(name = "Lint"),
            ),
        )
        answers.answer("s1", pubReq, "publish")
        assertEquals(4, verifyCalls)
        assertEquals(2, channel.recorded.size)
        assertFalse(answers.of("s1").hides(pubReq))

        val unlistReq = ThreadRequest.MarketPublish(
            MarketPublishEntry(
                id = "mp-unlist",
                action = MarketPublishEntry.Action.UNLIST,
                item = MarketPublishEntry.Item(name = "Lint"),
            ),
        )
        answers.answer("s1", unlistReq, "confirm")
        assertEquals(5, verifyCalls)
        assertEquals(2, channel.recorded.size)
        assertFalse(answers.of("s1").hides(unlistReq))

        assertTrue(answers.answer("s1", unlistReq, "later"))
        assertEquals(5, verifyCalls)
        assertEquals(3, channel.recorded.size)

        mayAllowResult = true
        assertTrue(answers.answer("s1", pubReq, "confirm"))
        assertEquals(6, verifyCalls)
        assertEquals(4, channel.recorded.size)
        assertTrue(answers.of("s1").hides(pubReq))

        // 3. Decision: pick verifies; none and revise never verify.
        mayAllowResult = false
        val decisionReq = ThreadRequest.Decision(
            DecisionEntry(
                id = "dec-1",
                title = "Choose layout",
                options = listOf(DecisionOption(id = "opt-a", label = "Option A")),
            ),
        )
        answers.answer("s1", decisionReq, DecisionAnswerKind.PICK.rawValue, mapOf("optionId" to "opt-a"))
        assertEquals(7, verifyCalls)
        assertEquals(4, channel.recorded.size)
        assertFalse(answers.of("s1").hides(decisionReq))

        assertTrue(answers.answer("s1", decisionReq, DecisionAnswerKind.NONE.rawValue))
        assertEquals(7, verifyCalls)
        assertEquals(5, channel.recorded.size)

        val decisionReq2 = ThreadRequest.Decision(
            DecisionEntry(
                id = "dec-2",
                title = "Choose layout",
                options = listOf(DecisionOption(id = "opt-a", label = "Option A")),
            ),
        )
        mayAllowResult = true
        assertTrue(answers.answer("s1", decisionReq2, DecisionAnswerKind.PICK.rawValue, mapOf("optionId" to "opt-a")))
        assertEquals(8, verifyCalls)
        assertEquals(6, channel.recorded.size)
        assertTrue(answers.of("s1").hides(decisionReq2))
    }

    @Test
    fun `routine full access requires full-access verification while deleting a Bot never does`() = runBlocking {
        val channel = FixtureChannel()
            .respondOk("routines.answerChange")
            .respondOk("bots.answerChange")
        val prompts = mutableListOf<String>()
        var confirmResult = false
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = scope,
            mayAuthorize = { allows, grantsFullAccess ->
                authorizeApprovalGate(
                    allows = allows,
                    grantsFullAccess = grantsFullAccess,
                    confirmApprovals = false,
                    confirmFullAccess = true,
                    verify = { title ->
                        prompts += title
                        confirmResult
                    },
                )
            },
            computerName = { "Studio" },
        )
        val fullTitle = approvalGatePromptTitle(ApprovalGate.FULL_ACCESS)!!

        // 1. RoutineChange granting FullAccess (CREATE / UPDATE / RUN) requires Full access gate.
        val routineFullCreate = ThreadRequest.RoutineChange(
            RoutineChangeEntry(
                id = "rc-full-create",
                action = RoutineChangeEntry.Action.CREATE,
                routine = RoutineChangeEntry.CardFields(
                    name = "Nightly fix",
                    permissionMode = RoutineChangeEntry.PermissionMode.FullAccess,
                ),
            ),
        )
        assertTrue(answerGrantsFullAccess(routineFullCreate, "confirm"))
        assertFalse(answerGrantsFullAccess(routineFullCreate, "decline"))
        answers.answer("s1", routineFullCreate, "confirm")
        assertEquals(listOf(fullTitle), prompts)
        assertTrue(channel.recorded.isEmpty())
        assertFalse(answers.of("s1").hides(routineFullCreate))

        confirmResult = true
        assertTrue(answers.answer("s1", routineFullCreate, "confirm"))
        assertEquals(listOf(fullTitle, fullTitle), prompts)
        assertEquals(1, channel.recorded.size)
        assertTrue(answers.of("s1").hides(routineFullCreate))

        // Deleting a routine with FullAccess does not grant Full access.
        prompts.clear()
        confirmResult = false
        val routineFullDelete = ThreadRequest.RoutineChange(
            RoutineChangeEntry(
                id = "rc-full-delete",
                action = RoutineChangeEntry.Action.DELETE,
                routineId = "r-1",
                routine = RoutineChangeEntry.CardFields(
                    name = "Old routine",
                    permissionMode = RoutineChangeEntry.PermissionMode.FullAccess,
                ),
            ),
        )
        assertFalse(answerGrantsFullAccess(routineFullDelete, "confirm"))
        assertTrue(answers.answer("s1", routineFullDelete, "confirm"))
        assertTrue(prompts.isEmpty())
        assertEquals(2, channel.recorded.size)

        // 2. BotChange DELETE with FullAccess grant does not ask for Full access verification.
        val fullGrant = BotGrant.Computer(hostId = null, hostName = "Studio", level = BotGrantLevel.FULL)
        val botDelete = ThreadRequest.BotChange(
            BotChangeEntry(
                id = "bc-delete",
                action = BotChangeEntry.Action.DELETE,
                botId = "b-1",
                bot = BotChangeEntry.CardFields(name = "Helper", grants = listOf(fullGrant)),
            ),
        )
        assertFalse(answerGrantsFullAccess(botDelete, "confirm"))
        assertTrue(answers.answer("s1", botDelete, "confirm"))
        assertTrue(prompts.isEmpty())
        assertEquals(3, channel.recorded.size)

        // BotChange CREATE with FullAccess grant still asks for Full access verification.
        val botCreate = ThreadRequest.BotChange(
            BotChangeEntry(
                id = "bc-create",
                action = BotChangeEntry.Action.CREATE,
                bot = BotChangeEntry.CardFields(name = "Helper", grants = listOf(fullGrant)),
            ),
        )
        assertTrue(answerGrantsFullAccess(botCreate, "confirm"))
        answers.answer("s1", botCreate, "confirm")
        assertEquals(listOf(fullTitle), prompts)
        assertEquals(3, channel.recorded.size)
        assertFalse(answers.of("s1").hides(botCreate))
    }

    @Test
    fun `hanging post-conflict reload does not swallow decline and cancels when declined`() = runTest {
        val reloadStarted = CompletableDeferred<Unit>()
        val reloadGate = CompletableDeferred<Boolean>()
        var reloadCancelled = false
        var failFirst = true
        val channel = FixtureChannel().handle("sessions.answerBotTargetAccess") {
            if (failFirst) {
                failFirst = false
                throw HostRpcException("conflict", "Access changed elsewhere")
            }
            null
        }
        val rev1 = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(
                id = "target-decline",
                requestedProjectPath = "/repo",
                level = BotGrantLevel.COMMANDS,
                grantRevision = 1L,
            ),
        )
        var answered = 0
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = this,
            mayAuthorize = { _, _ -> true },
            computerName = { "Studio" },
            currentRequest = { _, _ -> rev1 },
            refreshRequestsResult = {
                reloadStarted.complete(Unit)
                try {
                    reloadGate.await()
                } catch (e: kotlinx.coroutines.CancellationException) {
                    reloadCancelled = true
                    throw e
                }
            },
        )

        assertTrue(
            answers.answer(
                "s1",
                rev1,
                "allow_permanent",
                mapOf("level" to BotGrantLevel.COMMANDS),
                onAnswered = { answered += 1 },
            ),
        )
        runCurrent()
        assertTrue(reloadStarted.isCompleted)
        assertFalse(answers.isSending("s1", rev1.answerKey))
        assertEquals(ConflictReloadStatus.REFRESHING, answers.of("s1").conflictReloadStatus(rev1))

        // Stale Allow stays blocked while reload hangs, but Decline sends immediately.
        assertFalse(answers.answer("s1", rev1, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))
        assertTrue(answers.answer("s1", rev1, "decline", onAnswered = { answered += 1 }))
        runCurrent()

        assertEquals(1, answered)
        assertTrue(reloadCancelled)
        assertTrue(answers.of("s1").hides(rev1))
        assertNull(answers.of("s1").conflictReloadStatus(rev1))
        assertEquals(
            listOf("allow_permanent", "decline"),
            channel.recorded.map { it.params["decision"]?.jsonPrimitive?.content },
        )
    }

    @Test
    fun `hanging post-conflict reload allows pushed new revision once even if reload completes mid-send`() = runTest {
        val reloadStarted = CompletableDeferred<Unit>()
        val reloadGate = CompletableDeferred<Boolean>()
        val rev2SendGate = CompletableDeferred<Unit>()
        var callIndex = 0
        val channel = FixtureChannel().handle("sessions.answerBotTargetAccess") {
            callIndex += 1
            if (callIndex == 1) {
                throw HostRpcException("conflict", "Access changed elsewhere")
            }
            rev2SendGate.await()
            null
        }
        val rev1 = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(
                id = "target-rev2",
                requestedProjectPath = "/repo",
                level = BotGrantLevel.COMMANDS,
                grantRevision = 1L,
            ),
        )
        val rev2 = ThreadRequest.BotTargetAccess(rev1.entry.copy(grantRevision = 2L))
        var current: ThreadRequest = rev1
        var answered = 0
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = this,
            mayAuthorize = { _, _ -> true },
            computerName = { "Studio" },
            currentRequest = { _, _ -> current },
            refreshRequestsResult = {
                reloadStarted.complete(Unit)
                reloadGate.await()
            },
        )

        assertTrue(answers.answer("s1", rev1, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))
        runCurrent()
        assertTrue(reloadStarted.isCompleted)
        assertFalse(answers.isSending("s1", rev1.answerKey))
        assertEquals(ConflictReloadStatus.REFRESHING, answers.of("s1").conflictReloadStatus(rev1))

        // Host pushes revision 2 while the auto-reload is still hanging.
        current = rev2
        assertNull(answers.of("s1").conflictReloadStatus(rev2))

        // First Allow on revision 2 starts immediately; a second tap while in flight is dropped.
        assertTrue(
            answers.answer(
                "s1",
                rev2,
                "allow_permanent",
                mapOf("level" to BotGrantLevel.COMMANDS),
                onAnswered = { answered += 1 },
            ),
        )
        runCurrent()
        assertEquals(2, callIndex)
        assertTrue(answers.isSending("s1", rev2.answerKey))
        assertFalse(answers.answer("s1", rev2, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))

        // Completing the hanging reload mid-send must NOT clear sending for revision 2.
        reloadGate.complete(true)
        runCurrent()
        assertTrue(answers.isSending("s1", rev2.answerKey))
        assertFalse(answers.answer("s1", rev2, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))

        rev2SendGate.complete(Unit)
        runCurrent()

        assertEquals(1, answered)
        assertFalse(answers.isSending("s1", rev2.answerKey))
        assertTrue(answers.of("s1").hides(rev2))
        assertNull(answers.of("s1").conflictReloadStatus(rev2))
        assertEquals(
            listOf("1", "2"),
            channel.recorded.map { it.params["grantRevision"]?.jsonPrimitive?.content },
        )
    }

    @Test
    fun `hanging post-conflict reload times out after 15 seconds and enters failed Read again state`() = runTest {
        val neverFinishes = CompletableDeferred<Boolean>()
        val channel = FixtureChannel().handle("sessions.answerBotTargetAccess") {
            throw HostRpcException("conflict", "Access changed elsewhere")
        }
        val rev1 = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(
                id = "target-timeout",
                requestedProjectPath = "/repo",
                level = BotGrantLevel.COMMANDS,
                grantRevision = 1L,
            ),
        )
        val answers = RequestAnswerer(
            client = HostClient(channel),
            scope = this,
            mayAuthorize = { _, _ -> true },
            computerName = { "Studio" },
            currentRequest = { _, _ -> rev1 },
            refreshRequestsResult = { neverFinishes.await() },
        )

        assertTrue(answers.answer("s1", rev1, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))
        runCurrent()
        assertFalse(answers.isSending("s1", rev1.answerKey))
        assertEquals(ConflictReloadStatus.REFRESHING, answers.of("s1").conflictReloadStatus(rev1))

        advanceTimeBy(CONFLICT_RELOAD_TIMEOUT_MS - 1L)
        runCurrent()
        assertEquals(ConflictReloadStatus.REFRESHING, answers.of("s1").conflictReloadStatus(rev1))

        advanceTimeBy(1L)
        runCurrent()
        assertEquals(ConflictReloadStatus.FAILED, answers.of("s1").conflictReloadStatus(rev1))
        assertTrue(answers.of("s1").blocksConfirmUntilReload(rev1))
        assertFalse(answers.answer("s1", rev1, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))
        assertEquals(1, channel.recorded.size)
    }

    @Test
    fun `answerDeclines recognizes rejections without treating questions or forms as declines`() {
        val question = PendingQuestion(
            header = "Choice",
            question = "Pick an option",
            options = listOf(PendingQuestion.Choice("A")),
        )
        val questionsReq = ThreadRequest.Questions(
            tool = ToolEntry(id = "tool-q", title = "Ask", permission = permission),
            permission = permission,
            questions = listOf(question),
        )
        assertFalse(answerDeclines(questionsReq, "questions", mapOf("answers" to emptyList<QuestionAnswer>())))

        val form = PendingElicitation.Form(server = "srv", message = "Fill", fields = emptyList())
        val elicitationReq = ThreadRequest.Elicitation(
            tool = ToolEntry(id = "tool-e", title = "Form", permission = permission),
            permission = permission,
            elicitation = form,
        )
        assertFalse(answerDeclines(elicitationReq, "submit", mapOf("values" to mapOf("name" to FormValue.Text("ok")))))
        assertTrue(answerDeclines(elicitationReq, "reject_once", mapOf("optionId" to options.last().id)))

        val workQuestion = ThreadRequest.BotWorkRequest(
            BotWorkRequestEntry(id = "bw-q", permission = permission.copy(questions = listOf(question))),
        )
        assertFalse(answerDeclines(workQuestion, "questions", mapOf("answers" to emptyList<QuestionAnswer>())))

        val workForm = ThreadRequest.BotWorkRequest(
            BotWorkRequestEntry(id = "bw-f", permission = permission.copy(elicitation = form)),
        )
        assertFalse(answerDeclines(workForm, "submit", mapOf("values" to mapOf("k" to FormValue.Text("v")))))
        assertTrue(answerDeclines(workForm, "reject_once", mapOf("optionId" to options.last().id)))

        val targetAccess = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(id = "ta-1", requestedProjectPath = "/repo", level = BotGrantLevel.COMMANDS),
        )
        assertTrue(answerDeclines(targetAccess, "decline"))
        assertFalse(answerDeclines(targetAccess, "allow_once", mapOf("level" to BotGrantLevel.READ)))
        assertFalse(answerDeclines(targetAccess, "allow_permanent", mapOf("level" to BotGrantLevel.COMMANDS)))

        assertTrue(answerDeclines(request, "reject_once", mapOf("optionId" to options.last().id)))
        assertFalse(answerDeclines(request, "allow_once", mapOf("optionId" to options.first().id)))

        val delivery = ThreadRequest.BotDelivery(BotDeliveryEntry(id = "bd-1", requestId = "r-1"))
        assertTrue(answerDeclines(delivery, "discard"))
        assertFalse(answerDeclines(delivery, "merge"))

        val decisionReq = ThreadRequest.Decision(
            DecisionEntry(id = "dec-1", title = "Pick", options = listOf(DecisionOption(id = "a", label = "A"))),
        )
        assertTrue(answerDeclines(decisionReq, DecisionAnswerKind.NONE.rawValue))
        assertFalse(answerDeclines(decisionReq, DecisionAnswerKind.REVISE.rawValue))
        assertFalse(answerDeclines(decisionReq, DecisionAnswerKind.PICK.rawValue))
    }
}
