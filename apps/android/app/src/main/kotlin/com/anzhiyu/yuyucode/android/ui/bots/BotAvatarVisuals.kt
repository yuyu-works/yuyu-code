package com.anzhiyu.yuyucode.android.ui.bots

import android.content.Context
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.kit.model.BotAvatarOutfit
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** How much of a monster's own eyes the desktop draws, matching `EYE` in `geo.tsx`. */
internal const val GEO_EYE_SCALE = 0.76f

/**
 * Eye center and radius in the 512 grid, matching desktop `monsters.json`, and the center its pupil
 * rests at, matching `rig.ts`.
 */
internal data class GeoEyeRig(
    val x: Float,
    val y: Float,
    val radius: Float,
    val pupilX: Float,
    val pupilY: Float,
    /** The figure has no other eye. */
    val lone: Boolean = false,
)

/** Mouth center in the 512 grid, matching desktop `rig.ts`. */
internal data class GeoMouthRig(val x: Float, val y: Float)

/** Geometric face metadata: eye rigs, dizzy mouth placement, and trailing idle-mouth op count. */
internal data class GeoFaceRig(
    val eyes: List<GeoEyeRig>,
    val mouth: GeoMouthRig?,
    val ownMouthOpCount: Int,
)

/** Plush eye pair center and spacing in the 512 grid, matching desktop `rig.ts`. */
internal data class PlushFaceRig(val cx: Float, val cy: Float, val gap: Float)

internal enum class GeoEyeLayerKind {
    OPEN,
    SMILE_CLIP,
    ARC,
}

private val FIGURE_INK = Color(0xFF18161D)
private val FIGURE_PAPER = Color(0xFFFFFCF4)
private val FIGURE_LIGHT = Color(0xFFFFFFFF)
private val FIGURE_SHELL = Color(0xFFEFECE5)
private val FIGURE_BLUSH = Color(0xFFFF8FA3)

/**
 * Optional burst-overlay sink allowing overlapping hero containers (such as the Bots onboarding
 * trio) to lift particle overlays above sibling tiles without changing tile overlap order.
 */
internal val LocalBotBurstSink = staticCompositionLocalOf<((Any, BotFigureMotionController) -> Unit)?> { null }

private val GEO_FACE_RIGS: Map<String, GeoFaceRig> = mapOf(
    "fox" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(295.5f, 205f, 123f, 344f, 153.5f, lone = true),
        ),
        mouth = GeoMouthRig(208.05f, 353.5f),
        ownMouthOpCount = 1,
    ),
    "penguin" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(197f, 201.5f, 50.5f, 163f, 208.5f),
            GeoEyeRig(302.5f, 201.5f, 50.5f, 269f, 209.5f),
        ),
        mouth = GeoMouthRig(245.15f, 337.25f),
        ownMouthOpCount = 1,
    ),
    "turtle" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(200.5f, 268f, 52.5f, 218f, 264.5f),
            GeoEyeRig(316.5f, 268f, 53f, 296.5f, 264.5f),
        ),
        mouth = GeoMouthRig(257.15f, 355.65f),
        ownMouthOpCount = 1,
    ),
    "bear" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(190.5f, 217f, 60f, 198f, 182.5f),
            GeoEyeRig(320.5f, 217f, 60f, 315.5f, 182.5f),
        ),
        mouth = GeoMouthRig(254.75f, 345.8f),
        ownMouthOpCount = 1,
    ),
    "bat" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(179f, 266f, 68f, 212f, 273f),
            GeoEyeRig(335f, 266f, 68f, 366.5f, 250f),
        ),
        mouth = GeoMouthRig(256.5f, 386.75f),
        ownMouthOpCount = 2,
    ),
    "lamb" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(178.5f, 321f, 73f, 183f, 321f),
            GeoEyeRig(336f, 321f, 73f, 332.5f, 321f),
        ),
        mouth = null,
        ownMouthOpCount = 0,
    ),
    "owl" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(256f, 254f, 96f, 256f, 322f, lone = true),
        ),
        mouth = null,
        ownMouthOpCount = 0,
    ),
    "snail" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(180.5f, 95f, 53.5f, 204.5f, 96f),
            GeoEyeRig(346f, 113.5f, 49.5f, 322.5f, 112f),
        ),
        mouth = GeoMouthRig(249.65f, 293.65f),
        ownMouthOpCount = 1,
    ),
    "elephant" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(120f, 255f, 64.5f, 144.5f, 254.5f),
            GeoEyeRig(257.5f, 255f, 64f, 282f, 254f),
            GeoEyeRig(393.5f, 255f, 64f, 416f, 254f),
        ),
        mouth = null,
        ownMouthOpCount = 0,
    ),
    "rabbit" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(182f, 278f, 69.5f, 229f, 267f),
            GeoEyeRig(335f, 276.5f, 69f, 382f, 264.5f),
        ),
        mouth = GeoMouthRig(260f, 376.65f),
        ownMouthOpCount = 1,
    ),
    "lion" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(192.5f, 230.5f, 56f, 217.55f, 204.55f),
            GeoEyeRig(328f, 230.5f, 55f, 303.5f, 203.5f),
        ),
        mouth = GeoMouthRig(260.05f, 326.9f),
        ownMouthOpCount = 1,
    ),
    "whale" to GeoFaceRig(
        eyes = listOf(
            GeoEyeRig(185f, 235.5f, 67f, 154.5f, 221f),
            GeoEyeRig(331f, 254f, 67.5f, 300.5f, 239.5f),
        ),
        mouth = GeoMouthRig(241.35f, 370.6f),
        ownMouthOpCount = 1,
    ),
)

