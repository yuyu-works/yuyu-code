package com.anzhiyu.yuyucode.android.theme

import android.graphics.Color
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material.ripple.RippleAlpha
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RippleConfiguration
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon
import com.anzhiyu.yuyucode.android.ui.common.YuyuPressIndication
import com.anzhiyu.yuyucode.kit.model.YuyuColorModePolicy
import com.anzhiyu.yuyucode.kit.model.YuyuColorModePreference
import com.anzhiyu.yuyucode.kit.model.YuyuResolvedRadii
import kotlin.math.roundToInt

/** In-app appearance mode (follow system, light, or dark). */
enum class AppearanceMode(val key: String) {
    System("system"),
    Light("light"),
    Dark("dark");

    fun toPolicyPreference(): YuyuColorModePreference = when (this) {
        System -> YuyuColorModePreference.SYSTEM
        Light -> YuyuColorModePreference.LIGHT
        Dark -> YuyuColorModePreference.DARK
    }

    companion object {
        fun fromKey(key: String?): AppearanceMode = entries.firstOrNull { it.key == key } ?: System
    }
}

/** Seven-step text scale presets matching Appearance settings (`null` follows the system). */
enum class TextSizeStep(val index: Int, val scale: Float, val label: String) {
    XSmall(0, 0.85f, "Extra Small"),
    Small(1, 0.92f, "Small"),
    Medium(2, 0.96f, "Medium"),
    Large(3, 1.00f, "Large"),
    XLarge(4, 1.08f, "Extra Large"),
    XXLarge(5, 1.18f, "XX Large"),
    XXXLarge(6, 1.30f, "XXX Large");

    companion object {
        fun fromIndex(index: Int?): TextSizeStep? = index?.let { i -> entries.firstOrNull { it.index == i } }
    }
}

internal const val MIN_EFFECTIVE_FONT_SCALE: Float = 0.75f
internal const val MAX_MULTIPLIED_FONT_SCALE: Float = 2.35f

/**
 * Multiplies the OS [systemFontScale] by the chosen in-app [TextSizeStep] factor instead of
 * replacing it with an absolute value.
 *
 * - Default system font scale (`1.0f`) keeps every step (`0.85..1.30`) identical across upgrades.
 * - Large system scales (e.g. `2.0f`) scale proportionally while staying within readable and
 *   layout-safe bounds (`[MIN_EFFECTIVE_FONT_SCALE, max(base, MAX_MULTIPLIED_FONT_SCALE)]`).
 */
internal fun resolveEffectiveFontScale(
    systemFontScale: Float,
    step: TextSizeStep?,
): Float {
    val base = systemFontScale.takeIf { it.isFinite() && it > 0f } ?: 1.0f
    if (step == null) return base
    val upperBound = maxOf(base, MAX_MULTIPLIED_FONT_SCALE)
    return (base * step.scale).coerceIn(MIN_EFFECTIVE_FONT_SCALE, upperBound)
}

internal fun displayedTextSizePercent(
    systemFontScale: Float,
    step: TextSizeStep?,
): Int = (resolveEffectiveFontScale(systemFontScale, step) * 100f).roundToInt()

@OptIn(ExperimentalTextApi::class)
val YuyuMonoFont = FontFamily(
    Font(
        resId = R.font.jetbrains_mono,
        weight = FontWeight.Normal,
        variationSettings = FontVariation.Settings(FontVariation.weight(400)),
    ),
    Font(
        resId = R.font.jetbrains_mono,
        weight = FontWeight.Medium,
        variationSettings = FontVariation.Settings(FontVariation.weight(500)),
    ),
    Font(
        resId = R.font.jetbrains_mono,
        weight = FontWeight.SemiBold,
        variationSettings = FontVariation.Settings(FontVariation.weight(600)),
    ),
    Font(
        resId = R.font.jetbrains_mono,
        weight = FontWeight.Bold,
        variationSettings = FontVariation.Settings(FontVariation.weight(700)),
    ),
)

