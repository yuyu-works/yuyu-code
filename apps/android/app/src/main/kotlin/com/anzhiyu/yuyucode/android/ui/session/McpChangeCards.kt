package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.requests.ExpandableRequestText
import com.anzhiyu.yuyucode.android.ui.requests.LocalRequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RegisterRequestFold
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RequestFoldsScope
import com.anzhiyu.yuyucode.android.ui.requests.SelectableAsSent
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestLine
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.kit.model.McpChangeEntry

// ============================================================================
// In-thread mcp_change confirmation cards, dock body, and settled history lines
// (1:1 parity with iOS McpChangeCards.swift & McpDocks.swift)
// ============================================================================

/** Card title for a waiting `mcp_change` proposal. */
internal fun mcpChangeTitle(entry: McpChangeEntry): String = when {
    entry.action == McpChangeEntry.Action.ADD -> YuyuStrings.t("Add MCP server")
    entry.turnsOn -> YuyuStrings.t("Turn on MCP server")
    else -> YuyuStrings.t("Turn off MCP server")
}

/** Primary confirmation button label for an `mcp_change` proposal. */
internal fun mcpChangeConfirmLabel(entry: McpChangeEntry): String = when {
    entry.action == McpChangeEntry.Action.ADD -> YuyuStrings.t("Add")
    entry.turnsOn -> YuyuStrings.t("Turn on")
    else -> YuyuStrings.t("Turn off")
}

/** Single-line dock/bar headline summarizing an `mcp_change` proposal. */
internal fun mcpChangeHeadline(entry: McpChangeEntry, computerName: String? = null): String {
    val server = entry.server
    if (server != null) {
        val name = visibleRequestSingleLine(server.name)
        return if (!computerName.isNullOrBlank()) {
            YuyuStrings.tf("Add %@ on %@", name, visibleRequestSingleLine(computerName))
        } else {
            YuyuStrings.tf("Add %@", name)
        }
    }
    val titles = entry.items.map { it.title }.toSet()
    val what = if (titles.size == 1) {
        visibleRequestSingleLine(titles.first())
    } else {
        YuyuStrings.tf("%lld MCP server switches", entry.items.size)
    }
    return if (entry.turnsOn) {
        YuyuStrings.tf("Turn on %@", what)
    } else {
        YuyuStrings.tf("Turn off %@", what)
    }
}

/** Subtitle identifying the proposing agent and computer. */
internal fun mcpChangeWhoLine(
    entry: McpChangeEntry,
    agentName: String,
    computerName: String,
): String = if (entry.action == McpChangeEntry.Action.ADD) {
    YuyuStrings.tf("%@ wants to add an MCP server on %@", agentName, computerName)
} else {
    YuyuStrings.tf("%@ wants to change MCP servers on %@", agentName, computerName)
}

/** Localized scope text for a single switch target. */
internal fun mcpChangeTargetText(
    target: McpChangeEntry.Target,
    agentNameOf: (String) -> String,
): String = when (target) {
    McpChangeEntry.Target.Server -> YuyuStrings.t("Whole server")
    is McpChangeEntry.Target.Agent -> YuyuStrings.tf("For %@", agentNameOf(target.agentId))
    is McpChangeEntry.Target.Project -> YuyuStrings.tf("In %@", lastPathComponent(target.path))
    is McpChangeEntry.Target.Tool -> YuyuStrings.tf("Tool %@", target.tool)
}

/** Formatted detail line for one switch transition, reversed when undone. */
internal fun mcpChangeSwitchRowText(
    item: McpChangeEntry.Switch,
    undone: Boolean,
    agentNameOf: (String) -> String,
): String {
    val from = if (if (undone) item.to else item.from) YuyuStrings.t("On") else YuyuStrings.t("Off")
    val to = if (if (undone) item.from else item.to) YuyuStrings.t("On") else YuyuStrings.t("Off")
    val scope = mcpChangeTargetText(item.target, agentNameOf)
    return "${item.title} · $scope: $from → $to"
}

