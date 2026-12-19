package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalContext
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotStatus
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** Light/dark tile background color aligned with Kettu avatar tokens. */
fun BotAvatarPalette.tileBackground(isDark: Boolean): Color = when (this) {
    BotAvatarPalette.FOX -> if (isDark) Color(0xFF362219) else Color(0xFFFFF0E8)
    BotAvatarPalette.SLATE -> if (isDark) Color(0xFF252A32) else Color(0xFFEFF1F5)
    BotAvatarPalette.SAGE -> if (isDark) Color(0xFF1C2E24) else Color(0xFFEAF4EE)
    BotAvatarPalette.INDIGO -> if (isDark) Color(0xFF22253A) else Color(0xFFEEF0FF)
    BotAvatarPalette.AMBER -> if (isDark) Color(0xFF312819) else Color(0xFFFDF5E4)
    BotAvatarPalette.ROSE -> if (isDark) Color(0xFF361F27) else Color(0xFFFDEEF2)
    BotAvatarPalette.CYAN -> if (isDark) Color(0xFF192D33) else Color(0xFFE8F5F8)
    BotAvatarPalette.PLUM -> if (isDark) Color(0xFF2C2136) else Color(0xFFF5EFFA)
}

/** Foreground ink color for monogram letters and palette accents. */
fun BotAvatarPalette.ink(isDark: Boolean): Color = when (this) {
    BotAvatarPalette.FOX -> if (isDark) Color(0xFFFF9A6C) else Color(0xFFC2410C)
    BotAvatarPalette.SLATE -> if (isDark) Color(0xFFC2CBD6) else Color(0xFF3B4656)
    BotAvatarPalette.SAGE -> if (isDark) Color(0xFF7FD4A0) else Color(0xFF266945)
    BotAvatarPalette.INDIGO -> if (isDark) Color(0xFF9CA8FF) else Color(0xFF3E47B8)
    BotAvatarPalette.AMBER -> if (isDark) Color(0xFFEBBD62) else Color(0xFF8C5C00)
    BotAvatarPalette.ROSE -> if (isDark) Color(0xFFF08CA9) else Color(0xFFAB2E52)
    BotAvatarPalette.CYAN -> if (isDark) Color(0xFF72CFE0) else Color(0xFF146375)
    BotAvatarPalette.PLUM -> if (isDark) Color(0xFFCCA2F0) else Color(0xFF6B3D96)
}

/** Shared by the preset bodies and palette picker. */
fun BotAvatarPalette.swatchColor(): Color = when (this) {
    BotAvatarPalette.FOX -> Color(0xFFFA5615)
    BotAvatarPalette.SLATE -> Color(0xFF5D6E84)
    BotAvatarPalette.SAGE -> Color(0xFF2E9E64)
    BotAvatarPalette.INDIGO -> Color(0xFF4F5BE6)
    BotAvatarPalette.AMBER -> Color(0xFFF2A516)
    BotAvatarPalette.ROSE -> Color(0xFFE8457A)
    BotAvatarPalette.CYAN -> Color(0xFF169CB8)
    BotAvatarPalette.PLUM -> Color(0xFF9455D0)
}

internal class YuyuMonster(
    val body: Path,
    val mouth: Path?,
    val tooth: Path?,
    val eyes: List<YuyuMonsterEye>,
    val zh: String,
    val en: String,
)

internal class YuyuMonsterEye(
    val white: Path,
    val pupil: Path,
    x: Float,
    y: Float,
    radius: Float,
    val smile: YuyuMonsterSmile? = null,
) {
    val center = Offset(x, y)
    val stroke = Stroke(width = maxOf(12f, radius * 0.18f), cap = StrokeCap.Round)
    val closed = Path().apply {
        moveTo(x - 0.66f * radius, y - 0.15f * radius)
        quadraticTo(x, y + 0.6f * radius, x + 0.66f * radius, y - 0.15f * radius)
    }
}

/** One-eyed figures squint when done, since a lone thin lid reads as a missing eye. */
internal class YuyuMonsterSmile(
    cheekX: Float,
    cheekY: Float,
    cheekRadius: Float,
    val pupilY: Float,
) {
    val cheek = Path().apply { addOval(Rect(Offset(cheekX, cheekY), cheekRadius)) }
}

private val BotAvatarPreset.monster: YuyuMonster
    get() = yuyuMonsters.getValue(animalName)

fun BotAvatarPreset.displayLabel(): String = monster.run { if (YuyuStrings.isChinese()) zh else en }

