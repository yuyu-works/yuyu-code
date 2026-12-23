package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

/**
 * Controls how expressive a Bot avatar is allowed to be in a given UI surface.
 * - [LIST]: Compact rows, Bot lists, Home rail, chat chrome, and overview cards. Plays one-shot
 *   state-entry transitions (including `DONE`, without confetti) and at most one staggered loop
 *   cycle for `WORKING` and `NEEDS`, then settles still; `IDLE`, `PAUSED`, and `UNREAD` stay
 *   static at rest with no idle fidgets or particles.
 * - [HERO]: Standalone page-subject avatars (Bot profile header, empty chat hero, avatar picker
 *   preview, onboarding hero). Continuous state loops, state transitions, idle fidgets (>= 38 dp),
 *   and particle bursts (>= 32 dp).
 * - [STATIC]: Completely static (picker grid thumbnails, offline avatars, widgets).
 */
enum class BotAvatarMotionMode {
    LIST,
    HERO,
    STATIC,
}

/** Temporary facial expression triggered by user interaction (poke, triple-tap dizzy, hold pet). */
internal enum class FigureMood {
    SURPRISED,
    DIZZY,
    HAPPY,
}

/** Resolves the base figure state to look up when a temporary reaction mood overrides the face. */
internal fun resolvedFigureStateForMood(
    state: FigureState,
    mood: FigureMood?,
    set: BotAvatarSet,
): FigureState = when (mood) {
    null -> state
    FigureMood.SURPRISED -> FigureState.NEEDS
    FigureMood.HAPPY -> if (set == BotAvatarSet.GEO) FigureState.DONE else FigureState.IDLE
    FigureMood.DIZZY -> FigureState.IDLE
}

/** One-shot or hold reaction animations ported from desktop `motion.ts` and `monster.css`. */
internal enum class FigureMove {
    POKE,
    HOP,
    WIGGLE,
    STRETCH,
    DIZZY,
    PET,
    ENTER_IDLE,
    ENTER_WORKING,
    ENTER_NEEDS,
    ENTER_PAUSED,
    ENTER_DONE,
}

/** Ambient micro-behaviors played every 2.6–7.2 s on hero avatars >= 38 dp (never in NEEDS or PAUSED). */
internal enum class IdleBehavior {
    GLANCE,
    LOOK,
    BLINK,
    WIGGLE,
    STRETCH,
    HOP,
}

/** Per-set motion personality matching desktop `--sq`, `--up`, `--dur`, and `--ease` tokens. */
internal data class FigurePersonality(
    val squash: Float,
    val up: Float,
    val durationScale: Float,
    val easeX1: Float,
    val easeY1: Float,
    val easeX2: Float,
    val easeY2: Float,
    val flipOnDone: Boolean,
)

/** Pure GPU-friendly transform offsets produced by one-shot moves or state loops. */
internal data class FigureTransform(
    val translationYFraction: Float = 0f,
    val scaleX: Float = 1f,
    val scaleY: Float = 1f,
    val rotationDeg: Float = 0f,
) {
    companion object {
        val Identity = FigureTransform()
    }
}

/** Result of a tap gesture evaluated by [TapReactionTracker]. */
internal data class TapReactionResult(
    val move: FigureMove,
    val mood: FigureMood,
    val moodDurationMs: Long,
)

/** Abstraction over timers so [HoldPetController] can be unit-tested deterministically on JVM. */
internal interface BotPressTimers {
    fun setTimeout(delayMs: Long, action: () -> Unit): Int
    fun clearTimeout(id: Int)
    fun setInterval(intervalMs: Long, action: () -> Unit): Int
    fun clearInterval(id: Int)
}

/**
 * Tracks a single long-press hold to pet an avatar, ported 1:1 from desktop `press.ts`.
 * Holding for [HOLD_PET_MS] enters petting mode and emits a heart beat every [HEART_BEAT_MS] until
 * released, cancelled, or the surface goes quiet/backgrounded. Only one press is tracked at a time.
 */
