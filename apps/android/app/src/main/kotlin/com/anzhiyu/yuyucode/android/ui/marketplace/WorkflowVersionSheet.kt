package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import com.anzhiyu.yuyucode.kit.model.WorkflowVersionDiff
import com.anzhiyu.yuyucode.kit.model.WorkflowVersionReviewPolicy
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.Locale

internal enum class WorkflowVersionBusy { APPROVE, KEEP }

internal fun workflowPendingBannerTitle(pending: WorkflowEntry.PendingVersion): String =
    when (val kind = WorkflowVersionReviewPolicy.bannerKind(pending)) {
        WorkflowVersionReviewPolicy.BannerKind.Edited ->
            YuyuStrings.t("You edited this workflow, and its source has a new version")
        WorkflowVersionReviewPolicy.BannerKind.MayEdited ->
            YuyuStrings.t("You may have edited this workflow, and its source has a new version")
        is WorkflowVersionReviewPolicy.BannerKind.Named ->
            YuyuStrings.tf("Version %@ is waiting for your approval", kind.version)
        WorkflowVersionReviewPolicy.BannerKind.Unnamed ->
            YuyuStrings.t("A new version is waiting for your approval")
    }

internal fun workflowPendingBannerBody(entry: WorkflowEntry, pending: WorkflowEntry.PendingVersion): String {
    val awaitsApproval = entry.approval == WorkflowApproval.PENDING || entry.approval == WorkflowApproval.CHANGED
    if (pending.choosesVersion) {
        return if (awaitsApproval) {
            YuyuStrings.t(
                "Your file was left as it is. Compare the two, then use the new version or keep yours, which still needs your approval before tasks can use it.",
            )
        } else {
            YuyuStrings.t(
                "Your file was left as it is, and tasks keep using it. Compare the two, then use the new version or keep yours.",
            )
        }
    }
    val from = (entry.origin as? WorkflowOrigin.Community)?.version?.trim().orEmpty()
    return if (from.isNotEmpty()) {
        YuyuStrings.tf(
            "Compare the two flows before you approve. Until then, tasks keep using %@, the version you approved.",
            from,
        )
    } else {
        YuyuStrings.t(
            "Compare the two flows before you approve. Until then, tasks keep using the version you approved.",
        )
    }
}

internal fun workflowVersionHeading(decision: WorkflowVersionReviewPolicy.Decision): String {
    val pending = decision.matchedPending ?: return YuyuStrings.t("A new version is waiting for your approval")
    return when (val kind = WorkflowVersionReviewPolicy.bannerKind(pending)) {
        WorkflowVersionReviewPolicy.BannerKind.Edited ->
            YuyuStrings.t("You edited this workflow, and its source has a new version")
        WorkflowVersionReviewPolicy.BannerKind.MayEdited ->
            YuyuStrings.t("You may have edited this workflow, and its source has a new version")
        is WorkflowVersionReviewPolicy.BannerKind.Named ->
            YuyuStrings.tf("Version %@ is waiting for your approval", kind.version)
        WorkflowVersionReviewPolicy.BannerKind.Unnamed ->
            YuyuStrings.t("A new version is waiting for your approval")
    }
}

internal fun workflowVersionDescription(
    entry: WorkflowEntry,
    decision: WorkflowVersionReviewPolicy.Decision,
): String {
    val awaitsApproval = entry.approval == WorkflowApproval.PENDING || entry.approval == WorkflowApproval.CHANGED
    if (decision.choosesVersion) {
        return if (awaitsApproval) {
            YuyuStrings.t(
                "Your file was left as it is. Compare the two, then use the new version or keep yours, which still needs your approval before tasks can use it.",
            )
        } else {
            YuyuStrings.t(
                "Your file was left as it is, and tasks keep using it. Compare the two, then use the new version or keep yours.",
            )
        }
    }
    val from = (entry.origin as? WorkflowOrigin.Community)?.version?.trim().orEmpty()
    return if (from.isNotEmpty()) {
        YuyuStrings.tf(
            "Compare the two flows before you approve. Until then, tasks keep using %@, the version you approved.",
            from,
        )
    } else {
        YuyuStrings.t(
            "Compare the two flows before you approve. Until then, tasks keep using the version you approved.",
        )
    }
}

