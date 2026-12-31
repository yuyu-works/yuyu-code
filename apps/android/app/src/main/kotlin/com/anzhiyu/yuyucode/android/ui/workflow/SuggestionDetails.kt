package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.files.highlightCodeBlock
import com.anzhiyu.yuyucode.kit.client.workflowSuggestionFile
import com.anzhiyu.yuyucode.kit.highlight.CodeLanguage
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion

/**
 * The rest of a suggestion: where its workflow comes from, what it lets agents do and what that
 * costs, the pace and who does each step, and its file.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SuggestionDetails(suggestion: WorkflowSuggestion, host: HostModel, agent: String, onDismiss: () -> Unit) {
    var file by remember(suggestion.id) { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding()
                .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 20.dp),
        ) {
            if (file) WorkflowFile(suggestion, host) { file = false } else Facts(suggestion, agent) { file = true }
        }
    }
}

@Composable
private fun Facts(suggestion: WorkflowSuggestion, agent: String, viewFile: () -> Unit) {
    val colors = Palette.colors
    val steps = suggestion.workflow.steps
    Text(
        suggestion.workflowName + " · " + YuyuStrings.tf("%lld steps", steps.size), Modifier.semantics { heading() },
        style = cardText(16.0, 22.0, FontWeight.SemiBold), color = colors.ink,
    )
    Text(
        suggestion.originText(agent), Modifier.padding(top = 4.dp, bottom = 12.dp), style = cardText(14.5, 21.0),
        color = colors.ink2,
    )
    (suggestion.source as? WorkflowSuggestion.Source.Marketplace)?.let { from ->
        FactRow(YuyuStrings.t("Publisher")) {
            Text(
                if (from.official) YuyuStrings.t("Kettu official") else "@" + from.handle, style = cardText(14.5, 21.0),
                color = colors.ink,
            )
            Text(
                listOfNotNull(
                    from.installs?.let { if (it == 1) YuyuStrings.t("1 add") else YuyuStrings.tf("%@ adds", "%,d".format(it)) },
                    YuyuStrings.tf("version %@", from.version),
                ).joinToString(" · "),
                style = cardText(13.0, 18.0).tabular, color = colors.ink3,
            )
        }
    }
    FactRow(YuyuStrings.t("Lets agents"), suggestion.allowsText)
    FactRow(YuyuStrings.t("Usage"), suggestion.usageText)
    if (!suggestion.saves) {
        suggestion.pace?.let { pace ->
            FactRow(YuyuStrings.t("Pace")) {
                Text(paceName(pace), style = cardText(14.5, 21.0), color = colors.ink)
                suggestion.paceReason?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = cardText(13.5, 19.0), color = colors.ink3)
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Text(
            YuyuStrings.t("Who does each step"), Modifier.padding(top = 14.dp, bottom = 4.dp).semantics { heading() },
            style = cardText(13.5, 18.0, FontWeight.Medium), color = colors.ink3,
        )
        steps.forEachIndexed { index, step -> StepRow(suggestion, index, step, agent) }
    }
    HorizontalDivider(Modifier.padding(top = 6.dp), thickness = 0.5.dp, color = colors.line)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = viewFile),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(YuyuIcon.SourceCode, size = 20.dp, tint = colors.iconInk)
        Text(YuyuStrings.t("View workflow file"), Modifier.weight(1f), style = YuyuType.body, color = colors.ink)
        YuyuIconView(YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
    }
    suggestion.approvalText?.let {
        Text(it, Modifier.padding(top = 8.dp), style = cardText(13.0, 18.0), color = colors.ink3)
    }
}

/** A workflow's pace, in a word. */
internal fun paceName(pace: Pace): String = YuyuStrings.t(
    when (pace) {
        Pace.QUICK -> "Quick"
        Pace.BALANCED -> "Balanced"
        Pace.THOROUGH -> "Thorough"
    },
)