internal class HoldPetController(
    private val onPet: () -> Unit,
    private val onBeat: () -> Unit,
    private val onEnd: () -> Unit,
    private val timers: BotPressTimers,
    private val isQuiet: () -> Boolean = { false },
) {
    private var pressing = false
    private var held = false
    private var pettingState = false
    private var holdTimerId = 0
    private var beatTimerId = 0

    val isPetting: Boolean get() = pettingState

    private fun stopInternal() {
        if (holdTimerId != 0) {
            timers.clearTimeout(holdTimerId)
            holdTimerId = 0
        }
        pressing = false
        if (!pettingState) return
        pettingState = false
        if (beatTimerId != 0) {
            timers.clearInterval(beatTimerId)
            beatTimerId = 0
        }
        onEnd()
    }

    /** Starts tracking a pointer press; `hearts` controls whether heart bursts fire while petting. */
    fun down(hearts: Boolean) {
        if (pressing) return
        pressing = true
        held = false
        holdTimerId = timers.setTimeout(HOLD_PET_MS) {
            holdTimerId = 0
            held = true
            if (isQuiet()) {
                stopInternal()
                return@setTimeout
            }
            pettingState = true
            onPet()
            if (!hearts) return@setTimeout
            onBeat()
            beatTimerId = timers.setInterval(HEART_BEAT_MS) {
                if (isQuiet()) stopInternal() else onBeat()
            }
        }
    }

    /**
     * Ends a pointer press. Returns `true` if held long enough to pet (even if later cancelled by
     * going quiet), so the caller knows to swallow the trailing tap instead of firing a poke.
     */
    fun up(): Boolean {
        stopInternal()
        val wasLong = held
        held = false
        return wasLong
    }

    /** Cancels an active press or pet (dragged past touch slop, pointer cancelled, or backgrounded). */
    fun cancel() {
        stopInternal()
    }
}

/**
 * Classifies single taps vs triple quick taps within [TRIPLE_TAP_WINDOW_MS].
 * - 1st / 2nd tap -> [FigureMove.POKE] + [FigureMood.SURPRISED] ([POKE_MOOD_MS]).
 * - 3rd tap within [TRIPLE_TAP_WINDOW_MS] -> [FigureMove.DIZZY] + [FigureMood.DIZZY] ([DIZZY_MOOD_MS])
 *   and clears the tap window so a 4th tap starts a fresh sequence.
 */
internal class TapReactionTracker(
    private val windowMs: Long = TRIPLE_TAP_WINDOW_MS,
    private val threshold: Int = TRIPLE_TAP_COUNT,
) {
    private val timestamps = ArrayDeque<Long>()

    fun recordTap(nowMs: Long): TapReactionResult {
        while (timestamps.isNotEmpty() && nowMs - timestamps.first() > windowMs) {
            timestamps.removeFirst()
        }
        timestamps.addLast(nowMs)
        if (timestamps.size >= threshold) {
            timestamps.clear()
            return TapReactionResult(
                move = FigureMove.DIZZY,
                mood = FigureMood.DIZZY,
                moodDurationMs = DIZZY_MOOD_MS,
            )
        }
        return TapReactionResult(
            move = FigureMove.POKE,
            mood = FigureMood.SURPRISED,
            moodDurationMs = POKE_MOOD_MS,
        )
    }

    fun reset() {
        timestamps.clear()
    }
}

/**
 * Pure state machine enforcing non-queueing move interruption:
 * starting a new move immediately bumps [moveGeneration] and replaces [activeMove];
 * changing [FigureState] clears any active reaction mood; stopping motion clears everything.
 */
internal data class ActiveMoveSnapshot(
    val activeMove: FigureMove? = null,
    val moveGeneration: Long = 0L,
    val mood: FigureMood? = null,
    val moodGeneration: Long = 0L,
)

internal class MoveInterruptTracker {
    var snapshot: ActiveMoveSnapshot = ActiveMoveSnapshot()
        private set

    fun triggerMove(move: FigureMove): ActiveMoveSnapshot {
        snapshot = snapshot.copy(
            activeMove = move,
            moveGeneration = snapshot.moveGeneration + 1L,
        )
        return snapshot
    }

    fun clearMoveIfCurrent(generation: Long): ActiveMoveSnapshot {
        if (snapshot.moveGeneration == generation && snapshot.activeMove != FigureMove.PET) {
            snapshot = snapshot.copy(activeMove = null)
        }
        return snapshot
    }

    fun clearActiveMove(): ActiveMoveSnapshot {
        if (snapshot.activeMove != null) {
            snapshot = snapshot.copy(
                activeMove = null,
                moveGeneration = snapshot.moveGeneration + 1L,
            )
        }
        return snapshot
    }

    fun setMood(mood: FigureMood?): ActiveMoveSnapshot {
        snapshot = snapshot.copy(
            mood = mood,
            moodGeneration = snapshot.moodGeneration + 1L,
        )
        return snapshot
    }

    fun clearMoodIfCurrent(generation: Long): ActiveMoveSnapshot {
        if (snapshot.moodGeneration == generation) {
            snapshot = snapshot.copy(mood = null)
        }
        return snapshot
    }

