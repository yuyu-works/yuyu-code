package com.anzhiyu.yuyucode.android.share

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.app.YuyuStrings

@OptIn(ExperimentalCoroutinesApi::class)
class ShareHandOverTest {
    private lateinit var previousLocale: String

    @BeforeEach
    fun setUp() {
        previousLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = previousLocale
    }

    private class MemoryStorage : PendingBotShareStorage {
        private var data = emptyList<PendingBotShare>()
        override fun read(): List<PendingBotShare> = data
        override fun write(items: List<PendingBotShare>) {
            data = items
        }
    }

    /** One share page over the app's outbox. The computer takes in a share, then answers with [answer]. */
    private class Page(app: CoroutineScope) {
        val answer = CompletableDeferred<PendingBotShareDeliveryResult>()
        val sent = mutableListOf<String>()
        val told = mutableListOf<String>()
        val discarded = mutableListOf<SharedFile>()
        val outbox = PendingBotShareStore(MemoryStorage())
        private val dispatcher = PendingBotShareDispatcher(
            store = outbox,
            isHostOnline = { true },
            deliver = { item ->
                sent += item.text
                answer.await()
            },
            discardFiles = { discarded += it },
        )
        val handOver = ShareHandOver(
            launch = { block -> app.launch { block() } },
            submit = { dispatcher.submit(it.hostId, "Studio", it.botId, it.botName, it.text, it.files) },
            takeBack = { shareId, stillNeeded -> dispatcher.cancel(shareId, stillNeeded) },
            tell = { told += it },
        )
    }

    private val quote = SharedFile("/files/quote.pdf", "quote.pdf", "application/pdf")

    private fun share(text: String) = ShareToBot("h1", "bot-me", "My Assistant", text, listOf(quote))

    @Test
    fun `a text the computer would refuse stays on the page`() = runTest {
        val page = Page(backgroundScope)
        val longest = "x".repeat(4_096)
        page.handOver.start(share(longest + "yes"))
        runCurrent()
        assertEquals(3, handOverTextExcess(longest + "yes", takesLongText = false))
        assertTrue(page.sent.isEmpty() && page.outbox.snapshot().isEmpty())
        assertEquals(ShareHandOverState.Idle, page.handOver.state.value)

        page.handOver.start(share(longest))
        runCurrent()
        assertEquals(listOf(longest), page.sent)
    }

    @Test
    fun `a computer from 0_2_7 on takes a text of any length`() = runTest {
        val page = Page(backgroundScope)
        val long = "x".repeat(20_000)
        page.handOver.start(share(long).copy(takesLongText = takesLongHandOver("0.2.7")))
        runCurrent()
        assertEquals(listOf(long), page.sent)

        assertTrue(takesLongHandOver("0.3.0"))
        for (older in listOf("0.2.6", "0.2.7-beta.1", null)) assertFalse(takesLongHandOver(older), "$older")
    }

    @Test
    fun `leaving the page does not stop a share, and one that failed waits for the user`() = runTest {
        val page = Page(backgroundScope)
        page.handOver.onPageShown()
        page.handOver.start(share("Quote for Wang"))
        runCurrent()
        page.handOver.onPageHidden()
        page.answer.complete(PendingBotShareDeliveryResult.PermanentFailure("Bot paused"))
        runCurrent()

        val left = page.outbox.snapshot().single()
        assertEquals(PendingBotShareState.FAILED, left.state)
        assertEquals("Quote for Wang" to listOf(quote), left.text to left.sharedFiles)
        assertTrue(page.discarded.isEmpty())
        assertEquals(listOf("Couldn't send to My Assistant: Bot paused"), page.told)

        // The screen was only turned: the page has the share again, so the outbox must not offer it as well.
        page.handOver.onPageShown()
        assertEquals(ShareHandOverState.Failed("Bot paused"), page.handOver.state.value)
        assertTrue(page.outbox.snapshot().isEmpty())
        // Both held the same file, as when the phone has no room for a copy: it is still there to try again.
        assertTrue(page.discarded.isEmpty())
    }

    @Test
    fun `a share that went out after the page was left is told and done once`() = runTest {
        val page = Page(backgroundScope)
        page.handOver.onPageShown()
        page.handOver.start(share("Quote for Wang"))
        runCurrent()
        var filesFree = false
        page.handOver.onPageHidden()
        page.handOver.whenSettled { filesFree = true }
        assertFalse(filesFree)
        page.answer.complete(PendingBotShareDeliveryResult.Sent("s-1"))
        runCurrent()

        assertTrue(filesFree)
        assertTrue(page.outbox.snapshot().isEmpty())
        assertEquals(listOf("Handed over to My Assistant"), page.told)
        assertEquals(ShareHandOverState.Done, page.handOver.state.value)
        page.handOver.start(share("Quote for Wang"))
        runCurrent()
        assertEquals(1, page.sent.size)
    }
}