@Composable
private fun FactRow(label: String, text: String) =
    FactRow(label) { Text(text, style = cardText(14.5, 21.0), color = Palette.colors.ink) }

@Composable
private fun FactRow(label: String, content: @Composable ColumnScope.() -> Unit) {
    val colors = Palette.colors
    HorizontalDivider(thickness = 0.5.dp, color = colors.line)
    val name: @Composable (Modifier) -> Unit = { Text(label, it, style = cardText(14.5, 21.0), color = colors.ink3) }
    if (largeText()) {
        Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            name(Modifier)
            content()
        }
    } else {
        Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            name(Modifier.widthIn(min = 84.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp), content = content)
        }
    }
}

@Composable
private fun StepRow(suggestion: WorkflowSuggestion, index: Int, step: WorkflowStep, agent: String) {
    val colors = Palette.colors
    val person = step.by == StepBy.YOU
    val first = index == 0 && !person
    val note = when {
        step.by == StepBy.AGENT && step.youReview -> YuyuStrings.t("You review") to colors.ink2
        step.reviewOf.isNotEmpty() ->
            YuyuStrings.tf("Reviews %@", listed(step.reviewOf.map(suggestion::stepName))) to colors.ink3
        else -> null
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 36.dp).semantics(mergeDescendants = true) {}.padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            "${index + 1}", Modifier.widthIn(min = 12.dp), style = cardText(12.5, 18.0).tabular, color = colors.faint,
        )
        Column(Modifier.weight(1f)) {
            Text(suggestion.stepName(step.id), style = cardText(15.0, 21.0), color = colors.ink)
            if (note != null) Text(note.first, style = cardText(12.5, 17.0), color = note.second)
        }
        StepMark(person, suggestion.agentId.takeIf { first }, 15.dp)
        Text(
            when {
                person -> YuyuStrings.t("You")
                first -> agent
                else -> YuyuStrings.t("Auto")
            },
            style = cardText(14.0, 20.0), color = colors.ink2,
        )
    }
}

/** The workflow's file as the suggestion came with it, read from its computer. */
@Composable
private fun WorkflowFile(suggestion: WorkflowSuggestion, host: HostModel, back: () -> Unit) {
    val colors = Palette.colors
    var text by remember(suggestion.id, suggestion.hash) { mutableStateOf<String?>(null) }
    var failure by remember(suggestion.id, suggestion.hash) { mutableStateOf<String?>(null) }
    LaunchedEffect(suggestion.id, suggestion.hash) {
        runCatchingActive { host.client.workflowSuggestionFile(suggestion.id) }
            .onSuccess { text = it }
            .onFailure { failure = it.message ?: YuyuStrings.t("Something went wrong") }
    }
    Row(
        Modifier.heightIn(min = 44.dp).clickable(role = Role.Button, onClick = back),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(YuyuIcon.ChevronLeft, size = 18.dp, tint = colors.iconInk, contentDescription = YuyuStrings.t("Back"))
        Text(suggestion.workflowName, style = cardText(16.0, 22.0, FontWeight.SemiBold), color = colors.ink)
    }
    val shown = text
    val wrong = failure
    when {
        shown != null -> SelectionContainer(Modifier.padding(top = 8.dp)) {
            Text(
                remember(shown, colors.isDark) { highlightCodeBlock(shown, CodeLanguage.fromPath("workflow.yaml"), colors) },
                Modifier.horizontalScroll(rememberScrollState()), style = YuyuType.code, color = colors.ink, softWrap = false,
            )
        }
        wrong != null -> Text(
            YuyuStrings.t("Couldn't read the file") + "\n" + wrong, Modifier.padding(vertical = 24.dp),
            style = cardText(14.5, 21.0), color = colors.ink2,
        )
        else -> Box(Modifier.fillMaxWidth().padding(vertical = 48.dp), contentAlignment = Alignment.Center) { DotMatrix(color = Palette.colors.ink3) }
    }
}
