package com.anzhiyu.yuyucode.android.ui.main

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppPhase
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.kit.yuyu.BootGate
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import kotlinx.coroutines.delay

/** When the first activity of this process started, read by the boot screen's three-second limit. */
internal object BootClock {
    private var startMs = 0L

    /** Set once the boot screen gave way: an activity made again in this process never shows it. */
    var done = false

    /** Only the process's first activity starts the clock. */
    fun begin() {
        if (startMs == 0L) startMs = SystemClock.elapsedRealtime()
    }

    val elapsedMs: Long get() = if (startMs == 0L) BootGate.LIMIT_MS else SystemClock.elapsedRealtime() - startMs
}

internal fun bootLink(visual: HostLinkVisual): BootGate.Link = when (visual) {
    HostLinkVisual.Online -> BootGate.Link.CONNECTED
    HostLinkVisual.Connecting, HostLinkVisual.Reconnecting -> BootGate.Link.CONNECTING
    HostLinkVisual.Failed, HostLinkVisual.Offline -> BootGate.Link.FAILED
}

private const val POLL_MS = 50L
private const val FADE_MS = 200

/**
 * The app's first screen after the system's splash screen: the same icon at the same place, its glow
 * breathing, and the real step below it once the wait passes 400 ms. It gives way as soon as Home
 * with lists, Welcome, the lock or another page can draw, and after three seconds at most.
 * [pageOpen] reads whether a page is open over the tabs, at once rather than a frame later.
 */
@Composable
internal fun BootScreen(app: AppModel, pageOpen: () -> Boolean) {
    var gone by remember { mutableStateOf(BootClock.done) }
    if (gone) return

    val gate = remember { BootGate() }
    val isPageOpen by rememberUpdatedState(pageOpen)
    var step by remember { mutableStateOf<BootGate.Step>(BootGate.Step.Finding) }
    var detail by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    val alpha = remember { Animatable(1f) }

    // Reads the app until it gives way; the loop ends within three seconds.
    LaunchedEffect(Unit) {
        while (true) {
            val decision = gate.update(bootInput(app, isPageOpen()))
            if (decision !is BootGate.Decision.Show) break
            step = decision.step
            detail = BootGate.showsDetail(BootClock.elapsedMs)
            delay(POLL_MS)
        }
        BootClock.done = true
        leaving = true
        alpha.animateTo(0f, tween(FADE_MS, easing = LinearOutSlowInEasing))
        gone = true
    }

    BootFace(
        step = step,
        detail = detail,
        modifier = Modifier
            .graphicsLayer { this.alpha = alpha.value }
            // Nothing under it takes a touch until it starts to leave.
            .then(if (leaving) Modifier else Modifier.swallowTouches()),
    )
}

private fun bootInput(app: AppModel, pageOpen: Boolean): BootGate.Input {
    val ui = app.state.value
    return BootGate.Input(
        elapsedMs = BootClock.elapsedMs,
        otherPage = pageOpen || ui.phase == AppPhase.Welcome || ui.section != AppSection.Sessions ||
            ui.scannerRequest != null || app.lock.locked.value || app.externalPairing.state.value != null ||
            app.pendingRoute.value != null || app.pendingExternalNav.value != null,
        hosts = ui.hosts.map { host ->
            val state = host.state.value
            BootGate.Host(state.name, bootLink(state.linkVisual), state.loaded)
        },
    )
}

private fun Modifier.swallowTouches(): Modifier = pointerInput(Unit) {
    awaitPointerEventScope {
        while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
    }
}

// The design's colors, fixed like the splash screen's and in the system's appearance, which the
// splash screen is drawn in, so the two meet without a flash.
private val BAR_START = Color(0xFF5CB3FF)
private val BAR_END = Color(0xFF007AFF)
private val EASE_IN_OUT = CubicBezierEasing(0.42f, 0f, 0.58f, 1f)
private val BAR_EASING = CubicBezierEasing(0.22f, 0.7f, 0.2f, 1f)

