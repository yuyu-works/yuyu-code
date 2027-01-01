package com.anzhiyu.yuyucode.android.ui.common

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.InstanceExternalLinkPolicy
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.text
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Soft-square Kettu switch (`42x26 dp`, `9.dp` track radius, `7.dp` thumb radius, `2.dp` inset):
 * widens its white thumb (`22.dp -> 28.dp`) immediately on pointer down, blends track color
 * continuously while dragging, settles with a spring, and fires semantic toggle haptics.
 *
 * Accessibility:
 * - When placed inside a dedicated toggle row, attach [Modifier.kettuSwitchRow] to the enclosing
 *   row and pass `decorative = true` so TalkBack focuses the entire row as a single switch node
 *   without speaking the title twice.
 * - When used standalone (e.g. inside a card that navigates elsewhere on tap), supply a concise
 *   [label] so TalkBack announces name, on/off state, disabled state, and double-tap toggle action.
 */
@Composable
fun YuyuSwitch(
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    label: String? = null,
    decorative: Boolean = false,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()

    val trackW = 42.dp
    val trackH = 26.dp
    val inset = 2.dp
    val restThumbW = 22.dp
    val heldThumbW = 28.dp
    val thumbH = 22.dp
    val trackShape = RoundedCornerShape(9.dp)
    val thumbShape = RoundedCornerShape(7.dp)
    val heldTravelPx = with(density) { (trackW - inset * 2 - heldThumbW).toPx() }.coerceAtLeast(1f)
    val dragThresholdPx = with(density) { 3.dp.toPx() }

    val currentChecked by rememberUpdatedState(checked)
    val currentOnCheckedChange by rememberUpdatedState(onCheckedChange)

    var pressed by remember { mutableStateOf(false) }
    var dragging by remember { mutableStateOf(false) }
    val progress = remember { Animatable(if (checked) 1f else 0f) }

    LaunchedEffect(checked, dragging) {
        if (!dragging) {
            progress.animateTo(
                targetValue = if (checked) 1f else 0f,
                animationSpec = spring(dampingRatio = 0.68f, stiffness = 460f),
            )
        }
    }

    val thumbWidth by animateDpAsState(
        targetValue = if (pressed) heldThumbW else restThumbW,
        animationSpec = spring(dampingRatio = 0.78f, stiffness = 560f),
        label = "switchThumbWidth",
    )

    val clampedProgress = progress.value.coerceIn(0f, 1f)
    val blendedTrackColor = lerp(colors.track, colors.switchOn, clampedProgress)
    val thumbTravel = trackW - inset * 2 - thumbWidth
    val thumbOffsetX = inset + thumbTravel * clampedProgress

    val accessibilityModifier = if (decorative) {
        Modifier.clearAndSetSemantics {}
    } else {
        Modifier.semantics {
            role = Role.Switch
            toggleableState = ToggleableState(checked)
            if (!label.isNullOrBlank()) {
                contentDescription = label
            }
            if (!enabled) {
                disabled()
            } else {
                onClick {
                    val next = !currentChecked
                    haptics.toggle(next)
                    currentOnCheckedChange(next)
                    true
                }
            }
        }
    }

    Box(
        modifier = modifier
            .size(trackW, trackH)
            .alpha(if (enabled) 1f else 0.45f)
            .then(accessibilityModifier)
            .then(
                if (enabled) {
                    Modifier.pointerInput(heldTravelPx, dragThresholdPx) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            pressed = true
                            val startX = if (currentChecked) heldTravelPx else 0f
                            val touchSlop = viewConfiguration.touchSlop
                            var hasDragged = false
                            var lastProgress = if (currentChecked) 1f else 0f
                            var cancelledByScroll = false
                            try {
                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    if (!change.pressed) {
                                        if (!cancelledByScroll && !change.isConsumed) {
                                            change.consume()
                                            val next = if (hasDragged) lastProgress >= 0.5f else !currentChecked
                                            pressed = false
                                            dragging = false
                                            if (next != currentChecked) {
                                                haptics.toggle(next)
                                                currentOnCheckedChange(next)
                                            }
                                        }
                                        break
                                    }
                                    val dx = change.position.x - down.position.x
                                    val dy = change.position.y - down.position.y
                                    if (!hasDragged) {
                                        if (abs(dy) > touchSlop && abs(dy) > abs(dx)) {
                                            cancelledByScroll = true
                                            break
                                        }
                                        if (abs(dx) > dragThresholdPx) {
                                            hasDragged = true
                                            dragging = true
                                            change.consume()
                                            lastProgress = ((startX + dx) / heldTravelPx).coerceIn(0f, 1f)
                                            scope.launch { progress.snapTo(lastProgress) }
                                        }
                                    } else {
                                        change.consume()
                                        lastProgress = ((startX + dx) / heldTravelPx).coerceIn(0f, 1f)
                                        scope.launch { progress.snapTo(lastProgress) }
                                    }
                                }
                            } finally {
                                pressed = false
                                dragging = false
                            }
                        }
                    }
                } else {
                    Modifier
                },
            ),
        contentAlignment = Alignment.CenterStart,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clip(trackShape)
                .background(blendedTrackColor),
        )
        Box(
            modifier = Modifier
                .offset { IntOffset(thumbOffsetX.roundToPx(), 0) }
                .size(width = thumbWidth, height = thumbH)
                .yuyuShadow(
                    elevation = 1.5.dp,
                    shape = thumbShape,
                    ambientAlphaLight = 0.08f,
                    spotAlphaLight = 0.22f,
                    ambientAlphaDark = 0.28f,
                    spotAlphaDark = 0.45f,
                )
                .clip(thumbShape)
                .background(Color.White),
        )
    }
}

/**
 * Turns a row holding a label and a decorative [YuyuSwitch] (`decorative = true`) into one merged
 * TalkBack switch target announcing the row's label, on/off state, disabled state, and toggle
 * action without repeating the label.
 */
fun Modifier.kettuSwitchRow(
    checked: Boolean,
    enabled: Boolean = true,
    onCheckedChange: (Boolean) -> Unit,
): Modifier = toggleable(
    value = checked,
    enabled = enabled,
    role = Role.Switch,
    onValueChange = onCheckedChange,
)

/** 点阵与呼吸脉冲加载动画的帧率上限（30 fps），避免 120Hz 高刷屏高频重绘耗电。 */
internal const val DOT_ANIMATION_FPS: Int = 30

/** 30 fps 对应的单帧步进间隔（约 33 ms）。 */
internal const val DOT_FRAME_INTERVAL_MS: Long = 33L

/**
 * 将已流逝毫秒数按 [frameIntervalMs]（默认 33 ms）量化，并映射到 `[0f, range)` 周期相位，
 * 确保即使外部时间高频变化，相位也严格锁定在 30 fps 步进。
 */
internal fun quantizedCyclePhase(
    elapsedMs: Long,
    periodMs: Long,
    range: Float = 1f,
    frameIntervalMs: Long = DOT_FRAME_INTERVAL_MS,
): Float {
    if (periodMs <= 0L) return 0f
    val safeElapsed = elapsedMs.coerceAtLeast(0L)
    val snappedMs = if (frameIntervalMs > 1L) {
        (safeElapsed / frameIntervalMs) * frameIntervalMs
    } else {
        safeElapsed
    }
    val mod = snappedMs % periodMs
    return (mod.toDouble() / periodMs.toDouble()).toFloat() * range
}

/**
 * Maps elapsed milliseconds quantized at 30 fps into a triangle wave (`0f -> 1f -> 0f`) reversing
 * every [halfPeriodMs], ideal for draw-phase breathing and skeleton pulse animations.
 */
