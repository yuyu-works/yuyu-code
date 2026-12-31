package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.toolsAgents
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class AgentToolsTest {
    private val disabled = """{"mcp":{"kettu":{"off":["one","other","unlisted"]}}}"""

    @Test
    fun oneSwitchKeepsOtherAgentsAndOnlyUpdatesTheServerList() = runTest {
        val channel = FixtureChannel().respondJson("settings.get", disabled)
            .respondJson("settings.update", """{"mcp":{"kettu":{"off":["other","unlisted"]}}}""")
        val result = HostClient(channel).setAgentTools("one", true) { true }
        assertEquals(listOf("other", "unlisted"), result.mcp.kettu.off)
        assertEquals(
            Json.parseToJsonElement("""{"patch":{"mcp":{"kettu":{"off":["other","unlisted"]}}}}"""),
            channel.recorded.last().params,
        )
    }

    @Test
    fun doNotWriteAnUnknownListOrContinueOnAReplacementConnection() = runTest {
        for (current in listOf(true, false)) {
            val channel = FixtureChannel().respondJson("settings.get", if (current) "{}" else disabled)
            val change = runCatching { HostClient(channel).setAgentTools("one", true) { current } }
            assertTrue(change.isFailure)
            assertFalse(channel.recorded.any { it.method == "settings.update" })
        }
    }

    @Test
    fun ignoresUnavailableAgentsAndKeepsHarnessesTogether() {
        val first = AgentStatus("one", "One", "ready", harnessId = "a")
        val second = first.copy(id = "two", harnessId = "b")
        val third = first.copy(id = "three")
        assertEquals(listOf(first, third, second), listOf(
            first, second, first.copy(id = "gone", uninstalled = true), third,
            second.copy(id = "unused", registered = false),
        ).toolsAgents())
    }
}
