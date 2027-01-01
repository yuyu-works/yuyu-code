package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.isOutOfBounds
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.rememberImeVisibleState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.terminal.TerminalHiddenImeField
import com.anzhiyu.yuyucode.android.ui.terminal.TerminalImeInputController
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.StickyModifierMode
import com.anzhiyu.yuyucode.kit.model.StickyModifierState

private const val REPEAT_DELAY_MS = 400L
private const val REPEAT_INTERVAL_MS = 80L

private val KeyRowBackground = Color(0xFF1C1E23)
private val KeyFill = Color(0xFF34373F)
private val KeyShape = RoundedCornerShape(9.dp)

/** A key's name for a screen reader, and its [word] or [icon]. Fonts draw signs at very different sizes. */
internal class KeyFace(val name: String, val word: String = name, val icon: YuyuIcon? = null)

/** The modifier keys as the computer's own keyboard shows them. */
internal fun modifierKeys(mac: Boolean): List<Pair<RemoteDesktopModifier, KeyFace>> = if (mac) {
    listOf(
        RemoteDesktopModifier.META to KeyFace(YuyuStrings.t("Command"), icon = YuyuIcon.KeyCommand),
        RemoteDesktopModifier.ALT to KeyFace(YuyuStrings.t("Option"), icon = YuyuIcon.KeyOption),
        RemoteDesktopModifier.CTRL to KeyFace(YuyuStrings.t("Control"), icon = YuyuIcon.KeyControl),
        RemoteDesktopModifier.SHIFT to KeyFace(YuyuStrings.t("Shift"), icon = YuyuIcon.KeyShift),
    )
} else {
    listOf(
        RemoteDesktopModifier.CTRL to KeyFace("Ctrl"),
        RemoteDesktopModifier.ALT to KeyFace("Alt"),
        RemoteDesktopModifier.SHIFT to KeyFace("Shift"),
        RemoteDesktopModifier.META to KeyFace("Win"),
    )
}

private class PlainKey(val code: String, val face: KeyFace, val repeats: Boolean = false)

private fun plainKeys(): List<PlainKey> = listOf(
    PlainKey("Escape", KeyFace(YuyuStrings.t("Escape"), word = "Esc")),
    PlainKey("Tab", KeyFace(YuyuStrings.t("Tab"), word = "Tab")),
    PlainKey("Enter", KeyFace(YuyuStrings.t("Return"), icon = YuyuIcon.KeyReturn)),
    PlainKey("Backspace", KeyFace(YuyuStrings.t("Backspace"), icon = YuyuIcon.KeyBackspace), repeats = true),
    PlainKey("ArrowLeft", KeyFace(YuyuStrings.t("Left arrow"), icon = YuyuIcon.ArrowLeft), repeats = true),
    PlainKey("ArrowUp", KeyFace(YuyuStrings.t("Up arrow"), icon = YuyuIcon.ArrowUp), repeats = true),
    PlainKey("ArrowDown", KeyFace(YuyuStrings.t("Down arrow"), icon = YuyuIcon.ArrowDown), repeats = true),
    PlainKey("ArrowRight", KeyFace(YuyuStrings.t("Right arrow"), icon = YuyuIcon.ArrowRight), repeats = true),
)

/** An overlay can hide the IME and finish composition without the user dismissing the keyboard. */
internal class DesktopIme(private val access: RemoteDesktopClipboardAccess) {
    val field = TerminalImeInputController(acceptsEdits = { access.acceptsInput })
    private var visibleWithFocus = false

    fun dismissed(visible: Boolean): Boolean {
        val focused = access.acceptsInput
        val dismissed = focused && visibleWithFocus && !visible
        visibleWithFocus = focused && visible
        return dismissed
    }
}

/**
 * Types on the computer through this device's keyboard. Its text goes straight over, and the keys it
 * lacks sit in a row right above it: modifiers, which a tap arms for one key and two taps lock, then
 * Esc, Tab, Return, Backspace and the arrows.
 *
 * [bottom] is how far the keyboard reaches up from the bottom of the screen, [insetLeft] and
 * [insetRight] what a cutout takes off its sides, all in dp.
 */
