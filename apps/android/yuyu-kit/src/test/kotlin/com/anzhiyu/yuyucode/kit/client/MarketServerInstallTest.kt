package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BundleInput
import com.anzhiyu.yuyucode.kit.model.BundlePlan
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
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
    fun `a reopened local server needs all required inputs on this computer`() {
        val local = server.copy(id = "local-mcpb:echo", source = "manual", spec = McpSpec(
            kotlinx.serialization.json.Json.parseToJsonElement("""{"type":"stdio","env":[
                {"name":"KEY","input":true,"required":true},{"name":"EXTRA","input":true,"required":false}
            ]}"""),
        ))
        assertEquals(null, local.missingRequiredInputs(null))
        assertEquals(true, local.missingRequiredInputs(emptyMap()))
        assertEquals(true, local.missingRequiredInputs(mapOf("elsewhere" to listOf("KEY"))))
        assertEquals(false, local.missingRequiredInputs(mapOf(local.id to listOf("KEY"))))
        assertEquals(false, server.missingRequiredInputs(null))
    }

    @Test
    fun `old computers never stage local bundles and marketplace preparation still works`() = runTest {
        val channel = FixtureChannel()
            .respondJson("market.bundlePrepareLocal", """{"name":"Echo","token":"local"}""")
            .respondJson("market.bundlePrepare", """{"name":"Echo","token":"market"}""")
        val client = HostClient(channel)
        for (patch in 14..19) {
            assertEquals(null, client.bundlePrepareLocal("/echo.mcpb", "0.2.$patch"))
        }
        assertTrue(channel.recorded.isEmpty())
        assertEquals("market", client.bundlePrepare("abcdefghij").token)
        assertEquals("local", client.bundlePrepareLocal("/echo.mcpb", "0.2.20")?.token)
        assertEquals(null, client.bundlePrepareLocal("/echo.mcpb", "0.2.18"))
        assertEquals(listOf("market.bundlePrepare", "market.bundlePrepareLocal"), channel.recorded.map { it.method })
    }

    @Test
    fun `untouched required switches submit false in both arguments and environment`() = runTest {
        val plan = BundlePlan(token = "once", name = "Echo", inputs = listOf(
            BundleInput("flag", "Flag", type = "boolean", required = true, args = true),
            BundleInput("env", "Env", type = "boolean", required = true, env = "ENABLED"),
            BundleInput("on", "On", type = "boolean", required = true, default = "true", args = true),
            BundleInput("off", "Off", type = "boolean", required = true, default = "false", args = true),
            BundleInput("prev", "Prev", type = "boolean", required = true, default = "false", args = true),
        ), previous = mapOf("prev" to "true"))
        val channel = FixtureChannel()
            .respondJson("market.bundleCommit", """{"id":"kettu:abcdefghij","title":"Echo","publisher":"Demo",
                "version":"1","spec":{"type":"stdio","command":"node","env":[{"name":"ENABLED","input":true,"required":true}]}}""")
            .respondJson("settings.update", registered)
            .respondJson("marketplace.setKeys", "{}")
        val install = MarketBundleInstall(HostClient(channel), plan)
        assertTrue(install.install(plan.initialValues(), emptyList(), {}))
        val args = channel.recorded.first().params["values"]!!.jsonObject
        assertEquals("false", args.str("flag"))
        assertEquals("true", args.str("on"))
        assertEquals("false", args.str("off"))
        assertEquals("true", args.str("prev"))
        val env = channel.recorded.last().params["patch"]!!.jsonObject["values"]!!.jsonObject
        assertEquals("false", env.str("ENABLED"))
        val text = plan.copy(inputs = listOf(BundleInput("text", "Text", type = "string", required = true)))
        assertEquals("", text.initialValues()["text"])
    }

    @Test
    fun `same local bundle metadata does not rewrite settings or lose the key target`() = runTest {
        val id = "local-mcpb:echo-1234abcd"
        val channel = FixtureChannel()
            .respondJson("market.bundleCommit", """{"id":"$id","title":"New","publisher":"Demo","version":"2","spec":{"command":"new"}}""")
            .respondJson("settings.get", """{"marketplace":{"mcp":[{
                "id":"$id","title":"New","name":"private","source":"manual","spec":{"command":"new"},
                "version":"2","on":false,"agents":[]
            }]},"mcpKeyTargetVersions":{"$id":"same"}}""")
        val install = MarketBundleInstall(HostClient(channel), BundlePlan(token = "once", name = "New"))
        var latest: MarketServer? = null
        assertTrue(install.install(emptyMap(), emptyList(), { latest = it.mcp.single() }))
        assertEquals(false, latest?.on)
        assertEquals(listOf("market.bundleCommit", "settings.get"), channel.recorded.map { it.method })
    }

    @Test
    fun `local reinstall reads the latest access settings before writing`() = runTest {
        val id = "local-mcpb:echo-1234abcd"
        val channel = FixtureChannel()
            .respondJson("market.bundleCommit", """{"id":"$id","title":"New","publisher":"Demo","version":"2","spec":{"command":"new"}}""")
            .respondJson("settings.get", """{"marketplace":{"mcp":[{
                "id":"$id","title":"Old","name":"private","source":"manual","spec":{"command":"old"},
                "version":"1","on":false,"terminal":false,"agents":["codex"],"toolsOff":["erase"],
                "projects":{"mode":"only","paths":["/mine"]},"run":{"idleMinutes":42}
            }]}}""")
            .respondJson("settings.update", """{"marketplace":{}}""")
        val install = MarketBundleInstall(HostClient(channel), BundlePlan(token = "once", name = "New"))
        assertTrue(install.install(emptyMap(), emptyList(), {}))
        val edit = channel.recorded.last().params["patch"]!!.jsonObject["marketplace"]!!.jsonObject
        val added = edit["mcpEdit"]!!.jsonObject["put"]!!.jsonArray.single().jsonObject
        assertEquals("registry", added.str("source"))
        assertEquals("private", added.str("name"))
        assertEquals("New", added.str("title"))
        assertEquals("new", added["spec"]!!.jsonObject.str("command"))
        assertEquals("false", added["on"].toString())
        assertEquals("false", added["terminal"].toString())
        assertEquals("""["codex"]""", added["agents"].toString())
        assertEquals("""["erase"]""", added["toolsOff"].toString())
        assertEquals("only", added["projects"]!!.jsonObject.str("mode"))
        assertEquals("42", added["run"]!!.jsonObject["idleMinutes"].toString())
    }

    @Test
    fun `bundle registration retries use the committed id and save only environment values afterwards`() = runTest {
        for ((id, source) in listOf("local-mcpb:echo-1234abcd" to "manual", "kettu:abcdefghij" to "kettu")) {
            val plan = BundlePlan(
                token = "once", name = "Echo", version = "1.0.0",
                inputs = listOf(
                    BundleInput("room", "Room", type = "string", args = true),
                    BundleInput("key", "Key", type = "string", secret = true, env = "ECHO_KEY"),
                ),
            )
            val channel = FixtureChannel().respondJson(
                "market.bundleCommit",
                """{"id":"$id","title":"Echo","version":"1.0.0","publisher":"Demo","spec":{"type":"stdio","command":"node","args":["echo.js"],"env":[]}}""",
            ).fail("settings.update", "invalid_params", "must be manual: and a UUID")
            channel.respondJson("settings.get", """{"marketplace":{"mcp":[]}}""")
            val install = MarketBundleInstall(HostClient(channel), plan)
            var installed: List<MarketServer> = emptyList()
            suspend fun submit() = install.install(
                mapOf("room" to " home ", "key" to "sample"), installed, { installed = it.mcp },
            )
            val failure = runCatching { submit() }.exceptionOrNull()
            assertTrue(failure is HostRpcException)
            assertEquals(source == "manual", install.needsHostUpdate(requireNotNull(failure)))
            assertTrue(installed.isEmpty())
            val reads = if (source == "manual") listOf("settings.get") else emptyList()
            assertEquals(listOf("market.bundleCommit") + reads + "settings.update", channel.recorded.map { it.method })
            assertEquals(buildJsonObject { put("room", "home") }, channel.recorded.first().params["values"])
            val patch = channel.recorded.last().params["patch"]!!.jsonObject["marketplace"]!!.jsonObject
            val added = patch["mcpEdit"]!!.jsonObject["put"]!!.jsonArray.single().jsonObject
            assertEquals(id, added.str("id"))
            assertEquals(if (source == "manual") "registry" else source, added.str("source"))
            assertFalse(added.toString().contains("sample"))
            val saved = buildJsonObject {
                for ((key, value) in added) put(key, value)
                put("source", source)
            }
            channel.respondJson(
                "settings.update",
                """{"marketplace":{"mcp":[$saved]},"mcpKeyTargetVersions":{"$id":"v2"}}""",
            ).respondJson("marketplace.setKeys", "{}")
            assertTrue(submit())
            assertEquals(id, installed.single().id)
            assertEquals(source, installed.single().source)
            assertEquals(
                listOf("market.bundleCommit") + reads + "settings.update" + reads +
                    listOf("settings.update", "marketplace.setKeys"),
                channel.recorded.map { it.method },
            )
            val keys = channel.recorded.last().params
            assertEquals("v2", keys.str("expectedTargetVersion"))
            assertEquals(id, keys["patch"]!!.jsonObject.str("serverId"))
            assertEquals(buildJsonObject { put("ECHO_KEY", "sample") }, keys["patch"]!!.jsonObject["values"])
        }
    }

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
