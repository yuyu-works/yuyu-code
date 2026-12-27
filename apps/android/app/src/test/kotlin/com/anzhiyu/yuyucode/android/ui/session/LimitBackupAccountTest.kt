package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The account the limit card suggests, as `limit-account-fallback.ts` picks it for the desktop's (#399). */
class LimitBackupAccountTest {
    private val now = 1_000.0

    private fun select(id: String, category: ConfigOption.Category, value: String, choices: List<ConfigOption.Choice>) =
        ConfigOption(
            id = id, name = id, category = category, type = "select",
            value = ConfigValue.Text(value), choices = choices,
        )

    private fun model(value: String, vararg choices: ConfigOption.Choice) =
        select("model", ConfigOption.Category.MODEL, value, choices.toList())

    private fun effort(value: String, vararg levels: String) =
        select("effort", ConfigOption.Category.THOUGHT_LEVEL, value, levels.map { ConfigOption.Choice(it, it) })

    private val opus = ConfigOption.Choice("opus", "Opus 4.6", modelId = "claude-opus-4-6")
    private val sonnet = ConfigOption.Choice("sonnet", "Sonnet 4.6", modelId = "claude-sonnet-4-6")
    private val session = listOf(
        model("opus[1m]", ConfigOption.Choice("opus[1m]", "Opus 4.6 1M", modelId = "claude-opus-4-6[1m]")),
        effort("high", "low", "medium", "high"),
    )

    private fun account(id: String, vararg limits: PlanLimit) =
        AgentStatus(id = "claude-code~$id", name = "Claude $id", state = "ready", limits = limits.toList())

    private fun used(percent: Double, resetsAt: Double? = now + 60_000.0) =
        PlanLimit("five_hour", "5-hour", percent, resetsAt, observedAt = now)

    private fun backup(
        vararg accounts: Pair<AgentStatus, List<ConfigOption>>,
        source: List<ConfigOption> = session,
    ): LimitBackupAccount? = HostUiState(
        id = "h", name = "Host",
        agents = accounts.map { it.first },
        agentOptions = accounts.map { (agent, config) -> AgentOptions(agentId = agent.id, config = config) },
    ).limitBackupAccount("claude-code", source, null, now)

    private val language = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLanguage() {
        YuyuStrings.currentLocale = language
    }

    @Test
    fun `the limit card says what each button does and when`() {
        fun notes(locale: String): List<String?> {
            YuyuStrings.currentLocale = locale
            val account = LimitBackupAccount("claude-code~b", "Claude b", remainingPercent = 80, options = emptyMap())
            return listOf(
                limitCardNote(account, canSwitchAgent = true),
                limitCardNote(account.copy(remainingPercent = null), canSwitchAgent = true),
                limitCardNote(null, canSwitchAgent = true),
                limitCardNote(null, canSwitchAgent = false),
            )
        }
        assertEquals(
            listOf(
                "Same-model account Claude b is ready (80% left) and can retry now. " +
                    "Another agent takes over from your next message.",
                "Same-model account Claude b is ready and can retry now. " +
                    "Another agent takes over from your next message.",
                "Another agent can carry on in this session from your next message.",
                "Wait for the limit to reset, or view usage across your accounts.",
            ),
            notes("en"),
        )
        assertEquals(
            listOf(
                "检测到同模型可用账号 Claude b（剩余 80%），可以马上重试。换智能体的话，从你的下一条消息起接手。",
                "检测到同模型可用账号 Claude b，可以马上重试。换智能体的话，从你的下一条消息起接手。",
                "可以换一个智能体在这个会话里继续，从你的下一条消息起接手。",
                "可等待限额重置，或打开用量查看各账号额度。",
            ),
            notes("zh-CN"),
        )
    }