/** Settled summary phrase matching iOS `McpChangeLine.words`. */
internal fun mcpChangeSettledText(
    entry: McpChangeEntry,
    agentNameOf: (String) -> String,
): String {
    val done = entry.outcome as? McpChangeEntry.Outcome.Done
    val isDone = done != null && !done.undone
    val isUndone = done?.undone == true

    val server = entry.server
    if (server != null) {
        val base = if (isDone) {
            YuyuStrings.tf("Added the MCP server %@", server.title)
        } else {
            YuyuStrings.tf("Didn’t add the MCP server %@", server.title)
        }
        val check = mcpChangeCheckWords(entry)
        return if (!check.isNullOrBlank()) "$base · $check" else base
    }

    if (entry.items.size == 1) {
        val item = entry.items.first()
        return when {
            isDone -> mcpChangeSwitchedPhrase(item, agentNameOf)
            isUndone -> YuyuStrings.tf("Undid: %@", mcpChangeSwitchRowText(item, undone = true, agentNameOf))
            else -> YuyuStrings.tf("Didn’t change: %@", mcpChangeSwitchRowText(item, undone = false, agentNameOf))
        }
    }

    val count = entry.items.size
    return when {
        isDone -> YuyuStrings.tf("Changed %lld MCP server switches", count)
        isUndone -> YuyuStrings.tf("Undid %lld MCP server switches", count)
        else -> YuyuStrings.tf("Didn’t change %lld MCP server switches", count)
    }
}

private fun mcpChangeSwitchedPhrase(
    item: McpChangeEntry.Switch,
    agentNameOf: (String) -> String,
): String = when (val target = item.target) {
    McpChangeEntry.Target.Server ->
        if (item.to) YuyuStrings.tf("Turned on %@", item.title) else YuyuStrings.tf("Turned off %@", item.title)
    is McpChangeEntry.Target.Agent -> {
        val name = agentNameOf(target.agentId)
        if (item.to) YuyuStrings.tf("Turned on %@ for %@", item.title, name) else YuyuStrings.tf("Turned off %@ for %@", item.title, name)
    }
    is McpChangeEntry.Target.Project -> {
        val folder = lastPathComponent(target.path)
        if (item.to) YuyuStrings.tf("Turned on %@ in %@", item.title, folder) else YuyuStrings.tf("Turned off %@ in %@", item.title, folder)
    }
    is McpChangeEntry.Target.Tool ->
        if (item.to) {
            YuyuStrings.tf("Turned on the tool %@ of %@", target.tool, item.title)
        } else {
            YuyuStrings.tf("Turned off the tool %@ of %@", target.tool, item.title)
        }
}

/** Post-addition verification finding shown beside an added server line. */
internal fun mcpChangeCheckWords(entry: McpChangeEntry): String? {
    val done = entry.outcome as? McpChangeEntry.Outcome.Done ?: return null
    if (entry.action != McpChangeEntry.Action.ADD || done.undone) return null
    return when (val check = done.check) {
        null -> YuyuStrings.t("Checking…")
        is McpChangeEntry.Check.Connected -> YuyuStrings.tf("Connected, %lld tools", check.tools)
        McpChangeEntry.Check.NeedsSignIn -> YuyuStrings.t("Needs sign-in")
        McpChangeEntry.Check.ProjectOnly -> YuyuStrings.t("Only works in a project folder")
        is McpChangeEntry.Check.Error -> YuyuStrings.tf("Error: %@", check.reason)
    }
}

/** Reason note shown when an `mcp_change` entry expired, ended with the turn, or failed. */
internal fun mcpChangeOutcomeNote(outcome: McpChangeEntry.Outcome?): String? = when (outcome) {
    McpChangeEntry.Outcome.Expired -> YuyuStrings.t("no answer in time")
    McpChangeEntry.Outcome.Ended -> YuyuStrings.t("the turn ended first")
    is McpChangeEntry.Outcome.Failed -> outcome.message.takeIf { it.isNotBlank() }
    else -> null
}

