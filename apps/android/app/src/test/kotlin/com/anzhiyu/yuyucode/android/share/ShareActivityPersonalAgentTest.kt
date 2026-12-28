package com.anzhiyu.yuyucode.android.share

import kotlinx.coroutines.launch
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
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
    fun `a computer still being reached is not called offline and takes work already`() {
        val host = HostUiState(
            id = "h-office",
            name = "Office Mac",
            bots = listOf(BotView(id = "bot-me", name = "My Assistant")),
            supportsPersonalAgent = true,
            personalBotId = "bot-me",
        )
        fun target(link: HostLinkVisual) =
            resolveShareBotTargets(listOf(host.copy(linkVisual = link) to (link == HostLinkVisual.Online))).single()

        assertTrue(target(HostLinkVisual.Connecting).hostConnecting)
        assertTrue(target(HostLinkVisual.Reconnecting).hostConnecting)
        assertFalse(target(HostLinkVisual.Offline).hostConnecting)
        assertFalse(target(HostLinkVisual.Failed).hostConnecting)
        assertFalse(target(HostLinkVisual.Online).hostConnecting)
        assertTrue(
            canSubmitShareSegment(
                copies = SharedCopies(),
                segment = ShareTargetSegment.PERSONAL_AGENT,
                selectedBot = target(HostLinkVisual.Connecting),
                selectedSession = null,
                selectedHostId = null,
                hasPayload = true,
            ),
        )
    }

    @Test
    fun `combines optional note with shared text quote and shared link cleanly`() {
        val link = extractSharedLinkPreview("https://example.com/quote", "Quote")
        assertEquals(
            "Need by 5pm\nQuote\nhttps://example.com/quote",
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

        // Switching from Personal Agent to Recent/New session preserves shared plain text (empty or annotated note).
        assertEquals(
            "Wang asked for 50 seats",
            resolveSharedSubmissionText(
                segment = ShareTargetSegment.RECENT_SESSION,
                note = "",
                sharedLink = null,
                initialText = "Wang asked for 50 seats",
                personalSegmentVisible = true,
            ),
        )
        assertEquals(
            "Please check pricing\n\nWang asked for 50 seats",
            resolveSharedSubmissionText(
                segment = ShareTargetSegment.NEW_SESSION,
                note = "Please check pricing",
                sharedLink = null,
                initialText = "Wang asked for 50 seats",
                personalSegmentVisible = true,
            ),
        )
        // Legacy mode (personalSegmentVisible = false) keeps note directly without duplicating text.
        assertEquals(
            "Wang asked for 50 seats",
            resolveSharedSubmissionText(
                segment = ShareTargetSegment.RECENT_SESSION,
                note = "Wang asked for 50 seats",
                sharedLink = null,
                initialText = "Wang asked for 50 seats",
                personalSegmentVisible = false,
            ),
        )
    }

    @Test
    fun `promoting shared file preserves original cache copy and immediate failure leaves no orphan outbox row`() = kotlinx.coroutines.test.runTest {
        val root = java.nio.file.Files.createTempDirectory("yuyu-share-promote").toFile()
        try {
            val cacheRoot = java.io.File(root, "shared-in")
            val persistentRoot = java.io.File(root, "pending-share-files")
            val srcDir = java.io.File(cacheRoot, "copy-1").apply { mkdirs() }
            val srcFile = java.io.File(srcDir, "quote.pdf").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
            val original = com.anzhiyu.yuyucode.android.app.SharedFile(srcFile.path, "quote.pdf", "application/pdf")

            val promoted = promoteShareFileToPersistentDir(original, cacheRoot, persistentRoot)
            assertTrue(promoted.path != original.path)
            assertTrue(java.io.File(promoted.path).isFile)
            // Original cacheDir file MUST remain readable for retry or switching targets in ShareActivity.
            assertTrue(srcFile.isFile)
            assertEquals(4, srcFile.readBytes().size)

            val discarded = mutableListOf<com.anzhiyu.yuyucode.android.app.SharedFile>()
            val storage = object : PendingBotShareStorage {
                var items = emptyList<PendingBotShare>()
                override fun read() = items
                override fun write(items: List<PendingBotShare>) { this.items = items }
            }
            val store = PendingBotShareStore(storage)
            val dispatcher = PendingBotShareDispatcher(
                store = store,
                isHostOnline = { true },
                deliver = { PendingBotShareDeliveryResult.PermanentFailure("Bot paused") },
                discardFiles = { files ->
                    discarded += files
                    files.forEach { java.io.File(it.path).parentFile?.deleteRecursively() }
                },
            )

            val handOver = ShareHandOver(
                launch = { block -> launch { block() } },
                submit = { dispatcher.submit(it.hostId, "Mac", it.botId, it.botName, it.text, listOf(promoted)) },
                takeBack = { shareId, stillNeeded -> dispatcher.cancel(shareId, stillNeeded) },
                tell = {},
            )
            handOver.onPageShown()
            handOver.start(ShareToBot("h1", "bot-1", "Quotes", "Quote", listOf(original)))
            testScheduler.advanceUntilIdle()
            assertTrue(handOver.state.value is ShareHandOverState.Failed)
            // No orphan FAILED row remains in outbox, persistent copy is cleaned up, original cache copy survives.
            assertTrue(store.snapshot().isEmpty())
            assertEquals(listOf(promoted), discarded)
            assertFalse(java.io.File(promoted.path).exists())
            assertTrue(srcFile.isFile)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun `tells no assistant, no Bots and Bots not known yet apart`() {
        val studio = HostUiState(id = "h1", name = "Studio", supportsPersonalAgent = true, linkVisual = HostLinkVisual.Online)
        val quotes = BotView(id = "bot-quote", name = "Quotes")
        assertEquals(ShareBotNote.NO_BOTS, shareBotNote(listOf(studio.copy(loaded = true, hasSyncedBots = true))))
        assertEquals(ShareBotNote.NO_ASSISTANT, shareBotNote(listOf(studio.copy(bots = listOf(quotes)))))
        assertEquals(null, shareBotNote(listOf(studio.copy(bots = listOf(quotes), personalBotId = "bot-quote"))))

        assertEquals(ShareBotNote.LOADING, shareBotNote(listOf(studio.copy(loaded = true))))
        assertEquals(ShareBotNote.LOADING, shareBotNote(listOf(studio.copy(loaded = true, linkVisual = HostLinkVisual.Connecting))))
        // One that is away has the Bots it was last seen with.
        assertEquals(ShareBotNote.NO_BOTS, shareBotNote(listOf(studio.copy(loaded = true, linkVisual = HostLinkVisual.Offline))))
    }

    @Test
    fun `shares waiting on this phone are listed on Home by computer`() {
        fun share(id: String, hostId: String, state: PendingBotShareState = PendingBotShareState.QUEUED, error: String? = null) =
            PendingBotShare(id, null, hostId, hostId, "bot-me", "My Assistant", "Quote", emptyList(), 0L, state, error)
        val online = HostUiState(id = "h1", name = "Studio", supportsPersonalAgent = true, linkVisual = HostLinkVisual.Online)
        val away = online.copy(id = "h2", name = "Office", linkVisual = HostLinkVisual.Offline)
        val hosts = listOf(online, away, away.copy(id = "h3", supportsPersonalAgent = false))
        val shares = listOf(
            share("failed", "h1", PendingBotShareState.FAILED, "Bot paused"),
            share("moving", "h1", PendingBotShareState.DRAFT),
            share("stuck", "h1", PendingBotShareState.DRAFT, "No space"),
            share("queued", "h2"),
            share("draft", "h2", PendingBotShareState.DRAFT),
            share("old", "h3"),
            share("gone", "h4"),
        )
        assertEquals(
            listOf("h1" to listOf("failed", "stuck"), "h2" to listOf("queued", "draft")),
            pendingSharesForHome(shares, hosts).map { (hostId, listed) -> hostId to listed.map { it.id } },
        )
    }
}
