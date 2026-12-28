package com.anzhiyu.yuyucode.android.ui.session
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletDetailHasBack
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarDocked
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarOpen
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarToggle
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletWorkbenchState
import com.anzhiyu.yuyucode.android.ui.main.TabletSidebarToggleButton
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.model.PullRequest
import com.anzhiyu.yuyucode.kit.model.PullRequestRef
import com.anzhiyu.yuyucode.kit.model.SessionNavigationHelpers

/**
 * 计算单台主机下（排除当前正在查看会话后）其余活跃未归档会话的待审批计数。
 * 供独立返回按钮按主机做 `distinctUntilChanged()` 整数切片订阅，避免流式内容更新触发会话页整页重组。
 */
internal fun computeHostOtherWaitingCount(
    hostState: HostUiState,
    excludedHostId: String,
    excludedSessionId: String,
): Int {
    val total = hostState.waitingCount.coerceAtLeast(0)
    if (hostState.id != excludedHostId) return total
    val current = hostState.session(excludedSessionId)
    val excluded = if (current != null && current.prepared == null && !hostState.isSessionArchived(current.id)) {
        current.permissionCount.coerceAtLeast(0)
    } else {
        0
    }
    return (total - excluded).coerceAtLeast(0)
}

/**
 * Pure multi-host waiting permission counter excluding the currently open session
 * (matches iOS `ExternalNavigationPlan.waitingPermissionCountElsewhere` across all paired computers).
 */
internal fun computeWaitingElsewhereCount(
    allHostStates: List<HostUiState>,
    currentHostId: String,
    currentSessionId: String,
): Int {
    var total = 0
    var excluded = 0
    for (hostState in allHostStates) {
        for (session in hostState.sessions) {
            if (session.prepared != null || hostState.isSessionArchived(session.id)) continue
            val count = session.permissionCount.coerceAtLeast(0)
            total += count
            if (hostState.id == currentHostId && session.id == currentSessionId) {
                excluded += count
            }
        }
    }
    return SessionNavigationHelpers.waitingPermissionCountElsewhere(
        totalCount = total,
        excludedCount = excluded,
    )
}

/**
 * Resolved 4-tier fallback subtitle for the session top bar (1:1 parity with iOS `SessionTitleLabel`):
 * 1. Connection status (`Connecting…` / `Reconnecting…` / brief `Back online` / slow to answer)
 * 2. Sub-agent / Sub-session parent attribution
 * 3. Git branch + colored GitHub PR `#N` badge + viewer count
 * 4. Project icon + project name + host name + viewer count
 */
@Immutable
internal sealed interface SessionTitleSubtitle {
    @Immutable
    data class LinkNotice(
        val visual: HostLinkVisual,
        val label: String,
    ) : SessionTitleSubtitle

    @Immutable
    data class SubSession(
        val label: String,
        val isSubagent: Boolean = false,
    ) : SessionTitleSubtitle

    @Immutable
    data class GitContext(
        val branch: String?,
        val pr: PullRequestRef?,
        val openOn: Int,
    ) : SessionTitleSubtitle

    @Immutable
    data class ProjectAndHost(
        val projectIcon: ProjectIcon?,
        val projectName: String?,
        val hostName: String?,
        val openOn: Int,
        val isRepository: Boolean = false,
        val isScratch: Boolean = false,
    ) : SessionTitleSubtitle
}

