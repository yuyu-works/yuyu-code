package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val barriers = setOf(
    "clipboard", "clipboard.target", "clipboard.cancel", "input.releaseAll",
    "session.setMode", "session.takeOver", "session.selectDisplay", "video.pause",
)
private val retryAt = longArrayOf(20, 50, 100)

// Keep the sequence on the reliable stream across media retries. The first
// numbered write fences any unnumbered inputs still in flight.
internal class MediaInputs(private val send: (ByteArray) -> Unit) {
    private data class Entry(val at: Long, val move: Boolean, val item: JsonObject)
    private val recent = ArrayDeque<Entry>()
    private val buttons = mutableSetOf<String>()
    private var active = false
    private var number: Long? = null
    private var after = 0L
    private var payload: ByteArray? = null
    private var sentAt = 0L
    private var retry = 0
    val due: Long get() = if (payload == null) Long.MAX_VALUE else sentAt + retryAt[retry]

    fun open(value: Boolean) {
        active = value
        if (value && number == null) number = 0
        if (!value) payload = null
    }

    // The single control writer previews one number at a time. A withdrawn
    // frame never advances the sequence or sends a side copy.
    fun prepare(message: JsonObject): JsonObject {
        val n = number ?: return message
        val type = message.str("type")
        if (type != "input" && type !in barriers) return message
        return JsonObject(message + ("n" to JsonPrimitive(n + 1)))
    }

    fun written(message: JsonObject, now: Long) {
        val type = message.str("type")
        if (type != "input" && type !in barriers) return
        val event = if (type == "input") message.obj("event") else null
        val kind = event.str("kind")
        if (type == "input.releaseAll") buttons.clear()
        if (kind == "mouseButton") event.str("button")?.let {
            when (event.str("action")) {
                "down" -> buttons.add(it)
                "up" -> buttons.remove(it)
                else -> Unit
            }
        }
        val n = message.long("n") ?: return
        number = n
        val previous = after
        val move = kind == "mouseMove"
        if (n == 1L || !move) after = n
        if (event != null && n > 1 && active) {
            recent.removeAll { now - it.at >= 100 || move && buttons.isEmpty() && it.move }
            recent.addLast(Entry(now, move, buildJsonObject {
                put("n", n)
                put("after", previous)
                put("event", event)
            }))
            if (recent.size > 8) recent.removeFirst()
            payload = null
            while (recent.isNotEmpty()) {
                val bytes = JsonArray(recent.map { it.item }).toString().encodeToByteArray()
                if (bytes.size <= 1000) {
                    sentAt = now
                    retry = 0
                    payload = bytes
                    send(bytes)
                    break
                }
                recent.removeFirst()
            }
        }
    }

    fun repeat(now: Long) {
        val bytes = payload ?: return
        if (now < due) return
        send(bytes)
        if (++retry == retryAt.size) payload = null
    }
}

internal class MediaCursor {
    private var latest = 0L
    private val images = linkedSetOf<String>()
    fun image(id: String) {
        images.add(id)
        if (images.size > 64) images.remove(images.first())
    }

    fun reliable(state: JsonObject): Boolean {
        if ("n" !in state) return latest == 0L
        val n = state.long("n") ?: return false
        if ((state["n"] as? JsonPrimitive)?.isString != false || n <= latest || n > 9007199254740991L) return false
        latest = n
        return true
    }

    fun copy(bytes: ByteArray): JsonObject? {
        if (bytes.size > 1000) return null
        val state = runCatching {
            Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true))
        }.getOrNull() as? JsonObject ?: return null
        if (state.str("type") != "cursor.state" || "n" !in state ||
            state.str("x") != null || state.str("y") != null || state.str("visible") != null ||
            state.double("x")?.isFinite() != true || state.double("y")?.isFinite() != true ||
            state.bool("visible") == null || state.str("shape") !in shapes ||
            "image" in state && state.str("image") !in images) return null
        return state.takeIf(::reliable)
    }

    companion object {
        private val shapes = setOf("arrow","ibeam","pointingHand","crosshair","resizeHorizontal","resizeVertical")
    }
}
