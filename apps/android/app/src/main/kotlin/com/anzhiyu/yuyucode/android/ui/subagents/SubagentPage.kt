package com.anzhiyu.yuyucode.android.ui.subagents

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.ModelMenus
import com.anzhiyu.yuyucode.android.app.RunsOn
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionUiState
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.ContextPie
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ModelWithOrigin
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.contextColor
import com.anzhiyu.yuyucode.android.ui.common.findProjectForPath
import com.anzhiyu.yuyucode.android.ui.composer.YuyuGlassComposerTray
import com.anzhiyu.yuyucode.android.ui.composer.OutputSpeedLatest
import com.anzhiyu.yuyucode.android.ui.composer.formatCompactTokenCount
import com.anzhiyu.yuyucode.android.ui.composer.formatPromptCacheInfoRemaining
import com.anzhiyu.yuyucode.kit.client.modelRequestsOverview
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionUsage
import com.anzhiyu.yuyucode.kit.model.SubagentNames
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ran
import com.anzhiyu.yuyucode.kit.model.resolvePromptCacheSnapshot
import kotlin.math.roundToInt

/** The names of what the open sub-agent runs on, from its own session, which is live. */
@Composable
private fun rememberOwnNames(
    host: HostModel,
    hostState: HostUiState,
    session: SessionSummary?,
    state: SessionUiState,
): SubagentNames? {
    val ran = state.sessionView?.subagent.ran
    val kept = session?.let { host.subagentReads.reads.value[it.id]?.runsOn }
    var runsOn by remember(session?.id) { mutableStateOf(kept) }
    LaunchedEffect(host, session?.id, session?.parentId, ran) {
        if (session == null || ran.model == null) return@LaunchedEffect
        val menus = runCatching { host.subagentReads.menusFor(session) }.getOrDefault(ModelMenus(session.agentId))
        runsOn = RunsOn(menus, ran)
    }
    return rememberNames(hostState, runsOn)
}

/** The context as the composer shows it: only once the agent told, which is with its first reply. */
private fun SessionUsage?.told(): SessionUsage? = this?.takeIf { it.size > 0 && it.used > 0 }

/**
 * The bottom of a sub-agent's page, in the shape of the composer: what it does, with Stop or the
 * way back to its parent, and under the card what it runs on and how full its context is.
 */
@Composable
internal fun SubagentPageBar(
    sessionModel: SessionModel,
    host: HostModel,
    isOnline: Boolean,
    onOpenInfo: () -> Unit,
    onOpenParent: (() -> Unit)?,
) {
    val colors = Palette.colors
    val sessionState by sessionModel.state.collectAsState()
    val hostState by host.state.collectAsState()
    val session = sessionState.summary
    val names = rememberOwnNames(host, hostState, session, sessionState)
    val read = session?.let { rememberSubagentRead(host, it) }
    val state = when {
        session != null -> subagentState(session, read)
        sessionState.isRunning -> SubagentState.RUNNING
        else -> SubagentState.DONE
    }
    val open = sessionState.isRunning || state == SubagentState.RUNNING || state == SubagentState.WAITING
    val now = rememberSecond(ticking = open)
    val time = session?.let { subagentTime(hostState, it, read, now) }
    val entries = sessionState.entries
    val tools = if (sessionState.hasOlder) read?.progress?.tools else remember(entries) { entries.count { it is ThreadEntry.Tool } }
    val usage = sessionState.sessionUsage.told()
    val agentId = sessionState.sessionView?.agentId ?: session?.agentId.orEmpty()
    val lines = if (LocalDensity.current.fontScale > 1.1f) 2 else 1

    val word = if (state == SubagentState.WAITING) YuyuStrings.t("Waiting for your approval") else state.word()
    val wordColor = when (state) {
        SubagentState.WAITING -> colors.att
        SubagentState.FAILED -> colors.danger
        else -> colors.ink
    }
    YuyuGlassComposerTray(
        footer = if (names?.model == null && usage == null) {
            null
        } else {
            { SubagentFooter(names = names, usage = usage, onClick = onOpenInfo) }
        },
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = 9.dp, top = 9.dp, bottom = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AgentMark(
                agentId = agentId,
                size = 24.dp,
                color = hostState.agentColor(agentId),
                dotRingColor = colors.composerCard,
                modifier = Modifier.semantics { contentDescription = hostState.agentName(agentId) },
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = buildAnnotatedString {
                        withStyle(SpanStyle(color = wordColor, fontWeight = FontWeight.Medium)) { append(word) }
                        if (time != null) withStyle(SpanStyle(color = colors.ink2)) { append(" · $time") }
                    },
                    style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 20.sp).tabular,
                    maxLines = lines,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = listOfNotNull(
                        tools?.takeIf { it > 0 }?.let { YuyuStrings.tf("^[%lld tool](inflect: true)", it) },
                        YuyuStrings.t("Read-only"),
                    ).joinToString(" · "),
                    style = YuyuType.facts.tabular,
                    color = colors.ink3,
                    maxLines = lines,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (open) {
                BarPill(
                    text = YuyuStrings.t("Stop"),
                    icon = YuyuIcon.Stop,
                    ink = colors.danger,
                    fill = colors.dangerTint,
                    border = colors.dangerBorder,
                    enabled = isOnline,
                    onClick = sessionModel::stopTurn,
                )
            } else if (onOpenParent != null) {
                BarPill(
                    text = YuyuStrings.t("Parent"),
                    ink = colors.ink,
                    fill = colors.raised,
                    border = colors.line,
                    onClick = onOpenParent,
                )
            }
        }
    }
}

