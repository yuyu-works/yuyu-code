package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineRequestReadsTest {
    private val visible = MutableStateFlow(emptySet<String>())
    private val reads = WaitingReads(visible)
    private val key = "host/session"
    private val previous = WaitingReads.Mark(1.0, 1L, 1)
    private val current = previous.copy(connectionEpoch = 2L)

    private fun cached() {
        assertTrue(reads.begin(key, previous, hasValue = false))
        assertNull(reads.finish(key, previous, ok = true))
        assertTrue(key in visible.value)
    }

    @Test
    fun reconnectKeepsButtonsButTheTapMustJoinItsOwnRead() = runTest {
        cached()
        assertFalse(reads.waitUntilCurrent(key, 2L))
        assertTrue(reads.begin(key, current, hasValue = true))
        val tap = async(start = CoroutineStart.UNDISPATCHED) { reads.waitUntilCurrent(key, 2L) }
        assertTrue(key in visible.value)
        assertFalse(reads.isCurrent(key, 1L))
        assertFalse(reads.waitUntilCurrent(key, 1L))
        assertFalse(reads.begin(key, current, hasValue = true))
        assertFalse(tap.isCompleted)
        reads.finish(key, current, ok = true)
        assertTrue(tap.await())
    }

    @Test
    fun failedRefreshKeepsCachedDataIneligibleUntilASuccessfulRetry() = runTest {
        cached()
        reads.redo(key)
        reads.begin(key, previous, hasValue = true)
        val tap = async(start = CoroutineStart.UNDISPATCHED) { reads.waitUntilCurrent(key, 1L) }
        reads.finish(key, previous, ok = false)
        assertFalse(tap.await())
        assertFalse(key in visible.value)
        assertFalse(reads.waitUntilCurrent(key, 1L))
        assertTrue(reads.begin(key, previous, hasValue = true))
        assertFalse(key in visible.value)
        reads.finish(key, previous, ok = true)
        assertTrue(reads.waitUntilCurrent(key, 1L))
    }

    @Test
    fun aReplacementReadCannotAuthorizeTheEarlierTap() = runTest {
        cached()
        reads.redo(key)
        reads.begin(key, previous, hasValue = true)
        val oldTap = async(start = CoroutineStart.UNDISPATCHED) { reads.waitUntilCurrent(key, 1L) }
        assertFalse(reads.begin(key, current, hasValue = true))
        val newTap = async(start = CoroutineStart.UNDISPATCHED) { reads.waitUntilCurrent(key, 2L) }
        assertTrue(reads.isOutdated(key))
        assertTrue(reads.finish(key, previous, ok = true) == current)
        assertFalse(newTap.isCompleted)
        reads.finish(key, current, ok = true)
        assertFalse(oldTap.await())
        assertTrue(newTap.await())
    }

    @Test
    fun cancellationAndRemovalReleaseWaitersWithoutReusingTheCache() = runTest {
        cached()
        reads.begin(key, current, hasValue = true)
        val cancelled = async(start = CoroutineStart.UNDISPATCHED) { reads.waitUntilCurrent(key, 2L) }
        reads.abandon(key)
        assertFalse(cancelled.await())
        assertFalse(key in visible.value)
        cached()
        reads.begin(key, current, hasValue = true)
        val removed = async(start = CoroutineStart.UNDISPATCHED) { reads.waitUntilCurrent(key, 2L) }
        reads.forgetIf { it.startsWith("host/") }
        assertFalse(removed.await())
        assertTrue(reads.isOutdated(key))
        assertNull(reads.finish(key, current, ok = true))
        assertFalse(key in visible.value)
    }
}
