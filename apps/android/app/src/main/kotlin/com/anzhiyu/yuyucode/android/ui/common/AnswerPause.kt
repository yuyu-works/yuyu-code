package com.anzhiyu.yuyucode.android.ui.common

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

/** How long the answers of an item that came up by itself take nothing. */
internal const val ANSWER_PAUSE_MS = 600L

/** The same for one that comes up while a message is written, as the next keys are already on their way. */
internal const val ANSWER_PAUSE_WHILE_WRITING_MS = 1_000L

/** How long after its last change a message still counts as being written, for an outside keyboard. */
private const val WRITING_MS = 2_000L

/** The longest a pause waits for its answers to come to rest, such as for a keyboard that stays. */
private const val SETTLE_LIMIT_MS = 3_000L

/** An item a page shows and can answer. */
internal class AnswerableItem(
    val id: String,
    /** What it belongs to, so a request that finishes loading is not taken for another one. */
    val group: String? = null,
    /** Shown before the request itself has loaded. */
    val loading: Boolean = false,
    /** Whether this device gave its answer. Asked only once the item is gone. */
    val answeredHere: () -> Boolean = { false },
)

/**
 * Holds back answers for a moment when a page moves to another item by itself, because the one it
 * showed was handled elsewhere: a tap meant for that one must not answer the next. The same goes
 * for an item that comes up over the message field, see [composer]. A move the user makes, by
 * picking another item or by answering this one, holds nothing back.
 *
 * Read and changed on the main thread, while the page composes, so the pause is there from the
 * first frame that shows the new item.
 */
internal class AnswerPause(private val now: () -> Long = SystemClock::uptimeMillis) {
    private var shown: AnswerableItem? = null
    private var waitingIds: Set<String> = emptySet()
    private var watched: List<AnswerableItem> = emptyList()
    private var movedByItself = false
    internal var until = 0L
        private set
    private var hold = ANSWER_PAUSE_MS
    private var opened = false
    private var besideComposer: Set<String>? = null
    private var draft: String? = null
    private var typedAt: Long? = null
    private var unsettled = false
    private var place = 0
    private var keyPress: Press? = null

    /** Whether the item came up while a message was being written. */
    var whileWriting = false
        private set

    /** How many pauses there have been. */
    var count = 0
        private set

    val active: Boolean get() = remainingMs > 0L

    val remainingMs: Long get() = (until - now()).coerceAtLeast(0L)

    /**
     * The page shows its message field and no item. One that comes up now came by itself, unless it
     * is among [waiting]: those the user knows of, such as after "Reply instead". [opening] is true
     * while the page has yet to load an item that is known to wait; it counts until something was shown.
     */
    fun composer(waiting: Collection<String>, draft: String, opening: Boolean = false) {
        if (opening && !opened) return
        opened = true
        if (this.draft.let { it != null && it != draft } && draft.isNotEmpty()) typedAt = now()
        this.draft = draft
        show(null, emptyList())
        besideComposer = waiting.toSet()
    }

    /** The page shows [item], one of [waiting]; null while it shows none. */
    fun show(item: AnswerableItem?, waiting: Collection<String>, keyboardUp: Boolean = false) {
        val before = shown
        val known = besideComposer
        besideComposer = null
        if (item != null) opened = true
        val ids = waiting.toSet()
        val sameItems = ids == waitingIds
        if (item == null && ids.isEmpty() && before != null && !before.answeredHere()) {
            // Handled elsewhere with nothing after it yet: one that comes in its place comes by itself.
            end()
            return
        }
        shown = item
        waitingIds = ids
        if (item == null) {
            end()
            return
        }
        if (before == null) {
            if (known != null && (item.group ?: item.id) !in known) {
                start(writing = writing(keyboardUp))
            }
            return
        }
        val byItself = when {
            before.id == item.id -> {
                // Its request has only now loaded, so nobody has read it yet.
                if (!before.loading || item.loading) return
                movedByItself
            }
            // Only the user moves between items that all still wait.
            sameItems -> false
            before.loading && before.group != null && before.group == item.group -> movedByItself
            else -> !before.answeredHere()
        }
        val writing = (whileWriting && active) || (before.loading && writing(keyboardUp))
        if (byItself) start(writing) else end()
    }

    /**
     * Where the answers stand, told on every frame they move. The pause counts from when they have
     * come to rest: it waits while they are still [moving], and starts over when [place] changes.
     */
    fun settle(moving: Boolean, place: Int) {
        val wasMoving = unsettled
        val moved = place != this.place
        unsettled = moving
        this.place = place
        if (!movedByItself || !active) return
        if (moving) {
            if (!wasMoving) until = maxOf(until, now() + SETTLE_LIMIT_MS)
        } else if (wasMoving || moved) {
            until = now() + hold
        }
    }

    /** For cards that stand one above the other: one that goes moves the rest under the finger. */
    fun watch(items: List<AnswerableItem>) {
        val before = watched
        watched = items
        if (items.isEmpty()) return
        val left = items.mapTo(HashSet()) { it.id }
        if (before.any { it.id !in left && !it.loading && !it.answeredHere() }) start()
    }

