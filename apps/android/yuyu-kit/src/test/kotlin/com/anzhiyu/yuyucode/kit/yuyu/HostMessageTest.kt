package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.marketPublished
import com.anzhiyu.yuyucode.kit.client.reportCommunity
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionResult
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.WorkflowProblem
import com.anzhiyu.yuyucode.kit.push.HostAttention
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/** What a computer set to English sends, on a phone in Chinese. */
class HostMessageTest {
    private val shownBefore = HostMessage.showsChinese

    @AfterEach
    fun restoreLanguage() {
        HostMessage.showsChinese = shownBefore
    }

    private fun inChinese(body: () -> Unit) = inLanguage(true, body)

    private fun inEnglish(body: () -> Unit) = inLanguage(false, body)

    private fun inLanguage(chinese: Boolean, body: () -> Unit) {
        HostMessage.showsChinese = { chinese }
        body()
    }

    private fun json(text: String): JsonObject = ModelJson.parseToJsonElement(text) as JsonObject

    private operator fun JsonObject.plus(changes: String): JsonObject = JsonObject(toMap() + json(changes))

    private inline fun <reified T> decode(json: JsonElement): T = ModelJson.decodeFromJsonElement(json)

    private val offline = json(
        """
        {"kind": "notice", "id": "n:1", "severity": "error", "cause": "turn_failed", "failureKind": "offline",
         "title": "Could not reach DeepSeek",
         "description": "Check the network or proxy, then choose Retry. You can also pick another route in Settings › Model providers › DeepSeek.\nHTTP 502 · Bad gateway",
         "titleTemplate": {"key": "turnFailure.offline.title", "params": {"provider": "DeepSeek", "model": "chat"}},
         "descriptionTemplate": {"key": "turnFailure.offline.next", "params": {"provider": "DeepSeek", "model": "chat"}},
         "routeTemplate": {"key": "turnFailure.offline.route", "params": {"provider": "DeepSeek", "model": "chat"}},
         "link": null, "detail": "HTTP 502 · Bad gateway"}
        """,
    )

    @Test
    fun `words a failure and follows a switch of language`() {
        val entry = decode<NoticeEntry>(offline)
        val link = decode<NoticeEntry>(
            offline + """{"routeTemplate": null, "link": "https://platform.deepseek.com/top_up"}""",
        )
        inChinese {
            assertEquals("连不上 DeepSeek", entry.shownTitle)
            assertEquals(
                "检查网络或代理后点「重试」。也可以在「设置 › 模型服务商 › DeepSeek」里换一条线路。\nHTTP 502 · Bad gateway",
                entry.shownDescription,
            )
            assertEquals(
                "检查网络或代理后点「重试」。\nhttps://platform.deepseek.com/top_up\nHTTP 502 · Bad gateway",
                link.shownDescription,
            )
        }
        inEnglish {
            assertEquals(entry.title, entry.shownTitle)
            assertEquals(entry.description, entry.shownDescription)
        }
    }

    @Test
    fun `keeps the computer's words for what it cannot word`() {
        val entries = listOf(
            // An older computer, and a notice updated to one without templates.
            """{"titleTemplate": null, "descriptionTemplate": null, "routeTemplate": null, "detail": null}""",
            // A newer computer's messages.
            """{"titleTemplate": {"key": "turnFailure.melted.title"}, "descriptionTemplate": {"key": "turnFailure.melted.next"}}""",
            """{"titleTemplate": {"key": "turnFailure.offline.title"}, "routeTemplate": {"key": "turnFailure.offline.route"}}""",
            """{"titleTemplate": "turnFailure.offline.title", "descriptionTemplate": {"params": {"provider": "DeepSeek"}}}""",
        ).map { decode<NoticeEntry>(offline + it) }
        val bare = decode<NoticeEntry>(json("""{"id": "n:2", "severity": "error", "title": "The turn failed"}"""))
        inChinese {
            for (entry in entries) {
                assertEquals(entry.title, entry.shownTitle)
                assertEquals(entry.description, entry.shownDescription)
            }
            assertEquals("The turn failed", bare.shownTitle)
            assertNull(bare.shownDescription)
        }
    }

