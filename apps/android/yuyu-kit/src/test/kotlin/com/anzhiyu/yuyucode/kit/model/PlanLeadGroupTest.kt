package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** `plan-lead-group.json` is the same file as in HarmonyOS yuyu_kit, so both apps keep one rule. */
class PlanLeadGroupTest {
    @Serializable
    private data class Fixture(val now: Double, val cases: List<Case>)

    @Serializable
    private data class Case(val name: String, val limits: List<PlanLimit>, val expected: Expected? = null)

    @Serializable
    private data class Expected(val window: String, val percent: Int, val reached: Boolean)

    private val fixture: Fixture = Json { ignoreUnknownKeys = true }.decodeFromString(
        checkNotNull(javaClass.classLoader.getResource("plan-lead-group.json")).readText(),
    )

    @Test
    fun `leadTightest picks tightest window inside primary group across shared cases`() {
        assertTrue(fixture.cases.size >= 5)
        for (case in fixture.cases) {
            val actual = case.limits.leadTightest(fixture.now)?.let { window ->
                Expected(
                    window = window.limit.window,
                    percent = window.percent,
                    reached = window.reached,
                )
            }
            assertEquals(case.expected, actual, case.name)
        }
    }

    @Test
    fun `leadTightest with length filters within the primary group only`() {
        val weekMs = 7.0 * 86_400_000.0
        val ag = fixture.cases.single { it.name == "gemini primary while claude and gpt are used up" }.limits
        val weekly = ag.leadTightest(fixture.now, weekMs)
        assertEquals("seven_day_gemini_models", weekly?.limit?.window)
        assertEquals(47, weekly?.percent)
        assertFalse(weekly?.reached == true)

        val fiveHourPrimaryOnly = listOf(
            PlanLimit(
                window = "five_hour_gemini_models",
                label = "5-hour · Gemini Models",
                usedPercent = 61.0,
                resetsAt = fixture.now + 7_200_000.0,
                state = PlanLimit.State.OK,
                observedAt = fixture.now,
            ),
            PlanLimit(
                window = "seven_day_claude_and_gpt_models",
                label = "Weekly · Claude and GPT models",
                usedPercent = 100.0,
                resetsAt = fixture.now + 345_600_000.0,
                state = PlanLimit.State.REACHED,
                observedAt = fixture.now,
            ),
            // Two windows in one group keep the reported group order, so Gemini leads as it does for a real account.
            PlanLimit(
                window = "five_hour_claude_and_gpt_models",
                label = "5-hour · Claude and GPT models",
                usedPercent = 20.0,
                resetsAt = fixture.now + 7_200_000.0,
                state = PlanLimit.State.OK,
                observedAt = fixture.now,
            ),
        )
        assertNull(fiveHourPrimaryOnly.leadTightest(fixture.now, weekMs))
    }

    @Test
    fun `single-group account matches tightest`() {
        val single = fixture.cases.single { it.name == "single group not used up keeps existing result" }.limits
        assertEquals(single.tightest(fixture.now), single.leadTightest(fixture.now))
        val used = fixture.cases.single { it.name == "single group used up" }.limits
        assertEquals(used.tightest(fixture.now), used.leadTightest(fixture.now))
    }
}
