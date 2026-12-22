package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key as compositionKey
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.voice.VoiceMicButton
import com.anzhiyu.yuyucode.android.voice.VoicePreview
import com.anzhiyu.yuyucode.android.voice.VoiceRecordingBar
import com.anzhiyu.yuyucode.android.voice.rememberVoiceInput
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.StickyModifierMode
import com.anzhiyu.yuyucode.kit.model.StickyModifierState

private val GlassSurface = Color(0xDF14161B)
private val GlassSurfaceInner = Color(0xFF20242D)
private val GlassBorder = Color(0x2BFFFFFF)
private val GlassInk = Color(0xFFF5F7FA)
private val GlassInkMuted = Color(0xB8E2E7F0)
private val YuyuBlueLight = Color(0xFF3C85E9)
private val YuyuBlueDark = Color(0xFF4D8DFF)

/**
 * Collapsible floating dark glass toolbar for the Remote Desktop viewer.
 *
 * Provides:
 * - Collapsed compact edge pill showing active modifier dots and one-tap expand.
 * - Direct IME text input bar for atomic CJK/Pinyin/voice commits via `RemoteDesktopInputEvent.Text`.
 * - Sticky modifier keys (single-tap one-shot highlight in Kettu Blue, double-tap lock) + navigation keys.
 * - Quick macros (`Copy`, `Paste`, `Undo`, `Switch App`), 4-tier quality selector, read-only touch lock,
 *   zoom reset pill, and danger-tinted `Disconnect` button.
 */