internal fun workflowVersionInUseLabel(
    entry: WorkflowEntry,
    decision: WorkflowVersionReviewPolicy.Decision,
): String {
    if (decision.choosesVersion) return YuyuStrings.t("Your version")
    val from = (entry.origin as? WorkflowOrigin.Community)?.version?.trim().orEmpty()
    return if (from.isNotEmpty()) {
        YuyuStrings.tf("In use · %@", from)
    } else {
        YuyuStrings.t("In use (workflow)")
    }
}

internal fun workflowVersionNewLabel(decision: WorkflowVersionReviewPolicy.Decision): String {
    val version = decision.matchedPending?.version?.trim().orEmpty()
    return if (version.isNotEmpty()) {
        YuyuStrings.tf("New version · %@", version)
    } else {
        YuyuStrings.t("New version (workflow)")
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WorkflowVersionReviewBody(
    entry: WorkflowEntry,
    decision: WorkflowVersionReviewPolicy.Decision,
    versionDiff: WorkflowVersionDiff?,
    lineDiff: LineDiff?,
    locale: String,
    onRetry: () -> Unit,
) {
    val colors = Palette.colors
    val chinese = YuyuStrings.isChinese()
    val separator = if (chinese) "、" else ", "

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = workflowVersionHeading(decision),
                style = YuyuType.rowTitle,
                color = colors.ink,
            )
            Text(
                text = workflowVersionDescription(entry, decision),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }

        if (decision.problems.isNotEmpty()) {
            YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = if (decision.matchedPending?.workflow == null) {
                                YuyuStrings.t("The file doesn't read as a workflow")
                            } else {
                                YuyuStrings.t("Validation issues")
                            },
                            style = YuyuType.rowTitle,
                            color = colors.dangerStrong,
                        )
                        decision.problems.forEach { p ->
                            if (p.at.isNotEmpty()) {
                                Text(text = p.at, style = YuyuType.code, color = colors.dangerStrong)
                            }
                            Text(text = p.shownMessage, style = YuyuType.facts, color = colors.ink2)
                        }
                    }
                }
            }
        }

        if (decision.unreadable) {
            YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.attRing) {
                Text(
                    text = if (decision.incomplete) {
                        YuyuStrings.t("This change includes details that can’t be fully shown on this phone. Review it on your computer.")
                    } else {
                        YuyuStrings.t("The new version can’t be read. Check for updates again to fetch it.")
                    },
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
                Spacer(Modifier.height(8.dp))
                YuyuButton(
                    text = YuyuStrings.t("Try again"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = onRetry,
                )
            }
        } else {
            val nextWorkflow = decision.matchedPending?.workflow
            if (nextWorkflow != null) {
                if (versionDiff != null) {
                    WorkflowVersionSummaryCard(
                        diff = versionDiff,
                        workflow = nextWorkflow,
                        locale = locale,
                        chinese = chinese,
                        separator = separator,
                    )
                }
                WorkflowVersionStepsCard(
                    workflow = nextWorkflow,
                    locale = locale,
                    chinese = chinese,
                    separator = separator,
                )
                if (lineDiff != null) {
                    WorkflowVersionLineDiffSection(lineDiff = lineDiff)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WorkflowVersionSummaryCard(
    diff: WorkflowVersionDiff,
    workflow: Workflow,
    locale: String,
    chinese: Boolean,
    separator: String,
) {
    val colors = Palette.colors
    val addedTools = diff.toolsAddedMcp.map { YuyuBrand.workflowServerName(it, chinese) } +
        diff.toolsAddedSkills.map { YuyuBrand.workflowSkillName(it) }
    val confirmNames = diff.confirmationStepIds.map { workflow.stepName(it, locale) }

    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = YuyuStrings.t("What changed"),
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = colors.ink3,
        )
        Spacer(Modifier.height(8.dp))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (diff.hasBaseline) {
                if (diff.stepsAdded.isNotEmpty()) {
                    val label = if (diff.stepsAdded.size == 1) {
                        YuyuStrings.t("+1 step added")
                    } else {
                        YuyuStrings.tf("+%lld steps added", diff.stepsAdded.size)
                    }
                    YuyuTag(text = label, color = colors.success, background = colors.successTint)
                }
                if (diff.stepsRemoved.isNotEmpty()) {
                    val label = if (diff.stepsRemoved.size == 1) {
                        YuyuStrings.t("-1 step removed")
                    } else {
                        YuyuStrings.tf("-%lld steps removed", diff.stepsRemoved.size)
                    }
                    YuyuTag(text = label, color = colors.dangerStrong, background = colors.dangerTint)
                }
                if (diff.stepsModified.isNotEmpty()) {
                    val label = if (diff.stepsModified.size == 1) {
                        YuyuStrings.t("~1 step modified")
                    } else {
                        YuyuStrings.tf("~%lld steps modified", diff.stepsModified.size)
                    }
                    YuyuTag(text = label, color = colors.ink2, background = colors.subtle)
                }
                if (diff.promptChanged) {
                    YuyuTag(
                        text = YuyuStrings.t("Prompts changed"),
                        color = colors.warning,
                        background = colors.warningTint,
                    )
                }
                if (!diff.hasStepsDelta && diff.metaChanged.isNotEmpty()) {
                    YuyuTag(
                        text = YuyuStrings.t("Metadata changed"),
                        color = colors.ink2,
                        background = colors.subtle,
                    )
                }
                if (addedTools.isNotEmpty()) {
                    YuyuTag(
                        text = YuyuStrings.tf("New tools requested: %@", addedTools.joinToString(separator)),
                        color = colors.warning,
                        background = colors.warningTint,
                    )
                } else {
                    YuyuTag(
                        text = YuyuStrings.t("No new tool permissions"),
                        color = colors.success,
                        background = colors.successTint,
                    )
                }
                if (diff.reviewGateRemoved) {
                    YuyuTag(
                        text = YuyuStrings.t("Human review gate removed"),
                        color = colors.warning,
                        background = colors.warningTint,
                    )
                }
                if (diff.remoteHostChanged) {
                    YuyuTag(
                        text = YuyuStrings.t("Remote host target changed"),
                        color = colors.warning,
                        background = colors.warningTint,
                    )
                }
            } else if (addedTools.isNotEmpty()) {
                YuyuTag(
                    text = YuyuStrings.tf("New tools requested: %@", addedTools.joinToString(separator)),
                    color = colors.warning,
                    background = colors.warningTint,
                )
            }

            if (diff.pinsKept.isNotEmpty()) {
                val label = if (diff.pinsKept.size == 1) {
                    YuyuStrings.t("1 local pin kept")
                } else {
                    YuyuStrings.tf("%lld local pins kept", diff.pinsKept.size)
                }
                YuyuTag(text = label, color = colors.success, background = colors.successTint)
            }
            if (diff.pinsDropped.isNotEmpty()) {
                val list = diff.pinsDropped.joinToString(separator)
                val label = if (diff.pinsDropped.size == 1) {
                    YuyuStrings.tf("1 pin dropped (%@)", list)
                } else {
                    YuyuStrings.tf("%lld pins dropped (%@)", diff.pinsDropped.size, list)
                }
                YuyuTag(text = label, color = colors.warning, background = colors.warningTint)
            }
        }

        Spacer(Modifier.height(8.dp))
        Text(
            text = if (confirmNames.isEmpty()) {
                YuyuStrings.t("No steps wait for your confirmation")
            } else {
                YuyuStrings.tf("Steps waiting for you: %@", confirmNames.joinToString(separator))
            },
            style = YuyuType.facts,
            color = if (confirmNames.isEmpty()) colors.warning else colors.ink2,
        )

        if (diff.hasBaseline && diff.hasStepsDelta) {
            Spacer(Modifier.height(8.dp))
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                diff.stepsAdded.forEach { step ->
                    Text(
                        text = "+ ${workflow.stepName(step.id, locale)}",
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.success,
                    )
                }
                diff.stepsRemoved.forEach { step ->
                    Text(
                        text = "- ${step.name}",
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.dangerStrong,
                    )
                }
                diff.stepsModified.forEach { step ->
                    val changesText = localizedStepChanges(step.changes).joinToString(separator)
                    Text(
                        text = "~ ${workflow.stepName(step.id, locale)} ($changesText)",
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink2,
                    )
                }
            }
        }
    }
}

