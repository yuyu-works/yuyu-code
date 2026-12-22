package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.bots
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class BotOrderTest {

    @Test
    fun `HostCache follows the order the host keeps`() = runTest {
        val channel = FixtureChannel()
        val client = HostClient(channel)
        val cache = HostCache()

        // Unset and from before the host kept one are apart.
        channel.respondJson("bots.list", """{"bots":[],"requests":[]}""")
        cache.loadBots(client.bots())
        assertNull(cache.botOrder)
        channel.respondJson("bots.list", """{"bots":[],"requests":[],"order":[]}""")
        cache.loadBots(client.bots())
        assertEquals(emptyList<String>(), cache.botOrder)
        channel.respondJson("bots.list", """{"bots":[],"requests":[],"order":["bot-b","bot-a"]}""")
        cache.loadBots(client.bots())
        assertEquals(listOf("bot-b", "bot-a"), cache.botOrder)

        val event = """{"type":"bot.orderChanged","order":["bot-a","bot-b"]}"""
        cache.apply(HostEventMessage.fromJson(YuyuJson.parseToJsonElement(event)))
        assertEquals(listOf("bot-a", "bot-b"), cache.botOrder)
        assertNull(HostEventMessage.fromJsonOrNull(YuyuJson.parseToJsonElement("""{"type":"bot.orderChanged"}""")))

        val saved = YuyuJson.encodeToString(CachedLists.serializer(), cache.cached(savedAtMillis = 1_000))
        val restored = HostCache()
        restored.loadCached(YuyuJson.decodeFromString(CachedLists.serializer(), saved))
        assertEquals(listOf("bot-a", "bot-b"), restored.botOrder)
    }
}
