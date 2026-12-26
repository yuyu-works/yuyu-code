package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class SecuritySettingsGuardTest {

    @Test
    fun `changing app lock delay requires biometric verification`() {
        val file = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/settings/YouAndSettingsScreens.kt")
        assertTrue(file.isFile)
        val lines = file.readLines()
        val idx = lines.indexOfFirst { "setLockDelaySeconds(" in it }
        assertTrue(idx >= 0, "setLockDelaySeconds call not found")
        val context = lines.subList(maxOf(0, idx - 8), idx + 1).joinToString("\n")
        assertTrue(
            "verifyAndRun(" in context,
            "Changing lock delay must verify via verifyAndRun(...)",
        )
    }

    @Test
    fun `BotWorkRequestCard has no unreachable direct respondToPermission fallback`() {
        val file = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotThreadCardsV2.kt")
        assertTrue(file.isFile)
        assertFalse(
            "respondToPermission(" in file.readText(),
            "Dead direct respondToPermission fallback should be removed from BotThreadCardsV2.kt",
        )
    }
}
