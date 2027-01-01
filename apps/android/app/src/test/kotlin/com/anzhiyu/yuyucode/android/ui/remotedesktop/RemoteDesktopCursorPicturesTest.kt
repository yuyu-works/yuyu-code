package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorImage
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.CRC32
import java.util.zip.Deflater
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopCursorPicturesTest {
    private val capabilities = listOf(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY)

    private fun writeUInt32BE(out: ByteArray, offset: Int, value: Long) {
        out[offset] = ((value ushr 24) and 0xffL).toByte()
        out[offset + 1] = ((value ushr 16) and 0xffL).toByte()
        out[offset + 2] = ((value ushr 8) and 0xffL).toByte()
        out[offset + 3] = (value and 0xffL).toByte()
    }

    private fun pngChunk(type: String, data: ByteArray): ByteArray {
        val typeBytes = type.toByteArray(Charsets.US_ASCII)
        val crc = CRC32().apply {
            update(typeBytes)
            update(data)
        }
        return ByteArray(12 + data.size).apply {
            writeUInt32BE(this, 0, data.size.toLong())
            typeBytes.copyInto(this, destinationOffset = 4)
            data.copyInto(this, destinationOffset = 8)
            writeUInt32BE(this, 8 + data.size, crc.value)
        }
    }

    private fun buildCursorImage(
        id: String,
        width: Int = 16,
        height: Int = 16,
        hotX: Int = 3,
        hotY: Int = 5,
        scale: Int = 1,
    ): RemoteDesktopCursorImage {
        val pixelW = width * scale
        val pixelH = height * scale
        val raw = ByteArray(pixelH * (1 + pixelW * 4))
        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val idat = ByteArrayOutputStream()
        val buf = ByteArray(256)
        while (!deflater.finished()) {
            val n = deflater.deflate(buf)
            if (n > 0) idat.write(buf, 0, n)
        }
        deflater.end()

        val ihdr = ByteArray(13).apply {
            writeUInt32BE(this, 0, pixelW.toLong())
            writeUInt32BE(this, 4, pixelH.toLong())
            this[8] = 8
            this[9] = 6
        }
        val png = ByteArrayOutputStream().apply {
            write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
            write(pngChunk("IHDR", ihdr))
            write(pngChunk("IDAT", idat.toByteArray()))
            write(pngChunk("IEND", ByteArray(0)))
        }.toByteArray()

        return requireNotNull(
            RemoteDesktopCursorImage.fromJson(
                JsonObject(
                    mapOf(
                        "type" to JsonPrimitive("cursor.image"),
                        "id" to JsonPrimitive(id),
                        "width" to JsonPrimitive(width),
                        "height" to JsonPrimitive(height),
                        "hotX" to JsonPrimitive(hotX),
                        "hotY" to JsonPrimitive(hotY),
                        "png" to JsonPrimitive(Base64.getEncoder().encodeToString(png)),
                    ),
                ),
            ),
        )
    }

    private fun hexId(index: Int): String = index.toString(16).padStart(16, '0')

    @Test
    fun decodes1x2xAndOversizedCursorBitmapsWithClampedDpMetrics() {
        val pic1x = requireNotNull(decodeRemoteDesktopCursorPicture(buildCursorImage(hexId(1), 16, 12, 2, 3, scale = 1)))
        assertEquals(16, pic1x.bitmap.width)
        assertEquals(12, pic1x.bitmap.height)
        assertEquals(16f, pic1x.widthDp, 1e-4f)
        assertEquals(12f, pic1x.heightDp, 1e-4f)
        assertEquals(2f, pic1x.hotXDp, 1e-4f)
        assertEquals(3f, pic1x.hotYDp, 1e-4f)

        val pic2x = requireNotNull(decodeRemoteDesktopCursorPicture(buildCursorImage(hexId(2), 16, 16, 4, 6, scale = 2)))
        assertEquals(32, pic2x.bitmap.width)
        assertEquals(32, pic2x.bitmap.height)
        assertEquals(16f, pic2x.widthDp, 1e-4f)
        assertEquals(16f, pic2x.heightDp, 1e-4f)
        assertEquals(4f, pic2x.hotXDp, 1e-4f)
        assertEquals(6f, pic2x.hotYDp, 1e-4f)

        val wide = requireNotNull(decodeRemoteDesktopCursorPicture(buildCursorImage(hexId(3), 128, 64, 100, 16, scale = 1)))
        assertEquals(128, wide.bitmap.width)
        assertEquals(64, wide.bitmap.height)
        assertEquals(96f, wide.widthDp, 1e-4f)
        assertEquals(48f, wide.heightDp, 1e-4f)
        assertEquals(75f, wide.hotXDp, 1e-4f)
        assertEquals(12f, wide.hotYDp, 1e-4f)
    }

    @Test
    fun placementKeepsConstantDpSizeAndPresetHotspotAcrossZoomPanAndRotation() {
        val portraitRect = VideoCanvasRect(left = 0f, top = 240f, width = 1080f, height = 607.5f)
        val landscapeRect = VideoCanvasRect(left = 180f, top = 0f, width = 1920f, height = 1080f)
        val viewports = listOf(
            TrackpadViewportState(cursorX = 0.5f, cursorY = 0.5f, zoom = 1f, panX = 0.5f, panY = 0.5f),
            TrackpadViewportState(cursorX = 0.72f, cursorY = 0.31f, zoom = 2.5f, panX = 0.68f, panY = 0.35f),
            TrackpadViewportState(cursorX = 0.12f, cursorY = 0.88f, zoom = 4f, panX = 0.25f, panY = 0.82f),
        )
        for (rect in listOf(portraitRect, landscapeRect)) {
            for (density in listOf(1f, 2f, 3f)) {
                for (vp in viewports) {
                    val placement = cursorPicturePlacement(
                        viewport = vp,
                        videoRect = rect,
                        density = density,
                        widthDp = 96f,
                        heightDp = 48f,
                        hotXDp = 75f,
                        hotYDp = 12f,
                    )
                    // Size stays constant in dp regardless of viewport zoom.
                    assertEquals((96f * density).roundToInt(), placement.widthPx)
                    assertEquals((48f * density).roundToInt(), placement.heightPx)

                    // Hotspot lands on the exact same screen pixel as preset shapes.
                    val (vx, vy) = vp.desktopToViewportNormalized(vp.cursorX, vp.cursorY)
                    val presetPx = rect.left + vx * rect.width
                    val presetPy = rect.top + vy * rect.height
                    assertTrue(abs((placement.leftPx + 75f * density) - presetPx) <= 1f)
                    assertTrue(abs((placement.topPx + 12f * density) - presetPy) <= 1f)
                }
            }
        }
    }

    @Test
    fun controllerResolvesEarlyLateAndMissingImagesAndClearsAcrossSessions() = runTest {
        val decodeDispatcher = StandardTestDispatcher(testScheduler)
        val decodes = AtomicInteger(0)
        val owner = DesktopOwner(account = "acct-1", pairing = Any(), host = "host-1")
        val h = createHarness(
            place = RemoteDesktopReturn(owner = owner),
            cursorPicturesFactory = { scope, uiState ->
                RemoteDesktopCursorPictures(
                    scope = scope,
                    uiState = uiState,
                    decodeDispatcher = decodeDispatcher,
                    decode = { image ->
                        decodes.incrementAndGet()
                        decodeRemoteDesktopCursorPicture(image)
                    },
                )
            },
        )
        try {
            h.controller.start()
            runCurrent()
            val first = requireNotNull(h.transport).openedSessions.single()
            assertEquals(true, RemoteDesktopBinarySession.buildControlMeta(first.viewerId, first.openParams).bool("cursorImages"))

            // Old host without cursor.image capability ignores cursor images completely.
            bringToLive(first, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(first.viewerId))
            val idA = hexId(1)
            val imgA = buildCursorImage(idA, width = 20, height = 20, hotX = 10, hotY = 10, scale = 2)
            first.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(imgA)))
            first.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.5, 0.5, visible = true, shape = "ibeam", image = idA),
                    ),
                ),
            )
            runCurrent()
            assertEquals(0, decodes.get())
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("ibeam", h.controller.uiState.value.cursorShape)

            // Reconnect to a capable host.
            h.controller.reconnect()
            runCurrent()
            val second = h.transport.openedSessions.last()
            bringToLive(
                second,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(second.viewerId, capabilities = capabilities),
            )
            renderVideo(second, included = false)

            // 1) Image arrives before cursor.state.
            second.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(imgA)))
            runCurrent()
            assertEquals(1, decodes.get())
            second.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.4, 0.6, visible = true, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            val picA = requireNotNull(h.controller.uiState.value.cursorPicture)
            assertEquals(idA, picA.id)

            // Moving cursor keeps the exact same decoded picture instance without re-decoding.
            second.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.45, 0.65, visible = true, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            assertSame(picA, h.controller.uiState.value.cursorPicture)
            assertEquals(1, decodes.get())

            // Hiding cursor drops custom picture so trackpad/mouse fall back to preset arrow,
            // while view-only and direct touch stay hidden.
            second.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.45, 0.65, visible = false, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            val hiddenState = h.controller.uiState.value
            assertNull(hiddenState.cursorPicture)
            assertEquals("arrow", hiddenState.cursorShape)
            assertTrue(
                drawsPointer(
                    hasPicture = hiddenState.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.TRACKPAD,
                    canControl = hiddenState.canControl,
                    mouseKeysShown = false,
                    hostShowsPointer = hiddenState.cursorVisible,
                    pointerInPicture = hiddenState.cursorIncluded,
                ),
            )
            assertTrue(
                drawsPointer(
                    hasPicture = hiddenState.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.DIRECT,
                    canControl = hiddenState.canControl,
                    mouseKeysShown = false,
                    hostShowsPointer = hiddenState.cursorVisible,
                    pointerInPicture = hiddenState.cursorIncluded,
                    mouseOver = true,
                ),
            )
            assertFalse(
                drawsPointer(
                    hasPicture = hiddenState.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.DIRECT,
                    canControl = hiddenState.canControl,
                    mouseKeysShown = false,
                    hostShowsPointer = hiddenState.cursorVisible,
                    pointerInPicture = hiddenState.cursorIncluded,
                ),
            )
            assertFalse(
                drawsPointer(
                    hasPicture = hiddenState.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.TRACKPAD,
                    canControl = false,
                    mouseKeysShown = false,
                    hostShowsPointer = hiddenState.cursorVisible,
                    pointerInPicture = hiddenState.cursorIncluded,
                ),
            )

            // Showing cursor restores the same cached picture; an embedded visible host cursor never stacks.
            second.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.45, 0.65, visible = true, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            val visibleState = h.controller.uiState.value
            assertSame(picA, visibleState.cursorPicture)
            assertEquals(1, decodes.get())
            assertFalse(
                drawsPointer(
                    hasPicture = visibleState.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.TRACKPAD,
                    canControl = visibleState.canControl,
                    mouseKeysShown = true,
                    hostShowsPointer = visibleState.cursorVisible,
                    pointerInPicture = true,
                    mouseOver = true,
                ),
            )

            // 2) cursor.state arrives before cursor.image: draws preset until late image finishes decoding.
            val idB = hexId(2)
            val imgB = buildCursorImage(idB, width = 24, height = 24, hotX = 12, hotY = 12, scale = 1)
            second.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.2, 0.3, visible = true, shape = "crosshair", image = idB),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("crosshair", h.controller.uiState.value.cursorShape)
            second.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(imgB)))
            runCurrent()
            assertNotNull(h.controller.uiState.value.cursorPicture)
            assertEquals(idB, h.controller.uiState.value.cursorPicture?.id)

            // 3) Image never arrives: stays on preset shape.
            second.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.3, 0.4, visible = true, shape = "pointingHand", image = hexId(999)),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("pointingHand", h.controller.uiState.value.cursorShape)

            // Reconnect clears cache so previously cached ids no longer resolve.
            h.controller.reconnect()
            runCurrent()
            val third = h.transport.openedSessions.last()
            bringToLive(
                third,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(third.viewerId, capabilities = capabilities),
            )
            third.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.5, 0.5, visible = true, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)

            // Account switch clears state and tears down session.
            third.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(imgA)))
            runCurrent()
            assertNotNull(h.controller.uiState.value.cursorPicture)
            h.controller.checkOwner(owner.copy(account = "acct-2"))
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun holdsPreviousCursorWhileImageDecodesAndRespectsHideAndFailure() = runTest {
        val decodeDispatcher = StandardTestDispatcher(testScheduler)
        val gates = HashMap<String, CompletableDeferred<Boolean>>()
        val h = createHarness(
            cursorPicturesFactory = { scope, uiState ->
                RemoteDesktopCursorPictures(
                    scope = scope,
                    uiState = uiState,
                    decodeDispatcher = decodeDispatcher,
                    decode = { image ->
                        val succeed = gates[image.id]?.await() ?: true
                        if (succeed) decodeRemoteDesktopCursorPicture(image) else null
                    },
                )
            },
        )
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(
                session,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(session.viewerId, capabilities = capabilities).withSideDisplay(),
            )
            renderVideo(session, included = false)

            // Start on preset ibeam.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.1, 0.2, visible = true, shape = "ibeam", image = null),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("ibeam", h.controller.uiState.value.cursorShape)

            // 1) Decoding first custom picture holds previous preset (ibeam) without flashing arrow; position still moves.
            val idA = hexId(101)
            val gateA = CompletableDeferred<Boolean>().also { gates[idA] = it }
            session.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(buildCursorImage(idA))))
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.25, 0.35, visible = true, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("ibeam", h.controller.uiState.value.cursorShape)
            assertEquals(0.25f, h.controller.place.viewport.value.cursorX, 1e-4f)
            assertEquals(0.35f, h.controller.place.viewport.value.cursorY, 1e-4f)

            // Cursor keeps moving while idA is still decoding.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.40, 0.50, visible = true, shape = "arrow", image = idA),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("ibeam", h.controller.uiState.value.cursorShape)
            assertEquals(0.40f, h.controller.place.viewport.value.cursorX, 1e-4f)
            assertEquals(0.50f, h.controller.place.viewport.value.cursorY, 1e-4f)

            // Decode finishes -> switches to picA.
            gateA.complete(true)
            runCurrent()
            val picA = requireNotNull(h.controller.uiState.value.cursorPicture)
            assertEquals(idA, picA.id)

            // 2) Decoding second custom picture holds previous custom picture (picA), then swaps to picB.
            val idB = hexId(102)
            val gateB = CompletableDeferred<Boolean>().also { gates[idB] = it }
            session.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(buildCursorImage(idB))))
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.60, 0.70, visible = true, shape = "arrow", image = idB),
                    ),
                ),
            )
            runCurrent()
            assertSame(picA, h.controller.uiState.value.cursorPicture)
            assertEquals(0.60f, h.controller.place.viewport.value.cursorX, 1e-4f)
            assertEquals(0.70f, h.controller.place.viewport.value.cursorY, 1e-4f)

            gateB.complete(true)
            runCurrent()
            val picB = requireNotNull(h.controller.uiState.value.cursorPicture)
            assertEquals(idB, picB.id)

            // 3) Decode failure holds picB while decoding, then falls back to the new state's preset shape.
            val idBad = hexId(103)
            val gateBad = CompletableDeferred<Boolean>().also { gates[idBad] = it }
            session.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(buildCursorImage(idBad))))
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.70, 0.20, visible = true, shape = "crosshair", image = idBad),
                    ),
                ),
            )
            runCurrent()
            assertSame(picB, h.controller.uiState.value.cursorPicture)

            gateBad.complete(false)
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("crosshair", h.controller.uiState.value.cursorShape)

            // 4) Unreceived image falls back to preset immediately without holding previous picture.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.60, 0.70, visible = true, shape = "arrow", image = idB),
                    ),
                ),
            )
            runCurrent()
            assertSame(picB, h.controller.uiState.value.cursorPicture)

            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.15, 0.85, visible = true, shape = "pointingHand", image = hexId(998)),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
            assertEquals("pointingHand", h.controller.uiState.value.cursorShape)

            // 5) Hiding cursor mid-decode immediately clears held picture and stops drawing under hide rules.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.20, 0.20, visible = true, shape = "arrow", image = idB),
                    ),
                ),
            )
            runCurrent()
            assertSame(picB, h.controller.uiState.value.cursorPicture)

            val idC = hexId(104)
            val gateC = CompletableDeferred<Boolean>().also { gates[idC] = it }
            session.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(buildCursorImage(idC))))
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.30, 0.30, visible = true, shape = "arrow", image = idC),
                    ),
                ),
            )
            runCurrent()
            assertSame(picB, h.controller.uiState.value.cursorPicture)

            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.35, 0.45, visible = false, shape = "arrow", image = idC),
                    ),
                ),
            )
            runCurrent()
            val hidden = h.controller.uiState.value
            assertFalse(hidden.cursorVisible)
            assertNull(hidden.cursorPicture)
            assertEquals(0.35f, h.controller.place.viewport.value.cursorX, 1e-4f)
            assertEquals(0.45f, h.controller.place.viewport.value.cursorY, 1e-4f)
            assertFalse(
                drawsPointer(
                    hasPicture = hidden.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.DIRECT,
                    canControl = hidden.canControl,
                    mouseKeysShown = false,
                    hostShowsPointer = hidden.cursorVisible,
                    pointerInPicture = hidden.cursorIncluded,
                ),
            )

            // Finishing decode while still hidden does not bring back the custom picture.
            gateC.complete(true)
            runCurrent()
            assertFalse(h.controller.uiState.value.cursorVisible)
            assertNull(h.controller.uiState.value.cursorPicture)

            // Switching display or disconnecting during decode immediately stops drawing / clears picture.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.50, 0.50, visible = true, shape = "arrow", image = idC),
                    ),
                ),
            )
            runCurrent()
            assertEquals(idC, h.controller.uiState.value.cursorPicture?.id)

            val idD = hexId(105)
            gates[idD] = CompletableDeferred()
            session.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.CursorImage(buildCursorImage(idD))))
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.CursorState(
                        RemoteDesktopCursorState(0.55, 0.55, visible = true, shape = "arrow", image = idD),
                    ),
                ),
            )
            runCurrent()
            assertEquals(idC, h.controller.uiState.value.cursorPicture?.id)

            h.controller.selectDisplay(1)
            runCurrent()
            assertFalse(
                drawsPointer(
                    hasPicture = h.controller.uiState.value.hasCurrentPicture,
                    mode = RemoteDesktopTouchMode.TRACKPAD,
                    canControl = h.controller.uiState.value.canControl,
                    mouseKeysShown = false,
                    hostShowsPointer = h.controller.uiState.value.cursorVisible,
                    pointerInPicture = h.controller.uiState.value.cursorIncluded,
                ),
            )

            h.controller.reconnect()
            runCurrent()
            assertNull(h.controller.uiState.value.cursorPicture)
        } finally {
            h.tearDown()
        }
    }
}