internal fun quantizedPingPongPhase(
    elapsedMs: Long,
    halfPeriodMs: Long,
    frameIntervalMs: Long = DOT_FRAME_INTERVAL_MS,
): Float {
    if (halfPeriodMs <= 0L) return 0f
    val cycle = quantizedCyclePhase(
        elapsedMs = elapsedMs,
        periodMs = halfPeriodMs * 2L,
        range = 2f,
        frameIntervalMs = frameIntervalMs,
    )
    return if (cycle <= 1f) cycle else (2f - cycle).coerceIn(0f, 1f)
}

/** 查询系统动画时长缩放是否启用；用户关闭动画（`ANIMATOR_DURATION_SCALE <= 0`）时停止动效。 */
internal fun isSystemAnimationEnabled(context: Context): Boolean = runCatching {
    Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
    ) > 0f
}.getOrDefault(true)

/**
 * 全局共享的 30 fps 低功耗动画时钟：
 * - 同屏多个点阵/呼吸动画共用单个定时协程，按 33 ms 步进更新；
 * - 无订阅者或页面退到后台时自动停止协程，零后台唤醒；
 * - 在 DrawScope 内读取 [elapsedMs]，跳过 Composable 重组，仅触发 Canvas 重绘。
 */
private object SharedLowFpsClock {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _elapsedMs = mutableLongStateOf(0L)
    private var activeSubscribers = 0
    private var tickerJob: Job? = null

    val elapsedMs: State<Long> get() = _elapsedMs

    fun acquire() {
        activeSubscribers += 1
        if (activeSubscribers == 1 && tickerJob == null) {
            val originMs = SystemClock.uptimeMillis()
            tickerJob = scope.launch {
                while (isActive) {
                    _elapsedMs.longValue = SystemClock.uptimeMillis() - originMs
                    delay(DOT_FRAME_INTERVAL_MS)
                }
            }
        }
    }

    fun release() {
        activeSubscribers = (activeSubscribers - 1).coerceAtLeast(0)
        if (activeSubscribers == 0) {
            tickerJob?.cancel()
            tickerJob = null
        }
    }
}

private val STATIC_ZERO_TIME_STATE: State<Long> = object : State<Long> {
    override val value: Long = 0L
}

/**
 * 订阅 30 fps 共享动画时钟；当 [active] 为 false、系统动画缩放已关闭或页面不在前台时返回静态 0 并不启动轮询。
 */
@Composable
internal fun remember30FpsTimeMsState(active: Boolean): State<Long> {
    val context = LocalContext.current
    val systemAnimEnabled = remember(context) { isSystemAnimationEnabled(context) }
    val lifecycleOwner = LocalLifecycleOwner.current
    var lifecycleStarted by remember(lifecycleOwner) {
        mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
    }

    DisposableEffect(lifecycleOwner, active, systemAnimEnabled) {
        if (!active || !systemAnimEnabled) {
            onDispose { }
        } else {
            val observer = LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_START, Lifecycle.Event.ON_RESUME -> lifecycleStarted = true
                    Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> lifecycleStarted = false
                    else -> Unit
                }
            }
            lifecycleOwner.lifecycle.addObserver(observer)
            lifecycleStarted = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
            onDispose {
                lifecycleOwner.lifecycle.removeObserver(observer)
            }
        }
    }

    val shouldTick = active && systemAnimEnabled && lifecycleStarted
    DisposableEffect(shouldTick) {
        if (!shouldTick) {
            onDispose { }
        } else {
            SharedLowFpsClock.acquire()
            onDispose { SharedLowFpsClock.release() }
        }
    }

    return if (shouldTick) SharedLowFpsClock.elapsedMs else STATIC_ZERO_TIME_STATE
}

/** Kettu 标志性 3×3 狐狸橙九点阵（Agent 回合进行中的动态状态，锁定 30 fps 低功耗重绘）。 */
@Composable
fun DotMatrix(
    modifier: Modifier = Modifier,
    size: Dp = 14.dp,
    color: Color = Palette.colors.fox,
    animated: Boolean = true,
) {
    val context = LocalContext.current
    val animActive = animated && remember(context) { isSystemAnimationEnabled(context) }
    val timeMsState = remember30FpsTimeMsState(active = animActive)

    Canvas(modifier = modifier.size(size)) {
        val phase = if (animActive) {
            quantizedCyclePhase(elapsedMs = timeMsState.value, periodMs = 1100L, range = 1f)
        } else {
            0.5f
        }
        val cell = this.size.minDimension / 3f
        val r = cell * 0.28f
        for (row in 0 until 3) {
            for (col in 0 until 3) {
                val idx = row * 3 + col
                val wave = if (animActive) {
                    0.28f + 0.72f * ((sin((phase * 2.0 * PI) - idx * 0.55) + 1.0) / 2.0).toFloat()
                } else {
                    0.75f
                }
                drawCircle(
                    color = color.copy(alpha = wave),
                    radius = r,
                    center = Offset(col * cell + cell / 2f, row * cell + cell / 2f),
                )
            }
        }
    }
}

/** Running 会话行角标：白色小胶囊内三个狐狸橙点轮流亮起（锁定 30 fps 纯 Canvas 重绘），离线时静止为灰色。 */
@Composable
fun TypingDotsCapsule(
    modifier: Modifier = Modifier,
    connected: Boolean = true,
    compact: Boolean = false,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val animActive = connected && remember(context) { isSystemAnimationEnabled(context) }
    val timeMsState = remember30FpsTimeMsState(active = animActive)

    val dotSize = if (compact) 2.5.dp else 3.dp
    val dotGap = if (compact) 1.5.dp else 2.dp
    val hPad = if (compact) 3.dp else 4.dp
    val vPad = if (compact) 2.dp else 2.5.dp
    val canvasWidth = dotSize * 3 + dotGap * 2

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(colors.card)
            .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
            .padding(horizontal = hPad, vertical = vPad),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.size(width = canvasWidth, height = dotSize)) {
            val phase = if (animActive) {
                quantizedCyclePhase(elapsedMs = timeMsState.value, periodMs = 900L, range = 3f)
            } else {
                0f
            }
            val dPx = dotSize.toPx()
            val gapPx = dotGap.toPx()
            val radius = dPx / 2f
            val centerY = this.size.height / 2f
            for (i in 0 until 3) {
                val alpha = when {
                    !connected -> 0.55f
                    !animActive -> 0.75f
                    else -> {
                        val dist = abs(phase - i).let { minOf(it, 3f - it) }
                        (1f - (dist / 1.1f).coerceIn(0f, 1f)) * 0.75f + 0.25f
                    }
                }
                val centerX = radius + i * (dPx + gapPx)
                drawCircle(
                    color = if (connected) colors.fox.copy(alpha = alpha) else colors.faint,
                    radius = radius,
                    center = Offset(centerX, centerY),
                )
            }
        }
    }
}

/** 等待回答的狐狸橙光圈圆点。 */
@Composable
fun AttentionDot(modifier: Modifier = Modifier, size: Dp = 8.dp) {
    val colors = Palette.colors
    Box(
        modifier = modifier
            .size(size + 6.dp)
            .clip(CircleShape)
            .background(colors.attRing),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(size)
                .clip(CircleShape)
                .background(colors.attDot),
        )
    }
}

/** 狐狸橙数字角标。 */
@Composable
fun AttentionCountBadge(count: Int, modifier: Modifier = Modifier) {
    if (count <= 0) return
    val colors = Palette.colors
    Box(
        modifier = modifier
            .heightIn(min = 18.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(colors.attDot)
            .padding(horizontal = 5.5.dp, vertical = 1.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = if (count > 99) "99+" else count.toString(),
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold).tabular,
            color = Color.White,
        )
    }
}

