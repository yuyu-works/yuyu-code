package com.anzhiyu.yuyucode.android.system

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon.Default
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon.Ink
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon.Paper

class AppIconSwitcherTest {
    private class Entries(vararg on: YuyuAppIcon, override var chosen: YuyuAppIcon? = null) : LauncherEntries {
        val on = on.toMutableSet()

        override fun isOn(icon: YuyuAppIcon) = icon in on

        override fun turn(icon: YuyuAppIcon, on: Boolean) {
            if (on) this.on.add(icon) else this.on.remove(icon)
            assertTrue(this.on.isNotEmpty(), "Each individual launcher change must leave an entry enabled")
        }
    }

    @Test
    fun `the old entry stays on while the app is on screen`() {
        val entries = Entries(Default)
        entries.choose(Ink)
        assertEquals(setOf(Default, Ink), entries.on)
        assertEquals(Ink, entries.current())

        // Off screen, only the new one is left.
        assertTrue(entries.turnOffOthers())
        assertEquals(setOf(Ink), entries.on)
        assertEquals(Ink, entries.current())
    }

    @Test
    fun `the last of several choices is the one that stays`() {
        val entries = Entries(Default)
        entries.choose(Ink)
        entries.choose(Paper)
        assertEquals(Paper, entries.current())
        entries.turnOffOthers()
        assertEquals(setOf(Paper), entries.on)

        entries.choose(Ink)
        entries.choose(Paper)
        entries.turnOffOthers()
        assertEquals(setOf(Paper), entries.on)
    }

    @Test
    fun `at a start one entry is on`() {
        // The app went away before the old entry was turned off.
        val left = Entries(Default, Ink, chosen = Ink)
        assertTrue(left.turnOffOthers(except = Ink))
        assertEquals(setOf(Ink), left.on)

        // A saved choice can outlive a process that did not finish enabling the new entry.
        val interrupted = Entries(Default, chosen = Paper)
        assertTrue(interrupted.turnOffOthers())
        assertEquals(setOf(Default), interrupted.on)
        assertEquals(Default, interrupted.current())

        val none = Entries()
        assertTrue(none.turnOffOthers())
        assertEquals(setOf(Default), none.on)

        // An install from before the choice was kept.
        val before = Entries(Paper)
        assertTrue(before.turnOffOthers(except = Paper))
        assertEquals(setOf(Paper), before.on)
        assertEquals(Paper, before.current())
    }

    @Test
    fun `a start from an old entry does not turn that one off under the app`() {
        val entries = Entries(Default, Ink, Paper, chosen = Ink)
        assertFalse(entries.turnOffOthers(except = Default))
        assertEquals(setOf(Default, Ink), entries.on)
        assertTrue(entries.turnOffOthers())
        assertEquals(setOf(Ink), entries.on)
    }

    @Test
    fun launcherCleanupFollowsTheApplicationLifecycle() {
        val root = java.io.File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        val services = root.resolve("system/PlatformServices.kt").readText()
        val apply = services.substringAfter("fun apply(context: Context, target: YuyuAppIcon)").substringBefore("\n    }")
        assertFalse("COMPONENT_ENABLED_STATE_DISABLED" in apply)
        assertTrue("AppShortcutsController.refreshForActiveLauncherIcon" in apply)
        val activity = root.resolve("app/MainActivity.kt").readText()
        assertTrue("AppIconSwitcher.onStart(applicationContext, launchedFrom = intent.component)" in activity)
        val model = root.resolve("app/AppModel.kt").readText()
        val background = model.substringAfter("fun onEnterBackground()").substringBefore("\n    }")
        assertTrue("AppIconSwitcher.onLeftScreen(context)" in background)
    }
}
