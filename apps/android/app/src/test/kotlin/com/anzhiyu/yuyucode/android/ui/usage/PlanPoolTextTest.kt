package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.kit.model.AgentStatus.Subscription
import com.anzhiyu.yuyucode.kit.model.PlanStatus
import java.time.LocalDate
import java.time.ZoneId
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.settings.pickFullestPlanLimit
import com.anzhiyu.yuyucode.android.widget.WidgetPlanAccount
import com.anzhiyu.yuyucode.android.widget.resolveWidgetLimitCard
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.HostPlanSnapshot
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.PlanLimitDisplayMode
import com.anzhiyu.yuyucode.kit.model.cardGroups

/** The preview and the widgets say which pool of a plan is used up. */
class PlanPoolTextTest {
    private val previousLocale = YuyuStrings.currentLocale

    @BeforeEach
    fun setUp() {
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun subscriptionDatesAndActionsFollowTheAccountStateInBothLanguages() {
        val today = LocalDate.parse("2026-12-29")
        val exact = Subscription.Day("2027-01-18", "exact")
        val plan = Subscription(exact)
        fun at(day: LocalDate) = day.atTime(15, 31).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli().toDouble()
        val stopped = plan.copy(stopped = Subscription.Stopped(at(today.minusDays(1))))
        fun check(status: PlanStatus, zh: List<String?>, en: List<String?>, recheck: Boolean = false) {
            for ((locale, expected) in listOf("zh" to zh, "en" to en)) {
                YuyuStrings.currentLocale = locale
                val words = requireNotNull(status.subscriptionText(today, "Mac"))
                assertEquals(expected, listOf(words.top, words.bottom, words.title, words.detail))
                assertEquals(recheck, words.recheck)
            }
        }
        check(PlanStatus(plan),
            listOf("1月18日到期", "还有 20 天", "1月18日到期", "还有 20 天。来自官网的登录信息。"),
            listOf("Ends Jan 18", "20 days left", "Ends Jan 18", "20 days left. From the vendor’s sign-in."))
        check(PlanStatus(plan.copy(date = exact.copy(source = "estimated"), renews = true)),
            listOf("约1月18日续费", "还有 20 天", "约1月18日续费", "还有 20 天。按开通日每月续一次推算，实际以官网为准。"),
            listOf("Renews around Jan 18", "20 days left", "Renews around Jan 18",
                "20 days left. Estimated from the subscription start date. Check the provider’s website."))
        check(PlanStatus(plan.copy(date = exact.copy(source = "user"), renews = true)),
            listOf("1月18日续费", "你填的 · 还有 20 天", "1月18日续费", "还有 20 天。你填的。"),
            listOf("Renews Jan 18", "Set by you · 20 days left", "Renews Jan 18", "20 days left. Set by you."))
        check(PlanStatus(plan.copy(date = exact.copy(asOf = "2026-12-10"))),
            listOf("1月18日到期", "截至12月10日", "1月18日到期", "还有 20 天。截至12月10日。"),
            listOf("Ends Jan 18", "As of Dec 10", "Ends Jan 18", "20 days left. As of Dec 10."))
        val soon = exact.copy(day = "2027-01-01")
        check(PlanStatus(Subscription(soon)),
            listOf("3 天后到期", "1月1日", "1月1日到期", "还有 3 天。到期后开不了新会话。"),
            listOf("Ends in 3 days", "Jan 1", "Ends Jan 1", "3 days left. New sessions can’t start after that."))
        check(PlanStatus(Subscription(soon.copy(day = "2026-12-30"))),
            listOf("明天到期", "12月30日", "12月30日到期", "还有 1 天。到期后开不了新会话。"),
            listOf("Ends tomorrow", "Dec 30", "Ends Dec 30", "1 day left. New sessions can’t start after that."))
        check(PlanStatus(Subscription(soon.copy(source = "estimated"))),
            listOf("3 天后到期", "约1月1日", "约1月1日到期", "还有 3 天。到期后开不了新会话。"),
            listOf("Ends in 3 days", "around Jan 1", "Ends around Jan 1", "3 days left. New sessions can’t start after that."))
        check(PlanStatus(stopped, loginRequired = true),
            listOf("已停", "昨天发现的", "12月28日停了", "没续费，或者扣款没成。昨天 15:31 发现的。"),
            listOf("Ended", "Detected yesterday", "Ended Dec 28", "Not renewed or payment failed. Detected yesterday 15:31."), true)
        check(PlanStatus(plan, loginRequired = true),
            listOf("要重新登录", null, "要重新登录", "登录过期了。到 Mac 上重新登录。"),
            listOf("Sign in again", null, "Sign in again", "Sign-in expired. Sign in again on Mac."))
        check(PlanStatus(Subscription()),
            listOf("填到期日", "登录信息里没有日期", "还没有到期日", "登录信息里没有日期。"),
            listOf("Set end date", "No date in the sign-in", "No expiry date yet", "No date in the sign-in."))
        val past = exact.copy(day = "2026-12-28")
        check(PlanStatus(Subscription(past)),
            listOf("12月28日过了", "还没核对到新日期", "12月28日过了", "还没核对到新日期。"),
            listOf("Dec 28 has passed", "No new date has been confirmed", "Dec 28 has passed", "No new date has been confirmed."), true)
        check(PlanStatus(Subscription(past.copy(source = "user"))),
            listOf("12月28日过了", "你填的", "12月28日过了", "你填的。"),
            listOf("Dec 28 has passed", "Set by you", "Dec 28 has passed", "Set by you."))
        for (locale in listOf("en", "zh")) {
            YuyuStrings.currentLocale = locale
            assertNull(PlanStatus().subscriptionText(today, "Mac"))
            assertNull(PlanStatus(stopped).lastReadingText(today))
            val yesterday = at(today.minusDays(1))
            val historical = listOf(
                PlanLimit("five_hour", "5-hour", 0.0, resetsAt = yesterday + 10, observedAt = yesterday),
                PlanLimit("seven_day", "Weekly", 34.0, resetsAt = yesterday + 10, observedAt = yesterday),
            )
            val status = PlanStatus(stopped, lastStoppedLimits = historical)
            assertEquals(if (locale == "zh") "最后一次是昨天 15:31 读的：7 天用了 34%，5 小时用了 0%。"
                else "Last read yesterday 15:31: 7-day: 34% used, 5-hour: 0% used.", status.lastReadingText(today))
            assertEquals(if (locale == "zh") "今天发现的" else "Detected today",
                status.subscriptionText(today.minusDays(1), "Mac")?.bottom)
            assertEquals(if (locale == "zh") "12月28日发现的" else "Detected Dec 28",
                status.subscriptionText(today.plusDays(1), "Mac")?.bottom)
            assertNull(plan.copy(routines = 0, bots = 0).impactText())
            assertEquals(if (locale == "zh") "2 个 Bot" else "2 Bots", plan.copy(bots = 2).impactText())
            assertEquals(if (locale == "zh") "1 个定时任务，续好以后自己接着跑" else "1 routine. Resumes after renewal.",
                stopped.copy(routines = 1, bots = 0).impactText())
            assertEquals(if (locale == "zh") "2 个定时任务、1 个 Bot" else "2 routines, 1 Bot",
                plan.copy(routines = 2, bots = 1).impactText())
        }
    }

    @Test
    fun subscriptionWindowsUseTheReportedModelNames() {
        val windows = listOf(
            limit("seven_day_gemini", "Weekly · Gemini", 55.0),
            limit("five_hour_gemini", "5-hour · Gemini", 18.0),
            limit("seven_day_claude_gpt", "Weekly · Claude + GPT", 12.0),
            limit("five_hour_claude_gpt", "5-hour · Claude + GPT", 4.0),
        ).cardGroups(now.toDouble())
        assertEquals(listOf("Gemini", "Claude + GPT"), windows.map { it.planScopeLabel() })
        val fable = listOf(limit("seven_day_fable", "Weekly · Fable", 41.0)).cardGroups(now.toDouble()).single()
        assertEquals("Fable", fable.planScopeLabel())
        assertEquals("fable", fable.copy(scope = null).planScopeLabel())
    }

    private val now = 1_800_000_000_000L

    private fun limit(window: String, label: String, used: Double) =
        PlanLimit(window = window, label = label, usedPercent = used, resetsAt = now + 86_400_000.0)

    private fun pools(claude: Double, gemini: Double) = listOf(
        limit("seven_day_gemini_models", "Weekly · Gemini Models", gemini),
        limit("seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", claude),
    )

    private fun agent(limits: List<PlanLimit>) =
        AgentStatus(id = "antigravity", name = "Antigravity", state = "ready", limits = limits)

    @Test
    fun `the preview has a ring for each pool`() {
        fun preview(limits: List<PlanLimit>, mode: PlanLimitDisplayMode) = pickFullestPlanLimit(
            hosts = listOf(HostPlanSnapshot("h", listOf(agent(limits)))),
            displayMode = mode,
            nowMs = now.toDouble(),
        ).map { it.label }

        val two = pools(claude = 100.0, gemini = 40.0)
        assertEquals(listOf("100% · Claude/GPT", "40% · Gemini"), preview(two, PlanLimitDisplayMode.USED))
        assertEquals(listOf("0% left · Claude/GPT", "60% left · Gemini"), preview(two, PlanLimitDisplayMode.LEFT))
        assertEquals(
            listOf("30% · Antigravity"),
            preview(listOf(limit("seven_day", "Weekly", 30.0)), PlanLimitDisplayMode.USED),
        )
    }

    @Test
    fun `a widget says a plan is full only when every pool is used up`() {
        fun card(limits: List<PlanLimit>) = checkNotNull(
            resolveWidgetLimitCard(
                WidgetPlanAccount(name = "Antigravity", windowLabel = "Weekly", percent = 0, limits = limits),
                PlanLimitDisplayMode.USED,
                now.toDouble(),
            ),
        )

        val one = card(pools(claude = 100.0, gemini = 40.0))
        assertFalse(one.isReached)
        assertEquals("Claude/GPT", one.leadPool)
        assertEquals(listOf("Claude/GPT" to 100, "Gemini" to 40), one.detailRows.map { it.label to it.usedPercent })
        assertEquals(listOf(100, 40), one.rings.map { it.usedPercent })
        assertTrue(card(pools(claude = 100.0, gemini = 100.0)).isReached)
    }
}
