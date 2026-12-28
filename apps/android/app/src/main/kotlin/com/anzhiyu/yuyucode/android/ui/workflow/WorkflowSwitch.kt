package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import kotlinx.coroutines.delay

/** The two halves of the switch: the conversation, and the workflow it started. */
internal enum class WorkflowHalf { Source, Workflow }

/**
 * The two halves in the bar of a conversation and of the workflow it started, the conversation on
 * the left. A tap on one goes there and stops nothing; the half that is open carries its page's
 * [menu], as the title in its place did.
 */
@Composable
internal fun WorkflowSwitch(
    task: TaskSummary,
    source: SourceState,
    at: WorkflowHalf,
    go: () -> Unit,
    menu: () -> Unit,
    modifier: Modifier = Modifier,
    title: String = source.name,
    away: Boolean = false,
    /** The other half is a page of its own, rather than another face of this one. */
    leaves: Boolean = true,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    // The pill goes ahead of the page it leads to, and is back where it was if that never came.
    var left by remember(at) { mutableStateOf(false) }
    if (left) LaunchedEffect(Unit) {
        delay(700)
        left = false
    }
    val pill = if (left) other(at) else at
    val slide by animateFloatAsState(
        if (pill == WorkflowHalf.Source) 0f else 1f,
        spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow), label = "workflowSwitch",
    )
    val name = YuyuStrings.t("Conversation and workflow")
    val half: @Composable (WorkflowHalf, Boolean) -> Unit = { which, short ->
        Half(
            on = pill == which, open = at == which, spoken = if (which == WorkflowHalf.Source) title else task.spoken(away),
            hint = YuyuStrings.t(if (which == WorkflowHalf.Source) "Opens the session menu" else "Opens the workflow menu"),
            act = {
                haptics.segmentTick()
                if (which == at) menu() else {
                    left = leaves
                    go()
                }
            },
        ) { on ->
            when (which) {
                WorkflowHalf.Source -> SourceMark(source, on = on)
                WorkflowHalf.Workflow -> WorkflowRing(task, 16.dp, away = away, stroke = 2f)
            }
            Text(
                when {
                    which == WorkflowHalf.Source -> title
                    short -> YuyuStrings.t("Workflow")
                    else -> task.switchTitle
                },
                Modifier.weight(1f, fill = false),
                style = cardText(15.0, 20.0, if (on) FontWeight.SemiBold else FontWeight.Medium).tabular,
                color = if (on) colors.ink else colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
    Layout(
        content = {
            Box(Modifier.background(colors.selected, CircleShape))
            half(WorkflowHalf.Source, false)
            half(WorkflowHalf.Workflow, false)
            half(WorkflowHalf.Workflow, true)
        },
        modifier = modifier
            .widthIn(max = 440.dp)
            .semantics {
                contentDescription = name
                collectionInfo = CollectionInfo(rowCount = 1, columnCount = 2)
            }
            .yuyuGlass(CircleShape, YuyuGlassStyle.Surface, hazeState = null, shadowElevation = 4.dp)
            .padding(4.dp),
    ) { (ground, source, whole, short), constraints ->
        // Room left over is shared. When there is too little the conversation's name gives way, and the
        // count, which the ring shows too, once less than four characters or so would be left of it.
        val wants = source.maxIntrinsicWidth(Constraints.Infinity)
        val counted = whole.maxIntrinsicWidth(Constraints.Infinity)
        val total = if (constraints.hasBoundedWidth) constraints.maxWidth else wants + counted
        val least = minOf(wants, 44.dp.roundToPx() + 60.sp.roundToPx())
        val workflow = if (total - counted >= least) whole else short
        val needs = workflow.maxIntrinsicWidth(Constraints.Infinity)
        val spare = total - wants - needs
        val second = if (spare >= 0) needs + spare / 2 else minOf(needs, total * 7 / 10)
        val first = total - second
        val height = maxOf(source.minIntrinsicHeight(first), workflow.minIntrinsicHeight(second), 36.dp.roundToPx())
        val one = source.measure(Constraints.fixed(first, height))
        val two = workflow.measure(Constraints.fixed(second, height))
        val behind = ground.measure(Constraints.fixed((first + (second - first) * slide).toInt(), height))
        layout(total, height) {
            behind.placeRelative((first * slide).toInt(), 0)
            one.placeRelative(0, 0)
            two.placeRelative(first, 0)
        }
    }
}

private fun other(half: WorkflowHalf) = if (half == WorkflowHalf.Source) WorkflowHalf.Workflow else WorkflowHalf.Source

@Composable
private fun Half(
    on: Boolean,
    open: Boolean,
    spoken: String,
    hint: String,
    act: () -> Unit,
    content: @Composable RowScope.(Boolean) -> Unit,
) {
    Row(
        Modifier.heightIn(min = 36.dp)
            .clickable(remember { MutableInteractionSource() }, indication = null, onClick = act)
            .clearAndSetSemantics {
                contentDescription = spoken
                role = Role.Tab
                selected = open
                onClick(label = if (open) hint else null) {
                    act()
                    true
                }
            }
            .padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
    ) { content(on) }
}

/** The mark of the conversation a workflow started from: its agent's, or what became of it. */
@Composable
internal fun SourceMark(source: SourceState, on: Boolean = true, size: Dp = 16.dp) {
    val icon = source.icon
    val agent = source.session?.agentId
    if (icon != null) {
        YuyuIconView(icon, size = size + 1.dp, tint = Palette.colors.ink2)
    } else if (!agent.isNullOrBlank()) {
        AgentMark(agent, if (on) Modifier else Modifier.grayed(0.6f), size = size)
    }
}

/** "Workflow 2/4", and without the count once nothing goes on. */
private val TaskSummary.switchTitle: String
    get() = when (status) {
        TaskStatus.DONE -> YuyuStrings.t("Workflow")
        TaskStatus.CANCELLED, TaskStatus.DROPPED -> YuyuStrings.t("Workflow stopped (tab)")
        else -> YuyuStrings.tf("Workflow %lld/%lld", stepNumber, steps.size)
    }

/** The name with what its ring only shows. */
private fun TaskSummary.spoken(away: Boolean): String = when {
    away || status != TaskStatus.RUNNING -> switchTitle
    error -> switchTitle + ", " + YuyuStrings.t("Stuck")
    needsYou -> switchTitle + ", " + YuyuStrings.t("Needs you")
    else -> switchTitle
}
