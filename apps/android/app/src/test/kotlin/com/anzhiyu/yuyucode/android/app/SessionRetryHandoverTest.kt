package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient.RetrySwitchAgent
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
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

    private fun channel(origin: SessionOrigin): FixtureChannel {
        val view = SessionView(
            id = "s", agentId = "claude-code", projectPath = "/work", status = SessionStatus.READY, origin = origin,
        )
        val snapshot = buildJsonObject {
            put("session", YuyuJson.encodeToJsonElement(view))
            put("entries", buildJsonArray {})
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
        block: suspend (SessionModel, FixtureChannel) -> Unit,
    ) = runBlocking {
        val channel = channel(origin)
        val host = HostModel(
            knownHost = KnownHost(name = "Mac", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            host.refreshAgentOptions()
            host.holdPrepared(
                SessionSummary(
                    id = "s", agentId = "claude-code", projectPath = "/work", status = SessionStatus.READY,
                    origin = origin, canRetryBotWorkWithAgent = mayHandOver,
                ),
                key = "test",
            )
            val session = host.sessionModel("s")
            session.open()
            block(session, channel)
        } finally {
            host.stop()
        }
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
