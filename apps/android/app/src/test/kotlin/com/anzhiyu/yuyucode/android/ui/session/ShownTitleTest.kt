package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.ui.bots.syntheticBotWorkToolEntry
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

/** Titles that a computer set to English wrote, in an app that shows Chinese. */
class ShownTitleTest {
    private val shownBefore = HostMessage.showsChinese

    @BeforeEach
    fun showChinese() {
        HostMessage.showsChinese = { true }
    }

    @AfterEach
    fun restoreLanguage() {
        HostMessage.showsChinese = shownBefore
    }

    private fun json(text: String): JsonObject = YuyuJson.parseToJsonElement(text).jsonObject

    private fun tool(json: JsonObject) = (ThreadEntry.fromJson(json) as ThreadEntry.Tool).entry

    @Test
    fun `words the title of a request`() {
        val network = json(
            """
            {"kind": "tool", "id": "t:1", "toolKind": "execute", "status": "pending",
             "title": "https network access to example.com",
             "titleTemplate": {"key": "codex.approval.networkTitle",
                               "params": {"protocol": "https", "host": "example.com"}}}
            """,
        )
        val asked = tool(network)
        assertEquals("https 网络访问 example.com", asked.displayTitle)
        assertEquals(asked.displayTitle, ToolNames.resolve(asked, done = false).target)
        // Execute requests without command text never pass the title off as the command; it stays in agentWords.
        assertEquals(listOf(asked.displayTitle), buildPermissionRequestPresentation(asked).agentWords)
        val otherTool = tool(JsonObject(network + json("""{"toolKind": "other"}""")))
        assertEquals(asked.displayTitle, buildPermissionRequestPresentation(otherTool).headline)

        // The agent has named the call since.
        val named = tool(JsonObject(network + json("""{"title": "Run curl example.com", "titleTemplate": null}""")))
        assertEquals("Run curl example.com", named.displayTitle)
    }

    @Test
    fun `words the title of a request that a Bot passes on`() {
        val sent = json(
            """
            {"kind": "bot_work_request", "id": "e:1", "workSessionId": "s:2", "toolKind": "other",
             "toolTitle": "Linear needs some details",
             "toolTitleTemplate": {"key": "elicitation.formTitle", "params": {"server": "Linear"}}}
            """,
        )
        val relayed = (ThreadEntry.fromJson(sent) as ThreadEntry.BotWorkRequest).entry
        assertEquals("Linear 需要一些信息", relayed.displayTitle)
        assertEquals(relayed.displayTitle, syntheticBotWorkToolEntry(relayed).displayTitle)
    }

    @Test
    fun `words what a Bot's work waits on`() {
        fun request(title: String, template: String) = YuyuJson.decodeFromString<BotRequest>(
            """
            {"id": "w:1", "botId": "b:1", "status": "waiting_user",
             "waitingTitle": $title, "waitingTitleTemplate": $template}
            """,
        )

        val plan = """{"key": "bot.work.reviewPlan", "params": {"title": "Cache the rates"}}"""
        val form = """{"key": "elicitation.formTitle", "params": {"server": "Linear"}}"""
        val asksForForm = """{"key": "joined.dot", "params": {"first": "Linear", "rest": $form}}"""
        assertEquals("审阅计划 · Cache the rates", request("\"Review plan · Cache the rates\"", plan).shownWaitingTitle)
        assertEquals(
            "Linear · Linear 需要一些信息",
            request("\"Linear · Linear needs some details\"", asksForForm).shownWaitingTitle,
        )
        // The computer clears the title alone.
        assertNull(request("null", plan).shownWaitingTitle)
        assertEquals("Something new", request("\"Something new\"", """{"key": "bot.work.newer"}""").shownWaitingTitle)
        assertEquals("git push --force", request("\"git push --force\"", "null").shownWaitingTitle)
    }
}
