package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import com.anzhiyu.yuyucode.kit.model.AvccConfig
import com.anzhiyu.yuyucode.kit.model.AvccConverter
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrame
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameGate
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Low-latency hardware `MediaCodec` H.264 decoder with software JPEG fallback for Remote Desktop.
 *
 * All `MediaCodec` configuration, input submission, output rendering, and release work executes
 * serially on a dedicated background [HandlerThread] so the Compose UI thread is never blocked.
 */
internal class RemoteDesktopVideoDecoder(
    private val onVideoSizeChanged: (width: Int, height: Int) -> Unit,
    private val onHardwareFrameRendered: () -> Unit,
    private val onJpegFrameDecoded: (bitmap: Bitmap, width: Int, height: Int) -> Unit,
    private val onHardwareDecoderUnavailable: () -> Unit,
    private val onKeyframeNeeded: () -> Unit = {},
) {
    private val thread = HandlerThread("kettu-rd-decoder").apply { start() }
    private val handler = Handler(thread.looper)

    private val released = AtomicBoolean(false)
    private val pendingFrames = AtomicInteger(0)
    private val latestJpegSeq = AtomicInteger(Int.MIN_VALUE)
    private val frameGate = RemoteDesktopFrameGate()

    /** Number of video frames currently queued or decoding on the decoder thread. */
    val pendingDecodeCount: Int
        get() = pendingFrames.get().coerceAtLeast(0)

    private var surface: Surface? = null
    private var avccConfig: AvccConfig? = null
    private var codec: MediaCodec? = null
    private var widthHint: Int = 1280
    private var heightHint: Int = 720
    private var outputWidth: Int = 0
    private var outputHeight: Int = 0
    private var syntheticPtsUs: Long = 0L

    /** Updates expected encoded dimensions before the first output format change arrives. */
    fun updateDimensionsHint(width: Int, height: Int) {
        if (released.get() || width <= 0 || height <= 0) return
        handler.post {
            widthHint = width
            heightHint = height
        }
    }

    /** Attaches a valid [Surface] from `SurfaceView` and starts decoding if config is ready. */
    fun attachSurface(newSurface: Surface, width: Int, height: Int) {
        if (released.get()) return
        handler.post {
            if (width > 0 && height > 0 && widthHint <= 0) {
                widthHint = width
                heightHint = height
            }
            if (surface === newSurface && codec != null) return@post
            stopCodecLocked()
            surface = newSurface
            frameGate.onSurfaceOrCodecReset(preserveConfig = true)
            if (avccConfig != null) {
                startCodecLocked()
                onKeyframeNeeded()
            }
        }
    }

    /**
     * Detaches the `SurfaceView` surface synchronously before Android destroys it so `MediaCodec`
     * never renders onto an abandoned `Surface`.
     */
    fun detachSurfaceBlocking() {
        if (released.get()) return
        if (Thread.currentThread() === thread) {
            stopCodecLocked()
            surface = null
            frameGate.onSurfaceOrCodecReset(preserveConfig = true)
            return
        }
        val latch = CountDownLatch(1)
        val posted = handler.post {
            try {
                stopCodecLocked()
                surface = null
                frameGate.onSurfaceOrCodecReset(preserveConfig = true)
            } finally {
                latch.countDown()
            }
        }
        if (posted) {
            runCatching { latch.await(300L, TimeUnit.MILLISECONDS) }
        }
    }

    /**
     * Processes one [RemoteDesktopFrame] (`config`, `key`, `delta`, or `jpeg`) on the decoder
     * thread and notifies [onProcessed] with `(seq, decodeMs, rendered)` for ACK coalescing.
     */
    fun submitFrame(
        frame: RemoteDesktopFrame,
        onProcessed: (seq: Int, decodeMs: Double?, rendered: Boolean) -> Unit,
    ) {
        if (released.get()) {
            onProcessed(frame.seq, null, false)
            return
        }
        val payloadCopy = frame.data.copyOf()
        if (frame.kind == RemoteDesktopFrameKind.JPEG) {
            while (true) {
                val cur = latestJpegSeq.get()
                if (frame.seq <= cur || latestJpegSeq.compareAndSet(cur, frame.seq)) break
            }
        }
        pendingFrames.incrementAndGet()
        val posted = handler.post {
            try {
                if (released.get()) {
                    onProcessed(frame.seq, null, false)
                    return@post
                }
                when (frame.kind) {
                    RemoteDesktopFrameKind.CONFIG -> {
                        val startNs = System.nanoTime()
                        configureLocked(payloadCopy, frame.width, frame.height)
                        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
                        onProcessed(frame.seq, elapsedMs, false)
                    }

                    RemoteDesktopFrameKind.JPEG -> {
                        // Drop stale queued JPEG frames immediately so only the newest frame decodes.
                        if (frame.seq < latestJpegSeq.get()) {
                            onProcessed(frame.seq, null, false)
                            return@post
                        }
                        val startNs = System.nanoTime()
                        val bitmap = runCatching {
                            BitmapFactory.decodeByteArray(payloadCopy, 0, payloadCopy.size)
                        }.getOrNull()
                        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
                        if (bitmap != null) {
                            val w = if (frame.width > 0) frame.width else bitmap.width
                            val h = if (frame.height > 0) frame.height else bitmap.height
                            if (w != outputWidth || h != outputHeight) {
                                outputWidth = w
                                outputHeight = h
                                onVideoSizeChanged(w, h)
                            }
                            onJpegFrameDecoded(bitmap, w, h)
                            onProcessed(frame.seq, elapsedMs, true)
                        } else {
                            onProcessed(frame.seq, elapsedMs, false)
                        }
                    }

                    RemoteDesktopFrameKind.KEY, RemoteDesktopFrameKind.DELTA -> {
                        if (!frameGate.shouldDecode(frame.kind)) {
                            onProcessed(frame.seq, null, false)
                            onKeyframeNeeded()
                            return@post
                        }
                        val startNs = System.nanoTime()
                        val rendered = decodeAvccLocked(
                            accessUnit = payloadCopy,
                            isKeyFrame = frame.kind == RemoteDesktopFrameKind.KEY,
                            timestampUs = frame.timestampUs,
                            frameWidth = frame.width,
                            frameHeight = frame.height,
                        )
                        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
                        onProcessed(frame.seq, elapsedMs, rendered)
                    }
                }
            } finally {
                pendingFrames.decrementAndGet()
            }
        }
        if (!posted) {
            pendingFrames.decrementAndGet()
            onProcessed(frame.seq, null, false)
        }
    }

    /** Clears decoder state across display switches or pause/resume transitions. */
    fun reset() {
        if (released.get()) return
        latestJpegSeq.set(Int.MIN_VALUE)
        handler.post {
            stopCodecLocked()
            avccConfig = null
            outputWidth = 0
            outputHeight = 0
            frameGate.onSurfaceOrCodecReset(preserveConfig = false)
        }
    }

    /** Permanently releases the `MediaCodec` instance and stops the background decoder thread. */
    fun release() {
        if (!released.compareAndSet(false, true)) return
        latestJpegSeq.set(Int.MIN_VALUE)
        handler.post {
            stopCodecLocked()
            avccConfig = null
            surface = null
            thread.quitSafely()
        }
    }

    private fun configureLocked(avccBytes: ByteArray, width: Int, height: Int) {
        stopCodecLocked()
        if (width > 0 && height > 0) {
            widthHint = width
            heightHint = height
        }
        val parsed = AvccConverter.parseAvcC(avccBytes)
        avccConfig = parsed
        if (parsed == null) {
            frameGate.onSurfaceOrCodecReset(preserveConfig = false)
            onHardwareDecoderUnavailable()
            return
        }
        frameGate.onConfigReceived()
        if (surface != null) {
            startCodecLocked()
        }
    }

    private fun startCodecLocked() {
        val targetSurface = surface ?: return
        val config = avccConfig ?: return
        if (!targetSurface.isValid) return
        stopCodecLocked()

        val w = widthHint.coerceAtLeast(16)
        val h = heightHint.coerceAtLeast(16)

        val started = tryConfigureAndStart(targetSurface, config, w, h, enableLowLatencyExtras = true)
            ?: tryConfigureAndStart(targetSurface, config, w, h, enableLowLatencyExtras = false)

        if (started != null) {
            codec = started
            if (outputWidth != w || outputHeight != h) {
                outputWidth = w
                outputHeight = h
                onVideoSizeChanged(w, h)
            }
        } else {
            stopCodecLocked()
            onHardwareDecoderUnavailable()
        }
    }

    private fun tryConfigureAndStart(
        targetSurface: Surface,
        config: AvccConfig,
        width: Int,
        height: Int,
        enableLowLatencyExtras: Boolean,
    ): MediaCodec? {
        var instance: MediaCodec? = null
        return runCatching {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height)
            format.setByteBuffer("csd-0", ByteBuffer.wrap(config.csd0))
            format.setByteBuffer("csd-1", ByteBuffer.wrap(config.csd1))
            if (enableLowLatencyExtras) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
                }
                format.setInteger(MediaFormat.KEY_OPERATING_RATE, Short.MAX_VALUE.toInt())
                format.setInteger(MediaFormat.KEY_PRIORITY, 0)
            }
            instance = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            instance!!.configure(format, targetSurface, null, 0)
            instance!!.start()
            instance
        }.onFailure {
            runCatching { instance?.stop() }
            runCatching { instance?.release() }
        }.getOrNull()
    }

    private fun decodeAvccLocked(
        accessUnit: ByteArray,
        isKeyFrame: Boolean,
        timestampUs: Long,
        frameWidth: Int,
        frameHeight: Int,
    ): Boolean {
        val config = avccConfig ?: return false
        if (frameWidth > 0 && frameHeight > 0 && (frameWidth != widthHint || frameHeight != heightHint)) {
            widthHint = frameWidth
            heightHint = frameHeight
        }
        if (codec == null && surface != null) {
            startCodecLocked()
        }
        val instance = codec ?: return false
        val annexB = AvccConverter.avccAccessUnitToAnnexB(accessUnit, config.nalLengthSize) ?: return false

        return runCatching {
            val inputIndex = instance.dequeueInputBuffer(15_000L)
            if (inputIndex >= 0) {
                val inputBuf = instance.getInputBuffer(inputIndex) ?: return@runCatching false
                inputBuf.clear()
                if (inputBuf.remaining() < annexB.size) return@runCatching false
                inputBuf.put(annexB)
                val pts = if (timestampUs > 0L) {
                    syntheticPtsUs = maxOf(syntheticPtsUs + 1L, timestampUs)
                    syntheticPtsUs
                } else {
                    syntheticPtsUs += 16_667L
                    syntheticPtsUs
                }
                val flags = if (isKeyFrame) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                instance.queueInputBuffer(inputIndex, 0, annexB.size, pts, flags)
            }

            // Drain all ready output buffers and render ONLY the newest frame when queued.
            val readyIndices = ArrayList<Int>(4)
            val info = MediaCodec.BufferInfo()
            var drainTries = 0
            while (drainTries < 8) {
                drainTries++
                val timeoutUs = if (drainTries == 1) 12_000L else 0L
                val outIndex = instance.dequeueOutputBuffer(info, timeoutUs)
                when {
                    outIndex >= 0 -> {
                        if (info.size > 0) {
                            readyIndices.add(outIndex)
                        } else {
                            instance.releaseOutputBuffer(outIndex, false)
                        }
                    }

                    outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        updateSizeFromOutputFormat(instance.outputFormat)
                    }

                    else -> break
                }
            }
            if (readyIndices.isEmpty()) {
                false
            } else {
                val lastIdx = readyIndices.lastIndex
                for (i in 0 until lastIdx) {
                    instance.releaseOutputBuffer(readyIndices[i], false)
                }
                instance.releaseOutputBuffer(readyIndices[lastIdx], true)
                onHardwareFrameRendered()
                true
            }
        }.getOrElse {
            stopCodecLocked()
            frameGate.onSurfaceOrCodecReset(preserveConfig = true)
            onKeyframeNeeded()
            false
        }
    }

    private fun updateSizeFromOutputFormat(outFormat: MediaFormat) {
        val cropLeft = runCatching { outFormat.getInteger("crop-left") }.getOrNull()
        val cropRight = runCatching { outFormat.getInteger("crop-right") }.getOrNull()
        val cropTop = runCatching { outFormat.getInteger("crop-top") }.getOrNull()
        val cropBottom = runCatching { outFormat.getInteger("crop-bottom") }.getOrNull()

        val w = if (cropLeft != null && cropRight != null && cropRight >= cropLeft) {
            cropRight - cropLeft + 1
        } else {
            runCatching { outFormat.getInteger(MediaFormat.KEY_WIDTH) }.getOrDefault(0)
        }
        val h = if (cropTop != null && cropBottom != null && cropBottom >= cropTop) {
            cropBottom - cropTop + 1
        } else {
            runCatching { outFormat.getInteger(MediaFormat.KEY_HEIGHT) }.getOrDefault(0)
        }

        if (w > 0 && h > 0 && (w != outputWidth || h != outputHeight)) {
            outputWidth = w
            outputHeight = h
            onVideoSizeChanged(w, h)
        }
    }

    private fun stopCodecLocked() {
        val current = codec ?: return
        codec = null
        runCatching { current.stop() }
        runCatching { current.release() }
    }
}
