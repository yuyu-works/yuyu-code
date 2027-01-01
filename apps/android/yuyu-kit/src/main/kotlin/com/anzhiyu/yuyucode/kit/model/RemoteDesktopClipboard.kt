package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.remote.MuxStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.str

/** The longest text that is carried over, in UTF-16 units. */
const val REMOTE_DESKTOP_CLIPBOARD_CHARS = 1_000_000

/** Of one part. Escaped in JSON, a unit takes up to six bytes of a message's 64 KiB. */
private const val PART_CHARS = 10_000

/**
 * Maximum parts a valid clipboard transfer can take. Because [piecesOf] stops one UTF-16 unit
 * early when avoiding splitting a surrogate pair, each non-final part holds at least
 * `PART_CHARS - 1` units, so a max-length text uses at most 101 parts.
 */
const val REMOTE_DESKTOP_CLIPBOARD_MAX_PARTS =
    (REMOTE_DESKTOP_CLIPBOARD_CHARS + PART_CHARS - 2) / (PART_CHARS - 1)

/** Of one `text` input event, which takes 4 KiB: a unit is at most three bytes of UTF-8. */
private const val TYPED_CHARS = 1_300

/** A part of a text that goes from one clipboard to the other, over `rd/control`. */
data class RemoteDesktopClipboardPart(
    /** Which text it is a part of. The sender counts them up. */
    val id: Long,
    val part: Int,
    val parts: Int,
    val text: String,
    /** The user pasted here: the computer is to paste the text as well. */
    val paste: Boolean = false,
) {
    // Local only. A queued text must still belong to the same sharing interval at handoff.
    internal var delivery: MuxStream.Frame? = null

    fun toJson(): JsonObject = buildJsonObject {
        put("type", "clipboard")
        put("id", id)
        put("part", part)
        put("parts", parts)
        put("text", text)
        if (paste) put("paste", true)
    }

    companion object {
        fun fromJson(obj: JsonObject): RemoteDesktopClipboardPart? {
            val id = obj.long("id")?.takeIf { it >= 0 } ?: return null
            val parts = obj.int("parts")?.takeIf { it in 1..REMOTE_DESKTOP_CLIPBOARD_MAX_PARTS } ?: return null
            val part = obj.int("part")?.takeIf { it in 0 until parts } ?: return null
            val text = obj.str("text")?.takeIf { it.length in 1..PART_CHARS } ?: return null
            return RemoteDesktopClipboardPart(id, part, parts, text, obj.bool("paste") == true)
        }

        fun of(id: Long, text: String, paste: Boolean): List<RemoteDesktopClipboardPart> {
            val pieces = piecesOf(text, PART_CHARS)
            return pieces.mapIndexed { part, piece ->
                RemoteDesktopClipboardPart(id, part, pieces.size, piece, paste)
            }
        }
    }
}

/** Cuts text to pieces of [size] units at most, never inside a surrogate pair. */
private fun piecesOf(text: String, size: Int): List<String> = buildList {
    var at = 0
    while (at < text.length) {
        var end = minOf(at + size, text.length)
        if (end < text.length && text[end - 1].isHighSurrogate()) end -= 1
        add(text.substring(at, end))
        at = end
    }
}

/** This phone's clipboard. */
interface RemoteDesktopPhoneClipboard {
    /** Changes with every new thing copied; null without text or an image. No access to the content. */
    val stamp: Long?

    /** Raw metadata for all types, including private copies. A null timestamp means an empty board. */
    data class Revision(val timestamp: Long?)

    /** Null when access cannot be confirmed. Never read the content to determine a revision. */
    val revision: Revision? get() = null

    /** A text-only host should not cause a system clipboard read for an image. */
    fun read(images: Boolean, physical: Boolean): Held?

    /** False when it does not take the text. */
    fun write(text: String): Boolean

    /** Check [current] immediately before publishing. Report the stamp in the same callback, before cleanup. */
    suspend fun writeImage(
        image: ClipImage,
        bytes: ByteArray,
        current: () -> Boolean,
        published: (Long?) -> Unit,
    ): Boolean = false

    /** The image is opened only for a user paste, after checking text, sensitivity and the viewer. */
    data class Held(val stamp: Long, val text: String, val sensitive: Boolean, val image: (suspend () -> ByteArray?)? = null)
}

/**
 * Shares the clipboard with the computer this phone controls. The phone's is read only when
 * the user pastes, since the system tells them about it each time.
 */
