package com.anzhiyu.yuyucode.android.ui.common

import android.os.SystemClock
import android.view.Window
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.settings.hideFromRecents
import kotlin.math.roundToInt

/** A press this soon after a step appeared was meant for what stood there before it. */
internal const val SETTLE_MS = 500L

/** How far two devices are from each other, as what stands between them shows. */
internal enum class Reach {
    Asking,
    Connecting,
    Cut,

    /** Time ran out. */
    Late,

    /** They got there. */
    Done,
}

/** A button of a [StepPage]. */
internal class StepAction(
    val label: String,
    val icon: YuyuIcon? = null,
    /** Null where the place of the button says it. */
    val style: YuyuButtonStyle? = null,
    val isEnabled: Boolean = true,
    val isBusy: Boolean = false,
    /** Whether a press right after the step appeared is left out. */
    val settles: Boolean = true,
    /** What to know about it, right below it. */
    val below: String? = null,
    val run: () -> Unit,
)

/**
 * A window of its own over everything that is open, in the app's own colors and in no preview of recent
 * apps. Only what is in it and the system's Back, which is [onBack], leave it. It is not there while the app is locked.
 */
@Composable
internal fun StepWindow(activity: ComponentActivity, onBack: () -> Unit, content: @Composable () -> Unit) {
    if (LocalAppLocked.current) return
    YuyuProtectedSurface {
        Dialog(
            onDismissRequest = onBack,
            properties = DialogProperties(
                dismissOnClickOutside = false,
                usePlatformDefaultWidth = false,
                decorFitsSystemWindows = false,
            ),
        ) {
            FillScreen()
            HiddenFromRecents(activity)
            // The insets go by how large the content is, so there is some also while one page follows another.
            Box(Modifier.fillMaxSize().background(Palette.colors.app)) { content() }
        }
    }
}

/** Keeps what is shown out of the previews of recent apps. */
@Composable
internal fun HiddenFromRecents(activity: ComponentActivity) {
    DisposableEffect(activity) {
        val show = hideFromRecents(activity)
        onDispose { show() }
    }
}

/** The window that this is shown in, when it is a dialog's own. */
@Composable
private fun dialogWindow(): Window? = (LocalView.current.parent as? DialogWindowProvider)?.window

@Composable
private fun FillScreen() {
    val window = dialogWindow() ?: return
    val dark = Palette.colors.isDark
    SideEffect {
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
        // The keyboard makes the page shorter instead of pushing it up.
        @Suppress("DEPRECATION")
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        window.setDimAmount(0f)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }
}

/** Keeps the screen on for as long as this is shown in a [StepWindow], and as [bright] as it gets. */
@Composable
internal fun ScreenStaysOn(bright: Boolean = false) {
    val window = dialogWindow() ?: return
    DisposableEffect(window, bright) {
        val before = window.attributes.screenBrightness
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (bright) window.attributes = window.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL }
        onDispose {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            if (bright) window.attributes = window.attributes.apply { screenBrightness = before }
        }
    }
}

/** What a block of facts, digits or a code stands on. */
@Composable
internal fun stepBlockColor(): Color = Palette.colors.run { if (isDark) card else subtle }

/** How much of a [StepPage] is seen at once above its buttons, in pixels. Zero until that is known. */
internal val LocalStepWindow = compositionLocalOf { 0 }

/** How far a [StepPage] has moved. */
private val LocalStepScroll = staticCompositionLocalOf<ScrollState> { error("This is part of a StepPage") }

/**
 * Shows [content], which gets the height that is seen at once from where it begins, or null until that is known.
 * Where it takes more than that, as with large type, the page moves just as far as it takes to see all of it, or to
 * where it begins.
 */
