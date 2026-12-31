package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.anzhiyu.yuyucode.android.system.AppLockAndPrivacyTest.FakeAppLockPrefs
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopFocusTest {
    internal class Page(c: RemoteDesktopSessionController) : LifecycleOwner {
        override val lifecycle = LifecycleRegistry.createUnsafe(this)
        val appLock = AppLockController(FakeAppLockPrefs())
        val observer = DesktopSoundLifecycle(lifecycle, appLock,
            { false }, c.clipboardAccess, c) {}

        init {
            lifecycle.addObserver(observer)
        }

        fun pause() {
            lifecycle.currentState = Lifecycle.State.STARTED
            observer.refresh()
        }

        fun resume() {
            lifecycle.currentState = Lifecycle.State.RESUMED
            observer.refresh()
        }
    }

    @Test
    fun aTransientPausePreservesThePendingOpenAndLiveP2pViewer() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        val sessions = requireNotNull(h.transport).openedSessions
        try {
            page.pause()
            h.controller.start()
            runCurrent()
            assertTrue(sessions.isEmpty())
            page.resume()
            runCurrent()
            val viewer = sessions.single()
            page.pause()
            assertFalse(viewer.isClosed)
            page.resume()
            runCurrent()
            assertEquals(1, sessions.size)
            bringToLive(viewer, RemoteDesktopRouteKind.P2P)
            renderVideo(viewer)
            page.pause()
            assertFalse(h.controller.acceptsPointer)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            page.resume()
            runCurrent()
            assertTrue(h.controller.acceptsPointer)
            assertEquals(1, sessions.size)
            page.lifecycle.currentState = Lifecycle.State.CREATED
            assertTrue(viewer.isClosed)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun waitingForTheFirstPictureDoesNotSpendItsRequestsUnderAPermissionDialog() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        try {
            page.resume()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val stream = sessions.single()
            bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
            page.pause()
            advanceTimeBy(20_000)
            fun requests() = stream.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
            assertEquals(0, requests())
            page.resume()
            runCurrent()
            assertEquals(1, requests())
            assertEquals(1, sessions.size)
            renderVideo(stream)
            assertTrue(h.controller.uiState.value.canControl)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aWakeRetryDueUnderAnOverlayWaitsForResumeAndStopsOnBackground() = runTest {
        for (background in listOf(false, true)) {
            val h = createHarness(paused = true)
            val page = Page(h.controller)
            try {
                page.resume()
                runCurrent()
                val stream = requireNotNull(h.transport).openedSessions.single()
                bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
                renderVideo(stream)
                notify(h, "display_asleep")
                sendVideoPacket(stream, RemoteDesktopFrameKind.KEY, 3u, capturedUs = 0)
                fun requests() = stream.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                assertEquals(1, requests())
                page.pause()
                advanceTimeBy(3100)
                assertEquals(1, requests())
                if (background) page.lifecycle.currentState = Lifecycle.State.CREATED
                page.resume()
                runCurrent()
                assertEquals(if (background) 1 else 2, requests())
            } finally {
                h.tearDown()
            }
        }
    }

    private fun TestScope.startLockedViewer(h: ControllerHarness): Page {
        val page = Page(h.controller)
        page.resume()
        runCurrent()
        val stream = h.transport?.openedSessions?.single()
        if (stream != null) {
            bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
            notify(h, "screen_locked")
        } else {
            h.channel.emit(buildJsonObject {
                put("type", "remoteDesktop.notice")
                put("viewerId", "rpc")
                put("code", "screen_locked")
            })
            runCurrent()
        }
        assertTrue(h.controller.isFirstFrameWatchdogActive)
        return page
    }

    @Test
    fun aLockedDesktopRetriesTheDecoderRequestOnceOnResumeOnlyIfStillWaiting() = runTest {
        for (binary in listOf(true, false)) for (end in listOf(
            "attached", "missing config", "rendered", "detached", "switch", "background", "closed",
        )) {
            val missingConfig = end == "missing config"
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
            val h = createHarness(binary, channel = channel, paused = true, attachSurface = missingConfig)
            val c = h.controller
            try {
                val page = startLockedViewer(h)
                val stream = h.transport?.openedSessions?.single()
                fun frame(kind: RemoteDesktopFrameKind, seq: Int) {
                    if (stream != null) sendVideoPacket(stream, kind, seq.toUInt())
                    else legacyPacket(channel, kind, seq, 0)
                }
                fun requests() = stream?.sentMessages?.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                    ?: channel.count("remoteDesktop.requestKeyframe")

                if (!missingConfig) {
                    frame(RemoteDesktopFrameKind.CONFIG, 1)
                    frame(RemoteDesktopFrameKind.KEY, 2)
                }
                advanceTimeBy(500)
                page.pause()
                if (missingConfig) {
                    frame(RemoteDesktopFrameKind.KEY, 1)
                    frame(RemoteDesktopFrameKind.DELTA, 2)
                } else c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
                runCurrent()
                assertEquals(1, requests(), end)
                assertTrue(c.uiState.value.waitingForPicture)
                when (end) {
                    "rendered" -> {
                        frame(RemoteDesktopFrameKind.KEY, 3)
                        assertTrue(c.uiState.value.hasCurrentPicture)
                    }
                    "detached" -> c.detachSurfaceBlocking()
                    "switch" -> {
                        val screens = listOf(sampleSessionReady().displays.single().copy(index = 1, id = 2))
                        if (stream != null) stream.emit(RemoteDesktopBinaryInbound.Control(
                            RemoteDesktopHostToViewerControl.DisplaysChanged(screens, 1)))
                        else channel.emit(buildJsonObject {
                            put("type", "remoteDesktop.displays")
                            put("viewerId", "rpc")
                            put("displays", displayTable(screens))
                            put("activeDisplayIndex", 1)
                        })
                        runCurrent()
                        assertEquals(1, c.uiState.value.activeDisplayIndex)
                    }
                    "background" -> page.lifecycle.currentState = Lifecycle.State.CREATED
                    "closed" -> c.closeAndRelease()
                }
                advanceTimeBy(500)
                assertEquals(1, requests(), end)
                page.resume()
                runCurrent()
                val needsRequest = end == "attached" || missingConfig
                val newWait = end == "switch" || end == "background"
                assertEquals(if (needsRequest || newWait) 2 else 1, requests(), end)
                if (needsRequest) {
                    if (missingConfig) frame(RemoteDesktopFrameKind.CONFIG, 3)
                    frame(RemoteDesktopFrameKind.KEY, 4)
                    assertTrue(c.uiState.value.hasCurrentPicture)
                }
                advanceTimeBy(4_001)
                val total = when {
                    needsRequest -> 2
                    newWait -> 4
                    end == "detached" -> 3
                    else -> 1
                }
                assertEquals(total, requests(), end)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aLegacyKeyframeFallbackAlwaysPairsItsPauseUnlessTheLifecycleOrViewerTakesOver() = runTest {
        for (end in listOf("before failure", "during pause", "rendered", "background", "late reply", "closed", "replaced")) {
            val failure = CompletableDeferred<Unit>()
            val pauseReply = CompletableDeferred<Unit>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { call, _ -> legacyOpen(if (call == 1) "rpc" else "next") }
                .handle("remoteDesktop.requestKeyframe") { call, _ ->
                    // Fail the decoder's request, after the immediate lock request.
                    if (call != 2) return@handle null
                    failure.await()
                    error("Unsupported keyframe request")
                }
                .handle("remoteDesktop.pause") { call, params ->
                    if (call == 1) pauseReply.await()
                    params
                }
            val h = createHarness(useBinaryTransport = false, channel = channel, paused = true, attachSurface = false)
            val c = h.controller
            try {
                val page = startLockedViewer(h)
                legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
                legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
                advanceTimeBy(500)
                c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
                runCurrent()
                assertEquals(2, channel.count("remoteDesktop.requestKeyframe"))
                if (end == "before failure") page.pause()
                failure.complete(Unit)
                runCurrent()
                assertEquals(listOf("rpc" to true), channel.pauseCalls.toList(), end)

                val background = end == "background" || end == "late reply"
                when (end) {
                    "during pause" -> page.pause()
                    "rendered" -> legacyPacket(channel, RemoteDesktopFrameKind.KEY, 3, 0)
                    "background", "late reply" -> page.lifecycle.currentState = Lifecycle.State.CREATED
                    "closed" -> c.closeAndRelease()
                    "replaced" -> c.reconnect()
                }
                runCurrent()
                if (end == "late reply") {
                    page.resume()
                    runCurrent()
                }
                pauseReply.complete(Unit)
                runCurrent()
                if (end == "closed" || end == "replaced") {
                    assertEquals(listOf("rpc" to true), channel.pauseCalls.toList(), end)
                    continue
                }
                if (end == "background") assertTrue(channel.pauseCalls.all { it.second })
                page.resume()
                runCurrent()
                if (background) {
                    assertEquals(1, channel.pauseCalls.count { !it.second }, end)
                    assertEquals("rpc" to false, channel.pauseCalls.last())
                } else assertEquals(listOf("rpc" to true, "rpc" to false), channel.pauseCalls.toList(), end)
                if (end != "rendered") legacyPacket(channel, RemoteDesktopFrameKind.KEY, 3, 0)
                assertTrue(c.uiState.value.hasCurrentPicture, end)
            } finally {
                failure.complete(Unit)
                pauseReply.complete(Unit)
                h.tearDown()
            }
        }
    }

    @Test
    fun aTemporaryOverlayKeepsImeCompositionAndReleasesHeldKeysWithoutTyping() = runTest {
        for (pause in listOf(false, true)) for (loseWindow in listOf(false, true)) {
            if (!loseWindow && !pause) continue
            val h = createHarness(paused = true)
            val c = h.controller
            val page = Page(c)
            try {
                page.resume()
                runCurrent()
                val viewer = requireNotNull(h.transport).openedSessions.single()
                bringToLive(viewer, RemoteDesktopRouteKind.P2P)
                renderVideo(viewer)
                val ime = DesktopIme(c.clipboardAccess)
                c.openKeyboard {}
                assertFalse(ime.dismissed(true))
                val composing = TextFieldValue("ni", TextRange(2), TextRange(0, 2))
                assertNull(ime.field.onTextFieldValueChange(composing).bytesToSend)
                val shift = RemoteDesktopInputEvent.Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
                c.sendInput(shift)
                if (loseWindow) c.clipboardAccess.onWindowFocusChanged(false)
                if (pause) page.pause()
                assertFalse(c.clipboardAccess.acceptsInput)
                assertTrue(c.uiState.value.canControl)
                assertFalse(ime.dismissed(false))
                for (edit in listOf(TextFieldValue("ni"), TextFieldValue(""))) {
                    val ignored = ime.field.onTextFieldValueChange(edit)
                    assertNull(ignored.bytesToSend)
                    assertEquals(composing, ignored.nextFieldValue)
                }
                c.screenInput.send(RemoteDesktopInputEvent.Text("blocked"))
                fun inputs() = viewer.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
                assertEquals(listOf(shift, shift.copy(action = RemoteDesktopKeyAction.UP)), inputs())
                if (pause) page.resume()
                if (loseWindow) c.clipboardAccess.onWindowFocusChanged(true)
                assertFalse(ime.dismissed(false))
                assertFalse(ime.dismissed(true))
                assertTrue(ime.field.hasActiveComposition)
                val committed = ime.field.onTextFieldValueChange(TextFieldValue("你"))
                val text = RemoteDesktopInputEvent.Text(requireNotNull(committed.bytesToSend))
                c.screenInput.send(text)
                assertEquals(RemoteDesktopInputEvent.Text("你"), inputs().last())
                assertTrue(ime.dismissed(false))
                page.lifecycle.currentState = Lifecycle.State.CREATED
                assertFalse(c.uiState.value.canControl)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun openingRpcCanFinishWhilePausedWithoutSendingAnotherOpen() = runTest {
        val answer = CompletableDeferred<Unit>()
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ ->
            answer.await()
            legacyOpen("rpc")
        }
        val h = createHarness(paused = true, useBinaryTransport = false, channel = channel)
        val page = Page(h.controller)
        try {
            page.resume()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            page.pause()
            answer.complete(Unit)
            runCurrent()
            page.resume()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            assertEquals("rpc", h.controller.uiState.value.viewerId)
            assertEquals(0, channel.count("remoteDesktop.close"))
        } finally {
            answer.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun aMissedFirstDialChecksTheCurrentConnectionOnResumeAndOpensOnce() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        val transport = requireNotNull(h.transport)
        val sessions = transport.openedSessions
        try {
            page.resume()
            runCurrent()
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            sessions.single().emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            page.pause()
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 2
            runCurrent()
            assertEquals(1, sessions.size)
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            page.resume()
            runCurrent()
            assertEquals(1, sessions.size)
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 3
            runCurrent()
            page.observer.refresh()
            transport.sessions.value = 4
            runCurrent()
            assertEquals(2, sessions.size)
            bringToLive(sessions.last(), RemoteDesktopRouteKind.DIRECT)
            renderVideo(sessions.last())
            assertTrue(h.controller.uiState.value.canControl)
        } finally {
            h.tearDown()
        }
    }
}
