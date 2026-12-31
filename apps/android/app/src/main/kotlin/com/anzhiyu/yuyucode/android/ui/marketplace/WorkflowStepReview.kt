package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.kit.model.TaskEnd
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowReviewOutcome
import com.anzhiyu.yuyucode.kit.model.approvalReview

@Composable
internal fun WorkflowStepReview(entry: WorkflowEntry, index: Int, locale: String) {
    val lines = remember(entry, index, locale) {
        val review = entry.approvalReview(index, locale) ?: return@remember emptyList<String>()
        buildList {
            review.prompt?.let { add(visibleRequestSingleLine(it)) }
            for (outcome in review.outcomes) {
                val label = visibleRequestSingleLine(outcome.label)
                val result = when (outcome) {
                    is WorkflowReviewOutcome.End -> when (outcome.result) {
                        TaskEnd.DONE -> t("Ends the task as Done")
                        TaskEnd.DROPPED -> t("Ends the task as Not worth doing")
                        TaskEnd.UNKNOWN -> t("Ends the task early")
                    }
                    is WorkflowReviewOutcome.SendBack -> tf(
                        "%@ sends back to %@, up to %lld times",
                        visibleRequestSingleLine(outcome.from),
                        outcome.to.joinToString(if (locale == "zh-CN") "、" else ", ", transform = ::visibleRequestSingleLine),
                        outcome.limit,
                    )
                }
                add(if (label.isEmpty()) result else "$label · $result")
            }
        }
    }
    if (lines.isEmpty()) return
    SelectionContainer {
        Column(Modifier.padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            for (line in lines) Text(line, style = YuyuType.facts, color = Palette.colors.ink2)
        }
    }
}