val YuyuSerifFont = FontFamily(
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif,
        weight = FontWeight.Normal,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif,
        weight = FontWeight.Medium,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif,
        weight = FontWeight.SemiBold,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif,
        weight = FontWeight.Bold,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif_italic,
        weight = FontWeight.Normal,
        style = FontStyle.Italic,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif_italic,
        weight = FontWeight.Medium,
        style = FontStyle.Italic,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif_italic,
        weight = FontWeight.SemiBold,
        style = FontStyle.Italic,
    ),
    SerifFallbackResourceFont(
        resId = R.font.frost_ui_serif_italic,
        weight = FontWeight.Bold,
        style = FontStyle.Italic,
    ),
)

private val YuyuPlatformTextStyle = PlatformTextStyle(includeFontPadding = false)
private val YuyuLineHeightStyle = LineHeightStyle(
    alignment = LineHeightStyle.Alignment.Center,
    trim = LineHeightStyle.Trim.None,
)

/** Enables OpenType tabular numerals (`tnum`) so counters, timers, and clocks stay aligned. */
val TextStyle.tabular: TextStyle
    get() = copy(fontFeatureSettings = "tnum")

/** Resolved Kettu typography token set propagated via [LocalYuyuTypography]. */
@Immutable
data class YuyuTypography(
    val hello: TextStyle,
    val pageTitle: TextStyle,
    val navTitle: TextStyle,
    val rowTitle: TextStyle,
    val body: TextStyle,
    val facts: TextStyle,
    val section: TextStyle,
    val buttonSmall: TextStyle,
    val button: TextStyle,
    val buttonLarge: TextStyle,
    val pill: TextStyle,
    val tag: TextStyle,
    val proseGreeting: TextStyle,
    val code: TextStyle,
    val mono: TextStyle,
) {
    companion object {
        private fun token(
            fontSize: TextUnit,
            fontWeight: FontWeight,
            lineHeight: TextUnit,
            letterSpacing: TextUnit = TextUnit.Unspecified,
            fontFamily: FontFamily? = null,
        ): TextStyle = TextStyle(
            fontFamily = fontFamily,
            fontSize = fontSize,
            fontWeight = fontWeight,
            lineHeight = lineHeight,
            letterSpacing = letterSpacing,
            platformStyle = YuyuPlatformTextStyle,
            lineHeightStyle = YuyuLineHeightStyle,
        )

        val BUILT_IN = YuyuTypography(
            hello = token(fontSize = 26.sp, fontWeight = FontWeight.SemiBold, lineHeight = 32.sp, letterSpacing = (-0.4).sp),
            pageTitle = token(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, lineHeight = 34.sp, letterSpacing = (-0.5).sp),
            navTitle = token(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.sp),
            rowTitle = token(fontSize = 16.sp, fontWeight = FontWeight.Medium, lineHeight = 21.sp),
            body = token(fontSize = 16.sp, fontWeight = FontWeight.Normal, lineHeight = 23.sp),
            facts = token(fontSize = 13.sp, fontWeight = FontWeight.Normal, lineHeight = 18.sp),
            section = token(fontSize = 13.5.sp, fontWeight = FontWeight.Medium, lineHeight = 18.sp),
            buttonSmall = token(fontSize = 13.5.sp, fontWeight = FontWeight.Medium, lineHeight = 18.sp),
            button = token(fontSize = 15.sp, fontWeight = FontWeight.Medium, lineHeight = 20.sp),
            buttonLarge = token(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.sp),
            pill = token(fontSize = 12.5.sp, fontWeight = FontWeight.Medium, lineHeight = 16.sp),
            tag = token(fontSize = 11.sp, fontWeight = FontWeight.Medium, lineHeight = 14.sp),
            proseGreeting = token(fontFamily = YuyuSerifFont, fontSize = 24.sp, fontWeight = FontWeight.Normal, lineHeight = 30.sp),
            code = token(fontFamily = YuyuMonoFont, fontSize = 13.sp, fontWeight = FontWeight.Normal, lineHeight = 19.sp),
            mono = token(fontFamily = YuyuMonoFont, fontSize = 14.sp, fontWeight = FontWeight.Normal, lineHeight = 20.sp),
        )

        /** Resolves all typography tokens for [activeFonts], returning [BUILT_IN] when unchanged. */
        fun from(activeFonts: ActiveThemeFonts): YuyuTypography {
            val uiFamily = activeFonts.ui
            val headingFamily = activeFonts.heading ?: uiFamily
            val proseFamily = activeFonts.prose ?: uiFamily
            val codeFamily = activeFonts.code
            if (uiFamily == null && headingFamily == null && proseFamily == null && codeFamily == null) {
                return BUILT_IN
            }
            fun TextStyle.withFamily(family: FontFamily?): TextStyle =
                if (family != null) copy(fontFamily = family) else this
            val greetingFamily = proseFamily ?: headingFamily
            return YuyuTypography(
                hello = BUILT_IN.hello.withFamily(headingFamily),
                pageTitle = BUILT_IN.pageTitle.withFamily(headingFamily),
                navTitle = BUILT_IN.navTitle.withFamily(headingFamily),
                rowTitle = BUILT_IN.rowTitle.withFamily(uiFamily),
                body = BUILT_IN.body.withFamily(proseFamily),
                facts = BUILT_IN.facts.withFamily(uiFamily),
                section = BUILT_IN.section.withFamily(uiFamily),
                buttonSmall = BUILT_IN.buttonSmall.withFamily(uiFamily),
                button = BUILT_IN.button.withFamily(uiFamily),
                buttonLarge = BUILT_IN.buttonLarge.withFamily(uiFamily),
                pill = BUILT_IN.pill.withFamily(uiFamily),
                tag = BUILT_IN.tag.withFamily(uiFamily),
                proseGreeting = BUILT_IN.proseGreeting.withFamily(greetingFamily),
                code = BUILT_IN.code.withFamily(codeFamily),
                mono = BUILT_IN.mono.withFamily(codeFamily),
            )
        }
    }
}

