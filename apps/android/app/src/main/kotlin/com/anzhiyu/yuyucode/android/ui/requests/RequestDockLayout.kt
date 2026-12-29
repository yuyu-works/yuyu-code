package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal fun canAdaptRequestDock(widthDp: Int, heightDp: Int, smallestWidthDp: Int, fontScale: Float): Boolean =
    widthDp in 1 until 600 && heightDp > widthDp && smallestWidthDp < 600 &&
        (widthDp < 360 || fontScale > 1f)

internal fun shouldPinRequestActions(
    available: Int,
    details: Int,
    actions: Int,
    gap: Int,
    hint: Int,
    minimumDetails: Int,
): Boolean = details > 0 && actions > 0 && details + gap + actions > available &&
    available - actions - 2 * gap - hint >= minimumDetails

internal class RequestDockViewport(val scroll: ScrollState, val adaptive: Boolean, val keyboardUp: Boolean)

/** Keep both sections at stable composition sites even when the keyboard changes the scroll area. */
@Composable
internal fun RequestSections(
    dock: RequestDockViewport?,
    minimumOptionHeight: Int = 0,
    details: @Composable ColumnScope.() -> Unit,
    actions: @Composable ColumnScope.() -> Unit,
) {
    val spacing = Arrangement.spacedBy(8.dp)
    if (dock == null) {
        Column(verticalArrangement = spacing) {
            details()
            actions()
        }
        return
    }

    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val scroll = dock.scroll
        var detailsHeight by remember(scroll) { mutableIntStateOf(0) }
        var actionsHeight by remember(scroll) { mutableIntStateOf(0) }
        val density = LocalDensity.current
        val hintHeight = 40.dp
        val pinned = dock.adaptive && !dock.keyboardUp && constraints.hasBoundedHeight &&
            shouldPinRequestActions(
                available = constraints.maxHeight,
                details = detailsHeight,
                actions = actionsHeight,
                gap = with(density) { 8.dp.roundToPx() },
                hint = with(density) { hintHeight.roundToPx() },
                minimumDetails = maxOf(with(density) { 104.dp.roundToPx() }, minimumOptionHeight),
            )
        val unread = rememberUnreadDetails(scroll, detailsHeight, pinned)
        Column(
            modifier = Modifier.fillMaxWidth().then(if (pinned) Modifier else Modifier.verticalScroll(scroll)),
            verticalArrangement = spacing,
        ) {
            // Measure inside the scroll modifier to get the full content, not its clipped viewport.
            Column(
                modifier = Modifier.fillMaxWidth()
                    .then(if (pinned) Modifier.weight(1f, fill = false).verticalScroll(scroll) else Modifier)
                    .onSizeChanged { detailsHeight = it.height },
                verticalArrangement = spacing,
                content = details,
            )
            if (unread) {
                val folds = LocalRequestFolds.current
                Row(
                    modifier = Modifier.fillMaxWidth().height(hintHeight).clickable { folds?.scrollDown() },
                    horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 15.dp, tint = Palette.colors.primaryInk)
                    Text(YuyuStrings.t("Scroll down"), style = YuyuType.tag, color = Palette.colors.primaryInk)
                }
            }
            Column(
                modifier = Modifier.fillMaxWidth().onSizeChanged { actionsHeight = it.height },
                verticalArrangement = spacing,
                content = actions,
            )
        }
    }
}

@Composable
private fun rememberUnreadDetails(scroll: ScrollState, height: Int, pinned: Boolean): Boolean {
    var reviewed by remember(scroll, height) { mutableStateOf(false) }
    val unread = pinned && !reviewed
    val folds = LocalRequestFolds.current
    if (unread) {
        // Ignore a stale end position from the whole card or a shorter preview before remeasurement.
        LaunchedEffect(scroll, height) {
            snapshotFlow {
                scroll.viewportSize > 0 && scroll.maxValue == height - scroll.viewportSize &&
                    scroll.value == scroll.maxValue
            }.first { it }
            reviewed = true
        }
        val scope = rememberCoroutineScope()
        DisposableEffect(folds, scroll, height) {
            val advance: () -> Unit = {
                scope.launch {
                    val step = (scroll.viewportSize * 4 / 5).coerceAtLeast(1)
                    scroll.animateScrollTo((scroll.value + step).coerceAtMost(scroll.maxValue))
                }
            }
            folds?.onScrollDown = advance
            onDispose {
                if (folds != null && folds.onScrollDown === advance) folds.onScrollDown = null
            }
        }
    }
    return unread
}
