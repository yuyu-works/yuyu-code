package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.artifactIconContent
import com.anzhiyu.yuyucode.android.ui.common.deliverableFileDisplayName
import com.anzhiyu.yuyucode.android.ui.common.openDeliverableFile
import com.anzhiyu.yuyucode.android.ui.common.visibleReplyMarkdown
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.buildHostHomeTree
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.formatRelativeClock
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.android.ui.home.hostHomeDerivedCache
import com.anzhiyu.yuyucode.android.ui.home.projectDisplayName
import com.anzhiyu.yuyucode.android.ui.main.RegisterTabletWorkbenchHeader
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.BlockedReason
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.PlanItem
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.formatWorkflowQuestionPreview

/** Work bucket used by Home greeting ready counts and [OverviewDetailScreen]. */
internal enum class OverviewBucket {
    NeedsYou,
    Ready,
    Running,
    /** Replied, while background tasks go on: neither running nor ready. */
    Background,
    Stopped,
}

/** Classifies a [HomeNode] into its [OverviewBucket]. */
internal fun classifyOverviewBucket(
    node: HomeNode,
    outputs: SessionOutputs? = null,
    nowMs: Long = System.currentTimeMillis(),
): OverviewBucket {
    if (node.needsYou) return OverviewBucket.NeedsYou
    if (node.running || node.task?.status == TaskStatus.RUNNING) return OverviewBucket.Running
    if (node.waitsOnBackground) return OverviewBucket.Background

    val task = node.task
    if (task != null) {
        return when (task.status) {
            TaskStatus.DONE -> OverviewBucket.Ready
            else -> OverviewBucket.Stopped
        }
    }

    val session = node.session ?: return OverviewBucket.Stopped
    if (session.isOverviewFailed()) return OverviewBucket.Stopped

    val hasDeliverable = !session.prs.isNullOrEmpty() || session.pr != null ||
        (outputs?.artifacts?.isNotEmpty() == true)
    val planDone = session.isOverviewPlanDone()
    val recentlyActive = (nowMs - session.updatedAt.toLong()) <= OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS
    return if (hasDeliverable || planDone || (session.endedReason == LastTurn.Reason.END_TURN && recentlyActive)) {
        OverviewBucket.Ready
    } else {
        OverviewBucket.Stopped
    }
}

/** Counts NeedsYou items across [hosts] using cached Home trees. */
internal fun computeOverviewAttentionCount(hosts: List<Pair<HostModel, HostUiState>>): Int {
    var count = 0
    for ((host, state) in hosts) {
        count += hostHomeDerivedCache(host, state).overviewAttentionCount
    }
    return count
}

private data class OverviewDetailItem(
    val node: HomeNode,
    val bucket: OverviewBucket,
    val outputs: SessionOutputs? = null,
    val taskView: TaskView? = null,
) {
    val title: String get() = node.session?.displayTitle ?: node.task?.title ?: YuyuStrings.t("Untitled")
    val updatedAt: Double get() = node.updatedAt
    val projectLabel: String
        get() = if (node.scratch) YuyuStrings.t("No project") else node.hostState.projectDisplayName(node.projectPath)

    val prUrls: List<String>
        get() = buildList {
            node.session?.prs?.forEach { add(it.url) }
            node.session?.pr?.url?.let { if (it !in this) add(it) }
            outputs?.references?.filter { "/pull/" in it }?.forEach { if (it !in this) add(it) }
            taskView?.deliverables?.filterIsInstance<TaskDeliveryEntry.Deliverable.PullRequest>()
                ?.forEach { if (it.url !in this) add(it.url) }
        }

    val summaryLine: String?
        get() {
            taskView?.needs?.firstOrNull()?.let { need ->
                return describeDetailTaskNeed(need, taskView)
            }
            node.task?.askingQuestionStep?.question?.let(::formatWorkflowQuestionPreview)?.let { return it }
            outputs?.reply?.visibleReplyMarkdown()?.lineSequence()?.firstOrNull { it.isNotBlank() }?.let { return it.trim() }
            node.session?.description?.takeIf { it.isNotBlank() }?.let { return it }
            return taskView?.text?.lineSequence()?.firstOrNull { it.isNotBlank() }?.trim()
        }
}

