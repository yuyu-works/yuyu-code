package com.anzhiyu.yuyucode.android.theme

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import com.anzhiyu.yuyucode.android.app.ReadingStore

private val LocalCodeDensity = compositionLocalOf<Density?> { null }

@Composable
private fun readingDensity(index: Int?): Density {
    val inherited = LocalDensity.current
    val step = TextSizeStep.fromIndex(index) ?: return inherited
    val scale = resolveEffectiveFontScale(LocalConfiguration.current.fontScale, step)
    return remember(inherited.density, scale) { Density(inherited.density, scale) }
}

/** Both sizes inherit the interface independently, even for code inside prose. */
@Composable
internal fun ReadingSelection(content: @Composable () -> Unit) {
    val settings = ReadingStore.current
    CompositionLocalProvider(
        LocalCodeDensity provides readingDensity(settings.code),
        LocalDensity provides readingDensity(settings.reply),
    ) { SelectionContainer(content = content) }
}

/** Convert to the surrounding density for inline spans, including nonlinear system scaling. */
@Composable
internal fun codeSize(size: TextUnit): TextUnit {
    val source = LocalCodeDensity.current ?: readingDensity(ReadingStore.current.code)
    return convertSize(size, source)
}

@Composable
internal fun replySize(size: TextUnit): TextUnit = convertSize(size, readingDensity(ReadingStore.current.reply))

@Composable
private fun convertSize(size: TextUnit, source: Density): TextUnit {
    val destination = LocalDensity.current
    if (source.fontScale == destination.fontScale) return size
    val dp = with(source) { size.toDp() }
    return with(destination) { dp.toSp() }
}
