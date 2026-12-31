package com.anzhiyu.yuyucode.android.ui.workbench

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.ui.board.rememberBoardWork
import com.anzhiyu.yuyucode.android.ui.board.statusLabel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.ContextPie
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.turnsText
import com.anzhiyu.yuyucode.android.ui.live.TurnDots
import com.anzhiyu.yuyucode.android.ui.plugins.AddPanelSheetContent
import com.anzhiyu.yuyucode.android.ui.plugins.OpenedPluginPanels
import com.anzhiyu.yuyucode.android.ui.plugins.PluginPanelMark
import com.anzhiyu.yuyucode.android.ui.swarm.rememberSwarmContext
import com.anzhiyu.yuyucode.kit.client.installedPanelPlugins
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.PluginPanelEntry
import com.anzhiyu.yuyucode.kit.model.PluginPanelId
import com.anzhiyu.yuyucode.kit.model.SwarmStatus
import com.anzhiyu.yuyucode.kit.model.collectPluginPanels
import java.util.Locale

// ============================================================================
// 13-Tile Session Workbench Sheet (D1 / `g6-workbench` & `g6-live/swarm-wb.html`)
// (1:1 parity with iOS PR #222 SessionPanel.swift)
// ============================================================================

/** Every Workbench panel destination exported for Integration & Tablet 3rd-column routing. */
sealed class WorkbenchPanel {
    data object Swarm : WorkbenchPanel()
    data object Files : WorkbenchPanel()
    data object Changes : WorkbenchPanel()
    data object Terminal : WorkbenchPanel()
    data object Browser : WorkbenchPanel()
    data object Devices : WorkbenchPanel()
    data object Computer : WorkbenchPanel()
    data object Board : WorkbenchPanel()
    data object SubSessions : WorkbenchPanel()
    data object Requests : WorkbenchPanel()
    data object Artifacts : WorkbenchPanel()
    data class PluginPanel(val panelId: PluginPanelId) : WorkbenchPanel()
}

/**
 * Maps a built-in [WorkbenchPanel] tile selection onto its canonical [SessionPanelKind],
 * returning `null` for declarative [WorkbenchPanel.PluginPanel] destinations.
 */
fun WorkbenchPanel.toSessionPanelKind(): SessionPanelKind? = when (this) {
    WorkbenchPanel.Swarm -> SessionPanelKind.Swarm
    WorkbenchPanel.Files -> SessionPanelKind.Files
    WorkbenchPanel.Changes -> SessionPanelKind.Changes
    WorkbenchPanel.Terminal -> SessionPanelKind.Terminal
    WorkbenchPanel.Browser -> SessionPanelKind.Browser
    WorkbenchPanel.Devices -> SessionPanelKind.Devices
    WorkbenchPanel.Computer -> SessionPanelKind.Computer
    WorkbenchPanel.Board -> SessionPanelKind.Board
    WorkbenchPanel.SubSessions -> SessionPanelKind.SubSessions
    WorkbenchPanel.Requests -> SessionPanelKind.Requests
    WorkbenchPanel.Artifacts -> SessionPanelKind.Artifacts
    is WorkbenchPanel.PluginPanel -> null
}

/** Bottom-list session utility actions shown below the Workbench tile grid. */
enum class WorkbenchSessionAction {
    SideChat,
    Outline,
    FindInSession,
    SessionInfo,
}

/** Optional live summary counts rendered beneath each Workbench tile (auto-computed when omitted). */
data class WorkbenchLiveSummary(
    /** Null while it is not known. */
    val changedFilesCount: Int? = null,
    val terminalRunningLabel: String? = null,
    val browserTabCount: Int = 0,
    val browserAgentUsing: Boolean = false,
    val openDeviceCount: Int = 0,
    val deviceAgentUsing: Boolean = false,
    val computerActiveApp: String? = null,
    val boardRunningCount: Int = 0,
    val boardUnnamed: Boolean = false,
    val subSessionCount: Int = 0,
    val requestCount: Int = 0,
    val artifactCount: Int = 0,
    val turnCount: Int = 0,
    val contextFraction: Float = 0f,
)