/** True when [entry] matches an in-session text search [query]. */
internal fun mcpChangeMatchesQuery(entry: McpChangeEntry, query: String): Boolean {
    if (query.isBlank()) return true
    val server = entry.server
    if (server != null) {
        if (server.name.contains(query, ignoreCase = true) ||
            server.title.contains(query, ignoreCase = true) ||
            server.target.contains(query, ignoreCase = true)
        ) {
            return true
        }
    }
    return entry.items.any { item ->
        item.title.contains(query, ignoreCase = true) ||
            item.serverId.contains(query, ignoreCase = true) ||
            when (val t = item.target) {
                McpChangeEntry.Target.Server -> false
                is McpChangeEntry.Target.Agent -> t.agentId.contains(query, ignoreCase = true)
                is McpChangeEntry.Target.Project -> t.path.contains(query, ignoreCase = true)
                is McpChangeEntry.Target.Tool -> t.tool.contains(query, ignoreCase = true)
            }
    }
}

private fun lastPathComponent(path: String): String {
    val trimmed = path.trimEnd('/', '\\')
    return trimmed.substringAfterLast('/').substringAfterLast('\\').ifBlank { path }
}

private fun resolveAgentName(hostState: HostUiState?, agentId: String): String =
    hostState?.agents?.firstOrNull { it.id == agentId }?.name?.takeIf { it.isNotBlank() } ?: agentId

/**
 * Timeline entry renderer for `kind = "mcp_change"`:
 * - While waiting (`outcome == null`), draws [McpChangeCard].
 * - Once settled (`outcome != null`), draws [McpChangeLine] with expandable details, Undo, or Open.
 */
@Composable
fun McpChangeTimelineItem(
    entry: McpChangeEntry,
    agentName: String,
    hostState: HostUiState,
    connected: Boolean,
    answersInDock: Boolean = true,
    onJumpToPending: (() -> Unit)? = null,
    onAnswer: ((decision: String) -> Unit)? = null,
    onUndo: (suspend () -> Unit)? = null,
    onOpenMarketplace: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    if (entry.outcome == null) {
        McpChangeCard(
            entry = entry,
            agentName = agentName,
            hostState = hostState,
            connected = connected,
            answersInDock = answersInDock,
            onJumpToPending = onJumpToPending,
            onAnswer = onAnswer,
            modifier = modifier,
        )
    } else {
        McpChangeLine(
            entry = entry,
            hostState = hostState,
            connected = connected,
            onUndo = onUndo,
            onOpenMarketplace = onOpenMarketplace,
            modifier = modifier,
        )
    }
}

/**
 * Waiting in-thread card for an agent's MCP add/switch proposal.
 * Ringed in fox orange while holding the turn; answers inline when [answersInDock] is false,
 * or focuses the bottom RequestDock when [answersInDock] is true.
 */
