package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotWorkBackup
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotWorkRetryTest {
    private val summary = SessionSummary(
        id = "work", agentId = "codex", projectPath = "/demo", status = SessionStatus.READY,
        origin = SessionOrigin.BOT_WORK, canRetryBotWorkWithAgent = true,
        botWorkBackup = BotWorkBackup("codex~b", "Codex B"),
        bot = BotSessionRef(botId = "bot", role = BotSessionRef.Role.WORK, homeHostId = "home"),
    )
    private val session = SessionView(
        id = summary.id, agentId = summary.agentId, projectPath = summary.projectPath,
        status = summary.status, origin = summary.origin,
    )

    @Test
    fun `require an explicit capability for the active work session and exclude stopped turns`() {
        assertTrue(supportsBotWorkRetry(summary, session))
        assertFalse(supportsBotWorkRetry(summary.copy(canRetryBotWorkWithAgent = false), session))
        assertFalse(supportsBotWorkRetry(summary.copy(archivedAt = 50.0), session))
        assertFalse(supportsBotWorkRetry(summary.copy(lastTurn = LastTurn(LastTurn.Reason.CANCELLED, 1.0)), session))
        assertFalse(supportsBotWorkRetry(summary, session.copy(origin = SessionOrigin.BOT_MAIN)))
        assertFalse(supportsBotWorkRetry(summary, session.copy(heldOutside = true)))
        val unreadable = SessionWorktree(path = "", branch = "", base = "main", baseOid = "", state = "gone")
        val cleaned = SessionWorktree(path = "/tmp/wt", branch = "yuyu/bot", base = "main", baseOid = "", state = "gone")
        assertFalse(supportsBotWorkRetry(summary.copy(worktree = unreadable), session))
        assertTrue(supportsBotWorkRetry(summary.copy(worktree = cleaned), session))
    }

    @Test
    fun `selectLimitBackupAccount picks highest-remaining same-harness same-model account and carries effort (#399)`() {
        assertEquals("claude-opus-4-6", normalizeCanonicalModelId("claude-opus-4-6[1m]/high"))
        assertEquals("gpt-5.4", normalizeCanonicalModelId("gpt-5.4-20260301-xhigh"))
        assertEquals("qwen-max", normalizeCanonicalModelId("qwen-max"))
        assertEquals("", normalizeCanonicalModelId("default"))
        assertEquals("", normalizeCanonicalModelId("auto"))

        val now = 1_000_000.0
        val sourceConfig = listOf(
            ConfigOption(
                id = "model",
                name = "Model",
                category = ConfigOption.Category.MODEL,
                type = "select",
                value = ConfigValue.Text("opus[1m]"),
                choices = listOf(ConfigOption.Choice("opus[1m]", "Opus 4.6", modelId = "claude-opus-4-6")),
            ),
            ConfigOption(
                id = "thought_level",
                name = "Effort",
                category = ConfigOption.Category.THOUGHT_LEVEL,
                type = "select",
                value = ConfigValue.Text("high"),
                choices = listOf(
                    ConfigOption.Choice("low", "Low"),
                    ConfigOption.Choice("medium", "Medium"),
                    ConfigOption.Choice("high", "High"),
                ),
            ),
        )
        val modelOpt = ConfigOption(
            id = "model",
            name = "Model",
            category = ConfigOption.Category.MODEL,
            type = "select",
            value = ConfigValue.Text("opus"),
            choices = listOf(ConfigOption.Choice("opus", "Opus 4.6", modelId = "claude-opus-4-6")),
        )
        val agentA = AgentStatus(
            id = "claude-code~a", name = "Claude A", state = "ready",
            limits = listOf(PlanLimit("five_hour", "5-hour", 60.0, now + 60_000.0, PlanLimit.State.OK, now)),
        )
        val agentB = AgentStatus(
            id = "claude-code~b", name = "Claude B", state = "ready",
            limits = listOf(PlanLimit("five_hour", "5-hour", 20.0, now + 60_000.0, PlanLimit.State.OK, now)),
        )
        val agentExhausted = AgentStatus(
            id = "claude-code~c", name = "Claude C", state = "ready",
            limits = listOf(PlanLimit("quota", "Usage", 100.0, null, PlanLimit.State.REACHED, now)),
        )
        val otherHarness = AgentStatus(id = "codex", name = "Codex", state = "ready")
        val host = HostUiState(
            id = "h", name = "Host",
            agents = listOf(agentA, agentExhausted, otherHarness, agentB),
            agentOptions = listOf(
                AgentOptions(agentId = agentA.id, config = listOf(modelOpt)),
                AgentOptions(
                    agentId = agentB.id,
                    config = listOf(
                        modelOpt,
                        ConfigOption(
                            id = "thought_level",
                            name = "Effort",
                            category = ConfigOption.Category.THOUGHT_LEVEL,
                            type = "select",
                            value = ConfigValue.Text("low"),
                            choices = listOf(ConfigOption.Choice("low", "Low"), ConfigOption.Choice("medium", "Medium")),
                        ),
                    ),
                ),
                AgentOptions(agentId = agentExhausted.id, config = listOf(modelOpt)),
                AgentOptions(agentId = otherHarness.id, config = listOf(modelOpt)),
            ),
        )

        val selected = host.selectLimitBackupAccount("claude-code", sourceConfig, null, now)
        assertEquals("claude-code~b", selected?.agentId)
        assertEquals(80, selected?.remainingPercent)
        assertEquals(ConfigValue.Text("opus"), selected?.options?.get("model"))
        assertEquals(ConfigValue.Text("medium"), selected?.options?.get("thought_level"))

        // Switch agent execution retries immediately on notice card or limit turn, stages on idle end_turn.
        assertTrue(shouldRetryImmediatelyOnAgentSwitch(SwitchAgentSource.NOTICE_CARD, false, LastTurn(LastTurn.Reason.END_TURN, 1.0), false))
        assertTrue(shouldRetryImmediatelyOnAgentSwitch(SwitchAgentSource.LIMIT_CARD, false, LastTurn(LastTurn.Reason.LIMIT, 1.0), false))
        assertFalse(shouldRetryImmediatelyOnAgentSwitch(SwitchAgentSource.LIMIT_CARD, false, LastTurn(LastTurn.Reason.END_TURN, 1.0), false))
    }

    @Test
    fun `the work host supplies the targets and an expired or depleted backup is not suggested`() {
        val agent = AgentStatus(id = "codex~b", name = "Codex B", state = "available")
        val work = HostUiState(
            id = "worker", name = "Worker", agents = listOf(
                agent, agent.copy(id = "codex"), agent.copy(id = "expired", credentialExpired = true),
                agent.copy(id = "signed-out", signIn = "required"), agent.copy(id = "hidden", hidden = true),
                agent.copy(id = "off", disabled = true), agent.copy(id = "bad", state = "failed"),
                agent.copy(id = "missing", state = "not-installed"), agent.copy(id = "removed", uninstalled = true),
            ),
        )
        val choices = work.botWorkRetryChoices(summary, 1.0)
        assertEquals(setOf("codex~b"), choices.targets.keys)
        assertEquals("codex~b", choices.backup?.agentId)
        val exhausted = agent.copy(limits = listOf(PlanLimit("seven_day", "Weekly", 100.0, 10.0)))
        assertNull(work.copy(agents = listOf(exhausted)).botWorkRetryChoices(summary, 1.0).backup)
        assertNull(work.copy(agents = listOf(agent.copy(credentialExpired = true))).botWorkRetryChoices(summary, 1.0).backup)
    }

    @Test
    fun `an outdated CLI cannot take over or appear as a backup`() {
        val oldCli = AgentStatus.Cli(
            command = "codex",
            installed = AgentStatus.Cli.Installed(
                path = "/demo/codex", problem = AgentStatus.Cli.Installed.Problem(kind = "too-old"),
            ),
        )
        val agent = AgentStatus(id = "codex~b", name = "Codex B", state = "available", cli = oldCli)
        val work = HostUiState(id = "worker", name = "Worker", agents = listOf(agent))
        val choices = work.botWorkRetryChoices(summary, 1.0)
        assertTrue(choices.targets.isEmpty())
        assertNull(choices.backup)
    }

    @Test
    fun `a protocol conversion failure allows a retry with another agent on a capable host`() {
        val failure = ThreadEntry.Notice(
            NoticeEntry("protocol", NoticeEntry.Severity.ERROR, "Failed", cause = "protocol_conversion_failed"),
        )
        val actions = resolveNoticeCardActionsMap(
            listOf(failure), true, SessionStatus.READY, summary.origin, isOnline = true, botWorkRetry = summary,
        )
        val action = requireNotNull(actions[failure.id])
        assertEquals(NoticePrimaryAction.RETRY, action.primaryAction)
        assertTrue(action.allowAgentSwitch)
    }

    @Test
    fun `a process exit after a confirmed failure offers only agent handoff while a user stop offers none`() {
        val stopped = ThreadEntry.Notice(
            NoticeEntry("stopped", NoticeEntry.Severity.ERROR, "Process exited", cause = NoticeCauses.AGENT_STOPPED),
        )
        fun actions(reason: LastTurn.Reason) = resolveNoticeCardActionsMap(
            listOf(stopped), true, SessionStatus.CLOSED, summary.origin, isOnline = true,
            botWorkRetry = summary.copy(lastTurn = LastTurn(reason, 1.0)),
        )
        assertTrue(actions(LastTurn.Reason.CANCELLED).isEmpty())
        for (reason in listOf(LastTurn.Reason.FAILED, LastTurn.Reason.LIMIT)) {
            val action = requireNotNull(actions(reason)[stopped.id])
            assertTrue(action.allowAgentSwitch)
            assertNull(action.primaryAction)
        }
    }

    @Test
    fun `login and startup failures work with or without a notice and do not activate other states`() {
        val login = ThreadEntry.Notice(NoticeEntry("sign-in", NoticeEntry.Severity.ERROR, "Sign in"))
        for (status in listOf(SessionStatus.AUTH_REQUIRED, SessionStatus.FAILED)) {
            val failed = session.copy(status = status)
            for (existing in listOf(listOf(login), emptyList())) {
                val entries = botWorkFailureEntries(existing, failed)
                val id = entries.single().id
                fun actions(online: Boolean, supported: Boolean) = resolveNoticeCardActionsMap(
                    entries, false, status, summary.origin, isOnline = online, botWorkRetry = if (supported) summary else null,
                )
                assertEquals(NoticePrimaryAction.RETRY, actions(true, true)[id]?.primaryAction)
                assertTrue(actions(false, true).isEmpty())
                assertTrue(actions(true, false).isEmpty())
            }
        }
        val failure = ThreadEntry.Notice(login.entry.copy(cause = NoticeCauses.TURN_FAILED))
        for (status in listOf(SessionStatus.READY, SessionStatus.CLOSED, SessionStatus.RUNNING)) {
            val actions = resolveNoticeCardActionsMap(
                listOf(failure), true, status, summary.origin, isOnline = true, botWorkRetry = summary,
            )
            assertEquals(status != SessionStatus.RUNNING, actions.isNotEmpty())
        }
    }
}