@Composable
internal fun InStepRoom(content: @Composable (Dp?) -> Unit) {
    val window = LocalStepWindow.current
    val scroll = LocalStepScroll.current
    var top by remember { mutableIntStateOf(0) }
    var height by remember { mutableIntStateOf(0) }
    // The content may still have the height of before here, so this also takes the page back once it fits.
    LaunchedEffect(window, top, height) {
        if (window > 0) scroll.scrollTo(minOf(top, top + height - window).coerceAtLeast(0))
    }
    Box(
        modifier = Modifier
            .onPlaced { top = it.positionInParent().y.roundToInt() }
            .onSizeChanged { height = it.height },
        contentAlignment = Alignment.TopCenter,
    ) {
        content(if (window == 0) null else with(LocalDensity.current) { (window - top).toDp() })
    }
}

/** One step on a page of its own: how far it is, what it is about and what to do. */
@Composable
internal fun StepPage(
    /** Null for a step that needs the room, or is not about two devices. */
    reach: Reach?,
    title: String,
    lead: String?,
    secondary: StepAction? = null,
    primary: StepAction? = null,
    /** Another way, as plain text below the buttons. */
    plain: StepAction? = null,
    /** What the two marks stand for. This phone comes first. */
    marks: Pair<YuyuIcon, YuyuIcon> = YuyuIcon.Phone to YuyuIcon.Computer,
    onBack: (() -> Unit)? = null,
    /** What to know right before one of the buttons is pressed. */
    note: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit = {},
) {
    val colors = Palette.colors
    val shownAt = remember { SystemClock.uptimeMillis() }
    val scroll = rememberScrollState()
    var window by remember { mutableIntStateOf(0) }
    var buttons by remember { mutableIntStateOf(0) }
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            // Back moves along with the page, but not into the status bar.
            .clipToBounds()
            .semantics { paneTitle = title },
        contentAlignment = Alignment.TopCenter,
    ) {
        val isTight = maxHeight < TIGHT
        val whole = constraints.maxHeight
        // Where the buttons would take most of the page, they scroll along with what is above them.
        val isLong = buttons > whole * MOST
        // What the keyboard leaves of a small screen has room for the title only beside Back.
        val hasBar = !isLong && reach == null && onBack != null && maxHeight < LOW &&
            isShortTitle(title, minOf(maxWidth, WIDEST))
        // The same on every step, so the mark and the title stay put; short screens give it up first.
        val above = when {
            hasBar -> 0.dp
            reach != null -> (maxHeight - 648.dp).coerceIn(if (isTight) 10.dp else 20.dp, 92.dp)
            onBack == null || isTight -> BAR
            else -> 72.dp
        }
        val side = if (maxWidth < NARROW) 16.dp else 24.dp
        Column(
            modifier = Modifier
                .widthIn(max = WIDEST)
                .fillMaxSize()
                .then(if (isLong) Modifier.verticalScroll(scroll) else Modifier),
        ) {
            if (hasBar) {
                Box(Modifier.fillMaxWidth().height(LOW_BAR).padding(horizontal = BESIDE_TITLE), Alignment.Center) {
                    Text(
                        text = title,
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.semantics { heading() },
                    )
                }
            }
            Column(
                modifier = Modifier
                    .then(
                        if (isLong) Modifier else Modifier.weight(1f).onSizeChanged { window = it.height }.verticalScroll(scroll),
                    )
                    .fillMaxWidth()
                    .padding(start = side, end = side, bottom = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // As padding it would be missing from what InStepRoom takes off.
                Spacer(Modifier.height(above))
                if (reach != null) ReachMark(reach, marks, nodeSize = if (isTight) 48.dp else 60.dp)
                if (!hasBar) {
                    Text(
                        text = title,
                        style = YuyuType.navTitle.copy(fontSize = 22.sp, lineHeight = 30.sp, letterSpacing = (-0.2).sp),
                        color = colors.ink,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .padding(top = if (reach == null) 0.dp else if (isTight) 12.dp else 22.dp)
                            .semantics { heading() },
                    )
                }
                if (lead != null) {
                    Text(
                        text = lead,
                        style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 22.sp),
                        color = colors.ink2,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(top = if (hasBar) 0.dp else 6.dp),
                    )
                }
                Spacer(Modifier.height(if (hasBar) 10.dp else if (isTight) 14.dp else 24.dp))
                CompositionLocalProvider(
                    LocalStepWindow provides if (isLong) whole else window,
                    LocalStepScroll provides scroll,
                ) { content() }
            }
            Column(
                modifier = Modifier
                    .onSizeChanged { buttons = it.height }
                    .fillMaxWidth()
                    .padding(start = side, end = side, top = if (isTight) 6.dp else 14.dp, bottom = if (isTight) 6.dp else 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(if (isTight) 6.dp else 10.dp),
            ) {
                note?.invoke()
                listOf(
                    primary to YuyuButtonStyle.Primary,
                    secondary to YuyuButtonStyle.Subtle,
                    plain to YuyuButtonStyle.Ghost,
                ).forEach { (action, style) ->
                    if (action != null) {
                        StepButton(action, style, shownAt)
                        if (action.below != null) StepNote(action.below)
                    }
                }
            }
        }
        // Once the button can be pressed it is what to go on to.
        val isReady = primary?.isEnabled == true
        var wasReady by remember { mutableStateOf(isReady) }
        LaunchedEffect(isReady) {
            if (isLong && isReady && !wasReady) scroll.animateScrollTo(scroll.maxValue)
            wasReady = isReady
        }
        if (onBack != null) {
            Box(
                Modifier
                    .widthIn(max = WIDEST)
                    .fillMaxWidth()
                    // It goes with the title that it stands above.
                    .offset { IntOffset(0, if (hasBar) 0 else -scroll.value) },
            ) {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Back,
                    contentDescription = YuyuStrings.t("Back"),
                    onClick = onBack,
                    modifier = Modifier.padding(start = 6.dp, top = if (hasBar) 0.dp else 6.dp),
                    hazeState = null,
                )
            }
        }
    }
}

