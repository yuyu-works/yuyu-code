package com.anzhiyu.yuyucode.android.ui.tasks

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.formatLimitResetTime
import com.anzhiyu.yuyucode.kit.model.BlockedReason
import java.time.ZoneId

private fun resolveBlockedAgentName(agentId: String?, agentName: (String) -> String): String {
    val raw = agentId.orEmpty()
    if (raw.isEmpty()) return ""
    return agentName(raw).ifBlank { raw }
}

private fun formatPoolIssue(
    issue: BlockedReason.PoolIssue,
    agentName: (String) -> String,
): String {
    val agent = resolveBlockedAgentName(issue.agentId, agentName)
    val why = when (issue.why) {
        "disabled" -> YuyuStrings.t("agent disabled")
        "removed" -> YuyuStrings.t("agent removed")
        "harness" -> YuyuStrings.t("cannot run steps")
        "not_allowed" -> YuyuStrings.t("Auto off")
        "model" -> YuyuStrings.t("model unavailable")
        "tools" -> YuyuStrings.t("missing required tools")
        "limit" -> YuyuStrings.t("plan limit reached")
        else -> issue.why
    }
    return if (YuyuStrings.isChinese()) {
        "$agent · ${issue.model}（$why）"
    } else {
        "$agent · ${issue.model} ($why)"
    }
}

