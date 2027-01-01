package com.anzhiyu.yuyucode.android.macrobenchmark

import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.ExperimentalMetricApi
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.TraceSectionMetric
import androidx.benchmark.macro.TraceSectionMetric.Mode
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import org.junit.Rule
import org.junit.Test

/** Home (300 sessions, 20 projects) and Inbox (200 items) scrolling plus heavy-list cold start. */
@OptIn(ExperimentalMetricApi::class)
class HomeInboxBenchmark {
    @get:Rule
    val rule = MacrobenchmarkRule()

    private val compilation = CompilationMode.Partial(BaselineProfileMode.Require)

    @Test
    fun scrollHome() = rule.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(FrameTimingMetric()),
        compilationMode = compilation,
        iterations = 3,
        setupBlock = {
            killProcess()
            startOnBenchLists()
            Thread.sleep(2_000)
        },
    ) {
        scrollHome(distanceDp = 12_000)
    }

    @Test
    fun scrollInbox() = rule.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(FrameTimingMetric()),
        compilationMode = compilation,
        iterations = 3,
        setupBlock = {
            killProcess()
            startOnBenchLists()
            openInbox()
            Thread.sleep(2_000)
        },
    ) {
        scrollInbox(distanceDp = 15_000)
    }

    @Test
    fun startupHeavy() = rule.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(
            StartupTimingMetric(),
            TraceSectionMetric(START_APP, Mode.Sum),
            TraceSectionMetric(START_ACTIVITY, Mode.Sum),
        ),
        compilationMode = compilation,
        startupMode = StartupMode.COLD,
        iterations = 5,
        setupBlock = { pressHome() },
    ) {
        startOnBenchLists()
    }
}
