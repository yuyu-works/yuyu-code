package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.binaryUploadRef
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.CommentAnchor
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.DirectAddress
import com.anzhiyu.yuyucode.kit.model.FieldPatch
import com.anzhiyu.yuyucode.kit.model.FormValue
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.McpSpec
import com.anzhiyu.yuyucode.kit.model.MediaRead
import com.anzhiyu.yuyucode.kit.model.MemoryDraft
import com.anzhiyu.yuyucode.kit.model.MemoryScope
import com.anzhiyu.yuyucode.kit.model.MobileDeviceInput
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.PluginSettingValue
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.model.ProjectIconColor
import com.anzhiyu.yuyucode.kit.model.ProjectIconName
import com.anzhiyu.yuyucode.kit.model.ProjectWorktreeSettings
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.ReportExtra
import com.anzhiyu.yuyucode.kit.model.ReportRange
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.ShareAccessCode
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import com.anzhiyu.yuyucode.kit.model.SharingFailureException
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.TaskFrom
import com.anzhiyu.yuyucode.kit.model.TaskStart
import com.anzhiyu.yuyucode.kit.model.UsageScope
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import java.util.Base64

class HostClientProtocolTest {
    @Test
    fun dashboardOnlyAcceptsConfirmedZeroUsage() = runTest {
        val channel = FixtureChannel().respondJson("usage.total", """{"total":0}""")
            .respondJson("usage.status", """{"unavailable":true}""")
        val client = HostClient(channel)
        var shown: UsageTotal? = null
        suspend fun refresh() {
            client.dashboardUsageTotal(0.0, 1000.0)?.let { shown = it }
        }

        refresh()
        assertNull(shown)
        channel.clearRecorded()
        channel.respondJson("usage.total", """{"total":42}""")
        refresh()
        assertEquals(42L, shown?.total)
        assertEquals(listOf("usage.total"), channel.recorded.map { it.method })

        channel.respondJson("usage.total", """{"total":0}""")
        refresh()
        assertEquals(42L, shown?.total)
        channel.respondJson("usage.status", "{}")
        refresh()
        assertEquals(42L, shown?.total)
        channel.fail("usage.status", "unknown_method")
        assertTrue(runCatching { refresh() }.exceptionOrNull() is HostRpcException)
        assertEquals(42L, shown?.total)
        channel.respondJson("usage.status", """{"unavailable":false}""")
        refresh()
        assertEquals(0L, shown?.total)
        assertEquals(4, channel.recorded.count { it.method == "usage.status" })
    }

    @Test
    fun `subscription edits check the current owner and send only the chosen field`() = runTest {
        val channel = FixtureChannel().respondOk("agents.setSubscription")
        val client = HostClient(channel)
        val original = """{"id":"codex~a","name":"A","state":"ready","signIn":"signed-in",
            "account":{"kind":"account","email":"a@example.invalid","label":"Team"},
            "subscription":{"renews":false}}"""
        channel.respondJson("agents.list", "[$original]")
        val target = client.agents().single()
        suspend fun write(change: SubscriptionChange) = client.setSubscription(target, change) { true }
        write(SubscriptionChange.Day("2024-02-29"))
        val updated = original.replace(
            """"renews":false""",
            """"renews":false,"date":{"day":"2024-02-29","source":"user"}""",
        )
        channel.respondJson("agents.list", "[$updated]")
        assertEquals("2024-02-29", client.agents().single().subscription?.date?.day)
        write(SubscriptionChange.Renews(false))
        write(SubscriptionChange.Day(null))
        write(SubscriptionChange.Renews(null))
        val writes = channel.recorded.filter { it.method == "agents.setSubscription" }
        assertEquals(listOf(
            """{"agentId":"codex~a","day":"2024-02-29"}""",
            """{"agentId":"codex~a","renews":false}""",
            """{"agentId":"codex~a","day":null}""",
            """{"agentId":"codex~a","renews":null}""",
        ).map { YuyuJson.parseToJsonElement(it) }, writes.map { it.params })
        channel.clearRecorded()
        assertTrue(runCatching { write(SubscriptionChange.Day("2025-02-29")) }.isFailure)
        assertTrue(runCatching { client.setSubscription(target, SubscriptionChange.Day(null)) { false } }.isFailure)
        for (other in listOf("", original.replace("Team", "Other"), original.replace("~a", "~b"),
            original.replace("signed-in", "required"), original.substringBeforeLast(",") + "}")) {
            channel.respondJson("agents.list", "[$other]")
            assertTrue(runCatching { write(SubscriptionChange.Renews(true)) }.isFailure)
        }
        assertTrue(channel.recorded.none { it.method == "agents.setSubscription" })
    }

    @Test
    fun `a failed limits read survives decoding with or without an old window`() = runTest {
        val channel = FixtureChannel().respondJson("agents.list", """[
            {"id":"a","name":"A","state":"ready","limitsError":"timeout"},
            {"id":"b","name":"B","state":"ready","limitsError":"offline","subscription":{"renews":false},
             "limits":[{"window":"7d","label":"Weekly","usedPercent":87}]},
            {"id":"c","name":"C","state":"ready"}
        ]""")
        val agents = HostClient(channel).agents()
        assertNull(agents.first().subscription)
        assertNull(agents[1].subscription?.date)
        assertEquals(87.0, agents[1].limits.single().usedPercent)
        assertEquals(listOf("timeout", "offline", null), agents.map {
            YuyuJson.encodeToJsonElement(AgentStatus.serializer(), it).str("limitsError")
        })
    }

    /** #1484. */
    @Test
    fun `an agent says when its subscription ends and that it stopped, and an older host nothing`() = runTest {
        val agents = listOf(
            "",
            """, "subscription": {
                "date": {"day": "2027-01-24", "source": "exact", "checkedAt": 1797000000000, "asOf": "2026-12-11"},
                "renews": false, "renewsSet": true, "stopped": {"at": 1798000000000}, "routines": 2, "bots": 1
            }""",
            """, "subscription": {"renews": true}""",
            """, "subscription": {
                "date": {"day": "2027-01-24", "source": "invoice"}, "renews": true, "price": {"amount": 20}
            }""",
        ).joinToString(prefix = "[", postfix = "]") { """{"id": "codex", "name": "Codex", "state": "ready"$it}""" }
        val channel = FixtureChannel().respondJson("agents.list", agents)
        val (older, whole, bare, later) = HostClient(channel).agents().map { it.subscription }
        assertNull(older)
        assertEquals(
            AgentStatus.Subscription(
                date = AgentStatus.Subscription.Day("2027-01-24", "exact", 1_797_000_000_000.0, "2026-12-11"),
                renews = false,
                renewsSet = true,
                stopped = AgentStatus.Subscription.Stopped(1_798_000_000_000.0),
                routines = 2,
                bots = 1,
            ),
            whole,
        )
        // Nothing tells the day, and nothing is counted yet.
        assertEquals(AgentStatus.Subscription(renews = true), bare)
        // What a newer host adds does not hide the agent.
        assertEquals("invoice", later?.date?.source)
    }