/** Detail page for `AppRoute.OverviewDetail(hostId, parentId)`. */
@Composable
fun OverviewDetailScreen(
    app: AppModel,
    hostId: String,
    parentId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    embedded: Boolean = false,
) {
    val langVersion = LocalLanguageVersion.current
    @Suppress("UNUSED_VARIABLE")
    val langGuard = langVersion
    val context = LocalContext.current
    val colors = Palette.colors
    val host = remember(hostId) { app.hostById(hostId) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    val hostState = host?.state?.collectAsState()?.value
    val hostOutputs = host?.sessionOutputs?.collectAsState()?.value.orEmpty()
    val node = remember(host, hostState, parentId) {
        if (host != null && hostState != null) {
            buildHostHomeTree(host, hostState).firstOrNull { it.parentId == parentId }
        } else {
            null
        }
    }

    val headerTitle = when {
        node == null -> YuyuStrings.t("Details")
        node.isTask -> YuyuStrings.t("Task overview")
        else -> YuyuStrings.t("Session overview")
    }
    RegisterTabletWorkbenchHeader(
        enabled = embedded,
        title = headerTitle,
        subtitle = hostState?.name?.takeIf { it.isNotBlank() },
    )

    if (host == null || hostState == null) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.desk)
                .navigationBarsPadding(),
        ) {
            if (!embedded) {
                SecondaryTopBar(title = YuyuStrings.t("Overview"), onBack = onBack)
            }
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(text = YuyuStrings.t("Computer not found"), style = YuyuType.body, color = colors.ink3)
            }
        }
        return
    }

    val outputs = node?.session?.id?.let { hostOutputs[it] }
    var taskView by remember { mutableStateOf<TaskView?>(null) }

    LaunchedEffect(hostId, parentId, hostState.linkVisual, hostState.connectionEpoch) {
        if (hostState.linkVisual != HostLinkVisual.Online) return@LaunchedEffect
        val target = buildHostHomeTree(host, hostState).firstOrNull { it.parentId == parentId } ?: return@LaunchedEffect
        if (target.session != null) {
            host.fetchSessionOutputsIfNeeded(
                sessionId = target.session.id,
                sessionUpdatedAt = target.session.updatedAt,
                force = true,
            )
        } else if (target.task != null) {
            runCatching { host.client.task(target.task.id) }.onSuccess { taskView = it }
        }
    }

    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    if (node == null) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.desk)
                .navigationBarsPadding(),
        ) {
            if (!embedded) {
                SecondaryTopBar(title = YuyuStrings.t("Overview"), onBack = onBack)
            }
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(text = YuyuStrings.t("Session or task no longer exists"), style = YuyuType.body, color = colors.ink3)
            }
        }
        return
    }

    val item = remember(node, outputs, taskView, nowMs) {
        OverviewDetailItem(
            node = node,
            bucket = classifyOverviewBucket(node, outputs, nowMs),
            outputs = outputs,
            taskView = taskView,
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            if (!embedded) {
                SecondaryTopBar(
                    title = if (node.isTask) YuyuStrings.t("Task overview") else YuyuStrings.t("Session overview"),
                    subtitle = hostState.name,
                    onBack = onBack,
                )
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 104.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item(key = "detail_hero") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OverviewDetailBucketBadge(item.bucket)
                            Spacer(Modifier.weight(1f))
                            Text(
                                text = formatRelativeClock(item.updatedAt),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        Text(text = item.title, style = YuyuType.hello, color = colors.ink)
                        Spacer(Modifier.height(8.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            HostSystemIcon(system = hostState.platform, size = 14.dp, tint = colors.ink3)
                            Text(
                                text = "${hostState.name} · ${item.projectLabel}",
                                style = YuyuType.facts,
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        val branch = node.session?.branch ?: node.task?.branch
                        if (!branch.isNullOrBlank()) {
                            Spacer(Modifier.height(4.dp))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Branch, size = 13.dp, tint = colors.ink3)
                                Text(text = branch, style = YuyuType.code, color = colors.ink2)
                            }
                        }
                    }
                }

                item.summaryLine?.let { summary ->
                    item(key = "detail_summary") {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(text = YuyuStrings.t("Summary"), style = YuyuType.section, color = colors.ink3)
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = overviewMessageText(summary) { url ->
                                    app.openOverviewLink(url, host.id) { pendingExternalUrl = it }
                                },
                                inlineContent = artifactIconContent(colors.control),
                                style = YuyuType.body,
                                color = colors.ink,
                            )
                        }
                    }
                }

                val deliverables = taskView?.deliverables.orEmpty()
                val artifacts = outputs?.artifacts.orEmpty()
                if (item.prUrls.isNotEmpty() || artifacts.isNotEmpty() || deliverables.isNotEmpty()) {
                    item(key = "detail_outputs") {
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            Text(
                                text = YuyuStrings.t("To take"),
                                style = YuyuType.section,
                                color = colors.ink3,
                                modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 6.dp),
                            )
                            item.prUrls.forEach { url ->
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { pendingExternalUrl = url }
                                        .padding(horizontal = 14.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Pr, size = 17.dp, tint = colors.ghOpen)
                                    Text(
                                        text = url.removePrefix("https://github.com/"),
                                        style = YuyuType.buttonSmall,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    YuyuIconView(icon = YuyuIcon.External, size = 14.dp, tint = colors.faint)
                                }
                            }
                            artifacts.forEach { art ->
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onNavigate(AppRoute.Artifact(host.id, art.id)) }
                                        .padding(horizontal = 14.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Artifacts, size = 17.dp, tint = colors.control)
                                    Text(
                                        text = art.title.ifBlank { YuyuStrings.t("Artifact") },
                                        style = YuyuType.buttonSmall,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
                                }
                            }
                            deliverables.forEach { d ->
                                when (d) {
                                    is TaskDeliveryEntry.Deliverable.Document -> {
                                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { onNavigate(AppRoute.Artifact(host.id, d.artifactId)) }
                                                .padding(horizontal = 14.dp, vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            YuyuIconView(icon = YuyuIcon.Doc, size = 17.dp, tint = colors.control)
                                            Text(text = d.title, style = YuyuType.buttonSmall, color = colors.ink, modifier = Modifier.weight(1f))
                                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
                                        }
                                    }
                                    is TaskDeliveryEntry.Deliverable.File -> {
                                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                        val deliverableProjectPath = taskView?.summary?.projectPath?.takeIf { it.isNotBlank() } ?: node.projectPath
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable {
                                                    openDeliverableFile(
                                                        hostId = host.id,
                                                        projectPath = deliverableProjectPath,
                                                        rawPath = d.path,
                                                        onNavigate = onNavigate,
                                                        onError = { app.showToast(it) },
                                                    )
                                                }
                                                .padding(horizontal = 14.dp, vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            YuyuIconView(icon = YuyuIcon.File, size = 17.dp, tint = colors.ink2)
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(text = d.title.ifBlank { deliverableFileDisplayName(d.path) }, style = YuyuType.buttonSmall, color = colors.ink)
                                                Text(text = d.path, style = YuyuType.code, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            }
                                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
                                        }
                                    }
                                    is TaskDeliveryEntry.Deliverable.Link -> {
                                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { pendingExternalUrl = d.url }
                                                .padding(horizontal = 14.dp, vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            YuyuIconView(icon = YuyuIcon.Link, size = 17.dp, tint = colors.control)
                                            Text(text = d.title, style = YuyuType.buttonSmall, color = colors.ink, modifier = Modifier.weight(1f))
                                            YuyuIconView(icon = YuyuIcon.External, size = 14.dp, tint = colors.faint)
                                        }
                                    }
                                    is TaskDeliveryEntry.Deliverable.PullRequest -> Unit
                                }
                            }
                        }
                    }
                }

                val taskSteps = node.task?.steps.orEmpty()
                val planItems = outputs?.plan.orEmpty()
                if (taskSteps.isNotEmpty() || planItems.isNotEmpty()) {
                    item(key = "detail_steps") {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(text = YuyuStrings.t("Steps"), style = YuyuType.section, color = colors.ink3)
                            Spacer(Modifier.height(10.dp))
                            if (taskSteps.isNotEmpty()) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    taskSteps.forEach { step ->
                                        val (icon, tint) = when (step.state) {
                                            StepState.DONE -> YuyuIcon.CheckCircle to colors.ok
                                            StepState.RUNNING -> YuyuIcon.Play to colors.fox
                                            StepState.NEEDS_YOU -> YuyuIcon.AlertCircle to colors.limitWarn
                                            StepState.ERROR -> YuyuIcon.XCircle to colors.dangerStrong
                                            else -> YuyuIcon.Circle to colors.faint
                                        }
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(8.dp))
                                                .clickable(enabled = step.sessionId != null) {
                                                    step.sessionId?.let { sid ->
                                                        onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
                                                    }
                                                }
                                                .padding(vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            YuyuIconView(icon = icon, size = 16.dp, tint = tint)
                                            Text(text = step.name, style = YuyuType.buttonSmall, color = colors.ink, modifier = Modifier.weight(1f))
                                            step.agentId?.let { AgentMark(agentId = it, size = 16.dp) }
                                        }
                                    }
                                }
                            } else {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    planItems.forEach { step ->
                                        val (icon, tint) = when (step.status) {
                                            PlanItem.Status.COMPLETED -> YuyuIcon.CheckCircle to colors.ok
                                            PlanItem.Status.IN_PROGRESS -> YuyuIcon.Play to colors.fox
                                            PlanItem.Status.PENDING -> YuyuIcon.Circle to colors.faint
                                        }
                                        Row(
                                            verticalAlignment = Alignment.Top,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            YuyuIconView(icon = icon, size = 16.dp, tint = tint, modifier = Modifier.padding(top = 2.dp))
                                            Text(
                                                text = step.content,
                                                style = YuyuType.facts,
                                                color = if (step.status == PlanItem.Status.COMPLETED) colors.ink3 else colors.ink,
                                                modifier = Modifier.weight(1f),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (node.children.isNotEmpty() || node.subagents.isNotEmpty()) {
                    item(key = "detail_subsessions") {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(text = YuyuStrings.t("Sub-sessions"), style = YuyuType.section, color = colors.ink3)
                            Spacer(Modifier.height(10.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                node.children.forEach { child ->
                                    DetailBranchRow(
                                        child = child,
                                        onClick = {
                                            child.sessionId?.let { sid ->
                                                onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
                                            }
                                        },
                                    )
                                }
                                node.subagents.forEach { sub ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(colors.subtle)
                                            .clickable { onNavigate(AppRoute.Session(SessionRef(host.id, sub.id))) }
                                            .padding(horizontal = 10.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        AgentMark(
                                            agentId = sub.agentId,
                                            size = 16.dp,
                                            color = node.hostState.agentColor(sub.agentId),
                                            dotRingColor = colors.subtle,
                                        )
                                        Text(
                                            text = sub.displayTitle,
                                            style = YuyuType.facts,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Text(text = formatShortAgo(sub.updatedAt), style = YuyuType.tag, color = colors.faint)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(colors.app)
                .navigationBarsPadding(),
        ) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                YuyuButton(
                    text = if (node.isTask) YuyuStrings.t("Open task") else YuyuStrings.t("Open session"),
                    icon = if (node.isTask) YuyuIcon.Workflow else YuyuIcon.Chat,
                    style = YuyuButtonStyle.InkFill,
                    onClick = {
                        when {
                            node.session != null -> onNavigate(AppRoute.Session(SessionRef(node.host.id, node.session.id)))
                            node.task != null -> onNavigate(AppRoute.Task(TaskRef(node.host.id, node.task.id)))
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url, inAppTab = true)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

@Composable
private fun DetailBranchRow(child: HomeChild, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(colors.subtle)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(
            icon = if (child.startedHere) YuyuIcon.Chat else YuyuIcon.Subsession,
            size = 15.dp,
            tint = colors.iconInk,
        )
        val rowLabel = when {
            child.startedHere -> YuyuStrings.t("Started here")
            child.step != null && child.roundNumber != null -> YuyuStrings.tf("%@ · Round %lld", child.step.name, child.roundNumber)
            else -> child.session?.displayTitle ?: child.step?.name ?: YuyuStrings.t("Untitled")
        }
        Text(
            text = rowLabel,
            style = YuyuType.facts,
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        child.session?.updatedAt?.let { ts ->
            Text(text = formatShortAgo(ts), style = YuyuType.tag, color = colors.faint)
        }
    }
}

@Composable
private fun OverviewDetailBucketBadge(bucket: OverviewBucket) {
    val colors = Palette.colors
    val (label, fg, bg) = when (bucket) {
        OverviewBucket.NeedsYou -> Triple(YuyuStrings.t("Needs you"), colors.att, colors.attTint)
        OverviewBucket.Ready -> Triple(YuyuStrings.t("Ready to deliver"), colors.success, colors.successTint)
        OverviewBucket.Running -> Triple(YuyuStrings.t("Running"), colors.fox, colors.attTint)
        OverviewBucket.Background ->
            Triple(YuyuStrings.t("Still running in background"), colors.ink2, colors.subtle)
        OverviewBucket.Stopped -> Triple(YuyuStrings.t("Stopped"), colors.ink2, colors.subtle)
    }
    YuyuTag(text = label, color = fg, background = bg)
}

private fun describeDetailTaskNeed(need: TaskNeed, view: TaskView): String {
    val stepName = need.stepIdOrNull?.let { view.workflow.stepName(it) } ?: ""
    return when (need) {
        is TaskNeed.Person -> YuyuStrings.tf("Your input is needed for %@", stepName)
        is TaskNeed.Review -> YuyuStrings.tf("Ready for your review: %@", stepName)
        is TaskNeed.Asking -> need.question?.takeIf { it.isNotBlank() }?.let(::formatWorkflowQuestionPreview)
            ?: YuyuStrings.tf("Agent is asking in %@", stepName)
        is TaskNeed.Blocked -> when (val r = need.reason) {
            is BlockedReason.Limit -> YuyuStrings.tf("Paused at limit for %@", r.agentId)
            is BlockedReason.Unusable -> YuyuStrings.tf("%@ unavailable: %@", r.agentId, r.why)
            BlockedReason.NoAgent -> YuyuStrings.t("No available agent for this step")
            BlockedReason.NoPicker -> YuyuStrings.t("Waiting for agent selection")
            is BlockedReason.Picking -> YuyuStrings.t("Picking the next agent…")
            BlockedReason.Unknown -> YuyuStrings.tf("Blocked at %@", stepName)
        }
        is TaskNeed.Stuck -> need.detail?.takeIf { it.isNotBlank() } ?: YuyuStrings.tf("Stuck at %@", stepName)
        is TaskNeed.EndMerge -> need.shownError?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Merge conflicts need attention")
        is TaskNeed.CircuitBreaker -> YuyuStrings.t("Task paused by circuit breaker")
        TaskNeed.Unknown -> YuyuStrings.t("Needs your attention")
    }
}