    /** A change in Bot state clears any reaction face immediately (desktop `motion.ts`). */
    fun onStateChanged(): ActiveMoveSnapshot {
        if (snapshot.mood != null) {
            snapshot = snapshot.copy(
                mood = null,
                moodGeneration = snapshot.moodGeneration + 1L,
            )
        }
        return snapshot
    }

    /** Stopping motion (reduced motion, off-screen, or background) drops active moves and mood. */
    fun onMotionStopped(): ActiveMoveSnapshot {
        snapshot = ActiveMoveSnapshot(
            activeMove = null,
            moveGeneration = snapshot.moveGeneration + 1L,
            mood = null,
            moodGeneration = snapshot.moodGeneration + 1L,
        )
        return snapshot
    }
}

/** Confetti or heart particle burst emitted above the avatar tile. */
internal enum class BotParticleKind {
    CONFETTI,
    HEART,
}

internal data class BotParticleSpec(
    val id: Long,
    val kind: BotParticleKind,
    val startXFraction: Float,
    val startYFraction: Float,
    val dxFraction: Float,
    val dyFraction: Float,
    val widthFraction: Float,
    val heightFraction: Float,
    val round: Boolean,
    val palette: BotAvatarPalette,
    val spinDeg: Float,
    val scaleFrom: Float,
    val scaleTo: Float,
    val durationMs: Long,
    val createdAtMs: Long,
)

internal data class EvaluatedParticle(
    val xFraction: Float,
    val yFraction: Float,
    val rotationDeg: Float,
    val scale: Float,
    val alpha: Float,
)

internal const val MIN_ANIMATED_SIZE_DP = 20f
internal const val MIN_PARTICLE_SIZE_DP = 32f
internal const val MIN_IDLE_BEHAVIOR_SIZE_DP = 38f

internal const val HOLD_PET_MS = 480L
internal const val HEART_BEAT_MS = 1100L
internal const val TRIPLE_TAP_WINDOW_MS = 900L
internal const val TRIPLE_TAP_COUNT = 3
internal const val POKE_MOOD_MS = 520L
internal const val DIZZY_MOOD_MS = 1500L
internal const val CONFETTI_DELAY_MS = 160L
internal const val IDLE_BEHAVIOR_MIN_DELAY_MS = 2600L
internal const val IDLE_BEHAVIOR_MAX_DELAY_MS = 7200L

private val CONFETTI_PALETTES = listOf(
    BotAvatarPalette.FOX,
    BotAvatarPalette.AMBER,
    BotAvatarPalette.CYAN,
    BotAvatarPalette.ROSE,
    BotAvatarPalette.INDIGO,
    BotAvatarPalette.SAGE,
)

private val IDLE_POOL_IDLE = listOf(
    IdleBehavior.GLANCE,
    IdleBehavior.GLANCE,
    IdleBehavior.LOOK,
    IdleBehavior.BLINK,
    IdleBehavior.WIGGLE,
    IdleBehavior.STRETCH,
    IdleBehavior.HOP,
)
private val IDLE_POOL_WORKING = listOf(IdleBehavior.GLANCE, IdleBehavior.STRETCH)
private val IDLE_POOL_DONE = listOf(IdleBehavior.HOP, IdleBehavior.GLANCE)

/** Returns the per-set motion personality matching desktop `monster.css`. */
internal fun personalityFor(set: BotAvatarSet): FigurePersonality = when (set) {
    BotAvatarSet.GEO -> FigurePersonality(
        squash = 0.10f,
        up = 1.0f,
        durationScale = 1.0f,
        easeX1 = 0.30f,
        easeY1 = 0.70f,
        easeX2 = 0.40f,
        easeY2 = 1.0f,
        flipOnDone = false,
    )
    BotAvatarSet.BLOB -> FigurePersonality(
        squash = 0.17f,
        up = 0.85f,
        durationScale = 1.35f,
        easeX1 = 0.25f,
        easeY1 = 0.80f,
        easeX2 = 0.35f,
        easeY2 = 1.0f,
        flipOnDone = true,
    )
}

/** Maps a target [FigureState] to its one-shot entrance transition move, or null for UNREAD. */
internal fun enterMoveFor(state: FigureState): FigureMove? = when (state) {
    FigureState.IDLE -> FigureMove.ENTER_IDLE
    FigureState.WORKING -> FigureMove.ENTER_WORKING
    FigureState.NEEDS -> FigureMove.ENTER_NEEDS
    FigureState.PAUSED -> FigureMove.ENTER_PAUSED
    FigureState.DONE -> FigureMove.ENTER_DONE
    FigureState.UNREAD -> null
}

