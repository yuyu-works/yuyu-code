package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.share.FilePendingBotShareStorage
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.share.PendingBotShareDeliveryResult
import com.anzhiyu.yuyucode.android.share.PendingBotShareDispatcher
import com.anzhiyu.yuyucode.android.share.PendingBotShareState
import com.anzhiyu.yuyucode.android.share.PendingBotShareStore
import com.anzhiyu.yuyucode.android.share.PendingBotShareStorage
import com.anzhiyu.yuyucode.android.share.SubmitBotShareOutcome
import com.anzhiyu.yuyucode.android.ui.home.HomeBotOrder
import com.anzhiyu.yuyucode.kit.model.BotView
import java.io.File
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger

class PersonalBotOrderingAndPendingShareTest {

    private class MemoryStorage(initial: List<PendingBotShare> = emptyList()) : PendingBotShareStorage {
        private var data: List<PendingBotShare> = initial
        override fun read(): List<PendingBotShare> = data
        override fun write(items: List<PendingBotShare>) {
            data = items
        }
    }

    @Test
    fun `places personal agent ahead of pinned and recently active bots`() {
        val assistant = BotView(id = "bot-assist1", name = "My Assistant", createdAt = 100.0)
        val quotes = BotView(id = "bot-quote1", name = "Quotes", createdAt = 200.0)
        val oncall = BotView(id = "bot-oncall1", name = "On-Call", createdAt = 300.0)

        val entries = listOf(
            BotSortEntry("h1", quotes, lastConversationAt = 9_000.0, payload = "quotes", isPersonalAgent = false),
            BotSortEntry("h1", oncall, lastConversationAt = 8_000.0, payload = "oncall", isPersonalAgent = false),
            BotSortEntry("h1", assistant, lastConversationAt = 1_000.0, payload = "assistant", isPersonalAgent = true),
        )
        val pinned = setOf(botPinKey("h1", "bot-quote1"))
        val ordered = orderBots(entries, pinnedBotKeys = pinned, sortMode = BotSortMode.LastConversation)
        assertEquals(listOf("assistant", "quotes", "oncall"), ordered.map { it.payload })

        // Without personal-agent-v1 support, isPersonalAgent is false and legacy ordering holds.
        val legacyOrdered = orderBots(
            entries.map { it.copy(isPersonalAgent = false) },
            pinnedBotKeys = pinned,
            sortMode = BotSortMode.LastConversation,
        )
        assertEquals(listOf("quotes", "oncall", "assistant"), legacyOrdered.map { it.payload })
    }

    @Test
    fun `places personal agent first in HomeBotOrder even when user saved a custom order`() {
        data class Tile(val key: String, val createdAt: Double, val personal: Boolean)
        val items = listOf(
            Tile("h1/bot-quote1", 10.0, personal = false),
            Tile("h1/bot-weekly1", 20.0, personal = false),
            Tile("h1/bot-assist1", 30.0, personal = true),
        )
        val savedOrder = listOf("h1/bot-weekly1", "h1/bot-quote1", "h1/bot-assist1")
        val ordered = HomeBotOrder.ordered(
            items = items,
            savedOrder = savedOrder,
            keyOf = { it.key },
            createdAtOf = { it.createdAt },
            isPersonalOf = { it.personal },
        )
        assertEquals(
            listOf("h1/bot-assist1", "h1/bot-weekly1", "h1/bot-quote1"),
            ordered.map { it.key },
        )
    }

