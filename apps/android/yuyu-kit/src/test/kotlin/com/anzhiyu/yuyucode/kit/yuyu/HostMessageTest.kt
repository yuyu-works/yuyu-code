package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.marketPublished
import com.anzhiyu.yuyucode.kit.client.reportCommunity
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.WorkflowProblem
import com.anzhiyu.yuyucode.kit.push.HostAttention
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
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
                "检查网络或代理后点「重试」。也可以在「设置 › 模型 API › DeepSeek」里换一条线路。\nHTTP 502 · Bad gateway",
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
}