/** Ambient micro-behaviors eligible for [state]; empty in NEEDS and PAUSED so urgent/paused faces stay calm. */
internal fun idleBehaviorsFor(state: FigureState): List<IdleBehavior> = when (state) {
    FigureState.IDLE -> IDLE_POOL_IDLE
    FigureState.WORKING -> IDLE_POOL_WORKING
    FigureState.DONE, FigureState.UNREAD -> IDLE_POOL_DONE
    FigureState.NEEDS, FigureState.PAUSED -> emptyList()
}

/**
 * Pure reduced-motion check combining Compose's `MotionDurationScale` and Android's global
 * animation / accessibility "Remove animations" scales.
 */
internal fun isMotionAllowed(
    motionDurationScale: Float?,
    animatorDurationScale: Float,
    transitionAnimationScale: Float = 1f,
    windowAnimationScale: Float = 1f,
    removeAnimationsEnabled: Boolean = false,
): Boolean {
    if (removeAnimationsEnabled) return false
    if (motionDurationScale != null && motionDurationScale <= 0f) return false
    if (animatorDurationScale <= 0f) return false
    if (transitionAnimationScale <= 0f && windowAnimationScale <= 0f) return false
    return true
}

/**
 * Number of loop cycles allowed for [state] in [mode]:
 * - `0`: static (reduced motion, off-screen, < 20 dp, `STATIC`, or calm states in `LIST`).
 * - `1`: single calm cycle in `LIST` mode (`WORKING`, `NEEDS`, and plush `DONE`), matching
 *   desktop `[data-quiet] { --ym-repeat: 1; }`.
 * - [Int.MAX_VALUE]: continuous loop in `HERO` mode for states with a defined loop period.
 */
internal fun loopRepeatCount(
    set: BotAvatarSet,
    state: FigureState,
    mode: BotAvatarMotionMode,
    sizeDp: Float,
    motionAllowed: Boolean,
    isVisible: Boolean,
): Int {
    if (!motionAllowed || !isVisible || sizeDp < MIN_ANIMATED_SIZE_DP || mode == BotAvatarMotionMode.STATIC) {
        return 0
    }
    if (loopDurationMs(set, state) <= 0) return 0
    return when (mode) {
        BotAvatarMotionMode.LIST -> when (state) {
            FigureState.WORKING, FigureState.NEEDS -> 1
            FigureState.DONE -> if (set == BotAvatarSet.BLOB) 1 else 0
            FigureState.IDLE, FigureState.PAUSED, FigureState.UNREAD -> 0
        }
        BotAvatarMotionMode.HERO -> Int.MAX_VALUE
        BotAvatarMotionMode.STATIC -> 0
    }
}

/** Whether any loop cycle may run for [state] in [mode]. */
internal fun allowsContinuousLoop(
    set: BotAvatarSet,
    state: FigureState,
    mode: BotAvatarMotionMode,
    sizeDp: Float,
    motionAllowed: Boolean,
    isVisible: Boolean,
): Boolean = loopRepeatCount(set, state, mode, sizeDp, motionAllowed, isVisible) > 0

/** Whether entering [nextState] plays a one-shot transition move (lists include DONE without confetti). */
internal fun allowsStateTransition(
    nextState: FigureState,
    mode: BotAvatarMotionMode,
    sizeDp: Float,
    motionAllowed: Boolean,
    isVisible: Boolean,
): Boolean {
    if (!motionAllowed || !isVisible || sizeDp < MIN_ANIMATED_SIZE_DP || mode == BotAvatarMotionMode.STATIC) {
        return false
    }
    return enterMoveFor(nextState) != null
}

/** Confetti & heart bursts require hero surface, live visibility, and size >= 32 dp (matching desktop & iOS). */
internal fun allowsParticles(
    mode: BotAvatarMotionMode,
    sizeDp: Float,
    motionAllowed: Boolean,
    isVisible: Boolean,
): Boolean = motionAllowed && isVisible && mode == BotAvatarMotionMode.HERO && sizeDp >= MIN_PARTICLE_SIZE_DP

/** Idle micro-behaviors require hero surface, live visibility, size >= 38 dp, and non-urgent/non-paused state. */
internal fun allowsIdleBehavior(
    state: FigureState,
    mode: BotAvatarMotionMode,
    sizeDp: Float,
    motionAllowed: Boolean,
    isVisible: Boolean,
): Boolean = motionAllowed &&
    isVisible &&
    mode == BotAvatarMotionMode.HERO &&
    sizeDp >= MIN_IDLE_BEHAVIOR_SIZE_DP &&
    idleBehaviorsFor(state).isNotEmpty()

