package com.anzhiyu.yuyucode.android.ui.welcome

import android.app.Application
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.util.TypedValue
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon
import com.anzhiyu.yuyucode.android.theme.previewDrawableRes
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35],
    qualifiers = "w320dp-h640dp-mdpi",
    application = Application::class,
    manifest = Config.NONE,
    shadows = [WelcomeBackButtonAndStageTest.BrandDrawableResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WelcomeBackButtonAndStageTest {

    @Implements(Resources::class)
    class BrandDrawableResources {
        @RealObject lateinit var resources: Resources

        @Implementation
        protected fun getValue(id: Int, outValue: TypedValue, resolveRefs: Boolean) {
            if (id == YuyuAppIcon.Default.previewDrawableRes()) {
                outValue.type = TypedValue.TYPE_STRING
                outValue.string = "res/drawable/app_icon_preview_yuyu.png"
                outValue.assetCookie = 1
                return
            }
            resources.getValueForDensity(id, 0, outValue, resolveRefs)
        }

        @Implementation
        protected fun getDrawable(id: Int, theme: Resources.Theme?): Drawable? =
            if (id == YuyuAppIcon.Default.previewDrawableRes()) {
                BitmapDrawable(resources, Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888))
            } else {
                resources.getDrawableForDensity(id, 0, theme)
            }
    }

    private data class StepCase(
        val label: String,
        val step: WelcomeStep,
        val hasComputers: Boolean = false,
        val paired: Boolean = false,
        val expectedHeight800: Float,
        val expectedHeight873: Float,
    )

    @Test
    fun backButtonHasAccessibleNameAnd320InstallAndScanCardsClearIt() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            for ((step, isPair) in listOf(WelcomeStep.Install to false, WelcomeStep.PairOrDone to true)) {
                var popped = 0
                var cardBounds: Rect? = null
                LargeTextAndNarrowLayoutTest().withScene(320, 640, 1f, content = {
                    Box(modifier = Modifier.fillMaxSize()) {
                        OnboardingSeaStage(
                            scene = welcomeSeaScene(step, paired = false),
                            height = welcomeStageHeight(step, hasComputers = false, paired = false, screenHeightDp = 640),
                        ) {
                            val measure = Modifier.onGloballyPositioned { coords ->
                                cardBounds = coords.boundsInRoot()
                            }
                            if (isPair) {
                                PairStageArt(paired = false, cardModifier = measure)
                            } else {
                                ComputersStageArt(hasComputers = false, cardModifier = measure)
                            }
                        }
                        WelcomeBackButton(
                            onClick = { popped += 1 },
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .padding(start = 16.dp, top = 8.dp),
                        )
                    }
                }) {
                    settle {
                        cardBounds != null && allNodes().any { node ->
                            node.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Back") == true
                        }
                    }
                    val backNode = allNodes().single { node ->
                        node.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Back") == true
                    }
                    assertEquals(Role.Button, backNode.config.getOrNull(SemanticsProperties.Role))
                    assertTrue(backNode.config[SemanticsActions.OnClick].action!!.invoke())
                    assertEquals(1, popped)

                    val backBounds = backNode.boundsInRoot
                    val card = requireNotNull(cardBounds)
                    assertFalse(
                        "$step card ($card) must not touch back button ($backBounds) on 320x640",
                        card.overlaps(backBounds),
                    )
                    assertTrue(
                        "$step card left (${card.left}) should stay clear of back button right (${backBounds.right})",
                        card.left > backBounds.right,
                    )
                }
            }
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }

    @Test
    fun normalPhones360x800And393x873KeepExactDevStageHeightsAndCardPositions() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            val cases = listOf(
                StepCase("Welcome", WelcomeStep.Welcome, expectedHeight800 = 360f, expectedHeight873 = 364f),
                StepCase("Choose", WelcomeStep.Choose, expectedHeight800 = 226f, expectedHeight873 = 226f),
                StepCase("SignIn", WelcomeStep.SignIn, expectedHeight800 = 240f, expectedHeight873 = 240f),
                StepCase("Computers(some)", WelcomeStep.Computers, hasComputers = true, expectedHeight800 = 196f, expectedHeight873 = 196f),
                StepCase("Computers(empty)", WelcomeStep.Computers, hasComputers = false, expectedHeight800 = 224f, expectedHeight873 = 224f),
                StepCase("Install", WelcomeStep.Install, hasComputers = false, expectedHeight800 = 224f, expectedHeight873 = 224f),
                StepCase("Notifications", WelcomeStep.Notifications, expectedHeight800 = 208f, expectedHeight873 = 208f),
                StepCase("LocalNetwork", WelcomeStep.LocalNetwork, expectedHeight800 = 236f, expectedHeight873 = 236f),
                StepCase("PairOrDone(unpaired)", WelcomeStep.PairOrDone, paired = false, expectedHeight800 = 244f, expectedHeight873 = 244f),
                StepCase("PairOrDone(paired)", WelcomeStep.PairOrDone, paired = true, expectedHeight800 = 264f, expectedHeight873 = 264f),
            )

            for ((widthDp, heightDp) in listOf(360 to 800, 393 to 873)) {
                for (c in cases) {
                    val expectedH = if (heightDp == 800) c.expectedHeight800 else c.expectedHeight873
                    val actualH = welcomeStageHeight(c.step, c.hasComputers, c.paired, heightDp).value
                    assertEquals("${widthDp}x${heightDp} ${c.label} stageHeight", expectedH, actualH, 0.01f)

                    var stageBounds: Rect? = null
                    var artBounds: Rect? = null
                    var artSize: IntSize? = null
                    LargeTextAndNarrowLayoutTest().withScene(widthDp, heightDp, 1f, content = {
                        Box(modifier = Modifier.fillMaxSize()) {
                            Box(
                                modifier = Modifier.onGloballyPositioned { coords ->
                                    stageBounds = coords.boundsInRoot()
                                },
                            ) {
                                OnboardingSeaStage(
                                    scene = welcomeSeaScene(c.step, paired = c.paired),
                                    height = welcomeStageHeight(c.step, c.hasComputers, c.paired, heightDp),
                                ) {
                                    val measure = Modifier.onGloballyPositioned { coords ->
                                        artBounds = coords.boundsInRoot()
                                        artSize = coords.size
                                    }
                                    when (c.step) {
                                        WelcomeStep.Welcome -> WelcomeStageArt()
                                        WelcomeStep.Choose -> ChooseStageArt()
                                        WelcomeStep.SignIn -> SignInStageArt(deviceLimitHit = false, cardModifier = measure)
                                        WelcomeStep.Computers -> ComputersStageArt(hasComputers = c.hasComputers, cardModifier = measure)
                                        WelcomeStep.Install -> ComputersStageArt(hasComputers = false, cardModifier = measure)
                                        WelcomeStep.Notifications -> NotificationsStageArt(cardModifier = measure)
                                        WelcomeStep.LocalNetwork -> LocalNetworkStageArt(cardModifier = measure)
                                        WelcomeStep.PairOrDone -> PairStageArt(paired = c.paired, cardModifier = measure)
                                    }
                                }
                            }
                        }
                    }) {
                        settle { stageBounds != null }
                        val stage = requireNotNull(stageBounds)
                        assertEquals("${widthDp}x${heightDp} ${c.label} stage.top", 0f, stage.top, 0.5f)
                        assertEquals("${widthDp}x${heightDp} ${c.label} stage.left", 0f, stage.left, 0.5f)
                        assertEquals("${widthDp}x${heightDp} ${c.label} stage.width", widthDp.toFloat(), stage.width, 0.5f)
                        assertEquals("${widthDp}x${heightDp} ${c.label} stage.height", expectedH, stage.height, 0.5f)

                        val art = artBounds
                        when {
                            c.step == WelcomeStep.SignIn -> {
                                assertNotNull(art)
                                assertEquals(216f, art!!.width, 0.5f)
                                assertEquals(expectedH - 12f, art.bottom, 0.5f)
                                assertEquals(widthDp / 2f, (art.left + art.right) / 2f, 0.5f)
                            }
                            c.step == WelcomeStep.Install || (c.step == WelcomeStep.Computers && !c.hasComputers) -> {
                                // Unrotated 220dp card centered in stage (padding 60dp does not shrink 360/393 widths).
                                assertNotNull(art)
                                assertEquals(220, artSize?.width)
                                assertEquals(widthDp / 2f, (art!!.left + art.right) / 2f, 1.0f)
                                assertEquals(expectedH / 2f, (art.top + art.bottom) / 2f, 1.0f)
                            }
                            c.step == WelcomeStep.Computers && c.hasComputers -> {
                                assertNotNull(art)
                                assertEquals(widthDp / 2f, (art!!.left + art.right) / 2f, 1.0f)
                                assertEquals(expectedH / 2f, (art.top + art.bottom) / 2f, 1.0f)
                            }
                            c.step == WelcomeStep.Notifications -> {
                                assertNotNull(art)
                                assertEquals(210f, art!!.width, 0.5f)
                                assertEquals(166f, art.height, 0.5f)
                                assertEquals(expectedH, art.bottom, 0.5f)
                                assertEquals(widthDp / 2f, (art.left + art.right) / 2f, 0.5f)
                            }
                            c.step == WelcomeStep.LocalNetwork -> {
                                assertNotNull(art)
                                assertEquals(expectedH - 16f, art!!.bottom, 0.5f)
                                assertEquals(widthDp / 2f, (art.left + art.right) / 2f, 0.5f)
                            }
                            c.step == WelcomeStep.PairOrDone && !c.paired -> {
                                // Matches dev's PairStageArt (padding 60dp + width 248dp -> 240dp on 360, 248dp on 393).
                                assertNotNull(art)
                                assertEquals(minOf(248, widthDp - 120), artSize?.width)
                                assertEquals(widthDp / 2f, (art!!.left + art.right) / 2f, 1.0f)
                                assertEquals(expectedH / 2f, (art.top + art.bottom) / 2f, 1.0f)
                            }
                        }
                    }
                }
            }
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }
}
