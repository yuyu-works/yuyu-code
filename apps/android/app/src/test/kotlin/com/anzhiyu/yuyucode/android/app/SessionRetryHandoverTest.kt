package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient.RetrySwitchAgent
import com.anzhiyu.yuyucode.kit.client.HostClient.RetryTarget
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Retry hands a stopped turn over the way the desktop's `retrySession` does (#399). */
class SessionRetryHandoverTest {

    private val codex = AgentOptions(
        agentId = "codex",
        config = listOf(
            ConfigOption(
                id = "effort", name = "Effort", category = ConfigOption.Category.THOUGHT_LEVEL, type = "select",
                value = ConfigValue.Text("medium"),
                choices = listOf(ConfigOption.Choice("medium", "Medium"), ConfigOption.Choice("high", "High")),
            ),
        ),
    )

    private fun channel(origin: SessionOrigin, failed: Boolean, notice: String): FixtureChannel {
        val view = SessionView(
            id = "s", agentId = "claude-code", projectPath = "/work", status = SessionStatus.READY, origin = origin,
        )
        val snapshot = buildJsonObject {
            put("session", YuyuJson.encodeToJsonElement(view))
            put("entries", buildJsonArray {
                if (failed && notice != "empty") {
                    add(buildJsonObject {
                        put("kind", "notice")
                        put("id", "notice-a")
                        if (notice != "wakeup") put("cause", "turn_failed")
                        if (notice == "dismissed") put("dismissed", true)
                        put("retryTurnId", "turn-a")
                        put("title", "Failed")
                        put("severity", "error")
                    })
                }
                if (notice == "result") {
                    add(buildJsonObject {
                        put("kind", "task_delivery")
                        put("id", "result-a")
                        put("taskId", "task-a")
                        put("title", "Export audit")
                        put("status", "done")
                    })
                }
            })
            put("seq", 1)
        }
        return FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(listOf(codex)) }
            .handle("sessions.open") { snapshot }
            .handle("sessions.snapshot") { snapshot }
            .handle("sessions.watch") { JsonNull }
            .respondOk("sessions.unwatch")
            .respondOk("sessions.retry")
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
    }

    private fun FixtureChannel.retries(): List<JsonObject> =
        recorded.filter { it.method == "sessions.retry" }.map { it.params }

    private fun withSession(
        origin: SessionOrigin = SessionOrigin.USER,
        mayHandOver: Boolean = false,
        targeted: Boolean? = null,
        reason: String = "failed",
        notice: String = "active",
        block: suspend (SessionModel, FixtureChannel) -> Unit,
    ) = runBlocking {
        val channel = channel(origin, targeted != null, notice)
        val host = HostModel(
            knownHost = KnownHost(name = "Mac", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            host.refreshAgentOptions()
            val summary = SessionSummary(
                id = "s", agentId = "claude-code", projectPath = "/work", status = SessionStatus.READY,
                origin = origin, canRetryBotWorkWithAgent = mayHandOver,
            )
            val raw = buildJsonObject {
                (YuyuJson.encodeToJsonElement(summary) as JsonObject).forEach { (key, value) -> put(key, value) }
                if (targeted != null) {
                    put("lastTurn", buildJsonObject {
                        put("reason", reason)
                        put("endedAt", 123)
                    })
                    if (targeted) put("supportsTargetedRetry", true)
                }
            }
            host.holdPrepared(YuyuJson.decodeFromJsonElement<SessionSummary>(raw), key = "test")
            val session = host.sessionModel("s")
            session.open()
            if (targeted != null) withTimeout(5_000) { session.state.first { it.thread != null } }
            block(session, channel)
        } finally {
            host.stop()
        }
    }

    private fun retryLimit(notice: String) = withSession(
        targeted = true, reason = "limit", notice = notice,
    ) { session, channel ->
        session.retryTurn(RetrySwitchAgent("codex"), session.state.value.retryFailure)
        val sent = channel.retries().single()
        assertEquals("codex", sent.obj("switchAgent")?.str("agentId"))
        assertNull(sent["failure"])
    }

    @Test
    fun `limit backup retries without a notice`() = retryLimit("empty")

    @Test
    fun `limit backup retries a wakeup without a notice cause`() = retryLimit("wakeup")

    @Test
    fun `limit backup retries after dismissal`() = retryLimit("dismissed")

    @Test
    fun `limit backup does not resend a replaced notice`() = withSession(
        targeted = true, reason = "limit",
    ) { session, channel ->
        session.retryTurn(RetrySwitchAgent("codex"), RetryTarget("notice-a", "old-turn"))
        assertTrue(channel.retries().isEmpty())
    }

    @Test
    fun `ordinary failure without a notice stays blocked`() = withSession(
        targeted = true, notice = "empty",
    ) { session, channel ->
        session.retryTurn(RetrySwitchAgent("codex"))
        assertTrue(channel.retries().isEmpty())
    }

    @Test
    fun `a delayed retry pins the failure and refreshes a skipped handoff`() = withSession(targeted = true) { session, channel ->
        val reply = CompletableDeferred<JsonPrimitive>()
        channel.handle("sessions.retry") { reply.await() }
        session.stageAgentSwitch("codex")
        session.retryTurn()
        session.retryTurn()
        val sent = channel.retries().single()
        assertEquals("notice-a", sent.obj("failure")?.str("noticeId"))
        assertEquals("turn-a", sent.obj("failure")?.str("turnId"))
        assertEquals("codex", sent.obj("switchAgent")?.str("agentId"))
        val before = channel.recorded.count { it.method == "sessions.snapshot" }
        reply.complete(JsonPrimitive("skipped"))
        withTimeout(5_000) { session.state.first { !it.retryingTurn } }
        assertEquals(before + 1, channel.recorded.count { it.method == "sessions.snapshot" })
        assertEquals("codex", session.state.value.pendingSwitchAgentId)
    }

    @Test
    fun `a delayed account picker cannot retry a newer failure on a reused notice`() = withSession(targeted = true) { session, channel ->
        session.retryTurn(RetrySwitchAgent("codex"), RetryTarget("notice-a", "old-turn"))
        assertTrue(channel.retries().isEmpty())
        assertTrue(channel.recorded.any { it.method == "sessions.snapshot" })
    }

    @Test
    fun `a plain retry sends both identifiers`() = withSession(targeted = true) { session, channel ->
        session.retryTurn()
        val sent = channel.retries().single()
        assertEquals("notice-a", sent.obj("failure")?.str("noticeId"))
        assertEquals("turn-a", sent.obj("failure")?.str("turnId"))
        assertNull(sent.obj("switchAgent"))
    }

    @Test
    fun `a workflow's result after the failure leaves its target`() = withSession(
        targeted = true, notice = "result",
    ) { session, _ ->
        assertEquals(RetryTarget("notice-a", "turn-a"), session.state.value.retryFailure)
    }

    @Test
    fun `an older host receives a plain retry without a target`() = withSession(targeted = false) { session, channel ->
        session.retryTurn()
        assertEquals(buildJsonObject { put("sessionId", "s") }, channel.retries().single())
    }

    @Test
    fun `a retry takes along the agent picked in the composer and then lets go of it`() = withSession { session, channel ->
        session.stageAgentSwitch("codex")
        session.setPendingSwitchOption("effort", ConfigValue.Text("high"))
        session.setSummarizeBeforeSwitch(true)
        session.retryTurn()

        val switch = channel.retries().single().obj("switchAgent")
        assertEquals("codex", switch?.str("agentId"))
        assertEquals("high", switch?.obj("options")?.str("effort"))
        assertEquals(JsonPrimitive(true), switch?.get("summarize"))
        // No provider was picked, so the computer keeps to its own choice.
        assertFalse(switch!!.containsKey("provider"))
        assertNull(session.state.value.pendingSwitchAgentId)
        assertFalse(session.state.value.retryingTurn)

        session.retryTurn()
        assertNull(channel.retries().last()["switchAgent"])
    }

    @Test
    fun `a retry the computer turns down keeps the picked agent for the next one`() = withSession { session, channel ->
        channel.fail("sessions.retry", "internal", "Could not start Codex")
        session.stageAgentSwitch("codex")
        session.retryTurn()
        assertEquals("codex", session.state.value.pendingSwitchAgentId)
        assertTrue(session.state.value.switchWaits)
        assertFalse(session.state.value.retryingTurn)

        channel.respondOk("sessions.retry")
        session.retryTurn()
        assertEquals(listOf("codex", "codex"), channel.retries().map { it.obj("switchAgent")?.str("agentId") })
        assertNull(session.state.value.pendingSwitchAgentId)
    }

    @Test
    fun `a user session's stopped turn can go straight to another agent`() = withSession { session, channel ->
        session.retryTurn(RetrySwitchAgent("codex"))
        val switch = channel.retries().single().obj("switchAgent")
        assertEquals("codex", switch?.str("agentId"))
        assertEquals(JsonNull, switch?.get("provider"))
        assertFalse(switch!!.containsKey("summarize"))
    }

    @Test
    fun `Bot work goes to another agent only where its computer allows it`() {
        withSession(SessionOrigin.BOT_WORK) { session, channel ->
            session.retryTurn(RetrySwitchAgent("codex"))
            assertTrue(channel.retries().isEmpty())
        }
        withSession(SessionOrigin.BOT_WORK, mayHandOver = true) { session, channel ->
            session.retryTurn(RetrySwitchAgent("codex"))
            assertEquals("codex", channel.retries().single().obj("switchAgent")?.str("agentId"))
        }
    }
}