/** 五种电脑连接状态枚举，与 iOS/桌面端 1:1 对齐。 */
enum class HostLinkVisual { Online, Connecting, Reconnecting, Failed, Offline }

/** 五种电脑连接状态灯（在线绿点 / 连接中蓝脉冲 / 重连中琥珀脉冲 / 失败红点 / 离线灰空心圈，脉冲锁定 30 fps）。 */
@Composable
fun ConnectionStatusDot(
    state: HostLinkVisual,
    modifier: Modifier = Modifier,
    size: Dp = 8.dp,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val pulsing = (state == HostLinkVisual.Connecting || state == HostLinkVisual.Reconnecting) &&
        remember(context) { isSystemAnimationEnabled(context) }
    val timeMsState = remember30FpsTimeMsState(active = pulsing)

    Canvas(modifier = modifier.size(size + 6.dp)) {
        val pulse = if (pulsing) {
            val raw = quantizedCyclePhase(elapsedMs = timeMsState.value, periodMs = 1300L, range = 1f)
            FastOutSlowInEasing.transform(raw)
        } else {
            0f
        }
        val center = Offset(this.size.width / 2f, this.size.height / 2f)
        val r = size.toPx() / 2f
        when (state) {
            HostLinkVisual.Online -> {
                drawCircle(color = colors.online, radius = r, center = center)
            }
            HostLinkVisual.Connecting -> {
                val c = colors.ink3
                if (pulsing) {
                    drawCircle(color = c.copy(alpha = (1f - pulse) * 0.45f), radius = r + pulse * r * 1.4f, center = center)
                }
                drawCircle(color = c, radius = r, center = center)
            }
            HostLinkVisual.Reconnecting -> {
                val c = colors.limitWarn
                if (pulsing) {
                    drawCircle(color = c.copy(alpha = (1f - pulse) * 0.45f), radius = r + pulse * r * 1.4f, center = center)
                }
                drawCircle(color = c, radius = r, center = center)
            }
            HostLinkVisual.Failed -> {
                drawCircle(color = colors.dangerStrong, radius = r, center = center)
            }
            HostLinkVisual.Offline -> {
                drawCircle(
                    color = colors.faint,
                    radius = r - 0.8.dp.toPx(),
                    center = center,
                    style = Stroke(width = 1.6.dp.toPx()),
                )
            }
        }
    }
}

/** Plan 进度环（蓝环 + 3/5）。 */
@Composable
fun PlanProgressRing(
    completed: Int,
    total: Int,
    modifier: Modifier = Modifier,
    size: Dp = 14.dp,
    showLabel: Boolean = true,
) {
    if (total <= 0) return
    val colors = Palette.colors
    val ratio = (completed.toFloat() / total.toFloat()).coerceIn(0f, 1f)
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Canvas(modifier = Modifier.size(size)) {
            val stroke = 2.dp.toPx()
            val inset = stroke / 2f
            val arcSize = Size(this.size.width - stroke, this.size.height - stroke)
            drawArc(
                color = colors.ringTrack,
                startAngle = 0f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = arcSize,
                style = Stroke(width = stroke),
            )
            drawArc(
                color = if (completed >= total) colors.ok else colors.fox,
                startAngle = -90f,
                sweepAngle = 360f * ratio,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = arcSize,
                style = Stroke(width = stroke, cap = StrokeCap.Round),
            )
        }
        if (showLabel) {
            Text(
                text = "$completed/$total",
                style = YuyuType.facts.tabular,
                color = colors.ink3,
            )
        }
    }
}

/** Workflow 分段进度环状态。 */
enum class SegmentStepState { Done, Running, Waiting, Failed, Pending }

/**
 * A workflow's progress: one round dash for each step, from the top and clockwise. Green is done,
 * orange is at work or waits for the user, red is stuck and grey is the rest.
 */
@Composable
fun WorkflowSegmentedRing(
    steps: List<SegmentStepState>,
    modifier: Modifier = Modifier,
    size: Dp = 26.dp,
    strokeWidth: Dp = 3.dp,
) {
    val colors = Palette.colors
    val shown = steps.ifEmpty { listOf(SegmentStepState.Pending) }
    Canvas(modifier = modifier.size(size)) {
        val outer = this.size.minDimension / 2f
        // With many steps the dashes get thinner, so that they stay apart.
        val sw = minOf(strokeWidth.toPx(), 0.55f * 2f * PI.toFloat() * outer / shown.size)
        val radius = outer - sw / 2f
        val segment = 360f / shown.size
        // A round end reaches past its dash, and the gap makes up for two of them.
        val end = Math.toDegrees((sw / 2f / radius).toDouble()).toFloat()
        val gap = if (shown.size == 1) 0f else 2f * end + minOf(8f, segment * 0.3f)
        shown.forEachIndexed { index, state ->
            drawArc(
                color = when (state) {
                    SegmentStepState.Done -> colors.ok
                    SegmentStepState.Running, SegmentStepState.Waiting -> colors.fox
                    SegmentStepState.Failed -> colors.dangerStrong
                    SegmentStepState.Pending -> colors.ringTrack
                },
                startAngle = -90f + index * segment + gap / 2f,
                sweepAngle = segment - gap,
                useCenter = false,
                topLeft = Offset(center.x - radius, center.y - radius),
                size = Size(radius * 2f, radius * 2f),
                style = Stroke(width = sw, cap = StrokeCap.Round),
            )
        }
    }
}

/**
 * Single or concentric plan-limit rings (outer to inner per window).
 *
 * [ratios] always carry used shares (`0f..1f`) so severity colors stay anchored to usage
 * (`<70%` blue, `70..89%` amber, `>=90%` red). When [showRemaining] is true, the arc sweep
 * reflects the remaining share (`1f - ratio`).
 */
@Composable
fun ConcentricLimitRings(
    ratios: List<Float>,
    modifier: Modifier = Modifier,
    size: Dp = 44.dp,
    strokeWidth: Dp = 4.5.dp,
    showRemaining: Boolean = false,
) {
    val colors = Palette.colors
    val safeRatios = if (ratios.isEmpty()) listOf(0f) else ratios.take(4)
    Canvas(modifier = modifier.size(size)) {
        val sw = strokeWidth.toPx()
        val gap = 2.5.dp.toPx()
        safeRatios.forEachIndexed { idx, raw ->
            val used = raw.coerceIn(0f, 1f)
            val display = if (showRemaining) (1f - used).coerceIn(0f, 1f) else used
            val inset = sw / 2f + idx * (sw + gap)
            val diameter = this.size.minDimension - inset * 2f
            if (diameter <= 4f) return@forEachIndexed
            val arcColor = when {
                used >= 0.90f -> colors.limitBad
                used >= 0.70f -> colors.limitWarn
                else -> colors.limitOk
            }
            drawArc(
                color = colors.ringTrack,
                startAngle = 0f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = Size(diameter, diameter),
                style = Stroke(width = sw),
            )
            if (display > 0f) {
                drawArc(
                    color = arcColor,
                    startAngle = -90f,
                    sweepAngle = 360f * display,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(diameter, diameter),
                    style = Stroke(width = sw, cap = StrokeCap.Round),
                )
            }
        }
    }
}

/** The color a context has when [share] of it is used. */
@Composable
internal fun contextColor(share: Float): Color {
    val colors = Palette.colors
    return when {
        share >= 0.95f -> colors.usageRed
        share >= 0.80f -> colors.usageOrange
        share >= 0.50f -> colors.usageBlue
        else -> colors.usageGreen
    }
}