    @Test
    fun `Codex device sign-in needs a delegated agent method and scopes codes to the active request`() = runTest {
        val channel = FixtureChannel().respondJson("agents.list", """
            [
                {"id":"codex","name":"Legacy","state":"ready"},
                {"id":"codex","name":"Terminal","state":"ready","authMethods":[
                    {"id":"chat-gpt-device-code","type":"terminal","command":"codex login --device-auth"}
                ]},
                {"id":"codex","name":"Current","state":"ready","authMethods":[
                    {"id":"api-key","type":"terminal"},
                    {"id":"chat-gpt-device-code","type":"agent","delegated":true}
                ]}
            ]
        """.trimIndent())
        val client = HostClient(channel)
        assertEquals(listOf(false, false, true), client.agents().map { it.supportsCodexDeviceSignIn })

        val received = CompletableDeferred<String>()
        channel.handle("agents.authenticate") { params ->
            assertEquals("codex", params.str("agentId"))
            assertEquals("chat-gpt-device-code", params.str("methodId"))
            val id = requireNotNull(params.str("signInId"))
            suspend fun emit(agent: String = "codex", attempt: String = id, url: String = CODEX_DEVICE_URL, code: String = "TEST-0000") {
                channel.emitEvent("agents.signInLink", buildJsonObject {
                    put("agentId", agent)
                    put("signInId", attempt)
                    put("url", url)
                    put("deviceCode", code)
                })
            }
            emit(agent = "codex~work")
            emit(attempt = "stale")
            emit(url = "$CODEX_DEVICE_URL?next=elsewhere")
            emit(code = "TEST-0000\n")
            emit(code = "ABCD-12345")
            awaitCancellation()
        }.respondOk("agents.cancelSignIn")
        val login = launch { client.signInToCodex("codex") { received.complete(it) } }
        assertEquals("ABCD-12345", received.await())
        assertTrue(login.isActive)
        login.cancelAndJoin()
        val (auth, cancel) = channel.recorded.takeLast(2)
        assertEquals("agents.cancelSignIn", cancel.method)
        assertEquals("codex", cancel.params.str("agentId"))
        assertEquals(auth.params.str("signInId"), cancel.params.str("signInId"))
    }

    @Test
    fun `only an explicit disabled status overrides relay diagnostics`() = runTest {
        val channel = FixtureChannel()
        val client = RemoteDesktopClient(channel)
        channel.respondJson("remoteDesktop.status", """{"enabled":false}""")
        assertEquals(false, client.enabledOnHost())
        channel.respondJson("remoteDesktop.status", """{"enabled":true}""")
        assertEquals(true, client.enabledOnHost())
        channel.respondJson("remoteDesktop.status", """{"enabled":"false"}""")
        assertNull(client.enabledOnHost())
        channel.respondJson("remoteDesktop.status", """{}""")
        assertNull(client.enabledOnHost())
    }

    @Test
    fun `rejects host-only remote settings without sending any part of the patch`() = runTest {
        assertFalse(canUpdateRemoteSetting("relayMode"))
        assertFalse(canUpdateRemoteSetting("relayOrder"))
        assertFalse(canUpdateRemoteSetting("ownRelays"))
        assertTrue(canUpdateRemoteSetting("relayRegions"))
        assertTrue(canUpdateRemoteSetting("allowLanForwards"))
        assertTrue(canUpdateRemoteSetting("inbox"))
        val channel = FixtureChannel()
        val client = HostClient(channel)
        for (patch in listOf(
            HostSettingsPatch().directEnabled(true),
            HostSettingsPatch().officialRelay(false).hostName("Studio"),
            HostSettingsPatch().communityRelay(false),
            HostSettingsPatch().terminal(true),
        )) {
            val error = runCatching { client.updateHostSettings(patch) }.exceptionOrNull()
            assertTrue(error is HostRpcException && error.code == "forbidden")
        }
        assertTrue(channel.recorded.isEmpty())
    }

    @Test
    fun `cloud sharing guards old hosts and RPCs while keeping Cloudflare`() = runTest {
        val status = """{"kettu":{"account":{"email":"demo@example.invalid"}},"published":[
            {"id":"cloud","target":"kettu","url":"https://example.invalid","version":1,"publishedAt":0},
            {"id":"own","target":"cloudflare","url":"https://own.example.invalid","version":1,"publishedAt":0}
        ]}"""
        val channel = FixtureChannel()
            .respondJson("sharing.status", status)
            .respondJson("sharing.refresh", status)
            .respondJson("sharing.publish", """{"status":$status}""")
            .respondJson("sharing.setAuto", """{"status":$status}""")
            .respondJson("sharing.visitors", "3")
        val off = HostClient(channel, cloudSharing = false)
        val stale = off.refreshSharing()
        assertEquals(listOf("own"), stale.visiblePages(cloudSharing = false).map { it.id })
        assertNull(off.shareVisitors("cloud"))
        assertTrue(runCatching { off.setAutoPublish(true) }.isFailure)
        assertTrue(runCatching { off.updatePublished("cloud", 2, SharingTarget.KETTU) }.isFailure)
        assertTrue(runCatching { off.unpublish("cloud", SharingTarget.KETTU) }.isFailure)
        assertTrue(runCatching { off.publish("cloud", 1, ShareAccess.PRIVATE) }.isFailure)
        assertEquals(listOf("sharing.status"), channel.recorded.map { it.method })
        assertFalse(stale.canShare("cloud", cloudSharing = false))
        assertTrue(stale.canShare("cloud", cloudSharing = true))
        assertTrue(runCatching { off.publish("cloud", 1, ShareAccess.PUBLIC, SharingTarget.CLOUDFLARE) }.isFailure)
        assertEquals("sharing.status", channel.lastRequest?.method)
        off.publish("own", 1, ShareAccess.PUBLIC, SharingTarget.CLOUDFLARE)
        assertEquals("cloudflare", channel.lastRequest?.params?.str("target"))

        val on = HostClient(channel, cloudSharing = true)
        assertEquals(2, on.refreshSharing().visiblePages(cloudSharing = true).size)
        // A host that does not say the service is open offers nothing to publish to it.
        assertFalse(on.refreshSharing().kettu.canShare)
        on.setAutoPublish(true)
        on.publish("cloud", 1, ShareAccess.PRIVATE)
        assertEquals(3, on.shareVisitors("cloud"))
        assertEquals(listOf("sharing.refresh", "sharing.setAuto", "sharing.publish", "sharing.visitors"),
            channel.recorded.takeLast(4).map { it.method })
    }

