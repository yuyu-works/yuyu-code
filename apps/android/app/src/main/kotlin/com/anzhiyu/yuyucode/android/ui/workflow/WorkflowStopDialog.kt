package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.Dialog
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView

/**
 * Asks before a workflow stops, saying what stays. [back] goes to the conversation it came from
 * without stopping it; without such a conversation there is none.
 */
@Composable
internal fun WorkflowStopDialog(
    task: TaskSummary,
    view: TaskView?,
    onStop: () -> Unit,
    onDismiss: () -> Unit,
    back: (() -> Unit)?,
) {
    val step = task.currentStep(view) ?: task.title
    val empty = view?.deliverables?.isEmpty() == true
    val colors = Palette.colors
    val radii = Palette.radii
    val shape = RoundedCornerShape(if (radii.hasCustomRadius) radii.modal.dp else 28.dp)
    Dialog(onDismissRequest = onDismiss) {
        Column(
            Modifier.widthIn(max = 316.dp).fillMaxWidth().clip(shape).background(colors.card)
                .verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, top = 22.dp, bottom = if (back != null) 10.dp else 20.dp),
        ) {
            Text(
                YuyuStrings.t("Stop this workflow?"), Modifier.semantics { heading() },
                style = cardText(17.0, 23.0, FontWeight.SemiBold), color = colors.ink,
            )
            val stops = YuyuStrings.tf(
                if (empty) "“%@” stops here. Nothing has been made yet." else "“%@” stops here. Everything made so far is kept.",
                step,
            )
            Text(
                if (back == null) stops
                else stops + "\n" + YuyuStrings.t("The original conversation is not affected. You go back to it."),
                Modifier.padding(top = 8.dp), style = cardText(15.0, 22.0), color = colors.ink2,
            )
            AnswerRow(Modifier.fillMaxWidth().padding(top = 18.dp)) {
                WorkflowButton(
                    YuyuStrings.t("Keep going"), onDismiss, Modifier.weight(1f),
                    look = WorkflowButtonLook.Quiet, height = 42.dp, radius = 21.dp,
                )
                WorkflowButton(
                    YuyuStrings.t("Stop"), onStop, Modifier.weight(1f).mainAnswer(),
                    look = WorkflowButtonLook.Danger, height = 42.dp, radius = 21.dp,
                )
            }
            if (back != null) {
                WorkflowTextButton(
                    YuyuStrings.t("Just go back"), back, Modifier.fillMaxWidth().padding(top = 3.dp), height = 42.dp,
                )
            }
        }
    }
}