    @Test
    fun `the account with the most quota left for the model is suggested`() {
        val picked = backup(
            account("a", used(60.0)) to listOf(model("sonnet", sonnet, opus)),
            account("unread") to listOf(model("opus", opus)),
            account("b", used(20.0)) to listOf(model("sonnet", sonnet, opus)),
        )
        assertEquals("claude-code~b", picked?.agentId)
        assertEquals("Claude b", picked?.name)
        assertEquals(80, picked?.remainingPercent)
        assertEquals(ConfigValue.Text("opus"), picked?.options?.get("model"))
        // Nothing read about its quota still beats waiting.
        val unread = backup(account("unread") to listOf(model("opus", opus)))
        assertEquals("claude-code~unread", unread?.agentId)
        assertNull(unread?.remainingPercent)
    }

    @Test
    fun `an account that could not run the turn now is never suggested`() {
        val offer = listOf(model("opus", opus))
        val ready = account("a", used(20.0))
        assertEquals("claude-code~a", backup(ready to offer)?.agentId)
        assertNull(backup(account("a", used(100.0)) to offer))
        assertNull(backup(account("a", used(100.0, resetsAt = null)) to offer))
        assertNull(backup(ready.copy(signIn = "required") to offer))
        assertNull(backup(ready.copy(credentialExpired = true) to offer))
        // #1484: a subscription past its day still runs until the vendor refuses it.
        val past = AgentStatus.Subscription(date = AgentStatus.Subscription.Day("2020-01-31", "user"))
        val stopped = past.copy(stopped = AgentStatus.Subscription.Stopped(1_798_000_000_000.0))
        assertEquals("claude-code~a", backup(ready.copy(subscription = past) to offer)?.agentId)
        assertNull(backup(ready.copy(subscription = stopped) to offer))
        assertNull(backup(ready.copy(disabled = true) to offer))
        assertNull(backup(ready.copy(id = "claude-code") to offer))
        assertNull(backup(ready.copy(id = "codex") to offer))
        assertNull(backup(ready to listOf(model("sonnet", sonnet))))
        assertNull(backup(ready to emptyList()))
        assertNull(backup(ready to offer, source = listOf(model("default"))))
        // Extra usage lets turns through a used up window.
        assertEquals("claude-code~a", backup(account("a", used(100.0).copy(extraUsage = true)) to offer)?.agentId)
    }

    @Test
    fun `the effort steps down to one the account offers and never up`() {
        fun carried(vararg levels: String) =
            backup(account("a") to listOf(model("opus", opus), effort(levels.first(), *levels)))?.options?.get("effort")
        assertEquals(ConfigValue.Text("high"), carried("low", "high", "max"))
        assertEquals(ConfigValue.Text("medium"), carried("low", "medium", "max"))
        assertNull(carried("max"))
    }

    @Test
    fun `a model's own entry is picked over an alias that stands for it`() {
        val default = ConfigOption.Choice("default", "Default", modelId = "claude-opus-4-6")
        val shown = ConfigOption.Choice("best", "Best", modelId = "claude-opus-4-6", shownAs = "opus")
        fun value(vararg choices: ConfigOption.Choice) =
            backup(account("a") to listOf(model(choices.first().value, *choices)))?.options?.get("model")
        assertEquals(ConfigValue.Text("opus"), value(default, shown, opus))
        assertEquals(ConfigValue.Text("default"), value(default, sonnet))
    }

    @Test
    fun `hosts that send a paused queue along with a retry are told apart`() {
        for (version in listOf("0.2.5", "0.3.0")) assertTrue(keepsPausedQueueOnRetry(version), version)
        for (version in listOf("0.2.4", "0.1.25", "0.2.5-beta.1", null)) {
            assertFalse(keepsPausedQueueOnRetry(version), "$version")
        }
    }

    @Test
    fun `model ids compare without their context tag, effort and date`() {
        assertEquals("claude-opus-4-6", canonicalModelId("claude-opus-4-6[1m]/high"))
        assertEquals("gpt-5.4", canonicalModelId("GPT-5.4-20260301-xhigh"))
        assertEquals("qwen-max", canonicalModelId("qwen-max"))
        assertEquals("", canonicalModelId("default"))
        assertEquals("", canonicalModelId(null))
        assertNotEquals(canonicalModelId("openai/gpt-5.4"), canonicalModelId("openrouter/gpt-5.4"))
    }
}
