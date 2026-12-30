package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.kit.model.OverviewFlowSummaryLayout
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import kotlin.math.roundToInt

internal fun TaskSummary.overviewFocus(): TaskStepSummary? =
    steps.firstOrNull { it.state == StepState.NEEDS_YOU }
        ?: steps.firstOrNull { it.state == StepState.RUNNING }
        ?: steps.firstOrNull { it.state == StepState.ERROR }
        ?: steps.lastOrNull { it.state == StepState.DONE }
        ?: steps.firstOrNull()

private fun TaskStepSummary.statusText(): String = when (state) {
    StepState.DONE -> YuyuStrings.t("Done")
    StepState.RUNNING -> YuyuStrings.t("Running")
    StepState.NEEDS_YOU -> YuyuStrings.t("Needs you (Inbox)")
    StepState.ERROR -> YuyuStrings.t("Stopped")
    StepState.WAITING -> YuyuStrings.t("Waiting")
    StepState.NOT_REACHED -> YuyuStrings.t("Not started yet")
    StepState.UNKNOWN -> YuyuStrings.t("Progress unknown")
}

internal data class OverviewStepStyle(val fill: Color, val border: Color, val weight: FontWeight)

internal fun YuyuColors.overviewStepStyle(state: StepState, selected: Boolean = false): OverviewStepStyle {
    val fill = when (state) {
        StepState.NEEDS_YOU -> attTint
        StepState.RUNNING -> card
        StepState.ERROR -> dangerTint
        StepState.DONE -> successTint
        else -> subtle
    }
    val border = when {
        selected -> control
        state == StepState.NEEDS_YOU -> att
        state == StepState.RUNNING -> lineStrong
        else -> line
    }
    val weight = if (state == StepState.RUNNING) FontWeight.SemiBold else FontWeight.Medium
    return OverviewStepStyle(fill, border, weight)
}