/** Interactive tap/triple-tap/hold reactions require opt-in `interactive`, non-static mode, >= 20 dp, and motion on. */
internal fun allowsInteraction(
    interactive: Boolean,
    mode: BotAvatarMotionMode,
    sizeDp: Float,
    motionAllowed: Boolean,
): Boolean = interactive && motionAllowed && mode != BotAvatarMotionMode.STATIC && sizeDp >= MIN_ANIMATED_SIZE_DP

/** Duration in milliseconds for a single cycle of [move] under [personality]. */
internal fun moveDurationMs(move: FigureMove, personality: FigurePersonality): Int {
    val baseMs = when (move) {
        FigureMove.POKE -> 560f
        FigureMove.HOP -> 520f
        FigureMove.ENTER_WORKING -> 620f
        FigureMove.ENTER_NEEDS -> 700f
        FigureMove.ENTER_DONE -> 980f
        FigureMove.WIGGLE -> 620f
        FigureMove.ENTER_IDLE -> 640f
        FigureMove.STRETCH -> 1100f
        FigureMove.DIZZY -> 720f
        FigureMove.PET -> 720f
        FigureMove.ENTER_PAUSED -> 820f
    }
    return (baseMs * personality.durationScale).toInt().coerceAtLeast(160)
}

/** Cycle duration in milliseconds for continuous state loops matching desktop `monster.css`. */
internal fun loopDurationMs(set: BotAvatarSet, state: FigureState): Int = when (set) {
    BotAvatarSet.GEO -> when (state) {
        FigureState.IDLE, FigureState.UNREAD -> 3800
        FigureState.WORKING -> 680
        FigureState.NEEDS -> 3000
        FigureState.PAUSED, FigureState.DONE -> 0
    }
    BotAvatarSet.BLOB -> when (state) {
        FigureState.IDLE, FigureState.UNREAD -> 3400
        FigureState.WORKING -> 900
        FigureState.NEEDS -> 3000
        FigureState.PAUSED -> 4800
        FigureState.DONE -> 2400
    }
}

private fun lerp(a: Float, b: Float, t: Float): Float = a + (b - a) * t

/**
 * Pure CSS `cubic-bezier(x1, y1, x2, y2)` evaluator used per keyframe segment so move timing
 * matches desktop CSS `@keyframes` instead of distorting the whole move timeline.
 */
internal fun evaluateCubicBezier(x1: Float, y1: Float, x2: Float, y2: Float, x: Float): Float {
    val target = x.coerceIn(0f, 1f)
    if (target <= 0f) return 0f
    if (target >= 1f) return 1f

    val cx = 3f * x1
    val bx = 3f * (x2 - x1) - cx
    val ax = 1f - cx - bx
    val cy = 3f * y1
    val by = 3f * (y2 - y1) - cy
    val ay = 1f - cy - by

    fun sampleX(u: Float): Float = ((ax * u + bx) * u + cx) * u
    fun sampleDerivX(u: Float): Float = (3f * ax * u + 2f * bx) * u + cx
    fun sampleY(u: Float): Float = ((ay * u + by) * u + cy) * u

    var u = target
    for (i in 0 until 6) {
        val err = sampleX(u) - target
        if (abs(err) < 1e-6f) return sampleY(u)
        val d = sampleDerivX(u)
        if (abs(d) < 1e-6f) break
        u = (u - err / d).coerceIn(0f, 1f)
    }
    if (abs(sampleX(u) - target) > 1e-5f) {
        var lo = 0f
        var hi = 1f
        u = target
        for (i in 0 until 16) {
            val mid = (lo + hi) * 0.5f
            val err = sampleX(mid) - target
            if (abs(err) < 1e-6f) {
                u = mid
                break
            }
            if (err < 0f) lo = mid else hi = mid
            u = mid
        }
    }
    return sampleY(u)
}

private data class Keyframe(val at: Float, val value: FigureTransform)

private fun sampleKeyframes(
    frames: List<Keyframe>,
    rawT: Float,
    easeX1: Float,
    easeY1: Float,
    easeX2: Float,
    easeY2: Float,
): FigureTransform {
    val t = rawT.coerceIn(0f, 1f)
    if (frames.isEmpty()) return FigureTransform.Identity
    if (t <= frames.first().at) return frames.first().value
    if (t >= frames.last().at) return frames.last().value
    for (i in 0 until frames.lastIndex) {
        val a = frames[i]
        val b = frames[i + 1]
        if (t <= b.at) {
            val span = (b.at - a.at).coerceAtLeast(1e-5f)
            val local = ((t - a.at) / span).coerceIn(0f, 1f)
            val eased = evaluateCubicBezier(easeX1, easeY1, easeX2, easeY2, local)
            return FigureTransform(
                translationYFraction = lerp(a.value.translationYFraction, b.value.translationYFraction, eased),
                scaleX = lerp(a.value.scaleX, b.value.scaleX, eased),
                scaleY = lerp(a.value.scaleY, b.value.scaleY, eased),
                rotationDeg = lerp(a.value.rotationDeg, b.value.rotationDeg, eased),
            )
        }
    }
    return frames.last().value
}

