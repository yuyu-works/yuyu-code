package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.client.RemoteFileChangedException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class HostFileActionsTest {
    @Test
    fun otherFailuresReplaceBothTheMessageAndTheDownloadRetry() = runTest {
        for (operation in listOf("delete", "mkdir")) {
            val actions = HostFileActions(this) { true }
            var downloads = 0
            actions.perform(download = true) {
                downloads++
                throw RemoteFileChangedException()
            }!!.join()
            val old = checkNotNull(actions.issue)
            checkNotNull(old.retry)
            actions.perform { error(operation) }!!.join()
            assertEquals(operation, actions.issue?.text)
            assertNull(actions.issue?.retry)
            assertNull(actions.retry(old))
            assertEquals(1, downloads)
        }
    }

    @Test
    fun leavingWhileWaitingDropsTheConflictAndRejectsDoubleTaps() = runTest {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var current = true
        val actions = HostFileActions(this) { current }
        val job = actions.perform(download = true) {
            started.complete(Unit)
            release.await()
            throw RemoteFileChangedException()
        }!!
        started.await()
        assertNull(actions.perform(download = true) { error("duplicate download") })
        current = false
        release.complete(Unit)
        job.join()
        assertNull(actions.issue)
        assertFalse(actions.busy)
    }
}