private val EyeWhite = Color(0xFFFFFCF4)
private val Ink = Color(0xFF18161D)
private enum class Pose { Idle, Working, Needs, Paused, Done }

@Composable
internal fun botMotionEnabled(): Boolean {
    val motionScale = rememberCoroutineScope().coroutineContext[MotionDurationScale]
    if (motionScale != null) return motionScale.scaleFactor > 0f
    val context = LocalContext.current
    return remember(context) { isSystemAnimationEnabled(context) }
}

@Composable
internal fun YuyuMonsterAvatar(
    preset: BotAvatarPreset,
    palette: BotAvatarPalette,
    modifier: Modifier = Modifier,
    status: BotStatus? = null,
    unread: Boolean = false,
    small: Boolean = false,
) {
    val figure = preset.monster
    var previous by remember(preset) { mutableStateOf(status) }
    var finished by remember(preset) { mutableStateOf(false) }
    LaunchedEffect(preset, status) {
        finished = previous == BotStatus.RUNNING && status == BotStatus.IDLE
        previous = status
        if (finished) {
            delay(1800)
            finished = false
        }
    }
    val pose = when (status) {
        BotStatus.RUNNING -> Pose.Working
        BotStatus.NEEDS_YOU -> Pose.Needs
        BotStatus.PAUSED -> Pose.Paused
        BotStatus.IDLE, null -> if (finished || unread) Pose.Done else Pose.Idle
    }

    // An unread result keeps the smile without replaying the completion hop.
    val animate = !small && botMotionEnabled() && (pose != Pose.Done || finished)
    // Only working figures continuously move. All others sleep between short pulses.
    val time = if (animate && pose == Pose.Working) remember30FpsTimeMsState(active = true) else null
    val pulse = remember(pose, animate) { Animatable(0f) }
    LaunchedEffect(pulse, animate) {
        if (!animate || pose == Pose.Paused || pose == Pose.Working) return@LaunchedEffect
        val blink = pose == Pose.Idle
        val duration = if (blink) 90 else 180
        while (isActive) {
            if (blink) delay(4220)
            pulse.animateTo(1f, tween(duration))
            pulse.animateTo(0f, tween(duration))
            if (pose == Pose.Done) break
            if (!blink) delay(2240)
        }
    }

    Canvas(modifier = if (pose == Pose.Paused) modifier.alpha(0.58f) else modifier) {
        val phase = ((time?.value ?: 0L) % 2400L) * (2 * PI / 2400)
        val progress = if (animate) pulse.value else 0f
        val lift = when (pose) {
            Pose.Working -> 4.5f * (1f - cos(phase).toFloat())
            Pose.Needs, Pose.Done -> 18f * progress
            else -> 0f
        }
        val look = if (pose == Pose.Working) 14f * sin(phase).toFloat() else 0f
        val fit = size.minDimension / 512f
        translate((size.width - size.minDimension) / 2, (size.height - size.minDimension) / 2 - lift * fit) {
            scale(fit, pivot = Offset.Zero) {
                drawPath(figure.body, palette.swatchColor())
                figure.mouth?.let { drawPath(it, Ink) }
                figure.tooth?.let { drawPath(it, EyeWhite) }
                figure.eyes.forEach { drawEye(it, pose, progress, look) }
            }
        }
    }
}

private fun DrawScope.drawEye(eye: YuyuMonsterEye, pose: Pose, progress: Float, look: Float) {
    val smile = eye.smile
    if (pose == Pose.Done && smile != null) {
        // Cutting the eye, rather than painting the cheek over it, leaves no pale fringe.
        clipPath(smile.cheek, ClipOp.Difference) {
            drawPath(eye.white, EyeWhite)
            clipPath(eye.white) {
                translate(top = smile.pupilY) { drawPath(eye.pupil, Ink) }
            }
        }
        return
    }
    if (pose == Pose.Done || pose == Pose.Paused) {
        scale(1f, if (pose == Pose.Done) -1f else 1f, eye.center) {
            drawPath(eye.closed, Ink, style = eye.stroke)
        }
        return
    }
    val height = when (pose) {
        Pose.Needs -> 1.12f
        Pose.Idle -> 1f - 0.96f * progress
        else -> 1f
    }
    scale(if (pose == Pose.Needs) 1.06f else 1f, height, eye.center) {
        drawPath(eye.white, EyeWhite)
        clipPath(eye.white) {
            translate(left = look) { drawPath(eye.pupil, Ink) }
        }
    }
}