    /** A finger that has just come down. */
    fun press(): Press = Press(active, count)

    /**
     * Whether to drop an event of a key that presses what has the focus. A key that went down before
     * the answers were there, or during a pause, presses nothing, also when it repeats or comes up later.
     */
    fun dropsKey(down: Boolean, repeated: Boolean): Boolean {
        val press = if (down && (!repeated || keyPress == null)) Press(active || repeated, count) else keyPress
        keyPress = press.takeIf { down }
        return press == null || press.dropped
    }

    /** One tap. Dropped when any part of it falls in a pause, however long it is held. */
    inner class Press internal constructor(private val startedInPause: Boolean, private val startCount: Int) {
        val dropped: Boolean get() = startedInPause || active || count != startCount
    }

    private fun writing(keyboardUp: Boolean): Boolean =
        keyboardUp || typedAt?.let { now() - it <= WRITING_MS } == true

    private fun start(writing: Boolean = false) {
        movedByItself = true
        whileWriting = writing
        hold = if (writing) ANSWER_PAUSE_WHILE_WRITING_MS else ANSWER_PAUSE_MS
        unsettled = false
        count += 1
        until = now() + hold
    }

    private fun end() {
        movedByItself = false
        whileWriting = false
        until = 0L
    }
}

/** An [AnswerPause] as the composition sees it: [paused] is false again once the pause is over. */
internal class AnswerPauseView(val pause: AnswerPause, val paused: Boolean)

/** The pause of the page around an answer; null where nothing moves by itself. */
internal val LocalAnswerPause = compositionLocalOf<AnswerPauseView?> { null }

/** Read this after [AnswerPause.show], [AnswerPause.settle] or [AnswerPause.watch], in the same composition. */
@Composable
internal fun AnswerPause.view(): AnswerPauseView {
    var ended by remember(this) { mutableIntStateOf(0) }
    val current = count
    LaunchedEffect(this, current, until) {
        delay(remainingMs)
        ended = current
    }
    return AnswerPauseView(pause = this, paused = current != ended && active)
}

@Composable
internal fun AnswerPauseScope(view: AnswerPauseView?, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalAnswerPause provides view, content = content)
}

/** Whether answers here take nothing at the moment. */
@Composable
internal fun answersPaused(): Boolean = LocalAnswerPause.current?.paused == true

/** How an answer looks: faded during a pause, and back without a flash. */
@Composable
internal fun answerPauseAlpha(): Float {
    val alpha by animateFloatAsState(
        targetValue = if (answersPaused()) 0.45f else 1f,
        animationSpec = tween(durationMillis = 120),
        label = "answerPause",
    )
    return alpha
}

/**
 * Drops the taps and key presses that fall in a pause, and lets scrolling and swiping through. It
 * has to stand on the answers before the pause too, for a finger that is already down when the item
 * changes.
 */
internal fun Modifier.dropsPausedTaps(pause: AnswerPause?): Modifier = if (pause == null) {
    this
} else {
    onPreviewKeyEvent { event ->
        event.key in PRESSING_KEYS && pause.dropsKey(
            down = event.type == KeyEventType.KeyDown,
            repeated = event.nativeKeyEvent.repeatCount > 0,
        )
    }.pointerInput(pause) {
        awaitPointerEventScope {
            var press: AnswerPause.Press? = null
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                if (press == null && event.changes.any { it.changedToDownIgnoreConsumed() }) press = pause.press()
                if (press?.dropped == true) {
                    event.changes.forEach { if (it.changedToUpIgnoreConsumed()) it.consume() }
                }
                if (event.changes.none { it.pressed }) press = null
            }
        }
    }
}

/** The keys that press what has the focus. */
private val PRESSING_KEYS = setOf(Key.Enter, Key.NumPadEnter, Key.Spacebar, Key.DirectionCenter)

/** [dropsPausedTaps] for the page around it. */
@Composable
internal fun Modifier.dropsPausedTaps(): Modifier = dropsPausedTaps(LocalAnswerPause.current?.pause)

/** Brings in the title of an item that came up by itself. Still when animations are off. */
@Composable
internal fun Modifier.entersByItself(): Modifier {
    val view = LocalAnswerPause.current ?: return this
    val context = LocalContext.current
    val progress = remember(view.pause, view.pause.count) {
        Animatable(if (view.paused && isSystemAnimationEnabled(context)) 0f else 1f)
    }
    LaunchedEffect(progress) { progress.animateTo(1f, tween(durationMillis = 220)) }
    return graphicsLayer {
        alpha = 0.3f + 0.7f * progress.value
        translationY = (1f - progress.value) * 6.dp.toPx()
    }
}

/** Has the screen reader say the [title] of an item that came up by itself. */
@Composable
internal fun AnnounceItemByItself(view: AnswerPauseView, title: String) {
    val root = LocalView.current
    LaunchedEffect(view.pause, view.pause.count) {
        @Suppress("DEPRECATION")
        if (view.paused) root.announceForAccessibility(title)
    }
}
