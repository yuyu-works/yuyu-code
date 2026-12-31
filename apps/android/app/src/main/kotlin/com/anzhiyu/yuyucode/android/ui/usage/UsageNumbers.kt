package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.theme.Palette

internal fun usageNumber(size: Int) = TextStyle(
    fontSize = size.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum",
)

@Composable
internal fun UsageValue(
    value: String, size: Int, modifier: Modifier = Modifier, color: Color = Palette.colors.ink,
) {
    BasicText(text = value, modifier = modifier, style = usageNumber(size).copy(color = color),
        maxLines = 1, softWrap = false,
        autoSize = TextAutoSize.StepBased(minFontSize = minOf(10, size - 1).sp, maxFontSize = size.sp))
}

@Composable
internal fun UsageHeading(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, color = Palette.colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)

@Composable
internal fun UsageCaption(text: String, modifier: Modifier = Modifier, size: Int = 13, color: Color = Palette.colors.ink3) =
    Text(text, modifier, fontSize = size.sp, lineHeight = (size + 4).sp, color = color)
