package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import java.nio.ByteBuffer
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

private const val MAX_COUNTER = 9_007_199_254_740_991L
private const val HEADER_LIMIT = 32 * 1024
private const val FRAME_LIMIT = 192 * 1024
private const val TEXT_LIMIT = 4096
private val requestPattern = Regex("[a-zA-Z0-9_-]{1,128}")
private val identifierPattern = Regex("[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")

private fun JsonObject.identifier(key: String) = str(key)?.takeIf(identifierPattern::matches)

private fun JsonObject.counter(key: String): Long? =
    (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull?.takeIf { it in 1L..MAX_COUNTER }

private fun JsonObject.flag(key: String): Boolean? =
    (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull

fun computerLiveReasonCode(value: String?): String? = when (value) {
    null -> null
    "host_timeout", "no_window", "idle", "frame_timeout", "relay_restricted", "policy",
    "no_rd_node", "signed-out", "account_mismatch", "busy", "account-limit", "update_host",
    "update_viewer", "host_offline", "disabled", "remote_disabled", "approval_pending", "forbidden",
    "screen_recording", "accessibility", "permission_unknown", "minimized", "not_visible", "window_gone",
    "locked", "screen_only", "remote_target", "capture_unsupported", "capture_failed", "frame_too_large",
    "control_busy", "not_controller", "stale_frame", "focus_lost", "input_unsupported" -> value
    else -> "unknown"
}

data class ComputerLiveStatus(
    val requestId: String,
    val viewerId: String?,
    val state: State,
    val reason: String?,
    val retryable: Boolean,
    val actions: Set<String>,
    val rev: Long,
) {
    enum class State(val rawValue: String) {
        WAITING("waiting"),
        READY("ready"),
        STREAMING("streaming"),
        UNAVAILABLE("unavailable"),
        ENDED("ended"),
    }

    val terminal: Boolean get() = state == State.UNAVAILABLE || state == State.ENDED

    override fun toString() = "ComputerLiveStatus($state)"

    companion object {
        fun fromJson(value: JsonElement?): ComputerLiveStatus? {
            val obj = value as? JsonObject ?: return null
            if (obj.str("type") != "computer.live.status") return null
            val requestId = obj.str("requestId")?.takeIf(requestPattern::matches) ?: return null
            val state = State.entries.firstOrNull { it.rawValue == obj.str("state") } ?: return null
            val viewerId = obj.identifier("viewerId")
            if (viewerId == null && ("viewerId" in obj || state != State.UNAVAILABLE && state != State.ENDED)) return null
            val reason = computerLiveReasonCode(obj.str("reason"))
            if ("reason" in obj && reason == null) return null
            val actions = mutableSetOf<String>()
            if ("actions" in obj) {
                val items = obj["actions"] as? JsonArray ?: return null
                for (item in items) {
                    val name = item.strVal() ?: return null
                    if (name != "click" && name != "type") return null
                    actions.add(name)
                }
            }
            return ComputerLiveStatus(
                requestId, viewerId, state, reason, obj.flag("retryable") ?: return null,
                actions, obj.counter("rev") ?: return null,
            )
        }
    }
}

sealed interface ComputerLivePacket

class ComputerLiveFrame(
    val rev: Long,
    val epoch: String,
    val seq: Long,
    val width: Int,
    val height: Int,
    val jpeg: ByteArray,
) : ComputerLivePacket {
    override fun equals(other: Any?): Boolean =
        this === other || other is ComputerLiveFrame && rev == other.rev && epoch == other.epoch &&
            seq == other.seq && width == other.width && height == other.height && jpeg.contentEquals(other.jpeg)

    override fun hashCode(): Int = 31 * seq.hashCode() + jpeg.contentHashCode()

    override fun toString() = "ComputerLiveFrame"
}

data class ComputerLiveResult(
    val id: Long,
    val ok: Boolean,
    val reason: String? = null,
    val controlId: String? = null,
    val rev: Long? = null,
) : ComputerLivePacket {
    override fun toString() = "ComputerLiveResult(ok=$ok)"
}

class ComputerLiveException : Exception("Invalid computer live record")

private fun invalid(): Nothing = throw ComputerLiveException()

private val resultFields = setOf("type", "id", "ok", "reason", "controlId", "rev")

private fun result(obj: JsonObject): ComputerLiveResult {
    if (!resultFields.containsAll(obj.keys)) invalid()
    val id = obj.counter("id") ?: invalid()
    val ok = obj.flag("ok") ?: invalid()
    val rev = obj.counter("rev")
    val reason = computerLiveReasonCode(obj.str("reason"))
    val controlId = obj.identifier("controlId")
    if ("rev" in obj && rev == null) invalid()
    if ("reason" in obj && (ok || reason == null)) invalid()
    if ("controlId" in obj && (!ok || controlId == null || rev == null)) invalid()
    return ComputerLiveResult(id, ok, reason, controlId, rev)
}

private class FrameHeader(obj: JsonObject) {
    private val rev = obj.counter("rev") ?: invalid()
    private val epoch = obj.identifier("epoch") ?: invalid()
    private val seq = obj.counter("seq") ?: invalid()
    private val width = obj.counter("width")?.takeIf { it <= 1280 }?.toInt() ?: invalid()
    private val height = obj.counter("height")?.takeIf { it <= 1280 }?.toInt() ?: invalid()
    val bytes = obj.counter("bytes")?.takeIf { it <= FRAME_LIMIT }?.toInt() ?: invalid()

    init {
        if (obj.size != 8 || obj.str("mime") != "image/jpeg") invalid()
    }

    // Verify SOF dimensions before the platform decoder can allocate a bitmap.
    fun frame(jpeg: ByteArray): ComputerLiveFrame {
        fun byte(i: Int) = jpeg[i].toInt() and 0xff
        fun word(i: Int) = (byte(i) shl 8) or byte(i + 1)
        if (bytes != jpeg.size || bytes < 4 || word(0) != 0xffd8 || word(bytes - 2) != 0xffd9) invalid()
        var at = 2
        while (at + 9 < bytes && byte(at) == 0xff) {
            val marker = byte(at + 1)
            val size = word(at + 2)
            if (size < 2 || at + 2 + size > bytes - 2 || marker == 0xda) invalid()
            if (marker == 0xc0 || marker == 0xc2) {
                if (size < 8 || word(at + 5) != height || word(at + 7) != width) invalid()
                return ComputerLiveFrame(rev, epoch, seq, width, height, jpeg)
            }
            at += 2 + size
        }
        invalid()
    }
}

/** A single data stream. Any invalid record permanently closes this decoder. */
class ComputerLiveDecoder {
    private var buffer = ByteBuffer.allocate(4)
    private var readingLength = true
    private var header: FrameHeader? = null
    private var failed = false

    fun push(chunk: ByteArray): List<ComputerLivePacket> {
        if (failed) invalid()
        val packets = mutableListOf<ComputerLivePacket>()
        var offset = 0
        try {
            while (offset < chunk.size) {
                val count = minOf(buffer.remaining(), chunk.size - offset)
                buffer.put(chunk, offset, count)
                offset += count
                if (buffer.hasRemaining()) break
                if (readingLength) {
                    val size = buffer.getInt(0)
                    if (size !in 1..HEADER_LIMIT) invalid()
                    buffer = ByteBuffer.allocate(size)
                    readingLength = false
                    continue
                }
                val frame = header
                if (frame != null) {
                    packets.add(frame.frame(buffer.array()))
                    header = null
                } else {
                    val text = buffer.array().decodeToString(throwOnInvalidSequence = true)
                    val json = Json.parseToJsonElement(text) as? JsonObject ?: invalid()
                    when (json.str("type")) {
                        "frame" -> {
                            val next = FrameHeader(json)
                            header = next
                            buffer = ByteBuffer.allocate(next.bytes)
                            continue
                        }
                        "result" -> packets.add(result(json))
                        else -> invalid()
                    }
                }
                buffer = ByteBuffer.allocate(4)
                readingLength = true
            }
        } catch (_: Exception) {
            // Parser exceptions can quote the incoming record.
            failed = true
            buffer = ByteBuffer.allocate(0)
            header = null
            invalid()
        }
        return packets
    }
}

private fun encodeCommand(command: JsonObject): ByteArray? {
    val json = command.toString().encodeToByteArray()
    if (json.size > HEADER_LIMIT) return null
    return ByteBuffer.allocate(4 + json.size).putInt(json.size).put(json).array()
}

/** One window page, across subscriptions. A declined route must skip even a saved grant. */
fun windowNodeApproval(approve: suspend (String) -> Boolean): () -> (suspend (String) -> Boolean)? {
    var declined = false
    val ask: suspend (String) -> Boolean = { name ->
        val accepted = approve(name)
        currentCoroutineContext().ensureActive() // A stopped subscription no longer owns the prompt.
        if (!accepted) declined = true
        accepted
    }
    return { ask.takeUnless { declined } }
}

/**
 * One subscription and one dedicated stream. Serialize calls and discard the
 * viewer on a failed write or disconnect. Input is never queued for replay.
 */
class ComputerLiveViewer(val requestId: String) {
    private class Intent(val id: Long, val takeOver: Boolean, val rev: Long, val epoch: String, val seq: Long)
    private class Grant(val id: String, val rev: Long, val epoch: String)

    var status: ComputerLiveStatus? = null
        private set
    var frame: ComputerLiveFrame? = null
        private set
    private var ahead: ComputerLiveFrame? = null
    private var intent: Intent? = null
    private var grant: Grant? = null
    private var lastId = 0L
    private var lastSeq = 0L
    private var acknowledged = 0L
    private var staleThrough = 0L
    private var refusal: String? = null

    val reason: String? get() = refusal ?: status?.reason
    val pending: Boolean get() = intent != null
    val pendingId: Long? get() = intent?.id
    val hasControl: Boolean get() = grant != null
    val controlling: Boolean
        get() {
            val owner = grant ?: return false
            val shown = frame ?: return false
            return owner.rev == shown.rev && owner.epoch == shown.epoch && acknowledged == shown.seq
        }

    private val ready: Boolean
        get() {
            val current = status ?: return false
            val shown = frame ?: return false
            return current.state == ComputerLiveStatus.State.STREAMING && current.reason == null &&
                current.actions.isNotEmpty() && shown.rev == current.rev && !pending &&
                shown.seq == acknowledged && shown.seq > staleThrough
        }

    val canTakeOver: Boolean get() = ready && !hasControl
    val canClick: Boolean get() = ready && controlling && status?.actions?.contains("click") == true
    val canType: Boolean get() = ready && controlling && status?.actions?.contains("type") == true

    fun receive(next: ComputerLiveStatus): Boolean {
        if (next.requestId != requestId) return false
        val previous = status
        if (previous != null) {
            if (previous.terminal || next.viewerId != previous.viewerId || next.rev < previous.rev) return false
            // Same-revision renewals cannot change permissions or the target.
            if (next.rev == previous.rev) return next == previous
        }
        status = next
        frame = null
        refusal = null
        if (next.state != ComputerLiveStatus.State.STREAMING || next.actions.isEmpty() || next.reason != null) {
            intent = null
            grant = null
        } else {
            grant = grant?.takeIf { it.rev >= next.rev }
            // The control connection may announce takeover before its result arrives.
            intent = intent?.takeIf { it.takeOver && next.rev == it.rev + 1 }
        }
        if (next.terminal) ahead = null
        val buffered = ahead
        if (buffered != null && buffered.rev <= next.rev) {
            ahead = null
            if (buffered.rev == next.rev && next.state == ComputerLiveStatus.State.STREAMING) present(buffered)
        }
        return true
    }

    fun receive(packet: ComputerLivePacket): Boolean {
        if (status?.terminal == true) return false
        return when (packet) {
            is ComputerLiveResult -> complete(packet)
            is ComputerLiveFrame -> receiveFrame(packet)
        }
    }

    private fun receiveFrame(next: ComputerLiveFrame): Boolean {
        val revision = status?.rev ?: 0L
        // An early image occupies the same slot as one being decoded or awaiting display.
        // A newer revision can invalidate the slot before its status arrives on the control lane.
        if (next.seq <= lastSeq || next.rev < revision || next.rev <= (ahead?.rev ?: 0L) ||
            next.rev < (grant?.rev ?: 0L)
        ) return false
        if (next.rev == revision) {
            if (status?.state != ComputerLiveStatus.State.STREAMING) return false
            val previous = frame
            if (previous != null && (previous.seq != acknowledged || previous.epoch != next.epoch)) return false
            present(next)
        } else {
            // A future frame invalidates the old one but waits for matching status.
            frame = null
            ahead = next
            grant = grant?.takeIf { it.rev >= next.rev }
        }
        lastSeq = next.seq
        return true
    }

    private fun present(next: ComputerLiveFrame) {
        if (grant?.epoch != next.epoch) grant = null
        if (intent?.epoch != next.epoch) intent = null
        frame = next
    }

    private fun complete(result: ComputerLiveResult): Boolean {
        val sent = intent?.takeIf { it.id == result.id } ?: return false
        intent = null
        if (!result.ok) {
            refusal = result.reason ?: "unknown"
            when (refusal) {
                "stale_frame" -> staleThrough = maxOf(staleThrough, sent.seq)
                "focus_lost", "input_unsupported" -> Unit
                else -> grant = null
            }
            return true
        }
        staleThrough = maxOf(staleThrough, sent.seq)
        if (sent.takeOver) {
            val rev = result.rev
            val controlId = result.controlId
            if (controlId == null || rev == null || rev != sent.rev + 1 ||
                rev < (status?.rev ?: 0L) || rev < (ahead?.rev ?: 0L) ||
                (frame != null && frame?.epoch != sent.epoch) || (ahead != null && ahead?.epoch != sent.epoch)
            ) {
                refusal = "stale_frame"
                return true
            }
            grant = Grant(controlId, rev, sent.epoch)
            if (frame?.rev != rev) frame = null
        }
        return true
    }

    /** Acknowledge only after the platform decoder succeeded and this frame was displayed. */
    fun ack(shown: ComputerLiveFrame): ByteArray? {
        if (shown != frame || shown.seq <= acknowledged) return null
        val data = encodeCommand(jsonObj("type" to "ack", "epoch" to shown.epoch, "seq" to shown.seq)) ?: return null
        acknowledged = shown.seq
        if (refusal == "stale_frame" && shown.seq > staleThrough) refusal = null
        return data
    }

    fun refresh(): ByteArray? {
        if (status?.state != ComputerLiveStatus.State.STREAMING || pending) return null
        staleThrough = lastSeq
        return encodeCommand(jsonObj("type" to "refresh"))
    }

    fun takeOver(): ByteArray? = if (canTakeOver) send("takeOver") else null

    fun click(u: Double, v: Double): ByteArray? {
        if (!canClick || !(u >= 0 && u < 1 && v >= 0 && v < 1)) return null
        return send("click", "u" to u, "v" to v)
    }

    fun type(text: String): ByteArray? {
        if (!canType || text.isEmpty() || text.length > TEXT_LIMIT || !Charsets.UTF_8.newEncoder().canEncode(text) ||
            text.encodeToByteArray().size > TEXT_LIMIT
        ) return null
        return send("type", "text" to text)
    }

    private fun send(kind: String, vararg fields: Pair<String, Any>): ByteArray? {
        val shown = frame ?: return null
        if (lastId >= MAX_COUNTER) return null
        val takeOver = kind == "takeOver"
        val controlId = if (takeOver) null else (grant?.id ?: return null)
        val command = jsonObj(
            "type" to kind, "epoch" to shown.epoch, "seq" to shown.seq, "id" to lastId + 1,
            "controlId" to controlId, *fields,
        )
        val data = encodeCommand(command) ?: return null
        lastId++
        intent = Intent(lastId, takeOver, shown.rev, shown.epoch, shown.seq)
        refusal = null
        return data
    }

    fun revoke() {
        intent = null
        grant = null
        frame = null
        ahead = null
        staleThrough = lastSeq
        refusal = null
    }
}
