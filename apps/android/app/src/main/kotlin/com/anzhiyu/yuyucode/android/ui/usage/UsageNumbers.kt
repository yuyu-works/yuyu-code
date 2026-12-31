package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontLoadingStrategy
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.theme.Palette

private val usageDigits = FontFamily(
    Font(R.font.outfit_semibold, FontWeight.SemiBold, loadingStrategy = FontLoadingStrategy.OptionalLocal),
    Font(R.font.outfit_regular, FontWeight.Normal, loadingStrategy = FontLoadingStrategy.OptionalLocal),
)

internal val usageNumberStyle = TextStyle(
    fontFamily = usageDigits,
    fontWeight = FontWeight.SemiBold,
    letterSpacing = (-0.015).em,
    fontFeatureSettings = "tnum",
)

internal fun usageLabel(size: Int) =
    TextStyle(fontSize = size.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum")

internal fun usageNumber(size: Int, value: String? = null) =
    if (value == null || value.any(Char::isDigit)) usageNumberStyle.copy(fontSize = size.sp) else usageLabel(size)

// Only apply this to metric text. Keep names, dates and times outside the styled span.
private val figure = Regex("""[<+−-]?[¥€£$]?\d+(?:[.,]\d+)*(?:%|[kKMBT万亿])?""")
private val figureStyle = usageNumberStyle.toSpanStyle()

internal fun usageFigures(text: String): AnnotatedString = buildAnnotatedString {
    append(text)
    for (match in figure.findAll(text)) {
        addStyle(figureStyle, match.range.first, match.range.last + 1)
    }
}

@Composable
internal fun UsageValue(
    value: String, size: Int, modifier: Modifier = Modifier, color: Color = Palette.colors.ink,
) {
    BasicText(text = value, modifier = modifier, style = usageNumber(size, value).copy(color = color),
        maxLines = 1, softWrap = false,
        autoSize = TextAutoSize.StepBased(minFontSize = minOf(10, size - 1).sp, maxFontSize = size.sp))
}

@Composable
internal fun UsageHeading(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, color = Palette.colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)

@Composable
internal fun UsageCaption(text: String, modifier: Modifier = Modifier, size: Int = 13, color: Color = Palette.colors.ink3) =
    Text(text, modifier, fontSize = size.sp, lineHeight = (size + 4).sp, color = color)

@Composable
internal fun UsageCaption(text: AnnotatedString, modifier: Modifier = Modifier, size: Int = 13, color: Color = Palette.colors.ink3) =
    Text(text, modifier, fontSize = size.sp, lineHeight = (size + 4).sp, color = color)
