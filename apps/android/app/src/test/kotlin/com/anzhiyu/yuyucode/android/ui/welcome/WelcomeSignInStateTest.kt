package com.anzhiyu.yuyucode.android.ui.welcome

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class WelcomeSignInStateTest {

    private fun withLocale(locale: String, block: () -> Unit) {
        val previous = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = locale
        try {
            block()
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }

    @Test
    fun waitingSignInShowsCancelAndReturnsToSignInOnceIdleInBothLanguages() {
        withLocale("zh-CN") {
            val waiting = welcomeSignInActions(signingIn = true)
            assertEquals("正在登录…", waiting.primaryLabel)
            assertFalse(waiting.canSignIn)
            assertTrue(waiting.showCancel)
            assertEquals("取消", waiting.cancelLabel)

            val idle = welcomeSignInActions(signingIn = false)
            assertEquals(YuyuStrings.t("Continue with kettu.sh"), idle.primaryLabel)
            assertTrue(idle.canSignIn)
            assertFalse(idle.showCancel)

            val limitIdle = welcomeSignInActions(signingIn = false, deviceLimitHit = true)
            assertEquals("重试", limitIdle.primaryLabel)
            assertTrue(limitIdle.canSignIn)
            assertFalse(limitIdle.showCancel)

            val limitWaiting = welcomeSignInActions(signingIn = true, deviceLimitHit = true)
            assertEquals("正在登录…", limitWaiting.primaryLabel)
            assertFalse(limitWaiting.canSignIn)
            assertTrue(limitWaiting.showCancel)
            assertEquals("取消", limitWaiting.cancelLabel)
        }

        withLocale("en") {
            val waiting = welcomeSignInActions(signingIn = true)
            assertEquals("Signing in…", waiting.primaryLabel)
            assertFalse(waiting.canSignIn)
            assertTrue(waiting.showCancel)
            assertEquals("Cancel", waiting.cancelLabel)

            val idle = welcomeSignInActions(signingIn = false)
            assertEquals(YuyuStrings.t("Continue with kettu.sh"), idle.primaryLabel)
            assertTrue(idle.canSignIn)
            assertFalse(idle.showCancel)

            val limitIdle = welcomeSignInActions(signingIn = false, deviceLimitHit = true)
            assertEquals("Try again", limitIdle.primaryLabel)
            assertTrue(limitIdle.canSignIn)
            assertFalse(limitIdle.showCancel)
        }
    }

    @Test
    fun cancelWelcomeSignInClearsPendingOAuthBeforeCancellingAccountSignIn() {
        val order = mutableListOf<String>()
        cancelWelcomeSignIn(
            cancelPendingOAuth = { order += "browser" },
            cancelAccountSignIn = { order += "account" },
        )
        assertEquals(listOf("browser", "account"), order)
    }
}