@Composable
fun McpChangeCard(
    entry: McpChangeEntry,
    agentName: String,
    hostState: HostUiState,
    connected: Boolean,
    answersInDock: Boolean = true,
    onJumpToPending: (() -> Unit)? = null,
    onAnswer: ((decision: String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(14.dp)
    val a11yLabel = YuyuStrings.t("MCP server request")
    var busyDecision by remember(entry.id) { mutableStateOf<String?>(null) }

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .semantics { contentDescription = a11yLabel }
            .clip(shape)
            .then(
                if (answersInDock && onJumpToPending != null) {
                    Modifier.clickable(onClick = onJumpToPending)
                } else {
                    Modifier
                },
            ),
        shape = shape,
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Box(
                    modifier = Modifier
                        .padding(top = 1.dp)
                        .size(28.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.attTint),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        icon = YuyuIcon.Mcp,
                        size = 16.dp,
                        tint = colors.attDot,
                    )
                }
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = mcpChangeTitle(entry),
                        style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = mcpChangeWhoLine(entry, agentName, hostState.name),
                        style = YuyuType.facts,
                        color = colors.threadMuted,
                        softWrap = true,
                    )
                }
            }

            if (answersInDock) {
                val summary = entry.server?.let { visibleRequestLine("${it.name} · ${it.target}") }
                    ?: entry.items.firstOrNull()?.let { item ->
                        val scope = mcpChangeTargetText(item.target) { resolveAgentName(hostState, it) }
                        if (entry.items.size == 1) {
                            "${item.title} · $scope"
                        } else {
                            YuyuStrings.tf("%lld MCP server switches", entry.items.size)
                        }
                    }
                if (!summary.isNullOrBlank()) {
                    Text(
                        text = visibleRequestSingleLine(summary),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 37.dp),
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 37.dp),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (onJumpToPending != null) {
                            YuyuStrings.t("Waiting below")
                        } else {
                            YuyuStrings.t("Waiting for confirmation")
                        },
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.att,
                    )
                }
            } else {
                val folds = LocalRequestFolds.current ?: remember(entry.id) { RequestFolds() }
                RequestFoldsScope(folds) {
                    McpChangeFactsContent(entry = entry, hostState = hostState, compact = false)
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    McpChangeActionButtons(
                        entry = entry,
                        compact = false,
                        enabled = connected && busyDecision == null,
                        busyDecision = busyDecision,
                        onAnswer = { decision ->
                            if (folds.interceptAllow(decision != "decline")) return@McpChangeActionButtons
                            busyDecision = decision
                            onAnswer?.invoke(decision)
                        },
                    )
                }
            }
        }
    }
}

/**
 * Interactive body for `ThreadRequest.McpChange` mounted inside both the session RequestDock
 * (`compact = false`, full key-value facts + security notes) and global RequestSheet / Home card
 * (`compact = true`, concise summary rows).
 */
@Composable
fun McpChangeDock(
    entry: McpChangeEntry,
    hostState: HostUiState?,
    compact: Boolean,
    onAnswer: (decision: String, payload: Map<String, Any?>) -> Unit,
    modifier: Modifier = Modifier,
) {
    val folds = LocalRequestFolds.current ?: remember(entry.id) { RequestFolds() }
    RequestFoldsScope(folds) {
        Column(
            modifier = modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            McpChangeFactsContent(
                entry = entry,
                hostState = hostState,
                compact = compact,
            )
            McpChangeActionButtons(
                entry = entry,
                compact = compact,
                enabled = true,
                busyDecision = null,
                onAnswer = { decision ->
                    if (!folds.interceptAllow(decision != "decline")) onAnswer(decision, emptyMap())
                },
            )
        }
    }
}