@Composable
private fun BarPill(
    text: String,
    ink: Color,
    fill: Color,
    border: Color,
    onClick: () -> Unit,
    icon: YuyuIcon? = null,
    enabled: Boolean = true,
) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        color = fill,
        border = BorderStroke(0.5.dp, border),
    ) {
        Row(
            modifier = Modifier
                .heightIn(min = 36.dp)
                .padding(horizontal = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            val shown = if (enabled) ink else ink.copy(alpha = ink.alpha * 0.45f)
            if (icon != null) YuyuIconView(icon = icon, size = 14.dp, tint = shown)
            Text(text = text, style = YuyuType.button, color = shown, maxLines = 1, softWrap = false)
        }
    }
}

@Composable
private fun SubagentFooter(names: SubagentNames?, usage: SessionUsage?, onClick: () -> Unit) {
    val colors = Palette.colors
    val style = YuyuType.facts.copy(fontSize = 12.5.sp, lineHeight = 16.sp).tabular
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 34.dp)
            .clickable(onClickLabel = YuyuStrings.t("Session info"), onClick = onClick)
            .padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val model = names?.model
        when {
            model == null -> Spacer(Modifier.weight(1f))
            LocalDensity.current.fontScale >= WRAPS_FROM_SCALE -> Text(
                text = modelText(names, colors.ink, colors.ink3) ?: AnnotatedString(model),
                style = style,
                modifier = Modifier
                    .weight(1f)
                    .padding(vertical = 8.dp),
            )
            else -> ModelWithOrigin(
                origin = names.origin,
                name = model,
                nameStyle = style.copy(fontWeight = FontWeight.Medium),
                quietStyle = style,
                quietColor = colors.ink3,
                effort = names.effort,
                modifier = Modifier.weight(1f),
            )
        }
        if (usage != null) {
            val percent = (usage.share * 100).roundToInt()
            val spoken = YuyuStrings.tf("Context %lld%% used", percent)
            Row(
                modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = spoken },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                ContextPie(fraction = usage.share.toFloat(), size = 15.dp)
                Text(text = "$percent%", style = style, color = colors.ink, maxLines = 1, softWrap = false)
                Text(
                    text = formatCompactTokenCount(usage.used),
                    style = style,
                    color = colors.ink3,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

/** Session info of a sub-agent: what the composer's shows to read, and nothing that changes the session. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SubagentInfoSheet(sessionModel: SessionModel, host: HostModel, onDismiss: () -> Unit) {
    val colors = Palette.colors
    val sessionState by sessionModel.state.collectAsState()
    val hostState by host.state.collectAsState()
    val session = sessionState.summary
    val view = sessionState.sessionView
    val names = rememberOwnNames(host, hostState, session, sessionState)
    val agentId = view?.agentId ?: session?.agentId.orEmpty()
    val usage = sessionState.sessionUsage.told()
    var requests by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(view?.id, usage?.used, hostState.onlineEpoch) {
        val id = view?.id ?: return@LaunchedEffect
        if (hostState.onlineEpoch == null) return@LaunchedEffect
        runCatching { host.client.modelRequestsOverview(id) }.onSuccess { requests = it?.requests }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 20.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 20.dp, end = 16.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                AgentMark(agentId = agentId, size = 26.dp, color = hostState.agentColor(agentId))
                Column(modifier = Modifier.weight(1f)) {
                    Text(YuyuStrings.t("Session info"), style = YuyuType.navTitle, color = colors.ink)
                    val model = modelText(names, colors.ink2, colors.ink3)
                    val asked = requests?.takeIf { it > 0 }?.let { YuyuStrings.tf("%lld requests", it) }
                    if (model != null || asked != null) {
                        Text(
                            text = buildAnnotatedString {
                                if (model != null) append(model)
                                if (model != null && asked != null) append(" · ")
                                if (asked != null) append(asked)
                            },
                            style = YuyuType.facts.tabular,
                            color = colors.ink3,
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .clickable(role = Role.Button, onClick = onDismiss),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        icon = YuyuIcon.Close,
                        size = 14.dp,
                        tint = colors.ink2,
                        contentDescription = YuyuStrings.t("Close"),
                    )
                }
            }

            InfoRow(YuyuStrings.t("Computer"), hostState.name) {
                HostSystemIcon(system = hostState.platform, size = 15.dp, tint = colors.iconInk)
            }
            val path = session?.projectPath ?: view?.projectPath
            if (session?.scratch != true && !path.isNullOrBlank()) {
                val project = remember(hostState.projects, path) { findProjectForPath(hostState.projects, path) }
                InfoRow(YuyuStrings.t("Project"), project?.name ?: hostState.projectName(path)) {
                    ProjectIconMark(icon = project?.icon, size = 15.dp)
                }
            }
            (session?.branch ?: session?.worktree?.branch)?.ifBlank { null }?.let { branch ->
                InfoRow(YuyuStrings.t("Branch"), branch) {
                    YuyuIconView(icon = YuyuIcon.Branch, size = 15.dp, tint = colors.iconInk)
                }
            }

            if (usage != null) ContextSection(usage)

            if (sessionState.isRunning) CacheLine(host, sessionState, names)

            sessionState.outputSpeed?.let { speed ->
                InfoSection(title = YuyuStrings.t("Output speed"), detail = YuyuStrings.t("Last 12 requests")) {
                    OutputSpeedLatest(speed)
                }
            }
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String, icon: @Composable () -> Unit) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = 20.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.body.copy(fontSize = 15.sp),
            color = colors.ink3,
            modifier = Modifier.widthIn(min = 68.dp),
        )
        icon()
        Text(text = value, style = YuyuType.body.copy(fontSize = 15.sp), color = colors.ink, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun InfoSection(title: String, detail: String, content: @Composable ColumnScope.() -> Unit = {}) {
    val colors = Palette.colors
    HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp, modifier = Modifier.padding(top = 12.dp))
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 20.dp, end = 20.dp, top = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .semantics(mergeDescendants = true) {},
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(title, style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold), color = colors.ink)
            Text(
                text = detail,
                style = YuyuType.facts.tabular,
                color = colors.ink3,
                textAlign = TextAlign.End,
                modifier = Modifier.weight(1f),
            )
        }
        content()
    }
}

@Composable
private fun ContextSection(usage: SessionUsage) {
    val colors = Palette.colors
    val cap = usage.effectiveSize
    val share = usage.share.toFloat()
    val percent = (usage.share * 100).roundToInt()
    val fill = contextColor(share)
    InfoSection(
        title = YuyuStrings.t("Context"),
        detail = "${formatCompactTokenCount(usage.used)} / ${formatCompactTokenCount(cap)}",
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(CircleShape)
                .background(colors.track),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(share)
                    .widthIn(min = 6.dp)
                    .height(6.dp)
                    .clip(CircleShape)
                    .background(fill),
            )
        }
        ContextRow(fill, YuyuStrings.t("Used"), usage.used, percent)
        ContextRow(colors.track, YuyuStrings.t("Remaining"), (cap - usage.used).coerceAtLeast(0), 100 - percent)
    }
}

@Composable
private fun ContextRow(dot: Color, label: String, tokens: Int, percent: Int) {
    val colors = Palette.colors
    val style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 20.sp).tabular
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
        Text(label, style = style, color = colors.ink, modifier = Modifier.weight(1f))
        Text(formatCompactTokenCount(tokens), style = style, color = colors.ink3)
        NumberEnd("$percent%", style)
    }
}

@Composable
private fun RowScope.NumberEnd(text: String, style: TextStyle) {
    Text(
        text = text,
        style = style,
        color = Palette.colors.ink,
        textAlign = TextAlign.End,
        modifier = Modifier.widthIn(min = 44.dp),
    )
}

/** How long the prompt cache still lasts and what it holds; nothing once it ran out. */
@Composable
private fun CacheLine(host: HostModel, state: SessionUiState, names: SubagentNames?) {
    val hostState by host.state.collectAsState()
    val view = state.sessionView
    val now = rememberSecond(ticking = true)
    val snapshot = remember(view, state.summary, hostState.agents, hostState.clockOffsetMs, names) {
        resolvePromptCacheSnapshot(
            session = view,
            // The model decides how long a cache lasts when the host does not say.
            summary = state.summary?.copy(model = view?.subagent.ran.model),
            account = hostState.agents.firstOrNull { it.id == view?.agentId }?.account,
            clockOffsetMs = hostState.clockOffsetMs,
        )
    }
    val expiry = snapshot.expiry ?: return
    val left = expiry.remainingMs(now)
    if (left <= 0L) return
    val detail = if (snapshot.cachedContextTokens > 0) {
        YuyuStrings.tf(
            if (expiry.estimate) "About %@ left · %@ tokens cached" else "%@ left · %@ tokens cached",
            formatPromptCacheInfoRemaining(left),
            formatCompactTokenCount(snapshot.cachedContextTokens),
        )
    } else {
        YuyuStrings.tf(if (expiry.estimate) "About %@ remaining" else "%@ remaining", formatPromptCacheInfoRemaining(left))
    }
    InfoSection(title = YuyuStrings.t("Prompt cache"), detail = detail)
}