class RemoteDesktopClipboardShare(
    private val phone: RemoteDesktopPhoneClipboard,
    private val send: (RemoteDesktopClipboardPart) -> Unit,
    private val input: (RemoteDesktopInputEvent) -> Unit,
    private val say: (Notice) -> Unit,
    scope: CoroutineScope? = null,
    private val active: () -> Boolean = { true },
    progress: (Int?) -> Unit = {},
    private val macHost: () -> Boolean = { false },
    private val focused: () -> Boolean = { true },
) {
    /** [NOT_TAKEN] is a text the phone refused, [DROPPED] one it took and did not keep. */
    enum class Notice { TOO_LONG, NOT_TAKEN, DROPPED, IMAGE_LARGE, IMAGE_STORED, IMAGE_FAILED }

    private val owner = scope?.coroutineContext?.minusKey(Job)
    private var interval = 0L
    private var focus = 0L
    private var pendingText: MuxStream.Frame? = null

    private val images = scope?.let {
        RemoteDesktopClipTransfer(
            it, phone, { !screenLocked && active() }, say, progress, missed = { stamp -> older = stamp },
        ) { stamp ->
            clearComing()
            both = stamp
            sameText = null
        }
    }

    // A failed stream does not undo this viewer's negotiation.
    private var imagesNegotiated = false
    val canPasteImages get() = imagesNegotiated && !screenLocked

    fun attach(path: RemoteDesktopClipPath?) {
        imagesNegotiated = path != null
        images?.attach(path)
    }
    fun imageStatus(message: RemoteDesktopHostToViewerControl.ClipboardImage) { images?.status(message) }
    fun noteInput(event: RemoteDesktopInputEvent) {
        images?.noteInput(event)
        if (!canPasteImages || event !is RemoteDesktopInputEvent.Key || event.action == RemoteDesktopKeyAction.UP) return
        when (event.code) {
            // Includes a synchronous fallback (no clipboard access) and a late unreadable URI.
            "KeyV" -> if (event.action == RemoteDesktopKeyAction.PRESS &&
                (RemoteDesktopModifier.CTRL in event.modifiers || RemoteDesktopModifier.META in event.modifiers)
            ) event.pasteDelivery = delivery()
            "KeyC", "KeyX" -> {
                val mac = macHost()
                val primary = if (mac) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL
                val other = if (mac) RemoteDesktopModifier.CTRL else RemoteDesktopModifier.META
                if (primary in event.modifiers && other !in event.modifiers) outdated = phone.stamp
            }
        }
    }

    fun loseFocus() {
        focus++
        forgetPendingText()
        cancelImagePaste()
        clearComing()
    }

    /** A pending click changes where an image would land. Earlier text and keys still precede it. */
    fun cancelImagePaste() { images?.loseFocus() }

    fun cancelImage() { images?.cancel() }

    /** False while the last text pasted from here has not left whole, and when it never will. */
    private fun textSent(): Boolean = pendingText?.written?.let { it.isCompleted && !it.isCancelled } ?: true

    private fun forgetPendingText() {
        if (!textSent()) {
            both = null
            sameText = null
        }
        pendingText = null
    }

    fun interrupt() {
        interval++
        forgetPendingText()
        cancelImage()
        clearComing()
    }

    private var nextId = 0L
    private var screenLocked = false

    /** The [RemoteDesktopPhoneClipboard.stamp] of the image that the computer's clipboard has too. */
    private var both: Long? = null

    /** The same of a text. Apart from [both], since a copy can hold an image and a text. */
    private var sameText: Long? = null

    /**
     * What a hardware keyboard leaves to the computer: what was here when it was last told to copy
     * or cut, a text that came from there, or what [reset] kept.
     */
    private var outdated: Long? = null

    /**
     * What was here when a copy from there could not be put here. The computer's own stays newer until
     * something else is copied here, whatever happens to the connection in between.
     */
    private var older: Long? = null

    private var comingId = -1L
    private var comingParts = 0
    private var comingChars = 0
    private var comingRevision: RemoteDesktopPhoneClipboard.Revision? = null
    private var comingStamp: Long? = null
    private val coming = mutableListOf<String>()

    internal val bufferedPartCount: Int get() = coming.size
    internal val bufferedCharCount: Int get() = comingChars

    private fun clearComing() {
        coming.clear()
        comingId = -1L
        comingParts = 0
        comingChars = 0
        comingRevision = null
        comingStamp = null
    }

    /**
     * A new connection, whose computer may hold something else by now. What it surely had, or had made
     * the older one, is still nothing new here, so a hardware keyboard keeps to the computer's own copy.
     * A text sent from here is not sure: what the transport took can be lost with the connection.
     * One drop can reset more than once.
     */
    fun reset() {
        val known = listOfNotNull(both, outdated).maxOrNull()
        attach(null)
        screenLocked = false
        forgetCopies()
        outdated = known
    }

    /** A lock interrupts both directions, even if another notice replaces it on screen. */
    fun notice(code: String) {
        when (code) {
            "screen_locked" -> {
                screenLocked = true
                forgetCopies()
            }
            "screen_unlocked" -> screenLocked = false
        }
    }

    /** Also for lost control: whoever has it next may copy something else there. */
    fun forgetCopies() {
        both = null
        sameText = null
        outdated = null
        interrupt()
    }

    private fun delivery(): MuxStream.Frame? {
        val context = owner ?: return null
        val started = interval
        val target = focus
        // Finish a control message already started. Dropping its tail would break framing.
        var writing = false
        return MuxStream.Frame {
            writing || withContext(context) {
                (started == interval && target == focus && active()).also { writing = it }
            }
        }
    }

    /** The user pasted. Gives false when the computer is to paste what it has itself. */
    fun paste(physical: Boolean = false, onUnavailable: () -> Unit = {}): Boolean {
        if (!active()) return false
        val started = interval
        val target = focus
        // A gesture grants access to this snapshot now. Only an image can join a pending transfer.
        val held = phone.read(canPasteImages, physical)
        if (started != interval || !active()) return true
        val here = target == focus
        if (held == null || physical && held.sensitive) return !here
        val stamp = held.stamp
        // A lock screen still takes what is here, since it is typed and replaces nothing there.
        if (!screenLocked && stamp == older || physical && stamp == outdated) return !here
        if (held.text.isEmpty()) {
            if (held.sensitive || !canPasteImages || stamp == both) return !here
            val load = held.image ?: return !here
            if (images?.pending(stamp) == true) return true
            if (images?.paste(stamp, load, onUnavailable, allowPaste = here) != true) say(Notice.IMAGE_FAILED)
            return true
        }
        if (!here) return true
        // The computer's own copy may have a format, or be something newer that never came here.
        if (stamp == sameText && !held.sensitive && textSent()) return false
        cancelImage()
        if (held.text.length > REMOTE_DESKTOP_CLIPBOARD_CHARS) {
            say(Notice.TOO_LONG)
        } else if (screenLocked || held.sensitive) {
            for (piece in piecesOf(held.text, TYPED_CHARS)) {
                input(RemoteDesktopInputEvent.Text(piece).also { it.pasteDelivery = delivery() })
            }
        } else {
            both = null
            sameText = stamp
            for (part in RemoteDesktopClipboardPart.of(nextId++, held.text, paste = true)) {
                part.delivery = delivery()
                pendingText = part.delivery
                send(part)
            }
        }
        return true
    }

    /** A part came of what was copied there. They come in order, and a new text ends one that is not complete. */
    fun receive(part: RemoteDesktopClipboardPart) {
        if (screenLocked || !active() || !focused()) return
        if (part.part == 0) {
            clearComing()
            if (part.parts !in 1..REMOTE_DESKTOP_CLIPBOARD_MAX_PARTS) return
            if (part.text.isEmpty() || part.text.length > PART_CHARS) return
            val revision = phone.revision
            val stamp = phone.stamp
            cancelImage()
            comingId = part.id
            comingParts = part.parts
            comingRevision = revision
            comingStamp = stamp
        }
        if (part.id != comingId) return
        if (part.parts != comingParts ||
            part.part != coming.size ||
            part.text.isEmpty() ||
            part.text.length > PART_CHARS ||
            part.text.length > REMOTE_DESKTOP_CLIPBOARD_CHARS - comingChars
        ) {
            clearComing()
            return
        }
        coming += part.text
        comingChars += part.text.length
        if (coming.size < comingParts) return
        val beforeRevision = comingRevision
        val beforeStamp = comingStamp
        val text = coming.joinToString("")
        clearComing()
        // Drop the incoming text if the phone copied something newer (or lost clipboard access) in the meantime.
        if (beforeRevision != null) {
            if (phone.revision != beforeRevision) return
        } else if (phone.revision != null || phone.stamp != beforeStamp) {
            return
        }
        val before = phone.stamp
        val taken = phone.write(text)
        val stamp = phone.stamp
        // Some systems drop a write without a word. A stamp that cannot be read, as without focus, tells nothing.
        if (taken && (stamp == null || stamp != before)) {
            both = null
            sameText = stamp
            // A text still on its way there would replace this one.
            forgetPendingText()
            sameText?.let { outdated = it }
        } else {
            stamp?.let { older = it }
            say(if (taken) Notice.DROPPED else Notice.NOT_TAKEN)
        }
    }
}