internal fun resolveSessionTitleSubtitle(
    linkVisual: HostLinkVisual,
    justReconnected: Boolean,
    isSubagent: Boolean,
    parentId: String?,
    parentTitle: String?,
    branch: String?,
    pr: PullRequestRef?,
    projectIcon: ProjectIcon?,
    projectName: String?,
    hostName: String?,
    openOn: Int,
    isRepository: Boolean = false,
    isScratch: Boolean = false,
    slowNotice: String? = null,
): SessionTitleSubtitle {
    // Tier 1: live connection state transitions
    when {
        linkVisual == HostLinkVisual.Connecting -> {
            return SessionTitleSubtitle.LinkNotice(
                visual = HostLinkVisual.Connecting,
                label = YuyuStrings.t("Connecting…"),
            )
        }
        linkVisual == HostLinkVisual.Reconnecting -> {
            return SessionTitleSubtitle.LinkNotice(
                visual = HostLinkVisual.Reconnecting,
                label = YuyuStrings.t("Reconnecting…"),
            )
        }
        justReconnected && linkVisual == HostLinkVisual.Online -> {
            return SessionTitleSubtitle.LinkNotice(
                visual = HostLinkVisual.Online,
                label = YuyuStrings.t("Back online"),
            )
        }
        slowNotice != null -> {
            return SessionTitleSubtitle.LinkNotice(
                visual = HostLinkVisual.Reconnecting,
                label = slowNotice,
            )
        }
    }

    // Tier 2: sub-agent / sub-session attribution
    if (!parentId.isNullOrBlank()) {
        val cleanParent = parentTitle?.takeIf { it.isNotBlank() }
        val label = when {
            isSubagent && cleanParent != null -> YuyuStrings.tf("Sub-agent of %@", cleanParent)
            isSubagent -> YuyuStrings.t("Sub-agent")
            cleanParent != null -> YuyuStrings.tf("Sub-session of %@", cleanParent)
            else -> YuyuStrings.t("Sub-session")
        }
        return SessionTitleSubtitle.SubSession(label = label, isSubagent = isSubagent)
    }

    // Tier 3: Git branch + PR badge
    val cleanBranch = branch?.takeIf { it.isNotBlank() }
    if (cleanBranch != null || pr != null) {
        return SessionTitleSubtitle.GitContext(
            branch = cleanBranch,
            pr = pr,
            openOn = openOn,
        )
    }

    // Tier 4: Project icon + project name + host name + viewer count
    return SessionTitleSubtitle.ProjectAndHost(
        projectIcon = projectIcon,
        projectName = projectName?.takeIf { it.isNotBlank() },
        hostName = hostName?.takeIf { it.isNotBlank() },
        openOn = openOn,
        isRepository = isRepository,
        isScratch = isScratch,
    )
}

/** GitHub pull request visual mapping matching iOS `PullRequestLook`. */
internal fun pullRequestLook(state: PullRequest.State?, colors: YuyuColors): Pair<YuyuIcon, Color> =
    when (state) {
        PullRequest.State.OPEN -> YuyuIcon.Pr to colors.ghOpen
        PullRequest.State.MERGED -> YuyuIcon.Merge to colors.ghMerged
        PullRequest.State.CLOSED -> YuyuIcon.PrClosed to colors.ghClosed
        PullRequest.State.DRAFT -> YuyuIcon.PrDraft to colors.ghDraft
        PullRequest.State.OTHER, null -> YuyuIcon.Pr to colors.ink3
    }

/**
 * Symmetric session navigation bar (1:1 parity with iOS `SessionBar.swift`):
 * - Fixed `48dp` leading and trailing slots keep the centered title completely stationary
 *   regardless of whether the back button shows a waiting-elsewhere badge.
 * - Fox-orange waiting count badge (`99+` cap with `2dp` `colors.app` cutout ring) sits on the
 *   top-trailing corner of the circular Back button.
 * - Centered dual-line [SessionTitleLabel] with circular chevron-down pill (hidden for subagents)
 *   and stable 4-tier subtitle fallback.
 */
@Composable
internal fun SessionTopBar(
    app: AppModel,
    currentHostId: String,
    currentSessionId: String,
    title: String,
    subtitle: SessionTitleSubtitle,
    isSubSession: Boolean,
    onBack: () -> Unit,
    onTitleClick: () -> Unit,
    onPanelsClick: () -> Unit,
    workflowSwitch: (@Composable () -> Unit)? = null,
    swarmChip: (@Composable () -> Unit)? = null,
) {
    SessionTopBarFrame(
        workflowSwitch = workflowSwitch,
        title = title,
        subtitle = subtitle,
        isSubSession = isSubSession,
        backButton = {
            SessionWaitingElsewhereBackButton(
                app = app,
                currentHostId = currentHostId,
                currentSessionId = currentSessionId,
                onClick = onBack,
            )
        },
        onTitleClick = onTitleClick,
        onPanelsClick = onPanelsClick,
        swarmChip = swarmChip,
    )
}