    @Test
    fun `words a notification`() {
        val ended = json(
            """
            {"kind": "turn-ended", "sessionId": "s-1",
             "title": "Fix login · done", "titleTemplate": {"key": "attention.done", "params": {"title": "Fix login"}},
             "body": "Tests pass. 1,234 files changed.",
             "bodyTemplate": {"key": "attention.withChanges", "params": {"text": "Tests pass.", "count": 1234}}}
            """,
        )
        fun attention(json: JsonObject): HostAttention =
            HostAttention.fromEvent(JsonObject(mapOf("type" to JsonPrimitive("attention"), "attention" to json)))!!

        inChinese {
            val shown = attention(ended)
            assertEquals("Fix login · 已完成", shown.title)
            assertEquals("Tests pass.改动了 1,234 个文件。", shown.body)
            val newer = attention(ended + """{"bodyTemplate": {"key": "attention.melted"}}""")
            assertEquals("Tests pass. 1,234 files changed.", newer.body)
        }
        inEnglish {
            val one = """{"bodyTemplate": {"key": "attention.withChanges", "params": {"text": "Tests pass.", "count": 1}}}"""
            assertEquals("Tests pass. 1 file changed.", attention(ended + one).body)
        }
    }

    @Test
    fun `names what an always-allow remembers`() {
        fun option(name: String, ruleMeta: String?): PendingPermission.Option {
            val option = json("""{"id": "allow-with-updates", "kind": "allow_always"}""") +
                """{"name": "$name"${ruleMeta?.let { ", \"ruleMeta\": $it" }.orEmpty()}}"""
            return decode(option)
        }

        fun claude(place: String) = option(
            "Always allow `pnpm dev`, `pnpm test` in this project",
            """
            {"label": {"key": "permission.allowAlways"},
             "changes": [{"label": {"key": "permission.addRules"}, "place": {"key": "$place"},
                          "items": ["`pnpm dev`", "`pnpm test`"]}]}
            """,
        )
        fun write(mode: String) = option(
            "Always allow access to `/tmp` for this session; switch to Accept edits",
            """
            {"label": {"key": "permission.allowAlways"},
             "changes": [{"label": {"key": "permission.addDirectories"}, "place": {"key": "permission.place.session"},
                          "items": ["`/tmp`"]},
                         {"label": {"key": "permission.setMode", "params": {"mode": "$mode"}}}]}
            """,
        )
        val codex = option(
            "Always allow `git push`",
            """{"label": {"key": "codex.approval.allowPrefix", "params": {"command": "git push"}}}""",
        )
        val known = claude("permission.place.project")
        val newer = claude("permission.place.melted")
        val older = option("Always allow `pnpm dev` in this project", null)
        val writes = write("acceptEdits")
        inChinese {
            assertEquals("始终允许 `git push`", codex.wordedName)
            assertEquals("始终允许本项目中的 `pnpm dev`、`pnpm test`", known.wordedName)
            assertNull(newer.wordedName)
            assertNull(older.wordedName)
            assertEquals("始终允许在本会话中访问 `/tmp`；切换到 接受编辑", writes.wordedName)
            assertNull(write("melt").wordedName)
        }
        inEnglish {
            assertEquals(known.name, known.wordedName)
            assertEquals(writes.name, writes.wordedName)
        }
    }

    @Test
    fun `words a message inside another`() {
        fun near(limit: String) = decode<HostMessage>(
            json("""{"key": "planLimitNotice.near", "params": {"percent": "94", "limit": $limit}}"""),
        )

        val hours = """{"key": "planWindow.hours", "params": {"count": 3}}"""
        // What is inside may be newer than this version, or go on without end.
        val endless = (1..40).fold("\"5-hour\"") { inner, _ ->
            """{"key": "joined.comma", "params": {"first": "5-hour", "rest": $inner}}"""
        }
        val limits = listOf(
            """{"key": "planWindow.five_hour"}""" to "5 小时限额已用 94%",
            """{"key": "planWindowInText.scoped", "params": {"scope": "Relay ·", "window": $hours}}""" to
                "Relay · 3 小时限额已用 94%",
            "\"Credits\"" to "Credits限额已用 94%",
            """{"key": "planWindow.melted"}""" to null,
            endless to null,
            // Android has no words for a time in milliseconds.
            """{"key": "planLimitNotice.resetTime", "params": {"time": 4076395200000}}""" to null,
        )
        inChinese {
            for ((limit, text) in limits) assertEquals(text, near(limit).text)
        }
    }

