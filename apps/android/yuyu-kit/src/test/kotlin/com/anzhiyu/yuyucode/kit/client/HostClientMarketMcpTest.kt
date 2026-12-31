package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.ExternalSkillConflictStrategy
import com.anzhiyu.yuyucode.kit.model.ExternalSkillImportResult
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketDirectorySort
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.McpCheck
import com.anzhiyu.yuyucode.kit.model.McpImportChoice
import com.anzhiyu.yuyucode.kit.model.McpSpec
import com.anzhiyu.yuyucode.kit.model.PluginViewActionResult
import com.anzhiyu.yuyucode.kit.model.PluginViewContent
import com.anzhiyu.yuyucode.kit.model.PluginViewResult
import com.anzhiyu.yuyucode.kit.model.SessionMcpRunState

/**
 * 验证 Marketplace v2 新增 MCP 托管、终端接管、工具变更审阅与插件管理 RPC 的协议契约。
 */
class HostClientMarketMcpTest {

    @Test
    fun `changing a skill switch retains its project scope and host fields`() = runTest {
        val settings = """
            {"marketplace":{"skills":[{
                "id":"local:12345678-1234-1234-1234-1234567890ab","source":"local","origin":"/work/demo",
                "name":"demo","displayName":"Demo skill","description":"Example","version":null,
                "on":true,"agents":"all","projects":{"mode":"only","paths":["/work/app"]},"future":true
            }]}}
        """.trimIndent()
        val channel = FixtureChannel()
            .respondJson("settings.get", settings)
            .handle("settings.update") { params ->
                val patch = params["patch"]!!.jsonObject["marketplace"]!!.jsonObject
                val items = patch["skillsEdit"]!!.jsonObject["put"]!!.jsonArray
                val row = items.single().jsonObject
                assertEquals(false, row.bool("on"))
                assertEquals("Demo skill", row.str("displayName"))
                val projects = row["projects"]!!.jsonObject
                assertEquals("only", projects.str("mode"))
                assertEquals(JsonPrimitive("/work/app"), projects["paths"]!!.jsonArray.single())
                assertEquals(true, row.bool("future"))
                buildJsonObject { put("marketplace", buildJsonObject { put("skills", items) }) }
            }
        val client = HostClient(channel)
        val skill = client.marketplace().skills.single()
        val updated = client.editMarketSkills(put = listOf(skill.copy(on = false)))
        assertFalse(updated.skills.single().on)
        assertEquals(listOf("settings.get", "settings.update"), channel.recorded.map { it.method })
    }

