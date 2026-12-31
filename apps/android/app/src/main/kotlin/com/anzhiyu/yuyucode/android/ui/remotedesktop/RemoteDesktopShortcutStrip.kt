package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun RemoteDesktopShortcutStrip(
    bounds: Rect,
    sideways: Boolean,
    items: List<RemoteShortcut>,
    mac: Boolean,
    onSend: (RemoteShortcut) -> Unit,
    onEdit: () -> Unit,
) {
    val names = items.map { it.label(mac) }
    val style = YuyuType.button.copy(
        fontSize = if (sideways) 14.sp else 14.5.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Medium,
        textAlign = TextAlign.Center,
    )
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val widths = remember(names, style, density, measurer, bounds.width, sideways) {
        if (sideways) List(names.size + 1) { RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH } else {
            val natural = names.map { name ->
                val measured = measurer.measure(name, style = style, softWrap = false)
                maxOf(52f, with(density) { measured.size.width.toDp().value } + 24f)
            }
            shortcutWidths(bounds.width, natural + 48f)
        }
    }
    val buttons: @Composable () -> Unit = {
        for (index in widths.indices) {
            val item = items.getOrNull(index)
            key(item?.id) {
                val source = remember { MutableInteractionSource() }
                val pressed by source.collectIsPressedAsState()
                val name = names.getOrNull(index)
                val edit = YuyuStrings.t("Shortcuts")
                val description = if (name == null) edit else YuyuStrings.tf("Shortcut, %@", name)
                val fill = when {
                    pressed -> DarkYuyuColors.control
                    item == null -> Color.Transparent
                    else -> Color.White.copy(alpha = 0.13f)
                }
                Box(
                    Modifier.width(widths[index].dp)
                        .then(if (sideways) Modifier.heightIn(min = 48.dp) else Modifier.height(44.dp))
                        .clip(RoundedCornerShape(11.dp))
                        .background(fill)
                        .then(if (item == null) Modifier.dashedShortcutBorder() else Modifier)
                        .combinedClickable(
                            interactionSource = source,
                            indication = null,
                            role = Role.Button,
                            onLongClickLabel = edit,
                            onLongClick = onEdit,
                            onClick = { if (item == null) onEdit() else onSend(item) },
                        )
                        .semantics { contentDescription = description },
                    contentAlignment = Alignment.Center,
                ) {
                    if (name == null) {
                        YuyuIconView(YuyuIcon.Plus, size = 22.dp, tint = HudInkMuted)
                    } else {
                        val twoLines = sideways && name.length == 4 && name.all { it in '\u4e00'..'\u9fff' }
                        Text(
                            if (twoLines) name.chunked(2).joinToString("\n") else name,
                            modifier = Modifier.clearAndSetSemantics {},
                            color = HudInk,
                            style = style,
                            softWrap = sideways,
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
            Modifier.placeAt(bounds).horizontalScroll(rememberScrollState())
                .padding(horizontal = RemoteDesktopMetrics.KEY_ROW_PADDING.dp),
            horizontalArrangement = Arrangement.spacedBy(gap),
        ) { buttons() }
    }
}

internal fun Modifier.dashedShortcutBorder(): Modifier = drawBehind {
    val stroke = 1.5.dp.toPx()
    drawRoundRect(
        color = Color.White.copy(alpha = 0.28f),
        topLeft = Offset(stroke / 2, stroke / 2),
        size = Size(size.width - stroke, size.height - stroke),
        cornerRadius = CornerRadius(11.dp.toPx()),
        style = Stroke(stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx()))),
    )
}
