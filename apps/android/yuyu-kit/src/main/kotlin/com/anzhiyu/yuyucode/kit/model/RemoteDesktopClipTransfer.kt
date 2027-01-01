package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardShare.Notice
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.nio.ByteBuffer

class ClipImageTooLarge : Exception()

/** One transfer at a time, owned by the same scope as paste and the session controls. */
internal class RemoteDesktopClipTransfer(
    private val scope: CoroutineScope,
    private val phone: RemoteDesktopPhoneClipboard,
    private val active: () -> Boolean,
    private val say: (Notice) -> Unit,
    private val progress: (Int?) -> Unit,
    /** An image from there did not get here, where the copy with this stamp still is. */
    private val missed: (Long) -> Unit,
    private val shared: (Long?) -> Unit,
) {
    private class Item(val id: Long, val stamp: Long?) {
        var image: ClipImage? = null
        var localRevision: RemoteDesktopPhoneClipboard.Revision? = null
        var bytes: ByteArray? = null
        var offset = 0
        var offered = stamp == null
        var paste = false
        var requested = false
        var delivery: MuxStream.Frame? = null
        var tail: MuxStream.Frame? = null
        var receipt: RemoteDesktopHostToViewerControl.ClipboardImage? = null
        var work: Job? = null
        var timer: Job? = null
        var percent = 0
        var showing = false
    }

    private var path: RemoteDesktopClipPath? = null
    private var reader: Job? = null
    private var item: Item? = null
    private var next = -1L // Phone offers use odd unsigned IDs, including after wraparound.
    // A cancelled platform encoder or cache write may still be unwinding.
    private val storage = Mutex()

    fun attach(link: RemoteDesktopClipPath?) {
        if (path === link) return
        clear()
        reader?.cancel()
        path = link
        if (link == null) return
        reader = scope.launch {
            try {
                for (incoming in link.frames) {
                    if (path !== link) break
                    if (!incoming.source.isClosed) receive(link, incoming.frame)
                }
            } finally {
                if (path === link) {
                    path = null
                    if (item?.stamp != null && active()) say(Notice.IMAGE_FAILED)
                    clear()
                }
            }
        }
    }

    fun noteInput(event: RemoteDesktopInputEvent) {
        if (event is RemoteDesktopInputEvent.Text ||
            event is RemoteDesktopInputEvent.Key && event.action != RemoteDesktopKeyAction.UP ||
            event is RemoteDesktopInputEvent.MouseButton && event.action != RemoteDesktopMouseAction.UP
        ) loseFocus()
    }

    fun loseFocus() {
        val turn = item?.takeIf { it.paste } ?: return
        turn.paste = false
        // After the offer, only a new ID can change its paste bit. Retain the same encoded image.
        // Once the final bytes have gone to the transport the host owns the focus check.
        if (!turn.offered || turn.tail?.submittingTail == true) return
        val bytes = turn.bytes ?: return
        if (!active()) return cancel()
        paste(checkNotNull(turn.stamp), { bytes }, {}, allowPaste = false)
    }

    private fun start(id: Long, stamp: Long?): Item {
        val current = Item(id, stamp)
        item = current
        current.timer = scope.launch {
            delay(500)
            if (item === current && active()) {
                current.showing = true
                progress(current.percent)
            }
        }
        return current
    }

    private fun Item.update(offset: Int, total: Int) {
        this.offset = offset
        val nextPercent = (offset * 100L / total).toInt().coerceAtMost(if (stamp == null) 100 else 99)
        if (percent == nextPercent) return
        percent = nextPercent
        if (showing) progress(percent)
    }

    private fun current(link: RemoteDesktopClipPath, turn: Item): Boolean =
        item === turn && path === link && link.connected && active()

    fun pending(stamp: Long) = item?.stamp == stamp

    fun paste(
        stamp: Long,
        load: suspend () -> ByteArray?,
        onUnavailable: () -> Unit,
        allowPaste: Boolean = true,
    ): Boolean {
        val link = path?.takeUnless { it.isClosed } ?: return false
        if (!active()) return false
        cancel()
        next = (next + 2) and 0xffffffffL
        val turn = start(next, stamp)
        turn.paste = allowPaste
        turn.work = scope.launch {
            try {
                if (!link.awaitReady() || !current(link, turn)) return@launch
                val bytes = try {
                    storage.withLock { load() }
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (large: ClipImageTooLarge) {
                    throw large
                } catch (_: Exception) {
                    null
                }
                if (bytes == null) {
                    if (current(link, turn) && turn.paste && phone.stamp == stamp) onUnavailable()
                    return@launch
                }
                if (bytes.size > CLIP_MAX_BYTES) throw ClipImageTooLarge()
                val info = withContext(Dispatchers.Default) { clipHeader(bytes) } ?: return@launch
                if (!info.valid) throw ClipImageTooLarge()
                if (!current(link, turn)) return@launch
                // A backgrounded session is already stopped above. An unfocused window can still
                // be active but unable to see the original copy, which can only be stored now.
                val currentStamp = phone.stamp
                if (currentStamp != stamp && (turn.paste || currentStamp != null || phone.revision != null)) return@launch
                val targeted = link.target(turn.id) {
                    withContext(scope.coroutineContext.minusKey(Job)) { current(link, turn) }
                }
                if (!targeted || !current(link, turn)) return@launch
                turn.bytes = bytes
                turn.offered = send(link, turn, ClipFrame.offer(turn.id, info, bytes.size, turn.paste))
            } catch (_: ClipImageTooLarge) {
                if (current(link, turn)) say(Notice.IMAGE_LARGE)
            } finally {
                if (item === turn && !turn.offered) {
                    if (!link.connected && active()) say(Notice.IMAGE_FAILED)
                    clear()
                }
            }
        }
        return true
    }

    private suspend fun receive(link: RemoteDesktopClipPath, frame: ClipFrame) {
        if (!active()) {
            cancel()
            if (frame.kind == ClipFrame.OFFER) link.send(ClipFrame(ClipFrame.CANCEL, frame.id))
            return
        }
        if (frame.kind == ClipFrame.OFFER) {
            cancel()
            val image = frame.image()
            if (image == null) {
                link.send(ClipFrame(ClipFrame.CANCEL, frame.id))
                if (frame.value > CLIP_MAX_BYTES) say(Notice.IMAGE_LARGE)
                return
            }
            val revision = phone.revision
            if (revision == null) {
                link.send(ClipFrame(ClipFrame.CANCEL, frame.id))
                return
            }
            val turn = start(frame.id, null)
            turn.localRevision = revision
            turn.image = image
            val data = try {
                storage.withLock {
                    if (!current(link, turn)) return
                    withContext(Dispatchers.Default) { ByteArray(frame.value.toInt()) }
                }
            } catch (_: OutOfMemoryError) {
                if (current(link, turn)) {
                    cancel()
                    say(Notice.IMAGE_LARGE)
                }
                return
            }
            if (!current(link, turn)) return
            turn.bytes = data
            send(link, turn, ClipFrame(ClipFrame.WANT, frame.id))
            return
        }
        val turn = item?.takeIf { it.id == frame.id && it.offered } ?: return
        when (frame.kind) {
            ClipFrame.CANCEL -> clear()
            ClipFrame.WANT -> if (turn.stamp != null && !turn.requested) {
                turn.requested = true
                turn.work = scope.launch { transmit(link, turn) }
            }
            ClipFrame.CONTENT -> if (turn.stamp == null) {
                val bytes = turn.bytes ?: return
                if (frame.value != turn.offset.toLong() || frame.data.size > bytes.size - turn.offset) return cancel()
                frame.data.copyInto(bytes, turn.offset)
                turn.update(turn.offset + frame.data.size, bytes.size)
                if (turn.offset == bytes.size) {
                    turn.bytes = null
                    turn.work = scope.launch { publish(link, turn, bytes) }
                }
            }
        }
    }

    private suspend fun publish(link: RemoteDesktopClipPath, turn: Item, bytes: ByteArray) {
        val image = turn.image ?: return
        val revision = turn.localRevision ?: return
        fun canPublish() = current(link, turn) && phone.revision == revision
        val written = try {
            storage.withLock {
                if (withContext(Dispatchers.Default) { clipHeader(bytes) } != image || !canPublish()) {
                    return@withLock false
                }
                phone.writeImage(image, bytes, ::canPublish) { stamp ->
                    if (current(link, turn)) shared(stamp)
                }
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            false
        }
        if (!current(link, turn)) return
        // Some systems drop a write without a word.
        if (phone.revision == revision) revision.timestamp?.let(missed)
        if (written) clear() else cancel()
    }

    private fun send(link: RemoteDesktopClipPath, turn: Item, frame: ClipFrame, last: Boolean = false): Boolean {
        val delivery = MuxStream.Frame {
            // Recheck the live UI state after both transport and credit waits, on its owning thread.
            withContext(scope.coroutineContext.minusKey(Job)) {
                current(link, turn).also { if (!it && item === turn) cancel() }
            }
        }
        turn.delivery = delivery
        if (last) turn.tail = delivery
        return link.send(frame, delivery)
    }

    private suspend fun transmit(link: RemoteDesktopClipPath, turn: Item) {
        val bytes = turn.bytes ?: return
        while (turn.offset < bytes.size) {
            val start = turn.offset
            val end = minOf(start + CLIP_PART, bytes.size)
            do {
                delay(2)
                if (!current(link, turn)) return
            } while (!link.pace.allow(16 + end - start))
            val frame = ClipFrame(ClipFrame.CONTENT, turn.id, start.toLong(), bytes.copyOfRange(start, end))
            if (!send(link, turn, frame, last = end == bytes.size)) return
            checkNotNull(turn.delivery).written.await()
            if (!current(link, turn)) return
            turn.update(end, bytes.size)
        }
        // Only the stamp and transfer ID are needed while waiting for the host's receipt.
        turn.bytes = null
        turn.receipt?.let(::status)
    }

    fun status(message: RemoteDesktopHostToViewerControl.ClipboardImage) {
        val link = path ?: return
        if (!active() || !link.connected) return
        if (message.id == null && message.status == "large") {
            say(Notice.IMAGE_LARGE)
            return
        }
        val turn = item?.takeIf { it.stamp != null && it.offered && it.id == message.id } ?: return
        if (message.status == "large") {
            say(Notice.IMAGE_LARGE)
        } else {
            val tail = turn.tail ?: return
            if (tail.written.isCancelled) return
            if (!tail.written.isCompleted) {
                // An immediate reply may race the return from sendBytes, but never a blocked frame.
                if (tail.submittingTail) turn.receipt = message
                return
            }
            shared(turn.stamp)
            if (message.status == "stored") say(Notice.IMAGE_STORED)
        }
        clear()
    }

    fun cancel() {
        val turn = item ?: return
        clear()
        if (turn.offered) path?.send(ClipFrame(ClipFrame.CANCEL, turn.id))
    }

    private fun clear() {
        val old = item ?: return
        item = null
        old.delivery?.written?.cancel()
        old.bytes = null
        old.timer?.cancel()
        old.work?.cancel()
        if (old.showing) progress(null)
    }
}

/** Check the actual media type and dimensions against the offer before publishing a URI. */
internal fun clipHeader(bytes: ByteArray): ClipImage? {
    val data = ByteBuffer.wrap(bytes)
    if (bytes.size >= 24 && data.getLong(0) == 0x89504e470d0a1a0aUL.toLong() && data.getInt(12) == 0x49484452) {
        return ClipImage("image/png", data.getInt(16), data.getInt(20))
    }
    fun u16(at: Int) = data.getShort(at).toInt() and 0xffff
    if (bytes.size < 4 || u16(0) != 0xffd8) return null
    var at = 2
    while (at + 3 < bytes.size && bytes[at].toInt() == -1) {
        val marker = bytes[at + 1].toInt() and 0xff
        when (marker) {
            0xff -> at++
            1, in 0xd0..0xd8 -> at += 2
            0xd9, 0xda -> return null
            else -> {
                val length = u16(at + 2)
                if (length < 2) return null
                if (marker in 0xc0..0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc) {
                    if (at + 9 > bytes.size) return null
                    return ClipImage("image/jpeg", u16(at + 7), u16(at + 5))
                }
                at += 2 + length
            }
        }
    }
    return null
}
