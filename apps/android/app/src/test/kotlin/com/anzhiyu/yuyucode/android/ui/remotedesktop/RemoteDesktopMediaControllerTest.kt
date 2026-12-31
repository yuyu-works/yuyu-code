@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaFactory
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class RemoteDesktopMediaControllerTest {
    private val factory = RemoteDesktopMediaFactory { _, _ -> error("Fake session owns the peer") }

    @Test fun onlyRenderedFramesPermitProbesAndControlRouteIsPreserved() = runTest {
        val h = createHarness(media = factory)
        try {
            h.controller.start()
            runCurrent()
            val viewer = requireNotNull(h.transport).openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.DIRECT)
            assertSame(factory, viewer.openParams.media)
            sendVideoPacket(viewer, RemoteDesktopFrameKind.CONFIG, 1u)
            assertEquals(0, viewer.shown)
            sendVideoPacket(viewer, RemoteDesktopFrameKind.KEY, 2u)
            assertTrue(viewer.shown > 0)
            viewer.openParams.mediaChanged(true)
            val live = h.controller.uiState.value
            assertEquals(RemoteDesktopRouteKind.DIRECT, live.routeKind)
            assertEquals(videoRouteLabel(routeDisplayName(RemoteDesktopRouteKind.P2P)), live.videoTransport())
            viewer.openParams.mediaChanged(false)
            assertEquals(routeDisplayName(RemoteDesktopRouteKind.DIRECT), h.controller.uiState.value.videoTransport())
        } finally {
            h.tearDown()
        }
    }

    @Test fun costAndQualityChangesKeepTheCurrentController() = runTest {
        var expensive = false
        val h = createHarness(media = factory, metered = { expensive })
        try {
            h.controller.start()
            runCurrent()
            val transport = requireNotNull(h.transport)
            val viewer = transport.openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.LAN_DIRECT)
            renderVideo(viewer)
            viewer.openParams.mediaChanged(true)
            expensive = true
            transport.networks.value++
            runCurrent()
            assertEquals(1, viewer.mediaRefreshes)
            assertTrue(viewer.openParams.metered())
            h.controller.setQuality(RemoteDesktopQuality.CRISP)
            assertSame(viewer, transport.openedSessions.single())
            assertFalse(viewer.isClosed)
            assertTrue(viewer.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionSetQuality(RemoteDesktopQuality.CRISP)))
        } finally {
            h.tearDown()
        }
    }

    @Test fun lostVideoRejectsScreenSelectionBeforeItReachesMedia() = runTest {
        val h = createHarness(media = factory)
        try {
            h.controller.start()
            runCurrent()
            val viewer = requireNotNull(h.transport).openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(viewer.viewerId).withSideDisplay())
            renderVideo(viewer)
            assertTrue(h.controller.uiState.value.canSelectDisplay)
            viewer.emit(RemoteDesktopBinaryInbound.Asking)
            runCurrent()
            h.controller.selectDisplay(1)
            assertFalse(h.controller.uiState.value.canSelectDisplay)
            assertNull(h.controller.place.manual)
            assertTrue(viewer.sentMessages.none { it is RemoteDesktopViewerToHostControl.SessionSelectDisplay })
        } finally {
            h.tearDown()
        }
    }

    @Test fun backgroundNetworkChangesAreHandledOnResume() = runTest {
        val h = createHarness(media = factory)
        try {
            h.controller.start()
            runCurrent()
            val transport = requireNotNull(h.transport)
            val viewer = transport.openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.DIRECT)
            renderVideo(viewer)
            h.controller.setLifecyclePaused(true)
            transport.networks.value++
            runCurrent()
            assertEquals(0, viewer.mediaRefreshes)
            assertTrue(viewer.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoPause(true)))
            h.controller.setLifecyclePaused(false)
            assertEquals(1, viewer.mediaRefreshes)
            assertTrue(viewer.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoPause(false)))
        } finally {
            h.tearDown()
        }
    }
}
