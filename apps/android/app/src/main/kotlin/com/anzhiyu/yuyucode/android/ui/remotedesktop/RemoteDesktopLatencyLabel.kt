package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType

@Composable
internal fun sideLatencyStyle() = YuyuType.pill.copy(
    fontSize = 12.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center,
)

@Composable
internal fun BoxScope.DesktopLatencyLabel(
    text: String,
    poor: Boolean,
    shortcutsShown: Boolean,
    desktop: RemoteDesktopLayout,
    mouseKeysShown: Boolean,
    drawn: () -> Rect,
    onOpen: () -> Unit,
    detail: String? = null,
    onHeightChanged: (Float) -> Unit = {},
) {
    val localDensity = LocalDensity.current
    val slot = desktop.latency
    val content: @Composable (Modifier) -> Unit = { position ->
        if (slot != null) {
            Text(
                text = text,
                color = if (poor) Color(0xFF4B3200) else HudInk,
                style = sideLatencyStyle(),
                modifier = position
                    .onSizeChanged { onHeightChanged(with(localDensity) { it.height.toDp().value }) }
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (poor) Color(0xF5FFEDB7) else HudGlassBg)
                    .clickable(role = Role.Button, onClickLabel = YuyuStrings.t("Controls"), onClick = onOpen)
                    .wrapContentHeight()
                    .padding(horizontal = 3.dp),
            )
        } else {
            Column(
                position
                    .onSizeChanged { onHeightChanged(with(localDensity) { it.height.toDp().value }) }
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (poor) Color(0xF5FFEDB7) else HudGlassBg),
            ) {
                Text(
                    text = text,
                    color = if (poor) Color(0xFF4B3200) else HudInk,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    modifier = Modifier
                        .clickable(role = Role.Button, onClickLabel = YuyuStrings.t("Controls"), onClick = onOpen)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                )
                if (detail != null) {
                    Text(
                        text = detail,
                        modifier = Modifier.padding(start = 10.dp, end = 10.dp, bottom = 8.dp),
                        color = HudInk,
                        style = YuyuType.tag,
                    )
                }
            }
        }
    }
    // Only the saved switch restores the original overlay. A narrow margin can hide an enabled strip.
    if (!shortcutsShown) {
        content(
            Modifier.align(AbsoluteAlignment.TopLeft)
                .absolutePadding(left = (desktop.clear.left + 8).dp, top = (desktop.clear.top + 8).dp)
                .widthIn(max = 212.dp),
        )
        return
    }
    val minimum = LocalViewConfiguration.current.minimumTouchTargetSize
    Layout(content = { content(Modifier) }, modifier = Modifier.fillMaxSize()) { children, constraints ->
        val x = (slot?.left ?: (desktop.clear.left + 8f)).dp.roundToPx()
        val y = (slot?.top ?: (desktop.clear.top + 8f)).dp.roundToPx()
        val label = children.single().measure(
            if (slot != null) Constraints.fixed(slot.width.dp.roundToPx(), slot.height.dp.roundToPx())
            else Constraints(maxWidth = 212.dp.roundToPx()),
        )
        // Compose extends a small clickable symmetrically beyond its painted background.
        val extraX = (minimum.width.toPx() - label.width).coerceAtLeast(0f) / 2f
        val extraY = (minimum.height.toPx() - label.height).coerceAtLeast(0f) / 2f
        val hit = Rect(
            (x - extraX) / density, (y - extraY) / density,
            (x + label.width + extraX) / density, (y + label.height + extraY) / density,
        )
        layout(constraints.maxWidth, constraints.maxHeight) {
            if (x + label.width <= constraints.maxWidth && y + label.height <= constraints.maxHeight &&
                desktop.fitsLatency(hit, drawn(), mouseKeysShown)
            ) label.place(x, y)
        }
    }
}
