package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.SessionStartFailure

/**
 * Resolves the agent label shown on [SessionStartFailureRow], replacing custom or account-scoped
 * names with a generic harness or agent label while "Hide account names" is on.
 */
internal fun sessionStartFailureAgentName(
    agent: AgentStatus?,
    agentId: String,
    hideAccountNames: Boolean,
): String {
    if (!hideAccountNames) return agent?.name?.takeIf { it.isNotBlank() } ?: agentId
    val key = (agent?.harnessId?.takeIf { it.isNotBlank() } ?: agentId).substringBefore('~')
    return when (key) {
        "codex" -> "Codex"
        "claude-code", "claude" -> "Claude Code"
        "gemini" -> "Gemini CLI"
        "antigravity" -> "Antigravity"
        "opencode" -> "OpenCode"
        "kimi" -> "Kimi"
        "pi" -> "Pi"
        "copilot" -> "GitHub Copilot"
        "cline" -> "Cline"
        "deepseek" -> "DeepSeek"
        "openclaw" -> "OpenClaw"
        else -> YuyuStrings.t("The agent")
    }
}

internal fun sessionStartFailureNotice(
    sessionId: String,
    state: SessionStartFailure.Failed,
    agentName: String,
): NoticeEntry = NoticeEntry(
    id = "session-start-failed-$sessionId",
    severity = NoticeEntry.Severity.ERROR,
    title = YuyuStrings.tf("%@ stopped", agentName),
    description = state.message ?: YuyuStrings.tf("%@ could not continue this session.", agentName),
)

/** Trailing status row for regular sessions that failed to start or signed out. */
@Composable
internal fun SessionStartFailureRow(
    state: SessionStartFailure,
    sessionId: String,
    agentName: String,
    hostName: String,
    retrying: Boolean,
    startingOver: Boolean,
    onRetry: () -> Unit,
    onStartOver: () -> Unit,
    showSignInHelp: Boolean = false,
) {
    when (state) {
        SessionStartFailure.None -> Unit
        SessionStartFailure.SignedOut -> {
            val colors = Palette.colors
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Logout, size = 14.dp, tint = colors.ink3)
                Text(
                    text = YuyuStrings.tf("Signed out on %@", hostName),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            if (showSignInHelp) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(YuyuStrings.tf("Sign in to %@ to continue", agentName), style = YuyuType.rowTitle, color = colors.ink)
                    Text(
                        YuyuStrings.t("Your history stays here; the session picks up where it was."),
                        style = YuyuType.facts, color = colors.ink2,
                    )
                    Text(
                        YuyuStrings.tf("Sign in on %@: open Kettu there and go to Settings › Agents › %@.", hostName, agentName),
                        style = YuyuType.facts, color = colors.ink,
                    )
                }
            }
        }
        is SessionStartFailure.Failed -> {
            val entry = sessionStartFailureNotice(sessionId, state, agentName)
            NoticeCard(
                entry = entry,
                actions = NoticeCardActions(
                    primaryAction = if (state.showRetry) NoticePrimaryAction.RETRY else null,
                    showCopyDetails = false,
                ),
                actionBusy = retrying,
                retryBusy = retrying && !startingOver,
                detailText = state.detail,
                showStartOver = state.showStartOver,
                startOverBusy = startingOver,
                onStartOver = onStartOver,
                onRetry = onRetry,
            )
        }
    }
}
