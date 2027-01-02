package com.anzhiyu.yuyucode.kit.model

import java.nio.ByteBuffer
import kotlin.math.roundToInt

internal const val MEDIA_MTU = 1100
internal const val MEDIA_BLOCK = 48
internal const val MEDIA_MAX_FRAME = RemoteDesktopBinaryConstants.MAX_VIDEO_PAYLOAD_BYTES + 24
internal fun newerMedia(a: Int, b: Int) = a - b > 0
internal fun mediaCount(bytes: Int) = (bytes + 1059) / 1060
internal fun mediaStart(count: Int, blocks: Int, block: Int) = count * block / blocks

internal fun mediaPing(p: ByteArray, offset: Int = 0): Int? =
    if (p.size - offset == 5 && p[offset].toInt() == 3) ByteBuffer.wrap(p).getInt(offset + 1) else null

internal fun mediaSide(data: ByteArray): ByteArray? =
    if (data.size < MEDIA_MTU) byteArrayOf(4) + data else null

internal data class MediaShard(
    val frame: Int, val bytes: Int, val key: Boolean, val captured: Double,
    val blocks: Int, val block: Int, val data: Int, val parity: Int, val index: Int,
    val payload: ByteArray, val sequence: Int, val segment: Int, val resent: Boolean,
    val sent: Double, val rtt: Int,
) {
    companion object {
        fun parse(p: ByteArray, offset: Int = 0): MediaShard? {
            val length = p.size - offset
            if (offset < 0 || length !in 41..MEDIA_MTU || p[offset].toInt() != 1) return null
            fun u(i: Int) = p[offset + i].toInt() and 255
            val flags = u(1)
            val block = u(2)
            val blocks = u(3)
            val data = u(4)
            val parity = u(5)
            val index = u(6)
            if (flags > 3 || u(7) != 0 || block >= blocks || parity > 127 || index >= data + parity) return null
            val b = ByteBuffer.wrap(p, offset, length).slice()
            val bytes = b.getInt(16)
            if (bytes !in 24..MEDIA_MAX_FRAME) return null
            val count = mediaCount(bytes)
            if ((count + MEDIA_BLOCK - 1) / MEDIA_BLOCK != blocks || (bytes + count - 1) / count != length - 40 ||
                data != mediaStart(count, blocks, block + 1) - mediaStart(count, blocks, block)) return null
            val captured = b.getDouble(20)
            val sent = b.getDouble(28)
            val rtt = b.getShort(36).toInt() and 65535
            if (captured !in 0.0..9007199254740991.0 || sent !in captured..9007199254740991.0 || rtt > 10000) return null
            return MediaShard(b.getInt(12), bytes, flags and 1 != 0, captured, blocks, block, data, parity, index,
                p.copyOfRange(offset + 40, p.size), b.getInt(8), b.getShort(38).toInt() and 65535, flags and 2 != 0, sent, rtt)
        }
    }
}

// The same systematic Cauchy rows as the sender. Only missing data enter the linear system.
internal object MediaParity {
    private val exp = IntArray(510)
    private val log = IntArray(256)
    private val products: Array<IntArray>
    init {
        var x = 1
        repeat(255) { i ->
            exp[i] = x
            exp[i+255] = x
            log[x] = i
            x = (x shl 1) xor if (x and 128 != 0) 0x11d else 0
        }
        products = Array(256) { a -> IntArray(256) { b -> if (a == 0 || b == 0) 0 else exp[log[a]+log[b]] } }
    }

    private fun inverse(x: Int) = exp[255 - log[x]]
    private fun add(out: ByteArray, bytes: ByteArray, factor: Int) {
        val table = products[factor]
        for (i in out.indices) out[i] = (out[i].toInt() xor table[bytes[i].toInt() and 255]).toByte()
    }

    fun repair(shards: MutableMap<Int, ByteArray>, count: Int): Boolean {
        if (shards.size < count) return false
        val missing = (0 until count).filter { it !in shards }
        if (missing.isEmpty()) return true
        val rows = shards.keys.filter { it >= count }.take(missing.size)
        val matrix = rows.map { row -> IntArray(missing.size) { inverse(row xor missing[it]) } }
        val values = rows.map { row ->
            val rhs = shards.getValue(row).copyOf()
            for (i in 0 until count) shards[i]?.let { add(rhs, it, inverse(row xor i)) }
            rhs
        }
        for (i in rows.indices) {
            val scale = products[inverse(matrix[i][i])]
            for (j in rows.indices) matrix[i][j] = scale[matrix[i][j]]
            val value = values[i]
            for (j in value.indices) value[j] = scale[value[j].toInt() and 255].toByte()
            for (k in rows.indices) {
                if (k == i) continue
                val factor = matrix[k][i]
                add(values[k], value, factor)
                for (j in rows.indices) matrix[k][j] = matrix[k][j] xor products[factor][matrix[i][j]]
            }
        }
        missing.forEachIndexed { i, index -> shards[index] = values[i] }
        return true
    }
}

