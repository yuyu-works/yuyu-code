package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.kit.model.StepLook

/** The mark of who does a step, gray for one that has not started. */
@Composable
internal fun StepRowMark(row: StepRow, size: Dp) {
    Box(
        Modifier.size(size).then(if (row.look == StepLook.AHEAD) Modifier.grayed(0.45f) else Modifier),
        contentAlignment = Alignment.Center,
    ) { if (row.who != null || row.agentId != null) StepMark(row.person, row.agentId, size) }
}

/**
 * A step of a workflow on its page: who does it and how it stands, what it said in a line and what
 * it made. A tap unfolds [facts]; one that has not started is a line, and a tap chooses who does it.
 */
@Composable
internal fun StepCard(
    row: StepRow,
    unfolded: Boolean,
    nowMs: Double,
    tap: () -> Unit,
    open: (StepOutput) -> Unit,
    modifier: Modifier = Modifier,
    facts: @Composable () -> Unit,
) {
    val colors = Palette.colors
    val shape = workflowCardShape(20.dp)
    val ahead = row.look == StepLook.AHEAD
    val top = if (ahead) 12.dp else 13.dp
    val bottom = if (ahead) 12.dp else 14.dp
    val more = unfolded || row.output != null
    val hint = when (row.tap) {
        StepTap.Unfold -> YuyuStrings.t(if (unfolded) "Show less" else "Shows more of this step")
        StepTap.Pick -> YuyuStrings.t("Chooses who does it")
        null -> null
    }
    Column(
        modifier.fillMaxWidth().background(colors.card, shape).border(0.5.dp, colors.line, shape).clip(shape)
            .animateContentSize(),
    ) {
        Column(
            Modifier.fillMaxWidth()
                .then(
                    if (row.tap != null) Modifier.clickable(onClickLabel = hint, role = Role.Button, onClick = tap)
                    else Modifier.semantics(mergeDescendants = true) {},
                )
                .padding(start = 16.dp, end = 16.dp, top = top, bottom = if (more) 0.dp else bottom),
        ) {
            if (largeText()) {
                StepHead(row)
                Box(Modifier.padding(top = 4.dp)) { StepEnd(row, nowMs) }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StepHead(row, Modifier.weight(1f))
                    StepEnd(row, nowMs)
                }
            }
            if (row.line != null) {
                Text(
                    row.line, Modifier.padding(top = 5.dp), style = cardText(15.5, 23.0), color = colors.ink,
                    maxLines = if (unfolded) Int.MAX_VALUE else 4, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (more) {
            Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = bottom)) {
                if (unfolded) facts()
                if (row.output != null) {
                    MadeRow(row.output, row.look == StepLook.DONE, open = { open(row.output) }, Modifier.padding(top = 12.dp))
                }
            }
        }
    }
}

@Composable
private fun StepHead(row: StepRow, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val ahead = row.look == StepLook.AHEAD
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StepRowMark(row, 17.dp)
        Text(
            row.name, style = cardText(16.0, 22.0, if (ahead) FontWeight.Medium else FontWeight.SemiBold),
            color = if (ahead) colors.ink3 else colors.ink, maxLines = if (largeText()) 3 else 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (row.under.isNotEmpty()) {
            Text(
                row.under, Modifier.weight(1f), style = cardText(13.5, 18.0).tabular, color = colors.ink3,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** How a step stands, at the end of its card: how long it took or has been at it, or what holds it. */
@Composable
private fun StepEnd(row: StepRow, nowMs: Double) {
    val colors = Palette.colors
    val words = row.standing(nowMs) ?: return
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        if (row.look == StepLook.NOW) DotMatrix(size = 13.dp)
        Text(
            words, style = cardText(13.5, 18.0).tabular, maxLines = 1,
            color = when (row.look) {
                StepLook.NOW -> colors.ink
                StepLook.WAIT -> colors.att
                StepLook.STUCK -> colors.danger
                else -> colors.ink3
            },
        )
    }
}

/** What a step made, or has made so far while it is not [done], in a row that opens it. */
@Composable
private fun MadeRow(output: StepOutput, done: Boolean, open: () -> Unit, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val shape = workflowCardShape(14.dp)
    Row(
        modifier.fillMaxWidth().heightIn(min = 44.dp).background(colors.subtle, shape).clip(shape)
            .clickable(role = Role.Button, onClick = open).padding(horizontal = 13.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(if (output is StepOutput.Document) YuyuIcon.Doc else YuyuIcon.SourceCode, size = 18.dp, tint = colors.ink2)
        Text(
            when (output) {
                is StepOutput.Document -> output.title
                StepOutput.Changes -> YuyuStrings.t(if (done) "Code changes" else "Changes so far")
            },
            Modifier.weight(1f), style = cardText(15.0, 20.0, FontWeight.Medium), color = colors.ink,
            maxLines = if (largeText()) 3 else 1, overflow = TextOverflow.Ellipsis,
        )
        YuyuIconView(YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
    }
}
