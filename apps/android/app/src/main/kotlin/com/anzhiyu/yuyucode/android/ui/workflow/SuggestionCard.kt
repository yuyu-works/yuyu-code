package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketIconTile
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Answer
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Progress
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Reply
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion.Tool

/**
 * An agent's workflow suggestion in its conversation, answered where it stands: what it plans, who
 * does each step, what it still needs, and how its start goes. Answered, it is one line. [change]
 * goes to the composer to tell the agent what to do differently, where there is one.
 */
@Composable
internal fun SuggestionCard(
    suggestion: WorkflowSuggestion,
    host: HostModel,
    model: SessionModel,
    failure: String?,
    archived: Boolean,
    navigate: (AppRoute) -> Unit,
    modifier: Modifier = Modifier,
    change: (() -> Unit)? = null,
) {
    val hostState by host.state.collectAsState()
    val haptics = rememberYuyuHaptics()
    val name = suggestion.workflowName
    val agent = hostState.agents.firstOrNull { it.id == suggestion.agentId }?.name ?: suggestion.agentId
    var sent by remember(suggestion.id) { mutableStateOf<Reply?>(null) }
    val takes = rememberOnline(host) && !archived && sent == null
    val answer = { reply: Reply ->
        if (reply == Reply.DECLINE || reply == Reply.NOT_SAVE) haptics.reject() else haptics.confirm()
        sent = reply
        model.answerRequest(ThreadRequest.WorkflowProposal(suggestion), reply.rawValue, onSettled = { sent = null })
    }
    when (val stands = suggestion.answer) {
        Answer.Waiting, is Answer.Starting, is Answer.Failed ->
            Pending(suggestion, host, agent, sent, takes, failure, answer, change, navigate, modifier)
        is Answer.Started -> StartedLine(suggestion, agent, modifier) {
            navigate(AppRoute.Task(TaskRef(host.id, stands.taskId)))
        }
        Answer.Declined -> AnsweredLine(
            YuyuIcon.Flow, YuyuStrings.t("Doing it here, without a workflow"), modifier,
            action = YuyuStrings.t("Use it instead"), enabled = takes, act = { answer(Reply.RECONSIDER) },
        )
        is Answer.Saved -> AnsweredLine(
            YuyuIcon.CheckCircle, YuyuStrings.tf("Saved as your workflow “%@”", name), modifier,
            tint = Palette.colors.success, action = YuyuStrings.t("Open"),
            act = { navigate(AppRoute.WorkflowDetail(host.id, stands.workflowId)) },
        )
        Answer.NotSaved -> AnsweredLine(YuyuIcon.Flow, YuyuStrings.tf("Did not save “%@”", name), modifier)
        is Answer.Superseded, is Answer.Revoked, Answer.Unknown -> Unit
    }
}

