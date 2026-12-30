package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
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
    fun `answerBotTargetAccess sends handoffFullText only for allow_once all_projects read without paths or registerProject`() = runTest {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val client = HostClient(channel)

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            level = BotGrantLevel.READ,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff", "handoffFullText"), shownOf(channel))
        assertFalse("projectPaths" in (channel.lastRequest?.params ?: emptyMap()))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            level = BotGrantLevel.READ,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.SELECTED_PROJECTS,
            projectPaths = emptyList(),
            level = BotGrantLevel.READ,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            projectPaths = emptyList(),
            level = BotGrantLevel.READ,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            projectPaths = listOf("/repo"),
            level = BotGrantLevel.READ,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_PERMANENT,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            level = BotGrantLevel.READ,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            level = BotGrantLevel.WRITE,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.ALLOW_ONCE,
            projectMode = BotHostProjectMode.ALL_PROJECTS,
            level = BotGrantLevel.READ,
            registerProject = true,
            handoffFullTextShown = true,
        )
        assertEquals(listOf("handoff"), shownOf(channel))

        client.answerBotTargetAccess(
            sessionId = "s1",
            entryId = "e1",
            decision = BotTargetAccessDecision.DECLINE,
            handoffFullTextShown = true,
        )
        val declineParams = channel.lastRequest?.params ?: emptyMap()
        assertFalse("shown" in declineParams)
        assertFalse("projectMode" in declineParams)
        assertFalse("projectPaths" in declineParams)
        assertFalse("level" in declineParams)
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
