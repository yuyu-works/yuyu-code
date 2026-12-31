package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.BotChannelCapabilities
import com.anzhiyu.yuyucode.kit.model.BotChannelConnectionState
import com.anzhiyu.yuyucode.kit.model.BotChannelConnectionView
import com.anzhiyu.yuyucode.kit.model.BotChannelIdentity
import com.anzhiyu.yuyucode.kit.model.BotChannelMode
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotView
import java.io.File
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

    @Test
    fun `private Bot channel subtitle shows only you for 1-to-1 direct channels and Off private otherwise`() {
        val directConn = BotChannelConnectionView(
            id = "c1",
            botId = "b1",
            identity = BotChannelIdentity(id = "u1", label = "@helper_bot"),
            active = true,
            state = BotChannelConnectionState.CONNECTED,
        )
        val directCh = BotChannelView(
            channelKey = "plugin:tg:bot",
            pluginId = "tg",
            channelId = "bot",
            capabilities = BotChannelCapabilities(direct = true),
            mode = BotChannelMode.CONNECTIONS,
            connections = listOf(directConn),
        )
        val noDirectCh = directCh.copy(capabilities = BotChannelCapabilities(direct = false))
        val conflictCh = directCh.copy(connections = listOf(directConn.copy(conflict = true)))
        val sharedCh = directCh.copy(mode = BotChannelMode.SHARED, connections = null)

        assertEquals("@helper_bot", botSettingsChannelSubtitle(directCh, "b1", isPrivate = false, connected = true))
        assertEquals(
            "@helper_bot · ${YuyuStrings.t("only you")}",
            botSettingsChannelSubtitle(directCh, "b1", isPrivate = true, connected = true),
        )
        assertEquals(
            "${YuyuStrings.t("Connected")} · ${YuyuStrings.t("only you")}",
            botSettingsChannelSubtitle(
                directCh.copy(connections = listOf(directConn.copy(identity = null))),
                "b1",
                isPrivate = true,
                connected = true,
            ),
        )
        assertEquals(
            YuyuStrings.t("Off, private"),
            botSettingsChannelSubtitle(noDirectCh, "b1", isPrivate = true, connected = true),
        )
        assertEquals(
            YuyuStrings.t("Off, private"),
            botSettingsChannelSubtitle(sharedCh, "b1", isPrivate = true, connected = true),
        )
        assertEquals(
            YuyuStrings.t("Credential conflict"),
            botSettingsChannelSubtitle(conflictCh, "b1", isPrivate = true, connected = true),
        )
        assertEquals(
            YuyuStrings.t("Not connected"),
            botSettingsChannelSubtitle(sharedCh, "b1", isPrivate = true, connected = false),
        )
    }

    @Test
    fun `channel entry screen gates review-first immediate-reply note on choosesWhoAsks`() {
        val entriesFile = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotEntriesAndWebhookScreens.kt")
            .takeIf { it.exists() }
            ?: File("app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotEntriesAndWebhookScreens.kt")
        val text = entriesFile.readText()
        val expectedKey = "You, and people you set to “Act without asking” on the computer, are answered right away."
        assertTrue("replyMode == BotChannelReplyModes.REVIEW_FIRST && binding?.choosesWhoAsks == true" in text)
        assertTrue(expectedKey in text)
        val prev = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            assertEquals(expectedKey, YuyuStrings.t(expectedKey))
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("你问的，和你在电脑上设成「直接做」的人问的，答完就直接发回去。", YuyuStrings.t(expectedKey))
        } finally {
            YuyuStrings.currentLocale = prev
        }
    }
}