private sealed class WorkbenchGridTile {
    data class BuiltIn(
        val panel: WorkbenchPanel,
        val icon: YuyuIcon,
        val label: String,
        val subtitle: String,
        val dimmed: Boolean = false,
        val accentTint: Boolean = false,
        val liveAgent: Boolean = false,
        val monoSubtitle: Boolean = false,
    ) : WorkbenchGridTile()

    data class Plugin(
        val entry: PluginPanelEntry,
        val title: String,
        val subtitle: String,
    ) : WorkbenchGridTile()

    data object AddPanel : WorkbenchGridTile()
}

/**
 * 13-Tile Session Workbench sheet (3-column grid + bottom list of session actions):
 * - Exact hi-fi / iOS tile order: conditional `Swarm`, `Files`, `Changes`, `Terminal`,
 *   `Browser | Devices | Computer`, `Board`, `Sub-sessions`, `Requests`, `Artifacts`,
 *   opened plugin tiles showing each plugin's own mark, and dashed `Add a panel` tile.
 * - Zero label truncation in both EN and ZH (2-line wrapped centered labels with comfortable padding).
 * - Bottom list card: `Side chat`, `Outline`, `Find in session`, `Session info` (with [ContextPie]).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionWorkbenchSheet(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef?,
    title: String,
    summary: WorkbenchLiveSummary? = null,
    onSelectPanel: (WorkbenchPanel) -> Unit,
    onSelectAction: (WorkbenchSessionAction) -> Unit,
    onOpenMarketplace: () -> Unit = {},
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        SessionWorkbenchContent(
            app = app,
            host = host,
            sessionRef = sessionRef,
            title = title,
            summary = summary,
            showHeader = true,
            onSelectPanel = { panel ->
                onDismiss()
                onSelectPanel(panel)
            },
            onSelectAction = { act ->
                onDismiss()
                onSelectAction(act)
            },
            onOpenMarketplace = {
                onDismiss()
                onOpenMarketplace()
            },
            onClose = onDismiss,
        )
    }
}

/**
 * Reusable Workbench grid + bottom actions body shared between [SessionWorkbenchSheet]
 * (phone bottom sheet) and [SessionWorkbenchPane] (tablet 3rd column).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionWorkbenchContent(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef?,
    title: String,
    summary: WorkbenchLiveSummary? = null,
    showHeader: Boolean = true,
    onSelectPanel: (WorkbenchPanel) -> Unit,
    onSelectAction: (WorkbenchSessionAction) -> Unit,
    onOpenMarketplace: () -> Unit = {},
    onClose: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val locale = remember(langVersion) { YuyuStrings.activeLocale().toLanguageTag() }
    val hostUi by host.state.collectAsState()

    val sessionModel = remember(host.id, sessionRef?.sessionId) { sessionRef?.let { host.sessionModel(it.sessionId) } }
    val sessionUi = sessionModel?.state?.collectAsState()?.value
    val swarmCtx = sessionRef?.let { rememberSwarmContext(app = app, host = host, sessionId = it.sessionId) }

    var plugins by remember(host.id) { mutableStateOf<List<InstalledYuyuPlugin>>(emptyList()) }
    var openedPanelIds by remember(host.id) { mutableStateOf(OpenedPluginPanels.load(context, host.id)) }
    var showAddPanelSheet by remember { mutableStateOf(false) }

    LaunchedEffect(host.id) {
        plugins = runCatching { host.client.installedPanelPlugins() }.getOrDefault(emptyList())
    }

    val allPluginPanels = remember(plugins) { collectPluginPanels(plugins) }
    val openedPlugins = remember(allPluginPanels, openedPanelIds) {
        val byId = allPluginPanels.associateBy { it.panelId }
        openedPanelIds.mapNotNull { byId[it] }
    }

    val folder = sessionRef?.let { host.sessionSummary(it.sessionId)?.folder }
        ?: sessionUi?.sessionView?.projectPath
    val changedFiles = folder?.takeIf { summary == null && it.isNotBlank() }
        ?.let { rememberChangedFilesCount(host = host, projectPath = it) }

    // Derive live summary from host & session models when caller omits explicit WorkbenchLiveSummary
    val board = if (sessionRef != null && sessionUi != null) {
        rememberBoardWork(sessionRef, host, hostUi, sessionUi)
    } else null
    val effectiveSummary = remember(summary, hostUi, sessionUi, sessionRef, changedFiles, board) {
        if (summary != null) {
            summary
        } else {
            val sid = sessionRef?.sessionId
            val browserTabs = sid?.let { hostUi.browserTabsBySession[it] }.orEmpty()
            val computer = sessionUi?.thread?.session?.computer
            val subs = if (sid != null) hostUi.sessions.count { it.parentId == sid } else 0
            val usage = sessionUi?.thread?.session?.usage
            val ctxFrac = if (usage != null && usage.size > 0) {
                (usage.used.toFloat() / usage.size.toFloat()).coerceIn(0f, 1f)
            } else {
                0f
            }
            val turns = sessionUi?.thread?.entries?.count { it is com.anzhiyu.yuyucode.kit.model.ThreadEntry.User } ?: 0
            WorkbenchLiveSummary(
                changedFilesCount = changedFiles,
                browserTabCount = browserTabs.size,
                browserAgentUsing = browserTabs.any { it.control?.rawValue == "agent" },
                computerActiveApp = computer?.app,
                boardRunningCount = board?.runningCount ?: 0,
                boardUnnamed = board?.live == true && board.unnamed,
                subSessionCount = subs,
                turnCount = turns,
                contextFraction = ctxFrac,
            )
        }
    }

    val hasProject = remember(sessionRef, hostUi) {
        val folder = sessionRef?.let { host.sessionSummary(it.sessionId)?.folder }
        !folder.isNullOrBlank() || hostUi.projects.isNotEmpty()
    }

    val boardNotice = board?.takeIf { it.hasWork && !it.live }?.statusLabel()
    val tiles = remember(swarmCtx, effectiveSummary, openedPlugins, locale, hasProject, sessionRef, boardNotice) {
        buildList<WorkbenchGridTile> {
            // 1. Conditional Swarm tile (at slot 0 when active/present)
            if (swarmCtx != null && swarmCtx.hasSwarm) {
                val activity = swarmCtx.activity
                val working = activity.workingCount
                val needsYou = activity.needsYouCount
                val needsText = YuyuStrings.tf("%d need you (swarm)", needsYou)
                val subtitle = when {
                    working > 0 && needsYou > 0 ->
                        "${YuyuStrings.tf("%d working", working)} · $needsText"
                    working > 0 -> YuyuStrings.tf("%d working", working)
                    needsYou > 0 -> needsText
                    else -> YuyuStrings.t("Done")
                }
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Swarm,
                        icon = YuyuIcon.Share,
                        label = YuyuStrings.t("Swarm"),
                        subtitle = subtitle,
                        accentTint = true,
                        liveAgent = working > 0 || needsYou > 0,
                    ),
                )
            }

            // 2-3. Files & Changes (always available when project exists, even without a session!)
            add(
                WorkbenchGridTile.BuiltIn(
                    panel = WorkbenchPanel.Files,
                    icon = YuyuIcon.Folder,
                    label = YuyuStrings.t("Files"),
                    subtitle = effectiveSummary.changedFilesCount?.takeIf { it > 0 }
                        ?.let { YuyuStrings.tf("%lld changed", it) }
                        ?: YuyuStrings.t("Browse"),
                    dimmed = !hasProject,
                ),
            )
            add(
                WorkbenchGridTile.BuiltIn(
                    panel = WorkbenchPanel.Changes,
                    icon = YuyuIcon.GitCompare,
                    label = YuyuStrings.t("Changes"),
                    subtitle = changesTileText(effectiveSummary.changedFilesCount),
                    dimmed = !hasProject,
                ),
            )

            // 4. Terminal
            if (sessionRef != null) {
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Terminal,
                        icon = YuyuIcon.Terminal,
                        label = YuyuStrings.t("Terminal"),
                        subtitle = effectiveSummary.terminalRunningLabel ?: YuyuStrings.t("Shell"),
                        monoSubtitle = effectiveSummary.terminalRunningLabel != null,
                    ),
                )

                // 5-7. Live trio: Browser | Devices | Computer (exact hi-fi & iOS PR #222 row)
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Browser,
                        icon = YuyuIcon.Browser,
                        label = YuyuStrings.t("Browser"),
                        subtitle = if (effectiveSummary.browserTabCount > 0) {
                            YuyuStrings.tf("%lld open", effectiveSummary.browserTabCount)
                        } else {
                            YuyuStrings.t("No page")
                        },
                        dimmed = effectiveSummary.browserTabCount == 0,
                        liveAgent = effectiveSummary.browserAgentUsing,
                    ),
                )
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Devices,
                        icon = YuyuIcon.Phone,
                        label = YuyuStrings.t("Devices"),
                        subtitle = if (effectiveSummary.openDeviceCount > 0) {
                            YuyuStrings.tf("%lld open", effectiveSummary.openDeviceCount)
                        } else {
                            YuyuStrings.t("None open")
                        },
                        dimmed = effectiveSummary.openDeviceCount == 0,
                        liveAgent = effectiveSummary.deviceAgentUsing,
                    ),
                )
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Computer,
                        icon = YuyuIcon.Cursor,
                        label = YuyuStrings.t("Computer"),
                        subtitle = effectiveSummary.computerActiveApp ?: YuyuStrings.t("Not in use"),
                        dimmed = effectiveSummary.computerActiveApp == null,
                        liveAgent = effectiveSummary.computerActiveApp != null,
                    ),
                )

                // 8-11. Board, Sub-sessions, Requests, Artifacts
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Board,
                        icon = YuyuIcon.TaskDaily,
                        label = YuyuStrings.t("Board"),
                        subtitle = when {
                            boardNotice != null -> boardNotice
                            effectiveSummary.boardUnnamed -> YuyuStrings.t("running")
                            effectiveSummary.boardRunningCount > 0 -> YuyuStrings.tf("%lld running", effectiveSummary.boardRunningCount)
                            else -> YuyuStrings.t("Tasks")
                        },
                        dimmed = effectiveSummary.boardRunningCount == 0 && !effectiveSummary.boardUnnamed,
                    ),
                )
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.SubSessions,
                        icon = YuyuIcon.Subsession,
                        label = YuyuStrings.t("Sub-sessions"),
                        subtitle = if (effectiveSummary.subSessionCount > 0) {
                            YuyuStrings.tf("%lld active", effectiveSummary.subSessionCount)
                        } else {
                            YuyuStrings.t("None (value)")
                        },
                        dimmed = effectiveSummary.subSessionCount == 0,
                    ),
                )
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Requests,
                        icon = YuyuIcon.Activity,
                        label = YuyuStrings.t("Requests"),
                        subtitle = if (effectiveSummary.requestCount > 0) {
                            effectiveSummary.requestCount.toString()
                        } else {
                            YuyuStrings.t("Inspect")
                        },
                    ),
                )
                add(
                    WorkbenchGridTile.BuiltIn(
                        panel = WorkbenchPanel.Artifacts,
                        icon = YuyuIcon.Artifacts,
                        label = YuyuStrings.t("Artifacts"),
                        subtitle = if (effectiveSummary.artifactCount > 0) {
                            effectiveSummary.artifactCount.toString()
                        } else {
                            YuyuStrings.t("None (value)")
                        },
                        dimmed = effectiveSummary.artifactCount == 0,
                    ),
                )

                // Opened plugin tiles (each renders its own mark via PluginPanelMark)
                openedPlugins.forEach { entry ->
                    add(
                        WorkbenchGridTile.Plugin(
                            entry = entry,
                            title = entry.displayTitle(locale),
                            subtitle = if (entry.needsSetup) {
                                YuyuStrings.t("Needs setup")
                            } else {
                                entry.plugin.status?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Plugin")
                            },
                        ),
                    )
                }

                // Final dashed "Add a panel" tile
                add(WorkbenchGridTile.AddPanel)
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (showHeader) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(text = YuyuStrings.t("Workbench"), style = YuyuType.navTitle, color = colors.ink)
                    if (title.isNotBlank()) {
                        Text(
                            text = title,
                            style = YuyuType.facts,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (onClose != null) {
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(colors.subtle)
                            .clickable(onClick = onClose),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Close, size = 15.dp, tint = colors.ink2)
                    }
                }
            }
        }

        // 3-column Workbench tile grid (zero truncation in EN & ZH)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            tiles.chunked(3).forEach { rowTiles ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    rowTiles.forEach { tile ->
                        when (tile) {
                            is WorkbenchGridTile.BuiltIn -> WorkbenchBuiltInTile(
                                tile = tile,
                                onClick = { onSelectPanel(tile.panel) },
                                modifier = Modifier.weight(1f),
                            )
                            is WorkbenchGridTile.Plugin -> WorkbenchPluginTile(
                                tile = tile,
                                locale = locale,
                                onClick = { onSelectPanel(WorkbenchPanel.PluginPanel(tile.entry.panelId)) },
                                modifier = Modifier.weight(1f),
                            )
                            WorkbenchGridTile.AddPanel -> WorkbenchAddPanelTile(
                                onClick = { showAddPanelSheet = true },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                    repeat(3 - rowTiles.size) {
                        Spacer(Modifier.weight(1f))
                    }
                }
            }
        }

        // Bottom grouped session actions list (`.wbl`)
        if (sessionRef != null) {
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                WorkbenchActionRow(
                    icon = YuyuIcon.SideChat,
                    label = YuyuStrings.t("Side chat"),
                    onClick = { onSelectAction(WorkbenchSessionAction.SideChat) },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                WorkbenchActionRow(
                    icon = YuyuIcon.Outline,
                    label = YuyuStrings.t("Outline"),
                    value = if (effectiveSummary.turnCount > 0) {
                        turnsText(effectiveSummary.turnCount)
                    } else {
                        null
                    },
                    onClick = { onSelectAction(WorkbenchSessionAction.Outline) },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                WorkbenchActionRow(
                    icon = YuyuIcon.Search,
                    label = YuyuStrings.t("Find in session"),
                    onClick = { onSelectAction(WorkbenchSessionAction.FindInSession) },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onSelectAction(WorkbenchSessionAction.SessionInfo) }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Info, size = 19.dp, tint = colors.iconInk)
                    Text(
                        text = YuyuStrings.t("Session info"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                        modifier = Modifier.weight(1f),
                    )
                    if (effectiveSummary.contextFraction > 0f) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            ContextPie(fraction = effectiveSummary.contextFraction, size = 14.dp)
                            Text(
                                text = "${(effectiveSummary.contextFraction * 100f).toInt()}%",
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                }
            }
        }

        Spacer(Modifier.height(10.dp))
    }

    if (showAddPanelSheet) {
        ModalBottomSheet(
            onDismissRequest = { showAddPanelSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.desk,
        ) {
            AddPanelSheetContent(
                plugins = plugins,
                openedPanelIds = openedPanelIds.toSet(),
                onSelectPanel = { entry ->
                    openedPanelIds = OpenedPluginPanels.add(context, host.id, entry.panelId)
                    showAddPanelSheet = false
                    onSelectPanel(WorkbenchPanel.PluginPanel(entry.panelId))
                },
                onOpenMarketplace = {
                    showAddPanelSheet = false
                    onOpenMarketplace()
                },
            )
        }
    }
}

@Composable
private fun WorkbenchBuiltInTile(
    tile: WorkbenchGridTile.BuiltIn,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(15.dp)
    val bg = when {
        tile.accentTint -> colors.primaryBg
        tile.dimmed -> colors.card.copy(alpha = 0.72f)
        else -> colors.card
    }
    val borderColor = when {
        tile.liveAgent -> colors.paneAgent.copy(alpha = 0.45f)
        tile.accentTint -> colors.control.copy(alpha = 0.30f)
        else -> colors.lineSubtle
    }

    Column(
        modifier = modifier
            .height(92.dp)
            .clip(shape)
            .background(bg)
            .border(0.75.dp, borderColor, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box(modifier = Modifier.size(26.dp), contentAlignment = Alignment.Center) {
            if (tile.liveAgent) {
                TurnDots(size = 15.dp, color = colors.paneAgent, animated = true)
            } else {
                YuyuIconView(
                    icon = tile.icon,
                    size = 20.dp,
                    tint = when {
                        tile.accentTint -> colors.primaryInk
                        tile.dimmed -> colors.ink3
                        else -> colors.ink
                    },
                )
            }
        }
        Spacer(Modifier.height(5.dp))
        Text(
            text = tile.label,
            style = YuyuType.tag.copy(
                fontSize = 12.5.sp,
                lineHeight = 14.5.sp,
                fontWeight = FontWeight.SemiBold,
            ),
            color = if (tile.dimmed) colors.ink2 else colors.ink,
            textAlign = TextAlign.Center,
            maxLines = 2,
            softWrap = true,
            overflow = TextOverflow.Clip,
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = tile.subtitle,
            fontFamily = if (tile.monoSubtitle) YuyuMonoFont else null,
            style = YuyuType.tag.copy(fontSize = 10.5.sp, lineHeight = 13.sp),
            color = if (tile.accentTint) colors.primaryInk else colors.ink3,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun WorkbenchPluginTile(
    tile: WorkbenchGridTile.Plugin,
    locale: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(15.dp)
    Column(
        modifier = modifier
            .height(92.dp)
            .clip(shape)
            .background(colors.card)
            .border(0.75.dp, colors.lineSubtle, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        PluginPanelMark(
            plugin = tile.entry.plugin,
            locale = locale,
            size = 24.dp,
            cornerRadius = 7.dp,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = tile.title,
            style = YuyuType.tag.copy(
                fontSize = 12.5.sp,
                lineHeight = 14.5.sp,
                fontWeight = FontWeight.SemiBold,
            ),
            color = colors.ink,
            textAlign = TextAlign.Center,
            maxLines = 2,
            softWrap = true,
            overflow = TextOverflow.Clip,
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = tile.subtitle,
            style = YuyuType.tag.copy(fontSize = 10.5.sp, lineHeight = 13.sp),
            color = if (tile.entry.needsSetup) colors.warning else colors.ink3,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun WorkbenchAddPanelTile(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(15.dp)
    val dashColor = colors.lineStrong
    Column(
        modifier = modifier
            .height(92.dp)
            .clip(shape)
            .background(colors.card.copy(alpha = 0.45f))
            .drawBehind {
                drawRoundRect(
                    color = dashColor,
                    cornerRadius = CornerRadius(15.dp.toPx()),
                    style = Stroke(
                        width = 1.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f)),
                    ),
                )
            }
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        YuyuIconView(icon = YuyuIcon.Plus, size = 20.dp, tint = colors.ink2)
        Spacer(Modifier.height(5.dp))
        Text(
            text = YuyuStrings.t("Add a panel"),
            style = YuyuType.tag.copy(
                fontSize = 12.5.sp,
                lineHeight = 14.5.sp,
                fontWeight = FontWeight.SemiBold,
            ),
            color = colors.ink2,
            textAlign = TextAlign.Center,
            maxLines = 2,
            softWrap = true,
            overflow = TextOverflow.Clip,
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = YuyuStrings.t("From plugins"),
            style = YuyuType.tag.copy(fontSize = 10.5.sp, lineHeight = 13.sp),
            color = colors.ink3,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun WorkbenchActionRow(
    icon: YuyuIcon,
    label: String,
    value: String? = null,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(icon = icon, size = 19.dp, tint = colors.iconInk)
        Text(
            text = label,
            style = YuyuType.rowTitle,
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
        if (!value.isNullOrBlank()) {
            Text(text = value, style = YuyuType.tag, color = colors.ink3)
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
    }
}
