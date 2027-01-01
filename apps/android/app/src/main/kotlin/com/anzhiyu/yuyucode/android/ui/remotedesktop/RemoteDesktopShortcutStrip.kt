package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutItem

private val StripCapFill = Color.White.copy(alpha = 0.12f)
private val StripCapBorder = Color.White.copy(alpha = 0.14f)
private val StripCapShape = RoundedCornerShape(10.dp)

@Composable
internal fun RemoteDesktopShortcutStrip(
    bounds: Rect,
    sideways: Boolean,
    items: List<RemoteShortcutItem>,
    mac: Boolean,
    supportsLiteral: Boolean = true,
    onSend: (RemoteShortcutItem) -> Unit,
) {
    if (items.isEmpty()) return
    val labels = items.map { it.label(mac) }
    val style = YuyuType.button.copy(
        fontSize = if (sideways) 12.5.sp else 14.sp,
        lineHeight = if (sideways) 15.sp else 18.sp,
        fontWeight = FontWeight.Medium,
        textAlign = TextAlign.Center,
    )
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val widths = remember(items, labels, style, density, measurer, bounds.width, sideways, mac) {
        if (sideways) {
            List(items.size) { RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH }
        } else {
            val natural = items.indices.map { idx ->
                val item = items[idx]
                val contentWidth = if (!item.hasDisplayName && mac) {
                    val mainText = shortcutMainKeyText(item.key.code, mac = true)
                    val mainW = with(density) { measurer.measure(mainText, style = style, softWrap = false).size.width.toDp().value }
                    val modsW = item.key.modifiers.size * 20f
                    modsW + mainW
                } else {
                    with(density) { measurer.measure(labels[idx], style = style, softWrap = false).size.width.toDp().value }
                }
                maxOf(60f, contentWidth + 26f)
            }
            shortcutWidths(bounds.width, natural)
        }
    }
    val buttons: @Composable () -> Unit = {
        for (index in items.indices) {
            val item = items[index]
            key(item.id) {
                val source = remember { MutableInteractionSource() }
                val pressed by source.collectIsPressedAsState()
                val enabled = item.key.canSend(mac, supportsLiteral)
                val label = labels[index]
                val description = YuyuStrings.tf("Shortcut, %@", label)
                val fill = if (pressed && enabled) DarkYuyuColors.control else StripCapFill
                val ink = if (pressed && enabled) DarkYuyuColors.onFill else HudInk
                Box(
                    Modifier
                        .width(widths[index].dp)
                        .then(
                            if (sideways) Modifier.heightIn(min = RemoteDesktopMetrics.SHORTCUT_HEIGHT.dp)
                            else Modifier.height(RemoteDesktopMetrics.SHORTCUT_HEIGHT.dp),
                        )
                        .clip(StripCapShape)
                        .background(fill)
                        .then(if (pressed && enabled) Modifier else Modifier.border(0.75.dp, StripCapBorder, StripCapShape))
                        .clickable(
                            interactionSource = source,
                            indication = null,
                            enabled = enabled,
                            role = Role.Button,
                        ) { onSend(item) }
                        .semantics {
                            contentDescription = description
                            if (!enabled) stateDescription = YuyuStrings.t("Unavailable")
                        }
                        .alpha(if (enabled) 1f else 0.38f)
                        .padding(
                            horizontal = if (sideways) 3.dp else 13.dp,
                            vertical = if (sideways) 6.dp else 0.dp,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    val contentMaxWidth = (widths[index] - 6f).dp
                    if (!item.hasDisplayName) {
                        ShortcutKeyFace(
                            key = item.key,
                            mac = mac,
                            style = style,
                            color = ink,
                            iconSize = if (sideways) 15.dp else 17.dp,
                            gap = if (sideways) 1.5.dp else 3.dp,
                            modifier = Modifier.clearAndSetSemantics {},
                            maxWidth = if (sideways) contentMaxWidth else null,
                        )
                    } else if (sideways) {
                        SidewaysShortcutLabel(
                            label = label,
                            style = style,
                            color = ink,
                            maxWidth = contentMaxWidth,
                            measurer = measurer,
                            modifier = Modifier.clearAndSetSemantics {},
                        )
                    } else {
                        Text(
                            text = label,
                            modifier = Modifier.clearAndSetSemantics {},
                            color = ink,
                            style = style,
                            softWrap = false,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
    val gap = RemoteDesktopMetrics.KEY_GAP.dp
    if (sideways) {
        Column(
            Modifier.placeAt(bounds).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(gap, Alignment.CenterVertically),
        ) { buttons() }
    } else {
        Row(
            Modifier
                .placeAt(bounds)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = RemoteDesktopMetrics.KEY_ROW_PADDING.dp),
            horizontalArrangement = Arrangement.spacedBy(gap),
            verticalAlignment = Alignment.CenterVertically,
        ) { buttons() }
    }
}

internal fun fitSidewaysLabelScale(
    text: String,
    style: TextStyle,
    roomPx: Int,
    measurer: TextMeasurer,
    minScale: Float = 0.85f,
    maxLines: Int = 3,
): Float {
    if (roomPx <= 0) return 1f
    val words = text.split(Regex("\\s+")).filter { it.isNotEmpty() }
    fun fitsAt(scale: Float, checkWords: Boolean): Boolean {
        val scaled = style.scaledText(scale)
        if (checkWords && words.size > 1) {
            val widestWord = words.maxOf { word ->
                measurer.measure(word, style = scaled, softWrap = false, maxLines = 1).size.width
            }
            if (widestWord > roomPx) return false
        }
        val measured = measurer.measure(
            text = text,
            style = scaled,
            softWrap = true,
            maxLines = maxLines,
            constraints = Constraints(maxWidth = roomPx),
        )
        return !measured.hasVisualOverflow
    }
    if (fitsAt(1f, checkWords = true)) return 1f
    val checkWords = fitsAt(minScale, checkWords = true)
    if (!checkWords && !fitsAt(minScale, checkWords = false)) return minScale
    var lo = minScale
    var hi = 1f
    repeat(6) {
        val mid = (lo + hi) / 2f
        if (fitsAt(mid, checkWords = checkWords)) lo = mid else hi = mid
    }
    return lo
}

@Composable
internal fun SidewaysShortcutLabel(
    label: String,
    style: TextStyle,
    color: Color,
    maxWidth: Dp,
    measurer: TextMeasurer = rememberTextMeasurer(),
    modifier: Modifier = Modifier,
) {
    val twoLines = label.length == 4 && label.all { it in '\u4e00'..'\u9fff' }
    val displayText = if (twoLines) label.chunked(2).joinToString("\n") else label
    val density = LocalDensity.current
    val scale = remember(displayText, style, maxWidth, density, measurer) {
        val roomPx = with(density) { maxWidth.toPx().toInt().coerceAtLeast(0) }
        fitSidewaysLabelScale(displayText, style, roomPx, measurer)
    }
    Text(
        text = displayText,
        modifier = modifier,
        color = color,
        style = style.scaledText(scale),
        textAlign = TextAlign.Center,
        softWrap = true,
        maxLines = 3,
        overflow = TextOverflow.Ellipsis,
    )
}
