package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotView
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotChannelGrantCeilingTest {
    @Test
    fun `external channel picker caps at Commands unless already Full`() {
        val capped = listOf(BotGrantLevel.READ, BotGrantLevel.WRITE, BotGrantLevel.COMMANDS)
        assertEquals(capped, channelSelectableGrantLevels(BotGrantLevel.READ))
        assertEquals(capped, channelSelectableGrantLevels(BotGrantLevel.WRITE))
        assertEquals(capped, channelSelectableGrantLevels(BotGrantLevel.COMMANDS))
        assertEquals(
            listOf(BotGrantLevel.READ, BotGrantLevel.WRITE, BotGrantLevel.COMMANDS, BotGrantLevel.FULL),
            channelSelectableGrantLevels(BotGrantLevel.FULL),
        )
    }

    @Test
    fun `webhook permission pickers cap at Commands unless already Full`() {
        val file = java.io.File(
            "src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotEntriesAndWebhookScreens.kt",
        )
        org.junit.jupiter.api.Assertions.assertTrue(file.isFile)
        val text = file.readText()
        val fullUpToMatches = Regex("BotGrantLevel\\.upTo\\(BotGrantLevel\\.FULL\\)")
            .findAll(text)
            .toList()
        assertEquals(
            1,
            fullUpToMatches.size,
            "Only channelSelectableGrantLevels should reference BotGrantLevel.upTo(BotGrantLevel.FULL)",
        )
        for (fnName in listOf("fun BotWebhookDetailScreen(", "fun BotNewWebhookSheet(")) {
            val start = text.indexOf(fnName)
            org.junit.jupiter.api.Assertions.assertTrue(start >= 0, "$fnName not found")
            val next = text.indexOf("\n@Composable", start + 10).takeIf { it > start } ?: text.length
            val body = text.substring(start, next)
            org.junit.jupiter.api.Assertions.assertTrue(
                "channelSelectableGrantLevels(" in body,
                "$fnName must use channelSelectableGrantLevels(...)",
            )
        }
    }

    @Test
    fun `channel detail screen uses channel defaultReplyMode when binding has none`() {
        val file = java.io.File(
            "src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotEntriesAndWebhookScreens.kt",
        )
        assertTrue(file.isFile)
        val text = file.readText()
        assertTrue("binding?.replyMode ?: channel.defaultReplyMode" in text)
    }

    @Test
    fun `chat footer projects button opens Access settings when Bot has grants and legacy sheet otherwise`() {
        val withGrants = BotView(
            id = "bot-1",
            name = "Dev",
            grants = listOf(BotGrant.Project(hostId = null, path = "/repo", level = BotGrantLevel.WRITE)),
        )
        assertEquals(
            AppRoute.BotSettings(hostId = "h1", botId = "bot-1", tab = BotSettingsTab.Access),
            botChatProjectsRoute("h1", withGrants),
        )
        val emptyGrants = BotView(id = "bot-2", name = "Fresh", grants = emptyList())
        assertEquals(
            AppRoute.BotSettings(hostId = "h1", botId = "bot-2", tab = BotSettingsTab.Access),
            botChatProjectsRoute("h1", emptyGrants),
        )
        val legacyBot = BotView(id = "bot-old", name = "Old", grants = null)
        assertNull(botChatProjectsRoute("h1", legacyBot))

        val chatFile = java.io.File(
            "src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotChatScreen.kt",
        )
        assertTrue(chatFile.isFile)
        val chatText = chatFile.readText()
        assertTrue("val accessRoute = botChatProjectsRoute(host.id, bot)" in chatText)
    }
}