/** Human-readable explanation of why a blocked workflow step cannot start yet. */
internal fun taskBlockedReasonText(
    reason: BlockedReason,
    agentName: (String) -> String = { it },
    byAgent: Boolean = false,
    nowMs: Long = System.currentTimeMillis(),
    zoneId: ZoneId = ZoneId.systemDefault(),
): String {
    return when (reason) {
        is BlockedReason.Limit -> {
            val agent = resolveBlockedAgentName(reason.agentId, agentName)
            val time = reason.resetsAt?.let {
                formatLimitResetTime(
                    resetsAtMs = it,
                    nowMs = nowMs,
                    zoneId = zoneId,
                    isChinese = YuyuStrings.isChinese(),
                )
            }
            when {
                time != null && byAgent -> YuyuStrings.tf(
                    "%@ has reached its plan limit. The step starts at %@ unless you pin someone else.",
                    agent,
                    time,
                )
                time != null -> YuyuStrings.tf(
                    "%@ has reached its plan limit. The step starts at %@.",
                    agent,
                    time,
                )
                else -> YuyuStrings.tf("%@ has reached its plan limit.", agent)
            }
        }
        is BlockedReason.Unusable -> {
            val agent = resolveBlockedAgentName(reason.agentId, agentName)
            when (reason.why) {
                "disabled" -> YuyuStrings.tf("%@ is turned off.", agent)
                "removed" -> YuyuStrings.tf("%@ was removed.", agent)
                "harness" -> YuyuStrings.tf("%@ can't run workflow steps.", agent)
                "model" -> YuyuStrings.tf("%@ no longer lists the model it was pinned with.", agent)
                "effort" -> YuyuStrings.tf("%@ no longer offers the effort it was pinned with.", agent)
                "no_kettu" -> YuyuStrings.tf("%@ doesn't have Kettu's tools, which a step reports with.", agent)
                else -> YuyuStrings.tf("%@ isn't ready yet.", agent)
            }
        }
        is BlockedReason.Tools -> {
            if (reason.missing.isEmpty()) {
                YuyuStrings.t("It can't start yet.")
            } else {
                YuyuStrings.tf(
                    "It needs %@, which this computer doesn't have installed and on. Add it in the Marketplace, then retry.",
                    reason.missing.joinToString(", "),
                )
            }
        }
        BlockedReason.NoAgent -> YuyuStrings.t(
            "No agent is allowed for Auto. Turn one on in the computer's Agents settings, or choose one.",
        )
        BlockedReason.NoPicker -> YuyuStrings.t(
            "No step handed off to it, so it needs someone chosen.",
        )
        is BlockedReason.Picking -> YuyuStrings.t(
            "It waits for the step before it to pick who does it.",
        )
        is BlockedReason.HostOffline -> {
            if (reason.host.isEmpty()) {
                YuyuStrings.t("It can't start yet.")
            } else {
                YuyuStrings.tf(
                    "Host “%@” is offline. The step starts once it reconnects.",
                    reason.host,
                )
            }
        }
        is BlockedReason.HostUnknown -> {
            if (reason.host.isEmpty()) {
                YuyuStrings.t("It can't start yet.")
            } else {
                YuyuStrings.tf(
                    "Host “%@” isn't paired with this computer. Pair it or pin another host.",
                    reason.host,
                )
            }
        }
        is BlockedReason.ProjectUnknown -> {
            if (reason.host.isEmpty() || reason.project.isEmpty()) {
                YuyuStrings.t("It can't start yet.")
            } else {
                YuyuStrings.tf(
                    "Project “%@” wasn't found on host “%@”. Check the step's remote project setting or add it on that host, then retry.",
                    reason.project,
                    reason.host,
                )
            }
        }
        is BlockedReason.PoolUnavailable -> {
            when {
                reason.empty -> YuyuStrings.t(
                    "This task's Auto candidate pool is empty. Add at least one Agent + Model or clear the pool restriction to continue.",
                )
                reason.issues.isNotEmpty() -> {
                    val summary = reason.issues.take(3).joinToString("; ") { formatPoolIssue(it, agentName) }
                    YuyuStrings.tf(
                        "No candidate in this task's Auto pool is currently usable: %@.",
                        summary,
                    )
                }
                else -> YuyuStrings.t("It can't start yet.")
            }
        }
        is BlockedReason.PoolConflict -> {
            val agent = resolveBlockedAgentName(reason.agentId, agentName)
            val model = reason.model?.takeIf { it.isNotEmpty() } ?: YuyuStrings.t("default model")
            when (reason.conflict) {
                "pin" -> YuyuStrings.tf(
                    "This step is pinned to %@ (%@), which is outside this task's locked Auto candidate pool. Adjust the pool, pin an in-pool model, or switch this step back to Auto.",
                    agent,
                    model,
                )
                "review" -> YuyuStrings.tf(
                    "This review step cannot reuse %@ (%@) from the reviewed step, and no other usable candidate exists in this task's Auto candidate pool.",
                    agent,
                    model,
                )
                else -> YuyuStrings.t("It can't start yet.")
            }
        }
        BlockedReason.Unknown -> YuyuStrings.t("It can't start yet.")
    }
}

/** Guidance for actions that can only be taken on the computer for a blocked step. */
internal fun taskBlockedElsewhereText(reason: BlockedReason): String? {
    return when (reason) {
        is BlockedReason.Limit -> YuyuStrings.t("To ignore the limit and continue, use your computer.")
        is BlockedReason.HostOffline -> {
            if (reason.host.isEmpty()) null else YuyuStrings.t("To run it locally instead, use your computer.")
        }
        is BlockedReason.HostUnknown -> {
            if (reason.host.isEmpty()) null else YuyuStrings.t("To run it locally instead, use your computer.")
        }
        is BlockedReason.PoolUnavailable -> {
            if (!reason.empty && reason.issues.isEmpty()) {
                null
            } else if (reason.issues.any { it.why == "limit" }) {
                YuyuStrings.t("To change the Auto pool or ignore the limit, use your computer.")
            } else {
                YuyuStrings.t("To change the Auto pool, use your computer.")
            }
        }
        is BlockedReason.PoolConflict -> when (reason.conflict) {
            "pin" -> YuyuStrings.t("To change the Auto pool, use your computer.")
            "review" -> YuyuStrings.t("To allow the same model or change the Auto pool, use your computer.")
            else -> null
        }
        else -> null
    }
}
