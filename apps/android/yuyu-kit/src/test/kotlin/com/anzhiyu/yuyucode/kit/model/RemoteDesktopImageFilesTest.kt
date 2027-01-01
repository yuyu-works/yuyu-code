package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.Base64

class RemoteDesktopImageFilesTest {
    @TempDir lateinit var cache: File
    private val png = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    )
    private val jpeg = byteArrayOf(-1, -40, -1, -64, 0, 11, 8, 0, 1, 0, 2, 1, 1, 17, 0, -1, -39)
    private val screenshot = ClipSource(1, 1, 1)
    private var original = screenshot
    private val encoded = mutableListOf<ClipJpeg>()
    private val codec = object : ClipPhotoCodec {
        override fun inspect(file: File) = original
        override fun encodeFirstFrame(source: File, output: File, info: ClipSource, target: ClipJpeg): Boolean {
            encoded += target
            output.writeBytes(jpeg)
            return true
        }
    }

    @Test
    fun staticPngGoesUnchangedAndAnAnimationUsesJustTheFirstFrame() = runBlocking {
        val files = RemoteDesktopImageFiles(cache)
        assertArrayEquals(png, files.read(codec) { png.inputStream() })
        assertTrue(encoded.isEmpty())
        val animated = png.copyOf().also { "acTL".encodeToByteArray().copyInto(it, 37) }
        assertArrayEquals(jpeg, files.read(codec) { animated.inputStream() })
        assertEquals(listOf(ClipJpeg(1, 1, 90)), encoded)
        assertEquals(ClipImage("image/jpeg", 2, 1), clipHeader(jpeg))
        assertTrue(cache.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun photoPlanOrientsAllExifAxesAndLimitsAreaBeforeEncoding() = runBlocking {
        val files = RemoteDesktopImageFiles(cache)
        for (orientation in 1..8) {
            original = ClipSource(16000, 10000, orientation)
            assertArrayEquals(jpeg, files.read(codec) { byteArrayOf(7).inputStream() })
            val rotated = orientation >= 5
            assertEquals(if (rotated) ClipJpeg(5000, 8000, 90) else ClipJpeg(8000, 5000, 90), encoded.last())
        }
        assertNull(files.read(codec) { null })
        assertTrue(cache.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun onlySuccessfullyPublishedImageReplacesThePreviousUri() = runBlocking {
        val files = RemoteDesktopImageFiles(cache)
        val image = ClipImage("image/png", 1, 1)
        lateinit var first: File
        assertTrue(files.write(image, png, { true }) { first = it; true })
        assertTrue(first.name.endsWith(".png"))
        assertArrayEquals(png, first.readBytes())
        assertFalse(files.write(image, png, { false }) { error("Late clipboard write") })
        assertFalse(files.write(image, png, { true }) { false })
        assertTrue(first.exists())
        lateinit var second: File
        assertTrue(files.write(ClipImage("image/jpeg", 2, 1), jpeg, { true }) { second = it; true })
        assertFalse(first.exists())
        assertTrue(second.name.endsWith(".jpg"))
        assertEquals(listOf(second), second.parentFile!!.listFiles().orEmpty().toList())
    }

    @Test
    fun sweepDeletesOnlyWhatAnEarlierRunLeftUnfinished() = runBlocking {
        val files = RemoteDesktopImageFiles(cache)
        val image = ClipImage("image/png", 1, 1)
        lateinit var published: File
        assertTrue(files.write(image, png, { true }) { published = it; true })
        val shared = published.parentFile!!
        val kept = listOf(File(cache, "other.tmp"), File(cache, "draft-9.png"), File(shared, "copy-9.png"))
        val left = listOf(File(cache, "rd-source-9.tmp"), File(cache, "rd-frame-9.tmp"), File(shared, "draft-9.png"))
        (kept + left).forEach { it.writeBytes(png) }
        // A folder with something in it cannot be deleted like a file.
        val stuck = File(cache, "rd-source-0.tmp").apply { mkdirs() }
        File(stuck, "held").writeBytes(png)

        val sweeping = object : ClipPhotoCodec {
            override fun inspect(file: File) = ClipSource(1, 1, 6)
            override fun encodeFirstFrame(source: File, output: File, info: ClipSource, target: ClipJpeg): Boolean {
                output.writeBytes(jpeg)
                files.sweep()
                return source.exists()
            }
        }
        assertArrayEquals(jpeg, files.read(sweeping) { byteArrayOf(7).inputStream() })
        val staged = files.write(image, png, {
            files.sweep()
            true
        }) { file ->
            assertArrayEquals(png, file.readBytes())
            false
        }
        assertFalse(staged)
        assertEquals(emptyList<File>(), left.filter { it.exists() })
        assertEquals(kept + published + stuck, (kept + published + stuck).filter { it.exists() })
    }

    @Test
    fun sweepPassesOverFoldersItCannotRead() {
        RemoteDesktopImageFiles(File(cache, "missing")).sweep()
        val file = File(cache, "file").apply { writeBytes(png) }
        RemoteDesktopImageFiles(file).sweep()
        assertTrue(file.exists())
    }
}
