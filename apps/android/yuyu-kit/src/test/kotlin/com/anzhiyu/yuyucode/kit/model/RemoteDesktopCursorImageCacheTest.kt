@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.kit.model

import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.CRC32
import java.util.zip.Deflater
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopCursorImageCacheTest {
    private val capabilities = listOf(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY)

    private fun sampleImage(id: String, width: Int = 4, height: Int = 4): RemoteDesktopCursorImage {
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

        return requireNotNull(
            RemoteDesktopCursorImage.fromJson(
                JsonObject(
                    mapOf(
                        "type" to JsonPrimitive("cursor.image"),
                        "id" to JsonPrimitive(id),
                        "width" to JsonPrimitive(width),
                        "height" to JsonPrimitive(height),
                        "hotX" to JsonPrimitive(1),
                        "hotY" to JsonPrimitive(2),
                        "png" to JsonPrimitive(Base64.getEncoder().encodeToString(png)),
                    ),
                ),
            ),
        )
    }

    private fun hexId(index: Int): String = index.toString(16).padStart(16, '0')

    @Test
    fun `handles image before state, late image arrival, missing image, and deduplicates decode`() = runTest {
        val decodeDispatcher = StandardTestDispatcher(testScheduler)
        val decodeCount = AtomicInteger(0)
        var notifications = 0
        val cache = RemoteDesktopCursorImageCache(
            scope = this,
            decodeDispatcher = decodeDispatcher,
            decode = { image ->
                decodeCount.incrementAndGet()
                "decoded:${image.id}"
            },
            onChanged = { notifications++ },
        )

        val firstId = hexId(1)
        val secondId = hexId(2)
        val missingId = hexId(3)
        val firstImage = sampleImage(firstId)
        val secondImage = sampleImage(secondId)

        // Ignored before ready and when host lacks cursor.image capability.
        assertNull(cache.add(firstImage))
        cache.ready("viewer-old", emptyList())
        assertFalse(cache.enabled)
        assertNull(cache.add(firstImage))
        assertEquals(0, decodeCount.get())

        cache.ready("viewer-1", capabilities)
        assertTrue(cache.enabled)

        // 1) Image arrives before cursor.state.
        val firstJob = cache.add(firstImage)
        assertNotNull(firstJob)
        assertNull(cache.add(firstImage), "Duplicate id must not start a second decode")
        advanceUntilIdle()
        assertEquals(1, decodeCount.get())
        assertNull(cache.add(firstImage), "Already-decoded id must not decode again")
        assertEquals(1, decodeCount.get())

        val firstState = RemoteDesktopCursorState(0.5, 0.5, visible = true, shape = "ibeam", image = firstId)
        val resolvedFirst = cache.picture(firstState)
        assertEquals("decoded:$firstId", resolvedFirst)
        assertSame(resolvedFirst, cache.picture(firstState))
        assertNull(cache.picture(firstState.copy(visible = false)), "Hidden cursor must not resolve a picture")

        // 2) cursor.state arrives before cursor.image: falls back to preset until image decodes.
        val secondState = RemoteDesktopCursorState(0.2, 0.8, visible = true, shape = "crosshair", image = secondId)
        assertNull(cache.picture(secondState))
        val beforeLate = notifications
        cache.add(secondImage)
        advanceUntilIdle()
        assertTrue(notifications > beforeLate, "Late decode must notify without waiting for another cursor.state")
        assertEquals("decoded:$secondId", cache.picture(secondState))

        // 3) Image never arrives: picture stays null so caller renders preset shape.
        val missingState = RemoteDesktopCursorState(0.1, 0.1, visible = true, shape = "pointingHand", image = missingId)
        assertNull(cache.picture(missingState))

        // Re-receiving ready for the same viewer keeps the cache intact.
        cache.ready("viewer-1", capabilities)
        assertEquals("decoded:$firstId", cache.picture(firstState))
        assertEquals(2, decodeCount.get())
    }

    @Test
    fun `evicts oldest image on 65th insert and clears cache on new viewer or reset`() = runTest {
        val decodeDispatcher = StandardTestDispatcher(testScheduler)
        val cache = RemoteDesktopCursorImageCache(
            scope = this,
            decodeDispatcher = decodeDispatcher,
            decode = { "pic:${it.id}" },
        )
        cache.ready("viewer-1", capabilities)

        val firstId = hexId(0)
        for (i in 0 until 64) {
            assertNotNull(cache.add(sampleImage(hexId(i))))
        }
        advanceUntilIdle()
        assertEquals(64, cache.size)
        assertEquals("pic:$firstId", cache.picture(visible = true, imageId = firstId))

        // 65th image evicts the 1st while retaining the 2nd..65th.
        assertNotNull(cache.add(sampleImage(hexId(64))))
        advanceUntilIdle()
        assertEquals(64, cache.size)
        assertNull(cache.picture(visible = true, imageId = firstId))
        assertEquals("pic:${hexId(1)}", cache.picture(visible = true, imageId = hexId(1)))
        assertEquals("pic:${hexId(64)}", cache.picture(visible = true, imageId = hexId(64)))

        // New viewer clears all cached pictures.
        cache.ready("viewer-2", capabilities)
        assertEquals(0, cache.size)
        assertNull(cache.picture(visible = true, imageId = hexId(1)))
        assertNull(cache.picture(visible = true, imageId = hexId(64)))

        // Explicit reset clears everything and disables until next ready.
        assertNotNull(cache.add(sampleImage(firstId)))
        advanceUntilIdle()
        assertEquals("pic:$firstId", cache.picture(visible = true, imageId = firstId))
        cache.reset()
        assertFalse(cache.enabled)
        assertEquals(0, cache.size)
        assertNull(cache.picture(visible = true, imageId = firstId))
    }

    @Test
    fun `decodes off caller thread and discards in-flight decode after session ends`() = runBlocking {
        val callerThread = Thread.currentThread().name.substringBefore(" @")
        val decodeThread = AtomicReference<String?>(null)
        val gate = CompletableDeferred<Unit>()
        val started = CompletableDeferred<Unit>()
        val executor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "cursor-decode-worker").apply { isDaemon = true }
        }
        val dispatcher = executor.asCoroutineDispatcher()
        var job: Job? = null
        try {
            val id = hexId(99)
            val notifications = AtomicInteger(0)
            val cache = RemoteDesktopCursorImageCache(
                scope = this,
                decodeDispatcher = dispatcher,
                decode = { image ->
                    decodeThread.set(Thread.currentThread().name.substringBefore(" @"))
                    started.complete(Unit)
                    // Simulate non-cancellable native bitmap decoding finishing after reset/viewer switch.
                    withContext(NonCancellable) { gate.await() }
                    "stale:${image.id}"
                },
                onChanged = { notifications.incrementAndGet() },
            )
            cache.ready("viewer-a", capabilities)
            val runningJob = requireNotNull(cache.add(sampleImage(id)))
            job = runningJob
            withTimeout(5_000L) { started.await() }
            assertEquals("cursor-decode-worker", decodeThread.get())
            assertNotEquals(callerThread, decodeThread.get())

            // Switch to the next viewer while the old decode is still running.
            cache.ready("viewer-b", capabilities)
            val countAfterSwitch = notifications.get()
            gate.complete(Unit)
            withTimeout(5_000L) { runningJob.join() }

            assertNull(cache.picture(visible = true, imageId = id))
            assertEquals(countAfterSwitch, notifications.get(), "Obsolete decode must not notify new viewer")
        } finally {
            gate.complete(Unit)
            job?.cancel()
            withContext(NonCancellable) { withTimeoutOrNull(5_000L) { job?.join() } }
            dispatcher.close()
            executor.shutdownNow()
        }
    }

    @Test
    fun `decode exception falls back cleanly without breaking later images`() = runTest {
        val decodeDispatcher = StandardTestDispatcher(testScheduler)
        val badId = hexId(10)
        val goodId = hexId(11)
        val cache = RemoteDesktopCursorImageCache(
            scope = this,
            decodeDispatcher = decodeDispatcher,
            decode = { image ->
                if (image.id == badId) error("corrupt payload")
                "ok:${image.id}"
            },
        )
        cache.ready("viewer-1", capabilities)
        cache.add(sampleImage(badId))
        cache.add(sampleImage(goodId))
        advanceUntilIdle()
        assertNull(cache.picture(visible = true, imageId = badId))
        assertEquals("ok:$goodId", cache.picture(visible = true, imageId = goodId))
    }

    @Test
    fun `isDecoding tracks in-flight decodes and notifies on both success and failure`() = runTest {
        val decodeDispatcher = StandardTestDispatcher(testScheduler)
        val okGate = CompletableDeferred<Unit>()
        val failGate = CompletableDeferred<Unit>()
        val okId = hexId(21)
        val failId = hexId(22)
        val missingId = hexId(23)
        var notifications = 0
        val cache = RemoteDesktopCursorImageCache(
            scope = this,
            decodeDispatcher = decodeDispatcher,
            decode = { image ->
                when (image.id) {
                    okId -> {
                        okGate.await()
                        "ok:${image.id}"
                    }
                    else -> {
                        failGate.await()
                        null
                    }
                }
            },
            onChanged = { notifications++ },
        )
        cache.ready("viewer-1", capabilities)
        assertFalse(cache.isDecoding(missingId))

        cache.add(sampleImage(okId))
        cache.add(sampleImage(failId))
        assertTrue(cache.isDecoding(okId))
        assertTrue(cache.isDecoding(failId))
        assertFalse(cache.isDecoding(missingId))

        val beforeOk = notifications
        okGate.complete(Unit)
        advanceUntilIdle()
        assertFalse(cache.isDecoding(okId))
        assertEquals("ok:$okId", cache.picture(visible = true, imageId = okId))
        assertTrue(notifications > beforeOk)

        assertTrue(cache.isDecoding(failId))
        val beforeFail = notifications
        failGate.complete(Unit)
        advanceUntilIdle()
        assertFalse(cache.isDecoding(failId))
        assertNull(cache.picture(visible = true, imageId = failId))
        assertTrue(notifications > beforeFail, "Decode failure must notify observers to leave held visual")
    }
}