private fun evaluateJump(
    heightPercent: Float,
    r1: Float,
    r2: Float,
    r3: Float,
    personality: FigurePersonality,
    progress: Float,
): FigureTransform {
    val sq = personality.squash
    val liftPeak = -(heightPercent * personality.up) / 100f
    return sampleKeyframes(
        listOf(
            Keyframe(0.00f, FigureTransform(0f, 1f, 1f, 0f)),
            Keyframe(0.14f, FigureTransform(0f, 1f + sq, 1f - sq, 0f)),
            Keyframe(0.42f, FigureTransform(liftPeak, 1f - 0.45f * sq, 1f + 0.55f * sq, r1)),
            Keyframe(0.62f, FigureTransform(liftPeak * 0.3f, 1f - 0.2f * sq, 1f + 0.2f * sq, r2)),
            Keyframe(0.74f, FigureTransform(0f, 1f + 0.7f * sq, 1f - 0.7f * sq, r3)),
            Keyframe(0.88f, FigureTransform(0f, 1f - 0.15f * sq, 1f + 0.15f * sq, r3)),
            Keyframe(1.00f, FigureTransform(0f, 1f, 1f, r3)),
        ),
        progress,
        personality.easeX1,
        personality.easeY1,
        personality.easeX2,
        personality.easeY2,
    )
}

/**
 * Evaluates a one-shot or hold reaction move at linear wall-clock `progress` in `[0, 1]`,
 * applying the set's cubic-bezier curve to each keyframe segment (matching CSS `@keyframes`).
 */
internal fun evaluateMoveTransform(
    move: FigureMove,
    personality: FigurePersonality,
    progress: Float,
): FigureTransform {
    val sq = personality.squash
    return when (move) {
        FigureMove.POKE -> evaluateJump(6f, 0f, 0f, 0f, personality, progress)
        FigureMove.HOP -> evaluateJump(3.5f, 0f, 0f, 0f, personality, progress)
        FigureMove.ENTER_WORKING -> evaluateJump(3f, -4f, 2f, 0f, personality, progress)
        FigureMove.ENTER_NEEDS -> evaluateJump(9f, 0f, 0f, 0f, personality, progress)
        FigureMove.ENTER_DONE -> if (personality.flipOnDone) {
            evaluateJump(13f, -180f, -360f, -360f, personality, progress)
        } else {
            evaluateJump(13f, -8f, 4f, 0f, personality, progress)
        }
        FigureMove.WIGGLE -> sampleKeyframes(
            listOf(
                Keyframe(0.0f, FigureTransform(rotationDeg = 0f)),
                Keyframe(0.2f, FigureTransform(rotationDeg = 5f)),
                Keyframe(0.4f, FigureTransform(rotationDeg = -4f)),
                Keyframe(0.6f, FigureTransform(rotationDeg = 3f)),
                Keyframe(0.8f, FigureTransform(rotationDeg = -2f)),
                Keyframe(1.0f, FigureTransform(rotationDeg = 0f)),
            ),
            progress,
            personality.easeX1,
            personality.easeY1,
            personality.easeX2,
            personality.easeY2,
        )
        FigureMove.ENTER_IDLE -> sampleKeyframes(
            listOf(
                Keyframe(0.000f, FigureTransform(rotationDeg = 0f)),
                Keyframe(0.143f, FigureTransform(rotationDeg = 5f)),
                Keyframe(0.286f, FigureTransform(rotationDeg = -4.3f)),
                Keyframe(0.429f, FigureTransform(rotationDeg = 3.6f)),
                Keyframe(0.571f, FigureTransform(rotationDeg = -2.9f)),
                Keyframe(0.714f, FigureTransform(rotationDeg = 2.1f)),
                Keyframe(0.857f, FigureTransform(rotationDeg = -1.4f)),
                Keyframe(1.000f, FigureTransform(rotationDeg = 0f)),
            ),
            progress,
            personality.easeX1,
            personality.easeY1,
            personality.easeX2,
            personality.easeY2,
        )
        FigureMove.STRETCH -> sampleKeyframes(
            listOf(
                Keyframe(0.00f, FigureTransform(scaleX = 1f, scaleY = 1f)),
                Keyframe(0.35f, FigureTransform(scaleX = 0.95f - 0.3f * sq, scaleY = 1.08f + 0.5f * sq)),
                Keyframe(0.62f, FigureTransform(scaleX = 0.95f - 0.3f * sq, scaleY = 1.08f + 0.5f * sq)),
                Keyframe(0.82f, FigureTransform(scaleX = 1f + 0.5f * sq, scaleY = 1f - 0.5f * sq)),
                Keyframe(1.00f, FigureTransform(scaleX = 1f, scaleY = 1f)),
            ),
            progress,
            personality.easeX1,
            personality.easeY1,
            personality.easeX2,
            personality.easeY2,
        )
        FigureMove.DIZZY -> FigureTransform(
            rotationDeg = 360f * evaluateCubicBezier(0.5f, 0f, 0.3f, 1f, progress.coerceIn(0f, 1f)),
        )
        FigureMove.PET -> sampleKeyframes(
            listOf(
                Keyframe(0.0f, FigureTransform(scaleX = 1f, scaleY = 1f)),
                Keyframe(0.5f, FigureTransform(scaleX = 1.04f + 0.3f * sq, scaleY = 0.96f - 0.3f * sq)),
                Keyframe(1.0f, FigureTransform(scaleX = 1f, scaleY = 1f)),
            ),
            progress,
            personality.easeX1,
            personality.easeY1,
            personality.easeX2,
            personality.easeY2,
        )
        FigureMove.ENTER_PAUSED -> sampleKeyframes(
            listOf(
                Keyframe(0.00f, FigureTransform(0f, 1f, 1f, 0f)),
                Keyframe(0.45f, FigureTransform(0.03f, 1.05f + 0.6f * sq, 0.92f - 0.6f * sq, 0f)),
                Keyframe(1.00f, FigureTransform(0f, 1f, 1f, 0f)),
            ),
            progress,
            personality.easeX1,
            personality.easeY1,
            personality.easeX2,
            personality.easeY2,
        )
    }
}