/** CompositionLocal exposing the active [YuyuTypography] token set across the Compose tree. */
val LocalYuyuTypography = staticCompositionLocalOf { YuyuTypography.BUILT_IN }

/**
 * Type scale matching Kettu's cross-platform typography tokens with clean vertical metrics.
 * Each token reads [LocalYuyuTypography] so switching Appearance reading font or applying a
 * theme font updates all text surfaces reactively.
 */
object YuyuType {
    val hello: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.hello
    val pageTitle: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.pageTitle
    val navTitle: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.navTitle
    val rowTitle: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.rowTitle
    val body: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.body
    val facts: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.facts
    val section: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.section
    val buttonSmall: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.buttonSmall
    val button: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.button
    val buttonLarge: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.buttonLarge
    val pill: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.pill
    val tag: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.tag
    val proseGreeting: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.proseGreeting
    val code: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.code
    val mono: TextStyle
        @Composable
        get() = LocalYuyuTypography.current.mono
}

private fun TextStyle.withYuyuMetrics(): TextStyle = copy(
    platformStyle = YuyuPlatformTextStyle,
    lineHeightStyle = YuyuLineHeightStyle,
)

private val YuyuMaterialTypography: Typography by lazy {
    val baseTokens = YuyuTypography.BUILT_IN
    Typography().let { base ->
        Typography(
            displayLarge = base.displayLarge.withYuyuMetrics(),
            displayMedium = base.displayMedium.withYuyuMetrics(),
            displaySmall = base.displaySmall.withYuyuMetrics(),
            headlineLarge = base.headlineLarge.withYuyuMetrics(),
            headlineMedium = base.headlineMedium.withYuyuMetrics(),
            headlineSmall = base.headlineSmall.withYuyuMetrics(),
            titleLarge = baseTokens.navTitle,
            titleMedium = baseTokens.rowTitle,
            titleSmall = baseTokens.section,
            bodyLarge = baseTokens.body,
            bodyMedium = baseTokens.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
            bodySmall = baseTokens.facts,
            labelLarge = baseTokens.button,
            labelMedium = baseTokens.pill,
            labelSmall = baseTokens.tag,
        )
    }
}

private val YuyuSubtleRippleAlpha = RippleAlpha(
    draggedAlpha = 0.08f,
    focusedAlpha = 0.05f,
    hoveredAlpha = 0.04f,
    pressedAlpha = 0.05f,
)

/** Version counter incremented on in-app language switches to trigger live string recomposition. */
val LocalLanguageVersion = staticCompositionLocalOf { 0 }

/** Active user-selected app icon propagated to brand icon surfaces. */
val LocalYuyuAppIcon = staticCompositionLocalOf { YuyuAppIcon.Default }

