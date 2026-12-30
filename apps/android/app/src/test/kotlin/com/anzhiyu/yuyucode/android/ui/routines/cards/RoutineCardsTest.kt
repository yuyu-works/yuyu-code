package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.routines.sameSettings
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import kotlinx.serialization.json.JsonNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineCardsTest {
    @Test
    fun routineCardsDefaultOnInDebugAndReleaseBuilds() {
        assertTrue(ROUTINE_CARDS)
        assertTrue(resolveRoutineCardsEnabled(isDebug = true))
        assertTrue(resolveRoutineCardsEnabled(isDebug = false))
    }

    @Test
    fun releaseBuildAlwaysUsesNewPageEvenWhenDebugOverrideRequestsOldPage() {
        assertTrue(resolveRoutineCardsEnabled(isDebug = false, debugOverride = false))
        assertTrue(resolveRoutineCardsEnabled(isDebug = false, debugOverride = true))
    }

    @Test
    fun debugBuildCanStillFallBackToOldPageWithExplicitFalseExtra() {
        assertFalse(resolveRoutineCardsEnabled(isDebug = true, debugOverride = false))
        assertTrue(resolveRoutineCardsEnabled(isDebug = true, debugOverride = true))
    }

    @Test
    fun standalonePresetLabelsLevelClearingAndSameSettingsFollowPermissionsRules() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            assertEquals("Ask each time", permissionModeLabel("ask"))
            assertEquals("Accept edits", permissionModeLabel("accept-edits"))
            assertEquals("Auto", permissionModeLabel("auto"))
            assertEquals("Full access", permissionModeLabel("full-access"))
            assertEquals("custom-preset", permissionModeLabel("custom-preset"))

            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("每次询问", permissionModeLabel("ask"))
            assertEquals("接受编辑", permissionModeLabel("accept-edits"))
            assertEquals("自动", permissionModeLabel("auto"))
            assertEquals("完全访问", permissionModeLabel("full-access"))

            val fullStandalone = Routine(
                id = "rt-full",
                name = "Nightly",
                prompt = "Run",
                agentId = "claude-code",
                trigger = RoutineTrigger(schedule = Schedule.STANDARD),
                scope = PermissionScope(PermissionScope.Level.COMMANDS, web = false),
                permissionMode = "full-access",
            )
            // Staying on the preset row sends nothing.
            assertNull(
                routineLevelChange(
                    fullStandalone,
                    PermissionScope.Level.COMMANDS,
                    full = false,
                    keepPreset = true,
                    fullAvailable = false,
                ),
            )
            // Picking any scope tier — including the same stored level (COMMANDS) — clears permissionMode.
            for (tier in PermissionScope.Level.entries) {
                val change = routineLevelChange(
                    fullStandalone,
                    tier,
                    full = false,
                    keepPreset = false,
                    fullAvailable = false,
                )
                assertEquals(
                    RoutineChange.Scope(
                        fullStandalone.scope.copy(level = tier),
                        botFullAccess = null,
                        clearPermissionMode = true,
                    ),
                    change,
                )
                assertEquals(JsonNull, change!!.toJsonFields()["permissionMode"])
            }
            // Without a preset, picking the same level is a no-op and picking another omits permissionMode.
            val plain = fullStandalone.copy(permissionMode = null)
            assertNull(
                routineLevelChange(
                    plain,
                    PermissionScope.Level.COMMANDS,
                    full = false,
                    keepPreset = false,
                    fullAvailable = false,
                ),
            )
            val plainEdit = routineLevelChange(
                plain,
                PermissionScope.Level.EDIT,
                full = false,
                keepPreset = false,
                fullAvailable = false,
            )!!
            assertFalse("permissionMode" in plainEdit.toJsonFields())

            // Bot routines never clear permissionMode.
            val bot = fullStandalone.copy(botId = "bot-1")
            val botRead = routineLevelChange(
                bot,
                PermissionScope.Level.READ,
                full = false,
                keepPreset = false,
                fullAvailable = true,
            )!!
            assertFalse(botRead.clearPermissionMode)
            assertFalse("permissionMode" in botRead.toJsonFields())

            // Changing permissionMode remotely invalidates sameSettings so an open sheet cannot overwrite.
            assertTrue(fullStandalone.sameSettings(fullStandalone.copy()))
            assertFalse(fullStandalone.sameSettings(fullStandalone.copy(permissionMode = "auto")))
            assertFalse(fullStandalone.sameSettings(fullStandalone.copy(permissionMode = null)))
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }
}
