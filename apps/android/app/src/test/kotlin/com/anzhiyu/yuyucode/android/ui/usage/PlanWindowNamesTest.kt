package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.android.ui.composer.sessionPlanWindowPeriodLabel
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class PlanWindowNamesTest {
    private var previousLocale = "system"

    @BeforeEach
    fun setUp() {
        previousLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun durationBasedWindowsLocalizeInEnglishAndChinese() {
        val cases = listOf(
            Triple(PlanLimit("24_hour", "24-hour"), "24-hour", "24 小时"),
            Triple(PlanLimit("3_hour", "3-hour"), "3-hour", "3 小时"),
            Triple(PlanLimit("1_hour", "1-hour"), "1-hour", "1 小时"),
            Triple(PlanLimit("30_minute", "30-minute"), "30-minute", "30 分钟"),
            Triple(PlanLimit("1_minute", "1-minute"), "1-minute", "1 分钟"),
            Triple(PlanLimit("3_day", "3-day"), "3-day", "3 天"),
            Triple(PlanLimit("daily", "Daily"), "Daily", "每日"),
            Triple(PlanLimit("1_day", "Daily"), "Daily", "每日"),
            Triple(PlanLimit("openrouter:24_hour", "OpenRouter · 24-hour"), "OpenRouter · 24-hour", "OpenRouter · 24 小时"),
            Triple(PlanLimit("openrouter:daily", "OpenRouter · Daily"), "OpenRouter · Daily", "OpenRouter · 每日"),
            Triple(PlanLimit("openrouter:24_hour", "24-hour"), "24-hour", "24 小时"),
            Triple(PlanLimit("credits", "Credits"), "Credits", "Credits"),
            Triple(PlanLimit("openrouter:credits", "OpenRouter · Credits"), "OpenRouter · Credits", "OpenRouter · Credits"),
            Triple(PlanLimit("0_hour", "Custom"), "Custom", "Custom"),
        )

        for ((limit, expectedEn, expectedZh) in cases) {
            YuyuStrings.currentLocale = "en"
            assertEquals(expectedEn, shortWindowLabel(limit, isZh = false), "shortWindowLabel en ${limit.window}")
            assertEquals(expectedEn, localizedPlanLimitLabel(limit), "localizedPlanLimitLabel en ${limit.window}")
            assertEquals(expectedEn, sessionPlanWindowPeriodLabel(limit), "sessionPlanWindowPeriodLabel en ${limit.window}")

            YuyuStrings.currentLocale = "zh-CN"
            assertEquals(expectedZh, shortWindowLabel(limit, isZh = true), "shortWindowLabel zh ${limit.window}")
            assertEquals(expectedZh, localizedPlanLimitLabel(limit), "localizedPlanLimitLabel zh ${limit.window}")
            assertEquals(expectedZh, sessionPlanWindowPeriodLabel(limit), "sessionPlanWindowPeriodLabel zh ${limit.window}")
        }

        // Labels shaped like "24-hour" work even without a window id, and window ids work with custom labels.
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("24 小时", localizedPlanLimitLabel("24-hour"))
        assertEquals("3 天", localizedPlanLimitLabel("3-day"))
        assertEquals("30 分钟", localizedPlanLimitLabel("30-minute"))
        assertEquals("24 小时", localizedPlanLimitLabel("Free quota", "24_hour"))
        assertEquals("OpenRouter · 24 小时", localizedPlanLimitLabel("OpenRouter · Free quota", "openrouter:24_hour"))
        assertEquals("每日", localizedPlanLimitLabel("1-day"))
        // Keep the existing Daily key for schedules unchanged.
        assertEquals("每天", YuyuStrings.t("Daily"))

        YuyuStrings.currentLocale = "en"
        assertEquals("24-hour", localizedPlanLimitLabel("24-hour"))
        assertEquals("1-hour", localizedPlanLimitLabel("1-hour"))
        assertEquals("Daily", localizedPlanLimitLabel("1-day"))
        assertEquals("24-hour", localizedPlanLimitLabel("Free quota", "24_hour"))
    }

    @Test
    fun existingRecognizedWindowsStayUnchanged() {
        val fiveHour = PlanLimit("five_hour", "5-hour")
        val sevenDay = PlanLimit("seven_day", "Weekly")
        val opus = PlanLimit("seven_day_opus", "Weekly · Opus")
        val gemini = PlanLimit("five_hour_gemini_models", "5-hour · Gemini Models")
        val monthly = PlanLimit("monthly", "Monthly")
        val annual = PlanLimit("annual", "Annual")

        YuyuStrings.currentLocale = "en"
        assertEquals("5-hour", shortWindowLabel(fiveHour, isZh = false))
        assertEquals("5-hour", localizedPlanLimitLabel(fiveHour))
        assertEquals("7-day", shortWindowLabel(sevenDay, isZh = false))
        assertEquals("Weekly", localizedPlanLimitLabel(sevenDay))
        assertEquals("7-day", shortWindowLabel(opus, isZh = false))
        assertEquals("Weekly · Opus", localizedPlanLimitLabel(opus))
        assertEquals("5-hour", shortWindowLabel(gemini, isZh = false))
        assertEquals("5-hour · Gemini Models", localizedPlanLimitLabel(gemini))
        assertEquals("Monthly", shortWindowLabel(monthly, isZh = false))
        assertEquals("Monthly", localizedPlanLimitLabel(monthly))
        assertEquals("Annual", shortWindowLabel(annual, isZh = false))
        assertEquals("Annual", localizedPlanLimitLabel(annual))

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("5 小时", shortWindowLabel(fiveHour, isZh = true))
        assertEquals("5 小时", localizedPlanLimitLabel(fiveHour))
        assertEquals("7 天", shortWindowLabel(sevenDay, isZh = true))
        assertEquals("每周", localizedPlanLimitLabel(sevenDay))
        assertEquals("7 天", shortWindowLabel(opus, isZh = true))
        assertEquals("每周 · Opus", localizedPlanLimitLabel(opus))
        assertEquals("5 小时", shortWindowLabel(gemini, isZh = true))
        assertEquals("5 小时 · Gemini Models", localizedPlanLimitLabel(gemini))
        assertEquals("月度", shortWindowLabel(monthly, isZh = true))
        assertEquals("每月", localizedPlanLimitLabel(monthly))
        assertEquals("年度", shortWindowLabel(annual, isZh = true))
        assertEquals("每年", localizedPlanLimitLabel(annual))
    }
}
