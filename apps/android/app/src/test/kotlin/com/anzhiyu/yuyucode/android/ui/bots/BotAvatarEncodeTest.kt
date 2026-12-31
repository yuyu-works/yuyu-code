package com.anzhiyu.yuyucode.android.ui.bots

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BotAvatarEncodeTest {

    @Test
    fun large4000x3000PortraitExifPhotoOrientsCropsSquareAndFitsWithin64KiB() {
        // 4000x3000 landscape pixels: red on left half, blue on right half.
        // EXIF orientation 6 (90° CW) displays as 3000x4000 portrait: red on top, blue on bottom.
        val source = makeNoisyBitmap(width = 4000, height = 3000, transparent = false)
        val rawJpeg = ByteArrayOutputStream().use { out ->
            assertTrue(source.compress(Bitmap.CompressFormat.JPEG, 98, out))
            out.toByteArray()
        }
        source.recycle()
        val exifJpeg = injectExifOrientation(rawJpeg, orientation = 6)
        assertTrue("expected test photo larger than 64 KiB, got ${exifJpeg.size}", exifJpeg.size > BOT_AVATAR_MAX_BYTES)

        val oriented = decodeOrientedAvatarBitmap(exifJpeg, maxDim = 1024)
        assertNotNull(oriented)
        val bmp = oriented!!
        assertTrue("expected portrait after EXIF orientation 6, got ${bmp.width}x${bmp.height}", bmp.height > bmp.width)

        val encoded = encodeSquareBotAvatar(bmp)
        bmp.recycle()
        assertNotNull(encoded)
        val result = encoded!!
        assertTrue(result.bytes.isNotEmpty())
        assertTrue("bytes ${result.bytes.size} exceeded 64 KiB", result.bytes.size <= BOT_AVATAR_MAX_BYTES)
        assertTrue(
            "base64 length ${result.dataBase64.length} exceeded 120,000",
            result.dataBase64.length <= BOT_AVATAR_MAX_BASE64_CHARS,
        )
        assertEquals(result.mimeType, sniffBotAvatarMime(result.bytes))

        val decoded = BitmapFactory.decodeByteArray(result.bytes, 0, result.bytes.size)
        assertNotNull(decoded)
        assertEquals(BOT_AVATAR_TARGET_PX, decoded.width)
        assertEquals(BOT_AVATAR_TARGET_PX, decoded.height)

        val topPixel = decoded.getPixel(BOT_AVATAR_TARGET_PX / 2, 20)
        val bottomPixel = decoded.getPixel(BOT_AVATAR_TARGET_PX / 2, BOT_AVATAR_TARGET_PX - 20)
        decoded.recycle()
        assertTrue("expected oriented top to be red", Color.red(topPixel) > 170 && Color.blue(topPixel) < 100)
        assertTrue("expected oriented bottom to be blue", Color.blue(bottomPixel) > 170 && Color.red(bottomPixel) < 100)
    }

    @Test
    fun transparentPngStaysAlphaCapableAndWithinLimits() {
        val source = makeNoisyBitmap(width = 512, height = 384, transparent = true)
        val encoded = encodeSquareBotAvatar(source)
        source.recycle()
        assertNotNull(encoded)
        val result = encoded!!
        assertNotEquals("image/jpeg", result.mimeType)
        assertEquals(result.mimeType, sniffBotAvatarMime(result.bytes))
        assertTrue(result.bytes.size <= BOT_AVATAR_MAX_BYTES)
        assertTrue(result.dataBase64.length <= BOT_AVATAR_MAX_BASE64_CHARS)

        val decoded = BitmapFactory.decodeByteArray(result.bytes, 0, result.bytes.size)
        assertNotNull(decoded)
        assertEquals(decoded.width, decoded.height)
        assertTrue("expected transparency preserved", avatarBitmapHasTransparency(decoded))
        decoded.recycle()
    }

    @Test
    fun oversizedImagesAtMinimumStepReturnNullAndTransparentNeverTriesJpeg() {
        val attempted = mutableListOf<Pair<Int, String>>()
        val surface = object : BotAvatarEncodeSurface {
            override fun hasTransparency(): Boolean = true
            override fun encode(size: Int, mimeType: String, quality: Int?): ByteArray {
                attempted.add(size to mimeType)
                return ByteArray(BOT_AVATAR_MAX_BYTES + 128).apply {
                    if (mimeType == "image/png") {
                        byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A).copyInto(this)
                    } else if (mimeType == "image/webp") {
                        "RIFF".toByteArray().copyInto(this, 0)
                        "WEBP".toByteArray().copyInto(this, 8)
                    }
                }
            }
        }
        val result = encodeSquareBotAvatarWithSurface(surface)
        assertNull(result)
        assertTrue("transparent image must never fall back to JPEG", attempted.none { it.second == "image/jpeg" })
        assertTrue(attempted.any { it == (64 to "image/png") })
    }

    @Test
    fun unreadableUriAndCorruptBytesReturnNullWithoutCrashing() {
        val resolver = RuntimeEnvironment.getApplication().contentResolver
        assertNull(decodeOrientedAvatarBitmap(resolver, Uri.parse("content://com.anzhiyu.yuyucode.android.missing/photo.jpg")))
        assertNull(decodeOrientedAvatarBitmap(resolver, Uri.parse("file:///nonexistent/deleted-photo.jpg")))
        assertNull(decodeOrientedAvatarBitmap(byteArrayOf(0x00, 0x01, 0x02, 0x03)))
    }

    private fun makeNoisyBitmap(width: Int, height: Int, transparent: Boolean): Bitmap {
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val row = IntArray(width)
        var state = 2431
        for (y in 0 until height) {
            for (x in 0 until width) {
                state = state * 1664525 + 1013904223
                val jitter = (state ushr 24) and 0x1F
                val isLeft = x < width / 2
                val r = if (isLeft) 225 - jitter else jitter
                val g = jitter
                val b = if (isLeft) jitter else 225 - jitter
                val a = if (!transparent) 255 else if (x < width / 4) 0 else 120
                row[x] = Color.argb(a, r, g, b)
            }
            bmp.setPixels(row, 0, width, 0, y, width, 1)
        }
        return bmp
    }

    /** Inserts a standard big-endian TIFF EXIF APP1 Orientation segment right after JPEG SOI (FFD8). */
    private fun injectExifOrientation(jpeg: ByteArray, orientation: Int): ByteArray {
        assertTrue(jpeg.size >= 2 && jpeg[0] == 0xFF.toByte() && jpeg[1] == 0xD8.toByte())
        val app1 = byteArrayOf(
            0xFF.toByte(), 0xE1.toByte(),
            0x00, 0x22, // length = 34 bytes (2 length + 6 Exif\0\0 + 8 TIFF + 2 count + 12 entry + 4 next IFD)
            0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
            0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08, // Big-endian TIFF, IFD0 at offset 8
            0x00, 0x01, // 1 IFD entry
            0x01, 0x12, // Tag 0x0112 = Orientation
            0x00, 0x03, // Type SHORT
            0x00, 0x00, 0x00, 0x01, // Count 1
            0x00, orientation.toByte(), 0x00, 0x00, // Value
            0x00, 0x00, 0x00, 0x00, // Next IFD = 0
        )
        return ByteArray(jpeg.size + app1.size).also { out ->
            out[0] = jpeg[0]
            out[1] = jpeg[1]
            app1.copyInto(out, destinationOffset = 2)
            jpeg.copyInto(out, destinationOffset = 2 + app1.size, startIndex = 2)
        }
    }
}