/** 上下文占用四档色饼图（<50% 绿，<80% 蓝，<95% 橙，≥95% 红）。 */
@Composable
fun ContextPie(
    fraction: Float,
    modifier: Modifier = Modifier,
    size: Dp = 14.dp,
) {
    val clamped = fraction.coerceIn(0f, 1f)
    val fill = contextColor(clamped)
    Canvas(modifier = modifier.size(size)) {
        drawCircle(color = fill.copy(alpha = 0.20f))
        if (clamped > 0f) {
            drawArc(
                color = fill,
                startAngle = -90f,
                sweepAngle = 360f * clamped,
                useCenter = true,
            )
        }
    }
}

/** Kettu 按钮变体：主操作蓝浅底蓝字、墨色实心、危险红底红字、次级浅灰底、透明。 */
enum class YuyuButtonStyle { Primary, InkFill, Danger, Subtle, Ghost }

@Composable
fun YuyuButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: YuyuButtonStyle = YuyuButtonStyle.Primary,
    icon: YuyuIcon? = null,
    enabled: Boolean = true,
    compact: Boolean = false,
    loading: Boolean = false,
    maxLines: Int = 1,
    textAlign: TextAlign = TextAlign.Center,
) {
    val colors = Palette.colors
    val bg = when (style) {
        YuyuButtonStyle.Primary -> colors.primaryBg
        YuyuButtonStyle.InkFill -> colors.inkFill
        YuyuButtonStyle.Danger -> colors.dangerTint
        YuyuButtonStyle.Subtle -> colors.subtle
        YuyuButtonStyle.Ghost -> Color.Transparent
    }
    val fg = when (style) {
        YuyuButtonStyle.Primary -> colors.primaryInk
        YuyuButtonStyle.InkFill -> colors.onFill
        YuyuButtonStyle.Danger -> colors.dangerStrong
        YuyuButtonStyle.Subtle -> colors.ink
        YuyuButtonStyle.Ghost -> colors.ink2
    }
    val border = when (style) {
        YuyuButtonStyle.Danger -> BorderStroke(0.5.dp, colors.dangerBorder)
        else -> null
    }
    val radii = Palette.radii
    val buttonRadius = if (radii.hasCustomRadius) {
        if (compact) (radii.control * 0.8).coerceIn(0.0, 20.0).dp else radii.control.dp
    } else {
        if (compact) 8.dp else 12.dp
    }
    val shape = RoundedCornerShape(buttonRadius)
    val press = rememberAskingPress()
    val busy = loading || press.shows
    val interactive = enabled && !busy && !answersPaused()
    val pauseAlpha = answerPauseAlpha()
    val containerColor = if (enabled) {
        bg.copy(alpha = bg.alpha * pauseAlpha)
    } else when (style) {
        YuyuButtonStyle.InkFill -> colors.subtle
        YuyuButtonStyle.Ghost -> Color.Transparent
        else -> bg.copy(alpha = bg.alpha * 0.45f)
    }
    val contentColor = if (enabled) {
        fg.copy(alpha = pauseAlpha)
    } else {
        colors.ink3
    }
    val labelLines = if (LocalWholeButtonLabels.current) Int.MAX_VALUE else maxLines
    val allowMultiLine = labelLines > 1

    Surface(
        modifier = modifier
            .yuyuPressScale(pressedScale = 0.97f, enabled = interactive)
            .heightIn(min = if (compact) 32.dp else 44.dp)
            .clip(shape)
            .clickable(enabled = interactive) { press.run(onClick) },
        shape = shape,
        color = containerColor,
        border = border,
    ) {
        Row(
            modifier = Modifier.padding(
                horizontal = if (compact) 11.dp else 16.dp,
                vertical = if (compact) 6.dp else 10.dp,
            ),
            horizontalArrangement = if (textAlign == TextAlign.Start) Arrangement.Start else Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (busy) {
                DotMatrix(
                    size = if (compact) 13.dp else 15.dp,
                    color = contentColor,
                    animated = true,
                )
                Spacer(Modifier.width(6.dp))
            } else if (icon != null) {
                YuyuIconView(
                    icon = icon,
                    size = if (compact) 15.dp else 18.dp,
                    tint = contentColor,
                )
                Spacer(Modifier.width(6.dp))
            }
            Text(
                text = text,
                style = if (compact) YuyuType.buttonSmall else YuyuType.button,
                color = contentColor,
                textAlign = textAlign,
                softWrap = allowMultiLine,
                maxLines = labelLines,
                overflow = if (allowMultiLine) TextOverflow.Clip else TextOverflow.Ellipsis,
            )
        }
    }
}

data class YuyuSegmentIcon(val icon: YuyuIcon, val description: String, val wrappedLabel: String? = null)

private val SegmentedStretchEasing = CubicBezierEasing(0.25f, 0.9f, 0.3f, 1.0f)

private suspend fun AwaitPointerEventScope.releasedSegment(count: Int, onDragStart: () -> Unit): Int? {
    fun cell(point: Offset): Int? =
        if (point.x >= 0f && point.x < size.width && point.y >= 0f && point.y < size.height) {
            (point.x * count / size.width).toInt()
        } else null

    val down = awaitFirstDown(requireUnconsumed = false)
    var axis: Orientation? = null
    while (true) {
        // Up can carry a new position. Let the child's clickable handle only same-cell taps.
        val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull() ?: return null
        if (change.id != down.id || change.isConsumed) return null
        if (!change.pressed) {
            val hit = cell(change.position)
            if (axis == null && hit != null && hit == cell(down.position)) return null
            change.consume()
            return hit.takeIf { axis == Orientation.Horizontal }
        }

        if (axis == null) {
            val delta = change.position - down.position
            if (maxOf(abs(delta.x), abs(delta.y)) >= viewConfiguration.touchSlop) {
                axis = if (abs(delta.x) > abs(delta.y)) Orientation.Horizontal else Orientation.Vertical
                if (axis == Orientation.Horizontal) onDragStart()
            }
        }
        if (axis == Orientation.Horizontal) {
            change.consume()
        } else if (awaitPointerEvent(PointerEventPass.Final).changes.any { it.isConsumed }) {
            return null
        }
    }
}

/**
 * 柔和中性分段滑块控件：
 * - 独立指示胶囊采用前缘领先拉伸（前缘 155ms / 后缘 225ms），支持按下微缩与水平拖拽切换；
 * - 尊重系统动画时长缩放设置（关闭动画时零位移瞬时切换）并带触觉反馈。
 */