@Composable
internal fun RemoteDesktopFloatingToolbar(
    app: AppModel,
    viewerId: String?,
    isSample: Boolean,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    isMacHost: Boolean,
    canControl: Boolean,
    touchLocked: Boolean,
    onToggleTouchLock: () -> Unit,
    quality: RemoteDesktopQuality,
    onSelectQuality: (RemoteDesktopQuality) -> Unit,
    zoom: Float,
    onResetZoom: () -> Unit,
    stickyModifiers: StickyModifierState,
    onStickyModifiersChange: (StickyModifierState) -> Unit,
    onSendKey: (code: String, extraModifiers: List<RemoteDesktopModifier>) -> Unit,
    onSendText: (String) -> Unit,
    onDisconnect: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val kettuBlue = if (colors.isDark) YuyuBlueDark else YuyuBlueLight
    var showImeBar by remember { mutableStateOf(false) }
    var showQualityStrip by remember { mutableStateOf(false) }
    var imeDraft by remember { mutableStateOf("") }
    var voicePreview by remember(viewerId, canControl) { mutableStateOf<String?>(null) }
    val voice = compositionKey(viewerId, canControl, expanded) {
        rememberVoiceInput(app, isSample = isSample) { text, _ ->
            if (canControl && text.isNotBlank()) voicePreview = text
        }
    }
    val lastModTapMs = remember { mutableStateMapOf<RemoteDesktopModifier, Long>() }
    val focusRequester = remember { FocusRequester() }
    val keyboardController = LocalSoftwareKeyboardController.current

    val primaryMod = if (isMacHost) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL
    val switchAppMod = if (isMacHost) RemoteDesktopModifier.META else RemoteDesktopModifier.ALT

    LaunchedEffect(showImeBar) {
        if (showImeBar) {
            runCatching { focusRequester.requestFocus() }
            keyboardController?.show()
        } else {
            keyboardController?.hide()
        }
    }

    LaunchedEffect(canControl, voice.active) {
        if (!canControl || voice.active) showImeBar = false
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 12.dp, vertical = 10.dp),
        contentAlignment = if (expanded) Alignment.BottomCenter else Alignment.BottomEnd,
    ) {
        if (!expanded) {
            // Compact edge pill when collapsed.
            Row(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(GlassSurface)
                    .border(0.75.dp, GlassBorder, CircleShape)
                    .clickable { onExpandedChange(true) }
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Keyboard, size = 16.dp, tint = GlassInk)
                val activeMods = stickyModifiers.activeModifiers()
                if (activeMods.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        activeMods.forEach { mod ->
                            Box(
                                modifier = Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(kettuBlue),
                            )
                        }
                    }
                }
                if (touchLocked) {
                    YuyuIconView(icon = YuyuIcon.Lock, size = 14.dp, tint = colors.warning)
                }
                YuyuIconView(icon = YuyuIcon.ChevronUp, size = 14.dp, tint = GlassInkMuted)
            }
        } else {
            Column(
                modifier = Modifier
                    .widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(20.dp))
                    .background(GlassSurface)
                    .border(0.75.dp, GlassBorder, RoundedCornerShape(20.dp))
                    .padding(horizontal = 10.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val preview = voicePreview
                if (canControl && (voice.active || preview != null)) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.composerCard, RoundedCornerShape(14.dp))
                            .padding(8.dp),
                    ) {
                        if (voice.active || preview == null) {
                            VoiceRecordingBar(voice, canSend = false, remote = true)
                        } else {
                            VoicePreview(
                                text = preview,
                                onCancel = { voicePreview = null },
                                onSend = { text ->
                                    if (voicePreview != null && text.isNotBlank()) {
                                        voicePreview = null
                                        onSendText(text)
                                    }
                                },
                            )
                        }
                    }
                    return@Column
                }

                // 1. Direct IME text input bar (atomic Unicode commit for Chinese Pinyin / voice).
                AnimatedVisibility(
                    visible = showImeBar && canControl,
                    enter = expandVertically() + fadeIn(),
                    exit = shrinkVertically() + fadeOut(),
                ) {
                    fun commitImeText() {
                        val payload = imeDraft
                        if (payload.isNotEmpty()) {
                            onSendText(payload)
                            imeDraft = ""
                        } else {
                            onSendKey("Enter", emptyList())
                        }
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(GlassSurfaceInner)
                            .border(0.75.dp, GlassBorder, RoundedCornerShape(14.dp))
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(modifier = Modifier.weight(1f)) {
                            if (imeDraft.isEmpty()) {
                                Text(
                                    text = YuyuStrings.t("Type or dictate text to send…"),
                                    style = YuyuType.body.copy(fontSize = 14.sp),
                                    color = GlassInkMuted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            BasicTextField(
                                value = imeDraft,
                                onValueChange = { imeDraft = it },
                                singleLine = true,
                                textStyle = YuyuType.body.copy(fontSize = 14.sp, color = GlassInk),
                                cursorBrush = SolidColor(kettuBlue),
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                                keyboardActions = KeyboardActions(onSend = { commitImeText() }),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .focusRequester(focusRequester),
                            )
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (imeDraft.isNotEmpty()) kettuBlue else Color(0x29FFFFFF))
                                .clickable { commitImeText() }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(
                                icon = YuyuIcon.Send,
                                size = 15.dp,
                                tint = if (imeDraft.isNotEmpty()) Color.White else GlassInkMuted,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .size(30.dp)
                                .clip(CircleShape)
                                .background(Color(0x1FFFFFFF))
                                .clickable { showImeBar = false },
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = GlassInkMuted)
                        }
                    }
                }

                // 2. Expandable 4-tier quality selector strip.
                AnimatedVisibility(
                    visible = showQualityStrip,
                    enter = expandVertically() + fadeIn(),
                    exit = shrinkVertically() + fadeOut(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(GlassSurfaceInner)
                            .padding(4.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val tiers = listOf(
                            RemoteDesktopQuality.SMOOTH to YuyuStrings.t("Smooth"),
                            RemoteDesktopQuality.AUTO to YuyuStrings.t("Auto"),
                            RemoteDesktopQuality.CRISP to YuyuStrings.t("Crisp"),
                            RemoteDesktopQuality.NATIVE to YuyuStrings.t("Native"),
                        )
                        tiers.forEach { (tier, label) ->
                            val selected = quality == tier
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(9.dp))
                                    .background(if (selected) kettuBlue else Color.Transparent)
                                    .clickable {
                                        onSelectQuality(tier)
                                        showQualityStrip = false
                                    }
                                    .padding(vertical = 7.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = label,
                                    style = YuyuType.buttonSmall.copy(
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    ),
                                    color = if (selected) Color.White else GlassInkMuted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }

                // 3. Sticky modifiers + navigation keys row.
                if (canControl) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val modifierOrder = if (isMacHost) {
                            listOf(
                                RemoteDesktopModifier.META to "⌘",
                                RemoteDesktopModifier.ALT to "⌥",
                                RemoteDesktopModifier.CTRL to "⌃",
                                RemoteDesktopModifier.SHIFT to "⇧",
                            )
                        } else {
                            listOf(
                                RemoteDesktopModifier.CTRL to "Ctrl",
                                RemoteDesktopModifier.ALT to "Alt",
                                RemoteDesktopModifier.META to "Win",
                                RemoteDesktopModifier.SHIFT to "⇧",
                            )
                        }

                        modifierOrder.forEach { (mod, label) ->
                            val modState = stickyModifiers.modeOf(mod)
                            StickyModifierKeyCap(
                                label = label,
                                mode = modState,
                                activeBlue = kettuBlue,
                                onClick = {
                                    val now = SystemClock.uptimeMillis()
                                    val prev = lastModTapMs[mod]
                                    val (nextState, locked) = stickyModifiers.onTimedTap(
                                        modifier = mod,
                                        nowMs = now,
                                        previousTapMs = prev,
                                    )
                                    lastModTapMs[mod] = if (locked) 0L else now
                                    onStickyModifiersChange(nextState)
                                },
                            )
                        }

                        Box(
                            modifier = Modifier
                                .width(1.dp)
                                .height(20.dp)
                                .background(GlassBorder),
                        )

                        ToolbarKeyCap(label = "Esc", onClick = { onSendKey("Escape", emptyList()) })
                        ToolbarKeyCap(label = "Tab", onClick = { onSendKey("Tab", emptyList()) })
                        ToolbarKeyCap(label = "⏎", onClick = { onSendKey("Enter", emptyList()) })
                        ToolbarKeyCap(label = "⌫", onClick = { onSendKey("Backspace", emptyList()) })
                        ToolbarIconKeyCap(icon = YuyuIcon.ArrowLeft, contentDescription = YuyuStrings.t("Left"), onClick = { onSendKey("ArrowLeft", emptyList()) })
                        ToolbarIconKeyCap(icon = YuyuIcon.ArrowUp, contentDescription = YuyuStrings.t("Up"), onClick = { onSendKey("ArrowUp", emptyList()) })
                        ToolbarIconKeyCap(icon = YuyuIcon.ArrowDown, contentDescription = YuyuStrings.t("Down"), onClick = { onSendKey("ArrowDown", emptyList()) })
                        ToolbarIconKeyCap(icon = YuyuIcon.ArrowRight, contentDescription = YuyuStrings.t("Right"), onClick = { onSendKey("ArrowRight", emptyList()) })
                    }
                }

                // 4. Primary action bar: IME, quick macros, quality, read-only lock, zoom reset, disconnect, collapse.
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (canControl) {
                        ToolbarPillAction(
                            icon = YuyuIcon.Keyboard,
                            label = YuyuStrings.t("Keyboard"),
                            selected = showImeBar,
                            accent = kettuBlue,
                            onClick = { showImeBar = !showImeBar },
                        )
                        VoiceMicButton(voice, enabled = canControl, tint = GlassInk)
                        ToolbarPillAction(
                            icon = YuyuIcon.Copy,
                            label = YuyuStrings.t("Copy"),
                            onClick = { onSendKey("KeyC", listOf(primaryMod)) },
                        )
                        ToolbarPillAction(
                            icon = YuyuIcon.FileEdit,
                            label = YuyuStrings.t("Paste"),
                            onClick = { onSendKey("KeyV", listOf(primaryMod)) },
                        )
                        ToolbarPillAction(
                            icon = YuyuIcon.Undo,
                            label = YuyuStrings.t("Undo"),
                            onClick = { onSendKey("KeyZ", listOf(primaryMod)) },
                        )
                        ToolbarPillAction(
                            icon = YuyuIcon.Swap,
                            label = YuyuStrings.t("Switch App"),
                            onClick = { onSendKey("Tab", listOf(switchAppMod)) },
                        )
                    }

                    ToolbarPillAction(
                        icon = YuyuIcon.Sliders,
                        label = localizedQualityLabel(quality),
                        selected = showQualityStrip,
                        accent = kettuBlue,
                        onClick = { showQualityStrip = !showQualityStrip },
                    )

                    ToolbarPillAction(
                        icon = if (touchLocked) YuyuIcon.Lock else YuyuIcon.Eye,
                        label = if (touchLocked) YuyuStrings.t("Touch locked") else YuyuStrings.t("Read-only"),
                        selected = touchLocked,
                        accent = colors.warning,
                        onClick = onToggleTouchLock,
                    )

                    if (zoom > 1.05f) {
                        ToolbarPillAction(
                            icon = YuyuIcon.Fit,
                            label = "${String.format("%.1f", zoom)}×",
                            onClick = onResetZoom,
                        )
                    }

                    // Danger-tinted Disconnect pill.
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.dangerTint.copy(alpha = 0.85f))
                            .border(0.75.dp, colors.dangerStrong.copy(alpha = 0.45f), RoundedCornerShape(12.dp))
                            .clickable(onClick = onDisconnect)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Power, size = 14.dp, tint = colors.dangerStrong)
                        Text(
                            text = YuyuStrings.t("Disconnect"),
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.dangerStrong,
                            maxLines = 1,
                        )
                    }

                    // Collapse toolbar to compact edge pill.
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .background(GlassSurfaceInner)
                            .border(0.75.dp, GlassBorder, CircleShape)
                            .clickable {
                                showImeBar = false
                                showQualityStrip = false
                                onExpandedChange(false)
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.ChevronDown, size = 15.dp, tint = GlassInkMuted)
                    }
                }
            }
        }
    }
}

