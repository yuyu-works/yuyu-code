package com.anzhiyu.yuyucode.android.theme

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.kit.model.HostModelProvider

@Composable
internal fun ProviderMark(provider: HostModelProvider, size: Dp = 20.dp) {
    ProviderMark(provider.name, provider.icon, provider.presetId, provider.isLocal, size)
}

@Composable
internal fun ProviderMark(
    name: String,
    icon: String? = null,
    presetId: String? = null,
    local: Boolean = false,
    size: Dp = 20.dp,
) {
    val art = remember(icon, presetId) { providerArtwork(icon, presetId) }
    val colors = Palette.colors
    val bounds = Modifier.size(size)
    if (art != null) {
        Box(if (art.tile) bounds.clip(RoundedCornerShape(22)) else bounds) {
            Image(
                painter = painterResource(art.drawable),
                contentDescription = null,
                modifier = Modifier.matchParentSize(),
                colorFilter = if (art.mono) ColorFilter.tint(colors.ink) else null,
            )
            art.accent?.let {
                Image(painterResource(it), contentDescription = null, modifier = Modifier.matchParentSize())
            }
        }
    } else if (local || isComputer(icon) || isComputer(presetId)) {
        YuyuIconView(icon = YuyuIcon.Computer, size = size, tint = colors.ink)
    } else {
        val label = name.trim().ifEmpty { "P" }
        Box(
            bounds.background(colors.subtle, RoundedCornerShape(22)).clearAndSetSemantics { },
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label.substring(0, label.offsetByCodePoints(0, 1)).uppercase(),
                fontSize = (size.value * 0.58f).sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                color = colors.ink,
            )
        }
    }
}

private fun isComputer(key: String?): Boolean = when (key?.trim()?.lowercase()) {
    "cliproxy", "cliproxyapi", "local" -> true
    else -> false
}