internal data class MediaSample(
    val segment: Int, var count: Int, var bytes: Int, val first: Double, var last: Double,
    val firstSent: Double, var lastSent: Double, var delay: Double, var idle: Double,
)
internal data class MediaRequest(val frame: Int, val block: Int, val index: Int)

internal fun mediaFeedback(
    sequence: Int, key: Int?, echo: Double?, held: Double, delay: Double?, samples: List<MediaSample>,
    requests: List<MediaRequest>, losses: List<MediaRequest>,
): ByteArray {
    val out = ByteBuffer.allocate(32 + 50 * samples.size + 6 * (requests.size + losses.size))
    val flags = (if (key != null) 1 else 0) or (if (echo != null) 2 else 0) or (if (delay != null) 4 else 0)
    out.put(2).put(flags.toByte()).put(samples.size.toByte()).put(requests.size.toByte()).put(losses.size.toByte()).put(0)
    out.putShort(held.roundToInt().toShort()).putInt(sequence).putInt(key ?: 0).putDouble(echo ?: 0.0).putDouble(delay ?: 0.0)
    for (s in samples) {
        out.putShort(s.segment.toShort()).putShort(s.count.toShort()).putInt(s.bytes)
        out.putDouble(s.first).putDouble(s.last).putDouble(s.firstSent).putDouble(s.lastSent)
        out.putDouble(s.delay).putShort(s.idle.roundToInt().coerceAtMost(65535).toShort())
    }
    for (r in requests + losses) out.putInt(r.frame).put(r.block.toByte()).put(r.index.toByte())
    return out.array()
}

internal class MediaAccounting {
    private class Arrival(val shard: MediaShard, val indices: MutableSet<Int> = mutableSetOf())
    private class Observed(val sample: MediaSample, val delays: MutableList<Double> = mutableListOf()) {
        var reported: MediaSample? = null
    }
    private val segments = mutableListOf<Observed>()
    private val arrivals = linkedMapOf<Long, Arrival>()
    private val delays = mutableListOf<Double>()
    private val sequences = LongArray(8192) { -1L }
    private var lastSent: Double? = null
    private var lastAt = 0.0
    private var sequence = 0

    fun record(s: MediaShard, now: Double): Boolean {
        val slot = s.sequence and 8191
        val serial = s.sequence.toUInt().toLong()
        if (sequences[slot] == serial) return false
        sequences[slot] = serial
        if (delays.size < 8192) delays.add(now - s.sent)
        lastSent = s.sent
        lastAt = now
        val entry = segments.find { it.sample.segment == s.segment } ?: run {
            val latest = segments.lastOrNull()?.sample?.segment ?: s.segment
            val age = (latest - s.segment) and 65535
            if (age in 4..32768) return true
            val added = Observed(MediaSample(s.segment, 0, 0, now, now, s.sent, s.sent, 0.0, 0.0))
            segments.add(added)
            if (age in 1..3) segments.sortByDescending { (latest - it.sample.segment) and 65535 }
            if (segments.size > 4) segments.removeAt(0)
            added
        }
        val sample = entry.sample
        if (sample.count < 8192) {
            if (sample.count > 0) {
                sample.bytes += 40 + s.payload.size
                sample.idle = maxOf(sample.idle, now-sample.last)
            }
            sample.count++
            sample.last = now
            sample.lastSent = s.sent
            entry.delays.add(now - s.sent)
            entry.reported = null
        }
        if (!s.resent) {
            val id = (s.frame.toLong() shl 8) + s.block
            val group = arrivals.getOrPut(id) { Arrival(s) }
            if (arrivals.size > 256) arrivals.remove(arrivals.keys.first())
            if (s.index < group.shard.data + group.shard.parity) group.indices.add(s.index)
        }
        return true
    }

    private fun low(values: List<Double>) = values.sorted()[values.size / 5]

    fun report(now: Double, key: Int?, requests: List<MediaRequest>): ByteArray {
        val losses = mutableListOf<MediaRequest>()
        val latest = arrivals.values.lastOrNull()?.shard
        val iter = arrivals.values.iterator()
        while (latest != null && iter.hasNext() && losses.size < 40) {
            val g = iter.next()
            val s = g.shard
            if (newerMedia(latest.frame, s.frame) || latest.frame == s.frame && latest.block > s.block) {
                losses.add(MediaRequest(s.frame, s.block, s.data+s.parity-g.indices.size))
                iter.remove()
            }
        }
        val echo = lastSent?.takeIf { now-lastAt <= 10000 }
        val delay = if (delays.isEmpty()) null else low(delays)
        delays.clear()
        lastSent = null
        // A steady desktop still reports liveness. Sort only changed segments.
        val samples = segments.map { segment ->
            segment.reported ?: segment.sample.copy(delay = low(segment.delays)).also { segment.reported = it }
        }
        return mediaFeedback(++sequence, key, echo, if (echo == null) 0.0 else now-lastAt, delay, samples, requests, losses)
    }
}