@Composable
private fun McpChangeFactsContent(
    entry: McpChangeEntry,
    hostState: HostUiState?,
    compact: Boolean,
) {
    val colors = Palette.colors
    val server = entry.server
    var switchExpanded by remember(entry.id) { mutableStateOf(false) }
    var switchCut by remember(entry.id) { mutableStateOf(false) }
    RegisterRequestFold(folded = server == null && switchCut && !switchExpanded) {
        switchExpanded = true
    }

    if (compact) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(colors.subtle)
                .padding(horizontal = 12.dp, vertical = 4.dp),
        ) {
            if (server != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = visibleRequestSingleLine(server.title),
                        style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    // This is what the server runs, next to the button that adds it.
                    ExpandableRequestText(
                        text = server.target,
                        maxLines = 3,
                        style = YuyuType.code.copy(fontSize = 12.5.sp),
                        color = colors.ink2,
                    )
                }
            } else {
                entry.items.forEachIndexed { idx, item ->
                    if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    val scope = mcpChangeTargetText(item.target) { resolveAgentName(hostState, it) }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 38.dp)
                            .padding(vertical = 6.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = visibleRequestSingleLine(item.title),
                            style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = if (switchExpanded) Int.MAX_VALUE else 1,
                            overflow = if (switchExpanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                            onTextLayout = { if (!switchExpanded && it.hasVisualOverflow) switchCut = true },
                            softWrap = true,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = visibleRequestText(scope),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            maxLines = if (switchExpanded) Int.MAX_VALUE else 1,
                            overflow = if (switchExpanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                            onTextLayout = { if (!switchExpanded && it.hasVisualOverflow) switchCut = true },
                            softWrap = true,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        YuyuIconView(icon = YuyuIcon.ArrowRight, size = 12.dp, tint = colors.ink3)
                        Text(
                            text = if (item.to) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
        return
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 260.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        if (server != null) {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = colors.subtle,
                border = BorderStroke(0.5.dp, colors.line),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 3.dp),
                ) {
                    McpDockFactRow(label = YuyuStrings.t("Name"), first = true) {
                        SelectableAsSent(server.name) {
                            Text(
                                text = visibleRequestSingleLine(server.name),
                                style = YuyuType.code.copy(fontSize = 13.sp),
                                color = colors.ink,
                            )
                        }
                    }
                    McpDockFactRow(
                        label = if (server.remote) YuyuStrings.t("Address") else YuyuStrings.t("Command"),
                    ) {
                        ExpandableRequestText(
                            text = server.target,
                            maxLines = 4,
                            style = YuyuType.code.copy(fontSize = 13.sp),
                            color = colors.ink,
                            charsPerLine = 24,
                        )
                    }
                    McpDockFactRow(label = YuyuStrings.t("Runs (mode)")) {
                        val runsText = when {
                            !server.remote -> YuyuStrings.t("Kettu starts it on this computer, in each session’s folder")
                            server.transport == "sse" -> YuyuStrings.t("Remote, over SSE")
                            else -> YuyuStrings.t("Remote, over HTTP")
                        }
                        Text(
                            text = runsText,
                            style = YuyuType.facts.copy(fontSize = 13.5.sp),
                            color = colors.ink,
                            maxLines = 2,
                        )
                    }
                    if (server.remote) {
                        McpDockFactRow(label = YuyuStrings.t("Sign-in")) {
                            val signInText = when (server.oauth) {
                                true -> YuyuStrings.t("Kettu signs in with OAuth")
                                null -> YuyuStrings.t("Not known until it is checked")
                                false -> if (server.values.isEmpty()) {
                                    YuyuStrings.t("None (value)")
                                } else {
                                    YuyuStrings.t("With the headers below")
                                }
                            }
                            Text(
                                text = signInText,
                                style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                color = colors.ink,
                            )
                        }
                    }
                    server.values.forEach { value ->
                        McpDockFactRow(label = value.name) {
                            when (value.state) {
                                McpChangeEntry.Value.State.REFERENCE -> Text(
                                    text = visibleRequestText(value.reference.orEmpty()),
                                    style = YuyuType.code.copy(fontSize = 13.sp),
                                    color = colors.ink,
                                )
                                McpChangeEntry.Value.State.UNSET -> Text(
                                    text = YuyuStrings.t("Not set"),
                                    style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium),
                                    color = colors.warning,
                                )
                                McpChangeEntry.Value.State.FIXED -> Text(
                                    text = YuyuStrings.t("Fixed value, not shown"),
                                    style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                    color = colors.ink2,
                                )
                            }
                        }
                    }
                    McpDockFactRow(label = YuyuStrings.t("For")) {
                        val ids = server.agents
                        if (ids != null) {
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                ids.forEach { agentId ->
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        AgentMark(agentId = agentId, size = 14.dp)
                                        Text(
                                            text = resolveAgentName(hostState, agentId),
                                            style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                            color = colors.ink,
                                            maxLines = 1,
                                        )
                                    }
                                }
                            }
                        } else {
                            Text(
                                text = YuyuStrings.t("Every agent"),
                                style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                color = colors.ink,
                            )
                        }
                    }
                }
            }

            if (!server.remote) {
                Text(
                    text = YuyuStrings.t("It runs with your own permissions."),
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = colors.ink2,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
            if (server.values.any { it.state == McpChangeEntry.Value.State.UNSET } || server.oauth == true) {
                Text(
                    text = YuyuStrings.t(
                        "Fill in what is not set under Change… on the server’s page once it is added; it never goes through the agent.",
                    ),
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = colors.ink2,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
        } else {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = colors.subtle,
                border = BorderStroke(0.5.dp, colors.line),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 3.dp),
                ) {
                    entry.items.forEachIndexed { idx, item ->
                        McpDockFactRow(
                            label = item.title,
                            first = idx == 0,
                            labelWidthDp = 86,
                            expanded = switchExpanded,
                            onLabelCut = { switchCut = true },
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Text(
                                    text = visibleRequestText(mcpChangeTargetText(item.target) { resolveAgentName(hostState, it) }),
                                    style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                    color = colors.ink,
                                    maxLines = if (switchExpanded) Int.MAX_VALUE else 1,
                                    overflow = if (switchExpanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                                    onTextLayout = { if (!switchExpanded && it.hasVisualOverflow) switchCut = true },
                                    softWrap = true,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = if (item.from) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                                    style = YuyuType.facts.copy(
                                        fontSize = 13.sp,
                                        textDecoration = TextDecoration.LineThrough,
                                    ),
                                    color = colors.ink3,
                                )
                                YuyuIconView(icon = YuyuIcon.ArrowRight, size = 12.dp, tint = colors.ink3)
                                Text(
                                    text = if (item.to) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                                    style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

internal fun visibleMcpFactLabel(label: String): String = visibleRequestSingleLine(label)

@Composable
private fun McpDockFactRow(
    label: String,
    first: Boolean = false,
    labelWidthDp: Int = 74,
    expanded: Boolean = false,
    onLabelCut: (() -> Unit)? = null,
    value: @Composable () -> Unit,
) {
    val colors = Palette.colors
    if (!first) {
        HorizontalDivider(color = colors.line, thickness = 0.5.dp)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 7.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = visibleMcpFactLabel(label),
            style = YuyuType.facts.copy(fontSize = 13.sp),
            color = colors.ink3,
            maxLines = if (expanded) Int.MAX_VALUE else 2,
            overflow = if (expanded) TextOverflow.Clip else TextOverflow.Ellipsis,
            onTextLayout = { if (!expanded && it.hasVisualOverflow) onLabelCut?.invoke() },
            softWrap = true,
            modifier = Modifier.width(labelWidthDp.dp),
        )
        Box(modifier = Modifier.weight(1f)) {
            value()
        }
    }
}

@Composable
private fun McpChangeActionButtons(
    entry: McpChangeEntry,
    compact: Boolean,
    enabled: Boolean,
    busyDecision: String?,
    onAnswer: (String) -> Unit,
) {
    val colors = Palette.colors
    AnswerRow {
        if (busyDecision == "decline") {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = if (compact) 32.dp else 44.dp)
                    .clip(RoundedCornerShape(if (compact) 8.dp else 12.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                DotMatrix(size = 13.dp, color = colors.ink2, animated = true)
            }
        } else {
            YuyuButton(
                text = YuyuStrings.t("Don’t"),
                onClick = { onAnswer("decline") },
                style = YuyuButtonStyle.Subtle,
                icon = YuyuIcon.Close,
                enabled = enabled,
                compact = compact,
                modifier = Modifier.weight(1f),
            )
        }

        if (busyDecision == "confirm") {
            Box(
                modifier = Modifier
                    .weight(1.4f)
                    .heightIn(min = if (compact) 32.dp else 44.dp)
                    .clip(RoundedCornerShape(if (compact) 8.dp else 12.dp))
                    .background(colors.primaryBg),
                contentAlignment = Alignment.Center,
            ) {
                DotMatrix(size = 13.dp, color = colors.primaryInk, animated = true)
            }
        } else {
            val showingAll = LocalRequestFolds.current?.any == true
            YuyuButton(
                text = if (showingAll) YuyuStrings.t("Show all") else mcpChangeConfirmLabel(entry),
                onClick = { onAnswer("confirm") },
                style = YuyuButtonStyle.Primary,
                icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Check,
                enabled = showingAll || enabled,
                compact = compact,
                modifier = Modifier.weight(1.4f),
            )
        }
    }
}

/**
 * Compact settled timeline line for a decided `mcp_change` entry:
 * - Expandable when multiple switches were toggled
 * - Displays check status / failure / timeout / device attribution
 * - Offers live Undo (with 3x3 DotMatrix progress) when still undoable, or Open for added servers.
 */
@Composable
fun McpChangeLine(
    entry: McpChangeEntry,
    hostState: HostUiState,
    connected: Boolean,
    onUndo: (suspend () -> Unit)? = null,
    onOpenMarketplace: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var expanded by remember(entry.id) { mutableStateOf(false) }
    var undoing by remember(entry.id) { mutableStateOf(false) }

    val outcome = entry.outcome
    val done = outcome as? McpChangeEntry.Outcome.Done
    val isUndone = done?.undone == true
    val isDone = done != null && !isUndone
    val isFailed = outcome is McpChangeEntry.Outcome.Failed

    val icon = when {
        isUndone -> YuyuIcon.Undo
        isDone -> YuyuIcon.CheckCircle
        else -> YuyuIcon.XCircle
    }
    val iconTint = when {
        isUndone -> colors.threadMuted
        isDone -> colors.ok
        isFailed -> colors.dangerStrong
        else -> colors.threadFaint
    }

    val phrase = visibleRequestSingleLine(mcpChangeSettledText(entry) { resolveAgentName(hostState, it) })
    val outcomeNote = mcpChangeOutcomeNote(outcome)
    val deviceNote = entry.device?.name?.takeIf { it.isNotBlank() }?.let {
        YuyuStrings.tf("Answered on %@", it)
    }
    val expandable = entry.items.size > 1

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 24.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            YuyuIconView(icon = icon, size = 14.dp, tint = iconTint)

            if (expandable) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { expanded = !expanded }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Text(
                        text = phrase,
                        style = YuyuType.facts.copy(fontSize = 13.5.sp),
                        color = colors.threadMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    YuyuIconView(
                        icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                        size = 12.dp,
                        tint = colors.threadFaint,
                    )
                }
            } else {
                Text(
                    text = phrase,
                    style = YuyuType.facts.copy(fontSize = 13.5.sp),
                    color = colors.threadMuted,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }

            if (entry.canUndo && onUndo != null) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(enabled = !undoing && connected) {
                            undoing = true
                            scope.launch {
                                try {
                                    onUndo()
                                } finally {
                                    undoing = false
                                }
                            }
                        }
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (undoing) {
                        DotMatrix(size = 11.dp, color = colors.control, animated = true)
                    } else {
                        Text(
                            text = YuyuStrings.t("Undo"),
                            style = YuyuType.facts.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
                            color = if (connected) colors.control else colors.disabled,
                        )
                    }
                }
            } else if (entry.action == McpChangeEntry.Action.ADD && isDone && onOpenMarketplace != null) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(onClick = onOpenMarketplace)
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Open"),
                        style = YuyuType.facts.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
                        color = colors.control,
                    )
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.control)
                }
            }
        }

        val metaParts = buildList {
            if (!isFailed && !outcomeNote.isNullOrBlank()) add(outcomeNote)
            if (!deviceNote.isNullOrBlank()) add(deviceNote)
        }
        if (metaParts.isNotEmpty()) {
            Text(
                text = metaParts.joinToString(" · "),
                style = YuyuType.tag,
                color = colors.threadFaint,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 21.dp),
            )
        }
        if (isFailed && !outcomeNote.isNullOrBlank()) {
            SelectionContainer(modifier = Modifier.padding(start = 21.dp)) {
                Text(
                    text = outcomeNote,
                    style = YuyuType.tag,
                    color = colors.dangerStrong,
                    softWrap = true,
                )
            }
        }

        AnimatedVisibility(visible = expandable && expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 21.dp, top = 4.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                entry.items.forEach { item ->
                    Text(
                        text = visibleRequestSingleLine(
                            mcpChangeSwitchRowText(item, undone = isUndone) { resolveAgentName(hostState, it) },
                        ),
                        style = YuyuType.facts.copy(fontSize = 13.sp),
                        color = colors.threadText,
                    )
                }
            }
        }
    }
}
