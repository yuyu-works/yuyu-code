package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import org.junit.jupiter.api.Assertions.assertEquals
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
}
