package com.anzhiyu.yuyucode.android.ui.welcome

import java.io.File
import kotlin.math.abs
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class OnboardingSeaStageTest {

    @Test
    fun `every welcome step resolves to the intended sea scene`() {
        val expectedUnpaired = mapOf(
            WelcomeStep.Welcome to OnboardingSeaScene.Arrive,
            WelcomeStep.Choose to OnboardingSeaScene.Light,
            WelcomeStep.SignIn to OnboardingSeaScene.Calm,
            WelcomeStep.Computers to OnboardingSeaScene.Calm,
            WelcomeStep.Install to OnboardingSeaScene.Calm,
            WelcomeStep.Notifications to OnboardingSeaScene.Calm,
            WelcomeStep.LocalNetwork to OnboardingSeaScene.Calm,
            WelcomeStep.PairOrDone to OnboardingSeaScene.Calm,
        )
        assertEquals(WelcomeStep.entries.toSet(), expectedUnpaired.keys)
        for (step in WelcomeStep.entries) {
            assertEquals(expectedUnpaired.getValue(step), welcomeSeaScene(step, paired = false), "unpaired $step")
        }
        assertEquals(OnboardingSeaScene.Harbor, welcomeSeaScene(WelcomeStep.PairOrDone, paired = true))
    }

    @Test
    fun `sea placement covers every viewport with exact 3 to 2 aspect and keeps boats visible`() {
        data class Viewport(val label: String, val width: Float, val heights: Map<OnboardingSeaScene, Float>)

        val viewports = listOf(
            Viewport(
                label = "320-compact",
                width = 320f,
                heights = mapOf(
                    OnboardingSeaScene.Arrive to 288f,
                    OnboardingSeaScene.Light to 190f,
                    OnboardingSeaScene.Calm to 210f,
                    OnboardingSeaScene.Harbor to 230f,
                ),
            ),
            Viewport(
                label = "372-reference",
                width = 372f,
                heights = mapOf(
                    OnboardingSeaScene.Arrive to 398f,
                    OnboardingSeaScene.Light to 210f,
                    OnboardingSeaScene.Calm to 340f,
                    OnboardingSeaScene.Harbor to 330f,
                ),
            ),
            Viewport(
                label = "412-phone",
                width = 412f,
                heights = mapOf(
                    OnboardingSeaScene.Arrive to 364f,
                    OnboardingSeaScene.Light to 226f,
                    OnboardingSeaScene.Calm to 240f,
                    OnboardingSeaScene.Harbor to 264f,
                ),
            ),
            Viewport(
                label = "844-landscape",
                width = 844f,
                heights = mapOf(
                    OnboardingSeaScene.Arrive to 170f,
                    OnboardingSeaScene.Light to 140f,
                    OnboardingSeaScene.Calm to 150f,
                    OnboardingSeaScene.Harbor to 160f,
                ),
            ),
            Viewport(
                label = "800-tablet",
                width = 800f,
                heights = mapOf(
                    OnboardingSeaScene.Arrive to 364f,
                    OnboardingSeaScene.Light to 226f,
                    OnboardingSeaScene.Calm to 280f,
                    OnboardingSeaScene.Harbor to 300f,
                ),
            ),
        )

        for (vp in viewports) {
            for (scene in OnboardingSeaScene.entries) {
                val h = vp.heights.getValue(scene)
                val p = computeSeaImagePlacement(scene, vp.width, h)
                val ctx = "${vp.label}/${scene.name} (${vp.width}x$h)"

                // Zero exposed backdrop and exact 3:2 aspect ratio.
                assertTrue(p.drawWidthPx >= vp.width - 1e-3f, "$ctx width underflow")
                assertTrue(p.drawHeightPx >= h - 1e-3f, "$ctx height underflow")
                assertTrue(
                    abs(p.drawWidthPx / p.drawHeightPx - ONBOARDING_SEA_ASPECT) < 1e-3f,
                    "$ctx aspect distorted: ${p.drawWidthPx / p.drawHeightPx}",
                )
                assertTrue(p.offsetXPx <= 1e-3f, "$ctx left gap: ${p.offsetXPx}")
                assertTrue(p.offsetXPx + p.drawWidthPx >= vp.width - 1e-3f, "$ctx right gap")
                assertTrue(p.offsetYPx <= 1e-3f, "$ctx top gap: ${p.offsetYPx}")
                assertTrue(p.offsetYPx + p.drawHeightPx >= h - 1e-3f, "$ctx bottom gap")

                when (scene) {
                    OnboardingSeaScene.Arrive -> {
                        val shipX = p.offsetXPx + 0.663f * p.drawWidthPx
                        val sailTop = p.offsetYPx + 0.512f * p.drawHeightPx
                        val waterline = p.offsetYPx + 0.610f * p.drawHeightPx
                        assertTrue(shipX > 0f && shipX < vp.width, "$ctx shipX=$shipX")
                        assertTrue(sailTop > 0f && waterline < h, "$ctx sail=($sailTop..$waterline)")
                        if (vp.width <= 420f) {
                            assertTrue(abs(shipX - vp.width * 0.50f) < 1.5f, "$ctx phone ship not centered: $shipX")
                        }
                    }

                    OnboardingSeaScene.Light -> {
                        val boatX = p.offsetXPx + 0.38f * p.drawWidthPx
                        val boatTop = p.offsetYPx + 0.55f * p.drawHeightPx
                        val boatBottom = p.offsetYPx + 0.59f * p.drawHeightPx
                        assertTrue(boatX > 0f && boatX < vp.width, "$ctx boatX=$boatX")
                        assertTrue(boatTop > 0f && boatBottom < h, "$ctx boatY=($boatTop..$boatBottom)")
                        if (vp.width <= 420f) {
                            assertTrue(abs(boatX - vp.width * 0.60f) < 1.5f, "$ctx phone boat not at 60%: $boatX")
                        }
                    }

                    OnboardingSeaScene.Calm -> {
                        assertEquals(0f, p.offsetXPx, 1e-3f, "$ctx calm must anchor left")
                    }

                    OnboardingSeaScene.Harbor -> {
                        val fleetLeft = p.offsetXPx + 0.155f * p.drawWidthPx
                        val orangeX = p.offsetXPx + 0.305f * p.drawWidthPx
                        val fleetRight = p.offsetXPx + 0.460f * p.drawWidthPx
                        val sailTop = p.offsetYPx + 0.530f * p.drawHeightPx
                        val sailBottom = p.offsetYPx + 0.573f * p.drawHeightPx
                        assertTrue(fleetLeft > 0f && fleetRight < vp.width, "$ctx fleet=($fleetLeft..$fleetRight)")
                        assertTrue(orangeX <= vp.width * 0.51f, "$ctx orange sail should stay center-left: $orangeX")
                        assertTrue(sailTop > 0f && sailBottom < h, "$ctx harbor sail=($sailTop..$sailBottom)")
                    }
                }
            }
        }
    }

    @Test
    fun `welcomeStageHeight adapts cleanly to tall, compact, and landscape viewports`() {
        for (step in WelcomeStep.entries) {
            val tall = welcomeStageHeight(step, hasComputers = false, paired = false, screenHeightDp = 915)
            val compact = welcomeStageHeight(step, hasComputers = false, paired = false, screenHeightDp = 640)
            val landscape = welcomeStageHeight(step, hasComputers = false, paired = false, screenHeightDp = 390)
            assertTrue(tall.value >= compact.value, "$step tall < compact")
            assertTrue(compact.value >= landscape.value, "$step compact < landscape")
            assertTrue(landscape.value in 140f..180f, "$step landscape height out of range: $landscape")
        }
    }

    @Test
    fun `sea assets exist for day and night and no Android file references removed fish or snow assets`() {
        val appDir = resolveAndroidAppDir()
        val dayDir = File(appDir, "src/main/res/drawable-nodpi")
        val nightDir = File(appDir, "src/main/res/drawable-night-nodpi")

        for (scene in OnboardingSeaScene.entries) {
            val dayFile = File(dayDir, "${scene.assetName}.webp")
            val nightFile = File(nightDir, "${scene.assetName}.webp")
            assertTrue(dayFile.isFile && dayFile.length() > 0L, "Missing day asset: $dayFile")
            assertTrue(nightFile.isFile && nightFile.length() > 0L, "Missing night asset: $nightFile")
        }

        val removedAssets = listOf(
            "onboarding_fox",
            "onboarding_fox_looking_up",
            "onboarding_fox_waving",
            "onboarding_site_fox",
            "onboarding_snow_drift",
            "onboarding_scene_account",
            "onboarding_scene_local",
        )
        val removedSymbols = removedAssets + listOf("OnboardingSnowStage")

        for (dir in listOf(dayDir, nightDir)) {
            val files = dir.listFiles().orEmpty().map { it.nameWithoutExtension }.toSet()
            for (removed in removedAssets) {
                assertFalse(removed in files, "Removed asset still present in ${dir.name}: $removed")
            }
        }

        val mainDir = File(appDir, "src/main")
        val textExtensions = setOf("kt", "java", "xml")
        val violations = mutableListOf<String>()
        mainDir.walkTopDown()
            .filter { it.isFile && it.extension in textExtensions }
            .forEach { file ->
                val text = file.readText()
                for (symbol in removedSymbols) {
                    if (text.contains(symbol)) {
                        violations += "${file.relativeTo(appDir)} still references $symbol"
                    }
                }
            }
        assertTrue(violations.isEmpty(), violations.joinToString("\n"))
    }

    private fun resolveAndroidAppDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".").absoluteFile
        val candidates = listOf(
            cwd,
            File(cwd, "app"),
            File(cwd, "apps/android/app"),
            File(cwd, "yuyu-code/apps/android/app"),
        )
        return candidates.firstOrNull { File(it, "src/main/res/drawable-nodpi").isDirectory }
            ?: throw AssertionError("Could not locate Android app directory from $cwd")
    }
}