private val PLUSH_FACE_RIGS: Map<String, PlushFaceRig> = mapOf(
    "bat" to PlushFaceRig(256f, 240f, 70f),
    "lamb" to PlushFaceRig(256f, 258f, 74f),
    "owl" to PlushFaceRig(256f, 326f, 60f),
    "lion" to PlushFaceRig(256f, 262f, 70f),
    "penguin" to PlushFaceRig(256f, 266f, 70f),
    "bear" to PlushFaceRig(266f, 290f, 68f),
    "turtle" to PlushFaceRig(256f, 246f, 68f),
    "snail" to PlushFaceRig(256f, 334f, 64f),
    "rabbit" to PlushFaceRig(256f, 254f, 72f),
    "fox" to PlushFaceRig(268f, 266f, 72f),
    "elephant" to PlushFaceRig(256f, 266f, 62f),
    "whale" to PlushFaceRig(256f, 266f, 72f),
)

internal fun geoFaceRigFor(preset: BotAvatarPreset): GeoFaceRig =
    GEO_FACE_RIGS[preset.animalName] ?: GEO_FACE_RIGS.getValue("fox")

internal fun geoEyeRigsFor(preset: BotAvatarPreset): List<GeoEyeRig> =
    geoFaceRigFor(preset).eyes

internal fun plushFaceRigFor(preset: BotAvatarPreset): PlushFaceRig =
    PLUSH_FACE_RIGS[preset.animalName] ?: PLUSH_FACE_RIGS.getValue("fox")

/**
 * How far a pupil moves from where it rests, in the 512 grid. [look] is 1 while the eyes look at
 * something, which they do from the middle of the eye, and 0 at rest.
 */
internal fun geoPupilShift(rig: GeoEyeRig, state: FigureState, gazeX: Float, gazeY: Float, look: Float): Offset {
    var restX = rig.pupilX
    var restY = rig.pupilY
    if (state == FigureState.WORKING) {
        // At work the pupil rests lower and to the left; a lone eye's by the middle of the eye.
        restX = if (rig.lone) rig.x - rig.radius * 0.2f else rig.pupilX - rig.radius * 0.22f
        restY = if (rig.lone) rig.y + rig.radius * 0.32f else rig.pupilY + rig.radius * 0.3f
    }
    return Offset(
        x = (look * (rig.x - restX) + gazeX * rig.radius * 0.28f) * GEO_EYE_SCALE,
        y = (look * (rig.y - restY) + gazeY * rig.radius * 0.28f) * GEO_EYE_SCALE,
    )
}

/**
 * Identifies the primary geometric body layer (which carries the monster's body fill, patches, and
 * resting mouth ops at the tail) as distinct from the eye layers over it.
 */
internal fun isGeoBodyLayer(ops: List<FigureOp>): Boolean {
    val first = ops.firstOrNull()?.fill as? FigureTone.Role ?: return false
    return first.role == "body" && first.weight == 1f && first.rest == 0
}

/**
 * Classifies whether a `geo` figure layer from `bot-figures.json` represents an eye layer so
 * Android can animate gaze, blinks, and temporary interaction moods without altering the shared
 * cross-platform asset format.
 */
internal fun classifyGeoEyeLayer(ops: List<FigureOp>): GeoEyeLayerKind? {
    fun FigureTone?.isFixed(color: Color): Boolean = this is FigureTone.Fixed && this.color == color

    // At work a lid in the body's color lies over all but a lone eye as a fourth step.
    if ((ops.size == 3 || ops.size == 4) &&
        ops[0].fill.isFixed(FIGURE_PAPER) && ops[0].clips.isNotEmpty() &&
        ops[1].fill.isFixed(FIGURE_INK) && ops[1].clips.isNotEmpty() &&
        ops[2].fill.isFixed(FIGURE_PAPER) && ops[2].clips.isNotEmpty()
    ) {
        return GeoEyeLayerKind.OPEN
    }
    if (ops.size == 2 &&
        ops[0].fill.isFixed(FIGURE_PAPER) && ops[0].clips.isNotEmpty() &&
        ops[1].fill.isFixed(FIGURE_INK) && ops[1].clips.isNotEmpty()
    ) {
        return GeoEyeLayerKind.SMILE_CLIP
    }
    if (ops.size == 1 &&
        ops[0].fill == null &&
        ops[0].stroke.isFixed(FIGURE_INK) &&
        ops[0].style?.cap == StrokeCap.Round &&
        (ops[0].style?.width ?: 0f) >= 9f
    ) {
        return GeoEyeLayerKind.ARC
    }
    return null
}