    @Test
    fun `a policy against public sharing keeps content off the internet`() = runTest {
        val done = """{"status":{"kettu":{},"published":[]}}"""
        val channel = FixtureChannel()
        listOf("publish", "update", "setAccess", "newCode", "setAuto", "connect", "unpublish")
            .forEach { channel.respondJson("sharing.$it", done) }
        val client = HostClient(channel, cloudSharing = true, maySharePublicly = { false })
        val refused = listOf<suspend () -> Unit>(
            { client.publish("page", 1, ShareAccess.PRIVATE) },
            { client.publish("page", 1, ShareAccess.PUBLIC, SharingTarget.CLOUDFLARE) },
            { client.updatePublished("page", 2, SharingTarget.CLOUDFLARE) },
            { client.setShareAccess("page", ShareAccess.PUBLIC) },
            { client.newShareCode("page") },
            { client.setAutoPublish(true) },
            { client.connectCloudflare("token") },
        )
        refused.forEachIndexed { index, request ->
            val failure = runCatching { request() }.exceptionOrNull() as? SharingFailureException
            assertEquals(SharingFailureException.NOT_ALLOWED, failure?.reason, "request $index")
        }
        assertEquals(emptyList<String>(), channel.recorded.map { it.method })

        // What is online already can still be taken back.
        client.setShareAccess("page", ShareAccess.PRIVATE)
        client.setAutoPublish(false)
        client.unpublish("page", SharingTarget.KETTU)
        assertEquals(listOf("sharing.setAccess", "sharing.setAuto", "sharing.unpublish"), channel.recorded.map { it.method })
    }

    @Test
    fun `sharing follows the service and marks pages that were taken down`() = runTest {
        fun status(account: String, offered: String) = """{"kettu":{"account":$account,"offered":$offered},"published":[
            {"id":"down","url":"https://example.invalid","version":1,"publishedAt":0,"access":"public","takenDown":true},
            {"id":"up","url":"https://example.invalid","version":1,"publishedAt":0,"access":"public"}
        ]}"""
        val account = """{"email":"demo@example.invalid"}"""
        for ((answer, open) in listOf(
            status(account, "true") to true,
            status(account, "false") to false,
            status(account, "null") to false,
            status("null", "true") to false,
        )) {
            val read = HostClient(FixtureChannel().respondJson("sharing.refresh", answer), cloudSharing = true).refreshSharing()
            assertEquals(open, read.kettu.canShare)
            assertNull(read.published.first { it.id == "down" }.openTo)
            assertEquals(ShareAccess.PUBLIC, read.published.first { it.id == "up" }.openTo)
        }
    }


    @Test
    fun `channel-fixtures 协议向量中的请求方法与参数与 HostClient 完全一致`() = runTest {
        val stream = javaClass.classLoader.getResourceAsStream("channel-fixtures.json")
        assertNotNull(stream, "缺少测试资源 channel-fixtures.json")
        val root = YuyuJson.parseToJsonElement(stream!!.bufferedReader().readText()).jsonObject

        // 1. 校验 welcome 中的直连地址解码
        val welcome = root["connection"]!!.jsonObject["welcome"]!!.jsonObject
        val addresses = welcome["addresses"]!!.jsonArray.mapNotNull { DirectAddress.fromJson(it) }
        assertEquals(listOf(DirectAddress("192.168.1.20", 47123)), addresses)
        assertEquals("Studio", welcome["host"]!!.jsonObject.str("name"))

        // 2. 抽取通道测试向量中的真实 JSON-RPC 请求（sessions.list 与 sessions.open）
        val messages = root["channels"]!!.jsonArray[0].jsonObject["messages"]!!.jsonArray
        val listReq = messages[0].jsonObject["json"]!!.jsonObject
        val openReq = messages[1].jsonObject["json"]!!.jsonObject

        val channel = FixtureChannel.demo()
        val client = HostClient(channel)

        val sessions = client.sessions()
        assertEquals(1, sessions.size)
        assertEquals(listReq.str("method"), channel.lastRequest?.method)
        assertEquals(listReq["params"]!!.jsonObject, channel.lastRequest?.params)

        val openSessionId = openReq["params"]!!.jsonObject.str("sessionId")!!
        client.open(openSessionId)
        assertEquals(openReq.str("method"), channel.lastRequest?.method)
        assertEquals(openReq["params"]!!.jsonObject, channel.lastRequest?.params)
    }

    @Test
    fun `FixtureChannel demo 提供完整离线演示数据`() = runTest {
        val channel = FixtureChannel.demo()
        val client = HostClient(channel)

        val details = client.hostDetails()
        assertEquals("Demo Mac Studio", details.name)
        assertTrue(details.sharing)

        val agents = client.agents()
        assertEquals(2, agents.size)
        assertEquals("claude-code", agents.first().id)

        val snapshot = client.watchAndOpen("sess-demo-1")
        assertEquals(2, snapshot.seq)
        assertEquals(2, snapshot.entries.size)
        assertEquals(listOf("sessions.watch", "sessions.open"), channel.recorded.takeLast(2).map { it.method })

        val status = client.gitStatus("/Users/demo/Projects/YuyuApp")
        assertNotNull(status.repo)
        assertEquals("feat/native-kotlin", status.head.branch)

        val load = client.watchLoad()
        assertEquals(24.5, load.load.cpu.percent)
    }

    @Test
    fun `demo host answers agents options with config key so New session receives selectable options`() = runTest {
        val channel = FixtureChannel.demo()
        val client = HostClient(channel)

        val options = client.agentOptions()
        assertTrue(options.isNotEmpty())

        val claude = options.firstOrNull { it.agentId == "claude-code" }
        assertNotNull(claude)
        assertTrue(claude!!.config.isNotEmpty(), "Expected demo agents.options to decode config entries")

        val startConfig = claude.startConfig()
        assertTrue(startConfig.isNotEmpty(), "Expected New session startConfig() to be non-empty in demo mode")
        val modelOption = startConfig.firstOrNull { it.category == com.anzhiyu.yuyucode.kit.model.ConfigOption.Category.MODEL }
        assertNotNull(modelOption)
        assertEquals("claude-sonnet-4-6", (modelOption!!.value as ConfigValue.Text).value)
        assertTrue((modelOption.choices?.size ?: 0) >= 2)

        val modeOption = startConfig.firstOrNull { it.category == com.anzhiyu.yuyucode.kit.model.ConfigOption.Category.MODE }
        assertNotNull(modeOption)
        assertEquals("ask", (modeOption!!.value as ConfigValue.Text).value)

        val codex = options.firstOrNull { it.agentId == "codex" }
        assertNotNull(codex)
        assertTrue(codex!!.startConfig().isNotEmpty())
    }