@Composable
private fun Pending(
    suggestion: WorkflowSuggestion,
    host: HostModel,
    agent: String,
    sent: Reply?,
    takes: Boolean,
    failure: String?,
    answer: (Reply) -> Unit,
    change: (() -> Unit)?,
    navigate: (AppRoute) -> Unit,
    modifier: Modifier,
) {
    val colors = Palette.colors
    val saves = suggestion.saves
    val stands = suggestion.answer
    val needs = rememberToolNeeds(host, suggestion)
    val blocked = suggestion.tools.filter { needs[it.ref]?.blocks == true }.map { it.title }
    var details by remember(suggestion.id) { mutableStateOf(false) }
    val label = YuyuStrings.t("Workflow suggestion")
    WorkflowCard(
        if (saves) YuyuStrings.tf("Save a new workflow “%@”", suggestion.workflowName) else YuyuStrings.t("I plan to do it like this"),
        // Nothing the answer agrees to is cut.
        suggestion.summary, modifier.semantics { contentDescription = label }, lines = 8,
        mark = { YuyuIconView(YuyuIcon.Flow, size = 18.dp, tint = colors.ink) },
        corner = {
            More(
                details = { details = true },
                another = if (saves || stands != Answer.Waiting) null else ({ answer(Reply.ANOTHER) }),
                change = change.takeIf { !saves && stands == Answer.Waiting },
                takes = takes,
            )
        },
    ) {
        WorkflowSteps(suggestion.workflow, suggestion.agentId, Modifier.padding(top = 13.dp))
        if (!saves) CardSentence(suggestion.startsText, Modifier.padding(top = 11.dp))
        when (stands) {
            is Answer.Starting -> StartProgress(stands.items)
            is Answer.Failed -> StartProgress(stands.items)
            else -> for (tool in suggestion.tools) {
                val need = needs[tool.ref] ?: ToolNeed.None
                if (need != ToolNeed.None) {
                    ToolRow(tool, need) { navigate(AppRoute.Marketplace(host.id, MarketTabKind.Installed)) }
                }
            }
        }
        if (failure != null) {
            Text(failure, Modifier.padding(top = 11.dp), style = cardText(13.0, 18.0), color = colors.dangerStrong)
        }
        val starting = stands is Answer.Starting
        AnswerRow(Modifier.fillMaxWidth().padding(top = 14.dp), spacing = 10.dp) {
            WorkflowButton(
                YuyuStrings.t(if (saves) "Don't save (workflow)" else "Do it here"),
                { answer(if (saves) Reply.NOT_SAVE else Reply.DECLINE) }, Modifier.weight(1f),
                enabled = takes && !starting, busy = sent == Reply.DECLINE || sent == Reply.NOT_SAVE,
            )
            WorkflowButton(
                YuyuStrings.t(
                    when {
                        saves -> "Save (workflow)"
                        stands is Answer.Failed -> "Retry"
                        suggestion.source is WorkflowSuggestion.Source.Marketplace && suggestion.approves -> "Add and start"
                        else -> "Start"
                    },
                ),
                { answer(if (saves) Reply.SAVE else Reply.START) }, Modifier.weight(1f).mainAnswer(),
                look = WorkflowButtonLook.Main, enabled = takes && !starting && blocked.isEmpty(),
                busy = starting || sent == Reply.START || sent == Reply.SAVE,
            )
        }
        when {
            starting -> CardFinePrint(YuyuStrings.t("Starting… (workflow)"))
            stands is Answer.Failed -> CardFinePrint(YuyuStrings.t("What already worked is not done again"))
            blocked.isNotEmpty() -> CardFinePrint(YuyuStrings.tf("Connect %@ to start", listed(blocked)), colors.warning)
        }
    }
    if (details) SuggestionDetails(suggestion, host, agent) { details = false }
}

@Composable
private fun More(details: () -> Unit, another: (() -> Unit)?, change: (() -> Unit)?, takes: Boolean) {
    var open by remember { mutableStateOf(false) }
    Box {
        Box(
            Modifier.size(30.dp).clickable(
                remember { MutableInteractionSource() }, indication = null, role = Role.Button, onClick = { open = true },
            ),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(YuyuIcon.More, size = 18.dp, tint = Palette.colors.ink3, contentDescription = YuyuStrings.t("More"))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            MenuRow(YuyuStrings.t("Details"), YuyuIcon.Info) {
                open = false
                details()
            }
            if (change != null) {
                MenuRow(YuyuStrings.t("Change it"), YuyuIcon.Edit) {
                    open = false
                    change()
                }
            }
            if (another != null) {
                MenuRow(YuyuStrings.t("Another way"), YuyuIcon.Flow, enabled = takes) {
                    open = false
                    another()
                }
            }
        }
    }
}

@Composable
internal fun MenuRow(text: String, icon: YuyuIcon, enabled: Boolean = true, danger: Boolean = false, act: () -> Unit) {
    val colors = Palette.colors
    val ink = when {
        !enabled -> colors.faint
        danger -> colors.dangerStrong
        else -> colors.ink
    }
    DropdownMenuItem(
        text = { Text(text, style = YuyuType.body, color = ink) },
        leadingIcon = { YuyuIconView(icon, size = 18.dp, tint = if (enabled && !danger) colors.iconInk else ink) },
        onClick = act,
        enabled = enabled,
    )
}