    @Test
    fun `persists pending bot shares atomically and recovers stuck SENDING rows on reload`() {
        val dir = Files.createTempDirectory("yuyu-pending-shares").toFile()
        try {
            val file = File(dir, "pending_bot_shares.json")
            val storage = FilePendingBotShareStorage(file)
            val store1 = PendingBotShareStore(storage)
            val queued = store1.enqueue(
                PendingBotShare(
                    id = "s-1",
                    hostId = "h1",
                    hostName = "MacBook",
                    botId = "bot-assist1",
                    botName = "My Assistant",
                    text = "Quote for 200 units",
                    sharedFiles = listOf(SharedFile("/tmp/a.png", "a.png", "image/png")),
                    createdAtMs = 1_000L,
                ),
            )
            store1.markSending(queued.id)
            assertEquals(PendingBotShareState.SENDING, store1.snapshot().first().state)

            // Simulate process restart: SENDING row recovers as FAILED (not QUEUED) so reconnect
            // never silently double-sends when `bots.sendMain` has no idempotency key.
            val store2 = PendingBotShareStore(FilePendingBotShareStorage(file))
            assertEquals(1, store2.snapshot().size)
            assertEquals(PendingBotShareState.FAILED, store2.snapshot().first().state)
            assertEquals("Quote for 200 units", store2.snapshot().first().text)
            assertTrue(!store2.snapshot().first().lastError.isNullOrBlank())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `prevents submit-flush race, blocks cancelling in-flight SENDING, and avoids auto-resending ambiguous errors`() = runTest {
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        val startedFirst = kotlinx.coroutines.CompletableDeferred<Unit>()
        val discarded = mutableListOf<SharedFile>()
        val sendAttempts = AtomicInteger(0)
        val store = PendingBotShareStore(MemoryStorage())
        val dispatcher = PendingBotShareDispatcher(
            store = store,
            isHostOnline = { true },
            deliver = { item ->
                val attempt = sendAttempts.incrementAndGet()
                if (item.text == "first") {
                    startedFirst.complete(Unit)
                    gate.await()
                }
                if (item.text == "ambiguous-timeout") {
                    throw com.anzhiyu.yuyucode.kit.core.HostRpcException("timeout", "Request timed out")
                }
                PendingBotShareDeliveryResult.Sent("sess-$attempt")
            },
            discardFiles = { discarded += it },
            nowMs = { 20_000L },
        )

        // Pre-seed a QUEUED item and start flushHost holding the per-host mutex.
        val firstFile = SharedFile("/files/first.png", "first.png", "image/png")
        store.enqueue(
            PendingBotShare(
                id = "first-id",
                hostId = "h1",
                hostName = "Mac",
                botId = "b1",
                botName = "Bot",
                text = "first",
                sharedFiles = listOf(firstFile),
                createdAtMs = 1_000L,
            ),
        )
        val flushJob = async { dispatcher.flushHost("h1") }
        startedFirst.await()

        // While first-id is actively SENDING, cancel() MUST fail and keep its file intact.
        assertFalse(dispatcher.cancel("first-id"))
        assertTrue(discarded.isEmpty())

        // Concurrent online submit() waits for the mutex instead of enqueueing outside the lock,
        // so flushHost cannot steal it and cause a false QueuedOffline outcome.
        val submitJob = async {
            dispatcher.submit("h1", "Mac", "b1", "Bot", "second", emptyList())
        }
        delay(20)
        gate.complete(Unit)
        assertEquals(1, flushJob.await())
        val submitOutcome = submitJob.await()
        assertTrue(submitOutcome is SubmitBotShareOutcome.Sent)
        assertEquals(2, sendAttempts.get())

        // Ambiguous post-send timeout marks FAILED (not QUEUED) so subsequent flushHost never double-sends.
        val timeoutOutcome = dispatcher.submit("h1", "Mac", "b1", "Bot", "ambiguous-timeout", emptyList())
        assertTrue(timeoutOutcome is SubmitBotShareOutcome.Failed)
        assertEquals(PendingBotShareState.FAILED, store.snapshot().single().state)
        assertEquals(0, dispatcher.flushHost("h1"))
        assertEquals(3, sendAttempts.get())
    }

    @Test
    fun `queues offline shares, flushes once on reconnect without duplicates, and handles failures`() = runTest {
        var online = false
        val discarded = mutableListOf<SharedFile>()
        val deliveredIds = mutableListOf<String>()
        val failedIds = mutableListOf<String>()
        val sendAttempts = AtomicInteger(0)
        val store = PendingBotShareStore(MemoryStorage())
        val dispatcher = PendingBotShareDispatcher(
            store = store,
            isHostOnline = { online },
            deliver = { item ->
                sendAttempts.incrementAndGet()
                delay(20)
                if (item.text.contains("forbidden")) {
                    PendingBotShareDeliveryResult.PermanentFailure("Bot not found")
                } else {
                    PendingBotShareDeliveryResult.Sent("sess-main-1")
                }
            },
            discardFiles = { discarded += it },
            onDelivered = { item, _ -> deliveredIds += item.id },
            onFailed = { item, _ -> failedIds += item.id },
            nowMs = { 5_000L },
        )

        val sharedFile = SharedFile("/cache/shot.png", "shot.png", "image/png")
        val offlineOutcome = dispatcher.submit(
            hostId = "h1",
            hostName = "MacBook",
            botId = "bot-assist1",
            botName = "My Assistant",
            text = "Please make quote",
            sharedFiles = listOf(sharedFile),
        )
        assertTrue(offlineOutcome is SubmitBotShareOutcome.QueuedOffline)
        assertEquals(1, store.snapshot().size)
        assertEquals(0, sendAttempts.get())

        // Reconnect triggers two concurrent flushes; per-host mutex guarantees exactly one send.
        online = true
        val f1 = async { dispatcher.flushHost("h1") }
        val f2 = async { dispatcher.flushHost("h1") }
        assertEquals(1, f1.await() + f2.await())
        assertEquals(1, sendAttempts.get())
        assertTrue(store.snapshot().isEmpty())
        assertEquals(listOf(sharedFile), discarded)
        assertEquals(1, deliveredIds.size)

        // Permanent failure stays visible for user retry/cancel and does not delete cached files yet.
        val failFile = SharedFile("/cache/spec.pdf", "spec.pdf", "application/pdf")
        val failOutcome = dispatcher.submit(
            hostId = "h1",
            hostName = "MacBook",
            botId = "bot-deleted",
            botName = "Old Bot",
            text = "forbidden payload",
            sharedFiles = listOf(failFile),
        )
        assertTrue(failOutcome is SubmitBotShareOutcome.Failed)
        val failedItem = store.snapshot().single()
        assertEquals(PendingBotShareState.FAILED, failedItem.state)
        assertEquals("Bot not found", failedItem.lastError)
        assertFalse(failFile in discarded)

        // The page that sends a share gets its outcome and tells the user, so the outbox says nothing on top.
        val sentNow = dispatcher.submit("h1", "MacBook", "bot-assist1", "My Assistant", "Thanks", emptyList())
        assertTrue(sentNow is SubmitBotShareOutcome.Sent)
        assertEquals(1, deliveredIds.size)
        assertTrue(failedIds.isEmpty())
        dispatcher.retry(failedItem.id)
        assertEquals(listOf(failedItem.id), failedIds)

        // Canceling removes item and cleans up cached file.
        assertTrue(dispatcher.cancel(failedItem.id))
        assertTrue(store.snapshot().isEmpty())
        assertTrue(failFile in discarded)
    }

    @Test
    fun `prunes pending shares and discards files on account change, bot removal, missing bot sync, and host removal`() = runTest {
        val discarded = mutableListOf<SharedFile>()
        val store = PendingBotShareStore(MemoryStorage())
        val dispatcher = PendingBotShareDispatcher(
            store = store,
            isHostOnline = { false },
            deliver = { PendingBotShareDeliveryResult.RetryWhenOnline() },
            discardFiles = { discarded += it },
            nowMs = { 10_000L },
        )

        val fileA1 = SharedFile("/files/a1.png", "a1.png", "image/png")
        val fileA2 = SharedFile("/files/a2.png", "a2.png", "image/png")
        val fileB1 = SharedFile("/files/b1.png", "b1.png", "image/png")
        val fileH2 = SharedFile("/files/h2.png", "h2.png", "image/png")

        dispatcher.submit("h1", "Mac", "bot-1", "Bot 1", "one", listOf(fileA1), accountId = "acct-a")
        dispatcher.submit("h1", "Mac", "bot-2", "Bot 2", "two", listOf(fileA2), accountId = "acct-a")
        dispatcher.submit("h1", "Mac", "bot-3", "Bot 3", "three", listOf(fileB1), accountId = "acct-b")
        dispatcher.submit("h2", "Studio", "bot-9", "Bot 9", "four", listOf(fileH2), accountId = "acct-a")

        // Deleting or migrating a single Bot prunes only its items and discards its files.
        dispatcher.removeBot("h1", "bot-1")
        assertEquals(listOf(fileA1), discarded)
        assertEquals(3, store.snapshot().size)

        // Syncing Bot list prunes items whose Bot no longer exists on that host.
        dispatcher.pruneMissingBots("h1", validBotIds = setOf("bot-3"))
        assertTrue(fileA2 in discarded)
        assertEquals(listOf("bot-3", "bot-9"), store.snapshot().map { it.botId })

        // Switching to acct-b clears all items belonging to acct-a across hosts.
        dispatcher.pruneForAccountChange(activeAccountId = "acct-b")
        assertTrue(fileH2 in discarded)
        assertEquals(listOf("bot-3"), store.snapshot().map { it.botId })

        // Signing out (activeAccountId = null) clears remaining items and files.
        dispatcher.pruneForAccountChange(activeAccountId = null)
        assertTrue(fileB1 in discarded)
        assertTrue(store.snapshot().isEmpty())
    }

    @Test
    fun `a share queued with no account signed in stays when one signs in`() = runTest {
        val dispatcher = PendingBotShareDispatcher(
            store = PendingBotShareStore(MemoryStorage()),
            isHostOnline = { false },
            deliver = { PendingBotShareDeliveryResult.RetryWhenOnline() },
            discardFiles = {},
        )
        dispatcher.submit("h1", "Mac", "bot-1", "Bot 1", "signed out", emptyList())
        dispatcher.submit("h1", "Mac", "bot-1", "Bot 1", "from another account", emptyList(), accountId = "acct-b")
        dispatcher.pruneForAccountChange(activeAccountId = "acct-a")
        assertEquals(listOf("signed out"), dispatcher.store.snapshot().map { it.text })
    }
}