/** Whether [title] has room beside Back on a page that is [width] wide. */
@Composable
private fun isShortTitle(title: String, width: Dp): Boolean {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val style = YuyuType.navTitle
    return remember(title, width, density, style) {
        with(density) {
            val room = Constraints(maxWidth = (width - BESIDE_TITLE * 2).roundToPx().coerceAtLeast(0))
            measurer.measure(title, style, constraints = room).size.height <= LOW_BAR.roundToPx()
        }
    }
}

/** [action] as a button of the page or dialog that appeared at [shownAt]. */
@Composable
internal fun StepButton(action: StepAction, style: YuyuButtonStyle, shownAt: Long, modifier: Modifier = Modifier) {
    val current by rememberUpdatedState(action)
    YuyuButton(
        text = action.label,
        onClick = { if (!current.settles || SystemClock.uptimeMillis() - shownAt >= SETTLE_MS) current.run() },
        modifier = modifier.fillMaxWidth().heightIn(min = 50.dp),
        style = action.style ?: style,
        icon = action.icon,
        enabled = action.isEnabled,
        loading = action.isBusy,
        maxLines = 2,
    )
}

/** What to know before pressing a button, in small type. */
@Composable
internal fun StepNote(text: String, color: Color = Palette.colors.ink3, modifier: Modifier = Modifier) {
    Text(
        text = text,
        style = YuyuType.facts.copy(fontSize = 13.5.sp, lineHeight = 19.sp),
        color = color,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth(),
    )
}

/** Two devices, or a device and a team, with how far they got between them. */
@Composable
private fun ReachMark(reach: Reach, marks: Pair<YuyuIcon, YuyuIcon>, nodeSize: Dp) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier.clearAndSetSemantics {},
    ) {
        ReachNode(marks.first, nodeSize)
        Box(Modifier.width(42.dp), contentAlignment = Alignment.Center) {
            val colors = Palette.colors
            when (reach) {
                Reach.Cut -> ReachBadge(YuyuIcon.Close, colors.danger, colors.dangerTint, colors.dangerBorder)
                Reach.Late -> ReachBadge(YuyuIcon.Clock, colors.ink2, colors.subtle, colors.line)
                Reach.Done -> ReachDone()
                Reach.Asking, Reach.Connecting -> ReachDots(busy = reach == Reach.Connecting)
            }
        }
        ReachNode(marks.second, nodeSize)
    }
}