    @Test
    fun `cloudEnabled reads host settings cloud enabled flag and defaults to true for older hosts`() = runTest {
        val cloudOff = HostClient(FixtureChannel().respondJson("settings.get", """{ "cloud": { "enabled": false } }"""))
        val cloudOn = HostClient(FixtureChannel().respondJson("settings.get", """{ "cloud": { "enabled": true } }"""))
        val legacyHost = HostClient(FixtureChannel().respondJson("settings.get", """{ "general": {} }"""))

        assertFalse(cloudOff.cloudEnabled())
        assertTrue(cloudOn.cloudEnabled())
        assertTrue(legacyHost.cloudEnabled())
    }

    @Test
    fun `会话、请求回答、Git 与文件 RPC 方法名及显式 null 参数严格一致`() = runTest {
        val channel = FixtureChannel()
            .respondOk("sessions.rename")
            .respondOk("permissions.respond")
            .respondOk("market.answerPublish")
            .respondOk("projects.setWorktreeSettings")
            .respondJson(
                "git.fileDiff",
                """{ "path": "a.kt", "binary": false, "tooLarge": false, "oldText": "a", "newText": "b" }""",
            )
            .respondJson(
                "git.commitChanges",
                """
                {
                  "status": {
                    "projectPath": "/p",
                    "repo": { "root": "/p", "gitDir": "/p/.git" },
                    "head": { "branch": "main", "oid": "1234", "detached": false },
                    "upstream": { "name": "origin/main", "ahead": 1, "behind": 0 }
                  }
                }
                """.trimIndent(),
            )
            .respondJson(
                "media.read",
                """
                {
                  "kind": "granted",
                  "media": { "name": "shot.png", "kind": "image", "mimeType": "image/png", "size": 3, "width": 1, "height": 1 },
                  "offset": 0,
                  "length": 3,
                  "bytes": "${Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3))}"
                }
                """.trimIndent(),
            )
            .fail("sessions.refreshModels", "unknown_method", "not found")

        val client = HostClient(channel)

        // sessions.rename(null) 必须显式包含 title: null
        client.rename("s-1", null)
        assertEquals("sessions.rename", channel.lastRequest?.method)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("title"))

        // sessions.refreshModels 对旧主机 unknown_method 静默返回
        client.refreshModels("s-1")

        // sessions.attachEarly 传递 sessionId，对旧主机 unknown_method 静默返回
        val attachOkChannel = FixtureChannel().respondOk("sessions.attachEarly")
        HostClient(attachOkChannel).attachEarly("s-1")
        assertEquals("sessions.attachEarly", attachOkChannel.lastRequest?.method)
        assertEquals("s-1", attachOkChannel.lastRequest?.params?.str("sessionId"))
        val attachLegacyChannel = FixtureChannel().fail("sessions.attachEarly", "unknown_method", "not found")
        HostClient(attachLegacyChannel).attachEarly("s-1")

        // MCP 表单回答
        client.respondWithValues("s-1", "req-1", mapOf("env" to FormValue.Text("prod"), "dryRun" to FormValue.Bool(true)))
        val formParams = channel.lastRequest!!.params
        assertEquals("permissions.respond", channel.lastRequest?.method)
        assertEquals("prod", formParams["values"]!!.jsonObject.str("env"))
        assertEquals(true, formParams["values"]!!.jsonObject.bool("dryRun"))

        // 发布卡片确认
        client.answerPublish(
            sessionId = "s-1",
            entryId = "e-9",
            decision = MarketPublishEntry.Decision.CONFIRM,
            visibility = MarketPublishEntry.Visibility.EVERYONE,
            notes = "v1.0",
            handle = "kettu-labs",
        )
        assertEquals("market.answerPublish", channel.lastRequest?.method)
        assertEquals("public", channel.lastRequest?.params?.str("visibility"))

        // Worktree 设置保留 setup: null
        client.setWorktreeSettings("/p", ProjectWorktreeSettings(branchTemplate = "feat/{slug}", copy = listOf(".env"), setup = null))
        assertEquals(JsonNull, channel.lastRequest?.params?.get("settings")?.jsonObject?.get("setup"))

