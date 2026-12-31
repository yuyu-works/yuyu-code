package com.anzhiyu.yuyucode.kit.model

import kotlin.math.ceil

private const val WINDOW = 64
private const val MAX_REQUESTS = 96
private const val WHOLE = 255
private const val NEVER = Double.NEGATIVE_INFINITY

internal fun mediaMatches(c: RemoteDesktopVideoPacket, f: RemoteDesktopVideoPacket) =
    c.displayIndex == f.displayIndex && (c.width == 0 || c.width == f.width) && (c.height == 0 || c.height == f.height)

internal class MediaPicture(val frame: RemoteDesktopVideoPacket, val config: RemoteDesktopVideoPacket? = null) {
    companion object {
        fun decode(bytes: ByteArray) = decode(bytes.size) { start, size -> bytes.copyOfRange(start, start + size) }

        // Read headers separately and assemble each payload directly into its decoder buffer.
        fun decode(size: Int, read: (Int, Int) -> ByteArray): MediaPicture? {
            var at = 0
            fun next(): RemoteDesktopVideoPacket? {
                if (size - at < 24) return null
                val h = try {
                    RemoteDesktopBinaryCodec.parseVideoHeader(read(at, 24), 0, 24)
                } catch (_: RemoteDesktopBinaryException) {
                    return null
                }
                at += 24
                if (h.payloadLen > size - at || h.timestampUs > 9007199254740991uL) return null
                val payload = read(at, h.payloadLen)
                at += h.payloadLen
                return RemoteDesktopVideoPacket(h.kind, h.displayIndex, h.cursorIncluded, h.hardwareEncoded,
                    h.seq, h.timestampUs, h.width, h.height, payload)
            }
            val first = next() ?: return null
            if (first.kind == RemoteDesktopFrameKind.JPEG) return null
            if (first.kind != RemoteDesktopFrameKind.CONFIG) return if (at == size) MediaPicture(first) else null
            val second = next() ?: return null
            return if (at == size && second.kind == RemoteDesktopFrameKind.KEY && mediaMatches(first, second))
                MediaPicture(second, first) else null
        }
    }
}

