package com.anzhiyu.yuyucode.android.ui.remotedesktop

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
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
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopPictureTest {
    private fun FakeBinarySession.inputs() =
        sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }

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
            renderVideo(first)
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

            renderVideo(second)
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
            renderVideo(session, included = true)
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
            assertTrue(h.controller.uiState.value.cursorIncluded)
            assertFalse(h.controller.uiState.value.canControl)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 12u, display = 1)
            assertFalse(h.controller.uiState.value.cursorIncluded)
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
            renderVideo(first)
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
            renderVideo(first, display = 1)
            h.controller.sendInput(keyDown)
            h.controller.sendInput(mouseDown)
            first.sentMessages.clear()
            first.emit(RemoteDesktopBinaryInbound.Asking)
            runCurrent()
            assertEquals(listOf(mouseUp, keyUp), inputsOf(first))
            assertFalse(h.controller.uiState.value.canSelectDisplay)
            h.controller.selectDisplay(0)
            assertNull(h.controller.place.manual)
            assertTrue(first.sentMessages.none { it is RemoteDesktopViewerToHostControl.SessionSelectDisplay })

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

    private val main = RemoteDesktopDisplay(10, 1, "Primary", 1920, 1080, primary = true)
    private val side = main.copy(id = 20, index = 2, name = "Side", primary = false)
    private val zero = side.copy(id = 30, index = 0, name = "Other")
    private val screens = listOf(zero, main, side)

    private fun legacyWithScreens(index: Int = 0) = buildJsonObject {
        legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
        put("displays", displayTable(screens))
        put("activeDisplayIndex", index)
    }

    @Test
    fun returnUsesOnlyTheLastRenderedDisplayOnBothTransports() = runTest {
        val moved = side.copy(index = 3)
        val reused = side.copy(id = 99)
        for (binary in listOf(true, false)) for ((list, expected) in listOf(
            screens to 2,
            listOf(zero, main, reused, moved) to 3,
            listOf(zero, main, reused) to 1,
            listOf(zero, main) to 1,
            listOf(zero, main, side.copy(id = -1)) to 1,
            listOf(zero, main, side, moved) to 1,
            listOf(reused, zero) to 2,
        )) {
            var reported = side.index
            var available = screens
            var requested: Int? = null
            val selected = mutableListOf<Int>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.status") { _, _ -> buildJsonObject { put("displays", displayTable(available)) } }
                .handle("remoteDesktop.open") { _, params ->
                    requested = params["displayIndex"]?.toString()?.toInt()
                    buildJsonObject {
                        legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
                        put("displays", displayTable(available))
                        put("activeDisplayIndex", reported)
                    }
                }.handle("remoteDesktop.selectDisplay") { _, params ->
                    val index = params.getValue("displayIndex").toString().toInt()
                    selected += index
                    buildJsonObject { put("activeDisplayIndex", index) }
                }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            val controller = h.controller
            try {
                fun ready() {
                    runCurrent()
                    val session = h.transport?.openedSessions?.last() ?: return
                    requested = RemoteDesktopBinarySession.buildControlMeta(session.viewerId, session.openParams)
                        .get("displayIndex")?.toString()?.toInt()
                    bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId)
                        .copy(displays = available, activeDisplayIndex = reported))
                }
                fun frame(index: Int) {
                    val session = h.transport?.openedSessions?.last()
                    if (session != null) renderVideo(session, display = index) else {
                        legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, index)
                        legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, index)
                    }
                }
                controller.start()
                ready()
                frame(2)
                assertEquals(20L, controller.place.shown?.id)
                val zoom = TrackpadViewportState(zoom = 3f, panX = 0.65f, panY = 0.72f)
                controller.place.viewport.value = zoom
                controller.selectDisplay(1)
                runCurrent()
                selected.clear()
                available = list
                reported = 0
                controller.reconnect()
                ready()
                assertEquals(expected, requested)
                assertEquals(expected, controller.uiState.value.activeDisplayIndex)
                if (binary) selected += requireNotNull(h.transport).openedSessions.last().sentMessages
                    .filterIsInstance<RemoteDesktopViewerToHostControl.SessionSelectDisplay>().map { it.displayIndex }
                assertEquals(listOf(expected), selected)
                frame(0)
                assertFalse(controller.uiState.value.canControl)
                assertEquals(20L, controller.place.shown?.id)
                frame(expected)
                assertTrue(controller.uiState.value.canControl)
                controller.place.layout(DesktopKeyboardPlacement(0f, false, false), TrackpadViewportArea(), true)
                val same = list.count { it.id == side.id } == 1
                assertEquals(if (same) zoom else zoom.resetZoom(), controller.place.viewport.value)
                assertEquals(expected, controller.place.shown?.index)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun oldHostsCanStreamTwiceWithoutAListButAMissingScreenCannotGrantControl() = runTest {
        for (binary in listOf(true, false)) for (first in listOf(true, false)) for (second in listOf(true, false)) {
            var known = first
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                legacyOpen("rpc").forEach { (key, value) -> if (known || key != "displays") put(key, value) }
            } }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            val c = h.controller
            try {
                fun picture() {
                    val stream = h.transport?.openedSessions?.last()
                    if (stream != null) renderVideo(stream) else {
                        legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
                        legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
                    }
                }
                repeat(2) { i ->
                    if (i == 0) c.start() else {
                        known = second
                        c.place.viewport.value = TrackpadViewportState(zoom = 3f)
                        c.reconnect()
                    }
                    runCurrent()
                    h.transport?.openedSessions?.last()?.let { stream ->
                        bringToLive(stream, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(stream.viewerId)
                            .copy(displays = emptyList(), displaysKnown = known))
                    }
                    assertTrue(c.isFirstFrameWatchdogActive)
                    picture()
                    assertTrue(c.uiState.value.canControl)
                    assertNull(c.place.shown)
                    assertEquals(1f, c.place.viewport.value.zoom)
                }
                val stream = h.transport?.openedSessions?.last()
                if (binary) notify(h, "no_active_display") else channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", "no_active_display")
                })
                runCurrent()
                advanceTimeBy(1)
                picture()
                assertFalse(c.uiState.value.canControl)
                displayList(stream, channel, 0, 20)
                picture()
                assertTrue(c.uiState.value.canControl)
                displayList(stream, channel, 0, null)
                advanceTimeBy(1)
                picture()
                assertFalse(c.uiState.value.hasCurrentPicture)
                assertFalse(c.uiState.value.canControl)
                displayList(stream, channel, 0, 20)
                picture()
                assertTrue(c.uiState.value.canControl)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun legacyOmittedListUsesTheDefaultButAnEmptyListWaitsForTheScreen() = runTest {
        val channel = FakeHostChannel().handle("remoteDesktop.open") { count, _ ->
            if (count == 2) legacyOpen("rpc") else buildJsonObject {
                legacyOpen("rpc").forEach { (key, value) -> if (key != "displays") put(key, value) }
            }
        }
        val h = createHarness(useBinaryTransport = false, channel = channel)
        try {
            val controller = h.controller
            fun show() {
                legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
                legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
            }
            controller.start()
            runCurrent()
            displayList(null, channel, 0, 0)
            show()
            assertEquals(0L, controller.place.shown?.id)
            controller.reconnect()
            runCurrent()
            show()
            assertFalse(controller.uiState.value.canControl)
            assertFalse(controller.isFirstFrameWatchdogActive)
            displayList(null, channel, 0, 0)
            show()
            assertTrue(controller.uiState.value.canControl)
            controller.reconnect()
            runCurrent()
            show()
            assertTrue(controller.uiState.value.canControl)
            assertNull(controller.place.shown)
            assertEquals(-1L, RemoteDesktopDisplay.fromJson(buildJsonObject { put("index", 0) }).id)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun selectingDuringOpenNeverPinsAnUnsentDisplayOnEitherTransport() = runTest {
        for (binary in listOf(true, false)) {
            val reply = CompletableDeferred<JsonElement>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { count, _ -> if (count == 1) legacyWithScreens(2) else reply.await() }
                .handle("remoteDesktop.selectDisplay") { _, _ -> buildJsonObject { put("activeDisplayIndex", 1) } }
            val page = RemoteDesktopReturn(DesktopOwner("phone", Any(), "mac")) { 0L }
            val h = createHarness(useBinaryTransport = binary, channel = channel, place = page)
            val c = h.controller
            try {
                fun ready(stream: FakeBinarySession) = sampleSessionReady(stream.viewerId)
                    .copy(displays = screens, activeDisplayIndex = 2)
                fun picture(index: Int) {
                    val stream = h.transport?.openedSessions?.last()
                    if (stream != null) renderVideo(stream, index) else {
                        legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, index)
                        legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, index)
                    }
                }
                fun blocked() {
                    assertFalse(c.uiState.value.canSelectDisplay)
                    c.selectDisplay(1)
                    assertNull(page.manual)
                }
                c.start()
                runCurrent()
                h.transport?.openedSessions?.single()?.let { bringToLive(it, RemoteDesktopRouteKind.DIRECT, ready = ready(it)) }
                picture(2)
                assertTrue(c.uiState.value.canControl)
                c.reconnect()
                blocked()
                runCurrent()
                val second = h.transport?.openedSessions?.last()
                if (second != null) {
                    second.emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.LIVE,
                        RemoteDesktopRouteKind.DIRECT))
                    runCurrent()
                } else assertEquals(2, channel.count("remoteDesktop.open"))
                blocked()
                fun selections() = second?.sentMessages?.count { it is RemoteDesktopViewerToHostControl.SessionSelectDisplay }
                    ?: channel.count("remoteDesktop.selectDisplay")
                assertEquals(0, selections())
                if (second != null) second.emit(RemoteDesktopBinaryInbound.Control(ready(second)))
                else reply.complete(legacyWithScreens(2))
                runCurrent()
                picture(2)
                assertTrue(c.uiState.value.canControl)
                assertEquals(20L, page.shown?.id)
                assertTrue(c.uiState.value.canSelectDisplay)
                c.selectDisplay(1)
                runCurrent()
                assertEquals(1, selections())
                picture(1)
                assertTrue(c.uiState.value.canControl)
                c.closeAndRelease()
                val back = RemoteDesktopReturn(requireNotNull(page.owner)) { 1L }
                assertEquals(10L, back.shown?.id)
                assertEquals(1, back.target(screens, 2))
            } finally {
                reply.complete(legacyWithScreens(2))
                h.tearDown()
            }
        }
    }

    @Test
    fun lateStatusCannotBlockOpenOrOverrideAnExplicitSelection() = runTest {
        val reply = CompletableDeferred<JsonElement>()
        val h = createHarness(channel = FakeHostChannel().handle("remoteDesktop.status") { _, _ -> reply.await() })
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            bringToLive(first, RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(first.viewerId).copy(displays = screens, activeDisplayIndex = 2))
            renderVideo(first, display = 2)
            controller.reconnect()
            runCurrent()
            val second = sessions[1]
            assertNull(RemoteDesktopBinarySession.buildControlMeta(second.viewerId, second.openParams)["displayIndex"])
            second.emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.LIVE, RemoteDesktopRouteKind.DIRECT))
            renderVideo(second)
            assertFalse(controller.uiState.value.canControl)
            second.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady(second.viewerId).copy(displays = emptyList())))
            runCurrent()
            renderVideo(second)
            assertFalse(controller.uiState.value.canControl)
            assertFalse(controller.isFirstFrameWatchdogActive)
            val list = listOf(zero, main, side.copy(index = 3))
            val changed = RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.DisplaysChanged(list, 0))
            second.emit(changed)
            second.emit(changed)
            runCurrent()
            assertEquals(listOf(3), second.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionSelectDisplay>()
                .map { it.displayIndex })
            controller.selectDisplay(1)
            reply.complete(buildJsonObject { put("displays", displayTable(screens)) })
            second.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.DisplaysChanged(list, 3)))
            renderVideo(second, display = 3)
            assertFalse(controller.uiState.value.canControl)
            renderVideo(second, display = 1)
            assertEquals(10L, controller.place.shown?.id)
            assertEquals(listOf(3, 1), second.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionSelectDisplay>()
                .map { it.displayIndex })
        } finally {
            h.tearDown()
        }
    }

    private fun TestScope.displayList(
        session: FakeBinarySession?, channel: FakeHostChannel, index: Int, id: Int?, ready: Boolean = false,
    ) {
        if (session != null) {
            val displays = if (id == null) emptyList() else listOf(
                sampleSessionReady().displays.single().copy(index = index, id = id.toLong()),
            )
            val update = if (ready) {
                sampleSessionReady(session.viewerId).copy(displays = displays, activeDisplayIndex = index)
            } else RemoteDesktopHostToViewerControl.DisplaysChanged(displays, index)
            session.emit(RemoteDesktopBinaryInbound.Control(update))
        } else {
            channel.emit(buildJsonObject {
                put("type", "remoteDesktop.displays")
                put("viewerId", "rpc")
                put("activeDisplayIndex", index)
                put("displays", buildJsonArray {
                    if (id != null) add(buildJsonObject {
                        put("index", index)
                        put("id", id)
                        put("width", 1920)
                        put("height", 1080)
                    })
                })
            })
        }
        runCurrent()
    }

    @Test
    fun `replacement removal and background switches require new video on both transports`() = runTest {
        for (binary in listOf(true, false)) {
            for (change in listOf("replace", "remove", "paused", "ready")) {
                if (!binary && change == "ready") continue
                val calls = mutableListOf<JsonElement?>()
                val channel = FakeHostChannel()
                    .handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
                    .handle("remoteDesktop.input") { _, params ->
                        calls.add(params["event"])
                        JsonNull
                    }
                val h = createHarness(useBinaryTransport = binary, channel = channel)
                try {
                    val controller = h.controller
                    controller.start()
                    runCurrent()
                    val session = h.transport?.openedSessions?.single()
                    if (session != null) bringToLive(session, RemoteDesktopRouteKind.LAN_DIRECT)
                    fun display(index: Int, id: Int?, ready: Boolean = false) =
                        displayList(session, channel, index, id, ready)
                    fun picture(index: Int) {
                        if (session != null) renderVideo(session, display = index)
                        else {
                            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, index)
                            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, index, capturedUs = testScheduler.currentTime * 1000 + 2)
                        }
                    }
                    fun sent(): List<JsonElement?> = session?.inputs()?.map { it.toJson() } ?: calls
                    display(0, 1)
                    picture(0)
                    assertTrue(controller.uiState.value.canControl)
                    display(0, 1)
                    assertTrue(controller.uiState.value.canControl)
                    val previousReset = controller.decoder.currentResetGeneration
                    val index = if (change == "paused") 1 else 0
                    if (change == "paused") controller.setLifecyclePaused(true)
                    display(index, if (change == "remove") null else 2, ready = change == "ready")
                    assertFalse(controller.uiState.value.hasCurrentPicture, change)
                    assertTrue(controller.decoder.currentResetGeneration > previousReset, change)
                    if (change == "paused") {
                        assertFalse(controller.isFirstFrameWatchdogActive)
                        controller.setLifecyclePaused(false)
                        runCurrent()
                        assertTrue(controller.isFirstFrameWatchdogActive)
                        if (session != null) {
                            assertTrue(session.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoRequestKeyframe))
                        } else assertEquals(1, channel.count("remoteDesktop.requestKeyframe"))
                        picture(0)
                    }
                    if (change == "remove") display(0, 2)
                    advanceTimeBy(1) // The new picture must be captured after replacement or removal.
                    assertFalse(controller.uiState.value.canControl)
                    val text = RemoteDesktopInputEvent.Text("new")
                    val click = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK)
                    val up = RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP)
                    controller.sendInput(text)
                    controller.sendInput(click)
                    controller.sendInput(up)
                    runCurrent()
                    assertEquals(listOf(up.toJson()), sent(), change)
                    picture(index)
                    assertTrue(controller.uiState.value.canControl)
                    controller.sendInput(text)
                    controller.sendInput(click)
                    runCurrent()
                    assertEquals(listOf(up.toJson(), text.toJson(), click.toJson()), sent(), change)
                } finally {
                    h.tearDown()
                }
            }
        }
    }

    @Test
    fun `a route change keeps the old image read only until new video renders`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val old = sessions.single()
            bringToLive(old, RemoteDesktopRouteKind.RD_RELAY)
            renderVideo(old)
            old.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.RD_RELAY))
            runCurrent()
            assertEquals(2, sessions.size)
            val direct = sessions.last()
            bringToLive(direct, RemoteDesktopRouteKind.LAN_DIRECT)
            sendVideoPacket(direct, RemoteDesktopFrameKind.CONFIG, 1u)
            assertTrue(h.controller.uiState.value.hasRenderedVideo)
            h.controller.sendInput(RemoteDesktopInputEvent.Text("stale"))
            advanceTimeBy(2_000)
            runCurrent()
            assertTrue(direct.inputs().isEmpty())
            sendVideoPacket(direct, RemoteDesktopFrameKind.KEY, 2u)
            val text = RemoteDesktopInputEvent.Text("live")
            h.controller.sendInput(text)
            assertEquals(listOf(text), direct.inputs())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `legacy recovery falls back to pause and resume only while the viewer is still waiting`() = runTest {
        for (ending in listOf("waiting", "closed", "rendered")) {
            val reply = CompletableDeferred<Unit>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
                .handle("remoteDesktop.requestKeyframe") { _, _ ->
                    reply.await()
                    error("Unsupported keyframe request")
                }
            val h = createHarness(useBinaryTransport = false, channel = channel)
            try {
                h.controller.start()
                runCurrent()
                channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", "no_active_display")
                })
                runCurrent()
                advanceTimeBy(2_000)
                h.controller.dismissNotice()
                assertEquals(0, channel.count("remoteDesktop.requestKeyframe"))
                channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.displays")
                    put("viewerId", "rpc")
                    put("activeDisplayIndex", 0)
                    put("displays", buildJsonArray {
                        add(buildJsonObject {
                            put("index", 0)
                            put("id", 1)
                        })
                    })
                })
                runCurrent()
                assertEquals(1, channel.count("remoteDesktop.requestKeyframe"))
                if (ending == "closed") h.controller.closeAndRelease()
                if (ending == "rendered") {
                    legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
                    legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
                    assertTrue(h.controller.uiState.value.hasCurrentPicture)
                }
                reply.complete(Unit)
                runCurrent()
                val expected = if (ending == "waiting") listOf("rpc" to true, "rpc" to false) else emptyList()
                assertEquals(expected, channel.pauseCalls.toList(), ending)
                h.controller.closeAndRelease()
                advanceTimeBy(30_000)
                runCurrent()
                assertEquals(1, channel.count("remoteDesktop.requestKeyframe"))
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun earlyAndLateCursorsLeaveTheCenterAloneUntilLocalMovement() = runTest {
        for (binary in listOf(true, false)) for (pause in listOf(true, false)) for (early in listOf(true, false)) {
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyWithScreens(2) }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            val c = h.controller
            val page = c.place
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId).copy(displays = screens, activeDisplayIndex = 2))
                fun picture(index: Int) {
                    if (stream != null) renderVideo(stream, index) else {
                        legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, index)
                        legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, index)
                    }
                }
                fun cursor() {
                    if (stream != null) stream.emit(RemoteDesktopBinaryInbound.Control(
                        RemoteDesktopHostToViewerControl.CursorState(RemoteDesktopCursorState(0.01, 0.01, true))))
                    else channel.emit(buildJsonObject {
                        put("type", "remoteDesktop.cursor")
                        put("viewerId", "rpc")
                        put("x", 0.01)
                        put("y", 0.01)
                    })
                    runCurrent()
                    assertEquals(0.01f, page.viewport.value.cursorX)
                }
                picture(2)
                val move = RemoteDesktopInputEvent.MouseMove(0.72, 0.5)
                c.screenInput.send(move)
                page.viewport.value = TrackpadViewportState(zoom = 3f, panX = 0.72f)
                advanceTimeBy(500)
                if (pause) {
                    c.setLifecyclePaused(true)
                    runCurrent()
                    c.setLifecyclePaused(false)
                    runCurrent()
                } else {
                    displayList(stream, channel, 3, 20)
                    c.screenInput.send(move) // A blocked move cannot restart following.
                }
                if (early) cursor()
                picture(if (pause) 2 else 3)
                if (!early) cursor()
                assertTrue(c.uiState.value.canControl)
                repeat(2) {
                    page.layout(DesktopKeyboardPlacement(0f, false, false), TrackpadViewportArea(), true)
                    assertEquals(0.72f, page.viewport.value.panX)
                }
                c.screenInput.send(move)
                cursor()
                assertTrue(page.viewport.value.panX < 0.72f)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aReusedOrAmbiguousIndexRejectsQueuedOutputAndCapturesThroughTheChange() = runTest {
        for (binary in listOf(true, false)) for (duplicate in listOf(false, true)) {
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyWithScreens(2) }
            val posted = mutableListOf<() -> Unit>()
            val h = createHarness(useBinaryTransport = binary, channel = channel, mainExecutor = { posted.add(it) })
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId).copy(displays = screens, activeDisplayIndex = 2))
                fun frame(seq: Int, time: Long) {
                    val kind = if (time == 0L) RemoteDesktopFrameKind.CONFIG else RemoteDesktopFrameKind.KEY
                    if (stream != null) sendVideoPacket(stream, kind, seq.toUInt(), 2, capturedUs = time)
                    else legacyPacket(channel, kind, seq, 2, capturedUs = time)
                }
                fun deliver() {
                    posted.toList().also { posted.clear() }.forEach { it() }
                    runCurrent()
                }
                frame(1, 0)
                frame(2, 5_000_000)
                deliver()
                assertEquals(20L, c.place.shown?.id)
                advanceTimeBy(500)
                frame(3, 5_480_000)
                assertTrue(posted.isNotEmpty())
                val next = if (duplicate) listOf(side.copy(primary = true), side.copy(index = 3))
                    else listOf(side.copy(id = 99, primary = true))
                if (stream != null) stream.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.DisplaysChanged(next, 2)))
                else channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.displays")
                    put("viewerId", "rpc")
                    put("activeDisplayIndex", 2)
                    put("displays", displayTable(next))
                })
                runCurrent()
                deliver()
                assertFalse(c.uiState.value.hasCurrentPicture)
                advanceTimeBy(100)
                frame(4, 0)
                frame(5, 5_480_000)
                frame(6, 5_500_000)
                deliver()
                assertFalse(c.uiState.value.canControl)
                assertEquals(20L, c.place.shown?.id)
                frame(7, 5_560_000)
                deliver()
                assertTrue(c.uiState.value.canControl)
                assertEquals(if (duplicate) -1L else 99L, c.place.shown?.id)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun undatedPicturesNeedANewViewerWhenAHostReusesTheScreenNumber() = runTest {
        for (binary in listOf(true, false)) {
            val replacement = side.copy(id = 99, index = 0)
            val channel = FakeHostChannel().handle("remoteDesktop.open") { count, _ -> buildJsonObject {
                legacyOpen(if (count == 1) "rpc" else "fresh").forEach { (key, value) -> put(key, value) }
                put("displays", displayTable(listOf(if (count == 1) zero else replacement)))
            } }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            try {
                h.controller.start()
                runCurrent()
                val old = h.transport?.openedSessions?.single()
                fun picture(stream: FakeBinarySession?, viewer: String) {
                    if (stream != null) {
                        sendVideoPacket(stream, RemoteDesktopFrameKind.CONFIG, 1u, capturedUs = 0)
                        sendVideoPacket(stream, RemoteDesktopFrameKind.KEY, 2u, capturedUs = 0)
                    } else {
                        legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0, viewer = viewer)
                        legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0, viewer = viewer)
                    }
                }
                if (old != null) bringToLive(old, RemoteDesktopRouteKind.DIRECT)
                picture(old, "rpc")
                assertTrue(h.controller.uiState.value.canControl)
                displayList(old, channel, 0, 99)
                val fresh = h.transport?.openedSessions?.get(1)
                if (fresh != null) bringToLive(fresh, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(fresh.viewerId).copy(displays = listOf(replacement)))
                else assertEquals(2, channel.count("remoteDesktop.open"))
                picture(old, "rpc")
                assertFalse(h.controller.uiState.value.canControl)
                picture(fresh, "fresh")
                assertTrue(h.controller.uiState.value.canControl)
                assertEquals(99L, h.controller.place.shown?.id)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aRestartedCaptureClockRendersItsFirstPositiveFrameWithoutFurtherRequests() = runTest {
        // The second restart is below only the rejected timestamp, not the last rendered one.
        for (binary in listOf(true, false)) for (restart in listOf(1L, 60_100_000L)) {
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
                put("mode", "view")
            } }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId, RemoteDesktopMode.VIEW))
                fun frame(seq: Int, time: Long, cursor: Boolean = false) {
                    val kind = if (time == 0L) RemoteDesktopFrameKind.CONFIG else RemoteDesktopFrameKind.KEY
                    if (stream != null) sendVideoPacket(stream, kind, seq.toUInt(), included = cursor, capturedUs = time)
                    else legacyPacket(channel, kind, seq, 0, included = cursor, capturedUs = time)
                }
                fun requests() = stream?.sentMessages?.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                    ?: channel.count("remoteDesktop.requestKeyframe")
                frame(1, 0)
                frame(2, 60_000_000)
                assertTrue(c.uiState.value.hasCurrentPicture)
                advanceTimeBy(500)
                if (binary) notify(h, "display_asleep") else channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", "display_asleep")
                })
                runCurrent()
                advanceTimeBy(1_000)
                frame(3, 0)
                frame(4, 60_480_000)
                assertTrue(c.uiState.value.waitingForPicture)
                assertEquals(1, requests())
                advanceTimeBy(100)
                frame(5, restart)
                assertTrue(c.uiState.value.hasCurrentPicture)
                assertFalse(c.uiState.value.canControl)
                advanceTimeBy(300)
                frame(6, restart + 300_000, cursor = true)
                assertTrue(c.uiState.value.cursorIncluded)
                advanceTimeBy(4_000)
                assertEquals(1, requests())
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun sleepingViewersCoalesceRejectedPicturesAndRecheckTheDisplayBeforeRetrying() = runTest {
        for (binary in listOf(true, false)) for (end in listOf("still", "gap", "picture", "closed", "paused", "switch")) {
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                legacyWithScreens().forEach { (key, value) -> put(key, value) }
                put("mode", "view")
            } }.handle("remoteDesktop.selectDisplay") { _, _ -> buildJsonObject { put("activeDisplayIndex", 1) } }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId, RemoteDesktopMode.VIEW).withSideDisplay())
                fun video(seq: Int, captured: Long) {
                    val kind = if (seq == 1 || seq == 3) RemoteDesktopFrameKind.CONFIG else RemoteDesktopFrameKind.KEY
                    if (stream != null) sendVideoPacket(stream, kind, seq.toUInt(), capturedUs = captured)
                    else legacyPacket(channel, kind, seq, 0, capturedUs = captured)
                }
                fun requests() = stream?.sentMessages?.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                    ?: channel.count("remoteDesktop.requestKeyframe")
                video(1, 0)
                video(2, 5_000_000)
                assertTrue(c.uiState.value.hasCurrentPicture)
                assertFalse(c.uiState.value.canControl)
                advanceTimeBy(500)
                if (binary) notify(h, "display_asleep") else channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", "display_asleep")
                })
                runCurrent()
                video(3, 0)
                video(4, 0)
                advanceTimeBy(100)
                video(5, 0)
                video(6, 0)
                assertEquals(1, requests())
                assertTrue(c.uiState.value.waitingForPicture)
                when (end) {
                    "picture" -> video(7, 5_600_000)
                    "paused" -> c.setLifecyclePaused(true)
                    "closed" -> c.closeAndRelease()
                    "switch" -> c.selectDisplay(1)
                }
                advanceTimeBy(2800)
                if (end == "gap") video(7, 5_480_000)
                val before = if (end == "gap") 2 else 1
                advanceTimeBy(if (end == "gap") 300L else 100L)
                assertEquals(before, requests(), end)
                runCurrent()
                val waiting = end == "still" || end == "gap"
                assertEquals(if (waiting) before + 1 else before, requests(), end)
                if (waiting) {
                    video(8, 0)
                    assertTrue(c.uiState.value.hasCurrentPicture)
                }
                advanceTimeBy(4000)
                assertEquals(if (waiting) before + 1 else before, requests(), end)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun lateCapturesCannotRestoreASleepingOrMissingDisplay() = checkLateCaptures("no_active_display", "display_asleep")

    @Test
    fun emptyDisplayListWithoutNoticeRejectsOldAndSimultaneousCaptures() = checkLateCaptures(null)

    private fun checkLateCaptures(vararg interruptions: String?) = runTest {
        for (binary in listOf(true, false)) for (code in interruptions) {
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val session = h.transport?.openedSessions?.singleOrNull()
                if (binary) bringToLive(requireNotNull(session), RemoteDesktopRouteKind.DIRECT)
                fun frame(kind: RemoteDesktopFrameKind, seq: Int, captured: Long) {
                    if (session != null) sendVideoPacket(session, kind, seq.toUInt(), capturedUs = captured)
                    else legacyPacket(channel, kind, seq, 0, capturedUs = captured)
                }
                fun notice(name: String) {
                    if (session != null) notify(h, name) else {
                        channel.emit(buildJsonObject {
                            put("type", "remoteDesktop.notice")
                            put("viewerId", "rpc")
                            put("code", name)
                        })
                        runCurrent()
                    }
                }
                if (code == null) displayList(session, channel, 0, 1)
                frame(RemoteDesktopFrameKind.CONFIG, 1, 0)
                frame(RemoteDesktopFrameKind.KEY, 2, 5_000_000)
                assertTrue(controller.uiState.value.canControl)
                advanceTimeBy(500)
                if (code == null) {
                    displayList(session, channel, 0, null)
                    assertNull(controller.uiState.value.hostWait.display)
                    assertFalse(controller.uiState.value.hasCurrentPicture)
                    displayList(session, channel, 0, 1)
                } else {
                    notice(code)
                    notice("screen_locked")
                    notice("screen_unlocked")
                    notice("display_ready")
                }
                advanceTimeBy(100)
                frame(RemoteDesktopFrameKind.CONFIG, 3, 0)
                assertFalse(controller.uiState.value.canControl)
                // New sequence numbers and later delivery do not make these pictures new.
                frame(RemoteDesktopFrameKind.KEY, 4, 5_480_000)
                frame(RemoteDesktopFrameKind.KEY, 5, 5_500_000)
                assertFalse(controller.uiState.value.hasCurrentPicture)
                assertFalse(controller.uiState.value.canControl)
                controller.sendScreenInput(RemoteDesktopInputEvent.Wheel(0.0, 40.0))
                controller.sendScreenInput(RemoteDesktopInputEvent.MouseButton(
                    RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK,
                ))
                runCurrent()
                if (session != null) assertTrue(session.inputs().isEmpty()) else assertEquals(0, channel.count("remoteDesktop.input"))
                frame(RemoteDesktopFrameKind.KEY, 6, 5_560_000)
                assertTrue(controller.uiState.value.canControl)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun missingDisplaySurvivesLockAndSameDisplayWaitsForANewPicture() = runTest {
        val h = createHarness()
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            renderVideo(session)
            val display = requireNotNull(controller.uiState.value.activeDisplay)
            val click = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK)
            val wheel = RemoteDesktopInputEvent.Wheel(0.0, 40.0, 0.4, 0.6)
            fun tryPointer() {
                controller.sendScreenInput(wheel)
                controller.sendScreenInput(click)
                runCurrent()
            }
            for (code in listOf("no_active_display", "screen_locked", "screen_unlocked")) {
                notify(h, code)
                assertEquals("no_active_display", controller.uiState.value.hostWait.display)
                assertFalse(controller.uiState.value.canWake(false))
                tryPointer()
                assertTrue(session.inputs().isEmpty())
            }
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.DisplaysChanged(listOf(display), display.index),
            ))
            runCurrent()
            assertNull(controller.uiState.value.hostWait.display)
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 3u)
            tryPointer()
            assertTrue(session.inputs().isEmpty())
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 4u)
            tryPointer()
            assertEquals(listOf(wheel, click), session.inputs())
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
                val prior = if (code == "screen_locked") 3 else 0
                assertEquals(prior, requests(), recovery)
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
                assertEquals(prior + 1, requests(), recovery)
                advanceTimeBy(1_500)
                runCurrent()
                assertEquals(prior + 2, requests(), recovery)
                advanceTimeBy(13_500)
                runCurrent()
                assertEquals(prior + 3, requests(), recovery)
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
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId).withSideDisplay())
            notify(h, "no_active_display")
            renderVideo(session)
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
            assertTrue(controller.uiState.value.canWake(false))
            controller.wakeDisplay(false)
            assertEquals(listOf(RemoteDesktopInputEvent.Key("ShiftLeft")), second.inputs())
            notify(h, "display_ready")
            assertNull(controller.uiState.value.hostWait.display)
            assertFalse(controller.uiState.value.canWake(false))
            assertTrue(controller.isFirstFrameWatchdogActive)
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
    fun confirmedDisplaySwitchCanWakeBeforeTheLivePhaseAndFirstPicture() = runTest {
        val h = createHarness()
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val ready = sampleSessionReady(session.viewerId)
            val second = ready.displays.single().copy(id = 2, index = 1)
            session.emit(RemoteDesktopBinaryInbound.Control(ready.copy(displays = ready.displays + second)))
            runCurrent()
            controller.selectDisplay(1)
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.DisplaysChanged(ready.displays + second, 1),
            ))
            runCurrent()
            val move = RemoteDesktopInputEvent.MouseMove(0.3, 0.7)
            controller.wakeDisplay(false, move)
            assertTrue(session.inputs().isEmpty())
            notify(h, "display_asleep")
            val state = controller.uiState.value
            assertEquals(1, state.activeDisplayIndex)
            assertFalse(state.phase is RemoteDesktopSessionUiState.Phase.Live)
            assertFalse(state.canControl)
            assertTrue(state.canWake(false))
            controller.wakeDisplay(false, move)
            controller.sendScreenInput(RemoteDesktopInputEvent.MouseButton(
                RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK,
            ))
            assertEquals(listOf(move), session.inputs())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun onlyAControllingMouseCanWakeAnExplicitlySleepingDisplayOnce() = runTest {
        val h = createHarness()
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            val move = RemoteDesktopInputEvent.MouseMove(0.75, 0.25)
            controller.wakeDisplay(false, move)
            notify(h, "no_active_display")
            controller.wakeDisplay(false, move)
            notify(h, "display_ready")
            notify(h, "display_asleep")
            notify(h, "screen_locked")
            assertTrue(controller.uiState.value.canWake(false))
            controller.wakeDisplay(true, move)
            session.pendingMode = RemoteDesktopMode.VIEW
            controller.wakeDisplay(false, move)
            assertTrue(session.inputs().isEmpty())
            session.pendingMode = RemoteDesktopMode.CONTROL
            controller.wakeDisplay(false, move)
            controller.wakeDisplay(false, move)
            controller.sendScreenInput(RemoteDesktopInputEvent.Wheel(0.0, 40.0))
            controller.sendScreenInput(RemoteDesktopInputEvent.MouseButton(
                RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK,
            ))
            advanceTimeBy(100)
            assertEquals(listOf(move), session.inputs())
            assertFalse(controller.acceptsPointer)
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
            assertFalse(h.controller.uiState.value.canWake(false))
            h.controller.wakeDisplay(localTouchLocked = false)
            assertTrue(session.inputs().isEmpty())
            h.controller.takeOver()
            assertTrue(session.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionTakeOver))
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(session.viewerId, RemoteDesktopMode.CONTROL, null),
            ))
            runCurrent()
            assertFalse(h.controller.uiState.value.canControl)
            val state = h.controller.uiState
            assertTrue(state.value.canWake(false))
            assertFalse(state.value.showPictureRetry)
            h.controller.wakeDisplay(localTouchLocked = false)
            advanceTimeBy(4_999)
            notify(h, "display_asleep")
            assertFalse(state.value.canWake(false))
            h.controller.wakeDisplay(false)
            val wake = RemoteDesktopInputEvent.Key("ShiftLeft")
            assertEquals(listOf(wake), session.inputs())
            advanceTimeBy(1)
            runCurrent()
            assertTrue(state.value.canWake(false))
            assertTrue(state.value.showPictureRetry)
            h.controller.wakeDisplay(false)
            assertEquals(listOf(wake, wake), session.inputs())
            notify(h, "no_active_display")
            assertFalse(state.value.canWake(false))
            assertTrue(state.value.showPictureRetry)
            assertEquals("no_active_display", state.value.pictureNotice)
            h.controller.wakeDisplay(false)
            assertEquals(listOf(wake, wake), session.inputs())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `only releases and an explicit wake reach a sleeping display before its first picture`() = runTest {
        val clipboard = object : RemoteDesktopPhoneClipboard {
            override val stamp = 1L
            override fun read(images: Boolean, physical: Boolean) = RemoteDesktopPhoneClipboard.Held(stamp, "phone", false)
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
                fun ready(session: FakeBinarySession) = sampleSessionReady(session.viewerId).withSideDisplay().copy(clipboard = true)
                bringToLive(first, RemoteDesktopRouteKind.DIRECT, ready = ready(first))
                if (stage != "first") {
                    renderVideo(first)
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
                renderVideo(session, display = state.activeDisplayIndex)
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

    private fun RemoteDesktopSessionUiState.drawsTrackpadPointer() = drawsPointer(
        hasPicture = hasCurrentPicture && phase is RemoteDesktopSessionUiState.Phase.Live,
        mode = RemoteDesktopTouchMode.TRACKPAD,
        canControl = canControl,
        mouseKeysShown = false,
        hostShowsPointer = cursorVisible,
        pointerInPicture = cursorIncluded,
    )

    @Test
    fun legacyShortcutWaitsForThePictureThenSendsEveryKeyEdge() = runTest {
        val calls = mutableListOf<JsonElement?>()
        val channel = FakeHostChannel()
            .handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
            .handle("remoteDesktop.input") { _, params ->
                calls.add(params["event"])
                JsonNull
            }
        val h = createHarness(useBinaryTransport = false, channel = channel)
        try {
            h.controller.start()
            runCurrent()
            val input = RemoteDesktopInput(h.controllerScope, { false }, h.controller::sendInput)
            val screenshot = RemoteShortcut.groups(emptyList(), mac = false).others.single { it.id == "screenshot" }
            fun press() = h.controller.sendShortcut(input, screenshot, mac = false, locked = false)
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
            assertFalse(press())
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
            assertTrue(press())
            runCurrent()
            assertEquals(screenshot.key.events().map { it.toJson() }, calls)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `legacy packets change the pointer only on output and missing flags keep a pointer`() = runTest {
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
        val h = createHarness(useBinaryTransport = false, channel = channel)
        try {
            h.controller.start()
            runCurrent()
            fun draws() = h.controller.uiState.value.drawsTrackpadPointer()
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
            assertTrue(draws())
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 3, 0, included = true)
            assertTrue(draws())
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 4, 0, included = true)
            assertFalse(draws())
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 5, 0)
            assertFalse(draws())
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 6, 0)
            assertTrue(draws())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `output posted before a display reset cannot unlock the replacement on the main thread`() = runTest {
        val posted = mutableListOf<() -> Unit>()
        val h = createHarness(mainExecutor = { posted.add(it) })
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId).withSideDisplay())
            fun deliver() {
                assertTrue(posted.isNotEmpty())
                val work = posted.toList()
                posted.clear()
                work.forEach { it() }
            }
            renderVideo(session, included = true)
            h.controller.selectDisplay(1)
            deliver()
            assertFalse(h.controller.uiState.value.canControl)
            renderVideo(session, display = 1)
            deliver()
            assertTrue(h.controller.uiState.value.canControl)
            assertTrue(h.controller.uiState.value.drawsTrackpadPointer())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `draws only one pointer across local cursor toggles display switches and reconnects`() = runTest {
        lateinit var codec: RemoteDesktopVideoDecoderTest.FakeCodecInstance
        val h = createHarness(codecFactory = VideoCodecFactory { _, config ->
            RemoteDesktopVideoDecoderTest.FakeCodecInstance(config, inputCapacity = 1024).also { codec = it }
        })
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
            fun overlayDrawn() = h.controller.uiState.value.drawsTrackpadPointer()
            fun visible(value: Boolean) {
                first.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(RemoteDesktopCursorState(0.5, 0.5, visible = value)),
                ))
                runCurrent()
            }

            renderVideo(first)
            assertTrue(overlayDrawn())
            h.controller.setLocalCursor(false)
            assertTrue(first.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionSetLocalCursor(false)))
            sendVideoPacket(first, RemoteDesktopFrameKind.CONFIG, 3u, included = true)
            assertTrue(overlayDrawn())
            sendVideoPacket(first, RemoteDesktopFrameKind.DELTA, 4u, included = true)
            assertTrue(overlayDrawn())
            assertTrue(codec.queuedInputs.isEmpty())

            // The keyframe may emerge while decoding a different packet. Only its own flag applies.
            codec.emitOutputOnQueue = false
            sendVideoPacket(first, RemoteDesktopFrameKind.KEY, 5u, included = true)
            assertTrue(overlayDrawn())
            visible(false)
            assertTrue(overlayDrawn())
            visible(true)
            assertTrue(overlayDrawn())
            codec.outputFor(0)
            sendVideoPacket(first, RemoteDesktopFrameKind.DELTA, 6u, included = false)
            assertFalse(overlayDrawn())
            visible(false)
            assertTrue(overlayDrawn())
            visible(true)
            assertFalse(overlayDrawn())

            h.controller.setLocalCursor(true)
            sendVideoPacket(first, RemoteDesktopFrameKind.DELTA, 7u, included = false)
            assertFalse(overlayDrawn())
            codec.outputFor(1)
            sendVideoPacket(first, RemoteDesktopFrameKind.DELTA, 8u, included = true)
            assertTrue(overlayDrawn())
            h.controller.setLocalCursor(false)
            codec.outputFor(2)
            codec.outputFor(3)
            sendVideoPacket(first, RemoteDesktopFrameKind.DELTA, 9u, included = false)
            assertFalse(overlayDrawn())

            h.controller.selectDisplay(1)
            assertFalse(overlayDrawn())
            renderVideo(first, display = 0)
            assertFalse(h.controller.uiState.value.hasCurrentPicture)
            renderVideo(first, display = 1, included = true)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            assertFalse(overlayDrawn())
            visible(false)
            assertTrue(overlayDrawn())
            first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            val second = sessions.last()
            assertTrue(second.openParams.localCursor == false)
            bringToLive(second, RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(second.viewerId).copy(displays = displays, activeDisplayIndex = 1),
            )
            renderVideo(second, display = 1, included = true)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            assertFalse(overlayDrawn())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `waking with video only requests one keyframe and keeps ordinary input blocked until config and keyframe render`() = runTest {
        for (binary in listOf(true, false)) {
            val label = if (binary) "binary" else "legacy"
            val rpcInputs = mutableListOf<JsonElement?>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
                .handle("remoteDesktop.input") { _, params ->
                    rpcInputs.add(params["event"])
                    JsonNull
                }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val session = if (binary) {
                    requireNotNull(h.transport).openedSessions.single().also {
                        bringToLive(it, RemoteDesktopRouteKind.DIRECT)
                    }
                } else {
                    null
                }
                fun sendPacket(kind: RemoteDesktopFrameKind, seq: Int, display: Int = 0) {
                    if (session != null) sendVideoPacket(session, kind, seq.toUInt(), display)
                    else legacyPacket(channel, kind, seq, display)
                }
                fun emitNotice(code: String) {
                    if (session != null) {
                        notify(h, code)
                    } else {
                        channel.emit(buildJsonObject {
                            put("type", "remoteDesktop.notice")
                            put("viewerId", "rpc")
                            put("code", code)
                        })
                        runCurrent()
                    }
                }
                fun keyframeRequests(): Int =
                    session?.sentMessages?.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                        ?: channel.count("remoteDesktop.requestKeyframe")
                fun sentInputs(): List<JsonElement?> = session?.inputs()?.map { it.toJson() } ?: rpcInputs.toList()

                sendPacket(RemoteDesktopFrameKind.CONFIG, 1)
                sendPacket(RemoteDesktopFrameKind.KEY, 2)
                assertTrue(controller.uiState.value.hasCurrentPicture, label)
                assertTrue(controller.uiState.value.canControl, label)

                emitNotice("display_asleep")
                assertFalse(controller.uiState.value.hasCurrentPicture, label)
                assertFalse(controller.uiState.value.canControl, label)
                controller.dismissNotice()
                assertNull(controller.uiState.value.noticeCode, label)
                controller.wakeDisplay(localTouchLocked = false)
                runCurrent()
                val wakeKey = RemoteDesktopInputEvent.Key("ShiftLeft")
                assertEquals(listOf(wakeKey.toJson()), sentInputs(), label)
                assertEquals(0, keyframeRequests(), label)

                // Wait past the 300 ms throttle gap, then deliver KEY without CONFIG and several DELTAs (no display_ready).
                advanceTimeBy(300L)
                runCurrent()
                sendPacket(RemoteDesktopFrameKind.KEY, 3)
                sendPacket(RemoteDesktopFrameKind.DELTA, 4)
                sendPacket(RemoteDesktopFrameKind.DELTA, 5)
                assertEquals(1, keyframeRequests(), label)
                assertFalse(controller.uiState.value.hasCurrentPicture, label)
                assertFalse(controller.uiState.value.canControl, label)

                // Ordinary inputs stay blocked until the host answers with CONFIG + KEY.
                controller.sendInput(RemoteDesktopInputEvent.Text("blocked"))
                controller.sendInput(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
                controller.sendInput(RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK))
                advanceTimeBy(100L)
                runCurrent()
                assertEquals(listOf(wakeKey.toJson()), sentInputs(), label)

                sendPacket(RemoteDesktopFrameKind.CONFIG, 6)
                sendPacket(RemoteDesktopFrameKind.KEY, 7)
                assertTrue(controller.uiState.value.hasCurrentPicture, label)
                assertTrue(controller.uiState.value.canControl, label)
                assertNull(controller.uiState.value.noticeCode, label)

                val allowed = RemoteDesktopInputEvent.Text("after-wake")
                controller.sendInput(allowed)
                runCurrent()
                assertEquals(listOf(wakeKey.toJson(), allowed.toJson()), sentInputs(), label)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `locked initial connect requests a picture without timing out and requests a keyframe once the surface attaches`() = runTest {
        for (binary in listOf(true, false)) {
            val label = if (binary) "binary" else "legacy"
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
            val h = createHarness(useBinaryTransport = binary, channel = channel, attachSurface = false)
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val session = if (binary) {
                    requireNotNull(h.transport).openedSessions.single().also {
                        bringToLive(it, RemoteDesktopRouteKind.DIRECT)
                    }
                } else {
                    null
                }
                fun sendPacket(kind: RemoteDesktopFrameKind, seq: Int) {
                    if (session != null) sendVideoPacket(session, kind, seq.toUInt())
                    else legacyPacket(channel, kind, seq, 0)
                }
                fun keyframeRequests(): Int =
                    session?.sentMessages?.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                        ?: channel.count("remoteDesktop.requestKeyframe")

                if (session != null) {
                    notify(h, "screen_locked")
                } else {
                    channel.emit(buildJsonObject {
                        put("type", "remoteDesktop.notice")
                        put("viewerId", "rpc")
                        put("code", "screen_locked")
                    })
                    runCurrent()
                }
                assertTrue(controller.isFirstFrameWatchdogActive, label)

                // Request immediately and at 1.5 and 4 seconds. A locked session stays open.
                advanceTimeBy(16_000L)
                runCurrent()
                assertEquals(3, keyframeRequests(), label)
                assertEquals(RemoteDesktopSessionUiState.Phase.Live, controller.uiState.value.phase, label)

                // CONFIG and KEY arrive before the Surface is mounted: no wasted request yet.
                sendPacket(RemoteDesktopFrameKind.CONFIG, 1)
                sendPacket(RemoteDesktopFrameKind.KEY, 2)
                assertEquals(3, keyframeRequests(), label)
                assertFalse(controller.uiState.value.hasCurrentPicture, label)

                // Mounting the Surface starts the codec and asks once for a keyframe without starting periodic retries.
                controller.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
                runCurrent()
                assertEquals(4, keyframeRequests(), label)
                advanceTimeBy(16_000L)
                runCurrent()
                assertEquals(4, keyframeRequests(), label)
                assertEquals(RemoteDesktopSessionUiState.Phase.Live, controller.uiState.value.phase, label)

                // Host delivers a keyframe; cached CONFIG allows immediate rendering of the lock screen.
                sendPacket(RemoteDesktopFrameKind.KEY, 3)
                assertTrue(controller.uiState.value.hasCurrentPicture, label)
                assertNull(controller.uiState.value.noticeCode, label)
                assertTrue(controller.uiState.value.hostWait.locked, label)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `decoder keyframe recovery stops after close switch or pause and late legacy failure never pauses new video`() = runTest {
        // Part 1: no decoder-driven keyframe request after close, background pause, or display switch.
        for (binary in listOf(true, false)) {
            for (guard in listOf("closed", "backgrounded", "switched")) {
                val label = "${if (binary) "binary" else "legacy"}-$guard"
                val channel = FakeHostChannel()
                    .handle("remoteDesktop.open") { _, _ -> legacyWithScreens() }
                    .handle("remoteDesktop.selectDisplay") { _, _ ->
                        buildJsonObject { put("activeDisplayIndex", 1) }
                    }
                val h = createHarness(useBinaryTransport = binary, channel = channel)
                try {
                    val controller = h.controller
                    controller.start()
                    runCurrent()
                    val session = if (binary) {
                        requireNotNull(h.transport).openedSessions.single().also {
                            bringToLive(it, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(it.viewerId).withSideDisplay())
                        }
                    } else {
                        null
                    }
                    fun sendPacket(kind: RemoteDesktopFrameKind, seq: Int, display: Int = 0) {
                        if (session != null) sendVideoPacket(session, kind, seq.toUInt(), display)
                        else legacyPacket(channel, kind, seq, display)
                    }
                    fun keyframeRequests(): Int =
                        session?.sentMessages?.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                            ?: channel.count("remoteDesktop.requestKeyframe")

                    sendPacket(RemoteDesktopFrameKind.CONFIG, 1)
                    sendPacket(RemoteDesktopFrameKind.KEY, 2)
                    if (session != null) {
                        notify(h, "display_asleep")
                    } else {
                        channel.emit(buildJsonObject {
                            put("type", "remoteDesktop.notice")
                            put("viewerId", "rpc")
                            put("code", "display_asleep")
                        })
                        runCurrent()
                    }
                    advanceTimeBy(300L)
                    runCurrent()

                    when (guard) {
                        "closed" -> controller.closeAndRelease()
                        "backgrounded" -> controller.setLifecyclePaused(true)
                        "switched" -> controller.selectDisplay(1)
                    }
                    runCurrent()
                    val before = keyframeRequests()
                    sendPacket(RemoteDesktopFrameKind.KEY, 3, display = 0)
                    sendPacket(RemoteDesktopFrameKind.DELTA, 4, display = 0)
                    assertEquals(before, keyframeRequests(), label)
                } finally {
                    h.tearDown()
                }
            }
        }

        // Part 2: legacy RPC decoder recovery falls back to pause/resume only if still waiting on the same display.
        for (ending in listOf("waiting", "rendered", "closed", "switched", "backgrounded")) {
            val reply = CompletableDeferred<Unit>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { _, _ -> legacyWithScreens() }
                .handle("remoteDesktop.selectDisplay") { _, _ ->
                    buildJsonObject { put("activeDisplayIndex", 1) }
                }
                .handle("remoteDesktop.requestKeyframe") { _, _ ->
                    reply.await()
                    error("Unsupported keyframe request")
                }
            val h = createHarness(useBinaryTransport = false, channel = channel)
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
                legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
                assertTrue(controller.uiState.value.hasCurrentPicture, ending)

                channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", "display_asleep")
                })
                runCurrent()
                controller.dismissNotice()
                controller.wakeDisplay(localTouchLocked = false)
                advanceTimeBy(300L)
                runCurrent()

                legacyPacket(channel, RemoteDesktopFrameKind.KEY, 3, 0)
                legacyPacket(channel, RemoteDesktopFrameKind.DELTA, 4, 0)
                assertEquals(1, channel.count("remoteDesktop.requestKeyframe"), ending)

                when (ending) {
                    "rendered" -> {
                        legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 5, 0)
                        legacyPacket(channel, RemoteDesktopFrameKind.KEY, 6, 0)
                        assertTrue(controller.uiState.value.hasCurrentPicture, ending)
                    }
                    "closed" -> controller.closeAndRelease()
                    "switched" -> {
                        controller.selectDisplay(1)
                        runCurrent()
                    }
                    "backgrounded" -> {
                        controller.setLifecyclePaused(true)
                        runCurrent()
                        channel.pauseCalls.clear()
                    }
                }

                reply.complete(Unit)
                runCurrent()
                val expectedPauses = if (ending == "waiting") listOf("rpc" to true, "rpc" to false) else emptyList()
                assertEquals(expectedPauses, channel.pauseCalls.toList(), ending)
                if (ending == "rendered") {
                    assertTrue(controller.uiState.value.hasCurrentPicture)
                    assertTrue(controller.uiState.value.canControl)
                }
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `late display_waiting preserves rendered control and sleep wake while keeping slow-display timeout`() = runTest {
        val h = createHarness()
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)

            // (a) After a picture has rendered, a late display_waiting never clears it or blocks control.
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 1u)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 2u)
            assertTrue(controller.uiState.value.hasCurrentPicture)
            assertTrue(controller.uiState.value.canControl)
            notify(h, "display_waiting")
            assertTrue(controller.uiState.value.hasCurrentPicture)
            assertTrue(controller.uiState.value.canControl)
            assertNull(controller.uiState.value.noticeCode)
            val typed = RemoteDesktopInputEvent.Text("still-live")
            controller.sendInput(typed)
            assertEquals(listOf(typed), session.inputs())

            // (b) During sleep (with banner shown or dismissed), display_waiting never displaces wake entry.
            notify(h, "display_asleep")
            assertEquals("display_asleep", controller.uiState.value.noticeCode)
            assertTrue(controller.uiState.value.canWake(localTouchLocked = false))
            notify(h, "display_waiting")
            assertEquals("display_asleep", controller.uiState.value.noticeCode)
            assertTrue(controller.uiState.value.canWake(localTouchLocked = false))
            controller.dismissNotice()
            notify(h, "display_waiting")
            assertNull(controller.uiState.value.noticeCode)
            assertTrue(controller.uiState.value.canWake(localTouchLocked = false))
            controller.wakeDisplay(localTouchLocked = false)
            assertEquals(listOf(typed, RemoteDesktopInputEvent.Key("ShiftLeft")), session.inputs())
        } finally {
            h.tearDown()
        }

        // (c) Before any picture arrives with no host wait, display_waiting shows and keeps the 15 s watchdog.
        val slow = createHarness()
        try {
            slow.controller.start()
            runCurrent()
            val session = requireNotNull(slow.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            notify(slow, "display_waiting")
            assertEquals("display_waiting", slow.controller.uiState.value.noticeCode)
            assertTrue(slow.controller.isFirstFrameWatchdogActive)
            advanceTimeBy(15_000L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout),
                slow.controller.uiState.value.phase,
            )
        } finally {
            slow.tearDown()
        }
    }
}