@Composable
internal fun BootFace(step: BootGate.Step, detail: Boolean, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val moves = remember(context) { isSystemAnimationEnabled(context) }
    val line = bootLine(step)
    val detailAlpha = animateFloatAsState(if (detail) 1f else 0f, tween(160), label = "boot detail")
    val bar = animateFloatAsState(step.progress, tween(700, easing = BAR_EASING), label = "boot bar")

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .fillMaxSize()
            .background(colorResource(R.color.yuyu_bg_app))
            .clearAndSetSemantics {
                contentDescription = line
                liveRegion = LiveRegionMode.Polite
            },
    ) {
        BootGlow(colorResource(R.color.yuyu_boot_glow), moves)
        // The splash screen's own image, so the icon is the same to the pixel.
        Image(painterResource(R.drawable.boot_icon), contentDescription = null, Modifier.requiredSize(288.dp))
        // The design's column: 56 to the art's edge, 34 to the bar, 14 to the line.
        BootBar(
            fraction = bar,
            track = colorResource(R.color.yuyu_boot_track),
            modifier = Modifier
                .absoluteOffset(y = (56 + 34 + 2).dp)
                .graphicsLayer { alpha = detailAlpha.value },
        )
        BasicText(
            text = line,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = TextStyle(
                color = colorResource(R.color.yuyu_boot_text),
                fontSize = 13.5.sp,
                lineHeight = 20.sp,
                textAlign = TextAlign.Center,
            ),
            modifier = Modifier
                .absoluteOffset(y = (56 + 34 + 4 + 14 + 10).dp)
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .graphicsLayer { alpha = detailAlpha.value },
        )
    }
}

/** The design's glow: 132 dp, breathing from 0.96 and 75% to 1.06 and full over 2.8 s. */
@Composable
private fun BootGlow(color: Color, moves: Boolean) {
    // The splash screen has no glow: it comes up instead of appearing at once.
    val lit = remember { Animatable(if (moves) 0f else 1f) }
    LaunchedEffect(Unit) { lit.animateTo(1f, tween(400)) }
    val breath = if (moves) {
        rememberInfiniteTransition(label = "boot glow").animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(1400, easing = EASE_IN_OUT), RepeatMode.Reverse),
            label = "boot breath",
        )
    } else {
        null
    }
    Spacer(
        Modifier
            .size(132.dp)
            .graphicsLayer {
                val at = breath?.value
                val scale = if (at == null) 1f else 0.96f + 0.1f * at
                scaleX = scale
                scaleY = scale
                alpha = lit.value * (if (at == null) 1f else 0.75f + 0.25f * at)
            }
            .drawBehind {
                drawCircle(Brush.radialGradient(listOf(color, color.copy(alpha = 0f))))
            },
    )
}

@Composable
private fun BootBar(fraction: State<Float>, track: Color, modifier: Modifier) {
    Spacer(
        modifier
            .size(168.dp, 4.dp)
            .drawBehind {
                val radius = CornerRadius(size.height / 2)
                val shape = Path().apply { addRoundRect(RoundRect(size.toRect(), radius)) }
                clipPath(shape) {
                    drawRect(track)
                    val left = (fraction.value - 1f) * size.width
                    drawRoundRect(
                        brush = Brush.horizontalGradient(listOf(BAR_START, BAR_END), left, left + size.width),
                        topLeft = Offset(left, 0f),
                        size = Size(size.width, size.height),
                        cornerRadius = radius,
                    )
                }
            },
    )
}

private fun bootLine(step: BootGate.Step): String {
    val chinese = YuyuStrings.isChinese()
    return when (step) {
        BootGate.Step.Finding -> YuyuServiceText.bootFinding(chinese)
        is BootGate.Step.Connecting -> YuyuServiceText.bootConnecting(chinese, step.name)
        BootGate.Step.Loading -> YuyuServiceText.bootLoading(chinese)
    }
}