    @Test
    fun `words the modes of an agent`() {
        val mode = decode<ConfigOption>(
            json(
                """
                {"id": "mode", "name": "Mode", "category": "mode", "type": "select", "value": "acceptEdits",
                 "choices": [
                     {"value": "acceptEdits", "name": "Accept edits",
                      "nameTemplate": {"key": "claude.mode.acceptEdits.name"},
                      "description": "Edits files freely; still asks before commands",
                      "descriptionTemplate": {"key": "claude.mode.acceptEdits.description"}},
                     {"value": "melt", "name": "Melt", "nameTemplate": {"key": "claude.mode.melt.name"}},
                     {"value": "architect", "name": "Architect", "description": "Plans first"}]}
                """,
            ),
        )
        val choices = mode.choices.orEmpty()
        inChinese {
            assertEquals("接受编辑", mode.shownChoiceName("acceptEdits"))
            // The others are a newer computer's, and one that the agent names itself.
            assertEquals(listOf("接受编辑", "Melt", "Architect"), choices.map { it.shownName })
            assertEquals(
                listOf("可直接修改文件；运行命令前仍会询问", null, "Plans first"),
                choices.map { it.shownDescription },
            )
        }
        inEnglish {
            assertEquals(choices.map { it.name }, choices.map { it.shownName })
            assertEquals(choices.map { it.description }, choices.map { it.shownDescription })
        }
    }

    @Test
    fun `words why a turn failed`() {
        val stopped = json(
            """
            {"reason": "failed", "endedAt": 10, "error": "Codex exited before finishing this turn: Exited with code 1.",
             "errorTemplate": {"key": "joined.detail", "params": {
                 "title": {"key": "notice.stopped.title", "params": {"agent": "Codex"}},
                 "detail": {"key": "notice.stopped.code", "params": {"code": 1}}}}}
            """,
        )
        val known = decode<LastTurn>(stopped)
        val own = decode<LastTurn>(stopped + """{"errorTemplate": null}""")
        inChinese {
            assertEquals("Codex 在本轮对话完成前退出了：进程已退出，退出码 1。", known.shownError)
            assertEquals(own.error, own.shownError)
        }
        inEnglish { assertEquals(known.error, known.shownError) }
    }

    @Test
    fun `words a mode that a plan starts in`() {
        val name = """"name": "Workspace access", "nameTemplate": {"key": "codex.mode.workspace-write.name"}"""
        val option = decode<PendingPermission.Option>(
            json(
                """
                {"id": "exit-plan-workspace-write", "kind": "allow_once", $name,
                 "description": "Ask for outside edits or network access",
                 "descriptionTemplate": {"key": "codex.mode.workspace-write.description"}}
                """,
            ),
        )
        val sent = json("""{"optionId": "exit-plan-workspace-write", "kind": "allow_once", $name}""")
        // The app keeps what it read, so it reads the answer again as it wrote it.
        val answer = decode<PermissionResult>(ModelJson.encodeToJsonElement(decode<PermissionResult>(sent)))
        inChinese {
            assertEquals("工作区访问", option.wordedName)
            assertEquals("可改工作区；改外部文件、联网需授权", option.shownDescription)
            assertEquals("工作区访问", (answer as PermissionResult.Answered).details?.shownName)
        }
    }

    @Test
    fun `words a Bot that waits for its computer`() {
        val request = json(
            """
            {"id": "w:1", "botId": "b:1", "status": "waiting_host", "targetHostName": "Studio",
             "summary": "Studio is offline. It starts once it is back online."}
            """,
        )
        val waiting = decode<BotRequest>(request)
        val started = decode<BotRequest>(request + """{"status": "running", "summary": "Reads the logs"}""")
        inChinese {
            assertEquals("Studio 不在线，上线后自动开始。", waiting.shownSummary)
            assertEquals("Reads the logs", started.shownSummary)
        }
    }

    @Test
    fun `words a refusal by its reason`() {
        fun refusal(message: String, data: String) =
            HostRpcException.fromHostError(json("""{"code": "busy", "message": "$message", "data": $data}"""), "")

        val busy = refusal(
            "The session is running",
            """{"status": "running", "reason": "session.busy", "params": {"status": "running"}}""",
        )
        val newer = refusal("The session is melting", """{"reason": "session.melting"}""")
        val older = refusal("The session is running", """{"status": "running"}""")
        // The Marketplace's name their text by the service's code, and an agent's have a number.
        val withdrawn = refusal("Its publisher withdrew this version", """{"code": "withdrawn", "problems": []}""")
        val unclear = refusal("The Marketplace answered 500", """{"code": "failed"}""")
        val agent = refusal("Not signed in", """{"code": -32000}""")
        inChinese {
            assertEquals("会话当前状态：正在运行", busy.message)
            assertEquals("The session is running", busy.hostMessage)
            assertEquals("The session is melting", newer.message)
            assertEquals("The session is running", older.message)
            assertEquals("这个版本已被撤回。", withdrawn.message)
            assertEquals("The Marketplace answered 500", unclear.message)
            assertEquals("Not signed in", agent.message)
        }
    }