@Composable
fun <T> YuyuSegmentedControl(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    icons: Map<T, YuyuSegmentIcon>? = null,
    spinner: T? = null,
    enabled: Boolean = true,
    gestureKey: Any? = null,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val context = LocalContext.current
    val density = LocalDensity.current
    val animationsEnabled = remember(context) { isSystemAnimationEnabled(context) }
    val count = options.size.coerceAtLeast(1)
    val selectedIndex = options.indexOfFirst { it.first == selected }.coerceAtLeast(0)
    val itemHorizontalPadding = if (icons != null || options.size >= 5) 4.dp else 8.dp
    val labelSize = if (icons != null) 15.sp else YuyuType.buttonSmall.fontSize
    val labelHeight = with(density) { (labelSize * 1.3f).toDp() }
    val trackHeight = if (icons == null) 32.dp else maxOf(44.dp, labelHeight * 2 + 4.dp)
    val measurer = if (icons != null) rememberTextMeasurer() else null
    val thumbShape = RoundedCornerShape(9.dp)

    val latestOptions by rememberUpdatedState(options)
    val latestSelected by rememberUpdatedState(selected)
    val latestOnSelect by rememberUpdatedState(onSelect)

    var pressedCount by remember { mutableStateOf(0) }
    var dragging by remember { mutableStateOf(false) }
    val isPressed = pressedCount > 0 || dragging
    val thumbScale by animateFloatAsState(
        targetValue = if (isPressed && animationsEnabled) 0.965f else 1f,
        animationSpec = tween(
            durationMillis = if (animationsEnabled) 130 else 0,
            easing = SegmentedStretchEasing,
        ),
        label = "segmentedThumbScale",
    )

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(11.dp))
            .background(colors.subtle)
            .padding(2.dp),
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxWidth()
                .height(trackHeight)
                .pointerInput(count, enabled, if (icons == null) null else selected, gestureKey) {
                    if (!enabled || count <= 1) return@pointerInput
                    // An icon picker may change a live page. Crossing a cell is never a commit.
                    if (icons != null || gestureKey != null) {
                        awaitEachGesture {
                            val hit = try {
                                releasedSegment(count) { dragging = true }
                            } finally {
                                dragging = false
                            } ?: return@awaitEachGesture
                            val next = latestOptions.getOrNull(hit)?.first
                            if (next != null && next != latestSelected) {
                                haptics.segmentTick()
                                latestOnSelect(next)
                            }
                        }
                        return@pointerInput
                    }
                    detectHorizontalDragGestures(
                        onDragStart = { offset ->
                            dragging = true
                            val trackW = size.width.toFloat()
                            if (trackW > 0f) {
                                val hit = ((offset.x / trackW) * count).toInt().coerceIn(0, count - 1)
                                val next = latestOptions.getOrNull(hit)?.first
                                if (next != null && next != latestSelected) {
                                    haptics.segmentTick()
                                    latestOnSelect(next)
                                }
                            }
                        },
                        onDragEnd = { dragging = false },
                        onDragCancel = { dragging = false },
                        onHorizontalDrag = { change, _ ->
                            val trackW = size.width.toFloat()
                            if (trackW > 0f) {
                                val hit = ((change.position.x / trackW) * count).toInt().coerceIn(0, count - 1)
                                val next = latestOptions.getOrNull(hit)?.first
                                if (next != null && next != latestSelected) {
                                    haptics.segmentTick()
                                    latestOnSelect(next)
                                }
                            }
                        },
                    )
                },
        ) {
            val trackWidthPx = with(density) { maxWidth.toPx() }
            val segmentWidthPx = if (count > 0) trackWidthPx / count else 0f
            val labelStyle = YuyuType.buttonSmall.copy(fontSize = labelSize, fontWeight = FontWeight.SemiBold)
            val cell = maxWidth / count - itemHorizontalPadding * 2
            val cellWidthPx = segmentWidthPx.roundToInt() - with(density) { itemHorizontalPadding.roundToPx() * 2 }
            val widest = remember(measurer, options, labelStyle, density) {
                options.maxOfOrNull { measurer?.measure(it.second, style = labelStyle)?.size?.width ?: 0 } ?: 0
            }
            val showIcons = icons != null && with(density) { widest.toDp() } + 23.dp <= cell
            val wordWidth = remember(measurer, options, labelStyle, density) {
                if (measurer == null) 0 else options.flatMap { it.second.split(' ') }.maxOfOrNull {
                    val word = if (it.all { c -> c.code > 255 }) it.take(2) else it
                    measurer.measure(word, style = labelStyle).size.width
                } ?: 0
            }
            val fit = if (wordWidth == 0) 1f else (with(density) { cell.toPx() } / wordWidth).coerceIn(0.5f, 1f)
            val targetLeftPx = segmentWidthPx * selectedIndex
            val targetRightPx = segmentWidthPx * (selectedIndex + 1)

            val pillLeft = remember { Animatable(targetLeftPx) }
            val pillRight = remember { Animatable(targetRightPx) }
            var initialized by remember { mutableStateOf(false) }
            var lastTrackWidthPx by remember { mutableFloatStateOf(trackWidthPx) }
            var lastCount by remember { mutableStateOf(count) }

            LaunchedEffect(selectedIndex, trackWidthPx, count, animationsEnabled) {
                val layoutChanged = !initialized || abs(trackWidthPx - lastTrackWidthPx) > 0.5f || count != lastCount
                lastTrackWidthPx = trackWidthPx
                lastCount = count
                if (layoutChanged || !animationsEnabled) {
                    pillLeft.snapTo(targetLeftPx)
                    pillRight.snapTo(targetRightPx)
                    initialized = true
                    return@LaunchedEffect
                }
                val movingRight = targetLeftPx > pillLeft.value + 0.5f
                val movingLeft = targetLeftPx < pillLeft.value - 0.5f
                val leftDuration = when {
                    movingLeft -> 155
                    movingRight -> 225
                    else -> 180
                }
                val rightDuration = when {
                    movingRight -> 155
                    movingLeft -> 225
                    else -> 180
                }
                // 前缘 155ms 先行伸出、后缘 225ms 紧随收拢，形成利落拉伸手感。
                launch {
                    pillLeft.animateTo(
                        targetValue = targetLeftPx,
                        animationSpec = tween(durationMillis = leftDuration, easing = SegmentedStretchEasing),
                    )
                }
                launch {
                    pillRight.animateTo(
                        targetValue = targetRightPx,
                        animationSpec = tween(durationMillis = rightDuration, easing = SegmentedStretchEasing),
                    )
                }
            }

            if (options.isNotEmpty() && trackWidthPx > 0f) {
                val widthDp = with(density) { (pillRight.value - pillLeft.value).coerceAtLeast(0f).toDp() }
                Box(
                    modifier = Modifier
                        .offset { IntOffset(pillLeft.value.roundToInt(), 0) }
                        .width(widthDp)
                        .fillMaxHeight()
                        .graphicsLayer {
                            scaleX = thumbScale
                            scaleY = thumbScale
                        }
                        .yuyuRaised(
                            raise = YuyuRaise.Card,
                            shape = thumbShape,
                            fill = colors.raised,
                        ),
                )
            }

            // Replace pressed click targets along with the drag detector, keeping the animated thumb.
            key(gestureKey) {
                Row(
                    modifier = Modifier.fillMaxSize(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    options.forEach { (value, label) ->
                        val isSelected = value == selected
                        val interactionSource = remember { MutableInteractionSource() }
                        val itemPressed by interactionSource.collectIsPressedAsState()
                        DisposableEffect(itemPressed) {
                            if (itemPressed) {
                                pressedCount += 1
                            }
                            onDispose {
                                if (itemPressed) {
                                    pressedCount = (pressedCount - 1).coerceAtLeast(0)
                                }
                            }
                        }
                        val textColor by animateColorAsState(
                            targetValue = if (isSelected) colors.ink else colors.ink2,
                            animationSpec = tween(durationMillis = if (animationsEnabled) 140 else 0),
                            label = "segmentedItemText",
                        )
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
                                .clip(thumbShape)
                                .semantics {
                                    role = Role.Tab
                                    this.selected = isSelected
                                    icons?.get(value)?.let {
                                        stateDescription = if (spinner == value) YuyuStrings.t("Loading") else it.description
                                    }
                                }
                                .clickable(
                                    enabled = enabled,
                                    interactionSource = interactionSource,
                                    indication = null,
                                ) {
                                    if (value != selected) {
                                        haptics.segmentTick()
                                    }
                                    onSelect(value)
                                }
                                .padding(horizontal = itemHorizontalPadding),
                            contentAlignment = Alignment.Center,
                        ) {
                            val style = labelStyle.copy(
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                            )
                            if (icons == null) {
                                Text(label, style = style, color = textColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            } else {
                                val ink = textColor.copy(alpha = if (enabled || spinner != null) 1f else 0.5f)
                                val loading = spinner == value
                                val icon = icons[value]?.icon
                                val line = with(density) {
                                    val room = if (loading && !showIcons) (trackHeight - 13.dp) / 2 else labelHeight
                                    minOf(labelHeight, room).toSp()
                                }
                                val wrapped = icons[value]?.wrappedLabel?.takeIf {
                                    !showIcons && measurer != null &&
                                        measurer.measure(label, style, softWrap = false).size.width > cellWidthPx
                                }
                                val text: @Composable () -> Unit = {
                                    if (wrapped != null) BasicText(
                                        wrapped,
                                        modifier = Modifier.clearAndSetSemantics { this.text = AnnotatedString(label) },
                                        // A fixed line height can still overflow after the text fits, especially under the dots.
                                        style = style.copy(color = ink, textAlign = TextAlign.Center, lineHeight = 1.2.em),
                                        softWrap = false, maxLines = 2,
                                        autoSize = TextAutoSize.StepBased(
                                            minFontSize = labelSize * 0.5f, maxFontSize = labelSize,
                                        ),
                                    ) else Text(
                                        label, style = style.copy(fontSize = labelSize * fit, lineHeight = line), color = ink,
                                        textAlign = TextAlign.Center, maxLines = 2,
                                    )
                                }
                                if (showIcons && icon != null) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        if (loading) DotMatrix(size = 17.dp, color = ink)
                                        else YuyuIconView(icon = icon, size = 17.dp, tint = ink)
                                        text()
                                    }
                                } else {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        if (loading) DotMatrix(size = 13.dp, color = ink)
                                        text()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Raised surface card (`18.dp` corners, `0.5.dp` calibrated hairline ring, soft contact shadow). */
@Composable
fun YuyuCard(
    modifier: Modifier = Modifier,
    backgroundColor: Color = Palette.colors.card,
    borderColor: Color = Color.Unspecified,
    cornerRadius: Dp = 18.dp,
    padding: PaddingValues = PaddingValues(14.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = Palette.colors
    val radii = Palette.radii
    val effectiveRadius = if (radii.hasCustomRadius && cornerRadius == 18.dp) radii.card.dp else cornerRadius
    val shape = RoundedCornerShape(effectiveRadius)
    val resolvedBorder = if (borderColor == colors.line) Color.Unspecified else borderColor
    Column(
        modifier = modifier
            .yuyuRaised(
                raise = YuyuRaise.Card,
                shape = shape,
                fill = backgroundColor,
                borderColor = resolvedBorder,
            )
            .padding(padding),
        content = content,
    )
}

private val AccountAvatarGradientTop = Color(0xFF3B4552)
private val AccountAvatarGradientBottom = Color(0xFF1A212A)

/**
 * Unified circular account avatar: renders cached photos synchronously on frame 1, shows a
 * neutral same-size placeholder on cold loads, retains the same account's current photo while a
 * replacement loads, and falls back to the slate gradient initial or person glyph when absent or
 * unavailable.
 */
@Composable
fun AccountAvatar(
    name: String?,
    avatarUrl: String?,
    size: Dp,
    modifier: Modifier = Modifier,
    accountId: String? = null,
) {
    val colors = Palette.colors
    val initial = name?.trim()?.firstOrNull()?.uppercaseChar()?.toString()
    val attached = AccountAvatarRegistry.isAttached()
    val state = AccountAvatarRegistry.resolve(rawUrl = avatarUrl, accountId = accountId)
    val showNeutral = attached && (state is AccountAvatarDisplayState.Ready || state is AccountAvatarDisplayState.Loading)
    val rimColor = if (attached && state is AccountAvatarDisplayState.Loading) {
        colors.lineSubtle
    } else {
        Color.White.copy(alpha = 0.18f)
    }
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .then(
                if (showNeutral) {
                    Modifier.background(colors.subtle)
                } else {
                    Modifier.background(
                        Brush.verticalGradient(
                            listOf(AccountAvatarGradientTop, AccountAvatarGradientBottom),
                        ),
                    )
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (!showNeutral) {
            if (initial != null) {
                Text(
                    text = initial,
                    fontSize = with(LocalDensity.current) {
                        minOf((size.value * 0.42f).sp.toDp(), size * 0.56f).toSp()
                    },
                    lineHeight = 1.2.em,
                    maxLines = 1,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                )
            } else {
                YuyuIconView(
                    icon = YuyuIcon.User,
                    size = size * 0.46f,
                    tint = Color.White,
                )
            }
        }
        AccountAvatarPhoto(
            avatarUrl = avatarUrl,
            contentDescription = name,
            modifier = Modifier
                .fillMaxSize()
                .clip(CircleShape),
            accountId = accountId,
        )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .border(0.5.dp, rimColor, CircleShape),
        )
    }
}

/** Maps a normalized `[0f, 1f]` track fraction to the nearest discrete index in `0 until steps`. */
internal fun stepIndexForFraction(fraction: Float, steps: Int): Int {
    val lastIndex = (steps - 1).coerceAtLeast(1)
    return (fraction.coerceIn(0f, 1f) * lastIndex).roundToInt().coerceIn(0, lastIndex)
}

/**
 * Discrete stepped Kettu slider (`4.dp` rounded track, `6.dp` step detents, `22.dp` white raised
 * thumb with `0.92f` press scale, tap + horizontal drag support, and semantic segment ticks).
 */
@Composable
fun YuyuStepSlider(
    value: Int,
    steps: Int,
    onValueChange: (Int) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()

    val safeSteps = steps.coerceAtLeast(2)
    val lastIndex = safeSteps - 1
    val clampedValue = value.coerceIn(0, lastIndex)
    val currentValue by rememberUpdatedState(clampedValue)
    val currentOnValueChange by rememberUpdatedState(onValueChange)

    val interactionSource = remember { MutableInteractionSource() }
    val thumbSize = 22.dp
    val thumbFraction by animateFloatAsState(
        targetValue = clampedValue.toFloat() / lastIndex.toFloat(),
        animationSpec = spring(dampingRatio = 0.82f, stiffness = 620f),
        label = "yuyuStepSliderThumb",
    )

    BoxWithConstraints(
        modifier = modifier
            .height(36.dp)
            .alpha(if (enabled) 1f else 0.45f)
            .semantics {
                progressBarRangeInfo = ProgressBarRangeInfo(
                    current = clampedValue.toFloat(),
                    range = 0f..lastIndex.toFloat(),
                    steps = (safeSteps - 2).coerceAtLeast(0),
                )
                if (enabled) {
                    setProgress { target ->
                        val next = target.roundToInt().coerceIn(0, lastIndex)
                        if (next != currentValue) {
                            haptics.segmentTick()
                            currentOnValueChange(next)
                            true
                        } else {
                            false
                        }
                    }
                }
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        val thumbRadiusPx = with(density) { (thumbSize / 2).toPx() }
        val trackWidthPx = (constraints.maxWidth.toFloat() - thumbRadiusPx * 2f).coerceAtLeast(1f)
        val dragThresholdPx = with(density) { 4.dp.toPx() }

        fun stepForX(x: Float): Int =
            stepIndexForFraction((x - thumbRadiusPx) / trackWidthPx, safeSteps)

        Box(
            modifier = Modifier
                .fillMaxSize()
                .then(
                    if (enabled) {
                        Modifier.pointerInput(trackWidthPx, safeSteps) {
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = false)
                                val press = PressInteraction.Press(down.position)
                                scope.launch { interactionSource.emit(press) }
                                val touchSlop = viewConfiguration.touchSlop
                                var dragging = false
                                var cancelledByScroll = false
                                var activeStep = currentValue
                                try {
                                    while (true) {
                                        val event = awaitPointerEvent()
                                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                        if (!change.pressed) {
                                            if (!cancelledByScroll && !dragging && !change.isConsumed) {
                                                change.consume()
                                                val tappedStep = stepForX(change.position.x)
                                                if (tappedStep != activeStep) {
                                                    activeStep = tappedStep
                                                    haptics.segmentTick()
                                                    currentOnValueChange(tappedStep)
                                                }
                                            }
                                            break
                                        }
                                        val dx = change.position.x - down.position.x
                                        val dy = change.position.y - down.position.y
                                        if (!dragging) {
                                            if (abs(dy) > touchSlop && abs(dy) > abs(dx)) {
                                                cancelledByScroll = true
                                                break
                                            }
                                            if (abs(dx) > dragThresholdPx) {
                                                dragging = true
                                                change.consume()
                                                val nextStep = stepForX(change.position.x)
                                                if (nextStep != activeStep) {
                                                    activeStep = nextStep
                                                    haptics.segmentTick()
                                                    currentOnValueChange(nextStep)
                                                }
                                            }
                                        } else {
                                            change.consume()
                                            val nextStep = stepForX(change.position.x)
                                            if (nextStep != activeStep) {
                                                activeStep = nextStep
                                                haptics.segmentTick()
                                                currentOnValueChange(nextStep)
                                            }
                                        }
                                    }
                                } finally {
                                    scope.launch {
                                        interactionSource.emit(
                                            if (cancelledByScroll) {
                                                PressInteraction.Cancel(press)
                                            } else {
                                                PressInteraction.Release(press)
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    } else {
                        Modifier
                    },
                ),
            contentAlignment = Alignment.CenterStart,
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val trackH = 4.dp.toPx()
                val trackTop = (size.height - trackH) / 2f
                val corner = CornerRadius(trackH / 2f, trackH / 2f)
                val startX = thumbRadiusPx
                val endX = (size.width - thumbRadiusPx).coerceAtLeast(startX)
                val span = (endX - startX).coerceAtLeast(1f)
                val activeWidth = (span * thumbFraction).coerceIn(0f, span)

                // Inactive track
                drawRoundRect(
                    color = colors.track,
                    topLeft = Offset(startX, trackTop),
                    size = Size(span, trackH),
                    cornerRadius = corner,
                )
                // Active track fill
                if (activeWidth > 0.5f) {
                    drawRoundRect(
                        color = colors.control,
                        topLeft = Offset(startX, trackTop),
                        size = Size(activeWidth, trackH),
                        cornerRadius = corner,
                    )
                }
                // Discrete 6.dp step detents
                val dotRadius = 3.dp.toPx()
                val innerDotRadius = 1.6.dp.toPx()
                val centerY = size.height / 2f
                val inactiveInnerColor = colors.ink3.copy(alpha = if (colors.isDark) 0.34f else 0.22f)
                for (i in 0..lastIndex) {
                    val x = startX + span * (i.toFloat() / lastIndex.toFloat())
                    val isActive = i <= clampedValue
                    drawCircle(
                        color = if (isActive) colors.control else colors.track,
                        radius = dotRadius,
                        center = Offset(x, centerY),
                    )
                    if (!isActive) {
                        drawCircle(
                            color = inactiveInnerColor,
                            radius = innerDotRadius,
                            center = Offset(x, centerY),
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .offset {
                        IntOffset((trackWidthPx * thumbFraction).roundToInt(), 0)
                    }
                    .size(thumbSize)
                    .yuyuPressScale(
                        pressedScale = 0.92f,
                        enabled = enabled,
                        interactionSource = interactionSource,
                    )
                    .yuyuRaised(
                        raise = YuyuRaise.Control,
                        shape = CircleShape,
                        fill = Color.White,
                    ),
            )
        }
    }
}

/** 分组小标题（灰色 13.5sp，可带右侧数量或操作）。 */
@Composable
fun YuyuSectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    count: Int? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = if (count != null) "$title  $count" else title,
            style = if (count != null) YuyuType.section.tabular else YuyuType.section,
            color = colors.ink3,
            modifier = Modifier.weight(1f),
        )
        trailing?.invoke()
    }
}

/** 小标签胶囊。 */
@Composable
fun YuyuTag(
    text: String,
    color: Color = Palette.colors.info,
    background: Color = Palette.colors.infoTint,
    modifier: Modifier = Modifier,
    borderColor: Color? = null,
) {
    val shape = RoundedCornerShape(6.dp)
    Box(
        modifier = modifier
            .clip(shape)
            .background(background)
            .then(if (borderColor != null) Modifier.border(0.5.dp, borderColor, shape) else Modifier)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    ) {
        Text(
            text = text,
            style = YuyuType.tag,
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

internal const val TOAST_DEFAULT_DURATION_MS: Long = 2_600L
internal const val TOAST_ACTION_DURATION_MS: Long = 4_500L
internal const val TOAST_SCREEN_READER_ACTION_MIN_DURATION_MS: Long = 30_000L
internal const val TOAST_SCREEN_READER_TEXT_MIN_DURATION_MS: Long = 6_000L

/**
 * Computes how long a toast stays on screen before auto-dismissing.
 *
 * - Honors `AccessibilityManager.getRecommendedTimeoutMillis` on Android 10+ when longer than the
 *   default duration.
 * - Guarantees at least 30 seconds for actionable toasts (and 6 seconds for plain messages) while
 *   a screen reader is active, including on Android 8–9 where `getRecommendedTimeoutMillis` is
 *   unavailable.
 * - Preserves the 4.5s / 2.6s durations when no screen reader or extended system timeout is set.
 */
internal fun resolveToastDurationMs(
    hasAction: Boolean,
    screenReaderEnabled: Boolean,
    recommendedTimeoutMs: Int? = null,
): Long {
    val baseMs = if (hasAction) TOAST_ACTION_DURATION_MS else TOAST_DEFAULT_DURATION_MS
    val systemMs = recommendedTimeoutMs?.toLong()?.takeIf { it > 0L } ?: baseMs
    val floorMs = when {
        hasAction && screenReaderEnabled -> TOAST_SCREEN_READER_ACTION_MIN_DURATION_MS
        screenReaderEnabled -> TOAST_SCREEN_READER_TEXT_MIN_DURATION_MS
        else -> baseMs
    }
    return maxOf(baseMs, systemMs, floorMs)
}

/** Resolves the auto-dismiss timeout for [toast] using the system [AccessibilityManager]. */
internal fun resolveToastTimeoutMillis(
    context: Context,
    toast: YuyuToast,
): Long {
    val hasAction = toast.onAction != null && (toast.actionLabel != null || toast.actsOnTap)
    val baseMs = if (hasAction) TOAST_ACTION_DURATION_MS else TOAST_DEFAULT_DURATION_MS
    val am = runCatching { context.getSystemService(AccessibilityManager::class.java) }.getOrNull()
    val screenReaderEnabled = if (am != null && am.isEnabled) {
        am.isTouchExplorationEnabled || runCatching {
            am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_SPOKEN).isNotEmpty()
        }.getOrDefault(false)
    } else {
        false
    }
    val recommendedMs = if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val flags = if (hasAction) {
            AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS
        } else {
            AccessibilityManager.FLAG_CONTENT_TEXT
        }
        runCatching { am.getRecommendedTimeoutMillis(baseMs.toInt(), flags) }.getOrNull()
    } else {
        null
    }
    return resolveToastDurationMs(
        hasAction = hasAction,
        screenReaderEnabled = screenReaderEnabled,
        recommendedTimeoutMs = recommendedMs,
    )
}

/** 顶部悬浮提示 Toast（支持上滑或轻点快速收起，以及撤销等快捷操作）。 */
data class YuyuToast(
    val id: Long = System.nanoTime(),
    val message: String,
    val actionLabel: String? = null,
    val onAction: (() -> Unit)? = null,
    /** Says what is going on, so whoever shows it takes it away when that is over. */
    val staysUp: Boolean = false,
    /** Whether a tap anywhere on the message does [onAction], instead of putting the message away. */
    val actsOnTap: Boolean = false,
)

@Composable
fun YuyuToastBar(
    toast: YuyuToast,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    var upwardDrag by remember(toast.id) { mutableFloatStateOf(0f) }
    var actionTriggered by remember(toast.id) { mutableStateOf(false) }
    val hasAction = toast.actionLabel != null && toast.onAction != null
    val act: () -> Unit = {
        if (!actionTriggered) {
            actionTriggered = true
            onDismiss()
            toast.onAction?.invoke()
        }
    }
    val messageInteractionSource = remember(toast.id) { MutableInteractionSource() }
    val actionInteractionSource = remember(toast.id) { MutableInteractionSource() }
    val shape = RoundedCornerShape(16.dp)
    Surface(
        modifier = modifier
            .padding(horizontal = 16.dp)
            .yuyuShadow(
                elevation = 8.dp,
                shape = shape,
                ambientAlphaLight = 0.08f,
                spotAlphaLight = 0.16f,
                ambientAlphaDark = 0.34f,
                spotAlphaDark = 0.56f,
            )
            .draggable(
                orientation = Orientation.Vertical,
                state = rememberDraggableState { delta ->
                    if (delta < 0f) upwardDrag += -delta
                },
                onDragStopped = { velocity ->
                    if (upwardDrag > 24f || velocity < -400f) {
                        onDismiss()
                    }
                    upwardDrag = 0f
                },
            ),
        shape = shape,
        color = colors.toast,
        shadowElevation = 0.dp,
        border = BorderStroke(0.5.dp, colors.toastInk.copy(alpha = 0.14f)),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val messageClickLabel = if (toast.actsOnTap && toast.actionLabel != null) {
                toast.actionLabel
            } else {
                YuyuStrings.t("Dismiss")
            }
            val messageAction: () -> Unit = if (toast.actsOnTap) act else onDismiss
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clickable(
                        interactionSource = messageInteractionSource,
                        indication = null,
                        onClickLabel = messageClickLabel,
                        onClick = messageAction,
                    )
                    .clearAndSetSemantics {
                        liveRegion = LiveRegionMode.Polite
                        contentDescription = toast.message
                        onClick(label = messageClickLabel) {
                            messageAction()
                            true
                        }
                    }
                    .padding(
                        start = 14.dp,
                        top = 11.dp,
                        bottom = 11.dp,
                        end = if (hasAction) 6.dp else 14.dp,
                    ),
            ) {
                SelectionContainer {
                    Text(
                        text = toast.message,
                        style = YuyuType.buttonSmall,
                        color = colors.toastInk,
                        // Two at the usual text size; the largest needs the others.
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (hasAction) {
                val actionLabel = toast.actionLabel!!
                Box(
                    modifier = Modifier
                        .padding(end = 6.dp)
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .clickable(
                            interactionSource = actionInteractionSource,
                            indication = null,
                            role = Role.Button,
                            onClick = act,
                        )
                        .clearAndSetSemantics {
                            contentDescription = actionLabel
                            role = Role.Button
                            onClick(label = actionLabel) {
                                act()
                                true
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .indication(actionInteractionSource, LocalIndication.current)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = actionLabel,
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.toastInk,
                        )
                    }
                }
            }
        }
    }
}

/** External link confirmation dialog displaying the site's favicon, host, and full address. */
@Composable
fun LinkConfirmationDialog(
    url: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val allowedByPolicy = remember(url) { InstanceExternalLinkPolicy.canOpen(url) }
    val parsed = remember(url) { runCatching { java.net.URI(url) }.getOrNull() }
    val rawHost = parsed?.host?.takeIf { it.isNotBlank() }
    val displaySite = remember(rawHost) {
        rawHost?.let { if (it.startsWith("www.", ignoreCase = true)) it.drop(4) else it }
    }
    val lookalikeUser = parsed?.userInfo?.takeIf { it.isNotBlank() }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .background(colors.codeBlock),
                    contentAlignment = Alignment.Center,
                ) {
                    SiteIconBadge(
                        url = url,
                        size = 20.dp,
                        cornerRadius = 4.dp,
                        fallbackIcon = YuyuIcon.Globe,
                        fallbackTint = colors.ink2,
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (!allowedByPolicy) {
                            YuyuInstanceStrings.t("This is a public link, so it wasn’t opened.")
                        } else {
                            displaySite ?: YuyuStrings.t("Open this link?")
                        },
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (allowedByPolicy && displaySite != null) {
                        Text(
                            text = YuyuStrings.t("Open this link?"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SelectionContainer {
                    Text(
                        text = url,
                        style = YuyuType.code,
                        color = colors.ink2,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.codeBlock)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    )
                }
                if (allowedByPolicy && lookalikeUser != null && displaySite != null) {
                    Row(
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.AlertCircle, size = 14.dp, tint = colors.warning)
                        Text(
                            text = YuyuStrings.tf("This link goes to %@, not %@.", displaySite, lookalikeUser),
                            style = YuyuType.facts,
                            color = colors.warning,
                        )
                    }
                }
            }
        },
        confirmButton = {
            if (allowedByPolicy) {
                TextButton(onClick = onConfirm) {
                    Text(YuyuStrings.t("Open"), color = colors.control)
                }
            } else {
                TextButton(
                    onClick = {
                        clipboard.setText(AnnotatedString(url))
                        onDismiss()
                    },
                ) {
                    Text(YuyuInstanceStrings.t("Copy link"), color = colors.control)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(YuyuStrings.t(if (allowedByPolicy) "Cancel" else "Close"), color = colors.ink2)
            }
        },
    )
}

/**
 * Clean sunken Kettu text field for dialogs and forms (`12.dp` rounded `colors.subtle` fill with a
 * subtle focus hairline, replacing boxy Material outlined text fields).
 */
@Composable
fun YuyuDialogTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    enabled: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
) {
    val colors = Palette.colors
    val interactionSource = remember { MutableInteractionSource() }
    val focused by interactionSource.collectIsFocusedAsState()
    val borderColor by animateColorAsState(
        targetValue = if (focused) colors.control.copy(alpha = 0.55f) else colors.line,
        animationSpec = tween(durationMillis = 120),
        label = "dialogFieldBorder",
    )
    val shape = RoundedCornerShape(12.dp)

    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(shape)
            .background(colors.subtle, shape)
            .border(width = if (focused) 1.dp else 0.5.dp, color = borderColor, shape = shape)
            .padding(horizontal = 13.dp, vertical = 11.dp),
        enabled = enabled,
        singleLine = singleLine,
        minLines = minLines,
        maxLines = maxLines,
        textStyle = YuyuType.body.copy(color = if (enabled) colors.ink else colors.disabled),
        cursorBrush = SolidColor(colors.control),
        interactionSource = interactionSource,
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        decorationBox = { innerTextField ->
            Box(
                contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
            ) {
                if (value.isEmpty() && placeholder.isNotEmpty()) {
                    Text(
                        text = placeholder,
                        style = YuyuType.body,
                        color = colors.faint,
                        maxLines = if (singleLine) 1 else maxLines,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                innerTextField()
            }
        },
    )
}
