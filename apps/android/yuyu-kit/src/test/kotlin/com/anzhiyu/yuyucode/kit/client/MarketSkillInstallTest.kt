package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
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
        ).acceptEdit()
        val source = SkillSource.GitHub("https://example.org/demo")
        val (settings, installed) = MarketSkillInstall(HostClient(channel)).install(source, MarketSettings()) { true }
        assertEquals(listOf("market.addSkill", "settings.update"), channel.recorded.map { it.method })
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
    fun `reinstall keeps the saved switch and agent scope for the returned id`() = runTest {
        val old = MarketSkill("saved", "Demo", source = "catalog", agents = MarketAgents.Some(listOf("one")), on = false)
        val channel = FixtureChannel()
            .respondJson("market.addSkill", """{"id":"saved","name":"Updated","source":"catalog"}""")
            .acceptEdit()
        val settings = MarketSettings(skills = listOf(old))
        val (next, skill) = MarketSkillInstall(HostClient(channel)).install(SkillSource.Catalog(old.id), settings) { true }
        assertEquals(old.copy(name = "Updated"), next.skills.single())
        assertEquals(next.skills.single(), skill)
    }

    @Test
    fun `a failed settings write is not success and retry reuses the local id`() = runTest {
        val channel = FixtureChannel()
            .respondJson("market.addSkill", """{"id":"local:returned","name":"Demo","source":"local"}""")
            .fail("settings.update", "forbidden")
        val form = MarketSkillInstall(HostClient(channel))
        suspend fun submit() = form.install(SkillSource.Local("/work/demo"), MarketSettings()) { true }
        assertTrue(runCatching { submit() }.isFailure)
        channel.acceptEdit()
        val (next, installed) = submit()
        assertEquals(listOf("market.addSkill", "settings.update", "settings.update"), channel.recorded.map { it.method })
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
        val (settings, _) = form.install(SkillSource.Catalog("new"), MarketSettings()) { true }
        assertEquals(listOf("other", "new"), settings.skills.map { it.id })
        assertEquals(
            listOf("market.addSkill", "settings.update", "settings.get", "settings.update"),
            channel.recorded.map { it.method },
        )
    }

    @Test
    fun `changing accounts stops a pending install before the next write`() = runTest {
        for (stopAt in listOf("before", "market.addSkill", "settings.get")) {
            var current = stopAt != "before"
            val channel = FixtureChannel()
                .handle("market.addSkill") {
                    if (stopAt == "market.addSkill") current = false
                    buildJsonObject { put("id", "demo"); put("name", "Demo") }
                }
                .fail("settings.update", "invalid_params", "Unknown key marketplace.skillsEdit")
                .handle("settings.get") {
                    current = false
                    buildJsonObject { put("marketplace", buildJsonObject { put("skills", JsonArray(emptyList())) }) }
                }
            val form = MarketSkillInstall(HostClient(channel))
            val attempt = runCatching { form.install(SkillSource.Catalog("demo"), MarketSettings()) { current } }
            assertTrue(attempt.exceptionOrNull() is CancellationException)
            val methods = listOf("market.addSkill", "settings.update", "settings.get")
            assertEquals(methods.take(methods.indexOf(stopAt) + 1), channel.recorded.map { it.method })
        }
    }
}
