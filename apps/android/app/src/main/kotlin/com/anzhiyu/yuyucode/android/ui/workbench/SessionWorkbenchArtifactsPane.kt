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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.main.RegisterTabletWorkbenchHeader
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// ============================================================================
// Workbench Artifacts Pane with "This session" / "In this project" Filter Chips
// (1:1 parity with hi-fi `g6-workbench/artifacts.html` & iOS PR #222)
// ============================================================================

private enum class WorkbenchArtifactScope {
    ThisSession,
    InProject,
}

/**
 * Session-scoped Workbench Artifacts pane:
 * - Filter chips: `This session (N)` / `In this project (N)`, defaulting to **`In this project`**
 * - 2-column grid of artifact cards marking session-owned artifacts with a `This session` pill tag
 * - Tapping any card opens `AppRoute.ArtifactViewer(host.id, artifact.id)`.
 */
@Composable
fun SessionWorkbenchArtifactsPane(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef,
    projectPath: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    embedded: Boolean = false,
) {
    val colors = Palette.colors
    var scopeFilter by remember(sessionRef) { mutableStateOf(WorkbenchArtifactScope.InProject) }
    var allArtifacts by remember(host.id, projectPath) { mutableStateOf<List<ArtifactSummary>>(emptyList()) }
    var loading by remember(host.id, projectPath) { mutableStateOf(true) }
    var errorText by remember(host.id, projectPath) { mutableStateOf<String?>(null) }

    LaunchedEffect(host.id, projectPath) {
        loading = true
        errorText = null
        runCatching { host.client.artifacts(deleted = false) }
            .onSuccess { list ->
                allArtifacts = list.sortedByDescending { it.updatedAt }
            }
            .onFailure { err ->
                errorText = err.message ?: YuyuStrings.t("Couldn't load artifacts")
            }
        loading = false
    }

    val projectArtifacts = remember(allArtifacts, projectPath) {
        if (projectPath.isBlank()) allArtifacts
        else allArtifacts.filter { !it.scratch && it.project == projectPath }
    }
    val sessionArtifacts = remember(allArtifacts, sessionRef.sessionId) {
        allArtifacts.filter { it.sessionId == sessionRef.sessionId }
    }
    val shown = remember(scopeFilter, projectArtifacts, sessionArtifacts) {
        when (scopeFilter) {
            WorkbenchArtifactScope.ThisSession -> sessionArtifacts
            WorkbenchArtifactScope.InProject -> projectArtifacts.ifEmpty { sessionArtifacts }
        }
    }
    val projectName = remember(projectPath) {
        host.state.value.projectName(projectPath).ifBlank { host.state.value.name }
    }

    RegisterTabletWorkbenchHeader(
        enabled = embedded,
        subtitle = projectName.takeIf { it.isNotBlank() },
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .navigationBarsPadding(),
    ) {
        if (!embedded) {
            SecondaryTopBar(
                title = YuyuStrings.t("Artifacts"),
                subtitle = projectName,
                onBack = onBack,
            )
        }

        // Filter chips: This session (N) | In this project (N) (defaulting to In this project)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArtifactScopeChip(
                label = YuyuStrings.t("This session"),
                count = sessionArtifacts.size,
                selected = scopeFilter == WorkbenchArtifactScope.ThisSession,
                onClick = { scopeFilter = WorkbenchArtifactScope.ThisSession },
            )
            ArtifactScopeChip(
                label = YuyuStrings.t("In this project"),
                count = projectArtifacts.size,
                selected = scopeFilter == WorkbenchArtifactScope.InProject,
                onClick = { scopeFilter = WorkbenchArtifactScope.InProject },
            )
        }

        when {
            loading -> {
                Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                }
            }
            errorText != null -> {
                Box(modifier = Modifier.weight(1f).fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                    Text(text = errorText.orEmpty(), style = YuyuType.body, color = colors.dangerStrong)
                }
            }
            shown.isEmpty() -> {
                Box(modifier = Modifier.weight(1f).fillMaxWidth().padding(28.dp), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        YuyuIconView(icon = YuyuIcon.Artifacts, size = 32.dp, tint = colors.faint)
                        Text(
                            text = if (scopeFilter == WorkbenchArtifactScope.ThisSession) {
                                YuyuStrings.t("No artifacts in this session yet")
                            } else {
                                YuyuStrings.t("No artifacts in this project yet")
                            },
                            style = YuyuType.rowTitle,
                            color = colors.ink2,
                        )
                    }
                }
            }
            else -> {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    shown.chunked(2).forEachIndexed { rowIdx, pair ->
                        item(key = "row_$rowIdx") {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                pair.forEach { artifact ->
                                    WorkbenchArtifactCard(
                                        artifact = artifact,
                                        isThisSession = artifact.sessionId == sessionRef.sessionId,
                                        onClick = { onNavigate(AppRoute.Artifact(host.id, artifact.id)) },
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                if (pair.size == 1) Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ArtifactScopeChip(
    label: String,
    count: Int,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .background(if (selected) colors.inkFill else colors.subtle)
            .clickable(onClick = onClick)
            .padding(horizontal = 13.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.buttonSmall.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium),
            color = if (selected) colors.onFill else colors.ink2,
        )
        Text(
            text = count.toString(),
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = if (selected) colors.onFill.copy(alpha = 0.78f) else colors.ink3,
        )
    }
}

@Composable
private fun WorkbenchArtifactCard(
    artifact: ArtifactSummary,
    isThisSession: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val (accent, tint, icon, kindLabel) = when (artifact.kind) {
        ArtifactKind.WEB -> Quadruple(
            if (colors.isDark) Color(0xFF6CC0D2) else Color(0xFF2D6E7E),
            if (colors.isDark) Color(0xFF1E3236) else Color(0xFFE6F2F4),
            YuyuIcon.Globe,
            YuyuStrings.t("Page"),
        )
        ArtifactKind.DOCUMENT -> Quadruple(
            if (colors.isDark) Color(0xFF7FA9F2) else Color(0xFF2F6BD1),
            if (colors.isDark) Color(0xFF1F2A3D) else Color(0xFFE8F0FC),
            YuyuIcon.Doc,
            YuyuStrings.t("Document"),
        )
        ArtifactKind.SLIDES -> Quadruple(
            if (colors.isDark) Color(0xFFF2A066) else Color(0xFFC65A14),
            if (colors.isDark) Color(0xFF3A271B) else Color(0xFFFCEFE5),
            YuyuIcon.Slides,
            YuyuStrings.t("Slides"),
        )
        ArtifactKind.SHEET -> Quadruple(
            if (colors.isDark) Color(0xFF4CC38A) else Color(0xFF1E7E4E),
            if (colors.isDark) Color(0xFF1A3327) else Color(0xFFE6F6EE),
            YuyuIcon.Table,
            YuyuStrings.t("Sheet"),
        )
        ArtifactKind.CANVAS -> Quadruple(
            if (colors.isDark) Color(0xFFA88BEB) else Color(0xFF7653C9),
            if (colors.isDark) Color(0xFF2B2540) else Color(0xFFF1EDFB),
            YuyuIcon.Paint,
            YuyuStrings.t("Canvas"),
        )
    }
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = modifier
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.line, shape)
            .clickable(onClick = onClick)
            .padding(11.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = artifact.title.ifBlank { kindLabel },
            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = "$kindLabel · v${artifact.version} · ${formatArtifactShortDate(artifact.updatedAt)}",
            style = YuyuType.tag,
            color = colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(82.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(tint),
        ) {
            YuyuIconView(
                icon = icon,
                size = 26.dp,
                tint = accent.copy(alpha = 0.85f),
                modifier = Modifier.align(Alignment.Center),
            )
            if (artifact.editing.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(6.dp)
                        .clip(CircleShape)
                        .background(colors.card)
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    DotMatrix(size = 8.dp, color = colors.att, animated = true)
                    Text(text = YuyuStrings.t("Writing…"), style = YuyuType.tag, color = colors.att)
                }
            } else if (isThisSession) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(6.dp)
                        .clip(CircleShape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, CircleShape)
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("This session"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.primaryInk,
                    )
                }
            }
        }
    }
}

private data class Quadruple<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

private fun formatArtifactShortDate(epochMs: Double): String {
    if (epochMs <= 0.0) return ""
    val fmt = SimpleDateFormat("MMM d", if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US)
    return fmt.format(Date(epochMs.toLong()))
}
