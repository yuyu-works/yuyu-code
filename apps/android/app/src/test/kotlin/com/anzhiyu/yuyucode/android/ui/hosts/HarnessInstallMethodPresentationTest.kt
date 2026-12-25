package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class HarnessInstallMethodPresentationTest {

    private fun withLocale(locale: String, block: () -> Unit) {
        val previous = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = locale
        try {
            block()
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }

    private fun method(available: Boolean) = AgentStatus.InstallMethod(
        id = "brew",
        label = "Homebrew",
        command = "brew install claude-code",
        available = available,
    )

    @Test
    fun unavailableMethodShowsLocalizedNotFoundBadgeAndAvailableMethodShowsNone() {
        withLocale("zh-CN") {
            val unavailable = installMethodPresentation(method(available = false))
            assertEquals("未找到", unavailable.unavailableBadge)
            assertFalse(unavailable.isClickable)

            val available = installMethodPresentation(method(available = true))
            assertNull(available.unavailableBadge)
            assertTrue(available.isClickable)
        }

        withLocale("en") {
            val unavailable = installMethodPresentation(method(available = false))
            assertEquals("not found", unavailable.unavailableBadge)
            assertFalse(unavailable.isClickable)

            val available = installMethodPresentation(method(available = true))
            assertNull(available.unavailableBadge)
            assertTrue(available.isClickable)
        }
    }

    @Test
    fun semanticsMarksUnavailableMethodDisabledWithStateDescriptionInBothLanguages() {
        for ((locale, expectedState) in listOf("zh-CN" to "未找到", "en" to "not found")) {
            withLocale(locale) {
                val unavailableConfig = SemanticsConfiguration().apply {
                    installMethodSemantics(method(available = false))
                }
                assertEquals(Role.Button, unavailableConfig.getOrNull(SemanticsProperties.Role))
                assertNotNull(unavailableConfig.getOrNull(SemanticsProperties.Disabled))
                assertEquals(expectedState, unavailableConfig.getOrNull(SemanticsProperties.StateDescription))

                val availableConfig = SemanticsConfiguration().apply {
                    installMethodSemantics(method(available = true))
                }
                assertEquals(Role.Button, availableConfig.getOrNull(SemanticsProperties.Role))
                assertNull(availableConfig.getOrNull(SemanticsProperties.Disabled))
                assertNull(availableConfig.getOrNull(SemanticsProperties.StateDescription))
            }
        }
    }
}