/** Reads Android global animation scales, treating any zero scale or remove-animations flag as reduced motion. */
internal fun readSystemMotionAllowed(context: Context, motionDurationScale: Float?): Boolean {
    val resolver = context.contentResolver
    val animator = runCatching {
        Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    }.getOrDefault(1f)
    val transition = runCatching {
        Settings.Global.getFloat(resolver, Settings.Global.TRANSITION_ANIMATION_SCALE, 1f)
    }.getOrDefault(1f)
    val window = runCatching {
        Settings.Global.getFloat(resolver, Settings.Global.WINDOW_ANIMATION_SCALE, 1f)
    }.getOrDefault(1f)
    return isMotionAllowed(
        motionDurationScale = motionDurationScale,
        animatorDurationScale = animator,
        transitionAnimationScale = transition,
        windowAnimationScale = window,
    )
}

/** Observes lifecycle resume state so avatars pause cleanly when the Activity goes to the background. */
@Composable
internal fun rememberLifecycleResumed(): Boolean {
    val lifecycleOwner = LocalLifecycleOwner.current
    var resumed by remember(lifecycleOwner) {
        mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
    }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> resumed = true
                Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> resumed = false
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        resumed = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    return resumed
}

/**
 * Reactive reduced-motion observer combining live `Settings.Global` content observation (so
 * Quick Settings / split-screen "Remove animations" toggles apply immediately, even mid-pet) with
 * an `ON_RESUME` refresh.
 */
@Composable
internal fun rememberBotMotionAllowed(): Boolean {
    val context = LocalContext.current
    val motionScale = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor
    val lifecycleOwner = LocalLifecycleOwner.current
    var allowed by remember(context, motionScale) {
        mutableStateOf(readSystemMotionAllowed(context, motionScale))
    }
    DisposableEffect(lifecycleOwner, context, motionScale) {
        val refresh = { allowed = readSystemMotionAllowed(context, motionScale) }
        val lifecycleObserver = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) refresh()
        }
        lifecycleOwner.lifecycle.addObserver(lifecycleObserver)
        val settingsObserver = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                refresh()
            }
        }
        val resolver = context.contentResolver
        val uris = listOfNotNull(
            Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
            Settings.Global.getUriFor(Settings.Global.TRANSITION_ANIMATION_SCALE),
            Settings.Global.getUriFor(Settings.Global.WINDOW_ANIMATION_SCALE),
        )
        runCatching {
            uris.forEach { uri -> resolver.registerContentObserver(uri, false, settingsObserver) }
        }
        refresh()
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
            runCatching { resolver.unregisterContentObserver(settingsObserver) }
        }
    }
    return allowed
}

private class CoroutinePressTimers(private val scope: CoroutineScope) : BotPressTimers {
    private val nextId = AtomicLong(1L)
    private val jobs = LinkedHashMap<Int, Job>()

    override fun setTimeout(delayMs: Long, action: () -> Unit): Int {
        val id = nextId.getAndIncrement().toInt()
        jobs[id] = scope.launch {
            delay(delayMs)
            jobs.remove(id)
            action()
        }
        return id
    }

    override fun clearTimeout(id: Int) {
        jobs.remove(id)?.cancel()
    }

    override fun setInterval(intervalMs: Long, action: () -> Unit): Int {
        val id = nextId.getAndIncrement().toInt()
        jobs[id] = scope.launch {
            while (isActive) {
                delay(intervalMs)
                action()
            }
        }
        return id
    }

    override fun clearInterval(id: Int) {
        jobs.remove(id)?.cancel()
    }

    fun cancelAll() {
        val copy = jobs.values.toList()
        jobs.clear()
        copy.forEach { it.cancel() }
    }
}

private val particleIds = AtomicLong(1L)

/**
 * Shared Compose motion controller connecting [BotFigure] (inside the squircle clip) with
 * [BotParticleBurstOverlay] (outside the squircle clip) and touch interactions.
 */