@Composable
internal fun SessionTopBar(
    title: String,
    subtitle: SessionTitleSubtitle,
    isSubSession: Boolean,
    otherWaitingCount: Int,
    onBack: () -> Unit,
    onTitleClick: () -> Unit,
    onPanelsClick: () -> Unit,
    swarmChip: (@Composable () -> Unit)? = null,
) {
    SessionTopBarFrame(
        title = title,
        subtitle = subtitle,
        isSubSession = isSubSession,
        backButton = {
            SessionBackButton(
                otherWaitingCount = otherWaitingCount,
                onClick = onBack,
            )
        },
        onTitleClick = onTitleClick,
        onPanelsClick = onPanelsClick,
        swarmChip = swarmChip,
    )
}

@Composable
private fun SessionTopBarFrame(
    title: String,
    subtitle: SessionTitleSubtitle,
    isSubSession: Boolean,
    backButton: @Composable () -> Unit,
    onTitleClick: () -> Unit,
    onPanelsClick: () -> Unit,
    workflowSwitch: (@Composable () -> Unit)? = null,
    swarmChip: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val tabletSidebarToggle = LocalTabletSidebarToggle.current
    val tabletSidebarOpen = LocalTabletSidebarOpen.current
    val tabletSidebarDocked = LocalTabletSidebarDocked.current
    val tabletDetailHasBack = LocalTabletDetailHasBack.current
    val tabletWorkbench = LocalTabletWorkbenchState.current
    val workbenchOpen = tabletWorkbench?.isOpen == true
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        val inlineSwarmChip = swarmChip != null && maxWidth >= 600.dp
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // Leading slot: tablet sidebar toggle (paired with Back when sidebar is not docked or nested),
                // or phone circular Back button with waiting-elsewhere badge.
                if (tabletSidebarToggle != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        TabletSidebarToggleButton(
                            isOpen = tabletSidebarOpen,
                            onClick = tabletSidebarToggle,
                        )
                        if (!tabletSidebarDocked || tabletDetailHasBack) {
                            backButton()
                        }
                    }
                } else {
                    backButton()
                }

                // Centered stable dual-line title label, or the switch to the workflow it started
                if (workflowSwitch != null) Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    workflowSwitch()
                } else SessionTitleLabel(
                    title = title,
                    subtitle = subtitle,
                    showChevron = !isSubSession,
                    onClick = onTitleClick,
                    modifier = Modifier.weight(1f),
                )

                if (inlineSwarmChip) {
                    swarmChip?.invoke()
                }

                // Symmetric trailing slot: Workbench panel button (highlighted when tablet Column 3 is open)
                YuyuGlassIconButton(
                    icon = YuyuIcon.Panel,
                    contentDescription = if (workbenchOpen) YuyuStrings.t("Close Workbench") else YuyuStrings.t("Workbench"),
                    onClick = onPanelsClick,
                    visualSize = 42.dp,
                    tint = if (workbenchOpen) colors.control else colors.ink,
                    hazeState = null,
                )
            }
            if (swarmChip != null && !inlineSwarmChip) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 12.dp, end = 12.dp, bottom = 7.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    swarmChip()
                }
            }
            HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
        }
    }
}

/**
 * 独立订阅所有主机待审批计数切片的会话返回按钮：
 * 将跨主机监听完全隔离在 48dp 返回按钮内，其他电脑流式输出不再引起整个 SessionScreen 重组。
 */
@Composable
internal fun SessionWaitingElsewhereBackButton(
    app: AppModel,
    currentHostId: String,
    currentSessionId: String,
    onClick: () -> Unit,
    badgeCutoutColor: Color = Palette.colors.app,
) {
    val hosts by app.state.collectSliceAsState { it.hosts }
    var otherWaitingCount = 0
    for (h in hosts) {
        val count by h.state.collectSliceAsState(currentHostId, currentSessionId) { st ->
            computeHostOtherWaitingCount(
                hostState = st,
                excludedHostId = currentHostId,
                excludedSessionId = currentSessionId,
            )
        }
        otherWaitingCount += count
    }
    SessionBackButton(
        otherWaitingCount = otherWaitingCount,
        onClick = onClick,
        badgeCutoutColor = badgeCutoutColor,
    )
}