/** True inside trust, pairing, sign-in, security, and recovery surfaces where themes never apply. */
val LocalProtectedSurface = staticCompositionLocalOf { false }

internal fun yuyuMaterialTypography(themeFonts: ActiveThemeFonts): Typography {
    val kettuType = YuyuTypography.from(themeFonts)
    val headingFamily = themeFonts.heading ?: themeFonts.ui
    if (kettuType === YuyuTypography.BUILT_IN && headingFamily == null) return YuyuMaterialTypography
    fun TextStyle.withFamily(family: FontFamily?): TextStyle =
        if (family != null) copy(fontFamily = family) else this
    return Typography(
        displayLarge = YuyuMaterialTypography.displayLarge.withFamily(headingFamily),
        displayMedium = YuyuMaterialTypography.displayMedium.withFamily(headingFamily),
        displaySmall = YuyuMaterialTypography.displaySmall.withFamily(headingFamily),
        headlineLarge = YuyuMaterialTypography.headlineLarge.withFamily(headingFamily),
        headlineMedium = YuyuMaterialTypography.headlineMedium.withFamily(headingFamily),
        headlineSmall = YuyuMaterialTypography.headlineSmall.withFamily(headingFamily),
        titleLarge = kettuType.navTitle,
        titleMedium = kettuType.rowTitle,
        titleSmall = kettuType.section,
        bodyLarge = kettuType.body,
        bodyMedium = kettuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
        bodySmall = kettuType.facts,
        labelLarge = kettuType.button,
        labelMedium = kettuType.pill,
        labelSmall = kettuType.tag,
    )
}