@Stable
internal class BotFigureMotionController(
    private val scope: CoroutineScope,
    private val isQuietCheck: () -> Boolean,
) {
    private val timers = CoroutinePressTimers(scope)
    private val tapTracker = TapReactionTracker()
    private val interruptTracker = MoveInterruptTracker()
    private val holdController = HoldPetController(
        onPet = {
            setMood(FigureMood.HAPPY, durationMs = 0L)
            triggerMove(FigureMove.PET)
        },
        onBeat = { emitParticles(BotParticleKind.HEART) },
        onEnd = {
            if (interruptTracker.snapshot.activeMove == FigureMove.PET) {
                interruptTracker.clearActiveMove()
                moveSnapshot = interruptTracker.snapshot
                moveTransform = FigureTransform.Identity
            }
            setMood(null, durationMs = 0L)
        },
        timers = timers,
        isQuiet = isQuietCheck,
    )

    var isMotionActive by mutableStateOf(true)
        internal set

    var moveSnapshot by mutableStateOf(interruptTracker.snapshot)
        private set
    var loopTransform by mutableStateOf(FigureTransform.Identity)
        internal set
    var moveTransform by mutableStateOf(FigureTransform.Identity)
        internal set
    var blinkScaleY by mutableFloatStateOf(1f)
        internal set
    val gazeX = Animatable(0f)
    val gazeY = Animatable(0f)

    /** 1 while the eyes look at something, which they do from the middle of the eye, and 0 at rest. */
    val gazeLook = Animatable(0f)

    val particles = mutableStateListOf<BotParticleSpec>()
    var hasParticles by mutableStateOf(false)
        internal set
    var particleNowMs by mutableLongStateOf(0L)
        internal set

    private var moodClearJob: Job? = null
    private var confettiDelayJob: Job? = null

    val isPetting: Boolean get() = holdController.isPetting

    fun triggerMove(move: FigureMove) {
        moveSnapshot = interruptTracker.triggerMove(move)
    }

    fun finishMove(generation: Long) {
        moveSnapshot = interruptTracker.clearMoveIfCurrent(generation)
        if (moveSnapshot.activeMove == null) {
            moveTransform = FigureTransform.Identity
        }
    }

    fun setMood(mood: FigureMood?, durationMs: Long) {
        moodClearJob?.cancel()
        moodClearJob = null
        moveSnapshot = interruptTracker.setMood(mood)
        val gen = moveSnapshot.moodGeneration
        if (mood != null && durationMs > 0L) {
            moodClearJob = scope.launch {
                delay(durationMs)
                moveSnapshot = interruptTracker.clearMoodIfCurrent(gen)
            }
        }
    }

    fun onStateChanged() {
        moodClearJob?.cancel()
        moodClearJob = null
        moveSnapshot = interruptTracker.onStateChanged()
    }

    fun scheduleConfettiBurst() {
        confettiDelayJob?.cancel()
        confettiDelayJob = scope.launch {
            delay(CONFETTI_DELAY_MS)
            emitParticles(BotParticleKind.CONFETTI)
        }
    }

    fun emitParticles(kind: BotParticleKind) {
        val now = SystemClock.uptimeMillis()
        val batch = when (kind) {
            BotParticleKind.CONFETTI -> createConfettiBurst(now, particleIds::getAndIncrement)
            BotParticleKind.HEART -> createHeartBurst(now, particleIds::getAndIncrement)
        }
        particleNowMs = now
        particles.addAll(batch)
        hasParticles = particles.isNotEmpty()
    }

    fun onPointerDown(hearts: Boolean) {
        holdController.down(hearts)
    }

    fun onPointerUp(): Boolean = holdController.up()

    fun onPointerCancel() {
        holdController.cancel()
    }

    fun onTap() {
        val reaction = tapTracker.recordTap(SystemClock.uptimeMillis())
        setMood(reaction.mood, reaction.moodDurationMs)
        triggerMove(reaction.move)
    }

    fun aimGaze(x: Float, y: Float, look: Float = 1f) {
        scope.launch {
            launch { gazeLook.animateTo(look, tween(160, easing = CubicBezierEasing(0f, 0f, 0.58f, 1f))) }
            launch { gazeX.animateTo(x, tween(160, easing = CubicBezierEasing(0f, 0f, 0.58f, 1f))) }
            launch { gazeY.animateTo(y, tween(160, easing = CubicBezierEasing(0f, 0f, 0.58f, 1f))) }
        }
    }

    fun resetGaze() {
        aimGaze(0f, 0f, look = 0f)
    }

    fun stopAll() {
        holdController.cancel()
        tapTracker.reset()
        moodClearJob?.cancel()
        moodClearJob = null
        confettiDelayJob?.cancel()
        confettiDelayJob = null
        moveSnapshot = interruptTracker.onMotionStopped()
        moveTransform = FigureTransform.Identity
        loopTransform = FigureTransform.Identity
        blinkScaleY = 1f
        particles.clear()
        hasParticles = false
        scope.launch {
            gazeLook.snapTo(0f)
            gazeX.snapTo(0f)
            gazeY.snapTo(0f)
        }
    }

    fun dispose() {
        holdController.cancel()
        timers.cancelAll()
        moodClearJob?.cancel()
        confettiDelayJob?.cancel()
    }
}

/**
 * Creates and drives a [BotFigureMotionController] for one preset Bot avatar.
 * Automatically pauses all loops, idle fidgets, and hold-pet timers when off-screen, backgrounded,
 * or when system reduced-motion / remove-animations is active.
 */
