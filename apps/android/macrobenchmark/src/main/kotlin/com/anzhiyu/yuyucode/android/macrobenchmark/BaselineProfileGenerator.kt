package com.anzhiyu.yuyucode.android.macrobenchmark

import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test

/** Writes the app's Baseline Profile and Startup Profile: `./gradlew :app:generateBaselineProfile`. */
class BaselineProfileGenerator {
    @get:Rule
    val rule = BaselineProfileRule()

    /** A cold start to Home, which also makes the Startup Profile. */
    @Test
    fun startup() = rule.collect(packageName = PACKAGE, includeInStartupProfile = true) {
        killProcess()
        startOnDemo()
    }

    /** Home scrolling (300 sessions, 20 projects), Bot chat, and Inbox scrolling (200 items). */
    @Test
    fun homeInboxAndBot() = rule.collect(packageName = PACKAGE) {
        killProcess()
        startOnBenchLists(withBots = true)
        openBotChat()
        Thread.sleep(1_500)
        device.pressBack()
        check(device.wait(Until.hasObject(By.res("home_list")), 15_000)) { "Did not return to Home" }
        scrollHome(distanceDp = 4_000)
        openInbox()
        scrollInbox(distanceDp = 4_000)
    }

    /** Home and a session: opening it, scrolling its thread and a turn streaming into it. */
    @Test
    fun session() = rule.collect(packageName = PACKAGE) {
        killProcess()
        startOnDemo()
        openBenchSession()
        Thread.sleep(2_000)
        streamTurn()
        scrollThread(distanceDp = 5_000)
        device.pressBack()
    }
}