        // git.fileDiff 保留 oldPath/ref null
        val diff = client.fileDiff("/p", "a.kt", oldPath = null, ref = null)
        assertEquals("a.kt", diff.path)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("oldPath"))
        assertEquals(JsonNull, channel.lastRequest?.params?.get("ref"))

        // git.commitChanges 解包 status 字段
        val afterCommit = client.gitCommitChanges("/p", "feat: test", listOf("a.kt"))
        assertEquals(1, afterCommit.upstream?.ahead)

        // media.read 解码 Base64 字节
        val media = client.readMedia("/p", "shot.png")
        assertTrue(media is com.anzhiyu.yuyucode.kit.model.MediaRead.Granted)
        assertEquals(3, (media as com.anzhiyu.yuyucode.kit.model.MediaRead.Granted).bytes.size)
    }

    @Test
    fun `removeAgent sends only an explicitly confirmed login`() = runTest {
        val channel = FixtureChannel().respondOk("settings.removeAgent")
        val client = HostClient(channel)
        client.removeAgent("a", trash = false, expectedLoginId = "workspace")
        assertEquals("workspace", channel.lastRequest?.params?.str("expectedLoginId"))
        client.removeAgent("a", trash = false)
        assertNull(channel.lastRequest?.params?.get("expectedLoginId"))
    }

    @Test
    fun `设置、记忆、诊断报告、Sharing、Marketplace、Plugins、Tasks、Routines、终端与设备 RPC 编解码正确`() = runTest {
        val zipBytes = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
        val channel = FixtureChannel()
            .respondJson(
                "settings.update",
                """
                {
                  "general": { "sessionTitles": false },
                  "agents": {},
                  "addedAgents": [],
                  "disabledAgents": [],
                  "proxy": { "mode": "environment" },
                  "terminal": {},
                  "git": { "backgroundFetch": true },
                  "mcp": { "kettu": { "off": [] } },
                  "startModes": {},
                  "updates": { "automatic": "notify" },
                  "usage": { "fromComputer": true },
                  "remote": { "enabled": true, "direct": { "enabled": true, "port": 47123, "addresses": [] }, "terminal": false, "relay": true }
                }
                """.trimIndent(),
            )
            .respondJson(
                "host.report",
                """
                {
                  "ok": true,
                  "ref": "rpt-1",
                  "size": 4,
                  "files": [{ "path": "host.log", "size": 4 }],
                  "zip": "${Base64.getEncoder().encodeToString(zipBytes)}"
                }
                """.trimIndent(),
            )
            .respondJson("sharing.publish", """{ "failed": "storage_full", "message": "quota exceeded" }""")
            .respondJson("memory.save", """{ "id": "m-1", "title": "偏好", "description": "中文注释", "body": "全中文", "createdAt": 1, "updatedAt": 1 }""")
            .respondJson("usage.total", """{ "total": 1200, "byAgent": { "claude-code": 1200 }, "requests": 4, "turns": 2, "cost": 0.05, "unpricedTokens": 0, "cacheSaved": 0.01 }""")
            .fail("plugins.list", "unknown_method", "unknown")
            .respondJson("plugins.setSetting", """{ "id": "p-1", "source": { "kind": "kettu", "id": "abcdefghij" }, "contents": { "name": "demo" } }""")
            .respondJson("workflows.pin", """{ "id": "wf-1", "name": "Review", "source": "user", "approval": "approved", "hash": "h1" }""")
            .respondJson("routines.create", """{ "id": "rt-1", "name": "晨检", "prompt": "检查构建", "agentId": "claude-code", "trigger": { "kind": "schedule", "schedule": { "kind": "weekly", "days": [1,2,3,4,5], "time": "09:00" } } }""")
            .respondJson("routines.update", """{ "id": "rt-1", "name": "晚检", "prompt": "检查构建", "agentId": "claude-code", "trigger": { "kind": "schedule", "schedule": { "kind": "weekly", "days": [1,2,3,4,5], "time": "09:00" } } }""")
            .respondJson("terminals.create", """{ "id": "term-1", "projectPath": "/p", "shell": "zsh", "title": "zsh", "busy": false, "createdAt": 100 }""")
            .respond("terminals.takeOver", JsonPrimitive(true))
            .respondJson("devices.environment", """{ "platform": "darwin", "ios": true, "iosStream": true, "android": true, "problems": [] }""")
            .respondOk("devices.input")
            .respondJson("devices.appearance", """{ "appearance": "dark" }""")

        val client = HostClient(channel)

        // HostSettingsPatch 链式合并与显式 null
        val patch = HostSettingsPatch()
            .sessionTitles(false)
            .worktreeRoot(null)
            .hostName("Studio").allowUserForwards(true)
            .automaticUpdates("notify")
        val updated = client.updateHostSettings(patch)
        assertFalse(updated.general.sessionTitles)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("patch")?.jsonObject?.get("git")?.jsonObject?.get("worktreeRoot"))
        assertNull(channel.lastRequest?.params?.get("disabledAgentIds"))

        val disable = HostSettingsPatch().disabledAgents(listOf("claude-code", "codex"))
        client.updateHostSettings(disable, disabledAgentIds = listOf("codex"))
        val edit = channel.lastRequest!!.params
        assertEquals(JsonArray(listOf(JsonPrimitive("codex"))), edit["disabledAgentIds"])
        assertEquals(disable.json, edit["patch"])

        // 诊断报告 ZIP 解码
        val report = client.buildReport("crash", ReportRange.TODAY, listOf(ReportExtra.VERBOSE))
        assertEquals("rpt-1", report.ref)
        assertEquals(4, report.zip.size)

        // SharingFailureException 抛出
        val sharingErr = runCatching { HostClient(channel, cloudSharing = true).publish("art-1", 1, ShareAccess.PRIVATE) }.exceptionOrNull()
        assertTrue(sharingErr is SharingFailureException)
        assertEquals("storage_full", (sharingErr as SharingFailureException).reason)

        // Memory
        val entry = client.saveMemory(MemoryScope.Global, null, MemoryDraft("偏好", "中文注释", "全中文"))
        assertEquals("m-1", entry.id)

        // Usage
        val total = client.usageTotal(0.0, 1000.0)
        assertEquals(1200, total.total)

        // Plugins unknown_method returns structured reason and English diagnostic text.
        val pluginErr = runCatching { client.plugins() }.exceptionOrNull()
        assertTrue(pluginErr is HostRpcException)
        val pluginRpcErr = pluginErr as HostRpcException
        assertEquals(PluginsUnavailable.MESSAGE, pluginRpcErr.message)
        assertEquals(PluginsUnavailable.REASON, pluginRpcErr.reason)

        val plugin = client.setPluginSetting("p-1", "enabled", PluginSettingValue.BoolVal(true))
        assertEquals("p-1", plugin.id)

        // Workflow pinStep 显式 model/effort null
        client.pinWorkflowStep("wf-1", "build", StepPick(agentId = "claude-code", model = null, effort = null))
        assertEquals(JsonNull, channel.lastRequest?.params?.get("pick")?.jsonObject?.get("model"))

        // Routine create & update merge
        val routine = client.createRoutine(RoutineDraft(name = "晨检", prompt = "检查构建"))
        assertEquals("rt-1", routine.id)
        assertFalse("requestId" in channel.lastRequest!!.params)
        client.createRoutine(RoutineDraft(name = "晨检", prompt = "检查构建"), requestId = "req-routine-1")
        assertEquals("req-routine-1", channel.lastRequest?.params?.str("requestId"))
        client.updateRoutine("rt-1", listOf(RoutineChange.Name("晚检"), RoutineChange.Enabled(false)))
        val rtChanges = channel.lastRequest?.params?.get("changes")?.jsonObject
        assertEquals("晚检", rtChanges?.str("name"))
        assertEquals(false, rtChanges?.bool("enabled"))

        // TerminalClient
        val termClient = TerminalClient(channel)
        val term = termClient.create("/p", cols = 120, rows = 40)
        assertEquals("term-1", term.id)
        assertTrue(termClient.takeOver("term-1"))

        // MobileDeviceClient
        val devClient = MobileDeviceClient(channel)
        val env = devClient.environment()
        assertTrue(env.runsDevices)
        devClient.input("ios-sim:1", "s-1", MobileDeviceInput.Touch(MobileDeviceInput.TouchPhase.BEGIN, 1.5, -0.2, 0))
        val touchInput = channel.lastRequest?.params?.get("input")?.jsonObject
        assertEquals("1.0", touchInput?.get("x").toString())
        assertEquals("0.0", touchInput?.get("y").toString())
        assertEquals("dark", devClient.appearance("ios-sim:1", "s-1"))

        // 核验其他公共辅助函数
        assertTrue(isCloudflareToken("cf_valid_token_123"))
        assertFalse(isCloudflareToken("has space"))
        assertEquals(UsageScope.COMPUTER.rawValue, "computer")
        assertEquals(WorkflowSuggestion.Reply.START.rawValue, "start")
        assertEquals(UserContent.Text("hi").kindName, "text")
    }

    @Test
    fun `addAttachment sends raw bytes via binaryUploads placeholder instead of Base64 string`() = runTest {
        val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3)
        val channel = FixtureChannel().respondJson(
            "attachments.add",
            """{ "id": "att-1", "type": "image", "name": "shot.png", "mimeType": "image/png", "size": 11 }""",
        )
        val client = HostClient(channel)

        val attachment = client.addAttachment(
            bytes = pngBytes,
            mimeType = "image/png",
            name = "shot.png",
            thumb = null,
        )

        assertEquals("att-1", attachment.id)
        val recorded = channel.lastRequest!!
        assertEquals("attachments.add", recorded.method)
        assertEquals(JsonNull, recorded.params["thumb"])
        val source = recorded.params["source"]!!.jsonObject
        assertEquals(binaryUploadRef("bytes"), source["bytes"])
        assertEquals("image/png", source.str("mimeType"))
        assertEquals("shot.png", source.str("name"))
        assertArrayEquals(pngBytes, recorded.binaryUploads["bytes"])
    }

    @Test
    fun `readAttachment calls attachments read and decodes image bytes`() = runTest {
        val rawBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 7, 8, 9)
        val encoded = Base64.getEncoder().encodeToString(rawBytes)
        val channel = FixtureChannel().respondJson(
            "attachments.read",
            """{ "mimeType": "image/png", "bytes": "$encoded" }""",
        )
        val client = HostClient(channel)

        val blob = client.readAttachment("att-42")

        assertEquals("image/png", blob.mimeType)
        assertArrayEquals(rawBytes, blob.bytes)
        val recorded = channel.lastRequest!!
        assertEquals("attachments.read", recorded.method)
        assertEquals("att-42", recorded.params.str("id"))
    }

    @Test
    fun `respondToQuestions omits text when null or blank and includes trimmed text when present`() = runTest {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val client = HostClient(channel)

        client.respondToQuestions(
            sessionId = "s-1",
            requestId = "req-q1",
            answers = listOf(
                QuestionAnswer(question = 0, choices = listOf(1), text = null),
                QuestionAnswer(question = 1, choices = listOf(0, 2), text = "   "),
                QuestionAnswer(question = 2, choices = emptyList(), text = "  custom answer  "),
            ),
        )

        val recorded = channel.lastRequest!!
        assertEquals("permissions.respond", recorded.method)
        assertEquals("s-1", recorded.params.str("sessionId"))
        assertEquals("req-q1", recorded.params.str("requestId"))

        val answers = recorded.params["answers"]!!.jsonArray
        assertEquals(3, answers.size)

        val first = answers[0].jsonObject
        assertEquals(0, first.int("question"))
        assertEquals(listOf(JsonPrimitive(1)), first["choices"]!!.jsonArray.toList())
        assertFalse("text" in first, "null text must be omitted rather than serialized as null")

        val second = answers[1].jsonObject
        assertEquals(1, second.int("question"))
        assertEquals(listOf(JsonPrimitive(0), JsonPrimitive(2)), second["choices"]!!.jsonArray.toList())
        assertFalse("text" in second, "blank text must be omitted rather than sent")

        val third = answers[2].jsonObject
        assertEquals(2, third.int("question"))
        assertEquals(emptyList<JsonPrimitive>(), third["choices"]!!.jsonArray.toList())
        assertEquals("custom answer", third.str("text"))

        // Skipping all questions sends an empty answers array.
        client.respondToQuestions("s-1", "req-q2", emptyList())
        assertEquals(0, channel.lastRequest!!.params["answers"]!!.jsonArray.size)
    }

    @Test
    fun `respondToPermission omits null or blank note and includes trimmed note`() = runTest {
        val channel = FixtureChannel().respondOk("permissions.respond")
        val client = HostClient(channel)

        client.respondToPermission("s-1", "req-p1", "allow", note = null)
        assertFalse("note" in channel.lastRequest!!.params)

        client.respondToPermission("s-1", "req-p2", "allow", note = "   ")
        assertFalse("note" in channel.lastRequest!!.params)

        client.respondToPermission("s-1", "req-p3", "reject", note = "  keep planning  ")
        assertEquals("keep planning", channel.lastRequest!!.params.str("note"))
    }

    @Test
    fun `startTask omits optional undefined fields and keeps explicit nulls inside StepPick pins`() = runTest {
        val taskJson = """
            {
              "id": "tsk-1",
              "projectPath": "/p",
              "title": "Build",
              "workflowId": "wf-1",
              "workflowName": "Build",
              "text": "Ship it",
              "pace": "balanced",
              "workflow": { "name": "Build" },
              "workflowHash": "h1"
            }
        """.trimIndent()
        val channel = FixtureChannel().respondJson("tasks.start", taskJson)
        val client = HostClient(channel)

        // Minimal TaskStart: all optional nullable fields must be omitted, never serialized as null.
        client.startTask(
            TaskStart(
                projectPath = "/p",
                workflowId = "wf-1",
                text = "Ship it",
                agentId = "claude-code",
            ),
        )
        val minimal = channel.lastRequest!!.params
        assertEquals("/p", minimal.str("projectPath"))
        assertEquals("wf-1", minimal.str("workflowId"))
        assertEquals("Ship it", minimal.str("text"))
        assertFalse("pace" in minimal)
        assertEquals("claude-code", minimal.str("agentId"))
        assertFalse("title" in minimal)
        assertFalse("paceReason" in minimal)
        assertFalse("pins" in minimal)
        assertFalse("worktree" in minimal)
        assertFalse("from" in minimal)

        // With worktree (null branch omitted) and pins (explicit null model/effort preserved).
        client.startTask(
            TaskStart(
                projectPath = "/p",
                workflowId = "wf-1",
                text = "Ship it",
                title = "Release",
                pace = Pace.THOROUGH,
                paceReason = "Production fix",
                agentId = "claude-code",
                options = mapOf("model" to ConfigValue.Text("sonnet")),
                pins = mapOf("review" to StepPick(agentId = "codex", model = null, effort = null)),
                worktree = TaskStart.Worktree(base = "main", branch = null),
                from = TaskFrom(sessionId = "s-1"),
            ),
        )
        val full = channel.lastRequest!!.params
        assertEquals("Release", full.str("title"))
        assertEquals("thorough", full.str("pace"))
        assertEquals("Production fix", full.str("paceReason"))
        assertEquals("sonnet", full["options"]!!.jsonObject.str("model"))
        val reviewPin = full["pins"]!!.jsonObject["review"]!!.jsonObject
        assertEquals("codex", reviewPin.str("agentId"))
        assertEquals(JsonNull, reviewPin["model"])
        assertEquals(JsonNull, reviewPin["effort"])
        val worktree = full["worktree"]!!.jsonObject
        assertEquals("main", worktree.str("base"))
        assertFalse("branch" in worktree)
        assertEquals("s-1", full["from"]!!.jsonObject.str("sessionId"))
    }

    @Test
    fun `artifacts comment and marketplace updates keep explicit nulls required by host schema`() = runTest {
        val channel = FixtureChannel()
            .respondJson(
                "artifacts.comment",
                """
                {
                  "id": "th-1",
                  "anchor": { "version": 1, "path": "index.html", "page": null, "offset": null, "tag": null, "text": "", "missing": false },
                  "comments": []
                }
                """.trimIndent(),
            )
            .respondJson("settings.update", """{ "marketplace": { "mcp": [], "skills": [] } }""")
        val client = HostClient(channel)

        // artifacts.comment requires explicit null for page, page.name, offset, and tag.
        client.comment("art-1", CommentAnchor(version = 1, path = "index.html", page = CommentAnchor.Page(number = 2, name = null)), "Looks good")
        val anchorWithPage = channel.lastRequest!!.params["anchor"]!!.jsonObject
        assertEquals(JsonNull, anchorWithPage["offset"])
        assertEquals(JsonNull, anchorWithPage["tag"])
        assertEquals(JsonNull, anchorWithPage["page"]!!.jsonObject["name"])

        client.comment("art-1", CommentAnchor(version = 1, path = "index.html"), "Whole page")
        val anchorNoPage = channel.lastRequest!!.params["anchor"]!!.jsonObject
        assertEquals(JsonNull, anchorNoPage["page"])
        assertEquals(JsonNull, anchorNoPage["offset"])
        assertEquals(JsonNull, anchorNoPage["tag"])

        // marketplace.mcp and marketplace.skills require explicit version: null.
        client.editMarketServers(
            listOf(
                MarketServer(
                    id = "manual:12345678-1234-1234-1234-1234567890ab",
                    name = "demo",
                    title = "Demo",
                    source = "manual",
                    version = null,
                    spec = McpSpec(buildJsonObject { put("type", "http") }),
                    agents = MarketAgents.All,
                ),
            ),
        )
        val serverObj = channel.lastRequest!!.params["patch"]!!.jsonObject["marketplace"]!!.jsonObject["mcpEdit"]!!
            .jsonObject["put"]!!.jsonArray.single().jsonObject
        assertEquals(JsonNull, serverObj["version"])
        assertEquals("all", serverObj.str("agents"))

        client.editMarketSkills(
            listOf(
                MarketSkill(
                    id = "local:12345678-1234-1234-1234-1234567890ab",
                    name = "demo-skill",
                    description = "Demo",
                    source = "local",
                    origin = "/tmp/skill",
                    version = null,
                    agents = MarketAgents.Some(listOf("claude-code")),
                ),
            ),
        )
        val skillObj = channel.lastRequest!!.params["patch"]!!.jsonObject["marketplace"]!!.jsonObject["skillsEdit"]!!
            .jsonObject["put"]!!.jsonArray.single().jsonObject
        assertEquals(JsonNull, skillObj["version"])
        assertEquals(listOf(JsonPrimitive("claude-code")), skillObj["agents"]!!.jsonArray.toList())
    }

    @Test
    fun `projects update encodes built-in icon, emoji, explicit null reset, and omitted icon cleanly`() = runTest {
        val channel = FixtureChannel().handle("projects.update") { params ->
            val path = params.str("path") ?: "/work/app"
            val iconEl = params["icon"]
            buildJsonObject {
                put("path", path)
                put("name", params.str("name") ?: "app")
                if (iconEl != null && iconEl !is JsonNull) {
                    put("icon", iconEl)
                }
            }
        }
        val client = HostClient(channel)

        val setIcon = client.updateProjectIcon(
            "/work/app",
            ProjectIcon.Icon(ProjectIconName.Terminal, ProjectIconColor.Blue),
        )
        assertEquals("projects.update", channel.lastRequest?.method)
        assertEquals("/work/app", channel.lastRequest?.params?.str("path"))
        assertEquals(
            ProjectIcon.Icon(ProjectIconName.Terminal, ProjectIconColor.Blue).toWireJson(),
            channel.lastRequest?.params?.get("icon"),
        )
        assertEquals(ProjectIcon.Icon(ProjectIconName.Terminal, ProjectIconColor.Blue), setIcon.icon)

        val setEmoji = client.updateProjectIcon("/work/app", ProjectIcon.Emoji("🦊"))
        assertEquals(ProjectIcon.Emoji("🦊").toWireJson(), channel.lastRequest?.params?.get("icon"))
        assertEquals(ProjectIcon.Emoji("🦊"), setEmoji.icon)

        val reset = client.updateProjectIcon("/work/app", null)
        assertTrue(channel.lastRequest?.params?.containsKey("icon") == true)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("icon"))
        assertNull(reset.icon)

        val imageIcon = ProjectIcon.Image(
            value = "0123456789abcdef.png",
            dataUrl = "data:image/png;base64,iVBORw0KGgo=",
        )
        val setImage = client.updateProjectIcon("/work/app", imageIcon)
        assertEquals(imageIcon.toUpdateJson(), channel.lastRequest?.params?.get("icon"))
        assertEquals(imageIcon.withoutDataUrl(), setImage.icon)

        client.updateProject(path = "/work/app", name = FieldPatch.Set("Renamed"))
        assertFalse(channel.lastRequest?.params?.containsKey("icon") == true)
        assertEquals("Renamed", channel.lastRequest?.params?.str("name"))
    }

    @Test
    fun `sessions rewind and putBack encode protocol parameters and round-trip through FixtureChannel demo`() = runTest {
        val channel = FixtureChannel.demo()
        val client = HostClient(channel)

        val agents = client.agents()
        assertEquals(true, agents.first { it.id == "claude-code" }.capabilities?.rewind)
        assertEquals(true, agents.first { it.id == "codex" }.capabilities?.rewind)

        val draft = listOf(UserContent.Text("unfinished draft"))
        val rewoundContent = client.rewind("sess-demo-1", "e-1", draft)
        assertEquals("sessions.rewind", channel.lastRequest?.method)
        assertEquals("sess-demo-1", channel.lastRequest?.params?.str("sessionId"))
        assertEquals("e-1", channel.lastRequest?.params?.str("entryId"))
        assertEquals("unfinished draft", channel.lastRequest?.params?.get("draft")!!.jsonArray[0].jsonObject.str("text"))
        assertTrue(rewoundContent.isNotEmpty())

        val afterRewindSnap = client.snapshot("sess-demo-1")
        val afterRewindState = com.anzhiyu.yuyucode.kit.model.ThreadState.fromSnapshot(afterRewindSnap)
        assertTrue(afterRewindState.entries.isEmpty())
        assertEquals(1, afterRewindState.session.rewound?.turns)

        val restoredDraft = client.putBack("sess-demo-1")
        assertEquals("sessions.putBack", channel.lastRequest?.method)
        assertEquals("sess-demo-1", channel.lastRequest?.params?.str("sessionId"))
        assertEquals(listOf(UserContent.Text("unfinished draft")), restoredDraft)

        val afterPutBackSnap = client.snapshot("sess-demo-1")
        val afterPutBackState = com.anzhiyu.yuyucode.kit.model.ThreadState.fromSnapshot(afterPutBackSnap)
        assertEquals(2, afterPutBackState.entries.size)
        assertNull(afterPutBackState.session.rewound)
    }

    @Test
    fun `MediaRead fromJson decodes RemoteChannel $bytes Base64Url stream objects, Base64 strings, and Buffer payloads`() = runTest {
        // Bytes chosen so Base64Url.encode produces both '-' and '_' without '=' padding.
        val expected = byteArrayOf(
            0x89.toByte(), 0x50, 0x4E,
            0xFB.toByte(), 0xEF.toByte(), 0xFF.toByte(),
            0x47, 0x01,
        )
        val encodedUrl = Base64Url.encode(expected)
        assertTrue('-' in encodedUrl && '_' in encodedUrl, "Expected URL-safe Base64 characters in $encodedUrl")

        val streamChannel = FixtureChannel().respondJson(
            "media.read",
            """
            {
              "kind": "granted",
              "media": { "name": "preview.png", "kind": "image", "mimeType": "image/png", "size": ${expected.size}, "width": 2, "height": 2 },
              "offset": 0,
              "length": ${expected.size},
              "bytes": { "${'$'}bytes": "$encodedUrl", "size": ${expected.size} }
            }
            """.trimIndent(),
        )
        val fromStream = HostClient(streamChannel).readMedia("/work/app", "preview.png")
        assertTrue(fromStream is MediaRead.Granted)
        val grantedStream = fromStream as MediaRead.Granted
        assertEquals("preview.png", grantedStream.media.name)
        assertEquals(0, grantedStream.offset)
        assertEquals(expected.size, grantedStream.length)
        assertArrayEquals(expected, grantedStream.bytes)

        val bufferJson = YuyuJson.parseToJsonElement(
            """
            {
              "kind": "granted",
              "media": { "name": "buf.png", "kind": "image", "mimeType": "image/png", "size": 3 },
              "offset": 0,
              "length": 3,
              "bytes": { "type": "Buffer", "data": [137, 80, 78] }
            }
            """.trimIndent(),
        ).jsonObject
        val fromBuffer = MediaRead.fromJson(bufferJson) as MediaRead.Granted
        assertArrayEquals(byteArrayOf(0x89.toByte(), 0x50, 0x4E), fromBuffer.bytes)

        val plainB64Json = YuyuJson.parseToJsonElement(
            """
            {
              "kind": "granted",
              "media": { "name": "plain.png", "kind": "image", "mimeType": "image/png", "size": ${expected.size} },
              "offset": 0,
              "length": ${expected.size},
              "bytes": "${Base64.getEncoder().encodeToString(expected)}"
            }
            """.trimIndent(),
        ).jsonObject
        val fromPlain = MediaRead.fromJson(plainB64Json) as MediaRead.Granted
        assertArrayEquals(expected, fromPlain.bytes)

        val emptyStreamJson = YuyuJson.parseToJsonElement(
            """
            {
              "kind": "granted",
              "media": { "name": "empty.png", "kind": "image", "mimeType": "image/png", "size": 0 },
              "offset": 0,
              "length": 0,
              "bytes": { "${'$'}bytes": "", "size": 0 }
            }
            """.trimIndent(),
        ).jsonObject
        val fromEmpty = MediaRead.fromJson(emptyStreamJson) as MediaRead.Granted
        assertEquals(0, fromEmpty.bytes.size)

        for (badBytes in listOf("""{}""", """{ "${'$'}bytes": "!!!not-base64!!!" }""", """null""", """123""")) {
            val badJson = YuyuJson.parseToJsonElement(
                """
                {
                  "kind": "granted",
                  "media": { "name": "bad.png", "kind": "image", "mimeType": "image/png", "size": 3 },
                  "offset": 0,
                  "length": 3,
                  "bytes": $badBytes
                }
                """.trimIndent(),
            ).jsonObject
            val err = assertThrows(HostRpcException::class.java) { MediaRead.fromJson(badJson) }
            assertEquals("internal", err.code)
        }
    }

    @Test
    fun `ShareAccessCode validates normalizes generates and HostClient sends custom codes`() = runTest {
        assertEquals("demo2026", ShareAccessCode.normalize("  Demo2026  "))
        assertEquals("i0l1", ShareAccessCode.parse("i0l1"))
        assertEquals("demo2026", ShareAccessCode.parse("  Demo2026  "))
        assertEquals("projectalpha2026", ShareAccessCode.parse("ProjectAlpha2026"))

        for (bad in listOf("", "   ", "abc", "a".repeat(17), "demo-2026", "ab cd", "demo!", "测试测试")) {
            assertNull(ShareAccessCode.parse(bad), "Expected null for $bad")
        }

        val allowed = "23456789abcdefghjkmnpqrstuvwxyz".toSet()
        repeat(20) {
            val code = ShareAccessCode.random()
            assertEquals(4, code.length)
            assertTrue(code.all { it in allowed })
            assertEquals(code, ShareAccessCode.parse(code))
        }

        val statusJson = """
            {
              "status": {
                "kettu": { "account": { "email": "a@example.com" }, "storage": { "used": 120, "limit": 1000 } },
                "cloudflare": null,
                "published": [
                  {
                    "id": "art_1",
                    "url": "https://k7f2q9xm3a.kettu.page/",
                    "version": 2,
                    "publishedAt": 1,
                    "target": "kettu",
                    "otherAccount": false,
                    "accountEmail": null,
                    "access": "code",
                    "code": "projectalpha2026",
                    "codeLocked": false
                  }
                ],
                "auto": { "enabled": false, "blocked": [] }
              }
            }
        """.trimIndent()
        val channel = FixtureChannel()
            .respondJson("sharing.publish", statusJson)
            .respondJson("sharing.setAccess", statusJson)
            .respondJson("sharing.setCode", statusJson)
        val client = HostClient(channel)

        val published = client.publish("art_1", 2, ShareAccess.CODE, code = "demo2026")
        assertEquals("projectalpha2026", published.page("art_1")?.code)
        assertEquals("sharing.publish", channel.lastRequest?.method)
        assertEquals("demo2026", channel.lastRequest?.params?.str("code"))
        assertEquals("code", channel.lastRequest?.params?.str("access"))

        client.publish("art_1", 2, ShareAccess.PUBLIC, code = "ignored")
        assertNull(channel.lastRequest?.params?.get("code"))
        assertEquals("public", channel.lastRequest?.params?.str("access"))

        client.setShareAccess("art_1", ShareAccess.CODE, code = "launch01")
        assertEquals("sharing.setAccess", channel.lastRequest?.method)
        assertEquals("launch01", channel.lastRequest?.params?.str("code"))

        client.setShareCode("art_1", "projectalpha2026")
        assertEquals("sharing.setCode", channel.lastRequest?.method)
        assertEquals("art_1", channel.lastRequest?.params?.str("id"))
        assertEquals("projectalpha2026", channel.lastRequest?.params?.str("code"))
    }

    private val UserContent.kindName: String
        get() = when (this) {
            is UserContent.Text -> "text"
            is UserContent.Ref -> "ref"
            is UserContent.Command -> "command"
        }
}
