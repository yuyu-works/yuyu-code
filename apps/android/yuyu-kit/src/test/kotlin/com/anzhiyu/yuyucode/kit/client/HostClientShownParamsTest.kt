package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessDecision
import com.anzhiyu.yuyucode.kit.model.ExtensionChangeEntry
import com.anzhiyu.yuyucode.kit.model.ProjectMcpEntry
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test

class HostClientShownParamsTest {

    private fun shownOf(channel: FixtureChannel): List<String>? =
        (channel.lastRequest?.params?.get("shown") as? JsonArray)?.mapNotNull {
            (it as? JsonPrimitive)?.content
        }

    @Test
    fun `answerBotChannelReply sends shown files on send and omits it on keep`() = runTest {
        val channel = FixtureChannel().respondJson("bots.channelReplyAnswer", """{"id":"b1","name":"Bot"}""")
        val client = HostClient(channel)

        client.answerBotChannelReply("b1", "rep-1", sendToChannel = true)
        assertEquals(listOf("files"), shownOf(channel))

        client.answerBotChannelReply("b1", "rep-1", sendToChannel = false)
        assertFalse("shown" in (channel.lastRequest?.params ?: emptyMap()))
    }

    @Test
    fun `answerBotChange sends shown tools on confirm and omits it on decline`() = runTest {
        val channel = FixtureChannel().respondOk("bots.answerChange")
        val client = HostClient(channel)

        client.answerBotChange("s1", "chg-1", BotChangeEntry.Decision.CONFIRM)
        assertEquals(listOf("tools"), shownOf(channel))

        client.answerBotChange("s1", "chg-1", BotChangeEntry.Decision.DECLINE)
        assertFalse("shown" in (channel.lastRequest?.params ?: emptyMap()))
    }

    @Test
    fun `answerBotTargetAccess sends shown handoff on allow and omits it on decline`() = runTest {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)

        client.answerBotTargetAccess("s1", "e1", BotTargetAccessDecision.ALLOW_ONCE)
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess("s1", "e1", BotTargetAccessDecision.ALLOW_PERMANENT)
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess("s1", "e1", BotTargetAccessDecision.DECLINE)
        assertFalse("shown" in (channel.lastRequest?.params ?: emptyMap()))
    }

    @Test
    fun `answerProjectMcp sends shown folderTrust on use or all and omits it on skip`() = runTest {
        val channel = FixtureChannel().respondOk("sessions.answerProjectMcp")
        val client = HostClient(channel)

        client.answerProjectMcp("s1", "e1", ProjectMcpEntry.Choice.USE)
        assertEquals(listOf("folderTrust"), shownOf(channel))

        client.answerProjectMcp("s1", "e1", ProjectMcpEntry.Choice.ALL)
        assertEquals(listOf("folderTrust"), shownOf(channel))

        client.answerProjectMcp("s1", "e1", ProjectMcpEntry.Choice.SKIP)
        assertFalse("shown" in (channel.lastRequest?.params ?: emptyMap()))
    }

    @Test
    fun `answerExtensionChange sends shown allowedTools on confirm and omits it on decline`() = runTest {
        val channel = FixtureChannel().respondOk("market.answerExtensionChange")
        val client = HostClient(channel)

        client.answerExtensionChange("s1", "e1", ExtensionChangeEntry.Decision.CONFIRM)
        assertEquals(listOf("allowedTools"), shownOf(channel))

        client.answerExtensionChange("s1", "e1", ExtensionChangeEntry.Decision.DECLINE)
        assertFalse("shown" in (channel.lastRequest?.params ?: emptyMap()))
    }
}
