package com.anzhiyu.yuyucode.android.ui.remotedesktop

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopPictureTest {
    private fun FakeBinarySession.inputs() =
        sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }

    private fun TestScope.packet(
        session: FakeBinarySession,
        kind: RemoteDesktopFrameKind,
        seq: UInt,
        display: Int = 0,
        included: Boolean = false,
    ) {
        val payload = when (kind) {
            RemoteDesktopFrameKind.CONFIG -> buildValidAvcC()
            RemoteDesktopFrameKind.DELTA -> buildAvccAccessUnit(64, nalHeader = 0x41)
            else -> buildAvccAccessUnit(64)
        }
        session.emit(RemoteDesktopBinaryInbound.Video(RemoteDesktopVideoPacket(
            kind = kind, displayIndex = display, cursorIncluded = included, hardwareEncoded = true,
            seq = seq, timestampUs = seq.toULong(), width = 1920, height = 1080, payload = payload,
        )))
        runCurrent()
    }

    private fun TestScope.render(session: FakeBinarySession, display: Int = 0, included: Boolean = false) {
        packet(session, RemoteDesktopFrameKind.CONFIG, 1u, display, included)
        packet(session, RemoteDesktopFrameKind.KEY, 2u, display, included)
    }

    // ==================== Picture-Gated Control & Releases ====================

    @Test
    fun `blocks toolbar shortcuts typing and pointer input until the first picture arrives on connect and reconnect`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            fun inputsOf(session: FakeBinarySession) =
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            fun sendToolbarAndTyping() {
                val allWindows = shortcutKey(RemoteDesktopShortcut.ALL_WINDOWS, mac = true)
                val desktop = shortcutKey(RemoteDesktopShortcut.DESKTOP, mac = true)
                h.controller.sendInput(RemoteDesktopInputEvent.Key(allWindows.code, modifiers = allWindows.modifiers))
                h.controller.sendInput(RemoteDesktopInputEvent.Key(desktop.code, modifiers = desktop.modifiers))
                h.controller.sendInput(RemoteDesktopInputEvent.Text("hello"))
                h.controller.sendInput(RemoteDesktopInputEvent.MouseMove(0.4, 0.6))
                h.controller.sendInput(
                    RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK),
                )
            }

            // Initial connect: SessionReady + LIVE arrive two seconds before the first frame.
            bringToLive(first, RemoteDesktopRouteKind.DIRECT)
            assertFalse(h.controller.uiState.value.hasCurrentPicture)
            assertFalse(h.controller.uiState.value.canControl)
            sendToolbarAndTyping()
            advanceTimeBy(1_999L)
            runCurrent()
            assertEquals(emptyList<RemoteDesktopInputEvent>(), inputsOf(first))

            // Non-input controls like quality and take-over remain usable before the first frame.
            h.controller.setQuality(RemoteDesktopQuality.SMOOTH)
            assertTrue(
                first.sentMessages.contains(
                    RemoteDesktopViewerToHostControl.SessionSetQuality(RemoteDesktopQuality.SMOOTH),
                ),
            )

            // First frame arrives after 2 seconds -> input unlocks immediately.
            advanceTimeBy(1L)
            render(first)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            assertTrue(h.controller.uiState.value.canControl)
            h.controller.sendInput(RemoteDesktopInputEvent.Text("live"))
            assertEquals(listOf(RemoteDesktopInputEvent.Text("live")), inputsOf(first))

            // Automatic reconnect keeps the old picture on screen; ready arrives 2 seconds before the new frame.
            first.emit(RemoteDesktopBinaryInbound.Closed(null, transportDropped = true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            val second = sessions.last()
            bringToLive(second, RemoteDesktopRouteKind.DIRECT)
            assertTrue(h.controller.uiState.value.hasRenderedVideo)
            assertTrue(h.controller.uiState.value.reconnecting)
            assertFalse(h.controller.uiState.value.hasCurrentPicture)
            assertFalse(h.controller.uiState.value.canControl)

            sendToolbarAndTyping()
            advanceTimeBy(2_000L)
            runCurrent()
            assertEquals(emptyList<RemoteDesktopInputEvent>(), inputsOf(second))

            render(second)
            assertFalse(h.controller.uiState.value.reconnecting)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            assertTrue(h.controller.uiState.value.canControl)
            val allWindows = shortcutKey(RemoteDesktopShortcut.ALL_WINDOWS, mac = true)
            val expectedKey = RemoteDesktopInputEvent.Key(allWindows.code, modifiers = allWindows.modifiers)
            h.controller.sendInput(expectedKey)
            h.controller.sendInput(RemoteDesktopInputEvent.Text("after"))
            assertEquals(listOf(expectedKey, RemoteDesktopInputEvent.Text("after")), inputsOf(second))
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `blocks input during display switch until a frame for the new display arrives and ignores stale frames`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val displays = listOf(
                RemoteDesktopDisplay(id = 1, index = 0, name = "Main", width = 1920, height = 1080, primary = true),
                RemoteDesktopDisplay(id = 2, index = 1, name = "Side", width = 2560, height = 1440, primary = false),
            )
            bringToLive(
                session,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(session.viewerId).copy(displays = displays, activeDisplayIndex = 0),
            )
            render(session, included = true)
            assertTrue(h.controller.uiState.value.canControl)

            fun inputs() =
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }

            // Switch to display 1 -> control blocks until display 1 renders.
            h.controller.selectDisplay(1)
            assertFalse(h.controller.uiState.value.hasCurrentPicture)
            assertFalse(h.controller.uiState.value.canControl)
            assertTrue(session.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionSelectDisplay(1)))

            h.controller.sendInput(RemoteDesktopInputEvent.Text("stale-screen"))
            assertEquals(emptyList<RemoteDesktopInputEvent>(), inputs())

            // Stale packet from display 0 is acknowledged for flow control, but ignored for state and decode.
            session.emit(
                RemoteDesktopBinaryInbound.Video(
                    RemoteDesktopVideoPacket(
                        kind = RemoteDesktopFrameKind.CONFIG,
                        displayIndex = 0,
                        cursorIncluded = false,
                        hardwareEncoded = false,
                        seq = 10u,
                        timestampUs = 0uL,
                        width = 1920,
                        height = 1080,
                        payload = buildValidAvcC(),
                    ),
                ),
            )
            runCurrent()
            assertTrue(
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.VideoAck>().any { it.seq == 10 },
            )
            assertTrue(h.controller.uiState.value.cursorIncluded)
            assertFalse(h.controller.uiState.value.canControl)

            // Packet for display 1 is accepted, and once rendered control resumes immediately.
            session.emit(
                RemoteDesktopBinaryInbound.Video(
                    RemoteDesktopVideoPacket(
                        kind = RemoteDesktopFrameKind.CONFIG,
                        displayIndex = 1,
                        cursorIncluded = false,
                        hardwareEncoded = true,
                        seq = 11u,
                        timestampUs = 0uL,
                        width = 2560,
                        height = 1440,
                        payload = buildValidAvcC(),
                    ),
                ),
            )
            runCurrent()
            assertFalse(h.controller.uiState.value.cursorIncluded)
            render(session, display = 1)
            assertTrue(h.controller.uiState.value.canControl)
            h.controller.sendInput(RemoteDesktopInputEvent.Text("new-display"))
            assertEquals(listOf(RemoteDesktopInputEvent.Text("new-display")), inputs())

            // Host-initiated display change also blocks input until the replacement display renders.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.DisplaysChanged(listOf(displays[0]), activeDisplayIndex = 0),
                ),
            )
            runCurrent()
            assertFalse(h.controller.uiState.value.canControl)
            h.controller.sendInput(RemoteDesktopInputEvent.Text("blocked-again"))
            assertEquals(listOf(RemoteDesktopInputEvent.Text("new-display")), inputs())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `releases held keys and mouse buttons on disconnect pause display switch and before the first frame`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            val displays = listOf(
                RemoteDesktopDisplay(id = 1, index = 0, name = "Main", width = 1920, height = 1080, primary = true),
                RemoteDesktopDisplay(id = 2, index = 1, name = "Side", width = 2560, height = 1440, primary = false),
            )
            bringToLive(
                first,
                RemoteDesktopRouteKind.LAN_DIRECT,
                ready = sampleSessionReady(first.viewerId).copy(displays = displays, activeDisplayIndex = 0),
            )
            render(first)
            fun inputsOf(session: FakeBinarySession) =
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }

            val keyDown = RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN)
            val keyUp = RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP)
            val mouseDown = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOWN)
            val mouseUp = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP)

            // Hold key + mouse button, then pause -> releases go out before VideoPause(true).
            h.controller.sendInput(keyDown)
            h.controller.sendInput(mouseDown)
            first.sentMessages.clear()
            h.controller.setLifecyclePaused(true)
            assertEquals(
                listOf(
                    RemoteDesktopViewerToHostControl.Input(mouseUp),
                    RemoteDesktopViewerToHostControl.Input(keyUp),
                    RemoteDesktopViewerToHostControl.VideoPause(true),
                ),
                first.sentMessages.toList(),
            )
            h.controller.setLifecyclePaused(false)
            runCurrent()

            // Hold again, then switch display -> releases go out before SessionSelectDisplay(1).
            h.controller.sendInput(keyDown)
            h.controller.sendInput(mouseDown)
            first.sentMessages.clear()
            h.controller.selectDisplay(1)
            assertEquals(
                listOf(
                    RemoteDesktopViewerToHostControl.Input(mouseUp),
                    RemoteDesktopViewerToHostControl.Input(keyUp),
                    RemoteDesktopViewerToHostControl.SessionSelectDisplay(1),
                ),
                first.sentMessages.toList(),
            )
            // Explicit releases before the new display renders still go through, while new presses are blocked.
            first.sentMessages.clear()
            h.controller.sendInput(RemoteDesktopInputEvent.Key("KeyB", RemoteDesktopKeyAction.PRESS))
            h.controller.sendInput(keyUp)
            h.controller.sendInput(mouseUp)
            assertEquals(listOf(keyUp, mouseUp), inputsOf(first))

            // Hold again, then Asking (disconnect probe) -> releases go out immediately.
            render(first, display = 1)
            h.controller.sendInput(keyDown)
            h.controller.sendInput(mouseDown)
            first.sentMessages.clear()
            first.emit(RemoteDesktopBinaryInbound.Asking)
            runCurrent()
            assertEquals(listOf(mouseUp, keyUp), inputsOf(first))

            // After disconnect + reconnect, before first frame arrives, releases still go through while new inputs block.
            first.emit(RemoteDesktopBinaryInbound.Closed(null, transportDropped = true, RemoteDesktopRouteKind.LAN_DIRECT))
            runCurrent()
            val second = sessions.last()
            bringToLive(second, RemoteDesktopRouteKind.LAN_DIRECT)
            assertFalse(h.controller.uiState.value.canControl)
            h.controller.sendInput(RemoteDesktopInputEvent.Key("KeyC", RemoteDesktopKeyAction.PRESS))
            h.controller.sendInput(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
            h.controller.sendInput(keyUp)
            h.controller.sendInput(mouseUp)
            advanceTimeBy(100L)
            runCurrent()
            assertEquals(listOf(keyUp, mouseUp), inputsOf(second))
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `dismissed waits still allow waking and restart keyframes and timeout on recovery`() = runTest {
        for ((code, recovery) in listOf(
            "display_asleep" to "display_ready",
            "screen_locked" to "screen_unlocked",
            "no_active_display" to "same",
            "no_active_display" to "different",
        )) {
            val h = createHarness()
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val session = requireNotNull(h.transport).openedSessions.single()
                bringToLive(session, RemoteDesktopRouteKind.LAN_DIRECT)
                fun requests() = session.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                notify(h, code)
                advanceTimeBy(2_000)
                controller.dismissNotice()
                assertNull(controller.uiState.value.noticeMessage)
                assertTrue(controller.uiState.value.waitingForPicture)
                assertFalse(controller.uiState.value.canControl)
                if (code == "display_asleep") {
                    controller.wakeDisplay(localTouchLocked = false)
                    assertEquals(listOf(RemoteDesktopInputEvent.Key("ShiftLeft")), session.inputs())
                }
                advanceTimeBy(16_000)
                runCurrent()
                assertEquals(0, requests(), recovery)
                assertFalse(session.isClosed)
                if (code == "no_active_display") {
                    val index = if (recovery == "same") 0 else 1
                    val display = sampleSessionReady().displays.single().copy(index = index)
                    session.emit(RemoteDesktopBinaryInbound.Control(
                        RemoteDesktopHostToViewerControl.DisplaysChanged(listOf(display), index),
                    ))
                    runCurrent()
                } else {
                    notify(h, recovery)
                }
                assertFalse(controller.uiState.value.canWake(false))
                assertEquals(1, requests(), recovery)
                advanceTimeBy(1_500)
                runCurrent()
                assertEquals(2, requests(), recovery)
                advanceTimeBy(13_500)
                runCurrent()
                assertEquals(3, requests(), recovery)
                assertEquals(
                    RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout),
                    controller.uiState.value.phase,
                )
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `a rendered frame clears a missing display and manual retry works without an unlock event`() = runTest {
        val h = createHarness()
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val session = sessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            notify(h, "no_active_display")
            render(session)
            assertNull(controller.uiState.value.noticeMessage)
            assertTrue(controller.uiState.value.canControl)
            controller.selectDisplay(1)
            notify(h, "screen_locked")
            advanceTimeBy(2_000)
            controller.dismissNotice()
            notify(h, "encoder_fallback")
            advanceTimeBy(16_000)
            runCurrent()
            assertTrue(controller.uiState.value.waitingForPicture)
            controller.reconnect()
            runCurrent()
            assertEquals(2, sessions.size)
            val second = sessions.last()
            bringToLive(second, RemoteDesktopRouteKind.DIRECT)
            notify(h, "display_asleep")
            notify(h, "screen_locked")
            notify(h, "display_ready")
            assertFalse(controller.isFirstFrameWatchdogActive)
            notify(h, "screen_unlocked")
            assertTrue(controller.isFirstFrameWatchdogActive)
            controller.closeAndRelease()
            val sent = second.sentMessages.toList()
            controller.reconnect()
            advanceTimeBy(30_000)
            runCurrent()
            assertEquals(sent, second.sentMessages.toList())
            assertEquals(2, sessions.size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `a viewer can take over but cannot wake a sleeping screen without control`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId, RemoteDesktopMode.VIEW))
            notify(h, "display_asleep")
            h.controller.wakeDisplay(localTouchLocked = false)
            assertTrue(session.inputs().isEmpty())
            h.controller.takeOver()
            assertTrue(session.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionTakeOver))
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(session.viewerId, RemoteDesktopMode.CONTROL, null),
            ))
            runCurrent()
            assertFalse(h.controller.uiState.value.canControl)
            h.controller.wakeDisplay(localTouchLocked = false)
            assertEquals(listOf(RemoteDesktopInputEvent.Key("ShiftLeft")), session.inputs())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `only releases and an explicit wake reach a sleeping display before its first picture`() = runTest {
        val clipboard = object : RemoteDesktopPhoneClipboard {
            override val stamp = 1L
            override fun read() = RemoteDesktopPhoneClipboard.Held("phone", false)
            override fun write(text: String) = true
        }
        for (stage in listOf("first", "reconnect", "switch")) {
            val h = createHarness(phoneClipboard = clipboard)
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val sessions = requireNotNull(h.transport).openedSessions
                val first = sessions.single()
                fun ready(session: FakeBinarySession) = sampleSessionReady(session.viewerId).copy(clipboard = true)
                bringToLive(first, RemoteDesktopRouteKind.DIRECT, ready = ready(first))
                if (stage != "first") {
                    render(first)
                    assertTrue(controller.uiState.value.canControl)
                    if (stage == "switch") {
                        controller.selectDisplay(1)
                    } else {
                        first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                        runCurrent()
                        assertEquals(2, sessions.size)
                        bringToLive(sessions.last(), RemoteDesktopRouteKind.DIRECT, ready = ready(sessions.last()))
                    }
                }
                val session = sessions.last()
                notify(h, "display_asleep")
                val state = controller.uiState.value
                assertEquals("display_asleep", state.noticeCode)
                assertFalse(state.hasCurrentPicture)
                assertFalse(state.canControl, stage)
                assertTrue(state.canWake(false))
                assertFalse(state.canWake(true))
                val keyUp = RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP)
                val mouseUp = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP)
                val wake = RemoteDesktopInputEvent.Key("ShiftLeft")
                val text = RemoteDesktopInputEvent.Text("hello")
                fun shortcut(action: RemoteDesktopShortcut) {
                    val key = shortcutKey(action, mac = true)
                    controller.sendInput(RemoteDesktopInputEvent.Key(key.code, modifiers = key.modifiers))
                }
                shortcut(RemoteDesktopShortcut.DESKTOP)
                controller.sendInput(text)
                controller.sendInput(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
                controller.sendInput(RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK))
                if (!controller.pasteFromPhone()) shortcut(RemoteDesktopShortcut.PASTE)
                controller.sendInput(wake)
                controller.wakeDisplay(localTouchLocked = true)
                controller.sendInput(keyUp)
                controller.sendInput(mouseUp)
                controller.wakeDisplay(localTouchLocked = false)
                controller.wakeDisplay(localTouchLocked = false)
                advanceTimeBy(100L)
                runCurrent()
                assertEquals(listOf(keyUp, mouseUp, wake), session.inputs(), stage)
                assertTrue(session.sentMessages.none { it is RemoteDesktopViewerToHostControl.Clipboard })
                render(session, display = state.activeDisplayIndex)
                assertNull(controller.uiState.value.noticeCode)
                assertTrue(controller.uiState.value.canControl)
                controller.sendInput(text)
                assertEquals(listOf(keyUp, mouseUp, wake, text), session.inputs())
                assertTrue(controller.pasteFromPhone())
                assertEquals(1, session.sentMessages.count { it is RemoteDesktopViewerToHostControl.Clipboard })
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `draws only one pointer across local cursor toggles display switches and reconnects`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            assertTrue(first.openParams.localCursor == true)
            val displays = listOf(
                RemoteDesktopDisplay(id = 1, index = 0, name = "Main", width = 1920, height = 1080, primary = true),
                RemoteDesktopDisplay(id = 2, index = 1, name = "Side", width = 2560, height = 1440, primary = false),
            )
            bringToLive(
                first,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(first.viewerId).copy(displays = displays, activeDisplayIndex = 0),
            )
            fun overlayDrawn(): Boolean {
                val s = h.controller.uiState.value
                return drawsPointer(
                    hasPicture = s.hasCurrentPicture && s.phase is RemoteDesktopSessionUiState.Phase.Live,
                    mode = RemoteDesktopTouchMode.TRACKPAD,
                    canControl = s.canControl,
                    mouseKeysShown = false,
                    hostShowsPointer = s.cursorVisible,
                    pointerInPicture = s.cursorIncluded,
                )
            }
            fun frame(session: FakeBinarySession, seq: UInt, displayIndex: Int, cursorIncluded: Boolean) {
                session.emit(
                    RemoteDesktopBinaryInbound.Video(
                        RemoteDesktopVideoPacket(
                            kind = RemoteDesktopFrameKind.CONFIG,
                            displayIndex = displayIndex,
                            cursorIncluded = cursorIncluded,
                            hardwareEncoded = true,
                            seq = seq,
                            timestampUs = 0uL,
                            width = 1920,
                            height = 1080,
                            payload = buildValidAvcC(),
                        ),
                    ),
                )
                runCurrent()
            }

            // Default local cursor on: host strips cursor from video -> overlay draws one pointer.
            frame(first, seq = 1u, displayIndex = 0, cursorIncluded = false)
            h.controller.pictureCame()
            assertTrue(overlayDrawn())

            // Toggle local cursor off and on repeatedly: overlay follows actual frame flag without doubling.
            h.controller.setLocalCursor(false)
            assertTrue(first.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionSetLocalCursor(false)))
            frame(first, seq = 2u, displayIndex = 0, cursorIncluded = true)
            assertFalse(overlayDrawn())

            // When the host hides its own cursor (e.g. while typing), trackpad mode still draws one.
            first.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(RemoteDesktopCursorState(0.5, 0.5, visible = false)),
                ),
            )
            runCurrent()
            assertTrue(overlayDrawn())

            first.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(RemoteDesktopCursorState(0.5, 0.5, visible = true)),
                ),
            )
            runCurrent()
            assertFalse(overlayDrawn())

            h.controller.setLocalCursor(true)
            frame(first, seq = 3u, displayIndex = 0, cursorIncluded = false)
            assertTrue(overlayDrawn())

            h.controller.setLocalCursor(false)
            frame(first, seq = 4u, displayIndex = 0, cursorIncluded = true)
            assertFalse(overlayDrawn())

            // Switch display: stale frame from display 0 cannot flip cursorIncluded; display 1 frame keeps a single pointer.
            h.controller.selectDisplay(1)
            assertFalse(overlayDrawn())
            frame(first, seq = 5u, displayIndex = 0, cursorIncluded = false)
            frame(first, seq = 6u, displayIndex = 1, cursorIncluded = true)
            h.controller.pictureCame()
            assertFalse(overlayDrawn())

            // Hide cursor before disconnect, then reconnect with localCursorPreferred = false -> still only one pointer.
            first.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(RemoteDesktopCursorState(0.5, 0.5, visible = false)),
                ),
            )
            runCurrent()
            first.emit(RemoteDesktopBinaryInbound.Closed(null, transportDropped = true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            val second = sessions.last()
            assertTrue(second.openParams.localCursor == false)
            bringToLive(second, RemoteDesktopRouteKind.DIRECT)
            frame(second, seq = 1u, displayIndex = 1, cursorIncluded = true)
            h.controller.pictureCame()
            assertFalse(overlayDrawn())
        } finally {
            h.tearDown()
        }
    }
}
