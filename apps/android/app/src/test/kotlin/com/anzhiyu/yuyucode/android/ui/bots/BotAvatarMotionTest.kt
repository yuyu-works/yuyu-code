package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.ui.geometry.Offset
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import java.io.File
import kotlin.math.abs
import kotlin.random.Random
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotAvatarMotionTest {

    /** Deterministic fake clock mirroring desktop `press.test.ts`. */
    private class FakeClock : BotPressTimers {
        private data class Task(var at: Long, val every: Long, val run: () -> Unit)

        private var now = 0L
        private var nextId = 1
        private val tasks = LinkedHashMap<Int, Task>()

        override fun setTimeout(delayMs: Long, action: () -> Unit): Int {
            val id = nextId++
            tasks[id] = Task(at = now + delayMs, every = 0L, run = action)
            return id
        }

        override fun clearTimeout(id: Int) {
            tasks.remove(id)
        }

        override fun setInterval(intervalMs: Long, action: () -> Unit): Int {
            val id = nextId++
            tasks[id] = Task(at = now + intervalMs, every = intervalMs, run = action)
            return id
        }

        override fun clearInterval(id: Int) {
            tasks.remove(id)
        }

        fun advance(ms: Long) {
            val until = now + ms
            while (true) {
                val due = tasks.entries
                    .filter { it.value.at <= until }
                    .minByOrNull { it.value.at }
                    ?: break
                val (id, task) = due
                now = task.at
                if (task.every > 0L) {
                    task.at += task.every
                } else {
                    tasks.remove(id)
                }
                task.run()
            }
            now = until
        }

        fun pendingCount(): Int = tasks.size
    }

    private fun repoRoot(): File {
        var dir = File(System.getProperty("user.dir") ?: ".").canonicalFile
        repeat(6) {
            if (File(dir, "apps/android/app/src/main/assets/bot-figures.json").isFile) return dir
            dir = dir.parentFile ?: return@repeat
        }
        error("Could not locate repository root from ${System.getProperty("user.dir")}")
    }

    @Test
    fun `single tap pokes and three quick taps within 900ms trigger dizzy then reset`() {
        val tracker = TapReactionTracker()

        val first = tracker.recordTap(1000L)
        assertEquals(FigureMove.POKE, first.move)
        assertEquals(FigureMood.SURPRISED, first.mood)
        assertEquals(POKE_MOOD_MS, first.moodDurationMs)

        val second = tracker.recordTap(1350L)
        assertEquals(FigureMove.POKE, second.move)
        assertEquals(FigureMood.SURPRISED, second.mood)

        val third = tracker.recordTap(1850L)
        assertEquals(FigureMove.DIZZY, third.move)
        assertEquals(FigureMood.DIZZY, third.mood)
        assertEquals(DIZZY_MOOD_MS, third.moodDurationMs)

        // Window cleared after dizzy so the 4th tap starts a fresh single poke.
        val fourth = tracker.recordTap(1950L)
        assertEquals(FigureMove.POKE, fourth.move)
        assertEquals(FigureMood.SURPRISED, fourth.mood)

        // Slow taps outside the 900ms window stay single pokes.
        tracker.reset()
        assertEquals(FigureMove.POKE, tracker.recordTap(0L).move)
        assertEquals(FigureMove.POKE, tracker.recordTap(500L).move)
        assertEquals(FigureMove.POKE, tracker.recordTap(1000L).move)
        assertEquals(FigureMove.DIZZY, tracker.recordTap(1300L).move)
    }

    @Test
    fun `hold pet controller ignores second finger, stops on release, and swallows trailing tap`() {
        val clock = FakeClock()
        var pets = 0
        var beats = 0
        var ends = 0
        val press = HoldPetController(
            onPet = { pets++ },
            onBeat = { beats++ },
            onEnd = { ends++ },
            timers = clock,
        )

        // Early release before 480ms is not a pet and does not swallow a tap.
        press.down(hearts = true)
        clock.advance(HOLD_PET_MS - 100L)
        assertFalse(press.isPetting)
        assertFalse(press.up())
        assertEquals(0, pets)
        assertEquals(0, beats)
        assertEquals(0, clock.pendingCount())

        // Hold past 480ms enters pet mode and fires first heart beat.
        press.down(hearts = true)
        clock.advance(HOLD_PET_MS + 20L)
        assertTrue(press.isPetting)
        assertEquals(1, pets)
        assertEquals(1, beats)
        assertEquals(0, ends)

        // Second finger down while petting must not start a duplicate beat timer.
        press.down(hearts = true)
        clock.advance(HOLD_PET_MS + 20L)
        assertTrue(press.up())
        assertFalse(press.up())
        assertFalse(press.isPetting)
        assertEquals(1, ends)

        val beatsAtRelease = beats
        clock.advance(HEART_BEAT_MS * 5L)
        assertEquals(beatsAtRelease, beats)
        assertEquals(1, pets)
        assertEquals(0, clock.pendingCount())
    }

    @Test
    fun `hold pet stops emitting hearts immediately when app or surface goes quiet`() {
        val clock = FakeClock()
        var quiet = false
        var pets = 0
        var beats = 0
        var ends = 0
        val press = HoldPetController(
            onPet = { pets++ },
            onBeat = { beats++ },
            onEnd = { ends++ },
            timers = clock,
            isQuiet = { quiet },
        )

        press.down(hearts = true)
        clock.advance(HOLD_PET_MS + HEART_BEAT_MS + 20L)
        assertEquals(1, pets)
        assertEquals(2, beats)

        quiet = true
        clock.advance(HEART_BEAT_MS * 4L)
        assertEquals(1, pets)
        assertEquals(2, beats)
        assertEquals(1, ends)
        assertFalse(press.isPetting)
        assertEquals(0, clock.pendingCount())
        // Releasing after going quiet still remembers it was a long press so no poke fires.
        assertTrue(press.up())

        // Holding while already quiet does not start a pet; once active again, hearts=false pets without beats.
        press.down(hearts = true)
        clock.advance(HOLD_PET_MS * 2L)
        assertEquals(1, pets)
        assertEquals(2, beats)

        quiet = false
        press.down(hearts = false)
        clock.advance(HOLD_PET_MS + 20L)
        assertEquals(2, pets)
        assertEquals(2, beats)
        assertTrue(press.up())
    }

    @Test
    fun `move interruption replaces prior move without queuing and clears mood on state change or stop`() {
        val tracker = MoveInterruptTracker()

        val first = tracker.triggerMove(FigureMove.POKE)
        assertEquals(FigureMove.POKE, first.activeMove)
        assertEquals(1L, first.moveGeneration)

        val second = tracker.triggerMove(FigureMove.DIZZY)
        assertEquals(FigureMove.DIZZY, second.activeMove)
        assertEquals(2L, second.moveGeneration)

        // Late completion from the interrupted move must not clear the newer move.
        val afterStaleFinish = tracker.clearMoveIfCurrent(first.moveGeneration)
        assertEquals(FigureMove.DIZZY, afterStaleFinish.activeMove)

        val withMood = tracker.setMood(FigureMood.DIZZY)
        assertEquals(FigureMood.DIZZY, withMood.mood)

        // State change ends active reaction mood immediately.
        val afterStateChange = tracker.onStateChanged()
        assertNull(afterStateChange.mood)

        // PET stays active until explicitly cleared or stopped.
        val pet = tracker.triggerMove(FigureMove.PET)
        assertEquals(FigureMove.PET, tracker.clearMoveIfCurrent(pet.moveGeneration).activeMove)

        val cleared = tracker.clearActiveMove()
        assertNull(cleared.activeMove)
        assertTrue(
            cleared.moveGeneration > pet.moveGeneration,
            "Clearing an active move must bump moveGeneration so running PET effects cancel",
        )

        val petAgain = tracker.triggerMove(FigureMove.PET)
        val stopped = tracker.onMotionStopped()
        assertNull(stopped.activeMove)
        assertNull(stopped.mood)
        assertTrue(stopped.moveGeneration > petAgain.moveGeneration)
    }

    @Test
    fun `releasing a hold pet bumps moveGeneration and returns transform to identity on fake clock`() {
        val clock = FakeClock()
        val tracker = MoveInterruptTracker()
        var beats = 0
        var activeTransform = FigureTransform.Identity
        val personality = personalityFor(BotAvatarSet.GEO)

        fun resolveCurrentTransform(progress: Float): FigureTransform {
            val move = tracker.snapshot.activeMove ?: return FigureTransform.Identity
            return evaluateMoveTransform(move, personality, progress)
        }

        val press = HoldPetController(
            onPet = {
                tracker.setMood(FigureMood.HAPPY)
                tracker.triggerMove(FigureMove.PET)
            },
            onBeat = { beats++ },
            onEnd = {
                if (tracker.snapshot.activeMove == FigureMove.PET) {
                    tracker.clearActiveMove()
                    activeTransform = FigureTransform.Identity
                }
                tracker.setMood(null)
            },
            timers = clock,
        )

        press.down(hearts = true)
        clock.advance(HOLD_PET_MS + HEART_BEAT_MS + 50L)

        val duringPet = tracker.snapshot
        assertTrue(press.isPetting)
        assertEquals(FigureMove.PET, duringPet.activeMove)
        assertEquals(FigureMood.HAPPY, duringPet.mood)
        assertEquals(2, beats)

        activeTransform = resolveCurrentTransform(0.5f)
        assertNotEquals(FigureTransform.Identity, activeTransform)

        // Releasing must cancel the running PET effect (by bumping moveGeneration), clear mood,
        // swallow the trailing tap, and return the body transform to identity.
        assertTrue(press.up())
        val afterRelease = tracker.snapshot
        assertFalse(press.isPetting)
        assertNull(afterRelease.activeMove)
        assertNull(afterRelease.mood)
        assertTrue(
            afterRelease.moveGeneration > duringPet.moveGeneration,
            "Releasing hold-pet must bump moveGeneration (was ${duringPet.moveGeneration}, now ${afterRelease.moveGeneration})",
        )
        assertEquals(FigureTransform.Identity, activeTransform)
        assertEquals(FigureTransform.Identity, resolveCurrentTransform(0.5f))

        // Advancing the fake clock long past release emits no more beats or PET moves.
        val beatsAtRelease = beats
        val genAtRelease = afterRelease.moveGeneration
        clock.advance(HEART_BEAT_MS * 10L)
        assertEquals(beatsAtRelease, beats)
        assertEquals(0, clock.pendingCount())
        assertNull(tracker.snapshot.activeMove)
        assertEquals(genAtRelease, tracker.snapshot.moveGeneration)
        assertEquals(FigureTransform.Identity, resolveCurrentTransform(0.5f))
    }

    @Test
    fun `size thresholds, list restraint, visibility, and reduced motion gate every motion layer`() {
        // Reduced motion / Remove animations turns everything off.
        assertFalse(isMotionAllowed(motionDurationScale = 0f, animatorDurationScale = 1f))
        assertFalse(isMotionAllowed(motionDurationScale = null, animatorDurationScale = 0f))
        assertFalse(isMotionAllowed(motionDurationScale = 1f, animatorDurationScale = 1f, transitionAnimationScale = 0f, windowAnimationScale = 0f))
        assertFalse(isMotionAllowed(motionDurationScale = 1f, animatorDurationScale = 1f, removeAnimationsEnabled = true))
        assertTrue(isMotionAllowed(motionDurationScale = 1f, animatorDurationScale = 1f))

        // List restraint (desktop quiet mode): WORKING/NEEDS play 1 loop cycle then rest (plus
        // plush DONE); IDLE/PAUSED/UNREAD stay static at rest. State-entry transitions include DONE
        // (without confetti); idle fidgets and particles stay disabled in LIST mode.
        for (set in BotAvatarSet.entries) {
            assertEquals(1, loopRepeatCount(set, FigureState.WORKING, BotAvatarMotionMode.LIST, 44f, true, true))
            assertEquals(1, loopRepeatCount(set, FigureState.NEEDS, BotAvatarMotionMode.LIST, 44f, true, true))
            assertEquals(0, loopRepeatCount(set, FigureState.IDLE, BotAvatarMotionMode.LIST, 44f, true, true))
            assertEquals(0, loopRepeatCount(set, FigureState.PAUSED, BotAvatarMotionMode.LIST, 44f, true, true))
            assertEquals(0, loopRepeatCount(set, FigureState.UNREAD, BotAvatarMotionMode.LIST, 44f, true, true))
            assertEquals(
                if (set == BotAvatarSet.BLOB) 1 else 0,
                loopRepeatCount(set, FigureState.DONE, BotAvatarMotionMode.LIST, 44f, true, true),
            )
            assertEquals(Int.MAX_VALUE, loopRepeatCount(set, FigureState.WORKING, BotAvatarMotionMode.HERO, 64f, true, true))
            assertEquals(Int.MAX_VALUE, loopRepeatCount(set, FigureState.IDLE, BotAvatarMotionMode.HERO, 64f, true, true))
        }
        assertTrue(allowsStateTransition(FigureState.WORKING, BotAvatarMotionMode.LIST, 44f, true, true))
        assertTrue(allowsStateTransition(FigureState.NEEDS, BotAvatarMotionMode.LIST, 44f, true, true))
        assertTrue(allowsStateTransition(FigureState.DONE, BotAvatarMotionMode.LIST, 44f, true, true))
        assertTrue(allowsStateTransition(FigureState.IDLE, BotAvatarMotionMode.LIST, 44f, true, true))
        assertFalse(allowsStateTransition(FigureState.UNREAD, BotAvatarMotionMode.LIST, 44f, true, true))
        assertFalse(allowsParticles(BotAvatarMotionMode.LIST, 54f, true, true))
        assertFalse(allowsIdleBehavior(FigureState.IDLE, BotAvatarMotionMode.LIST, 54f, true, true))

        // Size thresholds on HERO surface:
        // < 20dp: no loop, no transitions, no interaction.
        assertFalse(allowsContinuousLoop(BotAvatarSet.GEO, FigureState.IDLE, BotAvatarMotionMode.HERO, 18f, true, true))
        assertFalse(allowsStateTransition(FigureState.DONE, BotAvatarMotionMode.HERO, 18f, true, true))
        assertFalse(allowsInteraction(interactive = true, BotAvatarMotionMode.HERO, 18f, true))

        // < 32dp: no confetti/hearts; >= 32dp: allowed on HERO (matching desktop & iOS).
        assertFalse(allowsParticles(BotAvatarMotionMode.HERO, 30f, true, true))
        assertFalse(allowsParticles(BotAvatarMotionMode.HERO, 31f, true, true))
        assertTrue(allowsParticles(BotAvatarMotionMode.HERO, 32f, true, true))

        // Idle behavior delay window matches desktop & iOS (2600..7200 ms).
        assertEquals(2600L, IDLE_BEHAVIOR_MIN_DELAY_MS)
        assertEquals(7200L, IDLE_BEHAVIOR_MAX_DELAY_MS)

        // < 38dp: no idle fidgets; >= 38dp: idle fidgets allowed in IDLE/WORKING/DONE/UNREAD, NEVER NEEDS/PAUSED.
        assertFalse(allowsIdleBehavior(FigureState.IDLE, BotAvatarMotionMode.HERO, 36f, true, true))
        assertTrue(allowsIdleBehavior(FigureState.IDLE, BotAvatarMotionMode.HERO, 38f, true, true))
        assertTrue(allowsIdleBehavior(FigureState.WORKING, BotAvatarMotionMode.HERO, 54f, true, true))
        assertTrue(allowsIdleBehavior(FigureState.DONE, BotAvatarMotionMode.HERO, 54f, true, true))
        assertFalse(allowsIdleBehavior(FigureState.NEEDS, BotAvatarMotionMode.HERO, 64f, true, true))
        assertFalse(allowsIdleBehavior(FigureState.PAUSED, BotAvatarMotionMode.HERO, 64f, true, true))

        // Off-screen / backgrounded (`isVisible = false`) pauses all motion.
        assertFalse(allowsContinuousLoop(BotAvatarSet.GEO, FigureState.WORKING, BotAvatarMotionMode.HERO, 64f, true, false))
        assertFalse(allowsStateTransition(FigureState.WORKING, BotAvatarMotionMode.HERO, 64f, true, false))
        assertFalse(allowsParticles(BotAvatarMotionMode.HERO, 64f, true, false))
        assertFalse(allowsIdleBehavior(FigureState.IDLE, BotAvatarMotionMode.HERO, 64f, true, false))

        // Reduced motion disables all motion and interactions.
        assertFalse(allowsContinuousLoop(BotAvatarSet.BLOB, FigureState.WORKING, BotAvatarMotionMode.HERO, 64f, false, true))
        assertFalse(allowsInteraction(interactive = true, BotAvatarMotionMode.HERO, 64f, false))
    }

    @Test
    fun `personalities produce distinct springy vs plush curves and flip plush on done`() {
        val geo = personalityFor(BotAvatarSet.GEO)
        val blob = personalityFor(BotAvatarSet.BLOB)

        assertTrue(blob.squash > geo.squash)
        assertTrue(blob.up < geo.up)
        assertTrue(blob.durationScale > geo.durationScale)
        assertFalse(geo.flipOnDone)
        assertTrue(blob.flipOnDone)
        assertTrue(moveDurationMs(FigureMove.ENTER_DONE, blob) > moveDurationMs(FigureMove.ENTER_DONE, geo))

        // All five state-entry transitions exist and return to neutral scale/translation at t=0 and t=1.
        for (state in listOf(FigureState.IDLE, FigureState.WORKING, FigureState.NEEDS, FigureState.PAUSED, FigureState.DONE)) {
            val move = enterMoveFor(state)
            assertNotNull(move)
            for (personality in listOf(geo, blob)) {
                val start = evaluateMoveTransform(move!!, personality, 0f)
                val end = evaluateMoveTransform(move, personality, 1f)
                assertEquals(0f, start.translationYFraction, 1e-4f)
                assertEquals(1f, start.scaleX, 1e-4f)
                assertEquals(1f, start.scaleY, 1e-4f)
                assertEquals(0f, end.translationYFraction, 1e-4f)
                assertEquals(1f, end.scaleX, 1e-4f)
                assertEquals(1f, end.scaleY, 1e-4f)
            }
        }
        assertNull(enterMoveFor(FigureState.UNREAD))

        // Plush flips over on ENTER_DONE (-180 -> -360), while geometric tilts (-8 -> +4 -> 0).
        val geoDonePeak = evaluateMoveTransform(FigureMove.ENTER_DONE, geo, 0.42f)
        val blobDonePeak = evaluateMoveTransform(FigureMove.ENTER_DONE, blob, 0.42f)
        assertEquals(-8f, geoDonePeak.rotationDeg, 1e-3f)
        assertEquals(-180f, blobDonePeak.rotationDeg, 1e-3f)
        assertNotEquals(geoDonePeak.scaleX, blobDonePeak.scaleX)

        // Per-segment cubic-bezier easing matches CSS @keyframes: poke crouch ends at 0.14 (~78 ms),
        // reaches peak at 0.42 (~235 ms), lands at 0.74 (~414 ms), and within the lift segment the
        // ease-out curve (0.3, 0.7, 0.4, 1) progresses ahead of linear 0.5 at segment midpoint.
        val pokeCrouch = evaluateMoveTransform(FigureMove.POKE, geo, 0.14f)
        val pokeMidLift = evaluateMoveTransform(FigureMove.POKE, geo, 0.28f)
        val pokePeak = evaluateMoveTransform(FigureMove.POKE, geo, 0.42f)
        val pokeLand = evaluateMoveTransform(FigureMove.POKE, geo, 0.74f)
        assertEquals(0f, pokeCrouch.translationYFraction, 1e-4f)
        assertEquals(-0.06f, pokePeak.translationYFraction, 1e-4f)
        assertTrue(
            pokeMidLift.translationYFraction < -0.03f && pokeMidLift.translationYFraction > -0.06f,
            "Mid-lift should ease out past linear halfway (-0.03) without peaking early: ${pokeMidLift.translationYFraction}",
        )
        assertEquals(0f, pokeLand.translationYFraction, 1e-4f)
        assertTrue(pokeLand.scaleX > 1.05f && pokeLand.scaleY < 0.95f)

        // Wiggle swings hit their peaks evenly across the full 620 ms duration (not compressed early).
        assertEquals(5f, evaluateMoveTransform(FigureMove.WIGGLE, geo, 0.20f).rotationDeg, 1e-3f)
        assertEquals(-4f, evaluateMoveTransform(FigureMove.WIGGLE, geo, 0.40f).rotationDeg, 1e-3f)
        assertEquals(3f, evaluateMoveTransform(FigureMove.WIGGLE, geo, 0.60f).rotationDeg, 1e-3f)
        assertEquals(-2f, evaluateMoveTransform(FigureMove.WIGGLE, geo, 0.80f).rotationDeg, 1e-3f)

        // Dizzy follows single-segment cubic-bezier(0.5, 0, 0.3, 1): starts slow, accelerates past 50%.
        val dizzyEarly = evaluateMoveTransform(FigureMove.DIZZY, geo, 0.20f).rotationDeg
        val dizzyMid = evaluateMoveTransform(FigureMove.DIZZY, geo, 0.50f).rotationDeg
        assertTrue(dizzyEarly < 72f, "Dizzy should start slow (ease-in), got $dizzyEarly")
        assertTrue(dizzyMid > 180f, "Dizzy should pass 180 deg by 50% progress, got $dizzyMid")
        assertEquals(360f, evaluateMoveTransform(FigureMove.DIZZY, geo, 1f).rotationDeg, 1e-3f)

        // Double blink dips twice to 0.08 and recovers cleanly to 1.0.
        assertEquals(1f, evaluateBlinkScaleY(0f, doubleBlink = true), 1e-4f)
        assertEquals(0.08f, evaluateBlinkScaleY(0.2f, doubleBlink = true), 1e-4f)
        assertEquals(1f, evaluateBlinkScaleY(0.4f, doubleBlink = true), 1e-4f)
        assertEquals(0.08f, evaluateBlinkScaleY(0.6f, doubleBlink = true), 1e-4f)
        assertEquals(1f, evaluateBlinkScaleY(1f, doubleBlink = true), 1e-4f)
    }

    @Test
    fun `particle bursts emit 16 confetti or 3 hearts and expire cleanly`() {
        var id = 1L
        val rng = Random(42)
        val confetti = createConfettiBurst(nowMs = 1000L, nextId = { id++ }, random = rng)
        val hearts = createHeartBurst(nowMs = 2000L, nextId = { id++ }, random = rng)

        assertEquals(16, confetti.size)
        assertEquals(3, hearts.size)

        val midHeart = evaluateParticle(hearts[0], nowMs = 2000L + hearts[0].durationMs / 2)
        assertNotNull(midHeart)
        assertTrue(midHeart!!.yFraction < hearts[0].startYFraction)
        assertTrue(midHeart.alpha in 0.01f..0.99f)
        assertNull(evaluateParticle(hearts[0], nowMs = 2000L + hearts[0].durationMs))

        val midConfetti = evaluateParticle(confetti[0], nowMs = 1000L + confetti[0].durationMs / 2)
        assertNotNull(midConfetti)
        assertTrue(abs(midConfetti!!.xFraction - confetti[0].startXFraction) > 0f || abs(midConfetti.yFraction - confetti[0].startYFraction) > 0f)
        assertNull(evaluateParticle(confetti[0], nowMs = 1000L + confetti[0].durationMs))
    }

    @Test
    fun `bot figures asset eye layers match every geometric preset, state, and size`() {
        val asset = File(repoRoot(), "apps/android/app/src/main/assets/bot-figures.json")
        val root = Json.parseToJsonElement(asset.readText()) as JsonObject
        val layers = root["layers"] as JsonArray
        val figures = root["figures"] as JsonObject

        // Verify JSON eye-layer signature matches our runtime classifier across all figures
        // without relying on Android Path creation on JVM.
        fun isEyeLayerJson(ops: JsonArray): Boolean {
            if (ops.isEmpty()) return false
            val first = ops[0] as JsonObject
            val f0 = (first["f"] as? JsonPrimitive)?.content
            val s0 = (first["s"] as? JsonPrimitive)?.content
            val c0 = first["c"] != null
            if ((ops.size == 3 || ops.size == 4) && f0 == "#fffcf4" && c0) {
                val o1 = ops[1] as JsonObject
                val o2 = ops[2] as JsonObject
                return (o1["f"] as? JsonPrimitive)?.content == "#18161d" && o1["c"] != null &&
                    (o2["f"] as? JsonPrimitive)?.content == "#fffcf4" && o2["c"] != null
            }
            if (ops.size == 2 && f0 == "#fffcf4" && c0) {
                val o1 = ops[1] as JsonObject
                return (o1["f"] as? JsonPrimitive)?.content == "#18161d" && o1["c"] != null
            }
            if (ops.size == 1 && f0 == null && s0 == "#18161d" &&
                (first["cap"] as? JsonPrimitive)?.content == "round" &&
                ((first["w"] as? JsonPrimitive)?.doubleOrNull ?: 0.0) >= 9.0
            ) {
                return true
            }
            return false
        }

        fun isBodyLayerJson(ops: JsonArray): Boolean {
            if (ops.isEmpty()) return false
            val f0 = (ops[0] as JsonObject)["f"] as? JsonArray ?: return false
            return f0.size == 3 &&
                (f0[0] as? JsonPrimitive)?.content == "body" &&
                (f0[1] as? JsonPrimitive)?.doubleOrNull == 1.0 &&
                (f0[2] as? JsonPrimitive)?.content == "#000000"
        }

        for (preset in BotAvatarPreset.ALL_PRESETS) {
            val faceRig = geoFaceRigFor(preset)
            val expectedEyes = geoEyeRigsFor(preset).size
            assertTrue(expectedEyes in 1..3)
            val mouthless = setOf(BotAvatarPreset.Elephant, BotAvatarPreset.Lamb, BotAvatarPreset.Owl)
            assertEquals(preset in mouthless, faceRig.mouth == null)
            val plushRig = plushFaceRigFor(preset)
            assertTrue(plushRig.gap > 0f)

            for (state in FigureState.entries) {
                for (size in listOf("l", "s")) {
                    val key = "geo/${preset.animalName}/${state.id}/none/$size"
                    val entry = figures[key] as JsonObject
                    val figLayers = entry["fig"] as JsonArray
                    val eyeCount = figLayers.count { idxEl ->
                        val idx = (idxEl as JsonPrimitive).intOrNull!!
                        isEyeLayerJson(layers[idx] as JsonArray)
                    }
                    assertEquals(expectedEyes, eyeCount, "Eye layer mismatch for $key")

                    val bodyLayers = figLayers.mapNotNull { idxEl ->
                        val idx = (idxEl as JsonPrimitive).intOrNull!!
                        (layers[idx] as JsonArray).takeIf { isBodyLayerJson(it) }
                    }
                    assertEquals(1, bodyLayers.size, "Body layer count mismatch for $key")

                    if (state == FigureState.IDLE) {
                        val bodyOps = bodyLayers.single()
                        val trim = if (faceRig.mouth != null) faceRig.ownMouthOpCount else 0
                        assertTrue(
                            bodyOps.size - trim >= 2,
                            "Trimming $trim mouth ops from $key leaves too few ops (${bodyOps.size})",
                        )
                        if (trim > 0) {
                            val firstMouthOp = bodyOps[bodyOps.size - trim] as JsonObject
                            assertEquals(
                                "#18161d",
                                (firstMouthOp["f"] as? JsonPrimitive)?.content,
                                "First trimmed op for $key should be the ink resting mouth",
                            )
                        }
                    }
                    val blobKey = "blob/${preset.animalName}/${state.id}/none/$size"
                    val blobEntry = figures[blobKey] as JsonObject
                    assertEquals(3, (blobEntry["fig"] as JsonArray).size, "Plush layer count mismatch for $blobKey")
                }
            }
        }
    }

    @Test
    fun `a glancing pupil turns about the middle of its eye, from wherever it rests`() {
        val asset = File(repoRoot(), "apps/android/app/src/main/assets/bot-figures.json")
        val root = Json.parseToJsonElement(asset.readText()) as JsonObject
        val paths = root["paths"] as JsonArray
        val layers = root["layers"] as JsonArray
        val figures = root["figures"] as JsonObject

        // Curves reach their outermost points at segment ends on these round pupils, near enough.
        fun middle(op: JsonObject): Offset {
            val path = (paths[(op["d"] as JsonPrimitive).intOrNull!!] as JsonPrimitive).content
            val ends = Regex("[MLC]([^MLCZ]+)").findAll(path)
                .map { segment -> segment.groupValues[1].split(' ').takeLast(2).map(String::toFloat) }
                .toList()
            fun mid(axis: Int) = (ends.minOf { it[axis] } + ends.maxOf { it[axis] }) / 2f
            return Offset(mid(0), mid(1))
        }

        for (preset in BotAvatarPreset.ALL_PRESETS) {
            val eyes = geoEyeRigsFor(preset)
            for (state in listOf(FigureState.IDLE, FigureState.WORKING)) {
                val entry = figures["geo/${preset.animalName}/${state.id}/none/l"] as JsonObject
                // The body comes first, then a layer for each eye: its white, its pupil and the light on it.
                val open = (entry["fig"] as JsonArray).drop(1)
                    .map { layers[(it as JsonPrimitive).intOrNull!!] as JsonArray }
                assertEquals(eyes.size, open.size, "${preset.animalName} ${state.id}")
                eyes.forEachIndexed { i, eye ->
                    val looking = middle(open[i][1] as JsonObject) + geoPupilShift(eye, state, 0f, 0f, 1f)
                    val off = (looking - Offset(eye.x, eye.y)).getDistance()
                    assertTrue(off < 4f, "${preset.animalName} ${state.id} eye $i is $off off")
                    assertEquals(Offset.Zero, geoPupilShift(eye, state, 0f, 0f, 0f))
                }
            }
        }
    }

    @Test
    fun `mood figure resolution maps geometric reactions to full pose states`() {
        for (state in FigureState.entries) {
            assertEquals(state, resolvedFigureStateForMood(state, null, BotAvatarSet.GEO))
            assertEquals(state, resolvedFigureStateForMood(state, null, BotAvatarSet.BLOB))
            assertEquals(FigureState.NEEDS, resolvedFigureStateForMood(state, FigureMood.SURPRISED, BotAvatarSet.GEO))
            assertEquals(FigureState.NEEDS, resolvedFigureStateForMood(state, FigureMood.SURPRISED, BotAvatarSet.BLOB))
            assertEquals(FigureState.DONE, resolvedFigureStateForMood(state, FigureMood.HAPPY, BotAvatarSet.GEO))
            assertEquals(FigureState.IDLE, resolvedFigureStateForMood(state, FigureMood.HAPPY, BotAvatarSet.BLOB))
            assertEquals(FigureState.IDLE, resolvedFigureStateForMood(state, FigureMood.DIZZY, BotAvatarSet.GEO))
            assertEquals(FigureState.IDLE, resolvedFigureStateForMood(state, FigureMood.DIZZY, BotAvatarSet.BLOB))
        }

        val bodyOp = FigureOp(
            path = null,
            fill = FigureTone.Role("body", 1f, 0),
            shade = null,
            stroke = null,
            style = null,
            alpha = 1f,
            clips = emptyList(),
            felt = null,
            feltTint = null,
            rect = null,
            matrix = null,
        )
        val shadedOp = FigureOp(
            path = null,
            fill = FigureTone.Role("body", 0.8f, 0x050406),
            shade = null,
            stroke = null,
            style = null,
            alpha = 1f,
            clips = emptyList(),
            felt = null,
            feltTint = null,
            rect = null,
            matrix = null,
        )
        assertTrue(isGeoBodyLayer(listOf(bodyOp)))
        assertFalse(isGeoBodyLayer(listOf(shadedOp)))
        assertFalse(isGeoBodyLayer(emptyList()))
    }
}
