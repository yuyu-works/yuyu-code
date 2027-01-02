package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.LocalSwipeRevealActions
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import kotlin.math.abs
import kotlin.math.roundToInt

private class SwipeWidth(var px: Int = 0)

internal fun homeArchiveDistance(width: Int, inset: Int, actions: Float, slot: Float): Float =
    maxOf(actions + slot * 0.45f, (width - 2 * inset).coerceAtLeast(0) * 0.62f)

@Composable
internal fun HomeCardSwipe(
    key: String,
    opened: MutableState<String?>,
    leading: List<SwipeRowAction>,
    delete: SwipeRowAction?,
    archive: SwipeRowAction?,
    modifier: Modifier = Modifier,
    horizontalInset: Dp = 0.dp,
    dragBlocked: () -> Boolean = { false },
    provideActionsToChild: Boolean = false,
    content: @Composable (closeIfOpen: () -> Boolean) -> Unit,
) {
    val trailing = listOfNotNull(delete, archive)
    val density = LocalDensity.current
    val slot = with(density) { 72.dp.toPx() }
    val insetPx = with(density) { horizontalInset.roundToPx() }
    val left = slot * leading.size
    val right = slot * trailing.size
    val context = LocalContext.current
    val animate = remember(context) { isSystemAnimationEnabled(context) }
    val width = remember { SwipeWidth() }
    // Restarts a gesture on resize. The first measurement is not a resize: counting it would compose every new row twice.
    var resized by remember { mutableIntStateOf(0) }
    var drag by remember { mutableStateOf<Float?>(null) }
    var side by remember { mutableIntStateOf(0) }
    val latestArchive by rememberUpdatedState(archive)
    val latestOpened by rememberUpdatedState(opened)
    val latestSlot by rememberUpdatedState(slot)
    val latestInset by rememberUpdatedState(insetPx)
    val latestDragBlocked by rememberUpdatedState(dragBlocked)
    val target = drag ?: when {
        opened.value != key -> 0f
        side < 0 -> -right
        else -> left
    }
    val x by animateFloatAsState(
        target, animationSpec = if (!animate || drag != null) snap() else spring(dampingRatio = 1f, stiffness = 680f),
        label = "Home swipe",
    )
    val latestX by rememberUpdatedState(x)
    fun close(): Boolean {
        if (opened.value == null) return false
        opened.value = null
        return true
    }
    val a11yActions = remember(leading, trailing) {
        (leading + trailing).map { action ->
            CustomAccessibilityAction(action.label) { close(); action.onClick(); true }
        }
    }
    val gestures = if (left + right == 0f) Modifier else Modifier
        .then(
            if (provideActionsToChild) Modifier
            else Modifier.semantics { customActions = a11yActions },
        )
        .pointerInput(key, left, right, resized) {
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (latestDragBlocked()) return@awaitEachGesture
                var delta = 0f
                val start = awaitHorizontalTouchSlopOrCancellation(down.id) { change, over ->
                    if (latestDragBlocked()) return@awaitHorizontalTouchSlopOrCancellation
                    delta = over
                    change.consume()
                } ?: return@awaitEachGesture
                if (latestDragBlocked()) return@awaitEachGesture
                val currentWidth = size.width
                width.px = currentWidth
                val currentFull = homeArchiveDistance(currentWidth, latestInset, right, latestSlot)
                val min = if (latestArchive != null) -currentWidth.toFloat() else -right
                var position = (latestX + delta).coerceIn(min, left)
                drag = position
                latestOpened.value = null
                try {
                    // A cancelled gesture (scroll, pointer loss, removal) must never archive.
                    val released = horizontalDrag(start.id) { change ->
                        if (latestDragBlocked()) return@horizontalDrag
                        position = (position + change.positionChange().x).coerceIn(min, left)
                        drag = position
                        change.consume()
                    }
                    if (released && !latestDragBlocked()) {
                        when {
                            position <= -currentFull && latestArchive != null -> latestArchive?.onClick?.invoke()
                            right > 0 && position < -right * 0.4f -> { side = -1; latestOpened.value = key }
                            left > 0 && position > left * 0.4f -> { side = 1; latestOpened.value = key }
                        }
                    }
                } finally {
                    drag = null
                }
            }
        }
    val measured = Modifier.onSizeChanged {
        if (width.px != 0 && width.px != it.width) resized++
        width.px = it.width
    }
    Box(modifier.fillMaxWidth().clipToBounds().then(measured).then(gestures)) {
        if (abs(x) > 1f) {
            val full = homeArchiveDistance(width.px, insetPx, right, slot)
            val end = x < 0
            Row(
                Modifier.align(if (end) Alignment.CenterEnd else Alignment.CenterStart).padding(horizontal = horizontalInset),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (archive != null && x <= -full) {
                    Row(
                        Modifier.width(with(density) { (-x).toDp() }).heightIn(min = 56.dp)
                            .background(Palette.colors.info, CircleShape),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp, Alignment.CenterHorizontally),
                    ) {
                        YuyuIconView(archive.icon, tint = Color.White)
                        Text(YuyuStrings.t("Release to archive"), color = Color.White, fontSize = 14.sp)
                    }
                } else {
                    for (action in if (end) trailing else leading) {
                        Column(
                            Modifier.width(62.dp).heightIn(min = 56.dp).clip(CircleShape)
                                .background(action.backgroundColor.copy(alpha = 0.14f))
                                .clickable(role = Role.Button) { close(); action.onClick() },
                            verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            YuyuIconView(action.icon, tint = action.backgroundColor, size = 19.dp)
                            Text(action.label, color = action.backgroundColor, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
        Box(Modifier.offset { IntOffset(x.roundToInt(), 0) }.padding(horizontal = horizontalInset)) {
            if (provideActionsToChild) {
                CompositionLocalProvider(LocalSwipeRevealActions provides a11yActions) {
                    content(::close)
                }
            } else {
                content(::close)
            }
        }
    }
}
