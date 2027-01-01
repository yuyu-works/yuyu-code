package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.CRC32
import java.util.zip.Deflater
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopCursorImageSessionTest {
    private val validId = "0123456789abcdef"

    private fun validPngBase64(width: Int = 4, height: Int = 4): String {
        val raw = ByteArray(height * (1 + width * 4))
        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val idat = ByteArrayOutputStream()
        val buf = ByteArray(128)
        while (!deflater.finished()) {
            val n = deflater.deflate(buf)
            if (n > 0) idat.write(buf, 0, n)
        }
        deflater.end()

        fun chunk(type: String, data: ByteArray): ByteArray {
            val typeBytes = type.toByteArray(Charsets.US_ASCII)
            val crc = CRC32().apply {
                update(typeBytes)
                update(data)
            }
            return ByteArray(12 + data.size).apply {
                RemoteDesktopBinaryCodec.writeUInt32BE(this, 0, data.size.toUInt())
                typeBytes.copyInto(this, destinationOffset = 4)
                data.copyInto(this, destinationOffset = 8)
                RemoteDesktopBinaryCodec.writeUInt32BE(this, 8 + data.size, crc.value.toUInt())
            }
        }

        val ihdr = ByteArray(13).apply {
            RemoteDesktopBinaryCodec.writeUInt32BE(this, 0, width.toUInt())
            RemoteDesktopBinaryCodec.writeUInt32BE(this, 4, height.toUInt())
            this[8] = 8
            this[9] = 6
        }
        val png = ByteArrayOutputStream().apply {
            write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
            write(chunk("IHDR", ihdr))
            write(chunk("IDAT", idat.toByteArray()))
            write(chunk("IEND", ByteArray(0)))
        }.toByteArray()
        return Base64.getEncoder().encodeToString(png)
    }

    @Test
    fun `binary control open metadata requests cursorImages`() {
        val meta = RemoteDesktopBinarySession.buildControlMeta("rd_test", RemoteDesktopBinaryOpenParams())
        assertEquals(true, meta.bool("cursorImages"))
    }

    @Test
    fun `binary session gates cursor images on session ready capability`(): Unit = runBlocking {
        val png = validPngBase64(width = 8, height = 8)
        for (capable in listOf(false, true)) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
            val harness = createInMemoryDataLaneHarness(scope) { incoming.trySend(it) }
            val session = RemoteDesktopBinarySession.attach(harness.lane, RemoteDesktopBinaryOpenParams())
            try {
                withTimeout(8_000L) {
                    val controlReq = incoming.receive()
                    assertEquals("rd/control", (controlReq.target as LaneTarget.Plugin).channel)
                    assertEquals(true, controlReq.meta.bool("cursorImages"))
                    val control = controlReq.accept()

                    val videoReq = incoming.receive()
                    assertEquals("rd/video", (videoReq.target as LaneTarget.Plugin).channel)
                    videoReq.accept()

                    val caps = if (capable) {
                        JsonArray(listOf(JsonPrimitive(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY)))
                    } else {
                        JsonArray(emptyList())
                    }
                    control.write(
                        RemoteDesktopBinaryCodec.encodeControlMessage(
                            jsonObj(
                                "type" to "session.ready",
                                "viewerId" to session.viewerId,
                                "mode" to "control",
                                "displays" to JsonArray(emptyList()),
                                "activeDisplayIndex" to 0,
                                "codec" to "h264",
                                "hardware" to true,
                                "width" to 1920,
                                "height" to 1080,
                                "capabilities" to caps,
                            ),
                        ),
                    )
                    control.write(
                        RemoteDesktopBinaryCodec.encodeControlMessage(
                            jsonObj(
                                "type" to "cursor.image",
                                "id" to validId,
                                "width" to 4,
                                "height" to 4,
                                "hotX" to 1,
                                "hotY" to 2,
                                "png" to png,
                            ),
                        ),
                    )
                    control.write(
                        RemoteDesktopBinaryCodec.encodeControlMessage(
                            jsonObj(
                                "type" to "cursor.state",
                                "x" to 0.3,
                                "y" to 0.7,
                                "visible" to true,
                                "shape" to "ibeam",
                                "image" to validId,
                            ),
                        ),
                    )

                    val controls = ArrayList<RemoteDesktopHostToViewerControl>()
                    while (controls.lastOrNull() !is RemoteDesktopHostToViewerControl.CursorState) {
                        val event = session.events.receive()
                        if (event is RemoteDesktopBinaryInbound.Control) {
                            controls.add(event.message)
                        }
                    }

                    assertTrue(controls.first() is RemoteDesktopHostToViewerControl.SessionReady)
                    val state = controls.last() as RemoteDesktopHostToViewerControl.CursorState
                    assertEquals("ibeam", state.cursor.shape)
                    if (capable) {
                        assertEquals(3, controls.size)
                        val imageControl = controls[1] as RemoteDesktopHostToViewerControl.CursorImage
                        assertEquals(validId, imageControl.image.id)
                        assertEquals(2, imageControl.image.scale)
                        assertEquals(validId, state.cursor.image)
                    } else {
                        assertEquals(2, controls.size)
                        assertNull(state.cursor.image)
                    }
                }
            } finally {
                session.close()
                harness.close()
                scope.cancel()
            }
        }
    }
}