private fun localizedStepChanges(changes: List<WorkflowVersionDiff.StepChangeKind>): List<String> {
    val out = LinkedHashSet<String>()
    for (change in changes) {
        out.add(
            when (change) {
                WorkflowVersionDiff.StepChangeKind.PROMPT -> YuyuStrings.t("prompt (change)")
                WorkflowVersionDiff.StepChangeKind.TOOLS -> YuyuStrings.t("tools (change)")
                WorkflowVersionDiff.StepChangeKind.YOU_REVIEW,
                WorkflowVersionDiff.StepChangeKind.REVIEW_OF,
                -> YuyuStrings.t("review (change)")
                WorkflowVersionDiff.StepChangeKind.HOST,
                WorkflowVersionDiff.StepChangeKind.PROJECT,
                -> YuyuStrings.t("host (change)")
                WorkflowVersionDiff.StepChangeKind.OUTCOMES -> YuyuStrings.t("outcomes (change)")
                WorkflowVersionDiff.StepChangeKind.PERMISSION,
                WorkflowVersionDiff.StepChangeKind.ALLOWED_PATHS,
                -> YuyuStrings.t("permission (change)")
                WorkflowVersionDiff.StepChangeKind.ROLE -> YuyuStrings.t("role (change)")
                WorkflowVersionDiff.StepChangeKind.BY,
                WorkflowVersionDiff.StepChangeKind.MODE,
                -> YuyuStrings.t("executor (change)")
                WorkflowVersionDiff.StepChangeKind.NAME,
                WorkflowVersionDiff.StepChangeKind.OUTPUT,
                WorkflowVersionDiff.StepChangeKind.HAND_IN,
                WorkflowVersionDiff.StepChangeKind.INTERACTIVE,
                WorkflowVersionDiff.StepChangeKind.HINT,
                -> YuyuStrings.t("details (change)")
            },
        )
    }
    return out.toList()
}

