package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

internal fun BotTargetAccessEntry.afterHandoffDraw(): Map<String, Any?>? =
    HandoffReview(this).apply {
        layout(handoff?.text.orEmpty(), complete = true)
        drawn(folded = false)
    }.payloadFor(this)

class HandoffApprovalTest {
    private fun card(text: String, length: Int? = text.length): BotTargetAccessEntry =
        YuyuJson.decodeFromJsonElement(buildJsonObject {
            put("id", "e")
            put("level", "read")
            put("reason", text.take(500).dropLastWhile { it.isHighSurrogate() })
            put("handoff", buildJsonObject {
                put("botId", "target")
                put("name", "Reader")
                put("handle", "reader")
                put("text", text)
                if (length != null) put("textLength", length)
            })
        })

    @Test
    fun `only long jobs with a declared length attest to the full text`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)
        val at500 = "甲".repeat(498) + "🐟"
        val above500 = "甲".repeat(499) + "🐟"
        val multiline = "题\n\n" + "甲".repeat(496) + "🐟尾\n\n附注"
        for ((entry, full) in listOf(
            card(at500) to false,
            card(multiline, null) to false,
            card(above500) to true,
            card(multiline) to true,
            card("a".repeat(501)) to true,
        )) {
            val request = ThreadRequest.BotTargetAccess(entry)
            val payload = requireNotNull(entry.afterHandoffDraw())
            requireNotNull(answerCall("s", request, "allow_once", payload))(client)
            val shown = if (full) """["handoff","handoffFullText"]""" else """["handoff"]"""
            assertEquals(
                YuyuJson.parseToJsonElement(
                    """{"sessionId":"s","entryId":"e","decision":"allow_once","projectMode":"all_projects","level":"read","shown":$shown}""",
                ),
                channel.lastRequest!!.params,
            )
            requireNotNull(answerCall("s", request, "decline", payload))(client)
            assertEquals(
                YuyuJson.parseToJsonElement("""{"sessionId":"s","entryId":"e","decision":"decline"}"""),
                channel.lastRequest!!.params,
            )
        }
    }

    @Test
    fun `ordinary target access cards with all_projects never attest handoffFullText`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)
        val wholeComputer = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(
                id = "e-all",
                botId = "b1",
                hostName = "Studio",
                level = BotGrantLevel.READ,
            ),
        )
        val allowAllPayload = mapOf(
            "projectMode" to BotHostProjectMode.ALL_PROJECTS,
            "level" to BotGrantLevel.READ,
        )
        requireNotNull(answerCall("s", wholeComputer, "allow_once", allowAllPayload))(client)
        assertEquals(
            YuyuJson.parseToJsonElement(
                """{"sessionId":"s","entryId":"e-all","decision":"allow_once","projectMode":"all_projects","level":"read","shown":["handoff"]}""",
            ),
            channel.lastRequest!!.params,
        )
        val handoffPayload = requireNotNull(card("a".repeat(501)).afterHandoffDraw())
        assertNull(answerCall("s", wholeComputer, "allow_once", handoffPayload))

        val singleProject = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(
                id = "e-one",
                botId = "b1",
                hostName = "Studio",
                requestedProjectPath = "/repo",
                level = BotGrantLevel.READ,
            ),
        )
        assertNull(answerCall("s", singleProject, "allow_once", allowAllPayload))
        requireNotNull(
            answerCall(
                "s",
                singleProject,
                "allow_once",
                mapOf(
                    "projectMode" to BotHostProjectMode.SELECTED_PROJECTS,
                    "projectPaths" to listOf("/repo"),
                    "level" to BotGrantLevel.READ,
                ),
            ),
        )(client)
        assertEquals(
            YuyuJson.parseToJsonElement(
                """{"sessionId":"s","entryId":"e-one","decision":"allow_once","projectMode":"selected_projects","projectPaths":["/repo"],"level":"read","shown":["handoff"]}""",
            ),
            channel.lastRequest!!.params,
        )
    }

    @Test
    fun `a short preview with a matching reason cannot approve a longer job`() {
        val preview = "甲".repeat(499)
        assertNull(card(preview, 501).afterHandoffDraw())
        assertNull(card(preview + "🐟", 500).afterHandoffDraw())
    }

    @Test
    fun `only a complete draw on this card enables consent and folding revokes it`() {
        val entry = card("  " + "甲".repeat(499) + "\n🐟  ")
        val ask = requireNotNull(entry.handoff)
        assertNull(entry.copy(handoff = ask.copy(external = buildJsonObject {})).afterHandoffDraw())
        val review = HandoffReview(entry)
        review.drawn(folded = false)
        assertNull(review.payloadFor(entry))
        for (source in listOf(entry.reason, ask.text.trim(), ask.text.replace('甲', '乙'))) {
            review.layout(source, complete = true)
            review.drawn(folded = false)
            assertNull(review.payloadFor(entry))
        }
        review.layout(ask.text, complete = false)
        review.drawn(folded = false)
        assertNull(review.payloadFor(entry))
        review.layout(ask.text, complete = true)
        assertNull(review.payloadFor(entry))
        review.drawn(folded = true)
        assertNull(review.payloadFor(entry))
        review.drawn(folded = false)
        val payload = requireNotNull(review.payloadFor(entry))
        for (other in listOf(
            entry.copy(id = "next"),
            entry.copy(handoff = ask.copy(botId = "other")),
            entry.copy(handoff = ask.copy(text = ask.text.replace('甲', '乙'))),
            entry.copy(handoff = ask.copy(textLength = null)),
        )) {
            assertNull(answerCall("s", ThreadRequest.BotTargetAccess(other), "allow_once", payload))
        }
        review.drawn(folded = true)
        assertNull(answerCall("s", ThreadRequest.BotTargetAccess(entry), "allow_once", payload))
        review.clear()
        review.drawn(folded = false)
        assertFalse(review.canAllow)
    }

    @Test
    fun `malformed length keeps decline available without becoming a legacy request`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        for (length in listOf("null", "-1", "1.5", "\"1\"", "{}", "2147483648")) {
            val entry = YuyuJson.decodeFromString<BotTargetAccessEntry>(
                """{"id":"e","level":"read","handoff":{"botId":"target","text":"a","textLength":$length}}""",
            )
            assertNull(entry.afterHandoffDraw())
            requireNotNull(answerCall("s", ThreadRequest.BotTargetAccess(entry), "decline", emptyMap()))(HostClient(channel))
            assertEquals(
                YuyuJson.parseToJsonElement("""{"sessionId":"s","entryId":"e","decision":"decline"}"""),
                channel.lastRequest!!.params,
            )
        }
    }

    @Test
    fun `leaving the card during verification cancels the handoff`() {
        val entry = card("a".repeat(501))
        val request = ThreadRequest.BotTargetAccess(entry)
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val gate = CompletableDeferred<Boolean>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val answers = RequestAnswerer(
                client = HostClient(channel),
                scope = scope,
                mayAuthorize = { _, _ -> gate.await() },
                computerName = { "Studio" },
                currentRequest = { _, _ -> request },
            )
            val review = HandoffReview(entry)
            review.layout(entry.handoff!!.text, complete = true)
            review.drawn(folded = false)
            assertTrue(answers.answer("s", request, "allow_once", requireNotNull(review.payloadFor(entry))))
            review.clear()
            gate.complete(true)
            assertTrue(channel.recorded.isEmpty())
            assertFalse(answers.of("s").hides(request))
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `old hosts leave a failed handoff pending and decline never retries an allow`() {
        val request = ThreadRequest.BotTargetAccess(card("甲".repeat(499) + "🐟"))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            for (code in listOf("invalid_params", "restricted")) {
                val method = "sessions.answerBotTargetAccess"
                val message = "Select at least one project when authorizing selected_projects"
                val channel = FixtureChannel().fail(method, code, message)
                val answers = RequestAnswerer(
                    client = HostClient(channel),
                    scope = scope,
                    mayAuthorize = { _, full -> !full },
                    computerName = { "Studio" },
                    currentRequest = { _, _ -> request },
                )
                var retried = false
                assertTrue(answers.answer(
                    "s", request, "allow_once", requireNotNull(request.entry.afterHandoffDraw()),
                    fallbackOnRestricted = { retried = true },
                ))
                assertFalse(retried)
                assertFalse(answers.of("s").hides(request))
                assertFalse(answers.isSending("s", "e"))
                val failure = answers.of("s").failure(request)
                assertFalse(failure.isNullOrBlank())
                if (code == "invalid_params") assertFalse(failure == message)
                assertEquals(1, channel.recorded.size)
                channel.respondOk(method)
                assertTrue(answers.answer("s", request, "decline"))
                assertTrue(answers.of("s").hides(request))
                assertEquals(2, channel.recorded.size)
                assertEquals(
                    YuyuJson.parseToJsonElement("""{"sessionId":"s","entryId":"e","decision":"decline"}"""),
                    channel.lastRequest!!.params,
                )
            }
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `timeline and dock bind the review to the full body and gate the allow action`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui")
        val controls = File(root, "requests/RequestDockAndCards.kt").readText()
        val preview = controls.substringAfter("internal fun ExpandableRequestText(")
            .substringBefore("internal fun RequestReasonQuote(")
        assertTrue("!layout.hasVisualOverflow" in preview && "handoffReview?.layout(" in preview)
        assertTrue("drawContent()" in preview && "handoffReview.drawn(folded = expandable && !expanded)" in preview)
        assertTrue("onDispose { handoffReview.clear() }" in preview)
        val dock = controls.substringAfter("private fun BotTargetAccessRequestBody(").substringBefore("val registerOnly")
        val timeline = File(root, "bots/BotThreadCardsV2.kt").readText()
            .substringAfter("fun BotTargetAccessCard(").substringBefore("private fun BotTargetAccessLine(")
        for (body in listOf(timeline, dock)) {
            val text = body.substringAfter("summary.handoffText?.let").substringBefore("if (review")
            assertTrue("text = handoffBody" in text && "preserveWhitespace = true" in text)
            assertTrue("handoffReview = review" in text && "countInFolds = true" in text)
            assertTrue("payloadFor(entry)" in body && "canAllow" in body)
        }
        assertTrue("if (showingAll) folds?.openAll()" in dock)
        assertTrue("folds.interceptAllow(" in timeline)
    }
}