@Composable
internal fun SessionBackButton(
    otherWaitingCount: Int,
    onClick: () -> Unit,
    badgeCutoutColor: Color = Palette.colors.app,
) {
    val a11yLabel = if (otherWaitingCount > 0) {
        YuyuStrings.tf("Back, %lld waiting elsewhere", otherWaitingCount)
    } else {
        YuyuStrings.t("Back")
    }
    YuyuGlassIconButton(
        icon = YuyuIcon.Back,
        contentDescription = a11yLabel,
        onClick = onClick,
        visualSize = 42.dp,
        badgeCount = otherWaitingCount,
        badgeCutoutColor = badgeCutoutColor,
        hazeState = null,
    )
}

@Composable
private fun SessionTitleLabel(
    title: String,
    subtitle: SessionTitleSubtitle,
    showChevron: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        // Line 1: title + circular chevron-down pill
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
        ) {
            Text(
                text = title,
                style = YuyuType.navTitle.copy(fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (showChevron) {
                Box(
                    modifier = Modifier
                        .size(16.dp)
                        .clip(CircleShape)
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 10.dp, tint = colors.ink3)
                }
            }
        }

        // Line 2: stable 4-tier fallback subtitle
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
        ) {
            when (subtitle) {
                is SessionTitleSubtitle.LinkNotice -> {
                    Text(
                        text = subtitle.label,
                        style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                        color = when (subtitle.visual) {
                            HostLinkVisual.Online -> colors.ok
                            HostLinkVisual.Reconnecting -> colors.warning
                            HostLinkVisual.Connecting -> colors.control
                            else -> colors.ink3
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                is SessionTitleSubtitle.SubSession -> {
                    YuyuIconView(
                        icon = if (subtitle.isSubagent) YuyuIcon.Subagent else YuyuIcon.Subsession,
                        size = 11.dp,
                        tint = colors.ink3,
                    )
                    Text(
                        text = subtitle.label,
                        style = YuyuType.tag.copy(fontSize = 11.5.sp),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                is SessionTitleSubtitle.GitContext -> {
                    if (subtitle.branch != null) {
                        YuyuIconView(icon = YuyuIcon.Branch, size = 11.dp, tint = colors.ink3)
                        Text(
                            text = subtitle.branch,
                            style = YuyuType.tag.copy(fontSize = 11.5.sp),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                    subtitle.pr?.let { pr ->
                        val (prIcon, prColor) = pullRequestLook(PullRequest.State.fromRaw(pr.state), colors)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            YuyuIconView(icon = prIcon, size = 11.dp, tint = prColor)
                            Text(
                                text = "#${pr.number}",
                                style = YuyuType.tag.copy(
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    fontFeatureSettings = "tnum",
                                ),
                                color = prColor,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                    if (subtitle.openOn > 1) {
                        if (subtitle.branch != null || subtitle.pr != null) {
                            Text(
                                text = "\u00B7",
                                style = YuyuType.tag.copy(fontSize = 11.5.sp),
                                color = colors.ink3.copy(alpha = 0.55f),
                            )
                        }
                        OpenOnCountTag(count = subtitle.openOn)
                    }
                }

                is SessionTitleSubtitle.ProjectAndHost -> {
                    if (subtitle.isScratch) {
                        DashedFolderMark(size = 13.dp, color = colors.ink3)
                    } else if (subtitle.projectName != null) {
                        ProjectIconMark(
                            icon = subtitle.projectIcon,
                            size = 13.dp,
                            iconDefaultTint = colors.ink3,
                            isRepository = subtitle.isRepository,
                        )
                    }
                    val joined = listOfNotNull(subtitle.projectName, subtitle.hostName).joinToString(" · ")
                    if (joined.isNotEmpty()) {
                        Text(
                            text = joined,
                            style = YuyuType.tag.copy(fontSize = 11.5.sp),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                    if (subtitle.openOn > 1) {
                        if (joined.isNotEmpty()) {
                            Text(
                                text = "\u00B7",
                                style = YuyuType.tag.copy(fontSize = 11.5.sp),
                                color = colors.ink3.copy(alpha = 0.55f),
                            )
                        }
                        OpenOnCountTag(count = subtitle.openOn)
                    }
                }
            }
        }
    }
}

@Composable
private fun OpenOnCountTag(count: Int) {
    val colors = Palette.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Eye, size = 13.dp, tint = colors.ink3)
        Text(
            text = count.toString(),
            style = YuyuType.tag.copy(fontSize = 11.5.sp, fontFeatureSettings = "tnum"),
            color = colors.ink3,
            maxLines = 1,
            softWrap = false,
        )
    }
}
