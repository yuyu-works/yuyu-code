package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotWorkBackup
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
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
