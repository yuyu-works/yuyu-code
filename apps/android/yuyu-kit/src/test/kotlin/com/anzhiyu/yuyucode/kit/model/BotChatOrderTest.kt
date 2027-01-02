package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class BotChatOrderTest {
    @Serializable
    private data class Chat(
        val id: String,
        val createdAt: Double,
        val at: Double,
    )

    @Serializable
    private data class OrderCase(
        val name: String,
        val chats: List<Chat>,
        val main: String? = null,
        val order: BotChatOrder? = null,
        val want: List<String>,
    )

    @Serializable
    private data class MoveCase(
        val name: String,
        val listed: List<Chat>,
        val id: String,
        val target: String,
        val before: BotChatOrder? = null,
        val want: BotChatOrder? = null,
    )

    @Serializable
    private data class Fixture(
        val order: List<OrderCase>,
        val move: List<MoveCase>,
    )

    private fun fixture(): Fixture {
        val data = checkNotNull(javaClass.getResource("/bot-chat-order-cases.json")).readText()
        return Json.decodeFromString(data)
    }

    @TestFactory
    fun orderCases(): List<DynamicTest> {
        val cases = fixture().order
        assertEquals(8, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest("order: ${case.name}") {
                val actual = orderBotChats(
                    chats = case.chats,
                    mainId = case.main,
                    order = case.order,
                    idOf = { it.id },
                    createdAtOf = { it.createdAt },
                    activityAtOf = { it.at },
                ).map { it.id }
                assertEquals(case.want, actual)
            }
        }
    }

    @TestFactory
    fun moveCases(): List<DynamicTest> {
        val cases = fixture().move
        assertEquals(5, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest("move: ${case.name}") {
                val actual = moveBotChat(
                    listed = case.listed,
                    id = case.id,
                    target = case.target,
                    before = case.before,
                    idOf = { it.id },
                    createdAtOf = { it.createdAt },
                )
                assertEquals(case.want, actual)
            }
        }
    }

    @Test
    fun parseAndPruneBotChatLists() {
        val raw = Json.parseToJsonElement(
            """{"all":{"h1/b1":true,"h1/b2":false},"order":{"h1/b1":{"ids":["main","a"],"newest":12},"h2/b1":{"ids":["main",42,"b"],"newest":"bad"}}}""",
        ) as JsonObject
        val parsed = parseBotChatLists(raw)
        assertEquals(mapOf("h1/b1" to true), parsed.all)
        assertEquals(
            mapOf(
                "h1/b1" to BotChatOrder(listOf("main", "a"), 12.0),
                "h2/b1" to BotChatOrder(listOf("main", "b"), 0.0),
            ),
            parsed.order,
        )
        assertSame(parsed, pruneBotChatLists(parsed) { it.startsWith("h9/") })
        val pruned = pruneBotChatLists(parsed) { it.startsWith("h1/") }
        assertEquals(emptyMap<String, Boolean>(), pruned.all)
        assertEquals(setOf("h2/b1"), pruned.order.keys)
    }
}
