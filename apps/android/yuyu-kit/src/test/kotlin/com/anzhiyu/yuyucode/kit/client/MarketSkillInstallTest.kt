package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.SkillSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MarketSkillInstallTest {
    private fun patch(params: JsonObject) = params["patch"]!!.jsonObject["marketplace"]!!.jsonObject

    private fun FixtureChannel.acceptEdit() = handle("settings.update") { params ->
        val rows = patch(params)["skillsEdit"]!!.jsonObject["put"]!!.jsonArray
        buildJsonObject { put("marketplace", buildJsonObject { put("skills", rows) }) }
    }

    @Test
    fun `registers the returned id before reporting success for all agents`() = runTest {
        val channel = FixtureChannel().respondJson(
            "market.addSkill",
            """{"id":"github:returned","name":"Demo","source":"github","on":false,"agents":[]}""",
        ).respondJson("settings.get", """{"marketplace":{}}""").acceptEdit()
        val source = SkillSource.GitHub("https://example.org/demo")
        val (settings, installed) = MarketSkillInstall(HostClient(channel)).install(source) { true }
        assertEquals(listOf("market.addSkill", "settings.get", "settings.update"), channel.recorded.map { it.method })
        assertEquals(source.toJson(), channel.recorded.first().params["source"])
        val edit = patch(channel.recorded.last().params)["skillsEdit"]!!.jsonObject
        val row = edit["put"]!!.jsonArray.single().jsonObject
        assertEquals("github:returned", row.str("id"))
        assertEquals("all", row.str("agents"))
        assertEquals(true, row.bool("on"))
        assertEquals("github:returned", installed.id)
        assertEquals(installed, settings.skills.single())
    }

    @Test
    fun `reinstall uses the restricted host row even with an empty or stale page`() = runTest {
        for (cached in listOf("[]", """[{"id":"saved","name":"Demo","agents":"all","on":true}]""")) {
            val channel = FixtureChannel().respondJson("settings.get", """{"marketplace":{"skills":$cached}}""")
            val client = HostClient(channel)
            val page = client.marketplace()
            assertTrue(page.skills.none { !it.on || it.agents != MarketAgents.All })
            channel.clearRecorded()
            val projects = buildJsonObject {
                put("mode", "only")
                put("paths", JsonArray(listOf(JsonPrimitive("/work/project"))))
            }
            channel.respondJson("market.addSkill", """{"id":"saved","name":"Demo","source":"github"}""")
                .respondJson(
                    "settings.get",
                    """{"marketplace":{"skills":[
                        {"id":"saved","name":"Demo","source":"github","agents":["one"],"on":false,"projects":$projects}
                    ]}}""",
                )

            val (next, skill) = MarketSkillInstall(client).install(SkillSource.GitHub("https://example.org/demo")) { true }
            assertEquals(listOf("market.addSkill", "settings.get"), channel.recorded.map { it.method })
            assertEquals("saved", skill.id)
            assertEquals(false, skill.on)
            assertEquals(MarketAgents.Some(listOf("one")), skill.agents)
            assertEquals(projects, skill.rest["projects"])
            assertEquals(skill, next.skills.single())
        }
    }

    @Test
    fun `failed read keeps the local download and retries verification before saving`() = runTest {
        val channel = FixtureChannel()
            .respondJson("market.addSkill", """{"id":"local:returned","name":"Demo","source":"local"}""")
            .fail("settings.get", "offline")
            .acceptEdit()
        val form = MarketSkillInstall(HostClient(channel))
        suspend fun submit() = form.install(SkillSource.Local("/work/demo")) { true }
        assertTrue(runCatching { submit() }.exceptionOrNull() is SkillSaveFailed)
        assertEquals(listOf("market.addSkill", "settings.get"), channel.recorded.map { it.method })
        channel.respondJson("settings.get", """{"marketplace":{}}""")
        assertEquals("local:returned", submit().second.id)
        assertEquals(
            listOf("market.addSkill", "settings.get", "settings.get", "settings.update"),
            channel.recorded.map { it.method },
        )
    }

    @Test
    fun `a failed settings write is not success and retry reuses the local id`() = runTest {
        val channel = FixtureChannel()
            .respondJson("market.addSkill", """{"id":"local:returned","name":"Demo","source":"local"}""")
            .respondJson("settings.get", """{"marketplace":{}}""")
            .fail("settings.update", "forbidden")
        val form = MarketSkillInstall(HostClient(channel))
        suspend fun submit() = form.install(SkillSource.Local("/work/demo")) { true }
        assertTrue(runCatching { submit() }.isFailure)
        channel.acceptEdit()
        val (next, installed) = submit()
        assertEquals(
            listOf("market.addSkill", "settings.get", "settings.update", "settings.get", "settings.update"),
            channel.recorded.map { it.method },
        )
        assertEquals("local:returned", installed.id)
        assertEquals(installed, next.skills.single())
    }

    @Test
    fun `legacy fallback keeps unrelated skills from the latest host settings`() = runTest {
        val channel = FixtureChannel()
            .respondJson("market.addSkill", """{"id":"new","name":"New","source":"catalog"}""")
            .respondJson("settings.get", """{"marketplace":{"skills":[{"id":"other","name":"Other","future":true}]}}""")
            .handle("settings.update") { params ->
                val market = patch(params)
                if ("skillsEdit" in market) {
                    throw HostRpcException("invalid_params", """Unknown setting "marketplace.skillsEdit"""")
                }
                val rows = market["skills"]!!.jsonArray
                assertEquals(JsonPrimitive(true), rows.first().jsonObject["future"])
                buildJsonObject { put("marketplace", market) }
            }
        val form = MarketSkillInstall(HostClient(channel))
        val (settings, _) = form.install(SkillSource.Catalog("new")) { true }
        assertEquals(listOf("other", "new"), settings.skills.map { it.id })
        assertEquals(
            listOf("market.addSkill", "settings.get", "settings.update", "settings.get", "settings.update"),
            channel.recorded.map { it.method },
        )
    }

    @Test
    fun `changing accounts stops a pending install before the next write`() = runTest {
        val methods = listOf("market.addSkill", "settings.get", "settings.update", "settings.get")
        for (stopAt in 0..methods.size) {
            var calls = 0
            val channel = FixtureChannel()
                .handle("market.addSkill") {
                    calls++
                    buildJsonObject { put("id", "demo"); put("name", "Demo") }
                }
                .handle("settings.update") {
                    calls++
                    throw HostRpcException("invalid_params", "Unknown key marketplace.skillsEdit")
                }
                .handle("settings.get") {
                    calls++
                    buildJsonObject { put("marketplace", buildJsonObject { put("skills", JsonArray(emptyList())) }) }
                }
            val form = MarketSkillInstall(HostClient(channel))
            val attempt = runCatching { form.install(SkillSource.Catalog("demo")) { calls < stopAt } }
            assertTrue(attempt.exceptionOrNull() is CancellationException)
            assertEquals(methods.take(stopAt), channel.recorded.map { it.method })
        }
    }
}
