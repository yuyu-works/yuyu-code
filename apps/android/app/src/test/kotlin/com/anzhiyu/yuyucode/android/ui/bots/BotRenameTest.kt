package com.anzhiyu.yuyucode.android.ui.bots

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotRenameTest {
    @Test
    fun failureKeepsTheTitleAndOnlyOneSaveCanRun() = runTest {
        val form = BotRename("  Review  ")
        val gate = CompletableDeferred<Unit>()
        val first = async(start = CoroutineStart.UNDISPATCHED) {
            form.save { gate.await(); Result.failure<Unit>(IllegalStateException("Offline")) }
        }
        assertTrue(form.saving)
        assertFalse(form.save { error("duplicate rename") })
        gate.complete(Unit)
        assertFalse(first.await())
        assertFalse(form.saving)
        assertEquals("  Review  ", form.text)
        assertEquals("Offline", form.error)
        assertTrue(form.save { assertEquals("Review", it); Result.success(Unit) })
    }

    @Test
    fun inFlightSaveSurvivesLayoutSwitchAndFailureKeepsDraftAndError() = runTest {
        val store = BotRenameStore()
        val host = Any()
        val narrowScope = CoroutineScope(coroutineContext + SupervisorJob())
        val appScope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            val editing = store.open(host, "bot-1", "chat-1", "Old title")
            editing.text = "Wide layout title"

            val gate = CompletableDeferred<Unit>()
            val toasts = mutableListOf<String>()
            val job = store.submit(
                host = host,
                botId = "bot-1",
                chatId = "chat-1",
                editing = editing,
                launch = { block -> appScope.launch(start = CoroutineStart.UNDISPATCHED) { block() } },
                write = {
                    gate.await()
                    Result.failure<Unit>(IllegalStateException("Offline"))
                },
                onClosedError = { toasts += it },
            )
            assertTrue(job != null)
            assertTrue(editing.saving)

            // Switching from narrow to wide disposes the narrow screen scope and mounts the same chat.
            narrowScope.cancel()
            store.clearUnless(host, "bot-1", "chat-1")
            val resumed = store.current(host, "bot-1", "chat-1")
            assertSame(editing, resumed)
            assertTrue(resumed!!.saving)
            assertEquals("Wide layout title", resumed.text)

            gate.complete(Unit)
            job!!.join()

            val afterFailure = store.current(host, "bot-1", "chat-1")
            assertSame(editing, afterFailure)
            assertFalse(afterFailure!!.saving)
            assertEquals("Wide layout title", afterFailure.text)
            assertEquals("Offline", afterFailure.error)
            assertTrue(toasts.isEmpty())

            // Retrying and succeeding closes the dialog cleanly.
            val retry = store.submit(
                host = host,
                botId = "bot-1",
                chatId = "chat-1",
                editing = afterFailure,
                launch = { block -> appScope.launch(start = CoroutineStart.UNDISPATCHED) { block() } },
                write = { title ->
                    assertEquals("Wide layout title", title)
                    Result.success(Unit)
                },
                onClosedError = { toasts += it },
            )
            retry!!.join()
            assertNull(store.current(host, "bot-1", "chat-1"))
            assertTrue(toasts.isEmpty())
        } finally {
            narrowScope.cancel()
            appScope.cancel()
        }
    }

    @Test
    fun cancelSwitchChatAndDeleteChatClearRename() = runTest {
        val store = BotRenameStore()
        val hostA = Any()
        val hostB = Any()
        val appScope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            // Cancel clears immediately; a later failure on that in-flight save surfaces via onClosedError.
            val cancelled = store.open(hostA, "bot-1", "chat-1", "Initial")
            cancelled.text = "Cancelled draft"
            val gate = CompletableDeferred<Unit>()
            val toasts = mutableListOf<String>()
            val job = store.submit(
                host = hostA,
                botId = "bot-1",
                chatId = "chat-1",
                editing = cancelled,
                launch = { block -> appScope.launch(start = CoroutineStart.UNDISPATCHED) { block() } },
                write = {
                    gate.await()
                    Result.failure<Unit>(IllegalStateException("Disconnected"))
                },
                onClosedError = { toasts += it },
            )
            store.clear(cancelled)
            assertNull(store.current(hostA, "bot-1", "chat-1"))
            gate.complete(Unit)
            job!!.join()
            assertNull(store.current(hostA, "bot-1", "chat-1"))
            assertEquals(listOf("Disconnected"), toasts)

            // Switching to another chat, bot, or computer clears the draft so returning does not restore it.
            store.open(hostA, "bot-1", "chat-1", "Draft A")
            store.clearUnless(hostA, "bot-1", "chat-2")
            assertNull(store.current(hostA, "bot-1", "chat-1"))
            assertNull(store.current(hostA, "bot-1", "chat-2"))

            store.open(hostA, "bot-1", "chat-1", "Draft B")
            store.clearUnless(hostA, "bot-2", "chat-1")
            assertNull(store.current(hostA, "bot-1", "chat-1"))

            store.open(hostA, "bot-1", "chat-1", "Draft C")
            store.clearUnless(hostB, "bot-1", "chat-1")
            assertNull(store.current(hostA, "bot-1", "chat-1"))

            // Deleting the chat directly or via remote sync clears the draft.
            store.open(hostA, "bot-1", "chat-1", "Draft D")
            store.clearChat(hostA, "bot-1", "chat-1")
            assertNull(store.current(hostA, "bot-1", "chat-1"))

            store.open(hostA, "bot-1", "chat-1", "Draft E")
            store.clearUnlessChatExists(hostA, "bot-1") { it == "chat-2" }
            assertNull(store.current(hostA, "bot-1", "chat-1"))

            store.open(hostA, "bot-1", "chat-1", "Draft F")
            store.pruneForHost(hostA) { _, cid -> cid == "chat-2" }
            assertNull(store.current(hostA, "bot-1", "chat-1"))
        } finally {
            appScope.cancel()
        }
    }
}