@Composable
private fun StickyModifierKeyCap(
    label: String,
    mode: StickyModifierMode,
    activeBlue: Color,
    onClick: () -> Unit,
) {
    val bg = when (mode) {
        StickyModifierMode.OFF -> GlassSurfaceInner
        StickyModifierMode.ONE_SHOT -> activeBlue.copy(alpha = 0.30f)
        StickyModifierMode.LOCKED -> activeBlue
    }
    val border = when (mode) {
        StickyModifierMode.OFF -> GlassBorder
        StickyModifierMode.ONE_SHOT -> activeBlue
        StickyModifierMode.LOCKED -> activeBlue
    }
    val fg = when (mode) {
        StickyModifierMode.OFF -> GlassInk
        StickyModifierMode.ONE_SHOT -> Color.White
        StickyModifierMode.LOCKED -> Color.White
    }

    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(bg)
            .border(1.dp, border, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold, fontSize = 13.sp),
            color = fg,
            maxLines = 1,
        )
        if (mode == StickyModifierMode.LOCKED) {
            Box(
                modifier = Modifier
                    .size(5.dp)
                    .clip(CircleShape)
                    .background(Color.White),
            )
        }
    }
}

@Composable
private fun ToolbarKeyCap(
    label: String,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(GlassSurfaceInner)
            .border(0.75.dp, GlassBorder, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium, fontSize = 12.sp),
            color = GlassInk,
            maxLines = 1,
        )
    }
}

@Composable
private fun ToolbarIconKeyCap(
    icon: YuyuIcon,
    contentDescription: String,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(32.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(GlassSurfaceInner)
            .border(0.75.dp, GlassBorder, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = 14.dp, tint = GlassInk, contentDescription = contentDescription)
    }
}

@Composable
private fun ToolbarPillAction(
    icon: YuyuIcon,
    label: String,
    selected: Boolean = false,
    accent: Color = YuyuBlueDark,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) accent.copy(alpha = 0.28f) else GlassSurfaceInner)
            .border(0.75.dp, if (selected) accent else GlassBorder, RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 14.dp,
            tint = if (selected) Color.White else GlassInkMuted,
        )
        Text(
            text = label,
            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium),
            color = if (selected) Color.White else GlassInk,
            maxLines = 1,
        )
    }
}

internal fun localizedQualityLabel(quality: RemoteDesktopQuality): String = when (quality) {
    RemoteDesktopQuality.AUTO -> YuyuStrings.t("Auto")
    RemoteDesktopQuality.SMOOTH -> YuyuStrings.t("Smooth")
    RemoteDesktopQuality.CRISP -> YuyuStrings.t("Crisp")
    RemoteDesktopQuality.NATIVE -> YuyuStrings.t("Native")
}
