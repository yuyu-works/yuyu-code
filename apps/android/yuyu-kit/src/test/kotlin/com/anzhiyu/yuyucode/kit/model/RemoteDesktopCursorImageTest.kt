package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.CRC32
import java.util.zip.Deflater
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RemoteDesktopCursorImageTest {
    private val validId = "0123456789abcdef"

    private fun chunk(type: String, data: ByteArray, badCrc: Boolean = false): ByteArray {
        require(type.length == 4)
        val typeBytes = type.toByteArray(Charsets.US_ASCII)
        val crc = CRC32().apply {
            update(typeBytes)
            update(data)
        }
        val crcValue = if (badCrc) (crc.value xor 1L) else crc.value
        val out = ByteArray(12 + data.size)
        RemoteDesktopBinaryCodec.writeUInt32BE(out, 0, data.size.toUInt())
        typeBytes.copyInto(out, destinationOffset = 4)
        data.copyInto(out, destinationOffset = 8)
        RemoteDesktopBinaryCodec.writeUInt32BE(out, 8 + data.size, crcValue.toUInt())
        return out
    }

    private fun ihdrData(pixelWidth: Int, pixelHeight: Int): ByteArray = ByteArray(13).apply {
        RemoteDesktopBinaryCodec.writeUInt32BE(this, 0, pixelWidth.toUInt())
        RemoteDesktopBinaryCodec.writeUInt32BE(this, 4, pixelHeight.toUInt())
        this[8] = 8 // bit depth
        this[9] = 6 // RGBA
    }

    private fun compressedRgba(pixelWidth: Int, pixelHeight: Int): ByteArray {
        val raw = ByteArray(pixelHeight * (1 + pixelWidth * 4))
        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val out = ByteArrayOutputStream()
        val buf = ByteArray(256)
        while (!deflater.finished()) {
            val n = deflater.deflate(buf)
            if (n > 0) out.write(buf, 0, n)
        }
        deflater.end()
        return out.toByteArray()
    }

    private fun buildPng(
        pixelWidth: Int,
        pixelHeight: Int,
        includeIdat: Boolean = true,
        emptyIdat: Boolean = false,
        includeActl: Boolean = false,
        duplicateIhdr: Boolean = false,
        badIhdrCrc: Boolean = false,
        badIdatCrc: Boolean = false,
        nonEmptyIend: Boolean = false,
        trailingBytes: ByteArray = ByteArray(0),
    ): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        out.write(chunk("IHDR", ihdrData(pixelWidth, pixelHeight), badCrc = badIhdrCrc))
        if (duplicateIhdr) {
            out.write(chunk("IHDR", ihdrData(pixelWidth, pixelHeight)))
        }
        if (includeActl) {
            val actl = ByteArray(8)
            RemoteDesktopBinaryCodec.writeUInt32BE(actl, 0, 2u)
            RemoteDesktopBinaryCodec.writeUInt32BE(actl, 4, 0u)
            out.write(chunk("acTL", actl))
        }
        if (includeIdat) {
            val idatData = if (emptyIdat) ByteArray(0) else compressedRgba(pixelWidth, pixelHeight)
            out.write(chunk("IDAT", idatData, badCrc = badIdatCrc))
        }
        out.write(chunk("IEND", if (nonEmptyIend) byteArrayOf(0) else ByteArray(0)))
        if (trailingBytes.isNotEmpty()) out.write(trailingBytes)
        return out.toByteArray()
    }

    private fun base64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    private fun cursorImageJson(
        id: JsonElement = JsonPrimitive(validId),
        width: JsonElement = JsonPrimitive(4),
        height: JsonElement = JsonPrimitive(4),
        hotX: JsonElement = JsonPrimitive(1),
        hotY: JsonElement = JsonPrimitive(2),
        png: JsonElement = JsonPrimitive(base64(buildPng(8, 8))),
        extra: Pair<String, JsonElement>? = null,
    ): JsonObject {
        val map = LinkedHashMap<String, JsonElement>(8)
        map["type"] = JsonPrimitive("cursor.image")
        map["id"] = id
        map["width"] = width
        map["height"] = height
        map["hotX"] = hotX
        map["hotY"] = hotY
        map["png"] = png
        if (extra != null) map[extra.first] = extra.second
        return JsonObject(map)
    }

    @Test
    fun `parses valid 1x and 2x cursor images and clamps large display sizes to 96 dp`() {
        val png1x = buildPng(4, 4)
        val oneX = RemoteDesktopHostToViewerControl.fromJson(
            cursorImageJson(width = JsonPrimitive(4), height = JsonPrimitive(4), png = JsonPrimitive(base64(png1x))),
        ) as? RemoteDesktopHostToViewerControl.CursorImage
        assertNotNull(oneX)
        assertEquals(validId, oneX!!.image.id)
        assertEquals(1, oneX.image.scale)
        assertEquals(4, oneX.image.pixelWidth)
        assertEquals(4, oneX.image.pixelHeight)
        assertEquals(4f, oneX.image.displayWidthDp)
        assertEquals(4f, oneX.image.displayHeightDp)
        assertEquals(1f, oneX.image.displayHotXDp)
        assertEquals(2f, oneX.image.displayHotYDp)
        assertArrayEquals(png1x, oneX.image.pngBytes)

        val png2x = buildPng(8, 8)
        val twoX = RemoteDesktopHostToViewerControl.fromJson(
            cursorImageJson(width = JsonPrimitive(4), height = JsonPrimitive(4), png = JsonPrimitive(base64(png2x))),
        ) as? RemoteDesktopHostToViewerControl.CursorImage
        assertNotNull(twoX)
        assertEquals(2, twoX!!.image.scale)
        assertEquals(8, twoX.image.pixelWidth)
        assertEquals(8, twoX.image.pixelHeight)
        assertEquals(4f, twoX.image.displayWidthDp)
        assertEquals(4f, twoX.image.displayHeightDp)

        val widePng = buildPng(128, 64)
        val wide = RemoteDesktopCursorImage.fromJson(
            cursorImageJson(
                width = JsonPrimitive(128),
                height = JsonPrimitive(64),
                hotX = JsonPrimitive(100),
                hotY = JsonPrimitive(16),
                png = JsonPrimitive(base64(widePng)),
            ),
        )
        assertNotNull(wide)
        assertEquals(96f, wide!!.displayWidthDp, 1e-4f)
        assertEquals(48f, wide.displayHeightDp, 1e-4f)
        assertEquals(75f, wide.displayHotXDp, 1e-4f)
        assertEquals(12f, wide.displayHotYDp, 1e-4f)
    }

    @Test
    fun `cursor state reads valid image id and ignores invalid image ids`() {
        val valid = RemoteDesktopHostToViewerControl.fromJson(
            jsonObj(
                "type" to "cursor.state",
                "x" to 0.25,
                "y" to 0.75,
                "visible" to true,
                "shape" to "ibeam",
                "image" to validId,
            ),
        ) as RemoteDesktopHostToViewerControl.CursorState
        assertEquals(validId, valid.cursor.image)
        assertEquals("ibeam", valid.cursor.shape)

        for (badId in listOf(
            JsonPrimitive("0123456789abcdeF"),
            JsonPrimitive("0123456789abcde"),
            JsonPrimitive("0123456789abcdef0"),
            JsonPrimitive("0123456789abcdeg"),
            JsonPrimitive(1234567890123456L),
        )) {
            val state = RemoteDesktopHostToViewerControl.fromJson(
                JsonObject(
                    mapOf(
                        "type" to JsonPrimitive("cursor.state"),
                        "x" to JsonPrimitive(0.5),
                        "y" to JsonPrimitive(0.5),
                        "visible" to JsonPrimitive(true),
                        "shape" to JsonPrimitive("crosshair"),
                        "image" to badId,
                    ),
                ),
            ) as RemoteDesktopHostToViewerControl.CursorState
            assertNull(state.cursor.image, "Should reject cursor.state image=$badId")
            assertEquals("crosshair", state.cursor.shape)
        }
    }

    @Test
    fun `rejected cursor images are ignored without affecting subsequent control messages`() {
        val validPng = buildPng(8, 8)
        val validJson = cursorImageJson(png = JsonPrimitive(base64(validPng)))
        val expectedValid = RemoteDesktopHostToViewerControl.fromJson(validJson)
        assertNotNull(expectedValid)
        val followUpState = jsonObj(
            "type" to "cursor.state",
            "x" to 0.4,
            "y" to 0.6,
            "visible" to true,
            "shape" to "pointingHand",
            "image" to validId,
        )

        val validTruncated = validPng.copyOf(validPng.size - 4)
        val extraChunkAfterIend = chunk("tEXt", byteArrayOf('k'.code.toByte(), 0, 'v'.code.toByte()))
        val badCases = listOf(
            "oversized json" to cursorImageJson(extra = "extra" to JsonPrimitive("x".repeat(RemoteDesktopCursorImage.MAX_BYTES))),
            "oversized png string" to cursorImageJson(png = JsonPrimitive("A".repeat(RemoteDesktopCursorImage.MAX_BYTES + 4))),
            "dimension mismatch width" to cursorImageJson(width = JsonPrimitive(8), height = JsonPrimitive(4), png = JsonPrimitive(base64(validPng))),
            "dimension mismatch 3x" to cursorImageJson(width = JsonPrimitive(4), height = JsonPrimitive(4), png = JsonPrimitive(base64(buildPng(12, 12)))),
            "width too large" to cursorImageJson(width = JsonPrimitive(129)),
            "height zero" to cursorImageJson(height = JsonPrimitive(0)),
            "non-integer width" to cursorImageJson(width = JsonPrimitive(4.1)),
            "string width" to cursorImageJson(width = JsonPrimitive("4")),
            "animated acTL" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, includeActl = true)))),
            "bad IHDR crc" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, badIhdrCrc = true)))),
            "bad IDAT crc" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, badIdatCrc = true)))),
            "uppercase id" to cursorImageJson(id = JsonPrimitive("0123456789abcdeF")),
            "short id" to cursorImageJson(id = JsonPrimitive("abcdef")),
            "numeric id" to cursorImageJson(id = JsonPrimitive(1234567890123456L)),
            "hotX out of bounds" to cursorImageJson(hotX = JsonPrimitive(4)),
            "hotY negative" to cursorImageJson(hotY = JsonPrimitive(-1)),
            "hotX fractional" to cursorImageJson(hotX = JsonPrimitive(1.5)),
            "trailing bytes after IEND" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, trailingBytes = byteArrayOf(1))))),
            "chunk after IEND" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, trailingBytes = extraChunkAfterIend)))),
            "non-empty IEND" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, nonEmptyIend = true)))),
            "missing IDAT" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, includeIdat = false)))),
            "empty IDAT" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, emptyIdat = true)))),
            "duplicate IHDR" to cursorImageJson(png = JsonPrimitive(base64(buildPng(8, 8, duplicateIhdr = true)))),
            "truncated PNG" to cursorImageJson(png = JsonPrimitive(base64(validTruncated))),
            "bad base64 length" to cursorImageJson(png = JsonPrimitive("AAA")),
            "non-standard base64" to cursorImageJson(png = JsonPrimitive("AA-_")),
        )

        for ((label, bad) in badCases) {
            assertNull(RemoteDesktopCursorImage.fromJson(bad), "Expected direct rejection for: $label")
            val decoder = RemoteDesktopControlDecoder()
            val wire = RemoteDesktopBinaryCodec.encodeControlMessage(bad) +
                RemoteDesktopBinaryCodec.encodeControlMessage(validJson) +
                RemoteDesktopBinaryCodec.encodeControlMessage(followUpState)
            val controls = decoder.push(wire).mapNotNull(RemoteDesktopHostToViewerControl::fromJson)
            assertEquals(2, controls.size, "Rejected image should not disrupt following messages: $label")
            assertEquals(expectedValid, controls[0], "Following cursor.image failed after: $label")
            val state = controls[1] as RemoteDesktopHostToViewerControl.CursorState
            assertEquals("pointingHand", state.cursor.shape, "Following cursor.state failed after: $label")
            assertEquals(validId, state.cursor.image, "Following cursor.state image failed after: $label")
        }
    }
}
