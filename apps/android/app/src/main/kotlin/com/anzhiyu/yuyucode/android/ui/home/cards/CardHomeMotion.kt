package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.*

private const val DURATION = 380

// Damped step response with a 290 ms period. Clamp the last sample to the final position.
private val slide = Easing { fraction ->
    val damping = 0.96
    val frequency = 2.0 * PI / 0.29
    val phase = sqrt(1 - damping * damping)
    val elapsed = frequency * fraction * DURATION / 1000
    val wave = cos(elapsed * phase) + damping / phase * sin(elapsed * phase)
    if (fraction == 1f) 1f else (1 - exp(-damping * elapsed) * wave).toFloat().coerceIn(0f, 1f)
}

internal class CardReveal(val key: String, val lengthOnly: Boolean, opening: Boolean) {
    val fraction = Animatable(if (opening) 0f else 1f)

    fun rowHeight(fullHeight: Int, index: Int, count: Int): Int =
        (fullHeight * (fraction.value * count - index).coerceIn(0f, 1f)).roundToInt()

    /** Clip the moving edge only. The content keeps its full measured size and never scales. */
    fun row(index: Int, count: Int, tail: Boolean = false): Modifier =
        Modifier.clipToBounds().layout { measurable, constraints ->
            val child = measurable.measure(constraints)
            val height = rowHeight(child.height, index, count)
            layout(child.width, height) { child.place(0, if (tail) height - child.height else 0) }
        }
}

internal class CardHomeMotion(
    private val list: LazyListState,
    private val scope: CoroutineScope,
    private val headingSpace: Int,
    val enabled: Boolean,
) {
    var reveal by mutableStateOf<CardReveal?>(null)
        private set
    private var transition by mutableStateOf<Job?>(null)
    val placementEnabled: Boolean get() = enabled && transition == null

    fun change(
        key: String,
        opening: Boolean,
        visibleCount: Int? = null,
        apply: () -> Unit,
    ) {
        val previous = transition
        val next = scope.launch(start = CoroutineStart.LAZY) {
            val info = list.layoutInfo.visibleItemsInfo
            val heading = info.firstOrNull { it.key == key }
            val tail = info.firstOrNull { it.key == "tail:$key" }
            val index = heading?.index ?: if (tail != null && visibleCount != null) tail.index - visibleCount - 1 else null
            if (index != null && index >= 0 && (heading == null || heading.offset < headingSpace)) {
                list.scrollToItem(index, -headingSpace)
            }
            val change = if (enabled) CardReveal(key, visibleCount != null, opening) else null
            reveal = change
            apply()
            if (change != null) {
                try {
                    change.fraction.animateTo(if (opening) 1f else 0f, tween(DURATION, easing = slide))
                } finally {
                    if (reveal === change) reveal = null
                }
                // Let the list remove zero-height rows and measure the new indices before
                // animateItem can interpret that index change as movement from offscreen.
                repeat(2) { withFrameNanos { } }
            }
        }
        // Install the new owner before cancellation can run the previous completion handler.
        transition = next
        previous?.cancel()
        next.invokeOnCompletion { if (transition === next) transition = null }
        next.start()
    }
}

@Composable
internal fun rememberCardMotion(list: LazyListState): CardHomeMotion {
    val scope = rememberCoroutineScope()
    val enabled = isSystemAnimationEnabled(LocalContext.current)
    val heading = with(LocalDensity.current) { 52.dp.roundToPx() }
    return remember(list, scope, enabled, heading) { CardHomeMotion(list, scope, heading, enabled) }
}

internal fun LazyItemScope.cardPlacement(state: CardHomeState): Modifier {
    // The changing visible height already moves following rows together during a disclosure.
    if (!state.motion.placementEnabled || state.reorder.draggingItemKey != null) return Modifier
    return Modifier.animateItem(fadeInSpec = null, placementSpec = tween(DURATION, easing = slide), fadeOutSpec = null)
}
