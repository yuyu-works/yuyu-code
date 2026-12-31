package com.anzhiyu.yuyucode.kit.model

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs

internal class RemoteDesktopAudioPacket(
    val flags: Int,
    val seq: UInt,
    val timestampUs: ULong,
    val payload: ByteArray,
)

internal class RemoteDesktopAudioStreamDecoder {
    private val bytes = ByteArray(HEADER + 1275)
    private var used = 0
    private var needed = HEADER
    private var failed = false

    fun push(chunk: ByteArray): List<RemoteDesktopAudioPacket> {
        require(!failed) { "audio_failed" }
        val packets = mutableListOf<RemoteDesktopAudioPacket>()
        var offset = 0
        while (offset < chunk.size) {
            val count = minOf(chunk.size - offset, needed - used)
            chunk.copyInto(bytes, used, offset, offset + count)
            offset += count
            used += count
            if (used < needed) break
            if (needed == HEADER) {
                val size = RemoteDesktopBinaryCodec.readUInt16BE(bytes, 2)
                failed = bytes[0].toInt() != 1 || size !in 1..1275
                require(!failed) { "audio_failed" }
                needed += size
                continue
            }
            packets += RemoteDesktopAudioPacket(
                bytes[1].toInt() and 255,
                RemoteDesktopBinaryCodec.readUInt32BE(bytes, 4),
                RemoteDesktopBinaryCodec.readUInt64BE(bytes, 8),
                bytes.copyOfRange(HEADER, needed),
            )
            used = 0
            needed = HEADER
        }
        return packets
    }

    private companion object {
        const val HEADER = 16
    }
}

// OpusHead is little endian. MediaCodec also needs native-order nanoseconds
// for pre-skip and seek pre-roll. A live stream neither seeks nor trims samples.
fun remoteDesktopOpusConfig(): List<ByteArray> {
    val header = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
        .put("OpusHead".toByteArray(Charsets.US_ASCII)).put(1).put(2)
        .putShort(0).putInt(48000).putShort(0).put(0)
    return listOf(header.array(), ByteArray(8), ByteArray(8))
}

/** Each call decodes or plays one 20 ms frame of interleaved stereo PCM16. */
interface RemoteDesktopAudioOutput : AutoCloseable {
    fun decode(payload: ByteArray): ShortArray
    fun reset()
    fun play(samples: ShortArray)
}

/** Owned by the sound reader. Decode in stream order so dropping a frame never skips Opus state. */
internal class RemoteDesktopAudioBuffer(private val output: RemoteDesktopAudioOutput) {
    private val decoder = RemoteDesktopAudioStreamDecoder()
    private class Frame(val samples: ShortArray?) {
        val quiet = samples == null || samples.all { abs(it.toInt()) < 164 }
        var afterDrop = false
    }
    private val queue = ArrayDeque<Frame>()
    private var next: UInt? = null
    private var lastMs = 0L
    private var stable = 0
    private var cooldown = 0
    private var playing = false
    private var growing = false
    private var fadeIn = true
    private var target = INITIAL
    val targetMs get() = target * FRAME_MS
    val canPlay get() = queue.size >= if (playing) 1 else target

    fun receive(chunk: ByteArray, atMs: Long) {
        for (packet in decoder.push(chunk)) {
            if (packet.flags and 1 != 0) restart()
            val missing = packet.seq - (next ?: packet.seq)
            if (missing >= 0x80000000u) continue
            if (missing >= LIMIT.toUInt()) restart()
            if (next != null) {
                val late = atMs - lastMs - (missing.toLong() + 1) * FRAME_MS
                if (late > FRAME_MS / 2) {
                    val extra = (late.coerceAtMost(200) + FRAME_MS - 1) / FRAME_MS
                    val higher = minOf(LIMIT, INITIAL + extra.toInt())
                    if (higher > target) {
                        target = higher
                        growing = playing
                    }
                    stable = 0
                } else if (target > INITIAL && ++stable == 50) {
                    target--
                    stable = 0
                }
                repeat(missing.toInt()) { append(null) }
            }
            next = packet.seq + 1u
            lastMs = atMs
            append(packet.payload)
        }
    }

    private fun append(payload: ByteArray?) {
        val frame = Frame(payload?.let { output.decode(it).also { samples -> require(samples.size == 1920) } })
        if (queue.size == LIMIT) {
            // Include both gap padding and the arriving frame in the choice at the hard limit.
            val quiet = queue.indexOfFirst { it.quiet }
            if (quiet < 0 && frame.quiet) return
            val drop = quiet.coerceAtLeast(0)
            queue.removeAt(drop)
            (queue.getOrNull(drop) ?: frame).afterDrop = true
        }
        queue.addLast(frame)
    }

    private fun restart() {
        queue.clear()
        next = null
        stable = 0
        cooldown = 0
        playing = false
        growing = false
        fadeIn = true
        target = INITIAL
        output.reset()
    }

    fun tick() {
        if (!canPlay) return
        // Fade out one frame before refilling, unless a burst has already filled the gap.
        val refill = growing && queue.size < target
        growing = false
        var frame = queue.removeFirst()
        if (cooldown > 0) {
            cooldown--
        } else if (queue.size >= target && frame.samples != null && frame.quiet) {
            // Ordinary catch-up skips at most one quiet frame per 200 ms.
            cooldown = 9
            frame = queue.removeFirst()
            fadeIn = true
        }
        playing = !refill && queue.isNotEmpty()
        val following = queue.firstOrNull()
        val fadeOut = !playing || following?.samples == null || following.afterDrop
        val samples = frame.samples
        if (samples != null) {
            if (fadeIn || frame.afterDrop) fade(samples, true)
            if (fadeOut) fade(samples, false)
        }
        fadeIn = fadeOut || samples == null
        output.play(samples ?: ShortArray(1920))
    }

    // Ramp both channels together for 2 ms at silence boundaries.
    private fun fade(samples: ShortArray, start: Boolean) {
        for (i in 0 until 96) {
            val offset = if (start) i * 2 else samples.size - 2 - i * 2
            samples[offset] = (samples[offset] * i / 95).toShort()
            samples[offset + 1] = (samples[offset + 1] * i / 95).toShort()
        }
    }

    companion object {
        const val FRAME_MS = 20
        private const val INITIAL = 3
        private const val LIMIT = 10
    }
}
