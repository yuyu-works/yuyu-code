package com.anzhiyu.yuyucode.android.ui.welcome

import android.content.res.Configuration
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.theme.Palette
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Native aspect ratio (1800 x 1200 = 3:2) shared by all onboarding sea illustrations. */
internal const val ONBOARDING_SEA_ASPECT: Float = 1.5f

/**
 * Sea-and-paper-boat artwork used behind each onboarding step.
 * Day variants live in `drawable-nodpi/` and night variants live in `drawable-night-nodpi/`
 * under the same resource name.
 */
internal enum class OnboardingSeaScene(
    @DrawableRes val drawableRes: Int,
    val assetName: String,
) {
    Arrive(R.drawable.onboarding_sea_arrive, "onboarding_sea_arrive"),
    Light(R.drawable.onboarding_sea_light, "onboarding_sea_light"),
    Calm(R.drawable.onboarding_sea_calm, "onboarding_sea_calm"),
    Harbor(R.drawable.onboarding_sea_harbor, "onboarding_sea_harbor"),
}

/** Maps an onboarding step and pairing state to the sea illustration it displays. */
internal fun welcomeSeaScene(
    step: WelcomeStep,
    paired: Boolean,
): OnboardingSeaScene = when (step) {
    WelcomeStep.Welcome -> OnboardingSeaScene.Arrive
    WelcomeStep.Choose -> OnboardingSeaScene.Light
    WelcomeStep.SignIn -> OnboardingSeaScene.Calm
    WelcomeStep.Computers -> OnboardingSeaScene.Calm
    WelcomeStep.Install -> OnboardingSeaScene.Calm
    WelcomeStep.Notifications -> OnboardingSeaScene.Calm
    WelcomeStep.LocalNetwork -> OnboardingSeaScene.Calm
    WelcomeStep.PairOrDone -> if (paired) OnboardingSeaScene.Harbor else OnboardingSeaScene.Calm
}

/**
 * Computed draw rectangle for a 3:2 sea illustration inside a stage container.
 * Invariants for any positive container size:
 * - `drawWidthPx >= containerWidthPx` and `drawHeightPx >= containerHeightPx`
 * - `drawWidthPx / drawHeightPx == ONBOARDING_SEA_ASPECT`
 * - `offsetXPx in (containerWidthPx - drawWidthPx)..0f`
 * - `offsetYPx in (containerHeightPx - drawHeightPx)..0f`
 */
internal data class SeaImagePlacement(
    val drawWidthPx: Float,
    val drawHeightPx: Float,
    val offsetXPx: Float,
    val offsetYPx: Float,
)

/**
 * Computes scale and offset for [scene] so the full stage is covered without revealing background,
 * keeping the boat (or fleet) unclipped across compact phones, large phones, tablets, and
 * landscape layouts.
 */
internal fun computeSeaImagePlacement(
    scene: OnboardingSeaScene,
    containerWidthPx: Float,
    containerHeightPx: Float,
): SeaImagePlacement {
    if (containerWidthPx <= 0f || containerHeightPx <= 0f) {
        return SeaImagePlacement(0f, 0f, 0f, 0f)
    }
    val coverWidth = max(containerWidthPx, containerHeightPx * ONBOARDING_SEA_ASPECT)
    val drawWidth: Float
    val rawOffsetX: Float
    val rawOffsetY: Float

    when (scene) {
        OnboardingSeaScene.Arrive -> {
            // Center the boat on phones and portrait tablets. Limit zoom on short landscapes.
            drawWidth = max(coverWidth, min(1.50f * containerWidthPx, containerHeightPx * 3.3f))
            val drawHeight = drawWidth / ONBOARDING_SEA_ASPECT
            rawOffsetX = 0.50f * containerWidthPx - 0.663f * drawWidth
            // Leave space above the sail for the greeting and below the hull for the page edge.
            rawOffsetY = min(
                0.525f * containerHeightPx - 0.512f * drawHeight,
                0.78f * containerHeightPx - 0.615f * drawHeight,
            )
        }

        OnboardingSeaScene.Light -> {
            // ~1.72x width on phone portraits, capped on wide screens; anchor the white sailboat
            // (x = 0.38, y = 0.55..0.59) at ~60% width and lower-mid height so short viewports
            // preserve the boat before the lighthouse (x = 0.159, lamp y = 0.45).
            drawWidth = max(coverWidth, min(1.72f * containerWidthPx, containerHeightPx * 3.15f))
            val drawHeight = drawWidth / ONBOARDING_SEA_ASPECT
            rawOffsetX = 0.60f * containerWidthPx - 0.38f * drawWidth
            rawOffsetY = 0.67f * containerHeightPx - 0.57f * drawHeight
        }

        OnboardingSeaScene.Calm -> {
            // Keep the night moon clear of the back button and the horizon above the page edge.
            drawWidth = max(coverWidth, min(1.38f * containerWidthPx, 2.35f * containerHeightPx))
            val drawHeight = drawWidth / ONBOARDING_SEA_ASPECT
            rawOffsetX = 0f
            rawOffsetY = min(
                0.14f * containerHeightPx - 0.214f * drawHeight,
                0.65f * containerHeightPx - 0.53f * drawHeight,
            )
        }

        OnboardingSeaScene.Harbor -> {
            // Center-left orange sail (x = 0.305, y = 0.53..0.573) with the full fleet (0.155..0.46)
            // visible and upper-right sky clear for the computer tile.
            drawWidth = max(coverWidth, min(1.667f * containerWidthPx, containerHeightPx * 2.15f))
            val drawHeight = drawWidth / ONBOARDING_SEA_ASPECT
            rawOffsetX = 0.48f * containerWidthPx - 0.305f * drawWidth
            rawOffsetY = 0.55f * (containerHeightPx - drawHeight)
        }
    }

    val drawHeight = drawWidth / ONBOARDING_SEA_ASPECT
    return SeaImagePlacement(
        drawWidthPx = drawWidth,
        drawHeightPx = drawHeight,
        offsetXPx = rawOffsetX.coerceIn(containerWidthPx - drawWidth, 0f),
        offsetYPx = rawOffsetY.coerceIn(containerHeightPx - drawHeight, 0f),
    )
}

