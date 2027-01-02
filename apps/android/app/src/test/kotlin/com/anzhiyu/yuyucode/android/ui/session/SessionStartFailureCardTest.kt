package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.SessionError
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStartFailure
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.resolveSessionStartFailure
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SessionStartFailureCardTest {

    @Test
    fun `hideAccountNames masks custom and account-scoped agent names in displayed and copyable failure card text`() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            val customAgent = AgentStatus(
                id = "custom-corp-bot",
                name = "Private Corp Agent",
                state = "ready",
                harnessId = null,
                harnessName = "Private Corp Agent",
            )
            val accountAgent = AgentStatus(
                id = "claude-code~work@example.com",
                name = "Work Account",
                state = "ready",
                harnessId = "claude-code",
                harnessName = "Claude Code",
            )
            val rawError = SessionError(
                message = "Token expired for work@example.com",
                detail = "Account work@example.com rejected",
            )

            val hiddenState = resolveSessionStartFailure(
                status = SessionStatus.FAILED,
                origin = SessionOrigin.USER,
                isBotWork = false,
                error = rawError,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
                hideAccountNames = true,
            ) as SessionStartFailure.Failed
            assertNull(hiddenState.message)
            assertNull(hiddenState.detail)

            val customName = sessionStartFailureAgentName(customAgent, customAgent.id, hideAccountNames = true)
            assertEquals("The agent", customName)
            val customNotice = sessionStartFailureNotice("s1", hiddenState, customName)
            val customCopy = formatNoticeCopyText(customNotice)
            assertFalse(customCopy.contains("Private Corp Agent"))
            assertFalse(customCopy.contains("custom-corp-bot"))
            assertFalse(customCopy.contains("work@example.com"))
            assertTrue(customCopy.contains("The agent stopped"))

            val accountName = sessionStartFailureAgentName(accountAgent, accountAgent.id, hideAccountNames = true)
            assertEquals("Claude Code", accountName)
            val accountNotice = sessionStartFailureNotice("s2", hiddenState, accountName)
            val accountCopy = formatNoticeCopyText(accountNotice)
            assertFalse(accountCopy.contains("Work Account"))
            assertFalse(accountCopy.contains("work@example.com"))
            assertTrue(accountCopy.contains("Claude Code stopped"))

            // Chinese generic fallback uses localized label.
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("智能体", sessionStartFailureAgentName(customAgent, customAgent.id, hideAccountNames = true))

            // When hideAccountNames is off, the configured agent name is preserved.
            YuyuStrings.currentLocale = "en"
            assertEquals("Private Corp Agent", sessionStartFailureAgentName(customAgent, customAgent.id, hideAccountNames = false))
            assertEquals("Work Account", sessionStartFailureAgentName(accountAgent, accountAgent.id, hideAccountNames = false))
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }
}
