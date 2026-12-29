package com.anzhiyu.yuyucode.android.ui.marketplace

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.CatalogSkill
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h700dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MarketNamesLayoutTest {
    @Test
    fun computerNamesCanUseTheSecondRow() {
        for ((locale, name) in listOf("en" to "MacBook Pro", "zh-CN" to "书房里的电脑")) {
            val host = HostModel(
                KnownHost(name = name, publicKey = ByteArray(32) { 3 }),
                FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
            )
            var picked = false
            try {
                LargeTextAndNarrowLayoutTest().withScene(320, 700, 2f, locale, content = {
                    MarketTopBar(
                        title = YuyuStrings.t("Marketplace"),
                        onBack = {},
                        hostSwitcher = { MarketHostSwitchCapsule(host) { picked = true } },
                    )
                }) {
                    val (_, layout) = assertTextUnclipped(name)
                    assertFalse(layout.isLineEllipsized(0))
                    assertTrue(assertButtonOnScreen(name).config[SemanticsActions.OnClick].action!!.invoke())
                    assertTrue(picked)
                }
            } finally {
                host.stop()
            }
        }
    }

    @Test
    fun installMovesBelowOnlyWhenTheNameWouldBeCutOff() {
        checkItem("en", "Figma", 2f, stacked = true)
        checkItem("zh-CN", "文件搜索", 2f, stacked = true)
        checkItem("en", "A", 2f, stacked = false)
        checkItem("en", "Figma", 1f, stacked = false)
    }

    private fun checkItem(locale: String, title: String, scale: Float, stacked: Boolean) {
        val entry = DiscoverEntry(
            key = "skill", itemKind = "skill", itemId = "id", filterKind = DiscoverKindFilter.Skills,
            title = title, description = "", publisher = "Team", verified = true,
            communityInstalls = null, iconUrl = null, siteUrl = null,
            payload = DiscoverPayload.CatalogSkillPayload(CatalogSkill("id", title)), installedMatch = null,
        )
        var installed = 0
        LargeTextAndNarrowLayoutTest().withScene(320, 700, scale, locale, content = {
            Box(Modifier.padding(horizontal = 16.dp)) {
                MarketDiscoverRow(
                    entry, omitKindInMeta = true, installing = false,
                    onOpen = { error("The install action must not open the item") },
                    onInstallClick = { installed++ },
                )
            }
        }) {
            val (name, layout) = assertTextUnclipped(title)
            assertFalse(layout.isLineEllipsized(layout.lineCount - 1))
            val install = assertButtonOnScreen(YuyuStrings.t("Install"))
            assertEquals(stacked, install.boundsInRoot.top >= name.boundsInRoot.bottom)
            assertTrue(install.config[SemanticsActions.OnClick].action!!.invoke())
            assertEquals(1, installed)
        }
    }
}
