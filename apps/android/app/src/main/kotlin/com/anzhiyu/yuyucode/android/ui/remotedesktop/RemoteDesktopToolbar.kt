package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType

/** Puts something at [bounds], which [remoteDesktopLayout] gives in dp from the top left. */
internal fun Modifier.placeAt(bounds: Rect): Modifier = this
    .absoluteOffset(bounds.left.dp, bounds.top.dp)
    .requiredSize(bounds.width.dp, bounds.height.dp)

private class ToolbarItem(val control: RemoteDesktopControl, val icon: YuyuIcon, val label: () -> String)

private val ToolbarItems = listOf(
    ToolbarItem(RemoteDesktopControl.ALL_WINDOWS, YuyuIcon.AllWindows) { YuyuStrings.t("All windows") },
    ToolbarItem(RemoteDesktopControl.DESKTOP, YuyuIcon.ShowDesktop) { YuyuStrings.t("Desktop (remote desktop)") },
    ToolbarItem(RemoteDesktopControl.KEYBOARD, YuyuIcon.ScreenKeyboard) { YuyuStrings.t("Keyboard") },
    ToolbarItem(RemoteDesktopControl.CONTROLS, YuyuIcon.Sliders) { YuyuStrings.t("Controls (remote desktop)") },
)

/** What stays free beside a label, in dp. */
private const val LABEL_MARGIN = 4f

/**
 * The four buttons that stay on screen: a row below the picture, or a column at its right on a phone
 * that lies on its side. The first three need control of the computer. Without it they are dimmed,
 * and tapping one still reports [onTap], so that the screen can say why nothing happens.
 */
@Composable
internal fun RemoteDesktopToolbar(
    layout: RemoteDesktopLayout,
    canControl: Boolean,
    controlsOpen: Boolean,
    modifiersArmed: Boolean,
    onTap: (RemoteDesktopControl) -> Unit,
) {
    for (item in ToolbarItems) {
        val bounds = layout.targets[item.control] ?: continue
        val usable = canControl || item.control == RemoteDesktopControl.CONTROLS
        ToolbarButton(
            icon = item.icon,
            label = item.label(),
            // Side by side, a second line under one icon would move it out of line with the others.
            oneLine = !layout.sideways,
            fixedHeight = layout.fixedToolbar,
            bounds = bounds,
            inset = layout.toolbarInset,
            usable = usable,
            selected = item.control == RemoteDesktopControl.CONTROLS && controlsOpen,
            marked = item.control == RemoteDesktopControl.KEYBOARD && modifiersArmed,
            onTap = { onTap(item.control) },
        )
    }
}

/** For a picture that reaches under the toolbar, whose white icons could be on a white window. */
@Composable
internal fun RemoteDesktopToolbarBacking(layout: RemoteDesktopLayout) {
    Box(Modifier.placeAt(layout.strip).background(Color.Black.copy(alpha = 0.7f)))
}

@Composable
private fun ToolbarButton(
    icon: YuyuIcon,
    label: String,
    oneLine: Boolean,
    fixedHeight: Boolean,
    bounds: Rect,
    inset: Float,
    usable: Boolean,
    selected: Boolean,
    marked: Boolean,
    onTap: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val ink = if (selected) DarkYuyuColors.control else HudInk
    val state = when {
        !usable -> YuyuStrings.t("Unavailable")
        selected -> YuyuStrings.t("Expanded")
        else -> null
    }
    Column(
        modifier = Modifier
            .placeAt(bounds)
            .clip(RoundedCornerShape(16.dp))
            .background(if (pressed) Color.White.copy(alpha = 0.1f) else Color.Transparent)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onTap)
            .semantics { if (state != null) stateDescription = state }
            .absolutePadding(right = inset.dp)
            .alpha(if (usable) 1f else 0.38f),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
    ) {
        Box {
            YuyuIconView(icon = icon, size = 26.dp, tint = ink)
            if (marked) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 4.dp, y = (-2).dp)
                        .size(8.dp)
                        .background(DarkYuyuColors.switchOn, CircleShape),
                )
            }
        }
        // Leave 30 dp for the icon and gap, plus room for rounding both lines.
        val wrappedScale = if (fixedHeight) {
            ((bounds.height - 32f) / (30f * LocalDensity.current.fontScale)).coerceIn(0.5f, 1f)
        } else 1f
        FittedLabel(
            label = label,
            width = bounds.width - inset - LABEL_MARGIN,
            style = YuyuType.pill.copy(fontSize = 12.sp, lineHeight = 15.sp),
            color = ink,
            oneLine = oneLine,
            wrappedScale = wrappedScale,
        )
    }
}

/**
 * A label of one or two lines in [width] dp. Text that is too large for a word gets smaller, since
 * the alternative is a break inside it. With [oneLine] it also does so to stay on one line, down to
 * the size it has without the system's larger text.
 */
@Composable
internal fun FittedLabel(
    label: String,
    width: Float,
    style: TextStyle,
    color: Color,
    oneLine: Boolean = true,
    wrappedScale: Float = 1f,
) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val (text, scale) = remember(label, width, style, oneLine, wrappedScale, density, measurer) {
        val room = with(density) { width.dp.toPx() }
        fun fit(line: String): Float =
            (room / measurer.measure(line, style, softWrap = false, maxLines = 1).size.width).coerceAtMost(1f)
        val whole = fit(label)
        if (whole == 1f || (oneLine && whole * density.fontScale >= 1f)) return@remember label to whole
        // Chinese breaks between any two characters, which can leave one alone on the second line.
        val lines = if (YuyuStrings.isChinese()) label.chunked(4) else label.split(' ', limit = 2)
        val limit = if (lines.size > 1) wrappedScale else 1f
        lines.joinToString("\n") to minOf(limit, lines.minOf(::fit))
    }
    Text(
        text = text,
        style = style.copy(fontSize = style.fontSize * scale, lineHeight = style.lineHeight * scale),
        color = color,
        textAlign = TextAlign.Center,
        softWrap = false,
        maxLines = 2,
    )
}
