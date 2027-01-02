package com.anzhiyu.yuyucode.android.app

import java.io.File
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BenchExtrasGuardTest {

    @Test
    fun `release builds ignore every demo and benchmark intent extra`() {
        assertNull(
            resolveBenchDemoLaunch(
                allowBenchExtras = false,
                demo = true,
                bench = false,
                benchLists = false,
                benchBots = false,
            ),
        )
        assertNull(
            resolveBenchDemoLaunch(
                allowBenchExtras = false,
                demo = true,
                bench = true,
                benchLists = true,
                benchBots = true,
            ),
        )
        assertFalse(shouldPlayBenchStream(allowBenchExtras = false, benchStream = true))
    }

    @Test
    fun `debug and bench builds require kettu_demo and kettu_bench for bench sub-flags`() {
        assertNull(
            resolveBenchDemoLaunch(
                allowBenchExtras = true,
                demo = false,
                bench = true,
                benchLists = true,
                benchBots = true,
            ),
        )
        assertEquals(
            BenchDemoLaunch(bench = false, benchLists = false, benchBots = false),
            resolveBenchDemoLaunch(
                allowBenchExtras = true,
                demo = true,
                bench = false,
                benchLists = true,
                benchBots = true,
            ),
        )
        assertEquals(
            BenchDemoLaunch(bench = true, benchLists = true, benchBots = true),
            resolveBenchDemoLaunch(
                allowBenchExtras = true,
                demo = true,
                bench = true,
                benchLists = true,
                benchBots = true,
            ),
        )
        assertTrue(shouldPlayBenchStream(allowBenchExtras = true, benchStream = true))
        assertFalse(shouldPlayBenchStream(allowBenchExtras = true, benchStream = false))
    }

    @Test
    fun `MainActivity gates every bench extra with DEBUG or BENCH and release leaves BENCH false`() {
        val mainActivity = File("src/main/kotlin/com/anzhiyu/yuyucode/android/app/MainActivity.kt").readText()
        val loadDemo = mainActivity
            .substringAfter("private fun loadDemoHost(intent: Intent?)")
            .substringBefore("\n    private fun handleIntent")
        assertTrue("BuildConfig.DEBUG || BuildConfig.BENCH" in loadDemo)
        for (extra in listOf("kettu_demo", "kettu_bench", "kettu_bench_lists", "kettu_bench_bots")) {
            val quoted = "\"$extra\""
            assertTrue(quoted in loadDemo, "$extra must be read inside loadDemoHost")
            assertEquals(1, mainActivity.split(quoted).size - 1, "$extra must only be read inside loadDemoHost")
        }

        val streamBlock = mainActivity
            .substringAfter("private fun handleIntent(intent: Intent?)")
            .substringBefore("intent.data?.let")
        assertTrue("BuildConfig.DEBUG || BuildConfig.BENCH" in streamBlock)
        assertTrue("\"kettu_bench_stream\"" in streamBlock)
        assertEquals(1, mainActivity.split("\"kettu_bench_stream\"").size - 1)

        val gradle = File("build.gradle.kts").readText()
        assertTrue("buildConfigField(\"boolean\", \"BENCH\", \"false\")" in gradle)
        assertFalse(
            "withBuildType(\"release\")" in gradle &&
                "put(\"BENCH\", BuildConfigField(\"boolean\", \"true\"" in gradle.substringAfter("withBuildType(\"release\")"),
        )
    }
}
