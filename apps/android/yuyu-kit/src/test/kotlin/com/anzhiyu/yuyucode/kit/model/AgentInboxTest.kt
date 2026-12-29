package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.agentInboxAnswer
import com.anzhiyu.yuyucode.kit.client.agentInboxListResponse
import com.anzhiyu.yuyucode.kit.client.agentInboxMute
import com.anzhiyu.yuyucode.kit.client.agentInboxRemoveSender
import com.anzhiyu.yuyucode.kit.client.agentInboxRestoreSender
import com.anzhiyu.yuyucode.kit.client.resumeInterrupted
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AgentInboxTest {
    private val details = """
        {"id":"m","sessionId":"s","routineId":"night","sender":{"kind":"routine","id":"night"},
        "kind":"report","renderKind":"question","title":"Passed","taskTitle":"Nightly",
        "finished":{"steps":41,"durationMs":2280000,"pullRequests":[
        {"url":"https://github.com/example/repo/pull/208","repo":"example/repo","number":208}]}}
    """.trimIndent()

    @Test
    fun decodesAndEncodesFullAgentInboxItemWithAllPreviewKinds() {
        val item = ModelJson.decodeFromString<AgentInboxItem>(
            """{"id":"m","sessionId":"s","taskId":"t","kind":"default_chosen","renderKind":"pick","title":"Choose",
                "unread":true,"options":[
                  {"id":"a","title":"A","preview":{"kind":"image","blob":"source"}},
                  {"id":"b","title":"B","recommended":true,"pros":["Higher contrast"],"cons":["Heavier"],
                   "preview":{"kind":"artifact","artifactId":"art","artifactVersion":2,"frame":"b"}},
                  {"id":"c","title":"C","preview":{"kind":"html","htmlBlob":"page","pngBlob":"preview"}}
                ],"facts":[{"label":"Key","value":"value","mono":true}],
                "link":{"label":"Store","url":"https://example.com"},"suggestions":["OK","Later"],
                "artifacts":[{"id":"art","title":"Notes","version":2}]}""",
        )
        assertEquals(AgentInboxKind.DEFAULT_CHOSEN, item.kind)
        assertEquals("b", item.recommendedOption?.id)
        assertTrue(item.hasVisualPreviews)
        assertEquals("source", item.options!![0].preview?.preferredImageBlob)
        assertEquals(2, item.options[1].preview?.artifactVersion)
        assertEquals(listOf("Higher contrast"), item.options[1].pros)
        assertEquals("preview", item.options[2].preview?.preferredImageBlob)
        assertEquals(2, item.artifacts?.first()?.version)
        assertEquals(item, ModelJson.decodeFromString<AgentInboxItem>(ModelJson.encodeToString(item)))
    }

    @Test
    fun decodesAgentInboxDoneFromDesktopStringOrArrayShapes() {
        fun done(answer: String, outcome: String, artifacts: String) = ModelJson.decodeFromString<AgentInboxItem>(
            """{"id":"x","sessionId":"s","kind":"report","renderKind":"approval","title":"Done","status":"done",
                "done":{"answer":$answer,"at":200,"outcome":$outcome,"artifacts":$artifacts}}""",
        ).done!!
        val single = done("\"approve\"", "\"Sent\"", """[{"id":"a","title":"Notes"}]""")
        assertEquals(AgentInboxAnswer.Approve, single.answer)
        assertEquals("Sent", single.outcomeText)
        assertEquals("Notes", single.artifacts?.single()?.title)
        val multi = done("""{"option":"retry","text":"Use port"}""", """["Restarted","Passed"]""", """["log"]""")
        assertEquals(AgentInboxAnswer.Response("retry", "Use port"), multi.answer)
        assertEquals("Restarted\nPassed", multi.outcomeText)
        assertEquals("log", multi.artifacts?.single()?.id)
    }

    @Test
    fun passesFinishedTrueAndCallsSenderMuteRemoveRestoreRPCs() = runTest {
        val sender = AgentInboxSender(AgentInboxSenderKind.ROUTINE, "night")
        val channel = FixtureChannel()
            .respondJson("agentInbox.list", """{"items":[$details],"muted":[]}""")
            .respondJson("agentInbox.mute", """{"muted":[{"kind":"routine","id":"night"}]}""")
            .respondJson("agentInbox.removeSender", """{"removedIds":["m"],"undoUntil":200000}""")
            .respondJson("agentInbox.restoreSender", """{"items":[$details]}""")
        val client = HostClient(channel)
        val response = client.agentInboxListResponse()
        assertEquals(JsonPrimitive(true), channel.lastRequest!!.params["finished"])
        assertEquals(emptyList<AgentInboxSender>(), response.muted)
        val item = response.items.single()
        assertEquals(sender, item.resolvedSender)
        assertEquals(41, item.finished?.steps)
        assertEquals(2280000.0, item.finished?.durationMs)
        assertEquals(208, item.finished?.pullRequests?.first()?.number)
        assertEquals(listOf(sender), client.agentInboxMute(sender, true))
        assertEquals(JsonPrimitive(true), channel.lastRequest!!.params["muted"])
        assertEquals(AgentInboxRemoveSenderResult(listOf("m"), 200000L), client.agentInboxRemoveSender(sender))
        assertEquals(listOf(item), client.agentInboxRestoreSender(sender))
        for (request in channel.recorded.drop(1)) {
            assertEquals(ModelJson.parseToJsonElement("""{"kind":"routine","id":"night"}"""), request.params["sender"])
        }
    }

    @Test
    fun decodesMutedInAgentInboxChangedEvent() {
        val event = HostEventMessage.fromJson(
            ModelJson.parseToJsonElement("""{"type":"agentInbox.changed","muted":[{"kind":"bot","id":"agent"}]}"""),
        ) as HostEventMessage.AgentInboxChanged
        assertEquals(listOf(AgentInboxSender(AgentInboxSenderKind.BOT, "agent")), event.payload.muted)
    }

    @Test
    fun olderHostsOmitSenderCapabilitiesAndOptionalQueueFlags() = runTest {
        val channel = FixtureChannel().handle("agentInbox.list") { params ->
            if (params.containsKey("finished")) throw HostRpcException("invalid_params", "finished")
            ModelJson.parseToJsonElement("""{"items":[$details]}""")
        }.respondJson("sessions.queue", """{"itemId":"q"}""")
            .respondJson("sessions.resumeInterrupted", """{"resumed":false}""")
        val client = HostClient(channel)
        val response = client.agentInboxListResponse()
        assertEquals(1, response.items.size)
        assertNull(response.muted)
        assertFalse("finished" in channel.lastRequest!!.params)
        assertFalse(client.resumeInterrupted("s"))
        client.queue("s", listOf(UserContent.Text("Go")))
        assertFalse("unarchive" in channel.lastRequest!!.params)
        client.queue("s", listOf(UserContent.Text("Resume")), requestId = "r", unarchive = true)
        assertEquals(JsonPrimitive(true), channel.lastRequest!!.params["unarchive"])
        assertEquals(JsonPrimitive("r"), channel.lastRequest!!.params["requestId"])
    }
}