/** Evaluates a continuous state loop at cycle `phase` in `[0, 1]`, matching desktop `monster.css`. */
internal fun evaluateLoopTransform(
    set: BotAvatarSet,
    state: FigureState,
    phase: Float,
): FigureTransform {
    val p = phase.coerceIn(0f, 1f)
    // Smooth sine wave peaking at 0.5 for symmetric breathe/bob/float/sleep loops.
    val bell = (0.5f - 0.5f * cos(p * 2.0 * PI)).toFloat()
    return when (set) {
        BotAvatarSet.GEO -> when (state) {
            FigureState.IDLE, FigureState.UNREAD -> FigureTransform(
                scaleX = lerp(1f, 1.014f, bell),
                scaleY = lerp(1f, 0.986f, bell),
            )
            FigureState.WORKING -> FigureTransform(
                translationYFraction = lerp(0f, -0.016f, bell),
            )
            FigureState.NEEDS -> sampleKeyframes(
                listOf(
                    Keyframe(0.00f, FigureTransform.Identity),
                    Keyframe(0.04f, FigureTransform(-0.04f, 0.98f, 1.03f)),
                    Keyframe(0.08f, FigureTransform(0f, 1.03f, 0.97f)),
                    Keyframe(0.11f, FigureTransform(-0.02f, 1f, 1f)),
                    Keyframe(0.14f, FigureTransform.Identity),
                    Keyframe(1.00f, FigureTransform.Identity),
                ),
                p,
                0f,
                0f,
                0.58f,
                1f,
            )
            FigureState.PAUSED, FigureState.DONE -> FigureTransform.Identity
        }
        BotAvatarSet.BLOB -> when (state) {
            FigureState.IDLE, FigureState.UNREAD -> FigureTransform(
                scaleX = lerp(1f, 1.032f, bell),
                scaleY = lerp(1f, 0.968f, bell),
            )
            FigureState.WORKING -> FigureTransform(
                translationYFraction = lerp(0f, -0.013f, bell),
                scaleX = lerp(1f, 1.018f, bell),
                scaleY = lerp(1f, 0.982f, bell),
            )
            FigureState.NEEDS -> sampleKeyframes(
                listOf(
                    Keyframe(0.00f, FigureTransform.Identity),
                    Keyframe(0.05f, FigureTransform(-0.036f, 0.96f, 1.05f)),
                    Keyframe(0.10f, FigureTransform(0f, 1.07f, 0.93f)),
                    Keyframe(0.14f, FigureTransform(0f, 0.98f, 1.02f)),
                    Keyframe(0.18f, FigureTransform.Identity),
                    Keyframe(1.00f, FigureTransform.Identity),
                ),
                p,
                0f,
                0f,
                0.58f,
                1f,
            )
            FigureState.PAUSED -> FigureTransform(
                scaleX = lerp(1f, 1.028f, bell),
                scaleY = lerp(1f, 0.972f, bell),
            )
            FigureState.DONE -> FigureTransform(
                translationYFraction = lerp(0f, -0.01f, bell),
            )
        }
    }
}