@Composable
internal fun rememberBotFigureMotionController(
    identityKey: Any,
    set: BotAvatarSet,
    state: FigureState,
    size: Dp,
    mode: BotAvatarMotionMode,
    isVisible: Boolean,
    motionAllowed: Boolean,
): BotFigureMotionController {
    val scope = rememberCoroutineScope()
    var latestVisible by remember { mutableStateOf(isVisible) }
    var latestMotionAllowed by remember { mutableStateOf(motionAllowed) }
    latestVisible = isVisible
    latestMotionAllowed = motionAllowed

    val controller = remember(identityKey) {
        BotFigureMotionController(
            scope = scope,
            isQuietCheck = { !latestVisible || !latestMotionAllowed },
        )
    }
    controller.isMotionActive = motionAllowed && isVisible && mode != BotAvatarMotionMode.STATIC
    DisposableEffect(controller) {
        onDispose { controller.dispose() }
    }

    val sizeDp = size.value
    val personality = remember(set) { personalityFor(set) }
    val loopRepeats = loopRepeatCount(set, state, mode, sizeDp, motionAllowed, isVisible)
    val burstsAllowed = allowsParticles(mode, sizeDp, motionAllowed, isVisible)
    val idleAllowed = allowsIdleBehavior(state, mode, sizeDp, motionAllowed, isVisible)

    // Immediately halt everything when reduced motion turns on, or avatar leaves screen/foreground.
    LaunchedEffect(controller, motionAllowed, isVisible, mode) {
        if (!motionAllowed || !isVisible || mode == BotAvatarMotionMode.STATIC) {
            controller.stopAll()
        }
    }

    // State-change entrance transitions + confetti burst on DONE (lists play DONE entrance without confetti).
    var previousState by remember(identityKey) { mutableStateOf(state) }
    LaunchedEffect(controller, state, motionAllowed, isVisible, mode, sizeDp) {
        val before = previousState
        previousState = state
        if (before == state) return@LaunchedEffect
        controller.onStateChanged()
        if (allowsStateTransition(state, mode, sizeDp, motionAllowed, isVisible)) {
            enterMoveFor(state)?.let { controller.triggerMove(it) }
            if (state == FigureState.DONE && burstsAllowed) {
                controller.scheduleConfettiBurst()
            }
        }
    }

    // Active one-shot or hold-pet move runner: bumping `moveGeneration` cancels any prior move immediately.
    // Linear tween passes wall-clock progress into `evaluateMoveTransform`, which applies the set's
    // cubic-bezier curve to each keyframe segment (matching CSS `@keyframes`).
    val snapshot = controller.moveSnapshot
    LaunchedEffect(snapshot.moveGeneration, personality, motionAllowed, isVisible) {
        val move = snapshot.activeMove
        if (move == null || !motionAllowed || !isVisible) {
            controller.moveTransform = FigureTransform.Identity
            return@LaunchedEffect
        }
        val duration = moveDurationMs(move, personality)
        val anim = Animatable(0f)
        if (move == FigureMove.PET) {
            while (isActive) {
                anim.snapTo(0f)
                anim.animateTo(1f, tween(durationMillis = duration, easing = LinearEasing)) {
                    controller.moveTransform = evaluateMoveTransform(move, personality, value)
                }
            }
        } else {
            anim.animateTo(1f, tween(durationMillis = duration, easing = LinearEasing)) {
                controller.moveTransform = evaluateMoveTransform(move, personality, value)
            }
            controller.finishMove(snapshot.moveGeneration)
        }
    }

    // State loop: lists play one staggered cycle (`--ym-repeat: 1`) then rest; heroes loop continuously
    // with a random start phase so sibling avatars never move in lockstep.
    LaunchedEffect(loopRepeats, set, state) {
        if (loopRepeats <= 0) {
            controller.loopTransform = FigureTransform.Identity
            return@LaunchedEffect
        }
        val period = loopDurationMs(set, state)
        if (period <= 0) {
            controller.loopTransform = FigureTransform.Identity
            return@LaunchedEffect
        }
        val anim = Animatable(0f)
        if (loopRepeats == 1) {
            val staggerMs = Random.nextLong(0L, period.coerceAtMost(900).toLong() + 1L)
            if (staggerMs > 0L) delay(staggerMs)
            anim.snapTo(0f)
            anim.animateTo(1f, tween(durationMillis = period, easing = LinearEasing)) {
                controller.loopTransform = evaluateLoopTransform(set, state, value)
            }
            controller.loopTransform = FigureTransform.Identity
        } else {
            val phaseOffset = Random.nextFloat()
            while (isActive) {
                anim.snapTo(0f)
                anim.animateTo(1f, tween(durationMillis = period, easing = LinearEasing)) {
                    controller.loopTransform = evaluateLoopTransform(set, state, (phaseOffset + value) % 1f)
                }
            }
        }
    }

    // Periodic idle blink (5.2 s) on hero idle avatars with open eyes.
    LaunchedEffect(loopRepeats, state, mode, snapshot.mood) {
        if (loopRepeats <= 0 || mode != BotAvatarMotionMode.HERO || state != FigureState.IDLE || snapshot.mood != null) {
            controller.blinkScaleY = 1f
            return@LaunchedEffect
        }
        delay(Random.nextLong(400L, 2600L))
        val anim = Animatable(0f)
        while (isActive) {
            anim.snapTo(0f)
            anim.animateTo(1f, tween(durationMillis = 5200, easing = LinearEasing)) {
                controller.blinkScaleY = evaluateBlinkScaleY(value, doubleBlink = false)
            }
        }
    }

    // Ambient idle micro-behaviors every 2.6–7.2 s (>= 38 dp, hero only, never in NEEDS or PAUSED).
    LaunchedEffect(idleAllowed, state) {
        if (!idleAllowed) return@LaunchedEffect
        val pool = idleBehaviorsFor(state)
        if (pool.isEmpty()) return@LaunchedEffect
        while (isActive) {
            val waitMs = Random.nextLong(IDLE_BEHAVIOR_MIN_DELAY_MS, IDLE_BEHAVIOR_MAX_DELAY_MS + 1L)
            delay(waitMs)
            val snap = controller.moveSnapshot
            val busy = controller.isPetting || snap.activeMove != null || snap.mood != null
            if (busy) continue
            when (pool[Random.nextInt(pool.size)]) {
                IdleBehavior.GLANCE -> {
                    val angle = Random.nextDouble() * 2.0 * PI
                    controller.aimGaze((cos(angle) * 0.9).toFloat(), (sin(angle) * 0.6).toFloat())
                    delay(Random.nextLong(900L, 1600L))
                    controller.resetGaze()
                }
                IdleBehavior.LOOK -> {
                    controller.aimGaze(-0.9f, 0.1f)
                    delay(520L)
                    controller.aimGaze(0.9f, 0.1f)
                    delay(680L)
                    controller.resetGaze()
                }
                IdleBehavior.BLINK -> {
                    val blinkAnim = Animatable(0f)
                    blinkAnim.animateTo(1f, tween(durationMillis = 600, easing = LinearEasing)) {
                        controller.blinkScaleY = evaluateBlinkScaleY(value, doubleBlink = true)
                    }
                    controller.blinkScaleY = 1f
                }
                IdleBehavior.WIGGLE -> controller.triggerMove(FigureMove.WIGGLE)
                IdleBehavior.STRETCH -> controller.triggerMove(FigureMove.STRETCH)
                IdleBehavior.HOP -> controller.triggerMove(FigureMove.HOP)
            }
        }
    }

    // Lightweight 60 fps particle clock that ONLY runs while particles are actively flying.
    LaunchedEffect(controller.hasParticles, motionAllowed, isVisible) {
        if (!controller.hasParticles || !motionAllowed || !isVisible) {
            if (!motionAllowed || !isVisible) {
                controller.particles.clear()
                controller.hasParticles = false
            }
            return@LaunchedEffect
        }
        while (isActive && controller.particles.isNotEmpty()) {
            val now = SystemClock.uptimeMillis()
            controller.particleNowMs = now
            controller.particles.removeAll { now - it.createdAtMs >= it.durationMs }
            if (controller.particles.isEmpty()) {
                controller.hasParticles = false
                break
            }
            delay(16L)
        }
    }

    return controller
}

