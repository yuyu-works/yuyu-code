package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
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

/** Shows its [name], or the [icon] a Mac has for it, since fonts draw those four at very different sizes. */
private class ModifierFace(val modifier: RemoteDesktopModifier, val name: String, val icon: YuyuIcon? = null)

/** The modifier keys as the computer's own keyboard shows them. */
private fun modifierKeys(mac: Boolean): List<ModifierFace> = if (mac) {
    listOf(
        ModifierFace(RemoteDesktopModifier.META, YuyuStrings.t("Command"), YuyuIcon.KeyCommand),
        ModifierFace(RemoteDesktopModifier.ALT, YuyuStrings.t("Option"), YuyuIcon.KeyOption),
        ModifierFace(RemoteDesktopModifier.CTRL, YuyuStrings.t("Control"), YuyuIcon.KeyControl),
        ModifierFace(RemoteDesktopModifier.SHIFT, YuyuStrings.t("Shift"), YuyuIcon.KeyShift),
    )
} else {
    listOf(
        ModifierFace(RemoteDesktopModifier.CTRL, "Ctrl"),
        ModifierFace(RemoteDesktopModifier.ALT, "Alt"),
        ModifierFace(RemoteDesktopModifier.META, "Win"),
        ModifierFace(RemoteDesktopModifier.SHIFT, "Shift"),
    )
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
    bottom: Float,
    width: Float,
    height: Float,
    insetLeft: Float,
    insetRight: Float,
    mac: Boolean,
    modifiers: StickyModifierState,
    onModifiersChange: (StickyModifierState) -> Unit,
    onKey: (String, List<RemoteDesktopModifier>) -> Unit,
    onText: (String) -> Unit,
    onHide: () -> Unit,
) {
    val haptics = rememberYuyuHaptics()
    val typing = remember { TerminalImeInputController() }
    val focus = remember { FocusRequester() }
    val softKeyboard = LocalSoftwareKeyboardController.current
    var composing by remember { mutableStateOf("") }
    val lastTapMs = remember { mutableStateMapOf<RemoteDesktopModifier, Long>() }

    LaunchedEffect(focus) {
        runCatching { focus.requestFocus() }
        softKeyboard?.show()
    }

    TerminalHiddenImeField(
        controller = typing,
        focusRequester = focus,
        hasStickyModifier = modifiers.activeModifiers().isNotEmpty(),
        clearEpoch = 0,
        onSendBytes = onText,
        suggestions = false,
        onComposingChange = { composing = it },
    )

    // A key that is held goes on with the modifiers it began with, though its first press uses them up.
    var heldWith by remember { mutableStateOf(emptyList<RemoteDesktopModifier>()) }
    fun send(code: String, again: Boolean = false) {
        if (!again) heldWith = modifiers.activeModifiers()
        typing.onExternalKeySent()
        onKey(code, heldWith)
    }

    val rowTop = height - bottom - RemoteDesktopMetrics.KEY_ROW_HEIGHT
    if (composing.isNotEmpty()) {
        // What an input method is still turning into text, which the computer has not seen yet.
        Text(
            text = composing,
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
        Row(
            modifier = Modifier
                .weight(1f)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(RemoteDesktopMetrics.KEY_GAP.dp),
        ) {
            for (face in modifierKeys(mac)) {
                val modifier = face.modifier
                ModifierKey(face, mode = modifiers.modeOf(modifier)) {
                    val now = SystemClock.uptimeMillis()
                    val (next, locked) = modifiers.onTimedTap(modifier, now, lastTapMs[modifier])
                    lastTapMs[modifier] = if (locked) 0L else now
                    haptics.toggle(next.isActive(modifier))
                    onModifiersChange(next)
                }
            }
            Key("esc", YuyuStrings.t("Escape")) { send("Escape") }
            Key("tab", YuyuStrings.t("Tab")) { send("Tab") }
            Key("⏎", YuyuStrings.t("Return")) { send("Enter") }
            Key("⌫", YuyuStrings.t("Backspace"), repeats = true) { send("Backspace", again = it) }
            Key("←", YuyuStrings.t("Left arrow"), repeats = true) { send("ArrowLeft", again = it) }
            Key("↑", YuyuStrings.t("Up arrow"), repeats = true) { send("ArrowUp", again = it) }
            Key("↓", YuyuStrings.t("Down arrow"), repeats = true) { send("ArrowDown", again = it) }
            Key("→", YuyuStrings.t("Right arrow"), repeats = true) { send("ArrowRight", again = it) }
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
    face: ModifierFace,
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
        label = face.name,
        icon = face.icon,
        fill = if (active) DarkYuyuColors.switchOn else KeyFill,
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
    label: String,
    name: String,
    repeats: Boolean = false,
    onPress: (again: Boolean) -> Unit,
) {
    val currentPress by rememberUpdatedState(onPress)
    var held by remember { mutableStateOf(false) }
    KeyCap(
        label = label,
        fill = if (held) DarkYuyuColors.switchOn else KeyFill,
        locked = false,
        modifier = if (repeats) {
            Modifier
                .semantics {
                    role = Role.Button
                    contentDescription = name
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
                .semantics { contentDescription = name }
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
private fun KeyCap(label: String, fill: Color, locked: Boolean, modifier: Modifier, icon: YuyuIcon? = null) {
    Box(
        modifier = modifier.size(RemoteDesktopMetrics.KEY_WIDTH.dp, RemoteDesktopMetrics.MIN_TARGET.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(RemoteDesktopMetrics.KEY_HEIGHT.dp)
                .clip(KeyShape)
                .background(fill),
            contentAlignment = Alignment.Center,
        ) {
            if (icon != null) {
                YuyuIconView(icon = icon, size = 21.dp, tint = HudInk)
            } else {
                Text(
                    text = label,
                    style = if (label.length > 1) YuyuType.buttonSmall else YuyuType.rowTitle,
                    fontWeight = FontWeight.Medium,
                    color = HudInk,
                    maxLines = 1,
                    softWrap = false,
                )
            }
            if (locked) {
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 5.dp)
                        .size(16.dp, 3.dp)
                        .background(Color.White, CircleShape),
                )
            }
        }
    }
}

/**
 * The computer's key for a press on an external keyboard, or null when it came from the keyboard on
 * screen or stays with this device.
 */
internal fun externalKey(event: KeyEvent, mac: Boolean): RemoteKey? {
    val external = event.deviceId != KeyCharacterMap.VIRTUAL_KEYBOARD &&
        event.flags and KeyEvent.FLAG_SOFT_KEYBOARD == 0 &&
        event.source and InputDevice.SOURCE_KEYBOARD == InputDevice.SOURCE_KEYBOARD
    if (!external) return null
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
