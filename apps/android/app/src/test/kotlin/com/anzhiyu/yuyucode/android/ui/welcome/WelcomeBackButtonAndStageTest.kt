package com.anzhiyu.yuyucode.android.ui.welcome

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WelcomeBackButtonAndStageTest {

    @Test
    fun backButtonHasAccessibleNameAndClearsStageCardOnSmallScreen() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            var popped = 0
            var artContainerTopPx: Float? = null
            LargeTextAndNarrowLayoutTest().withScene(320, 640, 1f, content = {
                Box(modifier = Modifier.fillMaxSize()) {
                    OnboardingSnowStage(
                        height = welcomeStageHeightDp(
                            step = WelcomeStep.PairOrDone,
                            topSafeInset = 0.dp,
                            hasAccountComputers = false,
                            hasPairedHosts = false,
                        ),
                        showNearHill = false,
                        reserveBackButtonClearance = true,
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .onGloballyPositioned { coords ->
                                    artContainerTopPx = coords.boundsInRoot().top
                                },
                        ) {
                            PairStageArt(paired = false)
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
                    artContainerTopPx != null && allNodes().any { node ->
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
                val artTop = artContainerTopPx
                assertNotNull(artTop)
                assertTrue(
                    "Expected stage art container (top=$artTop) to clear back button (bottom=${backBounds.bottom})",
                    artTop!! >= backBounds.bottom + 8f,
                )
            }
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }
}
