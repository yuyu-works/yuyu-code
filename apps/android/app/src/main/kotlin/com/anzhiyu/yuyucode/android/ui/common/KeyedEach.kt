package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key

/**
 * Draws every entry under its own key, as a lazy list's `items(key = ...)` does. Entries that change
 * places while one is dragged need it: drawn by place alone, the place the drag began on holds
 * another entry after the first step, which ends the gesture there.
 */
@Composable
internal inline fun <T> KeyedEach(
    items: List<T>,
    keyOf: (T) -> Any,
    entry: @Composable (index: Int, item: T) -> Unit,
) {
    items.forEachIndexed { index, item ->
        key(keyOf(item)) { entry(index, item) }
    }
}
