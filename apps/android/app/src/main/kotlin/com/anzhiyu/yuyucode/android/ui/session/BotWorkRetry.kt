package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.seedPendingSwitchOptions
import com.anzhiyu.yuyucode.kit.client.HostClient.RetrySwitchAgent
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotWorkBackup
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.holding
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.tightest

/** Keep the failure visible even when start failed before the host could append a notice. */
internal fun botWorkFailureEntries(entries: List<ThreadEntry>, session: SessionView?): List<ThreadEntry> {
    if (session == null || (session.status != SessionStatus.AUTH_REQUIRED && session.status != SessionStatus.FAILED)) {
        return entries
    }
    val tail = (entries.lastOrNull() as? ThreadEntry.Notice)?.entry
    if (tail?.severity == NoticeEntry.Severity.ERROR) return entries
    val title = if (session.status == SessionStatus.AUTH_REQUIRED) YuyuStrings.t("Sign in required") else YuyuStrings.t("Failed")
    return entries + ThreadEntry.Notice(
        NoticeEntry(
            id = "bot-work-start-failed-${session.id}",
            severity = NoticeEntry.Severity.ERROR,
            title = title,
            description = session.error?.message,
        ),
    )
}

internal fun supportsBotWorkRetry(summary: SessionSummary?, session: SessionView?): Boolean =
    summary?.canRetryBotWorkWithAgent == true && summary.isBotWork &&
        session?.origin == SessionOrigin.BOT_WORK && session.heldOutside != true &&
        session.agentId == summary.agentId && summary.endedReason != LastTurn.Reason.CANCELLED &&
        summary.archivedAt == null

/** The agents besides [currentAgentId] that could take a stopped turn over right now. */
internal fun HostUiState.takeoverAgents(currentAgentId: String): List<AgentStatus> = agents.menuAgents().filter {
    it.id != currentAgentId && it.uninstalled != true && it.cli?.installed?.problem?.kind != "too-old" &&
        (it.state == "ready" || it.state == "available")
}

/** Whether [agent] runs on its own sign-in, without a model provider. */
internal fun HostUiState.runsOnOwnSignIn(agent: AgentStatus): Boolean =
    !isOfficialDisabled(agent.id) && agent.signIn != "required" && agent.credentialExpired != true &&
        agent.subscription?.stopped == null

internal data class BotWorkRetryChoices(
    val targets: Map<String, RetrySwitchAgent>,
    val backup: BotWorkBackup?,
)

/** The work computer owns both the menu and the account suggestion, even when another computer owns the Bot. */
internal fun HostUiState.botWorkRetryChoices(summary: SessionSummary, now: Double): BotWorkRetryChoices {
    val targets = mutableMapOf<String, RetrySwitchAgent>()
    var backup: BotWorkBackup? = null
    for (agent in takeoverAgents(summary.agentId)) {
        val official = runsOnOwnSignIn(agent)
        val provider = defaultProviderView(agent.id)
        if (!official && provider == null) continue
        targets[agent.id] = RetrySwitchAgent(
            agentId = agent.id,
            options = seedPendingSwitchOptions(agent.id, agentOptions),
            provider = provider?.let { SessionProviderArg.Provider(it) } ?: SessionProviderArg.Official,
        )
        val suggestion = summary.botWorkBackup ?: continue
        if (official && agent.id == suggestion.agentId) {
            val model = agentOptions.firstOrNull { it.agentId == agent.id }?.startConfig(suggestion.options)
                ?.firstOrNull { it.category == ConfigOption.Category.MODEL }
            if (agent.limits.holding(model).tightest(now)?.reached != true) backup = suggestion
        }
    }
    return BotWorkRetryChoices(targets, backup)
}