internal class MediaReceiver(
    private val send: (ByteArray) -> Unit,
    private val show: (MediaPicture, Double) -> Unit,
) {
    private class Group(val data: Int, val parity: Int) {
        val shards = linkedMapOf<Int, ByteArray>()
        val asked = mutableMapOf<Int, Double>()
        var rounds = 0
        var done = false
    }

    private open class Gap(var progress: Double, var asked: Double = NEVER)
    private class Frame(s: MediaShard, now: Double) : Gap(now) {
        val id = s.frame
        val key = s.key
        val captured = s.captured
        val bytes = s.bytes
        val groups = arrayOfNulls<Group>(s.blocks)
        var left = s.blocks
        var complete: MediaPicture? = null

        fun assemble(): MediaPicture? {
            val count = mediaCount(bytes)
            val size = (bytes + count - 1) / count
            val parts = groups.flatMap { group ->
                val complete = checkNotNull(group)
                List(complete.data) { complete.shards.getValue(it) }
            }
            val picture = MediaPicture.decode(bytes) { start, length ->
                val out = ByteArray(length)
                var written = 0
                while (written < length) {
                    val pos = start + written
                    val offset = pos % size
                    val n = minOf(size - offset, length - written)
                    parts[pos / size].copyInto(out, written, offset, offset + n)
                    written += n
                }
                out
            }
            return picture?.takeIf { key == (it.frame.kind == RemoteDesktopFrameKind.KEY) }
        }
    }

    private val accounting = MediaAccounting()
    private val frames = mutableMapOf<Int, Frame>()
    private val gaps = mutableMapOf<Int, Gap>()
    private var groups = 0
    private var next = 1
    private var highest = 0
    private var lastBlock = -1
    private var needKey: Int? = null
    private var rtt = 100
    private var repeat = emptyList<MediaRequest>()
    private var lastReport = NEVER
    var lastReceived: Double? = null
        private set
    var waitingSince: Double? = null
        private set

    fun receive(bytes: ByteArray, now: Double, offset: Int = 0) {
        mediaPing(bytes, offset)?.let { id ->
            lastReceived = now
            if (needKey != null || id != next && !newerMedia(id, next)) return
            if (waitingSince == null) waitingSince = now
            if (id - next >= WINDOW) abandon(id)
            else if (newerMedia(id, highest)) {
                highest = id
                lastBlock = -1
            }
            return
        }
        val s = MediaShard.parse(bytes, offset) ?: return
        if (!accounting.record(s, now)) return
        lastReceived = now
        if (s.rtt != 0) rtt = s.rtt
        val id = s.frame
        if (id != next && !newerMedia(id, next)) return
        if (waitingSince == null) waitingSince = now
        if (needKey != null && !s.key) return
        if (needKey != null || id - next >= WINDOW || id !in frames && groups + s.blocks > 192) {
            if (!s.key) {
                if (frames[next]?.key != true) abandon(id)
                return
            }
            reset(id)
        }
        if (!s.resent && newerMedia(id, highest)) {
            highest = id
            lastBlock = s.block
        } else if (!s.resent && id == highest) lastBlock = maxOf(lastBlock, s.block)

        val f = frames.getOrPut(id) {
            gaps.remove(id)
            groups += s.blocks
            Frame(s, now)
        }
        if (f.complete != null || f.key != s.key || f.bytes != s.bytes || f.captured != s.captured) return
        val g = f.groups[s.block] ?: Group(s.data, s.parity).also { f.groups[s.block] = it }
        if (g.done || g.parity != s.parity || s.index in g.shards) return
        g.shards[s.index] = s.payload
        f.progress = now
        if (g.shards.size < g.data || !MediaParity.repair(g.shards, g.data)) return
        g.done = true
        if (--f.left != 0) return
        f.complete = f.assemble() ?: return abandon(id)
        f.groups.fill(null)
        if (f.key && id != next) {
            next = id
            needKey = null
            frames.values.filter { newerMedia(id, it.id) }.forEach(::remove)
            gaps.clear()
            repeat = emptyList()
        }
        while (true) {
            val ready = frames[next] ?: break
            val picture = ready.complete ?: break
            remove(ready)
            next++
            waitingSince = if (frames.isNotEmpty() || newerMedia(highest, ready.id)) now else null
            show(picture, ready.captured)
        }
    }

    private fun remove(f: Frame) {
        frames.remove(f.id)
        groups -= f.groups.size
    }

    private fun reset(id: Int) {
        frames.clear()
        gaps.clear()
        groups = 0
        next = id
        highest = id - 1
        lastBlock = -1
        needKey = null
        repeat = emptyList()
    }

    private fun abandon(id: Int) {
        reset(id + 1)
        needKey = id
    }

    private fun missing(now: Double): List<MediaRequest> {
        val requests = mutableListOf<MediaRequest>()
        val timeout = maxOf(600.0, 2.5 * rtt + 150)
        val retry = rtt + 25
        var from = next
        for (f in frames.values) if (f.key && newerMedia(f.id, from)) from = f.id
        for (offset in 0 until WINDOW) {
            val id = from + offset
            if (requests.size >= MAX_REQUESTS || id != highest && !newerMedia(highest, id)) break
            val f = frames[id]
            if (f?.complete != null) continue
            val status = f ?: gaps.getOrPut(id) { Gap(now) }
            if (now - status.progress > timeout) {
                if (frames[from]?.key == true && id != from) break
                abandon(id)
                return emptyList()
            }
            if (f == null) {
                if (now - status.asked > retry) {
                    requests.add(MediaRequest(id, WHOLE, 0))
                    status.asked = now
                }
                continue
            }
            for (b in f.groups.indices) {
                if (requests.size >= MAX_REQUESTS) break
                val g = f.groups[b]
                if (g?.done == true || id == highest && b >= lastBlock && now - f.progress <= 20) continue
                if (g == null) {
                    if (now - f.asked > retry) {
                        requests.add(MediaRequest(id, b, WHOLE))
                        f.asked = now
                    }
                    continue
                }
                g.asked.entries.removeAll { it.key in g.shards || now - it.value > retry }
                var need = g.data - g.shards.size - g.asked.size
                if (need <= 0) continue
                need += if (g.rounds++ == 0) (need * 0.15).toInt() else ceil(need * 0.3).toInt()
                for (i in 0 until g.data + g.parity) {
                    if (requests.size >= MAX_REQUESTS || need <= 0) break
                    if (i in g.shards || i in g.asked) continue
                    requests.add(MediaRequest(id, b, i))
                    g.asked[i] = now
                    need--
                }
            }
        }
        return requests
    }

    fun tick(now: Double, hidden: Boolean = false) {
        if (hidden && now - lastReport < 500) return
        val wanted = missing(now)
        if (wanted.isEmpty() && repeat.isEmpty() && now - lastReport < 40) return
        val requests = (wanted + repeat).take(MAX_REQUESTS)
        repeat = wanted
        lastReport = now
        send(accounting.report(now, needKey, requests))
    }
}

