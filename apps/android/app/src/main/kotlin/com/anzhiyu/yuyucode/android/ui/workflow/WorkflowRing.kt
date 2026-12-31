package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import com.anzhiyu.yuyucode.android.ui.common.SegmentStepState
import com.anzhiyu.yuyucode.android.ui.common.WorkflowSegmentedRing
import com.anzhiyu.yuyucode.android.ui.home.toSegmentStates
import com.anzhiyu.yuyucode.kit.model.TaskSummary

/**
 * How far a workflow is, drawn as an icon of [size]: the ring takes twelve sixteenths of it, and
 * [stroke] sixteenths are its width.
 */
@Composable
internal fun WorkflowRing(
    steps: List<SegmentStepState>,
    size: Dp,
    modifier: Modifier = Modifier,
    stroke: Float = 1.8f,
) {
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        WorkflowSegmentedRing(steps, size = size * ((12f + stroke) / 16f), strokeWidth = size * (stroke / 16f))
    }
}

@Composable
internal fun WorkflowRing(
    task: TaskSummary,
    size: Dp,
    modifier: Modifier = Modifier,
    away: Boolean = false,
    stroke: Float = 1.8f,
) = WorkflowRing(task.toSegmentStates(away), size, modifier, stroke)
