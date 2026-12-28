package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.ui.overview.extractOverviewRecentMessages
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.model.AgentEntry
import com.anzhiyu.yuyucode.kit.model.GitHubReference
import com.anzhiyu.yuyucode.kit.model.PluginLinkDecl
import com.anzhiyu.yuyucode.kit.model.PluginRefSource
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.SessionSnapshot
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadState
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ReplyCardVisibilityTest {
    private val url = "https://demo.invalid/t/42"
    private val references = "fixture/example#42 $url"
    private val open = "```ui app\ntitle: 容量\nnote: 备注\n\n<div>HIDDEN42 $references</div>"
    private val code = "```kotlin\nprintln(123)\n```"
    private val reply = "普通文本\n$open\n```\n$code\n```ui chart\n|区|值|\n|A|1|\n```"
    private val entry = ThreadEntry.Agent(AgentEntry("answer", reply))

    private fun assertVisible(text: String) {
        for (word in listOf("容量", "普通文本", "println(123)")) assertTrue(word in text, word)
        for (word in listOf("HIDDEN42", "demo.invalid", "fixture/example#42")) assertFalse(word in text, word)
        assertEquals(1, Regex("备注").findAll(text).count())
    }

    @Test
    fun `hidden references yield no preview candidates and visible duplicates yield one of each`() = runTest {
        val sources = listOf(
            PluginRefSource(
                "demo", "demo", "Demo",
                links = listOf(PluginLinkDecl("ticket", listOf("https://demo.invalid/t/{id}"))),
            ),
        )
        // Only the in-memory channel records candidates. Never resolve a URL or start a preview.
        val channel = FixtureChannel().respondOk("git.issue").respondOk("plugins.linkCard")
        val timeline = Class.forName("com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItemsKt")
        val extract = timeline.getDeclaredMethod("extractGitHubReferences", String::class.java)
        extract.isAccessible = true
        suspend fun record(markdown: String) {
            val visible = ReplyCard.plain(markdown)
            val issues = (extract.invoke(null, visible) as List<*>).filterIsInstance<GitHubReference>().map { it.url }
            for (issue in issues) channel.request("git.issue", buildJsonObject { put("url", issue) })
            for (match in extractPluginLinkMatches(visible, sources, issues.toSet())) {
                channel.request("plugins.linkCard", buildJsonObject { put("url", match.url) })
            }
        }
        record(open)
        record(reply)
        assertTrue(channel.recorded.isEmpty())
        record("$reply\n$references\n$references")
        assertEquals(listOf("git.issue", "plugins.linkCard"), channel.recorded.map { it.method })
    }

    @Test
    fun `local session and Bot search fall back to visible content only`() = runTest {
        for (mode in listOf("offline", "empty", "error")) {
            val channel = FixtureChannel().handle("sessions.find") {
                if (mode == "error") error("fixture offline")
                buildJsonObject {}
            }
            val client = HostClient(channel)
            for (raw in listOf(reply, open)) {
                val loaded = listOf(ThreadEntry.Agent(AgentEntry("answer", raw, streaming = raw == open)))
                suspend fun find(q: String) = searchSessionFind(client, "s", q, mode != "offline", loaded).matchIds
                assertEquals(listOf("answer"), find("容量"))
                for (q in listOf("HIDDEN42", "demo.invalid", "fixture/example")) assertTrue(find(q).isEmpty())
                if (raw == reply) assertEquals(listOf("answer"), find("println"))
            }
            if (mode == "offline") assertTrue(channel.recorded.isEmpty())
        }
    }

    @Test
    fun `permission previews store the visible reply without changing the original`() = runTest {
        val store = RequestStore(this, hostById = { null })
        store.recordLastAgentText("host", "s", entry.entry.markdown)
        assertVisible(requireNotNull(store.state.value.lastAgentTextFor("host", "s")))
        assertEquals(reply, entry.entry.markdown)
    }

    @Test
    fun `handoff summarizes visible text before truncation`() {
        // Exercise the private, non-composable formatter without launching either delegation path.
        val sheets = Class.forName("com.anzhiyu.yuyucode.android.ui.session.SessionSheetsKt")
        val carry = sheets.declaredMethods.single { it.name == "buildCarriedContext" && it.parameterCount == 3 }
        carry.isAccessible = true
        val long = reply.replace("HIDDEN42", "HIDDEN42" + "x".repeat(520))
        val entries = listOf(ThreadEntry.Agent(AgentEntry("answer", long)))
        assertVisible(carry.invoke(null, null, null, entries) as String)
        assertEquals(long, entries.single().entry.markdown)
    }

    @Test
    fun `overview and Markdown use plain cards while JSON keeps the original reply`() {
        val snapshot = SessionSnapshot(
            session = buildJsonObject {
                put("id", "s")
                put("agentId", "demo")
                put("projectPath", "/demo")
                put("status", "ready")
                put("createdAt", 1.0)
                put("updatedAt", 2.0)
            },
            entries = listOf(buildJsonObject {
                put("kind", "agent")
                put("id", "answer")
                put("markdown", reply)
            }),
            seq = 1,
        )
        val overview = extractOverviewRecentMessages(ThreadState.fromSnapshot(snapshot)).single().text
        assertEquals(ReplyCard.plain(reply), overview)
        assertVisible(overview)
        val markdown = buildSessionExportMarkdown("Title", "Host", "Agent", listOf(entry))
        assertVisible(markdown)
        assertTrue(code in markdown)
        val json = buildSessionExportJson("s", "Title", "Host", "demo", "Agent", listOf(entry))
        val messages = Json.parseToJsonElement(json).jsonObject.getValue("messages").jsonArray
        assertEquals(reply, messages.single().jsonObject.getValue("markdown").jsonPrimitive.content)
        assertEquals(reply, entry.entry.markdown)
    }
}
