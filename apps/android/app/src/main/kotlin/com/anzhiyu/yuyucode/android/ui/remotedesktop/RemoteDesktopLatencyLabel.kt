package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType

@Composable
internal fun BoxScope.DesktopLatencyLabel(
    text: String,
    poor: Boolean,
    insetLeft: Float,
    insetTop: Float,
    onOpen: () -> Unit,
    detail: String? = null,
    onHeightChanged: (Float) -> Unit = {},
) {
    val density = LocalDensity.current
    Column(
        Modifier
            .onSizeChanged { onHeightChanged(with(density) { it.height.toDp().value }) }
            .align(AbsoluteAlignment.TopLeft)
            .absolutePadding(left = (insetLeft + 8).dp, top = (insetTop + 8).dp)
            .widthIn(max = 212.dp)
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
