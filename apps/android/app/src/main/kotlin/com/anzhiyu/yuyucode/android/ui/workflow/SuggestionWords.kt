package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.marketConnections
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Progress
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Source
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Tool
import kotlin.math.roundToLong
import kotlinx.serialization.json.JsonObject

/** The card asks to keep a workflow, rather than to start one. */
internal val WorkflowSuggestion.saves: Boolean get() = purpose == WorkflowSuggestion.Purpose.SAVE

internal val WorkflowSuggestion.workflowName: String get() = workflow.text(workflowLocale).first

internal fun WorkflowSuggestion.stepName(id: String): String = workflow.stepName(id, workflowLocale)

private fun WorkflowSuggestion.names(steps: List<WorkflowStep>): String? =
    steps.takeIf { it.isNotEmpty() }?.let { shown -> listed(shown.map { stepName(it.id) }) }

/** "4 steps, you see Plan, another agent does Review" */
internal val WorkflowSuggestion.summary: String
    get() {
        val steps = workflow.steps
        if (saves) {
            return YuyuStrings.tf(
                "^[%lld step](inflect: true), kept with yours for agents to suggest when it fits", steps.size,
            )
        }
        return listOfNotNull(
            YuyuStrings.tf("%lld steps", steps.size),
            names(steps.filter { it.by == StepBy.AGENT && it.youReview })?.let { YuyuStrings.tf("you see %@", it) },
            names(steps.filter { it.by == StepBy.YOU })?.let { YuyuStrings.tf("you do %@", it) },
            names(steps.filter { it.reviewOf.isNotEmpty() })?.let { YuyuStrings.tf("another agent does %@", it) },
        ).joinToString(if (YuyuStrings.isChinese()) "，" else ", ")
    }

/** What a run took before, to five minutes under an hour and to a quarter of one above. */
private val WorkflowSuggestion.usualTime: String?
    get() {
        val minutes = (facts.pastMs ?: return null) / 60_000
        val step = if (minutes < 60) 5 else 15
        return tookText(((minutes / step).roundToLong() * step).coerceAtLeast(step.toLong()) * 60_000.0)
    }

/** What starting it means for this conversation. */
internal val WorkflowSuggestion.startsText: String
    get() = usualTime?.let {
        YuyuStrings.tf("It runs on its own and takes about %@. This conversation stays here, and you can keep chatting any time.", it)
    } ?: YuyuStrings.t("It runs on its own. This conversation stays here, and you can keep chatting any time.")

/** Where the workflow comes from, in full. */
internal fun WorkflowSuggestion.originText(agent: String): String {
    val name = workflowName
    val from = source
    return when {
        saves -> YuyuStrings.tf("Saved as your workflow “%@”", name)
        from is Source.Library -> YuyuStrings.tf("Your “%@” workflow", name)
        from is Source.Marketplace -> YuyuStrings.tf(
            if (approves) "The “%@” workflow from the Marketplace (@%@), added when it starts"
            else "The “%@” workflow from the Marketplace (@%@)",
            name, from.handle,
        )
        else -> YuyuStrings.tf("Written by %@ for this task alone", agent)
    }
}

/** What the agents may do, where and with which tools. */
internal val WorkflowSuggestion.allowsText: String
    get() {
        val place = YuyuStrings.t(
            if (facts.worktree == false) "Change files and run commands in the project folder"
            else "Change files and run commands in a new worktree",
        )
        return if (tools.isEmpty()) place else YuyuStrings.tf("%@, and use %@", place, listed(tools.map { it.title }))
    }

/** How long it took before, and how much more it uses than doing it here. */
internal val WorkflowSuggestion.usageText: String
    get() {
        val steps = workflow.steps
        val much = steps.count { it.by == StepBy.AGENT } > 6 || steps.any { step -> step.outcomes.any { it.to.size > 1 } }
        return listOf(
            usualTime?.let { YuyuStrings.tf("About %@", it) } ?: YuyuStrings.t("First run, no time estimate yet"),
            YuyuStrings.t(if (much) "Uses a lot more than doing it here" else "Uses some more than doing it here"),
        ).joinToString(" · ")
    }

/** What the answer approves with it. */
internal val WorkflowSuggestion.approvalText: String?
    get() = when {
        saves -> YuyuStrings.t("Saving approves this version")
        !approves -> null
        source is Source.Draft -> YuyuStrings.t("Starting approves this workflow")
        else -> YuyuStrings.t("Starting approves this version")
    }

internal val Progress.Item.text: String?
    get() = when (this) {
        is Progress.Item.Connected -> YuyuStrings.tf("%@ connected", title)
        is Progress.Item.Add -> YuyuStrings.tf("Add the “%@” workflow", name)
        is Progress.Item.Install ->
            YuyuStrings.tf(if (tool == "skill") "Install skill %@" else "Install MCP server %@", title)
        is Progress.Item.Start -> YuyuStrings.tf("Start the first step, “%@”", step)
        Progress.Item.Unknown -> null
    }

/** What a tool a workflow uses still needs. */
internal enum class ToolNeed {
    None, Connected, SignIn, Keys, AtStart;

    /** Start can't put it in place itself. */
    val blocks: Boolean get() = this == SignIn || this == Keys
}

private const val SIGN_IN = "sign-in"

private fun Tool.need(kept: MarketSettings, connections: Map<String, MarketConnection>): ToolNeed {
    // Kept by the name agents know it by, else by its id, as the workflow names it.
    val server = if (kind == "mcp") kept.mcp.firstOrNull { it.name == ref } ?: kept.mcp.firstOrNull { it.id == ref } else null
    val skill = if (kind == "mcp") null else kept.skills.firstOrNull { it.name == ref } ?: kept.skills.firstOrNull { it.id == ref }
    val on = server?.on == true || skill?.on == true
    return when (setup) {
        SIGN_IN ->
            if (on && server != null && connections[server.id] is MarketConnection.Connected) ToolNeed.Connected else ToolNeed.SignIn
        "keys" -> if (on) ToolNeed.None else ToolNeed.Keys
        else -> if (on) ToolNeed.None else ToolNeed.AtStart
    }
}

/**
 * What each tool of a waiting suggestion still needs, by its name. Empty until its computer said
 * so, for a state that is not read yet holds nothing up.
 */
@Composable
internal fun rememberToolNeeds(host: HostModel, suggestion: WorkflowSuggestion): Map<String, ToolNeed> {
    val online = rememberOnline(host)
    val asks = online && !suggestion.saves && suggestion.tools.isNotEmpty() &&
        suggestion.answer == WorkflowSuggestion.Answer.Waiting
    var changes by remember(host.id) { mutableIntStateOf(0) }
    var needs by remember(host.id, suggestion.id) { mutableStateOf(emptyMap<String, ToolNeed>()) }
    if (asks) {
        LaunchedEffect(host.id) {
            host.channel.events.collect { event ->
                val type = (event.payload as? JsonObject)?.str("type")
                if (type == "settings.changed" || type == "market.connectionChanged") changes++
            }
        }
        LaunchedEffect(host.id, suggestion.id, changes) {
            runCatchingActive {
                val kept = host.client.marketplace()
                val signsIn = suggestion.tools.any { it.setup == SIGN_IN }
                val connections = if (signsIn) host.client.marketConnections() else emptyMap()
                suggestion.tools.associate { it.ref to it.need(kept, connections) }
            }.onSuccess { needs = it }
        }
    }
    return needs
}
