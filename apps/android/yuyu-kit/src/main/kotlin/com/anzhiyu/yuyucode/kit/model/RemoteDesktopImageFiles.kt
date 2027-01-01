package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import kotlin.math.sqrt

data class ClipSource(val width: Int, val height: Int, val orientation: Int)
data class ClipJpeg(val width: Int, val height: Int, val quality: Int)

interface ClipPhotoCodec {
    fun inspect(file: File): ClipSource?
    fun encodeFirstFrame(source: File, output: File, info: ClipSource, target: ClipJpeg): Boolean
}

/** Scratch files keep the provider, decoded bitmap and final transfer from sharing the heap. */
class RemoteDesktopImageFiles(private val cache: File) {
    suspend fun read(codec: ClipPhotoCodec, open: () -> InputStream?): ByteArray? = withContext(Dispatchers.IO) {
        val source = File.createTempFile("rd-source-", ".tmp", cache)
        try {
            val stream = open() ?: return@withContext null
            stream.use { input ->
                source.outputStream().use { output ->
                    val buffer = ByteArray(16384)
                    var total = 0
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > CLIP_MAX_BYTES) throw ClipImageTooLarge()
                        output.write(buffer, 0, count)
                    }
                }
            }
            val info = codec.inspect(source) ?: return@withContext null
            if (info.width <= 0 || info.height <= 0) return@withContext null
            val area = info.width.toLong() * info.height
            if (area <= CLIP_MAX_PIXELS && info.orientation == 1 && staticPng(source)) {
                return@withContext source.readBytes()
            }
            val scale = minOf(1.0, sqrt(CLIP_MAX_PIXELS.toDouble() / area))
            val w = (scale * info.width).toInt().coerceIn(1, CLIP_MAX_PIXELS)
            val h = (scale * info.height).toInt().coerceIn(1, CLIP_MAX_PIXELS / w)
            val target = if (info.orientation in 5..8) ClipJpeg(h, w, 90) else ClipJpeg(w, h, 90)
            val jpeg = File.createTempFile("rd-frame-", ".tmp", cache)
            try {
                currentCoroutineContext().ensureActive()
                if (!codec.encodeFirstFrame(source, jpeg, info, target)) return@withContext null
                currentCoroutineContext().ensureActive()
                if (jpeg.length() > CLIP_MAX_BYTES) throw ClipImageTooLarge()
                jpeg.readBytes()
            } finally {
                jpeg.delete()
            }
        } catch (_: OutOfMemoryError) {
            throw ClipImageTooLarge()
        } finally {
            source.delete()
        }
    }

    // acTL must precede the first IDAT. Skip ancillary chunks without reading them into memory.
    private fun staticPng(source: File): Boolean = RandomAccessFile(source, "r").use { file ->
        if (file.length() < 24 || file.readLong() != 0x89504e470d0a1a0aUL.toLong()) return false
        while (file.length() - file.filePointer >= 12) {
            val size = file.readInt()
            if (size < 0 || size > file.length() - file.filePointer - 8) return false
            when (file.readInt()) {
                0x6163544c -> return false
                0x49444154 -> return true
            }
            file.seek(file.filePointer + size + 4)
        }
        false
    }

    /** A failed or superseded write must leave the URI already on the clipboard readable. */
    suspend fun write(
        image: ClipImage,
        bytes: ByteArray,
        current: () -> Boolean,
        publish: (File) -> Boolean,
    ): Boolean = publishing.withLock {
        val directory = File(cache, "rd-clipboard")
        var staged: File? = null
        var published = false
        try {
            val file = withContext(Dispatchers.IO) {
                directory.mkdirs()
                val suffix = if (image.mime == "image/png") ".png" else ".jpg"
                File.createTempFile("copy-", suffix, directory).also {
                    staged = it
                    it.outputStream().use { output ->
                        var offset = 0
                        while (offset < bytes.size) {
                            currentCoroutineContext().ensureActive()
                            val count = minOf(65536, bytes.size - offset)
                            output.write(bytes, offset, count)
                            offset += count
                        }
                    }
                }
            }
            published = current() && publish(file)
            published
        } finally {
            withContext(NonCancellable + Dispatchers.IO) {
                if (published) {
                    directory.listFiles()?.forEach { if (it != staged) it.delete() }
                } else {
                    staged?.delete()
                }
            }
        }
    }

    private companion object {
        val publishing = Mutex()
    }
}
