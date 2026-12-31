package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.ALT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.CTRL
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import kotlin.random.Random
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val modifierCodes = mapOf(CTRL to "ControlLeft", ALT to "AltLeft", SHIFT to "ShiftLeft", META to "MetaLeft")
private val common = mapOf(
    "ArrowUp" to "↑", "ArrowDown" to "↓", "ArrowLeft" to "←", "ArrowRight" to "→",
    "Backquote" to "`", "Minus" to "-", "Equal" to "=", "BracketLeft" to "[", "BracketRight" to "]",
    "Backslash" to "\\", "Semicolon" to ";", "Quote" to "'", "Comma" to ",", "Period" to ".", "Slash" to "/",
)
private val special = mapOf(
    "Tab" to ("⇥" to "Tab"), "Escape" to ("⎋" to "Esc"), "Enter" to ("↩" to "Enter"),
    "Backspace" to ("⌫" to "Backspace"), "Delete" to ("⌦" to "Del"),
)
private val otherCode = Regex(
    "Space|Home|End|PageUp|PageDown|Insert|CapsLock|PrintScreen|ScrollLock|Pause|" +
        "Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)",
)

fun RemoteDesktopModifier.shortcutSymbol(mac: Boolean): String = when (this) {
    CTRL -> if (mac) "⌃" else "Ctrl"
    ALT -> if (mac) "⌥" else "Alt"
    SHIFT -> if (mac) "⇧" else "Shift"
    META -> if (mac) "⌘" else "Win"
}

data class RemoteShortcutKey(val code: String, val modifiers: List<RemoteDesktopModifier> = emptyList()) {
    internal fun valid(): Boolean =
        (code in common || code in special || otherCode.matches(code)) &&
            modifiers.size <= 4 && modifiers.distinct().size == modifiers.size

    internal fun toJson() = buildJsonObject {
        put("code", code)
        put("modifiers", JsonArray(modifiers.map { JsonPrimitive(it.rawValue) }))
    }

    fun symbol(mac: Boolean, space: String): String {
        val face = if (code == "Space") space else special[code]?.let { if (mac) it.first else it.second }
            ?: common[code] ?: code.removePrefix("Key").removePrefix("Digit")
        return (modifiers.map { it.shortcutSymbol(mac) } + face).joinToString(if (mac) "" else "+")
    }

    /** Report the held set after each transition, releasing the last modifier first. */
    fun events(): List<RemoteDesktopInputEvent.Key> = buildList {
        val held = mutableListOf<RemoteDesktopModifier>()
        fun emit(key: String, action: RemoteDesktopKeyAction) {
            add(RemoteDesktopInputEvent.Key(key, action, held.toList()))
        }
        for (modifier in modifiers) {
            held.add(modifier)
            emit(modifierCodes.getValue(modifier), RemoteDesktopKeyAction.DOWN)
        }
        emit(code, RemoteDesktopKeyAction.DOWN)
        emit(code, RemoteDesktopKeyAction.UP)
        while (held.isNotEmpty()) emit(modifierCodes.getValue(held.removeAt(held.lastIndex)), RemoteDesktopKeyAction.UP)
    }
}

private fun key(code: String, vararg held: RemoteDesktopModifier) = RemoteShortcutKey(code, held.toList())
private fun primary(code: String) = key(code, META) to key(code, CTRL)
private val bindings = mapOf(
    "copy" to primary("KeyC"),
    "paste" to primary("KeyV"),
    "undo" to primary("KeyZ"),
    "switchApp" to (key("Tab", META) to key("Tab", ALT)),
    "screenshot" to (key("Digit4", SHIFT, META) to key("KeyS", META, SHIFT)),
    "selectAll" to primary("KeyA"),
    "save" to primary("KeyS"),
    "closeWindow" to (key("KeyW", META) to key("F4", ALT)),
    "newTab" to primary("KeyT"),
    "search" to (key("Space", META) to key("KeyS", META)),
    "inputSource" to (key("Space", CTRL) to key("Space", META)),
    "forceQuit" to (key("Escape", ALT, META) to key("Escape", CTRL, SHIFT)),
)

private val customId = Regex("u-[a-z0-9]{8}")
private fun JsonElement?.stringOrNull() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** Presets carry only their ID. A custom key belongs to one platform list. */
@ConsistentCopyVisibility
data class RemoteShortcut private constructor(val id: String, val name: String?, val key: RemoteShortcutKey?) {
    fun resolve(mac: Boolean) = key ?: bindings.getValue(id).let { if (mac) it.first else it.second }

    companion object {
        const val LIMIT = 24
        const val NAME_LIMIT = 16
        val presets = bindings.keys.map { RemoteShortcut(it, null, null) }
        val defaults = presets.take(5)

        fun validName(name: String): Boolean =
            name.codePointCount(0, name.length) <= NAME_LIMIT && name.none { it.isISOControl() }

        fun custom(key: RemoteShortcutKey, name: String): RemoteShortcut {
            val label = name.trim()
            require(key.valid() && validName(label))
            val id = "u-" + List(8) { Random.nextInt(36).toString(36) }.joinToString("")
            return RemoteShortcut(id, label.ifEmpty { null }, key)
        }

        fun encode(items: List<RemoteShortcut>) = JsonArray(items.map { item ->
            buildJsonObject {
                put("id", item.id)
                item.name?.let { put("name", it) }
                item.key?.let { put("key", it.toJson()) }
            }
        })

        /** Missing lists use the defaults. An empty list is an explicit choice. */
        fun read(raw: JsonElement?): List<RemoteShortcut> {
            if (raw !is JsonArray) return defaults
            return raw.asSequence().mapNotNull { readItem(it as? JsonObject ?: return@mapNotNull null) }
                .distinctBy { it.id }.take(LIMIT).toList()
        }

        private fun readItem(raw: JsonObject): RemoteShortcut? {
            val id = raw["id"].stringOrNull() ?: return null
            if (id in bindings) {
                if ("key" in raw || "name" in raw) return null
                return presets.first { it.id == id }
            }
            if (!customId.matches(id)) return null
            val key = raw["key"] as? JsonObject ?: return null
            val code = key["code"].stringOrNull() ?: return null
            val held = key["modifiers"] as? JsonArray ?: return null
            if (held.size > 4) return null
            val combo = RemoteShortcutKey(code, held.map { RemoteDesktopModifier.fromRaw(it.stringOrNull()) ?: return null })
            if (!combo.valid()) return null
            val label = if ("name" in raw) {
                raw["name"].stringOrNull()?.trim { it.isWhitespace() || it == '\uFEFF' } ?: return null
            } else ""
            if (!validName(label)) return null
            return RemoteShortcut(id, label.ifEmpty { null }, combo)
        }
    }
}
