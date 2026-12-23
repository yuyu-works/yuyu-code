package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.Window
import android.view.inputmethod.InputMethodManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import com.anzhiyu.yuyucode.android.ui.terminal.TERMINAL_BACKSPACE
import com.anzhiyu.yuyucode.android.ui.terminal.TERMINAL_ENTER
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import java.util.Locale

/**
 * The keys in the row above the keyboard, and the word that the keyboard may be in the middle of.
 *
 * For Chinese and the like an input method collects letters first, which the computer does not have
 * yet. Backspace, Return and Escape are for those then, as on the keyboard itself: Backspace takes
 * one off, Return types them as they are and Escape drops them. An input method need not tell the
 * app that it holds any. So it gets these keys first, the way it gets those of an external
 * keyboard, and the computer gets the ones that it had no letters for.
 */
internal class RemoteDesktopTyping(
    /** Whether the input method is for a language that it collects letters for. */
    private val collects: () -> Boolean,
    /** Hands the input method a key. The action runs only if it leaves the key alone. */
    private val offer: (keyCode: Int, leftAlone: () -> Unit) -> Unit,
    private val later: (ms: Long, action: () -> Unit) -> Unit,
    /** Empties the field and has the input method start over. */
    private val startOver: () -> Unit,
    private val onText: (String) -> Unit,
    private val onKey: (String, List<RemoteDesktopModifier>) -> Unit,
    private val now: () -> Long = SystemClock::uptimeMillis,
) {
    /** The letters that the app does see. */
    var letters by mutableStateOf("")

    private var handed: Handed? = null

    fun press(code: String, modifiers: List<RemoteDesktopModifier>) {
        val send = { onKey(code, modifiers) }
        when (if (collects()) code else null) {
            "Backspace" -> {
                val key = Handed(TERMINAL_BACKSPACE, onText, send).also { handed = it }
                // The field would send what remains of the letters if it got this one.
                offer(KeyEvent.KEYCODE_DEL) { if (letters.isEmpty()) key.unused() else drop() }
            }
            "Enter" -> handReturn(onText, send)
            // Escape itself would close some keyboards.
            "Escape" -> if (letters.isEmpty()) handReturn({}, send) else drop()
            else -> send()
        }
    }

    /** Takes [text] from the input method. */
    fun type(text: String) {
        val key = handed?.takeIf { now() < it.until }
        when {
            key == null -> onText(text)
            // Some press the key themselves rather than leave it alone.
            text == key.own -> key.unused()
            else -> key.used(text)
        }
    }

    /** Return has an input method hand over its letters, to [onLetters]. If it has none, [send] is left. */
    private fun handReturn(onLetters: (String) -> Unit, send: () -> Unit) {
        val key = Handed(TERMINAL_ENTER, onLetters, send).also { handed = it }
        offer(KeyEvent.KEYCODE_ENTER) {
            // Some leave the key alone with letters too, and those may still be on their way.
            later(TOGETHER_MS) { if (letters.isEmpty()) key.unused() else key.used(drop()) }
        }
    }

    private fun drop(): String = letters.also {
        letters = ""
        startOver()
    }

    /** A key that the input method has been handed. It is sent once at most, and not if it was of use. */
    private inner class Handed(
        /** What arrives when the input method presses the key itself. */
        val own: String,
        private val onLetters: (String) -> Unit,
        private var send: () -> Unit,
    ) {
        var until = now() + ANSWER_MS

        fun unused() {
            if (handed === this) handed = null
            send()
            send = {}
        }

        fun used(text: String) {
            send = {}
            until = now() + TOGETHER_MS
            onLetters(text)
        }
    }

    private companion object {
        /** Text that comes later than this has nothing to do with the key. */
        const val ANSWER_MS = 500L

        /** How far apart two answers to one key may be. */
        const val TOGETHER_MS = 30L
    }
}

/** A key on its way through the input method. It gets back to the app if that leaves it alone. */
private class OfferedKey(action: Int, keyCode: Int, time: Long, val leftAlone: () -> Unit) : KeyEvent(
    time, time, action, keyCode, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0,
    KeyEvent.FLAG_SOFT_KEYBOARD or KeyEvent.FLAG_KEEP_TOUCH_MODE, InputDevice.SOURCE_KEYBOARD,
)

internal fun Window.offerToInputMethod(keyCode: Int, leftAlone: () -> Unit) {
    val current = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD).orEmpty()
    // Fcitx would take a Return for that of an external keyboard and put its own away.
    if (keyCode == KeyEvent.KEYCODE_ENTER && current.startsWith("org.fcitx.")) return leftAlone()
    val time = SystemClock.uptimeMillis()
    for (action in intArrayOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
        injectInputEvent(OfferedKey(action, keyCode, time, leftAlone))
    }
}

/** For the field that has the focus: takes the keys that the input method left alone. */
internal fun Modifier.takeOfferedKeys(): Modifier = onPreviewKeyEvent { event ->
    val key = event.nativeKeyEvent as? OfferedKey ?: return@onPreviewKeyEvent false
    if (key.action == KeyEvent.ACTION_DOWN) key.leftAlone()
    true
}

/** Whether the input method in use is for a language that it collects letters for. */
@Suppress("DEPRECATION")
internal fun Context.inputMethodCollectsLetters(): Boolean {
    val subtype = getSystemService(InputMethodManager::class.java).currentInputMethodSubtype
    return collectsLetters(subtype?.languageTag.orEmpty().ifEmpty { subtype?.locale.orEmpty() })
}

/** Whether a word is put together from letters first in the language of [tag], or it says none. */
internal fun collectsLetters(tag: String): Boolean =
    Locale.forLanguageTag(tag.replace('_', '-')).language in setOf("", "zh", "yue", "ja")