/**
 * Attaches non-scrolling-intrusive tap, triple-tap, and hold-to-pet gesture detection on hero
 * avatars where [interactive] is true. Dragging past `touchSlop` immediately cancels the hold so
 * ancestor `LazyColumn` / scroll containers never get blocked.
 */
internal fun Modifier.botAvatarInteractiveGestures(
    controller: BotFigureMotionController,
    enabled: Boolean,
    burstsAllowed: Boolean,
): Modifier = if (!enabled) {
    this
} else {
    pointerInput(controller, burstsAllowed) {
        val touchSlop = viewConfiguration.touchSlop
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = true)
            val startPos = down.position
            controller.onPointerDown(hearts = burstsAllowed)
            var cancelledByDrag = false
            try {
                while (true) {
                    val event = awaitPointerEvent()
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    if (!change.pressed) {
                        if (!cancelledByDrag) {
                            val wasLongPress = controller.onPointerUp()
                            if (!wasLongPress) {
                                controller.onTap()
                            }
                        }
                        break
                    }
                    if (change.isConsumed || (change.position - startPos).getDistance() > touchSlop) {
                        cancelledByDrag = true
                        controller.onPointerCancel()
                        break
                    }
                    if (controller.isPetting) {
                        change.consume()
                    }
                }
            } catch (e: CancellationException) {
                controller.onPointerCancel()
                throw e
            }
        }
    }
}

/**
 * Unclipped sibling overlay drawing flying confetti and blush hearts outside the squircle tile.
 * Runs zero Canvas work when no particles are active.
 */
@Composable
internal fun BotParticleBurstOverlay(
    controller: BotFigureMotionController,
    modifier: Modifier = Modifier,
) {
    if (!controller.hasParticles) return
    Canvas(modifier = modifier.fillMaxSize()) {
        val nowMs = controller.particleNowMs
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas
        for (spec in controller.particles) {
            val state = evaluateParticle(spec, nowMs) ?: continue
            val cx = state.xFraction * w
            val cy = state.yFraction * h
            val pw = spec.widthFraction * w
            val ph = spec.heightFraction * h
            withTransform({
                translate(left = cx, top = cy)
                rotate(degrees = state.rotationDeg, pivot = Offset.Zero)
                scale(scaleX = state.scale, scaleY = state.scale, pivot = Offset.Zero)
            }) {
                when (spec.kind) {
                    BotParticleKind.CONFETTI -> {
                        val color = spec.palette.swatchColor()
                        if (spec.round) {
                            drawCircle(
                                color = color,
                                radius = pw / 2f,
                                center = Offset.Zero,
                                alpha = state.alpha,
                            )
                        } else {
                            val radius = (w * 0.01f).coerceAtLeast(1f)
                            drawRoundRect(
                                color = color,
                                topLeft = Offset(-pw / 2f, -ph / 2f),
                                size = Size(pw, ph),
                                cornerRadius = CornerRadius(radius, radius),
                                alpha = state.alpha,
                            )
                        }
                    }
                    BotParticleKind.HEART -> {
                        drawHeartShape(width = pw, height = ph, color = FIGURE_BLUSH, alpha = state.alpha)
                    }
                }
            }
        }
    }
}

