package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.botSpend
import com.anzhiyu.yuyucode.kit.client.createBot
import com.anzhiyu.yuyucode.kit.client.updateBot
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.BOT_WORK_SPEND_FEATURE
import com.anzhiyu.yuyucode.kit.remote.Welcome
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotWorkSpendProtocolTest {

    private suspend fun assertUnsupported(block: suspend () -> Unit) {
        val error = try {
            block()
            null
        } catch (e: HostRpcException) {
            e
        }
        assertNotNull(error)
        assertEquals("unsupported", error!!.code)
    }

    @Test
    fun `welcome parses bot-work-spend feature presence`() {
        assertEquals("bot-work-spend", BOT_WORK_SPEND_FEATURE)
        val modern = Welcome.fromJson(
            YuyuJson.parseToJsonElement(
                """
                {
                  "type": "welcome",
                  "protocol": 4,
                  "host": { "id": "h1", "name": "Studio", "platform": "darwin", "version": "0.2.21" },
                  "device": { "id": "d1", "name": "Pixel" },
                  "features": ["image-refs", "bot-work-spend"],
                  "terminal": false
                }
                """.trimIndent(),
            ),
        )
        val legacy = Welcome.fromJson(
            YuyuJson.parseToJsonElement(
                """
                {
                  "type": "welcome",
                  "protocol": 4,
                  "host": { "id": "h1", "name": "Studio", "platform": "darwin", "version": "0.2.20" },
                  "device": { "id": "d1", "name": "Pixel" },
                  "features": ["image-refs"],
                  "terminal": false
                }
                """.trimIndent(),
            ),
        )

        assertNotNull(modern)
        assertNotNull(legacy)
        assertTrue(BOT_WORK_SPEND_FEATURE in modern!!.features)
        assertFalse(BOT_WORK_SPEND_FEATURE in legacy!!.features)
    }

    @Test
    fun `BotView decodes omitted, null, and explicit work models`() {
        val defaultBot = ModelJson.decodeFromJsonElement<BotView>(
            YuyuJson.parseToJsonElement("""{"id":"b1","name":"Ops","agentId":"claude-code"}"""),
        )
        assertNull(defaultBot.work)

        val nullWorkBot = ModelJson.decodeFromJsonElement<BotView>(
            YuyuJson.parseToJsonElement("""{"id":"b1","name":"Ops","agentId":"claude-code","work":null}"""),
        )
        assertNull(nullWorkBot.work)

        val customWorkBot = ModelJson.decodeFromJsonElement<BotView>(
            YuyuJson.parseToJsonElement(
                """
                {
                  "id": "b1",
                  "name": "Ops",
                  "agentId": "claude-code",
                  "work": { "agentId": "codex", "model": "gpt-5-mini", "effort": "low" }
                }
                """.trimIndent(),
            ),
        )
        assertEquals(BotWorkModel("codex", "gpt-5-mini", "low"), customWorkBot.work)

        val defaultModelWorkBot = ModelJson.decodeFromJsonElement<BotView>(
            YuyuJson.parseToJsonElement(
                """
                {
                  "id": "b1",
                  "name": "Ops",
                  "agentId": "claude-code",
                  "work": { "agentId": "codex", "model": null, "effort": null }
                }
                """.trimIndent(),
            ),
        )
        assertEquals(BotWorkModel("codex", null, null), defaultModelWorkBot.work)
    }

    @Test
    fun `BotChanges and BotDraft distinguish unchanged, set, and reset work payloads`() {
        val unchanged = BotChanges(name = "Renamed").toJsonObject()
        assertFalse("work" in unchanged)

        val setWork = BotChanges(
            work = BotWorkModel(agentId = "claude-code", model = "claude-haiku-4-5", effort = null),
        ).toJsonObject()
        val workObj = setWork["work"] as JsonObject
        assertEquals(setOf("agentId", "model", "effort"), workObj.keys)
        assertEquals(JsonPrimitive("claude-code"), workObj["agentId"])
        assertEquals(JsonPrimitive("claude-haiku-4-5"), workObj["model"])
        assertEquals(JsonNull, workObj["effort"])

        val resetWork = BotChanges(clearWork = true).toJsonObject()
        assertTrue("work" in resetWork)
        assertEquals(JsonNull, resetWork["work"])

        val draftWithoutWork = BotDraft(name = "Ops").toJsonObject()
        assertFalse("work" in draftWithoutWork)

        val draftWithWork = BotDraft(
            name = "Ops",
            work = BotWorkModel(agentId = "codex", model = "gpt-5", effort = "medium"),
        ).toJsonObject()
        val draftWorkObj = draftWithWork["work"] as JsonObject
        assertEquals(setOf("agentId", "model", "effort"), draftWorkObj.keys)
        assertEquals(JsonPrimitive("codex"), draftWorkObj["agentId"])
        assertEquals(JsonPrimitive("gpt-5"), draftWorkObj["model"])
        assertEquals(JsonPrimitive("medium"), draftWorkObj["effort"])
    }

    @Test
    fun `HostClient gates Bot work updates and bots spend on bot-work-spend feature`() = runTest {
        val legacyChannel = FixtureChannel(features = setOf("image-refs"))
            .respondJson("bots.update", """{"id":"b1","name":"Ops","agentId":"claude-code"}""")
        val legacyClient = HostClient(legacyChannel)

        // Ordinary updates continue to work on older hosts without sending a work key.
        legacyClient.updateBot("b1", BotChanges(name = "Ops"))
        assertEquals(1, legacyChannel.recorded.size)
        val plainChanges = legacyChannel.lastRequest!!.params["changes"] as JsonObject
        assertFalse("work" in plainChanges)
        legacyChannel.clearRecorded()

        // Setting or clearing work on a legacy host is refused before touching the wire.
        assertUnsupported {
            legacyClient.updateBot("b1", BotChanges(work = BotWorkModel("codex", null, null)))
        }
        assertUnsupported {
            legacyClient.updateBot("b1", BotChanges(clearWork = true))
        }
        assertUnsupported {
            legacyClient.createBot(BotDraft(name = "Ops", work = BotWorkModel("codex", null, null)))
        }

        // bots.spend never hits the wire without the feature.
        assertNull(legacyClient.botSpend("b1", from = 1_000L, to = 86_401_000L))
        assertTrue(legacyChannel.recorded.isEmpty())

        // Modern host sends full work object, null reset, and bots.spend.
        val modernChannel = FixtureChannel(features = setOf(BOT_WORK_SPEND_FEATURE))
            .respondJson(
                "bots.update",
                """{"id":"b1","name":"Ops","agentId":"claude-code","work":{"agentId":"codex","model":"gpt-5-mini","effort":null}}""",
            )
            .respondJson(
                "bots.spend",
                """
                {
                  "chat": { "costs": { "USD": 8.1 }, "tokens": 120000, "unpricedTokens": 0 },
                  "work": { "costs": { "USD": 4.2, "CNY": 6.5 }, "tokens": 90000, "unpricedTokens": 15000 },
                  "missingHosts": ["Mac Mini"]
                }
                """.trimIndent(),
            )
        val modernClient = HostClient(modernChannel)

        val updated = modernClient.updateBot(
            "b1",
            BotChanges(work = BotWorkModel("codex", "gpt-5-mini", null)),
        )
        assertEquals(BotWorkModel("codex", "gpt-5-mini", null), updated.work)
        val sentSet = modernChannel.lastRequest!!.params["changes"] as JsonObject
        assertEquals(
            JsonObject(
                mapOf(
                    "agentId" to JsonPrimitive("codex"),
                    "model" to JsonPrimitive("gpt-5-mini"),
                    "effort" to JsonNull,
                ),
            ),
            sentSet["work"],
        )

        modernClient.updateBot("b1", BotChanges(clearWork = true))
        val sentReset = modernChannel.lastRequest!!.params["changes"] as JsonObject
        assertEquals(JsonNull, sentReset["work"])

        val spend = modernClient.botSpend("b1", from = 1_700_000_000_000L, to = 1_700_086_400_000L)
        assertNotNull(spend)
        assertEquals("bots.spend", modernChannel.lastRequest!!.method)
        assertEquals(JsonPrimitive("b1"), modernChannel.lastRequest!!.params["botId"])
        assertEquals(JsonPrimitive(1_700_000_000_000L), modernChannel.lastRequest!!.params["from"])
        assertEquals(JsonPrimitive(1_700_086_400_000L), modernChannel.lastRequest!!.params["to"])
        assertEquals(mapOf("USD" to 8.1), spend!!.chat.costs)
        assertEquals(120_000L, spend.chat.tokens)
        assertEquals(mapOf("USD" to 4.2, "CNY" to 6.5), spend.work.costs)
        assertEquals(15_000L, spend.work.unpricedTokens)
        assertEquals(listOf("Mac Mini"), spend.missingHosts)
        assertEquals(12.3, spend.total.normalizedCosts()["USD"]!!, 0.0001)
        assertEquals(6.5, spend.total.normalizedCosts()["CNY"]!!, 0.0001)
        assertEquals(210_000L, spend.total.tokens)
        assertEquals(15_000L, spend.total.unpricedTokens)
    }

    @Test
    fun `botSpend degrades to null on method_not_found and models empty vs unpriced vs missingHosts`() = runTest {
        val unavailable = FixtureChannel(features = setOf(BOT_WORK_SPEND_FEATURE))
            .fail("bots.spend", "method_not_found", "Unknown method")
        assertNull(HostClient(unavailable).botSpend("b1", from = 0L, to = 86_400_000L))

        val empty = BotSpend()
        assertFalse(empty.hasAnythingToShow)

        val unpricedOnly = BotSpend(
            chat = SessionSpend(costs = mapOf("USD" to 0.0), tokens = 50_000L, unpricedTokens = 50_000L),
        )
        assertTrue(unpricedOnly.hasAnythingToShow)
        assertTrue(unpricedOnly.chat.normalizedCosts().isEmpty())

        val missingOnly = BotSpend(missingHosts = listOf("Build Mac", " ", "Build Mac"))
        assertTrue(missingOnly.hasAnythingToShow)
        assertEquals(listOf("Build Mac"), missingOnly.cleanMissingHosts)
    }
}
