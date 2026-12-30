package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MarketServerInstallTest {
    private val server = MarketServer(
        id = "demo/github", name = "github", title = "GitHub", source = "registry",
        spec = McpSpec(buildJsonObject { put("command", "demo") }),
    )
    private val registered = """{"marketplace":{},"mcpKeyTargetVersions":{"demo/github":"v2"}}"""

    @Test
    fun `registers before sending only filled keys to the returned version`() = runTest {
        val channel = FixtureChannel().respondJson("settings.update", registered)
            .respondJson("marketplace.setKeys", "{}")
        val install = MarketServerInstall(HostClient(channel), server.id)
        assertEquals("github", install.nameFor(listOf(server)))
        assertEquals("github-2", install.nameFor(listOf(server.copy(id = "other"))))
        assertTrue(install.install(mapOf("A" to " sample ", "B" to "  "), {}) { server })
        assertEquals(listOf("settings.update", "marketplace.setKeys"), channel.recorded.map { it.method })
        val request = channel.recorded.last().params
        assertEquals("v2", request.str("expectedTargetVersion"))
        val patch = request["patch"]!!.jsonObject
        assertEquals(server.id, patch.str("serverId"))
        assertEquals(buildJsonObject { put("A", "sample") }, patch["values"])
    }

    @Test
    fun `omits the version on older hosts and skips empty keys`() = runTest {
        val channel = FixtureChannel().respondJson("settings.update", """{"marketplace":{}}""")
            .respondJson("marketplace.setKeys", "{}")
        val client = HostClient(channel)
        assertTrue(MarketServerInstall(client, server.id).install(mapOf("A" to " "), {}) { server })
        assertEquals(listOf("settings.update"), channel.recorded.map { it.method })
        assertTrue(MarketServerInstall(client, server.id).install(mapOf("A" to "sample"), {}) { server })
        assertEquals("marketplace.setKeys", channel.recorded.last().method)
        assertFalse("expectedTargetVersion" in channel.recorded.last().params)
    }

    @Test
    fun `failed registration never sends keys`() = runTest {
        val channel = FixtureChannel().fail("settings.update", "forbidden")
        val install = MarketServerInstall(HostClient(channel), server.id)
        val failed = runCatching { install.install(mapOf("A" to "sample"), {}) { server } }
        assertTrue(failed.exceptionOrNull() is HostRpcException)
        assertEquals(listOf("settings.update"), channel.recorded.map { it.method })
    }

    @Test
    fun `closing after registration cancels the key write`() = runTest {
        val channel = FixtureChannel().respondJson("settings.update", registered)
        val install = MarketServerInstall(HostClient(channel), server.id)
        var current = true
        val failed = runCatching {
            install.install(mapOf("A" to "sample"), { current = false }, { current }) { server }
        }
        assertTrue(failed.exceptionOrNull() is CancellationException)
        assertEquals(listOf("settings.update"), channel.recorded.map { it.method })
    }

    @Test
    fun `a bundle retries only keys using the original registration and fresh input`() = runTest {
        val channel = FixtureChannel()
            .respondJson("market.bundleCommit", """{"id":"demo/github","title":"GitHub","publisher":"Demo","spec":{"command":"demo"}}""")
            .respondJson("settings.update", registered)
            .fail("marketplace.setKeys", "forbidden")
        val client = HostClient(channel)
        val install = MarketServerInstall(client, server.id)
        var updates = 0
        suspend fun submit(input: String) = install.install(mapOf("A" to input), { updates++ }) {
            val committed = client.bundleCommit("once", emptyMap())
            server.copy(spec = committed.spec)
        }
        assertFalse(submit("first"))
        assertEquals(1, updates)
        channel.respondJson("marketplace.setKeys", "{}")
        assertTrue(submit("second"))
        assertEquals(1, updates)
        assertEquals(
            listOf("market.bundleCommit", "settings.update", "marketplace.setKeys", "marketplace.setKeys"),
            channel.recorded.map { it.method },
        )
        val last = channel.recorded.last().params
        assertEquals("v2", last.str("expectedTargetVersion"))
        assertEquals("second", last["patch"]!!.jsonObject["values"]!!.jsonObject.str("A"))
    }

    @Test
    fun `closing during settings update refreshes only the original page and never sends keys`() = runTest {
        for (action in listOf("dismiss", "lock", "switch account")) {
            val started = CompletableDeferred<Unit>()
            val reply = CompletableDeferred<Unit>()
            val channel = FixtureChannel().handle("settings.update") {
                started.complete(Unit)
                reply.await()
                buildJsonObject { put("marketplace", buildJsonObject {}) }
            }
            var sameAccount = true
            var locked = false
            val form = MarketServerInstall(HostClient(channel), server.id, this) { sameAccount }
            var updates = 0
            var notices = 0
            val sheet = launch {
                form.install(
                    mapOf("A" to "sample"), { updates++ },
                    isCurrent = { !locked }, onKeysNeeded = { notices++ },
                ) { server }
            }
            started.await()
            when (action) {
                "dismiss" -> sheet.cancel()
                "lock" -> locked = true
                "switch account" -> sameAccount = false
            }
            reply.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(if (sameAccount) 1 else 0, updates)
            assertEquals(updates, notices)
            assertEquals(listOf("settings.update"), channel.recorded.map { it.method })
        }
    }

    @Test
    fun `lost registration reply is checked once without resuming key submission`() = runTest {
        val channel = FixtureChannel().fail("settings.update", "timeout").respondJson(
            "settings.get",
            """{"marketplace":{"mcp":[{"id":"demo/github","name":"github","title":"GitHub","source":"registry","spec":{"command":"demo"},"agents":["one"]}]}}""",
        )
        val form = MarketServerInstall(HostClient(channel), server.id, this)
        var updates = 0
        assertFalse(form.install(mapOf("A" to "sample"), { updates++ }) { server })
        assertEquals(MarketAgents.Some(listOf("one")), form.registeredAgents)
        assertEquals(1, updates)
        assertEquals(listOf("settings.update", "settings.get"), channel.recorded.map { it.method })
    }
}