@Composable
internal fun RemoteDesktopKeyboard(
    access: RemoteDesktopClipboardAccess,
    bottom: Float,
    width: Float,
    height: Float,
    insetLeft: Float,
    insetRight: Float,
    mac: Boolean,
    modifiers: StickyModifierState,
    beforeModifier: () -> StickyModifierState,
    onModifiersChange: (StickyModifierState) -> Unit,
    onKey: (String, List<RemoteDesktopModifier>) -> Unit,
    onText: (String) -> Unit,
    onFocusChanged: (Boolean) -> Unit,
    onHide: () -> Unit,
) {
    val haptics = rememberYuyuHaptics()
    val ime = remember(access) { DesktopIme(access) }
    val field = ime.field
    val active = access.acceptsInput
    val visible by rememberImeVisibleState()
    LaunchedEffect(active, visible) { if (ime.dismissed(visible)) onHide() }
    var timesEmptied by remember { mutableIntStateOf(0) }
    val focus = remember { FocusRequester() }
    val softKeyboard = LocalSoftwareKeyboardController.current
    val window = LocalActivity.current?.window
    val context = LocalContext.current
    val currentOnText by rememberUpdatedState(onText)
    val currentOnKey by rememberUpdatedState(onKey)
    val view = LocalView.current
    val typing = remember(window, context, view, field) {
        RemoteDesktopTyping(
            collects = context::inputMethodCollectsLetters,
            offer = { keyCode, leftAlone -> window?.offerToInputMethod(keyCode, leftAlone) ?: leftAlone() },
            later = { ms, action -> view.postDelayed(action, ms) },
            startOver = {
                field.reset()
                timesEmptied++
            },
            onText = { currentOnText(it) },
            onKey = { code, held -> currentOnKey(code, held) },
        )
    }
    val lastTapMs = remember { mutableStateMapOf<RemoteDesktopModifier, Long>() }

    LaunchedEffect(focus, active) {
        if (!active) return@LaunchedEffect
        runCatching { focus.requestFocus() }
        softKeyboard?.show()
    }

    TerminalHiddenImeField(
        controller = field,
        focusRequester = focus,
        // A modifier makes a shortcut of a letter, but not of one that goes on with a word.
        hasStickyModifier = modifiers.activeModifiers().isNotEmpty() && typing.letters.isEmpty(),
        clearEpoch = timesEmptied,
        onSendBytes = typing::type,
        modifier = Modifier.takeOfferedKeys(),
        suggestions = false,
        onComposingChange = { typing.letters = it },
        onFocusChanged = onFocusChanged,
    )

    // A key that is held goes on with the modifiers it began with, though its first press uses them up.
    var heldWith by remember { mutableStateOf(emptyList<RemoteDesktopModifier>()) }
    fun send(code: String, again: Boolean = false) {
        if (!again) heldWith = modifiers.activeModifiers()
        field.onExternalKeySent()
        typing.press(code, heldWith)
    }

    val rowTop = height - bottom - RemoteDesktopMetrics.KEY_ROW_HEIGHT
    if (typing.letters.isNotEmpty()) {
        // What an input method is still turning into text, which the computer has not seen yet.
        Text(
            text = typing.letters,
            style = YuyuType.body,
            color = HudInk,
            maxLines = 1,
            overflow = TextOverflow.StartEllipsis,
            modifier = Modifier
                .absoluteOffset((insetLeft + 8f).dp, (rowTop - 44f).dp)
                .requiredHeight(38.dp)
                .widthIn(max = (width - insetLeft - insetRight - 16f).dp)
                .background(KeyRowBackground, KeyShape)
                .padding(horizontal = 12.dp, vertical = 7.dp),
        )
    }
    // A keyboard can leave the corners beside it free, where the picture would show.
    Box(
        Modifier
            .absoluteOffset(0.dp, rowTop.dp)
            .fillMaxWidth()
            .height((height - rowTop).dp)
            .background(KeyRowBackground),
    )
    Row(
        modifier = Modifier
            .absoluteOffset(0.dp, rowTop.dp)
            .fillMaxWidth()
            .height(RemoteDesktopMetrics.KEY_ROW_HEIGHT.dp)
            .absolutePadding(left = insetLeft.dp, right = insetRight.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val modifierKeys = modifierKeys(mac)
        val plainKeys = plainKeys()
        BoxWithConstraints(Modifier.weight(1f)) {
            val keyWidth = keyWidth(maxWidth.value, modifierKeys.size + plainKeys.size)
            Row(
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = RemoteDesktopMetrics.KEY_ROW_PADDING.dp),
                horizontalArrangement = Arrangement.spacedBy(RemoteDesktopMetrics.KEY_GAP.dp),
            ) {
                for ((modifier, face) in modifierKeys) {
                    ModifierKey(face, keyWidth, mode = modifiers.modeOf(modifier)) {
                        val now = SystemClock.uptimeMillis()
                        val (next, locked) = beforeModifier().onTimedTap(modifier, now, lastTapMs[modifier])
                        lastTapMs[modifier] = if (locked) 0L else now
                        haptics.toggle(next.isActive(modifier))
                        onModifiersChange(next)
                    }
                }
                for (key in plainKeys) Key(key.face, keyWidth, key.repeats) { send(key.code, again = it) }
            }
        }
        val hide = YuyuStrings.t("Hide keyboard")
        Box(
            modifier = Modifier
                .height(RemoteDesktopMetrics.KEY_ROW_HEIGHT.dp)
                .widthIn(min = 60.dp)
                .clickable(role = Role.Button, onClick = onHide)
                .clearAndSetSemantics { contentDescription = hide }
                .padding(horizontal = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            FittedLabel(
                label = YuyuStrings.t("Hide keyboard (remote desktop)"),
                width = 68f,
                style = if (YuyuStrings.isChinese()) YuyuType.button else YuyuType.buttonSmall,
                color = DarkYuyuColors.control,
            )
        }
    }
}

@Composable
private fun ModifierKey(
    face: KeyFace,
    width: Float,
    mode: StickyModifierMode,
    onTap: () -> Unit,
) {
    val active = mode != StickyModifierMode.OFF
    val state = when (mode) {
        StickyModifierMode.OFF -> YuyuStrings.t("Off")
        StickyModifierMode.ONE_SHOT -> YuyuStrings.t("Active")
        StickyModifierMode.LOCKED -> YuyuStrings.t("Locked")
    }
    KeyCap(
        face = face,
        width = width,
        active = active,
        locked = mode == StickyModifierMode.LOCKED,
        modifier = Modifier
            .clickable(role = Role.Button, onClick = onTap)
            .semantics {
                contentDescription = face.name
                stateDescription = state
            },
    )
}

@Composable
private fun Key(
    face: KeyFace,
    width: Float,
    repeats: Boolean,
    onPress: (again: Boolean) -> Unit,
) {
    val currentPress by rememberUpdatedState(onPress)
    var held by remember { mutableStateOf(false) }
    KeyCap(
        face = face,
        width = width,
        active = held,
        locked = false,
        modifier = if (repeats) {
            Modifier
                .semantics {
                    role = Role.Button
                    contentDescription = face.name
                    onClick {
                        currentPress(false)
                        true
                    }
                }
                .pointerInput(Unit) {
                    awaitEachGesture { repeatWhileHeld(onHeld = { held = it }) { currentPress(it) } }
                }
        } else {
            Modifier
                .clickable(role = Role.Button) { currentPress(false) }
                .semantics { contentDescription = face.name }
        },
    )
}

/**
 * One press for a tap, and one after another for a finger that stays, until it leaves the key. Nothing
 * happens before that, since the finger may be about to scroll the row.
 */
private suspend fun AwaitPointerEventScope.repeatWhileHeld(
    onHeld: (Boolean) -> Unit,
    onPress: (again: Boolean) -> Unit,
) {
    awaitFirstDown()
    onHeld(true)
    try {
        var up: PointerInputChange? = null
        val tapped = withTimeoutOrNull(REPEAT_DELAY_MS) {
            up = waitForUpOrCancellation()
            true
        } ?: false
        if (tapped) {
            up?.let {
                it.consume()
                onPress(false)
            }
            return
        }
        var next = SystemClock.uptimeMillis()
        var again = false
        while (true) {
            val wait = next - SystemClock.uptimeMillis()
            if (wait <= 0L) {
                onPress(again)
                again = true
                next += REPEAT_INTERVAL_MS
                continue
            }
            val event = withTimeoutOrNull(wait) { awaitPointerEvent() } ?: continue
            event.changes.forEach { it.consume() }
            if (event.changes.none { it.pressed && !it.isOutOfBounds(size, extendedTouchPadding) }) return
        }
    } finally {
        onHeld(false)
    }
}

/** Drawn 44 dp high, and reacts to a finger over the whole 48. */
@Composable
private fun KeyCap(face: KeyFace, width: Float, active: Boolean, locked: Boolean, modifier: Modifier) {
    val ink = if (active) DarkYuyuColors.onFill else HudInk
    Box(
        modifier = modifier.size(width.dp, RemoteDesktopMetrics.MIN_TARGET.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(RemoteDesktopMetrics.KEY_HEIGHT.dp)
                .clip(KeyShape)
                .background(if (active) DarkYuyuColors.control else KeyFill),
            contentAlignment = Alignment.Center,
        ) {
            if (face.icon != null) {
                YuyuIconView(icon = face.icon, size = 21.dp, tint = ink)
            } else {
                Text(text = face.word, style = YuyuType.buttonSmall, color = ink, maxLines = 1, softWrap = false)
            }
            if (locked) {
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 5.dp)
                        .size(16.dp, 3.dp)
                        .background(ink, CircleShape),
                )
            }
        }
    }
}

