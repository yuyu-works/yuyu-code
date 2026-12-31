package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import java.io.File
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RoutineRunAgentTest {
    private fun loadSamples(): JsonObject {
        val text = RoutineRunAgentTest::class.java.getResourceAsStream("/routine-agent-samples.json")
            ?.bufferedReader()
            ?.use { it.readText() }
            ?: listOf(
                File("../../src/shared/yuyu/routine-agent-samples.json"),
                File("../../../src/shared/yuyu/routine-agent-samples.json"),
            ).firstOrNull { it.isFile }?.readText()
            ?: error("routine-agent-samples.json fixture not found")
        return YuyuJson.parseToJsonElement(text).jsonObject
    }

    private fun optStr(obj: JsonObject, key: String): String? {
        val el = obj[key] ?: return null
        if (el is JsonNull) return null
        return el.jsonPrimitive.content
    }

    @Test
    fun `shared routine agent samples match host rules`() {
        val fixture = loadSamples()
        val defaultKnown = YuyuJson.decodeFromJsonElement<List<AgentOptions>>(fixture.getValue("agentOptions"))
        val cases = fixture.getValue("cases").jsonArray
        assertEquals(20, cases.size)

        for (raw in cases) {
            val item = raw.jsonObject
            val name = item.getValue("name").jsonPrimitive.content
            val bot = item.getValue("bot").jsonObject
            val routine = item.getValue("routine").jsonObject
            val expected = item.getValue("run").jsonObject

            val botAgentId = bot.getValue("agentId").jsonPrimitive.content
            val botModel = optStr(bot, "model")
            val botEffort = optStr(bot, "effort")

            val routineAgentId = routine.getValue("agentId").jsonPrimitive.content
            val routineOptions = YuyuJson.decodeFromJsonElement<List<RoutineOption>>(routine.getValue("options"))
            val inheritBotAgent = routine["inheritBotAgent"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.boolean

            val knownList = item["agentOptions"]?.let { YuyuJson.decodeFromJsonElement<List<AgentOptions>>(it) }
                ?: defaultKnown
            val targetAgent = if (inheritBotAgent == true) botAgentId else routineAgentId
            val known = knownList.firstOrNull { it.agentId == targetAgent }

            val actual = routineRunAgent(
                botAgentId = botAgentId,
                botModel = botModel,
                botEffort = botEffort,
                routineAgentId = routineAgentId,
                routineOptions = routineOptions,
                inheritBotAgent = inheritBotAgent,
                agentOptions = known,
            )

            assertEquals(expected.getValue("agentId").jsonPrimitive.content, actual.agentId, "agentId: $name")
            assertEquals(expected.getValue("followsBot").jsonPrimitive.boolean, actual.followsBot, "followsBot: $name")
            assertEquals(actual.options.map { it.id }.toSet().size, actual.options.size, "duplicate option id: $name")
            val actualOptions = buildJsonObject {
                for (opt in actual.options) put(opt.id, opt.value.toJsonElement())
            }
            assertEquals(expected.getValue("options").jsonObject, actualOptions, "options: $name")
        }
    }

    @Test
    fun `runAgentId follows Bot only when inherited and loaded`() {
        val bot = BotView(id = "b1", name = "Bot", handle = "bot", agentId = "claude-code")
        val trigger = RoutineTrigger(schedule = Schedule.STANDARD)
        val following = Routine(
            id = "r1",
            name = "Daily",
            prompt = "Check",
            agentId = "codex",
            botId = "b1",
            inheritBotAgent = true,
            trigger = trigger,
        )
        assertEquals("claude-code", following.runAgentId(bot))
        assertEquals("codex", following.runAgentId(null))

        val fixedFalse = following.copy(inheritBotAgent = false)
        assertEquals("codex", fixedFalse.runAgentId(bot))

        val fixedMissing = following.copy(inheritBotAgent = null)
        assertEquals("codex", fixedMissing.runAgentId(bot))
    }
}