// The reliable stream stays open. Only a complete new key can move a delta chain to another source.
internal class MediaDisplay(private val show: (RemoteDesktopVideoPacket) -> Unit) {
    private var config: RemoteDesktopVideoPacket? = null
    private var last: Int? = null
    private var media: Boolean? = null

    private var needsConfig = false

    fun video(packet: RemoteDesktopVideoPacket): Boolean {
        if (packet.kind == RemoteDesktopFrameKind.CONFIG) {
            config = packet
            return false
        }
        val c = config.takeIf { packet.kind == RemoteDesktopFrameKind.KEY }
        config = null
        if (needsConfig && c == null && packet.kind != RemoteDesktopFrameKind.JPEG) return false
        return display(false, MediaPicture(packet, c), ::present)
    }

    fun media(p: MediaPicture, deliver: (MediaPicture) -> Unit = ::present) =
        !needsConfig && display(true, p, deliver)

    fun restart() {
        config = null
        media = null
        needsConfig = true
    }

    // Only a different rd/video stream can start the sequence over.
    fun replaceVideo() {
        last = null
        config = null
        media = null
    }

    private fun present(p: MediaPicture) {
        p.config?.let(show)
        show(p.frame)
    }

    fun back() {
        if (media == true) media = null
    }

    private fun display(source: Boolean, picture: MediaPicture, deliver: (MediaPicture) -> Unit): Boolean {
        val frame = picture.frame
        val c = picture.config
        if (last?.let { !newerMedia(frame.seq.toInt(), it) } == true) return false
        if (frame.kind == RemoteDesktopFrameKind.DELTA && source != media) return false
        if (c != null && !mediaMatches(c, frame)) return false
        last = frame.seq.toInt()
        media = source
        needsConfig = false
        deliver(picture)
        return true
    }
}

internal class MediaViewer(
    private val opened: Long,
    send: (ByteArray) -> Unit,
    show: (MediaPicture) -> Unit,
) {
    private val rx = MediaReceiver(send) { picture, _ -> show(picture) }
    private var busyUntil = opened + 500
    private var hidden = false
    private var visibleSince = opened
    private var slow = false
    var due = opened + 8
        private set

    init { rx.tick(opened.toDouble()) }

    private fun wake(now: Long) {
        busyUntil = now + 500
        if (slow) due = now + 8
        slow = false
    }

    fun hidden(value: Boolean, now: Long) {
        if (hidden && !value) {
            visibleSince = now
            if (rx.waitingSince != null) wake(now)
        }
        hidden = value
    }

    fun receive(bytes: ByteArray, now: Long, offset: Int = 0) {
        rx.receive(bytes, now.toDouble(), offset)
        if (bytes.size - offset > 40 || !hidden && rx.waitingSince != null) wake(now)
    }

    fun tick(now: Long): String? {
        val waiting = rx.waitingSince
        val back = when {
            now - (rx.lastReceived ?: opened.toDouble()) >= 4000 -> "silent"
            !hidden && waiting != null && now - maxOf(visibleSince.toDouble(), waiting) >= 5000 -> "stuck"
            else -> null
        }
        if (back == null) rx.tick(now.toDouble(), hidden)
        slow = (hidden || rx.waitingSince == null) && now >= busyUntil
        due = if (back != null) Long.MAX_VALUE else now + if (slow) 50 else 8
        return back
    }
}
