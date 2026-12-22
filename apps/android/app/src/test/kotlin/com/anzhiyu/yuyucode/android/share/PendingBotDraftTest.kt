package com.anzhiyu.yuyucode.android.share

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.SharedFile

/** What "Save to draft" keeps for a Bot until its chat has taken it. */
@OptIn(ExperimentalCoroutinesApi::class)
class PendingBotDraftTest {
    private val quote = SharedFile("/files/quote.pdf", "quote.pdf", "application/pdf")
    private val photo = SharedFile("/files/photo.png", "photo.png", "image/png")

    private class App {
        var online = true
        val sent = mutableListOf<PendingBotShare>()
        val drafted = mutableListOf<String>()
        val attached = mutableListOf<SharedFile>()
        val discarded = mutableListOf<SharedFile>()
        private val storage = object : PendingBotShareStorage {
            private var data = emptyList<PendingBotShare>()
            override fun read(): List<PendingBotShare> = data
            override fun write(items: List<PendingBotShare>) {
                data = items
            }
        }
        var outbox = start()
            private set
        val waiting: List<PendingBotShare> get() = outbox.store.snapshot()

        private fun start() = PendingBotShareDispatcher(
            store = PendingBotShareStore(storage),
            isHostOnline = { online },
            deliver = { item ->
                sent += item
                PendingBotShareDeliveryResult.Sent("s-1")
            },
            discardFiles = { discarded += it },
        )

        fun restart() {
            outbox = start()
        }

        fun saveToDraft(text: String, vararg files: SharedFile) = outbox.saveForDraft(
            PendingBotShare(
                hostId = "h1",
                hostName = "Studio",
                botId = "bot-me",
                botName = "My Assistant",
                text = text,
                sharedFiles = files.toList(),
                createdAtMs = 1_000L,
            ),
        )

        suspend fun openChat(
            attach: suspend (SharedFile) -> String? = { file ->
                attached += file
                null
            },
        ) = outbox.moveDrafts("h1", "bot-me", addText = { drafted += it }, attach = attach)
    }

    @Test
    fun `files wait for a computer that is away, past a restart, and nothing is sent`() = runTest {
        val app = App().apply { online = false }
        app.saveToDraft("Quote for Wang", quote, photo)
        app.openChat()
        app.openChat()
        assertEquals(listOf("Quote for Wang"), app.drafted)
        assertEquals(listOf(quote, photo), app.waiting.single().sharedFiles)
        assertTrue(app.attached.isEmpty() && app.discarded.isEmpty())

        app.restart()
        app.online = true
        app.outbox.flushHost("h1")
        app.outbox.retry(app.waiting.single().id)
        app.openChat()
        assertEquals(listOf(quote, photo), app.attached)
        assertEquals(listOf(quote, photo), app.discarded)
        assertEquals(listOf("Quote for Wang"), app.drafted)
        assertTrue(app.waiting.isEmpty() && app.sent.isEmpty())
    }

    @Test
    fun `a file the computer did not take is kept, with the reason, until it is tried again`() = runTest {
        val app = App()
        app.saveToDraft("", quote, photo)
        app.openChat { "Disk full" }
        assertEquals(listOf(quote, photo), app.waiting.single().sharedFiles)
        assertEquals("Disk full", app.waiting.single().lastError)
        assertTrue(app.discarded.isEmpty())
        app.openChat()
        assertTrue(app.attached.isEmpty())

        app.outbox.retry(app.waiting.single().id)
        app.openChat()
        assertEquals(listOf(quote, photo), app.attached)
        assertTrue(app.waiting.isEmpty())
    }

    @Test
    fun `a file cut off by a lost connection or a closed chat is kept`() = runTest {
        val app = App()
        app.saveToDraft("", quote)
        app.openChat {
            app.online = false
            "disconnected"
        }
        assertEquals(listOf(quote), app.waiting.single().sharedFiles)
        assertNull(app.waiting.single().lastError)

        app.online = true
        val chat = launch { app.openChat { awaitCancellation() } }
        runCurrent()
        chat.cancelAndJoin()
        assertEquals(listOf(quote), app.waiting.single().sharedFiles)
        assertTrue(app.discarded.isEmpty())

        app.openChat()
        assertEquals(listOf(quote), app.attached)
        assertTrue(app.waiting.isEmpty())
    }
}