/** Render only the connections supplied by this computer. Legacy summaries use flat step pills. */
@Composable
internal fun OverviewMiniFlowchart(
    task: TaskSummary,
    state: HostUiState,
    expanded: Boolean,
    selected: String? = null,
    onStep: (String) -> Unit,
) {
    if (task.steps.isEmpty()) return
    val colors = Palette.colors
    val language = LocalLanguageVersion.current
    val labels = remember(task.steps, state.agents, language) {
        task.steps.associate { step ->
            val agent = step.agentId?.let { id -> state.agents.firstOrNull { it.id == id }?.name ?: id }
            step.id to listOfNotNull(
                agent,
                YuyuStrings.tf("Round %lld", step.rounds).takeIf { step.rounds > 1 },
                step.statusText(),
            ).joinToString(" · ")
        }
    }
    val density = LocalDensity.current
    val scale = density.fontScale.coerceAtLeast(1f)
    val pixel = scale * density.density
    val scroll = rememberScrollState()
    val dragging by scroll.interactionSource.collectIsDraggedAsState()
    var manuallyScrolled by remember(task.id, expanded) { mutableStateOf(false) }
    var viewport by remember { mutableIntStateOf(0) }
    val available = viewport.takeIf { expanded && it > 0 }?.let { it / pixel }
    val chart = remember(task, expanded, labels, available) {
        OverviewFlowSummaryLayout.of(
            task = task,
            mode = if (expanded) OverviewFlowSummaryLayout.Mode.EXPANDED else OverviewFlowSummaryLayout.Mode.COMPACT,
            roundLabel = { YuyuStrings.tf("Round %lld", it) },
            waitingLabel = YuyuStrings.t("Needs you (Inbox)"),
            expandedWidth = available,
            secondaryLabel = { labels[it.id].orEmpty() },
        )
    }
    if (chart.nodes.isEmpty()) return
    val focus = selected ?: task.overviewFocus()?.id
    LaunchedEffect(dragging, focus, viewport, chart.width, scale) {
        if (dragging) manuallyScrolled = true
        if (!manuallyScrolled && viewport > 0) {
            val node = chart.nodes.firstOrNull { it.id == focus } ?: return@LaunchedEffect
            scroll.scrollTo((((node.x + node.width / 2) * pixel - viewport / 2).roundToInt()).coerceAtLeast(0))
        }
    }
    Box(Modifier.fillMaxWidth().onSizeChanged { viewport = it.width }.horizontalScroll(scroll)) {
        Box(Modifier.size((chart.width * scale).dp, (chart.height * scale).dp)) {
            if (chart.hasTopology) {
                Canvas(Modifier.fillMaxSize()) {
                    val dash = PathEffect.dashPathEffect(floatArrayOf(3.5f * pixel, 3.5f * pixel))
                    for (edge in chart.edges.sortedBy { it.went }) {
                        val color = if (edge.went) colors.ink2 else colors.lineStrong
                        val stroke = (if (edge.went) 1.5f else 1.15f) * pixel
                        for (i in 1 until edge.points.size) {
                            val a = edge.points[i - 1]
                            val b = edge.points[i]
                            val start = Offset(a.x * pixel, a.y * pixel)
                            val end = Offset(b.x * pixel, b.y * pixel)
                            drawLine(color, start, end, stroke, pathEffect = if (edge.back) dash else null)
                            if ((expanded || edge.back) && i == edge.points.lastIndex && start != end) {
                                val direction = (end - start) / (end - start).getDistance()
                                val base = end - direction * (4f * pixel)
                                val side = Offset(-direction.y, direction.x) * (2.5f * pixel)
                                drawLine(color, base + side, end, stroke)
                                drawLine(color, base - side, end, stroke)
                            }
                        }
                    }
                }
                for (edge in chart.edges) {
                    val center = edge.labelCenter ?: continue
                    val label = edge.label ?: continue
                    var labelWidth by remember(edge.id, label) { mutableIntStateOf(0) }
                    var labelHeight by remember(edge.id, label) { mutableIntStateOf(0) }
                    Text(
                        label,
                        modifier = Modifier.offset {
                            IntOffset(
                                (center.x * pixel).roundToInt() - labelWidth / 2,
                                (center.y * pixel).roundToInt() - labelHeight / 2,
                            )
                        }.onSizeChanged {
                            labelWidth = it.width
                            labelHeight = it.height
                        }.background(colors.card).padding(horizontal = 3.dp),
                        style = YuyuType.tag.copy(fontSize = 10.sp, lineHeight = 12.sp),
                        color = colors.ink2,
                    )
                }
            }
            for (node in chart.nodes) {
                val step = node.step
                val style = colors.overviewStepStyle(step.state, selected == node.id)
                val shape = RoundedCornerShape(if (expanded) 10.dp else 7.dp)
                val secondary = labels[step.id].orEmpty()
                Column(
                    Modifier.offset((node.x * scale).dp, (node.y * scale).dp)
                        .size((node.width * scale).dp, (node.height * scale).dp)
                        .clip(shape).background(style.fill)
                        .border(if (selected == node.id) 1.5.dp else 0.7.dp, style.border, shape)
                        .semantics { contentDescription = "${step.shownName}, $secondary" }
                        .clickable { onStep(node.id) }.padding(horizontal = 4.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    val title = when {
                        expanded -> step.shownName
                        step.state == StepState.NEEDS_YOU -> "${step.shownName} · ${step.statusText()}"
                        step.rounds > 1 -> "${step.shownName} · ${YuyuStrings.tf("Round %lld", step.rounds)}"
                        else -> step.shownName
                    }
                    Text(
                        title,
                        color = colors.ink,
                        style = YuyuType.tag.copy(fontSize = 12.sp, lineHeight = 15.sp, fontWeight = style.weight),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (expanded) {
                        BasicText(
                            secondary,
                            style = YuyuType.tag.copy(color = colors.ink2, fontSize = 10.sp, lineHeight = 13.sp),
                            autoSize = when (step.state) {
                                StepState.RUNNING, StepState.NEEDS_YOU ->
                                    TextAutoSize.StepBased(minFontSize = 9.sp, maxFontSize = 10.sp)
                                else -> null
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}
