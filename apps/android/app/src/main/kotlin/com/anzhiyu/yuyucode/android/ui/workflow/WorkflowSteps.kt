package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.stepRows

private val TILE = 30.dp

/** Who does a step: a person, an agent already settled, or one that is picked when it starts. */
@Composable
internal fun StepMark(person: Boolean, agentId: String?, size: Dp) {
    when {
        person -> YuyuIconView(YuyuIcon.User, size = size, tint = Palette.colors.ink2)
        !agentId.isNullOrBlank() -> AgentMark(agentId, size = size)
        else -> YuyuIconView(YuyuIcon.Auto, size = size, tint = Palette.colors.violet)
    }
}

/**
 * A workflow at a glance: its steps from left to right on the flowchart's dotted ground, who does
 * each over its name. Steps that run at the same time share a place, and what sends work back shows
 * once it runs. [agentId] goes on with the first step.
 */
@Composable
internal fun WorkflowSteps(workflow: Workflow, agentId: String, modifier: Modifier = Modifier) {
    val places = remember(workflow) {
        val rows = workflow.stepRows()
        workflow.steps.groupBy { rows.getValue(it.id) }.toSortedMap().values.toList()
    }
    val across = places.size.coerceIn(1, if (largeText()) 2 else 4)
    val first = workflow.steps.firstOrNull()
    Column(
        modifier.fillMaxWidth().clip(workflowCardShape(14.dp)).dottedGround(14.dp, 1.4.dp, Palette.colors.codeBlock)
            .semantics(mergeDescendants = true) {}
            .padding(start = 12.dp, end = 12.dp, top = 14.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        places.chunked(across).forEachIndexed { line, shown ->
            Row(Modifier.fillMaxWidth()) {
                for (at in 0 until across) {
                    if (at > 0) Between(shows = at < shown.size)
                    Column(
                        Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        shown.getOrNull(at)?.forEach { step ->
                            Place(step, workflow.stepName(step.id, workflowLocale), agentId.takeIf { step === first })
                        }
                    }
                }
                if ((line + 1) * across < places.size) GoesOn()
            }
        }
    }
}

@Composable
private fun Place(step: WorkflowStep, name: String, agentId: String?) {
    Column(verticalArrangement = Arrangement.spacedBy(7.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        WorkflowTile(TILE, raised = true) { StepMark(step.by == StepBy.YOU, agentId, 15.dp) }
        Text(
            name, Modifier.overhang(7.dp), style = cardText(13.5, 18.0, FontWeight.Medium), color = Palette.colors.ink,
            textAlign = TextAlign.Center,
        )
    }
}

/** Lets a name reach a little under the arrows at both its sides before it breaks. */
private fun Modifier.overhang(by: Dp): Modifier = layout { name, constraints ->
    val placed = name.measure(constraints.copy(maxWidth = constraints.maxWidth + by.roundToPx() * 2))
    val width = minOf(placed.width, constraints.maxWidth)
    layout(width, placed.height) { placed.placeRelative((width - placed.width) / 2, 0) }
}

@Composable
private fun Between(shows: Boolean) {
    Box(Modifier.height(TILE).alpha(if (shows) 1f else 0f), contentAlignment = Alignment.Center) { StepArrow() }
}

/** The arrow to the next line, cut short by the edge. */
@Composable
private fun RowScope.GoesOn() {
    Box(
        Modifier.align(Alignment.Top).width(0.dp).height(TILE).wrapContentWidth(Alignment.Start, unbounded = true),
        contentAlignment = Alignment.Center,
    ) { StepArrow() }
}
