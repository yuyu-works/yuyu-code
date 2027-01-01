package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.BotV2Labels
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetGrantPreview
import com.anzhiyu.yuyucode.kit.model.BotSshAccessEntry
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry

/** Display lines for a Bot target access card, keeping grant level, whole-computer scope, and full path explicit. */
internal data class BotTargetAccessCardSummary(
    val title: String,
    val scopeLabel: String,
    val hostName: String?,
    val fullPath: String?,
    val levelLabel: String,
    val isWholeComputer: Boolean,
    val reason: String?,
    val isHandoff: Boolean = false,
    val handoffText: String? = null,
    val preview: BotTargetGrantPreview? = null,
) {
    val projectNote: String?
        get() = preview?.let {
            val level = BotV2Labels.grantLevelLabel(it.level)
            when {
                it.computer -> YuyuStrings.tf("Project access: %@ (existing computer grant)", level)
                it.pathGrant -> YuyuStrings.tf("Project access: %@ (existing path grant)", level)
                else -> YuyuStrings.tf("Project access: %@ (selected level)", level)
            }
        }

    val displayLines: List<String>
        get() = buildList {
            add(title)
            add(listOfNotNull(hostName, scopeLabel).joinToString(" · "))
            fullPath?.let(::add)
            add(levelLabel)
            projectNote?.let(::add)
            reason?.let(::add)
        }
}

internal fun buildBotTargetAccessCardSummary(
    entry: BotTargetAccessEntry,
    selectedLevel: BotGrantLevel = entry.requestedLevel,
): BotTargetAccessCardSummary {
    val handoff = entry.handoff
    if (handoff != null) {
        val targetBot = handoff.targetLabel.ifBlank { YuyuStrings.t("Bot") }
        val text = handoff.text.takeIf { it.isNotBlank() }
        val extraReason = entry.reason.trim()
            .takeIf { it.isNotEmpty() && it != handoff.text.trim() }
            ?.let(::visibleRequestText)
        return BotTargetAccessCardSummary(
            title = YuyuStrings.tf("Hand off to %@", visibleRequestText(targetBot)),
            scopeLabel = YuyuStrings.t("Bot handoff"),
            hostName = null,
            fullPath = null,
            levelLabel = BotV2Labels.grantLevelLabel(BotGrantLevel.READ),
            isWholeComputer = false,
            reason = extraReason,
            isHandoff = true,
            handoffText = text,
        )
    }
    val path = entry.requestedProjectPath?.trim()?.takeIf { it.isNotEmpty() }
    val wholeComputer = path == null && !entry.registerProjectOnly
    val scopeLabel = when {
        entry.registerProjectOnly -> YuyuStrings.t("Register folder as project")
        wholeComputer -> YuyuStrings.t("Whole computer")
        entry.requestedFolder == true -> YuyuStrings.t("Folder")
        else -> YuyuStrings.t("Project")
    }
    val host = entry.hostName.trim().takeIf { it.isNotEmpty() }?.let(::visibleRequestText)
    val rawTitle = entry.requestedProjectName?.trim()?.takeIf { it.isNotEmpty() }
        ?: path?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\')?.takeIf { it.isNotEmpty() }
        ?: path
        ?: entry.hostName.trim().takeIf { it.isNotEmpty() }
        ?: YuyuStrings.t("Whole computer")
    return BotTargetAccessCardSummary(
        title = visibleRequestText(rawTitle),
        scopeLabel = scopeLabel,
        hostName = host,
        fullPath = path?.let(::visibleRequestText),
        levelLabel = BotV2Labels.grantLevelLabel(selectedLevel),
        preview = entry.projectGrantPreview(selectedLevel),
        isWholeComputer = wholeComputer,
        reason = entry.reason.trim().takeIf { it.isNotEmpty() }?.let(::visibleRequestText),
    )
}

/** Display lines for a Bot SSH access card, keeping read/exec level and production marker explicit. */
internal data class BotSshAccessCardSummary(
    val title: String,
    val endpoint: String?,
    val levelLabel: String,
    val productionLabel: String?,
    val reason: String?,
) {
    val displayLines: List<String>
        get() = buildList {
            add(title)
            endpoint?.let(::add)
            add(levelLabel)
            productionLabel?.let(::add)
            reason?.let(::add)
        }
}

internal fun BotSshAccessEntry.serverLabel(fallback: String = YuyuStrings.t("SSH access")): String {
    val displayName = name?.takeIf { it.isNotBlank() }
    val address = endpoint.ifBlank { alias.ifBlank { serverId } }
    return if (displayName != null && address.isNotBlank()) {
        namedSshServerLabel(displayName, address)
    } else {
        visibleRequestSingleLine(alias.ifBlank { endpoint.ifBlank { fallback } })
    }
}

internal fun buildBotSshAccessCardSummary(
    entry: BotSshAccessEntry,
    selectedLevel: BotSshGrantLevel = entry.level,
): BotSshAccessCardSummary {
    val endpoint = entry.endpoint.takeIf { it.isNotBlank() }
    val title = entry.name?.takeIf { it.isNotBlank() && endpoint != null }?.let(::visibleRequestSingleLine)
        ?: entry.serverLabel(YuyuStrings.t("SSH server"))
    return BotSshAccessCardSummary(
        title = title,
        endpoint = endpoint?.let(::visibleRequestSingleLine),
        levelLabel = BotV2Labels.sshLevelLabel(selectedLevel),
        productionLabel = if (entry.production) YuyuStrings.t("Production") else null,
        reason = entry.reason.trim().takeIf { it.isNotEmpty() }?.let(::visibleRequestText),
    )
}
