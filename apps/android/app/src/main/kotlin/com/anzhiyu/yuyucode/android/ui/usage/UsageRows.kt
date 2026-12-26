package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.theme.TextSizeStep

internal val largeUsageText: Boolean
    @Composable get() = LocalDensity.current.fontScale >= TextSizeStep.XXLarge.scale

internal val usageLineLimit: Int
    @Composable get() = if (largeUsageText) Int.MAX_VALUE else 1

/** At large text sizes weights divide one line at a time, leaving each bar its full width. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun UsageRow(
    modifier: Modifier = Modifier,
    horizontalArrangement: Arrangement.Horizontal = Arrangement.Start,
    verticalAlignment: Alignment.Vertical = Alignment.Top,
    largeItemsPerRow: Int = 1,
    content: @Composable RowScope.() -> Unit,
) {
    if (largeUsageText) {
        FlowRow(
            modifier = modifier,
            horizontalArrangement = horizontalArrangement,
            verticalArrangement = Arrangement.spacedBy(6.dp),
            itemVerticalAlignment = verticalAlignment,
            maxItemsInEachRow = largeItemsPerRow,
            content = content,
        )
    } else {
        Row(modifier, horizontalArrangement, verticalAlignment, content)
    }
}