@Composable
private fun ReachNode(icon: YuyuIcon, size: Dp) {
    Box(Modifier.size(size).yuyuRaised(shape = CircleShape), contentAlignment = Alignment.Center) {
        YuyuIconView(icon, size = size * 26 / 60, tint = Palette.colors.ink)
    }
}

@Composable
private fun ReachBadge(icon: YuyuIcon, tint: Color, fill: Color, edge: Color, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .size(26.dp)
            .clip(CircleShape)
            .background(fill)
            .border(0.5.dp, edge, CircleShape),
        contentAlignment = Alignment.Center,
    ) { YuyuIconView(icon, size = 14.dp, tint = tint) }
}

/** The dots become one line, and that a check. */
@Composable
private fun ReachDone() {
    val colors = Palette.colors
    val context = LocalContext.current
    val start = remember(context) { if (isSystemAnimationEnabled(context)) 0f else 1f }
    val line = remember { Animatable(start) }
    val check = remember { Animatable(start) }
    LaunchedEffect(Unit) {
        line.animateTo(1f, tween(DONE_MS))
        check.animateTo(1f, tween(DONE_MS))
    }
    Box(contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(width = DOTS_WIDTH, height = DOT)) {
            if (check.value == 1f) return@Canvas
            val radius = size.height / 2
            for (index in 0 until 4) {
                val from = radius + index * DOT_STEP.toPx()
                val to = if (index < 3) from + DOT_STEP.toPx() * line.value else from
                drawLine(
                    color = colors.control.copy(alpha = 1f - check.value),
                    start = Offset(from, radius),
                    end = Offset(to, radius),
                    strokeWidth = size.height,
                    cap = StrokeCap.Round,
                )
            }
        }
        ReachBadge(YuyuIcon.Check, colors.success, colors.successTint, colors.successEdge, Modifier.alpha(check.value))
    }
}

/** Gray until something is asked for, then lit one after another; still where the system animates nothing. */
@Composable
internal fun ReachDots(busy: Boolean, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val context = LocalContext.current
    val moves = busy && remember(context) { isSystemAnimationEnabled(context) }
    val time = remember30FpsTimeMsState(active = moves)
    Canvas(modifier.size(width = DOTS_WIDTH, height = DOT)) {
        val radius = size.height / 2
        for (index in 0 until 4) {
            val alpha = when {
                !busy -> 1f
                !moves -> STILL_DOTS[index]
                else -> hop(((time.value - index * 150L).mod(1200L)) / 1200f)
            }
            drawCircle(
                color = if (busy) colors.control.copy(alpha = alpha) else colors.lineStrong,
                radius = radius,
                center = Offset(radius + index * DOT_STEP.toPx(), radius),
            )
        }
    }
}

private fun hop(phase: Float): Float = when {
    phase < 0.3f -> 0.25f + 0.75f * phase / 0.3f
    phase < 0.7f -> 1f - 0.75f * (phase - 0.3f) / 0.4f
    else -> 0.25f
}

private val DOT: Dp = 5.dp
private val DOT_STEP: Dp = 11.dp
private val DOTS_WIDTH: Dp = 38.dp
private val STILL_DOTS = floatArrayOf(0.35f, 0.6f, 1f, 1f)
private const val DONE_MS = 180

private val WIDEST = 480.dp

/** Where the sides of a page give way to what is in it. */
private val NARROW = 340.dp

/** Where everything moves closer together, so that a small screen shows the whole of a step. */
private val TIGHT = 560.dp

/** What the keyboard leaves of a small screen is lower than this. */
private val LOW = 400.dp

/** The height of Back with what is around it. */
private val BAR = 52.dp

/** The same where the title stands beside it, and how far that keeps from both sides. */
private val LOW_BAR = 46.dp
private val BESIDE_TITLE = 60.dp

private const val MOST = 0.6f
