package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontLoadingStrategy
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.R

private val usageDigits = FontFamily(
    Font(R.font.outfit_semibold, FontWeight.SemiBold, loadingStrategy = FontLoadingStrategy.OptionalLocal),
    Font(R.font.outfit_regular, FontWeight.Normal, loadingStrategy = FontLoadingStrategy.OptionalLocal),
)

internal fun usageNumber(size: Int, tick: Boolean = false) = TextStyle(
    fontSize = size.sp,
    fontFamily = usageDigits,
    fontWeight = if (tick) FontWeight.Normal else FontWeight.SemiBold,
    letterSpacing = (-0.025).em,
)
