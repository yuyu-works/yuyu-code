package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.runtime.mutableStateOf
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.RemoteFileChangedException
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.TestScope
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

    private val report = HostFileDownload("/home/report.pdf", open = false)

    /** The page's visits to one folder: each new connection, or opening a folder, starts another. */
    private class Page(private val scope: TestScope) {
        private val unfinished = mutableStateOf<HostFileDownload?>(null)
        private var visit = 0

        fun visit(): HostFileActions {
            val own = ++visit
            return HostFileActions(scope, unfinished) { visit == own }
        }
    }

    @Test
    fun aDownloadCutByTheConnectionIsOfferedOnceOnTheNextOne() = runTest {
        val page = Page(this)
        val before = page.visit()
        val started = CompletableDeferred<Unit>()
        val job = before.perform(download = true, file = report) {
            started.complete(Unit)
            awaitCancellation()
        }!!
        started.await()
        val after = page.visit()
        job.cancelAndJoin()

        val fetched = mutableListOf<HostFileDownload>()
        after.offerUnfinished { fetched += it }
        val shown = checkNotNull(after.issue)
        assertEquals(YuyuStrings.t("The connection dropped, so the download didn’t finish."), shown.text)
        val again = checkNotNull(after.retry(shown))
        assertNull(after.retry(shown))
        again.join()
        assertEquals(listOf(report), fetched)
        assertNull(after.issue)

        val later = page.visit()
        later.offerUnfinished { fetched += it }
        assertNull(later.issue)
    }

    @Test
    fun aRetryThatLosesTheConnectionBeforeTheStateChangesIsOfferedAgain() = runTest {
        val page = Page(this)
        page.visit().perform(download = true, file = report) { throw HostRpcException("offline", "Offline") }!!.join()
        val second = page.visit()
        second.offerUnfinished { throw HostRpcException("offline", "Offline") }
        second.retry(checkNotNull(second.issue))!!.join()
        val third = page.visit()
        third.offerUnfinished {}
        assertEquals(report, third.issue?.file)
    }

    @Test
    fun openingAnotherFolderOrAnEndedDownloadOffersNothing() = runTest {
        for (end in listOf("left", "done", "denied", "changed")) {
            val page = Page(this)
            val before = page.visit()
            val started = CompletableDeferred<Unit>()
            val job = before.perform(download = true, file = report) {
                started.complete(Unit)
                when (end) {
                    "left" -> awaitCancellation()
                    "denied" -> throw HostRpcException("forbidden", "Access denied")
                    "changed" -> throw RemoteFileChangedException()
                    else -> Unit
                }
            }!!
            started.await()
            if (end == "left") {
                before.clear()
                job.cancelAndJoin()
            } else {
                job.join()
            }
            val after = page.visit()
            after.offerUnfinished {}
            assertNull(after.issue, end)
        }
    }
}