private fun buildMaterialColorScheme(colors: YuyuColors) = if (colors.isDark) {
    darkColorScheme(
        primary = colors.control,
        onPrimary = colors.onFill,
        secondary = colors.control,
        background = colors.app,
        onBackground = colors.ink,
        surface = colors.card,
        onSurface = colors.ink,
        surfaceVariant = colors.subtle,
        onSurfaceVariant = colors.ink2,
        outline = colors.line,
        outlineVariant = colors.lineSubtle,
        error = colors.dangerStrong,
    )
} else {
    lightColorScheme(
        primary = colors.control,
        onPrimary = colors.onFill,
        secondary = colors.control,
        background = colors.app,
        onBackground = colors.ink,
        surface = colors.card,
        onSurface = colors.ink,
        surfaceVariant = colors.subtle,
        onSurfaceVariant = colors.ink2,
        outline = colors.line,
        outlineVariant = colors.lineSubtle,
        error = colors.dangerStrong,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun YuyuTheme(
    appearance: AppearanceMode = AppearanceMode.System,
    textSizeStep: TextSizeStep? = null,
    languageVersion: Int = 0,
    appIcon: YuyuAppIcon = YuyuAppIcon.Default,
    themeStore: ThemeStore? = null,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val resolvedStore = themeStore ?: remember(context) { ThemeStore.getInstance(context) }
    val themeState by resolvedStore.state.collectAsState()
    val systemDark = isSystemInDarkTheme()

    // Single-mode themes pin the effective color mode while keeping user's own preference intact.
    val modePolicy = remember(appearance, themeState.pinnedMode) {
        YuyuColorModePolicy(
            userPreference = appearance.toPolicyPreference(),
            pinnedMode = themeState.pinnedMode,
        )
    }
    val isDark = modePolicy.isDark(systemIsDark = systemDark)

    val resolvedTheme = remember(
        isDark,
        themeState.selectedId,
        themeState.installed,
        themeState.activeSnapshot,
        themeState.brokenActiveTheme,
        themeState.optionValuesByTheme,
        themeState.generation,
    ) {
        themeState.resolveTheme(isDark = isDark)
    }
    val colors = remember(isDark, resolvedTheme) {
        val base = if (isDark) DarkYuyuColors else LightYuyuColors
        base.withThemeOverrides(resolvedTheme.colors)
    }
    val activeFonts = remember(resolvedTheme.fonts, themeState.cachedAssets, themeState.fontPreference) {
        ThemeFontLoader.resolve(
            resolved = resolvedTheme.fonts,
            cachedAssets = themeState.cachedAssets,
            userFontPref = themeState.fontPreference,
        )
    }
    val kettuTypography = remember(activeFonts) {
        YuyuTypography.from(activeFonts)
    }
    val typography = remember(activeFonts) {
        yuyuMaterialTypography(activeFonts)
    }
    val m3Scheme = remember(colors) { buildMaterialColorScheme(colors) }

    // Text size multiplies the OS font scale rather than replacing it; themes never override it.
    val currentDensity = LocalDensity.current
    val systemFontScale = LocalConfiguration.current.fontScale
    val effectiveFontScale = resolveEffectiveFontScale(systemFontScale, textSizeStep)
    val effectiveDensity = if (effectiveFontScale != currentDensity.fontScale) {
        Density(density = currentDensity.density, fontScale = effectiveFontScale)
    } else {
        currentDensity
    }
    val pressIndication = remember(colors.hover) { YuyuPressIndication(colors.hover) }
    val rippleConfig = remember(colors.ink) {
        RippleConfiguration(color = colors.ink, rippleAlpha = YuyuSubtleRippleAlpha)
    }

    CompositionLocalProvider(
        LocalYuyuColors provides colors,
        LocalYuyuRadii provides resolvedTheme.radii,
        LocalActiveThemeFonts provides activeFonts,
        LocalYuyuTypography provides kettuTypography,
        LocalThemeStore provides resolvedStore,
        LocalFontPreference provides themeState.fontPreference,
        LocalProtectedSurface provides false,
        LocalDensity provides effectiveDensity,
        LocalLanguageVersion provides languageVersion,
        LocalYuyuAppIcon provides appIcon,
    ) {
        MaterialTheme(
            colorScheme = m3Scheme,
            typography = typography,
        ) {
            // Provided inside MaterialTheme so M3's default ripple does not override YuyuPressIndication.
            CompositionLocalProvider(
                LocalIndication provides pressIndication,
                LocalRippleConfiguration provides rippleConfig,
                content = content,
            )
        }
    }
}

/**
 * Forces built-in Kettu palette, radii, and typography (following only light/dark color mode)
 * for trust, pairing approval, sign-in, security lock, destructive confirmation, and broken-theme
 * recovery surfaces so third-party themes cannot obscure or spoof critical actions.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun YuyuProtectedSurface(
    content: @Composable () -> Unit,
) {
    val isDark = Palette.colors.isDark
    val builtInColors = if (isDark) DarkYuyuColors else LightYuyuColors
    val m3Scheme = remember(isDark) { buildMaterialColorScheme(builtInColors) }
    val pressIndication = remember(builtInColors.hover) { YuyuPressIndication(builtInColors.hover) }
    val rippleConfig = remember(builtInColors.ink) {
        RippleConfiguration(color = builtInColors.ink, rippleAlpha = YuyuSubtleRippleAlpha)
    }

    CompositionLocalProvider(
        LocalProtectedSurface provides true,
        LocalYuyuColors provides builtInColors,
        LocalYuyuRadii provides YuyuResolvedRadii.BUILT_IN,
        LocalActiveThemeFonts provides ActiveThemeFonts.BUILT_IN,
        LocalYuyuTypography provides YuyuTypography.BUILT_IN,
    ) {
        MaterialTheme(
            colorScheme = m3Scheme,
            typography = YuyuMaterialTypography,
        ) {
            CompositionLocalProvider(
                LocalIndication provides pressIndication,
                LocalRippleConfiguration provides rippleConfig,
                content = content,
            )
        }
    }
}

/**
 * Lays the system bars out for Kettu's own light or dark, which can differ from the phone's, so
 * their icons stay readable over the app while keeping gesture navigation truly edge-to-edge.
 */
@Composable
fun SystemBarsFollowTheme(activity: ComponentActivity) {
    val dark = Palette.colors.isDark
    DisposableEffect(activity, dark) {
        activity.enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark },
            navigationBarStyle = SystemBarStyle.auto(LIGHT_SCRIM, DARK_SCRIM) { dark },
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            activity.window.isNavigationBarContrastEnforced = false
        }
        onDispose { }
    }
}

// The scrims enableEdgeToEdge puts behind three-button navigation by default on older Android.
private const val LIGHT_SCRIM = 0xe6FFFFFF.toInt()
private const val DARK_SCRIM = 0x801b1b1b.toInt()