internal fun isExternalKeyboardEvent(event: KeyEvent): Boolean =
    event.deviceId != KeyCharacterMap.VIRTUAL_KEYBOARD &&
        event.flags and KeyEvent.FLAG_SOFT_KEYBOARD == 0 &&
        event.source and InputDevice.SOURCE_KEYBOARD == InputDevice.SOURCE_KEYBOARD

/**
 * The computer's key for a press on an external keyboard, or null when it came from the keyboard on
 * screen or stays with this device.
 */
internal fun externalKey(event: KeyEvent, mac: Boolean, modifierDown: () -> Unit = {}): RemoteKey? {
    if (!isExternalKeyboardEvent(event)) return null
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 && KeyEvent.isModifierKey(event.keyCode)) {
        modifierDown()
    }
    val code = externalKeyCode(event.keyCode) ?: return null
    return RemoteKey(
        code = code,
        modifiers = externalKeyModifiers(
            ctrl = event.isCtrlPressed,
            alt = event.isAltPressed,
            shift = event.isShiftPressed,
            meta = event.isMetaPressed,
            mac = mac,
        ),
    )
}

/**
 * The physical shortcut pressed on an external keyboard when recording a shortcut. Unlike
 * [externalKey], Ctrl and Meta are never traded, and a bare Left Win records standalone Win on
 * Windows hosts.
 */
internal fun shortcutCaptureKey(event: KeyEvent, mac: Boolean): RemoteKey? {
    if (!isExternalKeyboardEvent(event)) return null
    if (!mac && event.keyCode == KeyEvent.KEYCODE_META_LEFT &&
        !event.isCtrlPressed && !event.isAltPressed && !event.isShiftPressed
    ) {
        return RemoteKey("MetaLeft")
    }
    val code = externalKeyCode(event.keyCode) ?: return null
    val modifiers = physicalKeyModifiers(
        ctrl = event.isCtrlPressed,
        alt = event.isAltPressed,
        shift = event.isShiftPressed,
        meta = event.isMetaPressed,
    )
    return RemoteKey(code = code, modifiers = modifiers).normalized(mac).takeIf { it.valid(mac) }
}