/** Responsive stage height that keeps the boat framed while leaving room for body copy and CTAs. */
internal fun welcomeStageHeight(
    step: WelcomeStep,
    hasComputers: Boolean,
    paired: Boolean,
    screenHeightDp: Int,
): Dp {
    val ideal = when (step) {
        WelcomeStep.Welcome -> 364f
        WelcomeStep.Choose -> 226f
        WelcomeStep.SignIn -> 240f
        WelcomeStep.Computers -> if (hasComputers) 196f else 224f
        WelcomeStep.Install -> 224f
        WelcomeStep.Notifications -> 208f
        WelcomeStep.LocalNetwork -> 236f
        WelcomeStep.PairOrDone -> if (paired) 264f else 244f
    }
    if (screenHeightDp <= 0) return ideal.dp
    val maxFraction = when {
        step == WelcomeStep.Welcome -> 0.45f
        step == WelcomeStep.PairOrDone && paired -> 0.38f
        else -> 0.34f
    }
    val minHeight = when {
        step == WelcomeStep.Welcome -> 156f
        step == WelcomeStep.PairOrDone && paired -> 148f
        else -> 140f
    }
    val capped = min(ideal, screenHeightDp * maxFraction)
    return max(minHeight, capped).dp
}

/**
 * Static sea-and-paper-boat backdrop stage for onboarding steps.
 *
 * Uses Coil's [AsyncImage] so the 1800px WebP decodes off the main thread, respects both system
 * dark mode and in-app theme overrides via `drawable-nodpi/` vs `drawable-night-nodpi/`, scales
 * via [ContentScale.Crop] with exact layout offsets without bitmap cropping, and hides decorative
 * art from screen readers.
 */
@Composable
internal fun OnboardingSeaStage(
    scene: OnboardingSeaScene,
    height: Dp,
    content: @Composable BoxScope.() -> Unit,
) {
    val isDark = Palette.colors.isDark
    val context = LocalContext.current
    val themedContext = remember(context, isDark) {
        val currentNight = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        if (currentNight == isDark) {
            context
        } else {
            val nightMask = if (isDark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            val config = Configuration(context.resources.configuration).apply {
                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or nightMask
            }
            context.createConfigurationContext(config)
        }
    }
    val request = remember(themedContext, scene, isDark) {
        ImageRequest.Builder(themedContext)
            .data(scene.drawableRes)
            .memoryCacheKey("${scene.assetName}_${if (isDark) "night" else "day"}")
            .crossfade(false)
            .build()
    }
    val placeholderBackdrop = if (isDark) Color(0xFF0E233A) else Color(0xFFEAF3FA)

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(height)
            .background(placeholderBackdrop)
            .clipToBounds()
            .clearAndSetSemantics {},
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .layout { measurable, constraints ->
                    val w = if (constraints.hasBoundedWidth) constraints.maxWidth else constraints.minWidth
                    val h = if (constraints.hasBoundedHeight) constraints.maxHeight else constraints.minHeight
                    if (w <= 0 || h <= 0) {
                        return@layout layout(0, 0) {}
                    }
                    val placement = computeSeaImagePlacement(scene, w.toFloat(), h.toFloat())
                    val dw = placement.drawWidthPx.roundToInt().coerceAtLeast(w)
                    val dh = placement.drawHeightPx.roundToInt().coerceAtLeast(h)
                    val placeable = measurable.measure(Constraints.fixed(dw, dh))
                    layout(w, h) {
                        placeable.place(
                            x = placement.offsetXPx.roundToInt().coerceIn(w - dw, 0),
                            y = placement.offsetYPx.roundToInt().coerceIn(h - dh, 0),
                        )
                    }
                },
        ) {
            AsyncImage(
                model = request,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }

        // Only the water along the bottom meets the page. Keep the foreground cards crisp.
        val page = Palette.colors.app
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(height * 0.18f)
                .background(Brush.verticalGradient(listOf(page.copy(alpha = 0f), page))),
        )
        content()
    }
}