/** Draws the exact desktop heart silhouette centered at the origin (`viewBox="-8.5 -1.5 17 16"`). */
private fun DrawScope.drawHeartShape(width: Float, height: Float, color: Color, alpha: Float) {
    val sx = width / 17f
    val sy = height / 16f
    val path = Path().apply {
        // Desktop SVG: M0 3 C-3 -1 -8 0 -8 4 C-8 8 -3 11 0 14 C3 11 8 8 8 4 C8 0 3 -1 0 3 Z
        // Shifted vertically by -6.5 so the heart centers around (0, 0).
        val oy = -6.5f
        moveTo(0f, (3f + oy) * sy)
        cubicTo(-3f * sx, (-1f + oy) * sy, -8f * sx, (0f + oy) * sy, -8f * sx, (4f + oy) * sy)
        cubicTo(-8f * sx, (8f + oy) * sy, -3f * sx, (11f + oy) * sy, 0f, (14f + oy) * sy)
        cubicTo(3f * sx, (11f + oy) * sy, 8f * sx, (8f + oy) * sy, 8f * sx, (4f + oy) * sy)
        cubicTo(8f * sx, (0f + oy) * sy, 3f * sx, (-1f + oy) * sy, 0f, (3f + oy) * sy)
        close()
    }
    drawPath(path = path, color = color, alpha = alpha, style = Fill)
}

/**
 * Renders a compiled [Figure]'s body layers with live eye blink, gaze offset, and temporary
 * interaction moods ([FigureMood.SURPRISED], [FigureMood.DIZZY], [FigureMood.HAPPY]) matching
 * desktop `geo.tsx` and `blob.tsx`.
 */
internal fun BotFigurePainter.drawBodyWithExpressions(
    scope: DrawScope,
    library: BotFigureLibrary,
    set: BotAvatarSet,
    preset: BotAvatarPreset,
    state: FigureState,
    outfit: BotAvatarOutfit,
    compact: Boolean,
    figure: Figure,
    mood: FigureMood?,
    blinkScaleY: Float,
    gazeX: Float,
    gazeY: Float,
    gazeLook: Float,
) = with(scope) {
    val activeState = resolvedFigureStateForMood(state, mood, set)
    val activeFigure = if (mood != null && activeState != state) {
        library.figure(set, preset, activeState, outfit, compact) ?: figure
    } else {
        figure
    }
    val k = size.width / activeFigure.side
    withTransform({
        scale(k, k, pivot = Offset.Zero)
        translate(-activeFigure.x, -activeFigure.y)
    }) {
        if (set == BotAvatarSet.BLOB) {
            drawBlobBodyWithExpressions(
                scope = this,
                preset = preset,
                state = state,
                figure = activeFigure,
                mood = mood,
                blinkScaleY = blinkScaleY,
                gazeX = gazeX,
                gazeY = gazeY,
            )
        } else {
            drawGeoBodyWithExpressions(
                scope = this,
                preset = preset,
                state = state,
                figure = activeFigure,
                mood = mood,
                blinkScaleY = blinkScaleY,
                gazeX = gazeX,
                gazeY = gazeY,
                gazeLook = gazeLook,
            )
        }
    }
}

internal fun BotFigurePainter.drawBlobBodyWithExpressions(
    scope: DrawScope,
    preset: BotAvatarPreset,
    state: FigureState,
    figure: Figure,
    mood: FigureMood?,
    blinkScaleY: Float,
    gazeX: Float,
    gazeY: Float,
) = with(scope) {
    val face = plushFaceRigFor(preset)
    val layers = figure.body
    if (layers.isEmpty()) return@with
    // Felt dye + shade layers stay unchanged.
    for (i in 0 until (layers.size - 1)) {
        for (op in layers[i]) drawClippedOp(this, op, 0)
    }
    val eyeLayer = layers.last()
    val eyeW = face.gap * 0.46f
    val leftX = face.cx - face.gap / 2f
    val rightX = face.cx + face.gap / 2f

    when (mood) {
        FigureMood.SURPRISED -> {
            // `figure` is already resolved to NEEDS for SURPRISED.
            for (op in eyeLayer) drawClippedOp(this, op, 0)
        }
        FigureMood.HAPPY -> {
            drawPlushHappyArc(leftX, face.cy, eyeW * 1.9f, eyeW * 0.62f)
            drawPlushHappyArc(rightX, face.cy, eyeW * 1.9f, eyeW * 0.62f)
        }
        FigureMood.DIZZY -> {
            val radius = eyeW * 1.1f
            drawPlushDizzySpiral(leftX, face.cy, radius)
            drawPlushDizzySpiral(rightX, face.cy, radius)
        }
        null -> {
            val gazeRange = when (state) {
                FigureState.IDLE -> face.gap * 0.13f
                FigureState.WORKING -> face.gap * 0.08f
                else -> 0f
            }
            val dx = gazeX * gazeRange
            val dy = gazeY * gazeRange
            val applyBlink = state == FigureState.IDLE && blinkScaleY < 0.999f
            withTransform({
                if (applyBlink) {
                    scale(scaleX = 1f, scaleY = blinkScaleY, pivot = Offset(face.cx, face.cy))
                }
                if (dx != 0f || dy != 0f) {
                    translate(left = dx, top = dy)
                }
            }) {
                for (op in eyeLayer) drawClippedOp(this, op, 0)
            }
        }
    }
}

private fun DrawScope.drawPlushHappyArc(x: Float, y: Float, w: Float, strokeWidth: Float) {
    val path = Path().apply {
        moveTo(x - w / 2f, y + w * 0.18f)
        quadraticTo(x, y - w * 0.62f, x + w / 2f, y + w * 0.18f)
    }
    val style = Stroke(width = strokeWidth, cap = StrokeCap.Round)
    withTransform({ translate(top = 5f) }) {
        drawPath(path = path, color = FIGURE_INK, alpha = 0.16f, style = style)
    }
    drawPath(path = path, color = FIGURE_PAPER, style = style)
}