    @Test
    fun `words the codes of work that failed`() {
        val job = json("""{"id": "r-1", "botId": "b-1", "status": "expired", "error": "No one answered within 24 hours."}""")
        val older = decode<BotRequest>(job)
        val request = decode<BotRequest>(job + """{"errorCode": "bot_no_answer", "errorParams": {"hours": 24}}""")
        val problem = decode<WorkflowProblem>(
            json(
                """
                {"at": "steps[0].id", "message": "must be kebab-case, up to 64 characters",
                 "code": "workflowFile.idFormat", "params": {"max": 64}}
                """,
            ),
        )
        val merge = decode<TaskNeed>(
            json(
                """
                {"kind": "end_merge", "stepId": "review", "conflicts": [],
                 "error": "The merge is not committed yet.", "errorCode": "merge_uncommitted"}
                """,
            ),
        ) as TaskNeed.EndMerge
        inChinese {
            assertEquals("24 小时内无人回应。", request.shownError)
            assertEquals("No one answered within 24 hours.", older.shownError)
            assertEquals("必须是用短横线连接的小写形式（kebab-case），最多 64 个字符", problem.shownMessage)
            assertEquals("请先解决合并冲突并提交，然后重试。", merge.shownError)
        }
    }

    @Test
    fun `asks the Marketplace in the shown language`() = runTest {
        val channel = FixtureChannel().respondOk("market.reportCommunity")
            .respondJson("market.published", """{"account": null}""")
        val client = HostClient(channel)
        HostMessage.showsChinese = { true }
        client.reportCommunity("l-1", "Broken")
        assertEquals(json("""{"id": "l-1", "message": "Broken", "locale": "zh-CN"}"""), channel.lastRequest?.params)
        // An older host refuses params on a request that takes none.
        client.marketPublished()
        assertEquals("market.published", channel.lastRequest?.method)
        assertEquals(JsonObject(emptyMap()), channel.lastRequest?.params)
    }

    @Test
    fun `decodes notice mcpServer leniently across known, unknown, missing, and bad shapes`() {
        val known = listOf(
            "held" to NoticeEntry.McpServer.Why.HELD,
            "key" to NoticeEntry.McpServer.Why.KEY,
            "sign-in" to NoticeEntry.McpServer.Why.SIGN_IN,
            "failed" to NoticeEntry.McpServer.Why.FAILED,
            "rate-limited" to NoticeEntry.McpServer.Why.OTHER,
        )
        for ((rawWhy, expectedWhy) in known) {
            val raw = json(
                """{"kind": "notice", "id": "n-$rawWhy", "severity": "warning", "title": "MCP notice", "mcpServer": {"id": "io.github.upstash/context7", "why": "$rawWhy"}}""",
            )
            val entry = (ThreadEntry.fromJson(raw) as ThreadEntry.Notice).entry
            assertEquals(NoticeEntry.McpServer("io.github.upstash/context7", expectedWhy), entry.mcpServer)
        }

        // Missing or non-string `why` still keeps a valid `id` as OTHER.
        for (extra in listOf(
            """{"mcpServer": {"id": "srv-a"}}""",
            """{"mcpServer": {"id": "srv-a", "why": 42}}""",
            """{"mcpServer": {"id": "srv-a", "why": null}}""",
        )) {
            val raw = json("""{"kind": "notice", "id": "n-fb", "severity": "warning", "title": "Notice"}""") + extra
            val entry = (ThreadEntry.fromJson(raw) as ThreadEntry.Notice).entry
            assertEquals(NoticeEntry.McpServer("srv-a", NoticeEntry.McpServer.Why.OTHER), entry.mcpServer)
        }

        // Missing field, malformed shapes, and empty/non-string ids never break notice decoding.
        val ignored = listOf(
            """{}""",
            """{"mcpServer": null}""",
            """{"mcpServer": "bad"}""",
            """{"mcpServer": 123}""",
            """{"mcpServer": []}""",
            """{"mcpServer": {"why": "held"}}""",
            """{"mcpServer": {"id": "", "why": "held"}}""",
            """{"mcpServer": {"id": "   ", "why": "key"}}""",
            """{"mcpServer": {"id": 123, "why": "sign-in"}}""",
        )
        for (extra in ignored) {
            val raw = json("""{"kind": "notice", "id": "n-none", "severity": "warning", "title": "Notice"}""") + extra
            val entry = (ThreadEntry.fromJson(raw) as ThreadEntry.Notice).entry
            assertNull(entry.mcpServer)
        }
    }
}