/**
 * Evaluates eye vertical scale for periodic single blink (`ym-blink`, 5.2 s) or idle double blink
 * (`ym-blink2`, 0.6 s).
 */
internal fun evaluateBlinkScaleY(progress: Float, doubleBlink: Boolean): Float {
    val t = progress.coerceIn(0f, 1f)
    return if (doubleBlink) {
        when {
            t < 0.2f -> lerp(1f, 0.08f, t / 0.2f)
            t < 0.4f -> lerp(0.08f, 1f, (t - 0.2f) / 0.2f)
            t < 0.6f -> lerp(1f, 0.08f, (t - 0.4f) / 0.2f)
            t < 0.8f -> lerp(0.08f, 1f, (t - 0.6f) / 0.2f)
            else -> 1f
        }
    } else {
        when {
            t < 0.93f -> 1f
            t < 0.96f -> lerp(1f, 0.08f, (t - 0.93f) / 0.03f)
            else -> lerp(0.08f, 1f, (t - 0.96f) / 0.04f)
        }
    }
}

/** Generates 16 confetti pieces matching desktop `particles('confetti')`. */
internal fun createConfettiBurst(
    nowMs: Long,
    nextId: () -> Long,
    random: Random = Random.Default,
): List<BotParticleSpec> = List(16) { i ->
    val angle = -PI / 2.0 + (random.nextDouble() - 0.5) * 2.6
    val distance = 0.34f + random.nextFloat() * 0.30f
    val round = i % 3 == 0
    BotParticleSpec(
        id = nextId(),
        kind = BotParticleKind.CONFETTI,
        startXFraction = 0.50f,
        startYFraction = 0.42f,
        dxFraction = (cos(angle) * distance).toFloat(),
        dyFraction = (sin(angle) * distance + 0.26).toFloat(),
        widthFraction = if (round) 0.052f else 0.04f,
        heightFraction = if (round) 0.052f else 0.08f,
        round = round,
        palette = CONFETTI_PALETTES[i % CONFETTI_PALETTES.size],
        spinDeg = (random.nextFloat() - 0.5f) * 720f,
        scaleFrom = 0.6f,
        scaleTo = 1.0f,
        durationMs = 1100L + (random.nextFloat() * 400f).toLong(),
        createdAtMs = nowMs,
    )
}

/** Generates 3 rising blush-pink heart particles matching desktop `particles('heart')`. */
internal fun createHeartBurst(
    nowMs: Long,
    nextId: () -> Long,
    random: Random = Random.Default,
): List<BotParticleSpec> = List(3) { i ->
    BotParticleSpec(
        id = nextId(),
        kind = BotParticleKind.HEART,
        startXFraction = 0.50f + (i - 1) * 0.16f + (random.nextFloat() - 0.5f) * 0.06f,
        startYFraction = 0.32f,
        dxFraction = (random.nextFloat() - 0.5f) * 0.18f,
        dyFraction = -0.54f,
        widthFraction = 0.16f,
        heightFraction = 0.15f,
        round = false,
        palette = BotAvatarPalette.ROSE,
        spinDeg = 0f,
        scaleFrom = 0.4f,
        scaleTo = 1.1f,
        durationMs = 1300L + i * 150L,
        createdAtMs = nowMs,
    )
}

/** Evaluates a particle's interpolated position, rotation, scale, and opacity at `nowMs`, or null when expired. */
internal fun evaluateParticle(spec: BotParticleSpec, nowMs: Long): EvaluatedParticle? {
    val elapsed = nowMs - spec.createdAtMs
    if (elapsed < 0L || elapsed >= spec.durationMs) return null
    val linear = (elapsed.toFloat() / spec.durationMs.toFloat()).coerceIn(0f, 1f)
    // Match desktop ease-out (hearts) and snappy deceleration (confetti).
    val eased = if (spec.kind == BotParticleKind.HEART) {
        1f - (1f - linear) * (1f - linear)
    } else {
        1f - (1f - linear) * (1f - linear) * (1f - linear)
    }
    return EvaluatedParticle(
        xFraction = spec.startXFraction + spec.dxFraction * eased,
        yFraction = spec.startYFraction + spec.dyFraction * eased,
        rotationDeg = spec.spinDeg * eased,
        scale = lerp(spec.scaleFrom, spec.scaleTo, eased),
        alpha = (1f - eased).coerceIn(0f, 1f),
    )
}