@Composable
private fun WorkflowVersionStepsCard(
    workflow: Workflow,
    locale: String,
    chinese: Boolean,
    separator: String,
) {
    val colors = Palette.colors
    val flowchart = remember(workflow, locale) { workflow.toFlowchart(locale = locale) }
    val stepsById = remember(workflow) { workflow.steps.associateBy { it.id } }

    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = YuyuStrings.t("Steps in new version"),
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = colors.ink3,
        )
        Spacer(Modifier.height(8.dp))
        flowchart.nodes.forEachIndexed { idx, node ->
            val step = stepsById[node.id]
            val outgoing = flowchart.edges.filter { it.from == node.id }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(CircleShape)
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "${idx + 1}",
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Bold),
                            color = colors.ink2,
                        )
                    }
                    if (idx < flowchart.nodes.lastIndex) {
                        Canvas(modifier = Modifier.width(2.dp).height(26.dp)) {
                            drawLine(
                                color = colors.lineStrong,
                                start = Offset(size.width / 2f, 0f),
                                end = Offset(size.width / 2f, size.height),
                                strokeWidth = 2.dp.toPx(),
                                pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 4f)),
                            )
                        }
                    }
                }
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .padding(bottom = if (idx < flowchart.nodes.lastIndex) 10.dp else 0.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(text = node.name, style = YuyuType.rowTitle, color = colors.ink)
                        YuyuTag(
                            text = if (node.by == StepBy.YOU) YuyuStrings.t("You") else YuyuStrings.t("Agent"),
                            color = colors.ink2,
                            background = colors.subtle,
                        )
                        if (node.youReview) {
                            YuyuTag(
                                text = YuyuStrings.t("Review (step)"),
                                color = colors.ink2,
                                background = colors.subtle,
                            )
                        }
                    }
                    val promptPreview = step?.promptPreview
                    if (!promptPreview.isNullOrEmpty()) {
                        Text(text = promptPreview, style = YuyuType.facts, color = colors.ink2)
                    }
                    if (step != null) {
                        val toolLabels = step.tools.mcp.map { YuyuBrand.workflowServerName(it, chinese) } +
                            step.tools.skills.map { YuyuBrand.workflowSkillName(it) }
                        if (toolLabels.isNotEmpty()) {
                            Text(
                                text = YuyuStrings.tf("Uses %@ (workflow)", toolLabels.joinToString(separator)),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        val remoteHost = WorkflowVersionDiff.normalizedHost(step.host)
                        if (remoteHost != null) {
                            Text(
                                text = YuyuStrings.tf("Runs on %@ (workflow)", remoteHost),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                    outgoing.forEach { edge ->
                        val dest = if (edge.to != null) {
                            workflow.stepName(edge.to!!, locale)
                        } else {
                            edge.end?.rawValue?.uppercase(Locale.ROOT) ?: "END"
                        }
                        val arrowPrefix = if (edge.back) "↩ " else "→ "
                        Text(
                            text = "$arrowPrefix${workflow.outcomeName(edge.from, edge.outcome, locale)}: $dest",
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkflowVersionLineDiffSection(lineDiff: LineDiff) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = YuyuStrings.t("File changes"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink3,
            )
            if (lineDiff.insertions > 0 || lineDiff.deletions > 0) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (lineDiff.insertions > 0) {
                        Text(
                            text = "+${lineDiff.insertions}",
                            style = YuyuType.code.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.success,
                        )
                    }
                    if (lineDiff.deletions > 0) {
                        Text(
                            text = "-${lineDiff.deletions}",
                            style = YuyuType.code.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.dangerStrong,
                        )
                    }
                }
            }
        }

        if (lineDiff.hunks.isEmpty()) {
            Text(
                text = YuyuStrings.t("No differences"),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        } else {
            SelectionContainer {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.codeBlock)
                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                        .horizontalScroll(rememberScrollState())
                        .padding(vertical = 8.dp),
                ) {
                    lineDiff.hunks.forEachIndexed { hunkIdx, hunk ->
                        if (hunkIdx > 0 || hunk.start > 0) {
                            Text(
                                text = hunk.header,
                                style = YuyuType.code.copy(fontSize = 11.sp),
                                color = colors.ink3,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(colors.subtle)
                                    .padding(horizontal = 10.dp, vertical = 3.dp),
                            )
                        }
                        for (i in hunk.range) {
                            val line = lineDiff.lines[i]
                            val bg = when (line.kind) {
                                DiffLine.Kind.ADDED -> colors.successTint
                                DiffLine.Kind.REMOVED -> colors.dangerTint
                                DiffLine.Kind.CONTEXT -> Color.Transparent
                            }
                            val fg = when (line.kind) {
                                DiffLine.Kind.ADDED -> colors.success
                                DiffLine.Kind.REMOVED -> colors.dangerStrong
                                DiffLine.Kind.CONTEXT -> colors.ink2
                            }
                            val prefix = when (line.kind) {
                                DiffLine.Kind.ADDED -> "+"
                                DiffLine.Kind.REMOVED -> "-"
                                DiffLine.Kind.CONTEXT -> " "
                            }
                            val lineNo = (line.newNumber ?: line.oldNumber)?.toString()?.padStart(3, ' ') ?: "   "
                            Text(
                                text = "$lineNo $prefix ${line.text}",
                                style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 17.sp),
                                color = fg,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(bg)
                                    .padding(horizontal = 10.dp, vertical = 1.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun WorkflowVersionActionBar(
    decision: WorkflowVersionReviewPolicy.Decision,
    busy: WorkflowVersionBusy?,
    reviewNotice: String?,
    onKeepMine: () -> Unit,
    onLater: () -> Unit,
    onApprove: () -> Unit,
) {
    val colors = Palette.colors
    val editNote = decision.matchedPending?.let { pending ->
        when (WorkflowVersionReviewPolicy.editNoteKind(pending)) {
            WorkflowVersionReviewPolicy.EditNoteKind.COPY_KEPT_UNDOABLE ->
                YuyuStrings.t("A copy of yours is kept first, and you can undo.")
            WorkflowVersionReviewPolicy.EditNoteKind.REPLACES_EDITS ->
                YuyuStrings.t("You edited this workflow. Approving replaces your changes.")
            WorkflowVersionReviewPolicy.EditNoteKind.MAY_REPLACE_EDITS ->
                YuyuStrings.t("If you edited this workflow, approving replaces your changes.")
            WorkflowVersionReviewPolicy.EditNoteKind.NONE -> null
        }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (!reviewNotice.isNullOrBlank()) {
            YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                Text(text = reviewNotice, style = YuyuType.facts, color = colors.dangerStrong)
            }
        }
        if (editNote != null) {
            Text(text = editNote, style = YuyuType.facts, color = colors.ink2)
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (decision.choosesVersion) {
                YuyuButton(
                    text = YuyuStrings.t("Keep mine (workflow)"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = decision.canKeepMine,
                    onClick = onKeepMine,
                    modifier = Modifier.weight(1f),
                )
            }
            YuyuButton(
                text = YuyuStrings.t("Later (workflow)"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                enabled = busy == null,
                onClick = onLater,
                modifier = Modifier.weight(1f),
            )
            YuyuButton(
                text = if (decision.choosesVersion) {
                    YuyuStrings.t("Use the new version")
                } else {
                    YuyuStrings.t("Approve new version")
                },
                style = YuyuButtonStyle.Primary,
                compact = true,
                enabled = decision.canApprove,
                onClick = onApprove,
                modifier = Modifier.weight(1.25f),
            )
        }
    }
}
