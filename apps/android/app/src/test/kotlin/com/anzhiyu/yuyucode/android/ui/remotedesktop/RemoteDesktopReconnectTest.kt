package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopReconnect.Ending.*
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopReconnectTest {
    @Test fun waitsForAWorkingSessionThenKeepsTryingAndStopsWhenWithdrawn() = runTest {
        var ready = RemoteChannel.DesktopReadiness.WAITING
        var allowed = true
        var opened = 0
        var stopped = false
        val rule = RemoteDesktopReconnect(this, { testScheduler.currentTime }, { ready }, { allowed },
            { opened++ }, { stopped = true })
        assertFalse(rule.ended(MISSED))
        assertFalse(rule.ended(FULL))
        assertFalse(rule.ended(STOPPED))
        rule.pictureCame()
        assertTrue(rule.ended(LOST))
        advanceTimeBy(60_000)
        assertEquals(0, opened)
        ready = RemoteChannel.DesktopReadiness.READY
        rule.sessionConnected()
        runCurrent()
        assertEquals(1, opened)
        for ((i, wait) in (listOf(1, 2, 4, 8) + List(50) { 10 }).withIndex()) {
            assertTrue(rule.ended(MISSED))
            advanceTimeBy(wait * 1000L)
            assertEquals(i + 1, opened)
            runCurrent()
            assertEquals(i + 2, opened)
        }
        rule.pictureCame()
        advanceTimeBy(30_000)
        assertTrue(rule.ended(STOPPED))
        runCurrent()
        assertEquals(56, opened)
        assertTrue(rule.ended(FULL))
        advanceTimeBy(4000)
        rule.sessionConnected()
        runCurrent()
        assertEquals(56, opened)
        advanceTimeBy(1000)
        runCurrent()
        assertEquals(57, opened)
        rule.ended(CUT)
        allowed = false
        advanceTimeBy(1500)
        runCurrent()
        assertTrue(stopped)
        assertFalse(rule.ended(LOST))
        assertFalse(rule.active)
    }

    @Test fun aNewNetworkInterruptsBackoffButCannotReviveAnEndedViewer() = runTest {
        var opens = 0
        val rule = RemoteDesktopReconnect(this, { testScheduler.currentTime },
            { RemoteChannel.DesktopReadiness.READY }, { true }, { opens++ }, {})
        rule.resume()
        runCurrent()
        rule.ended(MISSED)
        rule.networkChanged()
        runCurrent()
        assertEquals(2, opens)
        rule.ended(OVER)
        rule.networkChanged()
        rule.sessionConnected()
        advanceTimeBy(60_000)
        assertEquals(2, opens)
    }

    @Test fun onlyTheLegacyViewerMayRecoverItsOwnControl() {
        val claim = RemoteDesktopControlClaim()
        claim.left("old")
        claim.left(null)
        assertEquals("old", claim.replaces)
        assertTrue(claim.granted(RemoteDesktopMode.VIEW, "old", false))
        assertFalse(claim.granted(RemoteDesktopMode.VIEW, "old", true))
        assertEquals(RemoteDesktopMode.VIEW, claim.mode)
        assertFalse(claim.granted(RemoteDesktopMode.VIEW, "old", false))
        claim.asked()
        assertFalse(claim.granted(RemoteDesktopMode.VIEW, "other", false))
        assertEquals(RemoteDesktopMode.VIEW, claim.mode)
        claim.openedByUser()
        assertNull(claim.replaces)
    }
}
