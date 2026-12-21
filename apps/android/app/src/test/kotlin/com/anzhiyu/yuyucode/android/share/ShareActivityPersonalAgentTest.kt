package com.anzhiyu.yuyucode.android.share

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.BotView

class ShareActivityPersonalAgentTest {

    @Test
    fun `hides personal agent share segment completely when no host advertises personal-agent-v1`() {
        val legacyHost = HostUiState(
            id = "h-legacy",
            name = "Old Mac",
            bots = listOf(BotView(id = "bot-1", name = "Dev")),
            supportsPersonalAgent = false,
            personalBotId = "bot-1",
        )
        assertFalse(shouldShowPersonalAgentShareSegment(listOf(legacyHost)))
        assertTrue(resolveShareBotTargets(listOf(legacyHost to true)).isEmpty())
    }

    @Test
    fun `orders personal agent first across online and offline capable hosts and allows offline submit`() {
        val assistant = BotView(id = "bot-me", name = "My Assistant", lastActivityAt = 100.0)
        val quotes = BotView(id = "bot-quote", name = "Quotes", lastActivityAt = 500.0)
        val offlineHost = HostUiState(
            id = "h-office",
            name = "Office Mac",
            bots = listOf(quotes, assistant),
            supportsPersonalAgent = true,
            personalBotId = "bot-me",
        )
        assertTrue(shouldShowPersonalAgentShareSegment(listOf(offlineHost)))
        val targets = resolveShareBotTargets(listOf(offlineHost to false))
        assertEquals(listOf("bot-me", "bot-quote"), targets.map { it.bot.id })
        assertTrue(targets.first().isPersonalAgent)
        assertFalse(targets.first().hostOnline)

        // Offline target can still submit ("Hand over" queues locally for reconnect).
        assertTrue(
            canSubmitShareSegment(
                copies = SharedCopies(),
                segment = ShareTargetSegment.PERSONAL_AGENT,
                selectedBot = targets.first(),
                selectedSession = null,
                selectedHostId = null,
                hasPayload = true,
            ),
        )
        // Still blocked while reading shared files or when payload is empty.
        assertFalse(
            canSubmitShareSegment(
                copies = null,
                segment = ShareTargetSegment.PERSONAL_AGENT,
                selectedBot = targets.first(),
                selectedSession = null,
                selectedHostId = null,
                hasPayload = true,
            ),
        )
        assertFalse(
            canSubmitShareSegment(
                copies = SharedCopies(),
                segment = ShareTargetSegment.PERSONAL_AGENT,
                selectedBot = targets.first(),
                selectedSession = null,
                selectedHostId = null,
                hasPayload = false,
            ),
        )
    }

    @Test
    fun `combines optional note with shared text quote and shared link cleanly`() {
        val link = extractSharedLinkPreview("https://example.com/quote", "Quote")
        assertEquals(
            "Need by 5pm\nhttps://example.com/quote",
            buildSharedDraftText(note = "Need by 5pm", sharedLink = link),
        )
        assertEquals(
            "Need by 5pm\n\nPlease update 200 units",
            buildSharedDraftText(
                note = "Need by 5pm",
                sharedLink = null,
                sharedQuote = "Please update 200 units",
            ),
        )
        assertEquals(
            "Please update 200 units",
            buildSharedDraftText(
                note = "",
                sharedLink = null,
                sharedQuote = "Please update 200 units",
            ),
        )
    }
}