    @Test
    fun `skill changes send just the requested ids and keep new entries on older hosts`() = runTest {
        val other = """{"id":"other","name":"other","source":"local","future":true}"""
        val skill = MarketSkill("one", "one", source = "local")
        val channel = FixtureChannel()
            .respondJson("settings.get", """{"marketplace":{"skills":[$other,{"id":"old","name":"old","source":"local"}]}}""")
            .handle("settings.update") { params ->
                val patch = params["patch"]!!.jsonObject["marketplace"]!!.jsonObject
                patch["skillsEdit"]?.let {
                    assertEquals(setOf("skillsEdit"), patch.keys)
                    assertEquals("one", it.jsonObject["put"]!!.jsonArray.single().jsonObject.str("id"))
                    assertEquals(JsonPrimitive("old"), it.jsonObject["remove"]!!.jsonArray.single())
                    throw HostRpcException("invalid_params", """Unknown setting "marketplace.skillsEdit"""")
                }
                val skills = patch["skills"]!!.jsonArray
                assertEquals(JsonPrimitive(true), skills.first().jsonObject["future"])
                buildJsonObject { put("marketplace", patch) }
            }
        val result = HostClient(channel).editMarketSkills(put = listOf(skill), remove = listOf("old"))
        assertEquals(listOf("other", "one"), result.skills.map { it.id })
        assertEquals(listOf("settings.update", "settings.get", "settings.update"), channel.recorded.map { it.method })
    }

    @Test
    fun `a dismissed installation stops at the legacy read`() = runTest {
        var current = true
        val channel = FixtureChannel()
            .fail("settings.update", "invalid_params", """Unknown setting "marketplace.mcpEdit"""")
            .handle("settings.get") {
                current = false
                buildJsonObject { put("marketplace", buildJsonObject { put("mcp", JsonArray(emptyList())) }) }
            }
        val attempt = runCatching { HostClient(channel).editMarketServers(remove = listOf("old"), isCurrent = { current }) }
        assertTrue(attempt.exceptionOrNull() is kotlinx.coroutines.CancellationException)
        assertEquals(listOf("settings.update", "settings.get"), channel.recorded.map { it.method })
    }

    @Test
    fun `skill edits require an explicit unsupported field and a complete list before fallback`() = runTest {
        for ((code, field, reads) in listOf(
            Triple("invalid_params", "skillsEdit.put[0].agents", 0),
            Triple("forbidden", "skillsEdit", 0),
            Triple("invalid_params", "skillsEdit", 1),
        )) {
            val channel = FixtureChannel()
                .fail("settings.update", code, """Unknown setting "marketplace.$field"""")
                .respondJson("settings.get", """{"marketplace":{"mcp":[]}}""")
            val attempt = runCatching { HostClient(channel).editMarketSkills(remove = listOf("old")) }
            assertTrue(attempt.isFailure)
            assertEquals(reads, channel.recorded.count { it.method == "settings.get" })
            assertEquals(1, channel.recorded.count { it.method == "settings.update" })
        }
    }


    @Test
    fun `public listing links only ask for a name and keep taken down separate`() = runTest {
        val link = YuyuLink.Marketplace("alex", "report")
        for ((state, answer) in listOf(
            "found" to MarketplaceLinkResult.Found("abcdefgh23"),
            "newer" to MarketplaceLinkResult.Newer,
            "taken-down" to MarketplaceLinkResult.TakenDown,
        )) {
            val channel = FixtureChannel().respondJson("market.sharedListing", """{"state":"$state","id":"abcdefgh23"}""")
            assertEquals(answer, HostClient(channel).resolveMarketplaceLink(link))
            val request = channel.recorded.single()
            assertEquals("market.sharedListing", request.method)
            assertEquals("@alex/report", request.params.str("address"))
            assertTrue(request.params.keys.all { it == "address" || it == "locale" })
        }
    }

    @Test
    fun `old share endpoint falls back to exact public matches across pages`() = runTest {
        val link = YuyuLink.Marketplace("alex", "report")
        val exact = """{"id":"abcdefgh23","handle":"alex","slug":"report","name":"Weekly","kind":"skill","visibility":"public"}"""
        val other = exact.replace("alex", "other")
        for (missing in listOf(true, false)) {
            val channel = FixtureChannel()
            if (missing) channel.fail("market.sharedListing", "unknown_method")
            else channel.respondJson("market.sharedListing", """{"state":"gone"}""")
            channel.handle("market.community") { params ->
                assertEquals("alex", params.str("publisher"))
                val page = when (params.str("cursor")) {
                    null -> """{"items":[$other],"yours":[$exact],"next":"page2"}"""
                    "page2" -> if (missing) """{"items":[]}""" else """{"items":[$exact]}"""
                    else -> error("Unexpected cursor")
                }
                kotlinx.serialization.json.Json.parseToJsonElement(page)
            }
            val result = HostClient(channel).resolveMarketplaceLink(link)
            assertEquals(if (missing) MarketplaceLinkResult.Gone else MarketplaceLinkResult.Found("abcdefgh23"), result)
            assertEquals(listOf("market.sharedListing", "market.community", "market.community"), channel.recorded.map { it.method })
        }
    }


    @Test
    fun `built-in skill switches round trip the host settings key`() = runTest {
        val channel = FixtureChannel()
            .respondJson("settings.get", """{"marketplace":{"disabledBuiltinSkills":["kettu-browser"]}}""")
            .handle("settings.update") { params ->
                val patch = params.getValue("patch").jsonObject
                assertEquals(setOf("disabledBuiltinSkills"), patch.getValue("marketplace").jsonObject.keys)
                patch
            }
        val client = HostClient(channel)
        val off = client.marketplace().builtInSkillsOff.orEmpty()
        assertEquals(listOf("kettu-browser"), off)
        val next = off + "kettu-sessions"
        assertEquals(next, client.setBuiltInSkillsOff(next).builtInSkillsOff)
        assertEquals(emptyList<String>(), client.setBuiltInSkillsOff(emptyList()).builtInSkillsOff)
    }

    @Test
    fun `MCP 发现、导入、预览、洞察、日志与工具变更 RPC 契约正确`() = runTest {
        val channel = FixtureChannel()
            .respondJson(
                "market.discoverMcp",
                """
                {
                  "servers": [
                    {
                      "id": "disc-1",
                      "name": "linear",
                      "spec": { "type": "http", "url": "https://mcp.linear.app/mcp" },
                      "sources": [{ "id": "s1", "name": "linear", "path": "~/.claude.json", "agentId": "claude-code", "keys": [] }],
                      "differentKeys": [],
                      "existing": [],
                      "nameConflict": false,
                      "isNew": true
                    }
                  ],
                  "errors": [],
                  "notice": "n-1"
                }
                """.trimIndent(),
            )
            .respondOk("market.dismissMcpNotice")
            .respondJson("market.importMcp", """["imp-1"]""")
            .respondJson("market.previewMcp", """[]""")
            .respondJson("market.addMcp", """["add-1"]""")
            .respondOk("market.checkMcp")
            .respondJson(
                "market.mcpChecks",
                """{"srv-1":{"state":"connected","tools":12,"startMs":120,"initializeMs":45,"toolsMs":30}}""",
            )
            .respondJson(
                "market.mcpInsight",
                """[{"serverId":"srv-1","tools":[{"name":"search","summary":"Search docs","bytes":420,"tags":["read-only"],"off":false}],"agents":[{"agentId":"claude-code","carry":"names","tokens":240}]}]""",
            )
            .respondJson(
                "market.mcpInstances",
                """[{"id":"inst-1","sharing":"session","folder":"/repo","running":true}]""",
            )
            .respondJson(
                "market.mcpCalls",
                """{"calls":[{"at":1700000000000,"serverId":"srv-1","tool":"search","ms":88,"bytes":1024,"result":"ok"}]}""",
            )
            .respondJson(
                "market.mcpLogs",
                """[{"instance":"inst-1","serverId":"srv-1","folder":"/repo","running":true,"text":"ready\n"}]""",
            )
            .respondOk("market.mcpStop")
            .respondJson(
                "market.mcpToolChanges",
                """[{"serverId":"srv-1","guard":"hold","added":["new_tool"],"changed":[],"removed":[],"since":1700000000000}]""",
            )
            .respondJson(
                "market.mcpToolDiff",
                """[{"name":"new_tool","kind":"added","after":{"name":"new_tool","description":"New tool"}}]""",
            )
            .respondOk("market.acceptMcpTools")

        val client = HostClient(channel)

        val discovery = client.discoverMcp()
        assertEquals(1, discovery.servers.size)
        assertEquals("n-1", discovery.notice)

        client.dismissMcpNotice("n-1")
        assertEquals("market.dismissMcpNotice", channel.lastRequest?.method)

        val imported = client.importMcp(listOf(McpImportChoice(id = "disc-1", name = "linear", agents = MarketAgents.All)))
        assertEquals(listOf("imp-1"), imported)

        client.previewMcp("https://mcp.linear.app/mcp")
        assertEquals("market.previewMcp", channel.lastRequest?.method)

        val added = client.addMcp(listOf(McpImportChoice(id = "p-1", name = "linear", agents = MarketAgents.All)))
        assertEquals(listOf("add-1"), added)

        client.checkMcp("srv-1")
        val checks = client.mcpChecks()
        assertTrue(checks["srv-1"] is McpCheck.Connected)

        val insights = client.mcpInsight("srv-1")
        assertEquals(1, insights.first().tools?.size)

        val instances = client.mcpInstances("srv-1")
        assertEquals("inst-1", instances.first().id)

        val calls = client.mcpCalls(serverId = "srv-1", failed = false, since = 1700000000000L, query = "search")
        assertEquals("search", calls.first().tool)
        assertEquals("search", channel.lastRequest?.params?.str("query"))

        val logs = client.mcpLogs("srv-1")
        assertEquals("ready\n", logs.first().text)

        client.stopMcp("srv-1", "inst-1")
        assertEquals("market.mcpStop", channel.lastRequest?.method)

        val changes = client.mcpToolChanges()
        assertEquals(1, changes.first().count)
        val diffs = client.mcpToolDiff("srv-1")
        assertEquals("new_tool", diffs.first().name)
        client.acceptMcpTools("srv-1", listOf("new_tool"))
        assertEquals("market.acceptMcpTools", channel.lastRequest?.method)
    }

    @Test
    fun `a key edit uses the target version from the opened settings and never retries a refusal`() = runTest {
        val market = """{"mcp":[{"id":"one","name":"notes","spec":{"type":"http"}}]}"""
        val channel = FixtureChannel()
            .respondJson("settings.get", """{"marketplace":$market,"mcpKeyTargetVersions":{"one":"before"}}""")
            .respondJson("settings.update", """{"marketplace":$market,"mcpKeyTargetVersions":{"one":"after"}}""")
            .fail("marketplace.setKeys", "invalid_params", "Check the server again")
        val client = HostClient(channel)
        val opened = client.marketplace()
        val server = opened.mcp.single()
        val updated = client.editMarketServers(put = listOf(server.copy(on = false)))
        assertEquals("after", updated.mcpKeyTargetVersions[server.id])
        assertEquals(setOf("marketplace"), channel.lastRequest!!.params["patch"]!!.jsonObject.keys)
        val attempt = runCatching {
            client.setMarketKeys(server.id, mapOf("TOKEN" to null), opened.mcpKeyTargetVersions[server.id])
        }
        assertEquals("invalid_params", (attempt.exceptionOrNull() as HostRpcException).code)
        val save = channel.recorded.single { it.method == "marketplace.setKeys" }.params
        assertEquals("before", save.str("expectedTargetVersion"))
        assertEquals(setOf("serverId", "values"), save["patch"]!!.jsonObject.keys)

        channel.respondJson("settings.get", """{"marketplace":$market}""")
        channel.respondJson("marketplace.setKeys", "{}")
        val legacy = client.marketplace()
        client.setMarketKeys(server.id, mapOf("TOKEN" to null), legacy.mcpKeyTargetVersions[server.id])
        assertEquals(setOf("patch"), channel.lastRequest!!.params.keys)
    }

    @Test
    fun `a server whose saved keys wait to be confirmed is told from one that fails`() = runTest {
        val waits = """{ "state": "error", "reason": "missing-variable", "detail": "NOTES_TOKEN", "held": true }"""
        val fails = """{ "state": "error", "reason": "missing-variable", "detail": "NOTES_TOKEN" }"""
        val channel = FixtureChannel()
            .respondJson("market.mcpChecks", """{ "a": $waits, "b": $fails }""")
            .respondJson("market.heldKeys", """{ "a": { "names": ["NOTES_TOKEN"], "now": "https://b.test" } }""")
            .respondJson(
                "sessions.mcpServers",
                """
                [
                  { "serverId": "a", "name": "a", "title": "A", "state": $waits },
                  { "serverId": "b", "name": "b", "title": "B", "state": $fails }
                ]
                """.trimIndent(),
            )
        val client = HostClient(channel)

        val checks = client.mcpChecks()
        assertEquals(McpCheck.KeysHeld, checks["a"])
        assertTrue(checks["b"] is McpCheck.Error)
        val signedOut = MarketConnection.Disconnected
        assertEquals(McpCheck.KeysHeld, McpCheck.shown(checks["a"], oauth = true, connection = signedOut))
        assertEquals(mapOf("a" to listOf("NOTES_TOKEN")), client.marketHeldKeys())

        val servers = client.sessionMcpServers("s-1")
        assertEquals(SessionMcpRunState.KeysHeld, servers[0].state)
        assertTrue(servers[1].state is SessionMcpRunState.Error)
    }

    @Test
    fun `MCP 终端接管全套 RPC 与 editMarketServers 旧宿主回退契约正确`() = runTest {
        var firstSettingsCall = true
        val channel = FixtureChannel()
            .respondJson(
                "market.mcpTerminal",
                """[{"target":"claude-code","file":"~/.claude.json","on":false,"own":2,"changed":0}]""",
            )
            .respondJson(
                "market.mcpTerminalPlan",
                """{"target":"claude-code","id":"plan-1","files":[],"imports":[],"entries":[{"name":"github","replaces":true}]}""",
            )
            .respondOk("market.mcpTerminalOn")
            .respondJson(
                "market.mcpTerminalOffPlan",
                """{"target":"claude-code","back":[],"removed":["github"],"tools":0}""",
            )
            .respondOk("market.mcpTerminalOff")
            .respondJson(
                "market.mcpTerminalDrift",
                """[{"name":"github","kind":"changed","command":"npx github"}]""",
            )
            .respondOk("market.mcpTerminalResolve")
            .respondJson(
                "market.mcpTerminalBackups",
                """[{"id":"bk-1","at":1700000000000,"reason":"takeover","servers":2,"first":true}]""",
            )
            .respondOk("market.mcpTerminalRestore")
            .respondJson(
                "settings.get",
                """{"marketplace":{"mcp":[{"id":"other","name":"other","title":"Other","source":"manual","spec":{"type":"http"},"extra":1}]}}""",
            )
            .handle("settings.update") { params ->
                if (firstSettingsCall) {
                    firstSettingsCall = false
                    throw HostRpcException("invalid_params", "Unknown key marketplace.mcpEdit")
                }
                val mcp = params["patch"]!!.jsonObject["marketplace"]!!.jsonObject["mcp"]!!
                buildJsonObject {
                    put("marketplace", buildJsonObject {
                        put("mcp", mcp)
                        put("skills", JsonArray(emptyList()))
                    })
                }
            }

        val client = HostClient(channel)

        val rows = client.mcpTerminal()
        assertEquals("claude-code", rows.first().target)

        val plan = client.mcpTerminalPlan("claude-code")
        assertEquals("plan-1", plan.id)
        client.mcpTerminalOn("claude-code", plan.id)

        val offPlan = client.mcpTerminalOffPlan("claude-code")
        assertEquals(listOf("github"), offPlan.removed)
        client.mcpTerminalOff("claude-code")

        val drift = client.mcpTerminalDrift("claude-code")
        assertEquals("changed", drift.first().kind)
        client.mcpTerminalResolve("claude-code", mapOf("github" to "kettu"))

        val backups = client.mcpTerminalBackups("claude-code")
        assertTrue(backups.first().first)
        client.mcpTerminalRestore("claude-code", "bk-1")

        // 验证 editMarketServers 在旧宿主报 marketplace.mcpEdit 错时回退整表写回
        val s1 = MarketServer(
            id = "s1",
            name = "s1",
            title = "Server 1",
            source = "manual",
            spec = McpSpec(buildJsonObject { put("type", "http"); put("url", "https://a.test") }),
        )
        val updated = client.editMarketServers(put = listOf(s1.copy(on = false)))
        assertEquals(listOf("other", "s1"), updated.mcp.map { it.id })
        assertEquals(false, updated.mcp.last().on)
        assertEquals(listOf("settings.update", "settings.get", "settings.update"), channel.recorded.takeLast(3).map { it.method })
        val rowsWritten = channel.lastRequest!!.params["patch"]!!.jsonObject["marketplace"]!!.jsonObject["mcp"]!!.jsonArray
        assertEquals(JsonPrimitive(1), rowsWritten.first().jsonObject["extra"])
    }

    @Test
    fun `Plugins 与 Marketplace v2 扩展 RPC 契约正确`() = runTest {
        val pluginJson = """{"id":"p1","source":{"kind":"kettu","id":"abcdefghij"},"enabled":true,"contents":{"name":"p1","title":"P1"}}"""
        val channel = FixtureChannel()
            .respondJson("market.community", """{"signedIn":false,"items":[],"yours":[]}""")
            .respondJson("market.addCommunityWorkflow", """{"id":"wf-1","name":"Flow","approval":"approved"}""")
            .respondJson("plugins.setChannelKinds", pluginJson)
            .respondJson("plugins.setToolAgents", pluginJson)
            .respondJson("plugins.reload", pluginJson)
            .respondJson(
                "plugins.viewData",
                """{"ok":true,"view":{"kind":"actions","text":"Send a test message","actions":[{"id":"test","label":"Send test","primary":true}]}}""",
            )
            .respondJson("plugins.viewAction", """{"ok":true,"notice":"Sent"}""")
            .respondJson("plugins.actionRun", """{"ok":true,"notice":"Done"}""")
            .respondJson("workflows.setEnabled", """{"id":"wf-1","name":"Flow","enabled":false}""")

        val client = HostClient(channel)

        client.marketCommunity(query = "bot", kind = "agent-plugin", category = "bots", publisher = "kettu-labs", sort = MarketDirectorySort.OFFICIAL)
        val req = channel.lastRequest!!
        assertEquals("official", req.params.str("sort"))
        assertEquals("bots", req.params.str("category"))
        assertEquals("kettu-labs", req.params.str("publisher"))

        client.addCommunityWorkflow("abcdefghij", approve = true)
        assertEquals(true, channel.lastRequest?.params?.bool("approve"))

        client.setPluginChannelKinds("p1", "feishu", listOf("permission", "error"))
        assertEquals(2, channel.lastRequest?.params?.get("kinds")?.jsonArray?.size)

        client.setPluginToolAgents("p1", MarketAgents.Some(listOf("claude-code")))
        assertEquals("plugins.setToolAgents", channel.lastRequest?.method)

        client.reloadPlugin("p1")
        assertEquals("plugins.reload", channel.lastRequest?.method)

        val view = client.pluginViewData("p1", "status") as PluginViewResult.Ready
        assertTrue(view.view is PluginViewContent.ActionsContent)

        val actRes = client.pluginViewAction("p1", "status", "test") as PluginViewActionResult.Ok
        assertEquals("Sent", actRes.notice)

        val runRes = client.pluginActionRun("p1", "ping") as PluginViewActionResult.Ok
        assertEquals("Done", runRes.notice)

        val wf = client.setWorkflowEnabled("wf-1", false)
        assertEquals(false, wf.enabled)
    }

    @Test
    fun `skill files, updates, external import, terminal sync, commands and roles, and local bundle RPCs match host schema`() = runTest {
        var conflictMode = true
        val channel = FixtureChannel()
            .respondJson(
                "market.skillFiles",
                """{"name":"frontend-design","description":"Design interfaces","skillMd":"# Frontend Design\nUse clear typography.","files":[{"path":"SKILL.md","size":128},{"path":"tokens.json","size":64}],"truncated":false}""",
            )
            .respondJson(
                "market.reloadSkill",
                """{"id":"local:abc","name":"my-skill","description":"Reloaded","source":"local","origin":"/tmp/my-skill","version":null,"agents":"all","on":true}""",
            )
            .respondJson(
                "market.previewLocalSkill",
                """{"path":"/tmp/my-skill","name":"my-skill","description":"Local skill","license":"MIT","allowedTools":["Read","Glob"],"skillMd":"# My skill","files":[{"path":"SKILL.md","size":42}],"conflict":{"id":"local:old","name":"my-skill","origin":"/tmp/old","description":"Old","skillMd":"# Old"}}""",
            )
            .handle("market.importExternalSkill") { params ->
                val raw = if (conflictMode && params.str("conflict") == "check") {
                    """{"status":"conflict","existing":{"id":"local:1","name":"pdf","origin":"catalog","description":"Existing","skillMd":"# Old"},"incoming":{"name":"pdf","description":"New","path":"~/.claude/skills/pdf","skillMd":"# New"}}"""
                } else {
                    """{"status":"imported","skill":{"id":"local:2","name":"pdf-imported","description":"New","source":"local","origin":"~/.claude/skills/pdf","version":null,"agents":"all","on":true},"replacedId":"local:1"}"""
                }
                com.anzhiyu.yuyucode.kit.core.YuyuJson.parseToJsonElement(raw)
            }
            .respondJson(
                "market.checkSkillUpdates",
                """{"updates":{"anthropics/skills:frontend-design":{"id":"anthropics/skills:frontend-design","current":"a1f3c92","latest":"b2e4d01","hasUpdate":true}}}""",
            )
            .respondJson(
                "market.builtinSkills",
                """{"skills":[{"name":"kettu-artifacts","description":"Artifacts skill","enabled":true,"group":"artifacts","disabledByGroup":false,"skillMd":"# Artifacts","files":[{"path":"SKILL.md","size":90}]}]}""",
            )
            .respondJson(
                "market.skillTerminal",
                """[{"agentId":"claude-code","dir":"~/.claude/skills","on":true,"syncedCount":3,"conflicts":["legacy"],"error":null}]""",
            )
            .respondJson(
                "market.setSkillTerminal",
                """[{"agentId":"claude-code","dir":"~/.claude/skills","on":false,"syncedCount":0,"conflicts":[],"error":null}]""",
            )
            .respondJson(
                "market.commandsAndRoles",
                """{"commands":[{"name":"ship","description":"Create PR and merge","inputHint":"[branch]","origin":"plugin","pluginId":"p1","file":"/plugins/p1/commands/ship.md"}],"roles":[{"name":"reviewer","title":"Reviewer","description":"Reviews diffs","suggests":"claude-code","origin":"plugin","pluginId":"p1","file":"/plugins/p1/roles/reviewer.md"}],"commandsDir":"~/.kettu/commands","rolesDir":"~/.kettu/roles"}""",
            )
            .respondJson(
                "market.bundlePrepareLocal",
                """{"token":"tok-local","name":"Local MCP","version":"0.1.0","type":"node","runs":"node index.js","inputs":[],"blocked":null,"previous":null}""",
            )

        val client = HostClient(channel)

        val files = client.skillFiles("anthropics/skills:frontend-design", kind = "installed")
        assertEquals("frontend-design", files.name)
        assertEquals(2, files.files.size)
        assertEquals("installed", channel.lastRequest?.params?.str("kind"))

        val reloaded = client.reloadSkill("local:abc")
        assertEquals("Reloaded", reloaded.description)

        val preview = client.previewLocalSkill("/tmp/my-skill")
        assertEquals("MIT", preview.license)
        assertEquals(listOf("Read", "Glob"), preview.allowedTools)
        assertEquals("local:old", preview.conflict?.id)

        val conflictRes = client.importExternalSkill(
            path = "~/.claude/skills/pdf",
            agents = MarketAgents.All,
            conflict = ExternalSkillConflictStrategy.CHECK,
        )
        assertTrue(conflictRes is ExternalSkillImportResult.Conflict)
        assertEquals("local:1", (conflictRes as ExternalSkillImportResult.Conflict).existing.id)

        conflictMode = false
        val importedRes = client.importExternalSkill(
            path = "~/.claude/skills/pdf",
            agents = MarketAgents.Some(listOf("claude-code")),
            conflict = ExternalSkillConflictStrategy.RENAME,
            newName = "pdf-imported",
        )
        assertTrue(importedRes is ExternalSkillImportResult.Imported)
        assertEquals("pdf-imported", (importedRes as ExternalSkillImportResult.Imported).skill.name)
        assertEquals("pdf-imported", channel.lastRequest?.params?.str("newName"))

        val updates = client.checkSkillUpdates(listOf("anthropics/skills:frontend-design"))
        assertTrue(updates.updates["anthropics/skills:frontend-design"]?.hasUpdate == true)

        val builtins = client.builtinSkills()
        assertEquals(1, builtins.skills.size)
        assertEquals("artifacts", builtins.skills.first().group)

        val termRows = client.skillTerminal()
        assertEquals(3, termRows.first().syncedCount)

        val toggledTerm = client.setSkillTerminal("claude-code", false)
        assertEquals(false, toggledTerm.first().on)
        assertEquals(false, channel.lastRequest?.params?.bool("on"))

        val cr = client.commandsAndRoles()
        assertEquals(1, cr.commands.size)
        assertEquals("p1", cr.commands.first().pluginId)
        assertEquals(1, cr.roles.size)
        assertEquals("Reviewer", cr.roles.first().title)

        val bundle = client.bundlePrepareLocal("/tmp/local.mcpb")
        assertEquals("tok-local", bundle.token)
        assertEquals("/tmp/local.mcpb", channel.lastRequest?.params?.str("path"))
    }

    @Test
    fun `marketConnect 发送 openOnHost、解码 openedOnHost，marketOpenConnect 按 loginId 重新打开`() = runTest {
        val channel = FixtureChannel()
            .handle("market.connect") { params ->
                val openOnHost = params.bool("openOnHost")
                buildJsonObject {
                    put("loginId", "11111111-1111-1111-1111-111111111111")
                    put("kind", "browser")
                    put("url", "https://linear.app/oauth/authorize?client_id=kettu")
                    if (openOnHost == true) put("openedOnHost", true)
                }
            }
            .handle("market.openConnect") { params ->
                val loginId = params.str("loginId")
                when (loginId) {
                    "11111111-1111-1111-1111-111111111111" -> buildJsonObject { put("opened", true) }
                    "22222222-2222-2222-2222-222222222222" -> buildJsonObject { put("opened", false) }
                    else -> throw HostRpcException("not_found", "Login session no longer active")
                }
            }

        val client = HostClient(channel)

        // 默认 openOnHost = true
        val started = client.marketConnect("srv-linear") as ConnectStart.Browser
        assertEquals("market.connect", channel.lastRequest?.method)
        assertEquals("srv-linear", channel.lastRequest?.params?.str("serverId"))
        assertEquals(true, channel.lastRequest?.params?.bool("openOnHost"))
        assertEquals(true, started.openedOnHost)

        // 显式 openOnHost = false 时不附带 openOnHost 参数
        val withoutHostOpen = client.marketConnect("srv-linear", openOnHost = false) as ConnectStart.Browser
        assertFalse("openOnHost" in (channel.lastRequest?.params ?: JsonObject(emptyMap())))
        assertNull(withoutHostOpen.openedOnHost)

        // marketOpenConnect 返回 opened = true / false
        assertTrue(client.marketOpenConnect("11111111-1111-1111-1111-111111111111").opened)
        assertEquals("market.openConnect", channel.lastRequest?.method)
        assertEquals("11111111-1111-1111-1111-111111111111", channel.lastRequest?.params?.str("loginId"))

        assertFalse(client.marketOpenConnect("22222222-2222-2222-2222-222222222222").opened)

        // 失效 loginId 透传 HostRpcException("not_found")
        val err = assertThrows(HostRpcException::class.java) {
            kotlinx.coroutines.runBlocking {
                client.marketOpenConnect("33333333-3333-3333-3333-333333333333")
            }
        }
        assertEquals("not_found", err.code)
    }

    @Test
    fun `editMarketServers 透传单服务 terminal 字段且在旧宿主拒绝 terminal 时不误触发整表覆盖`() = runTest {
        var settingsUpdateCalls = 0
        var lastPutTerminal: Boolean? = null
        var lastPutExtra: String? = null
        val channel = FixtureChannel()
            .handle("settings.update") { params ->
                settingsUpdateCalls++
                val mcpEdit = params["patch"]!!.jsonObject["marketplace"]!!.jsonObject["mcpEdit"]!!.jsonObject
                val putItem = mcpEdit["put"]!!.jsonArray.first().jsonObject
                lastPutTerminal = putItem.bool("terminal")
                lastPutExtra = putItem.str("futureFlag")
                buildJsonObject {
                    put("marketplace", buildJsonObject {
                        put("mcp", mcpEdit["put"]!!)
                        put("skills", JsonArray(emptyList()))
                    })
                }
            }

        val client = HostClient(channel)
        val srv = MarketServer(
            id = "srv-1",
            name = "linear",
            title = "Linear",
            source = "registry",
            spec = McpSpec(buildJsonObject { put("type", "http"); put("url", "https://mcp.linear.app/mcp") }),
            rest = mapOf("futureFlag" to JsonPrimitive("keep")),
        )

        val updated = client.editMarketServers(put = listOf(srv.withTerminal(false)))
        assertEquals(1, settingsUpdateCalls)
        assertEquals(false, lastPutTerminal)
        assertEquals("keep", lastPutExtra)
        assertEquals(false, updated.mcp.first().terminal)
        assertEquals(JsonPrimitive("keep"), updated.mcp.first().rest["futureFlag"])

        // 旧宿主 < v0.1.57 认识 mcpEdit 但拒绝 terminal 子字段时，只发一次请求且直接抛错
        var legacyCalls = 0
        val legacyChannel = FixtureChannel().handle("settings.update") { _ ->
            legacyCalls++
            throw HostRpcException("invalid_params", """Unknown setting "marketplace.mcpEdit.put[0].terminal"""")
        }
        val legacyClient = HostClient(legacyChannel)
        val thrown = assertThrows(HostRpcException::class.java) {
            kotlinx.coroutines.runBlocking {
                legacyClient.editMarketServers(put = listOf(srv.withTerminal(false)))
            }
        }
        assertEquals(1, legacyCalls)
        assertTrue(thrown.message.contains(".terminal"))
    }
}