/** A tool the workflow uses that is not ready yet, and what it needs. */
@Composable
private fun ToolRow(tool: Tool, need: ToolNeed, setUp: () -> Unit) {
    val colors = Palette.colors
    val skill = tool.kind == "skill"
    Column(Modifier.padding(top = 11.dp)) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Row(
            Modifier.fillMaxWidth().padding(top = 11.dp)
                .then(if (need.blocks) Modifier.clickable(role = Role.Button, onClick = setUp) else Modifier),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            MarketIconTile(
                tool.title, siteUrl = tool.server?.website ?: tool.server?.spec?.url,
                fallbackIcon = if (skill) YuyuIcon.Sparkles else YuyuIcon.Mcp, size = 28.dp, cornerRadius = 8.dp,
            )
            Row(
                Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Text(
                    tool.title, Modifier.weight(1f, fill = false), style = cardText(14.5, 20.0, FontWeight.Medium),
                    color = colors.ink, maxLines = if (largeText()) 3 else 1, overflow = TextOverflow.Ellipsis,
                )
                YuyuTag(YuyuStrings.t(if (skill) "Skill" else "MCP"), color = colors.ink2, background = colors.subtle)
            }
            when (need) {
                ToolNeed.Connected -> Row(
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(YuyuIcon.Check, size = 13.dp, tint = colors.success)
                    NeedText(YuyuStrings.t("Connected"), colors.success)
                }
                ToolNeed.SignIn -> NeedText(YuyuStrings.t("Sign in first"), colors.warning)
                ToolNeed.Keys -> NeedText(YuyuStrings.t("Needs keys"), colors.warning)
                ToolNeed.AtStart, ToolNeed.None -> NeedText(YuyuStrings.t("Installed at start"), colors.ink3)
            }
        }
    }
}

@Composable
private fun NeedText(text: String, color: Color) = Text(text, style = cardText(13.0, 18.0), color = color)

/** What Start does in order; an item that failed says why, and what comes after it stays gray. */
@Composable
private fun StartProgress(items: List<Progress>) {
    val colors = Palette.colors
    val stopped = items.indexOfFirst { it.state == Progress.State.FAILED }
    Column(Modifier.fillMaxWidth().padding(top = 10.dp)) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Column(Modifier.padding(top = 7.dp)) {
            items.forEachIndexed { index, progress ->
                val text = progress.item.text ?: return@forEachIndexed
                val behind = stopped in 0 until index
                Row(
                    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.padding(vertical = 5.dp),
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    Box(Modifier.padding(top = 2.dp).size(16.dp), contentAlignment = Alignment.Center) { ProgressMark(progress.state) }
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        val version = (progress.item as? Progress.Item.Add)?.version
                        Text(
                            text + version?.let { " " + YuyuStrings.tf("· version %@", it) }.orEmpty(),
                            style = cardText(14.5, 20.0),
                            color = when {
                                behind -> colors.ink3
                                progress.state == Progress.State.RUNNING -> colors.ink2
                                else -> colors.ink
                            },
                        )
                        if (progress.state == Progress.State.FAILED && !progress.error.isNullOrBlank()) {
                            Text(progress.error.orEmpty(), style = cardText(13.0, 18.0), color = colors.dangerStrong)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProgressMark(state: Progress.State) {
    val colors = Palette.colors
    when (state) {
        Progress.State.DONE -> YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = colors.ok)
        Progress.State.FAILED -> YuyuIconView(YuyuIcon.XCircle, size = 16.dp, tint = colors.dangerStrong)
        Progress.State.RUNNING -> DotMatrix(size = 14.dp)
        Progress.State.WAITING, Progress.State.UNKNOWN -> YuyuIconView(YuyuIcon.Circle, size = 16.dp, tint = colors.lineStrong)
    }
}

/** A suggestion that started a workflow which is not among this conversation's own. */
@Composable
private fun StartedLine(suggestion: WorkflowSuggestion, agent: String, modifier: Modifier, open: () -> Unit) {
    val colors = Palette.colors
    Row(
        modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(YuyuIcon.CheckCircle, size = 17.dp, tint = colors.success)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                YuyuStrings.t("I plan to do it like this"), style = cardText(14.5, 20.0, FontWeight.Medium), color = colors.ink,
            )
            Text(
                if (suggestion.source is WorkflowSuggestion.Source.Draft) YuyuStrings.tf("Started · a workflow %@ wrote", agent)
                else YuyuStrings.tf("Started · %@", suggestion.workflowName),
                style = cardText(14.5, 20.0), color = colors.ink2,
            )
        }
        WorkflowTextButton(YuyuStrings.t("Open"), open, goes = true)
    }
}

/** An answered suggestion in one line, with what can still be done about it. */
@Composable
private fun AnsweredLine(
    icon: YuyuIcon,
    text: String,
    modifier: Modifier,
    tint: Color = Palette.colors.ink3,
    action: String? = null,
    enabled: Boolean = true,
    act: () -> Unit = {},
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 36.dp).padding(start = 3.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon, size = 15.dp, tint = tint)
        Text(
            text, Modifier.weight(1f), style = cardText(14.0, 20.0), color = Palette.colors.ink3,
            maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        if (action != null) WorkflowTextButton(action, act, enabled = enabled, height = 36.dp)
    }
}