private fun DrawScope.drawPlushDizzySpiral(x: Float, y: Float, r: Float) {
    val outer = r * 1.08f
    val grad = Brush.linearGradient(
        colors = listOf(FIGURE_LIGHT, FIGURE_SHELL),
        start = Offset(x, y - outer),
        end = Offset(x, y + outer),
    )
    drawCircle(brush = grad, radius = outer, center = Offset(x, y))
    val spiral = Path().apply {
        for (i in 0..26) {
            val a = i * 0.62
            val rr = (r * i) / 26f
            val px = x + (cos(a) * rr).toFloat()
            val py = y + (sin(a) * rr).toFloat()
            if (i == 0) moveTo(px, py) else lineTo(px, py)
        }
    }
    drawPath(
        path = spiral,
        color = FIGURE_INK,
        style = Stroke(width = r * 0.2f, cap = StrokeCap.Round),
    )
}

private fun DrawScope.drawGeoDizzySpiral(rig: GeoEyeRig) {
    val spiral = Path().apply {
        for (i in 0..28) {
            val a = i * 0.6
            val rr = (rig.radius * GEO_EYE_SCALE * 0.72f * i) / 28f
            val px = rig.x + (cos(a) * rr).toFloat()
            val py = rig.y + (sin(a) * rr).toFloat()
            if (i == 0) moveTo(px, py) else lineTo(px, py)
        }
    }
    drawPath(
        path = spiral,
        color = FIGURE_INK,
        style = Stroke(width = max(9f, rig.radius * 0.13f) * GEO_EYE_SCALE, cap = StrokeCap.Round),
    )
}

/** The same small wave on every monster with a mouth, matching `Mouth` in desktop `geo.tsx`. */
private fun DrawScope.drawGeoDizzyMouth(mouth: GeoMouthRig) {
    val startX = mouth.x - 30f
    val y = mouth.y
    val path = Path().apply {
        moveTo(startX, y)
        for (i in 0 until 4) {
            val x0 = startX + i * 15f
            quadraticTo(x0 + 7.5f, y + if (i % 2 == 0) -10f else 10f, x0 + 15f, y)
        }
    }
    drawPath(
        path = path,
        color = FIGURE_INK,
        style = Stroke(width = 12f, cap = StrokeCap.Round),
    )
}

internal fun BotFigurePainter.drawGeoBodyWithExpressions(
    scope: DrawScope,
    preset: BotAvatarPreset,
    state: FigureState,
    figure: Figure,
    mood: FigureMood?,
    blinkScaleY: Float,
    gazeX: Float,
    gazeY: Float,
    gazeLook: Float,
) = with(scope) {
    // SURPRISED (`NEEDS`) and HAPPY (`DONE`) already carry their full face in `figure.body`.
    if (mood == FigureMood.SURPRISED || mood == FigureMood.HAPPY) {
        for (layer in figure.body) {
            for (op in layer) drawClippedOp(this, op, 0)
        }
        return@with
    }

    val faceRig = geoFaceRigFor(preset)
    val eyeRigs = faceRig.eyes
    val isDizzy = mood == FigureMood.DIZZY
    var eyeIndex = 0

    for (layer in figure.body) {
        if (isDizzy && isGeoBodyLayer(layer)) {
            val trim = if (faceRig.mouth != null) minOf(faceRig.ownMouthOpCount, layer.size) else 0
            for (i in 0 until (layer.size - trim)) {
                drawClippedOp(this, layer[i], 0)
            }
            faceRig.mouth?.let { drawGeoDizzyMouth(it) }
            continue
        }

        val eyeKind = classifyGeoEyeLayer(layer)
        if (eyeKind == GeoEyeLayerKind.OPEN && eyeIndex < eyeRigs.size) {
            val rig = eyeRigs[eyeIndex]
            eyeIndex += 1
            if (isDizzy) {
                drawClippedOp(this, layer[0], 0)
                drawGeoDizzySpiral(rig)
            } else {
                val applyBlink = state == FigureState.IDLE && blinkScaleY < 0.999f
                val (dx, dy) = geoPupilShift(rig, state, gazeX, gazeY, gazeLook)
                withTransform({
                    if (applyBlink) {
                        scale(scaleX = 1f, scaleY = blinkScaleY, pivot = Offset(rig.x, rig.y))
                    }
                }) {
                    // Draw eye white stationary, shift pupil + catchlight inside eye clip, draw eyelid stationary.
                    drawClippedOp(this, layer[0], 0)
                    val eyeClip = layer[0].clips.firstOrNull()?.path
                    if (eyeClip != null && (dx != 0f || dy != 0f)) {
                        clipPath(eyeClip, ClipOp.Intersect) {
                            withTransform({ translate(left = dx, top = dy) }) {
                                drawUnclippedOp(this, layer[1])
                                drawUnclippedOp(this, layer[2])
                            }
                        }
                    } else {
                        drawClippedOp(this, layer[1], 0)
                        drawClippedOp(this, layer[2], 0)
                    }
                    for (i in 3 until layer.size) {
                        drawClippedOp(this, layer[i], 0)
                    }
                }
            }
            continue
        }

        for (op in layer) drawClippedOp(this, op, 0)
    }
}
