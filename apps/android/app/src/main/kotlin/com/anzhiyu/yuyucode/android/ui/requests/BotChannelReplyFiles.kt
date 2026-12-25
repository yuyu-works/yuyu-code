package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.bots.BotV2Labels
import com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry

internal data class BotChannelReplyFilePresentation(
    val name: String,
    val kindLabel: String,
    val sizeLabel: String,
    val problemLabel: String?,
    val isImage: Boolean,
)

internal fun formatBotChannelReplyFileProblem(problem: String?): String? {
    val raw = problem?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return when (raw) {
        BotChannelReplyEntry.ReplyFile.Problem.UNSUPPORTED ->
            YuyuStrings.t("This channel cannot send files yet")
        BotChannelReplyEntry.ReplyFile.Problem.MISSING ->
            YuyuStrings.t("Not found, will not be sent")
        BotChannelReplyEntry.ReplyFile.Problem.CHANGED ->
            YuyuStrings.t("Changed since, will not be sent")
        else -> YuyuStrings.t("Will not be sent")
    }
}

internal fun formatBotChannelReplyFile(
    file: BotChannelReplyEntry.ReplyFile,
): BotChannelReplyFilePresentation {
    val isImage = file.kind == BotChannelReplyEntry.FileKind.IMAGE
    return BotChannelReplyFilePresentation(
        name = visibleRequestText(file.name),
        kindLabel = if (isImage) YuyuStrings.t("Image") else YuyuStrings.t("File"),
        sizeLabel = BotV2Labels.formatBytes(file.size),
        problemLabel = formatBotChannelReplyFileProblem(file.problem),
        isImage = isImage,
    )
}

internal fun formatBotChannelReplyAsk(ask: BotChannelReplyEntry.Ask?): String? {
    val text = ask?.text?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val sender = ask.senderLabel?.trim()?.takeIf { it.isNotEmpty() }
    val visibleText = visibleRequestText(text)
    return if (sender != null) "${visibleRequestText(sender)}: $visibleText" else visibleText
}

@Composable
internal fun BotChannelReplyAskLine(
    ask: BotChannelReplyEntry.Ask?,
    compact: Boolean,
) {
    val formatted = remember(ask) { formatBotChannelReplyAsk(ask) } ?: return
    val colors = Palette.colors
    ExpandableRequestText(
        text = formatted,
        maxLines = if (compact) 2 else 3,
        style = YuyuType.tag,
        color = colors.ink3,
        charsPerLine = 40,
        offersCopy = false,
        countInFolds = true,
    )
}

internal fun botChannelReplyFilesMaxVisible(compact: Boolean): Int = if (compact) 3 else 4

internal fun botChannelReplyFilesShouldFold(
    fileCount: Int,
    compact: Boolean,
    collapsible: Boolean = true,
): Boolean = collapsible && fileCount > botChannelReplyFilesMaxVisible(compact)

@Composable
internal fun BotChannelReplyFilesSection(
    files: List<BotChannelReplyEntry.ReplyFile>,
    compact: Boolean,
    collapsible: Boolean = true,
) {
    if (files.isEmpty()) return
    val colors = Palette.colors
    val maxVisible = botChannelReplyFilesMaxVisible(compact)
    val folds = botChannelReplyFilesShouldFold(files.size, compact, collapsible)
    var showAll by remember(files, collapsible) { mutableStateOf(!collapsible) }
    if (collapsible) {
        RegisterRequestFold(folded = folds && !showAll) { showAll = true }
    }

    val visibleFiles = if (!folds || showAll) files else files.take(maxVisible)
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = YuyuStrings.tf("Attachments (%lld)", files.size),
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = colors.ink2,
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle)
                .padding(horizontal = 10.dp, vertical = 2.dp),
        ) {
            visibleFiles.forEachIndexed { idx, file ->
                if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                val row = remember(file) { formatBotChannelReplyFile(file) }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    YuyuIconView(
                        icon = if (row.isImage) YuyuIcon.Image else YuyuIcon.File,
                        size = 15.dp,
                        tint = if (row.problemLabel != null) colors.dangerStrong else colors.ink2,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = row.name,
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            softWrap = true,
                        )
                        Text(
                            text = "${row.kindLabel} · ${row.sizeLabel}",
                            style = YuyuType.tag,
                            color = colors.ink3,
                            softWrap = true,
                        )
                        if (row.problemLabel != null) {
                            Text(
                                text = row.problemLabel,
                                style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                color = colors.dangerStrong,
                                softWrap = true,
                            )
                        }
                    }
                }
            }
            if (folds) {
                HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                Text(
                    text = if (showAll) YuyuStrings.t("Show less") else YuyuStrings.tf("Show all %lld", files.size),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { showAll = !showAll }
                        .padding(vertical = 6.dp),
                )
            }
        }
    }
}
