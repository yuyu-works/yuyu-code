package com.anzhiyu.yuyucode.android.ui.bots

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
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
}
