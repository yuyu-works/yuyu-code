package com.anzhiyu.yuyucode.android.ui.hosts

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.HostConfigSyncState
import com.anzhiyu.yuyucode.kit.model.HostSyncConflict
import com.anzhiyu.yuyucode.kit.model.HostSyncIssue
import com.anzhiyu.yuyucode.kit.model.HostSyncKeyHandoffRequest
import com.anzhiyu.yuyucode.kit.model.HostSyncPendingApproval
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

// How the Cloud sync page says where sync stands on a computer, and what it calls the things a
// computer syncs. HarmonyOS says the same in YuyuCloudSyncText.ts.

/** Where cloud sync stands on a computer. */
internal enum class HostSyncStanding { SYNCED, SYNCING, NOT_SYNCED, WAITING, OFF, NO_KEY, FAILED, UNKNOWN }

internal val HostConfigSyncState.standing: HostSyncStanding
    get() = when (status) {
        "syncing" -> HostSyncStanding.SYNCING
        "error" -> HostSyncStanding.FAILED
        "account_confirm", "generation_mismatch" -> HostSyncStanding.WAITING
        "locked" -> if (keyInitialized) HostSyncStanding.WAITING else HostSyncStanding.NO_KEY
        "disabled" -> if (keyInitialized) HostSyncStanding.OFF else HostSyncStanding.NO_KEY
        "pro_required" -> HostSyncStanding.NOT_SYNCED
        "idle" -> when {
            error != null -> HostSyncStanding.FAILED
            lastSyncAt != null -> HostSyncStanding.SYNCED
            else -> HostSyncStanding.NOT_SYNCED
        }
        else -> HostSyncStanding.UNKNOWN
    }

internal val HostConfigSyncState.standingText: String
    get() = when (standing) {
        HostSyncStanding.SYNCED ->
            if (relayPushEnabled) YuyuStrings.t("Synced · Live push active") else YuyuStrings.t("Synced")
        HostSyncStanding.SYNCING -> YuyuStrings.t("Syncing…")
        HostSyncStanding.NOT_SYNCED -> YuyuStrings.t("Not synced")
        HostSyncStanding.WAITING -> YuyuStrings.t("Waiting for you (sync)")
        HostSyncStanding.OFF, HostSyncStanding.NO_KEY -> YuyuStrings.t("Off")
        HostSyncStanding.FAILED -> YuyuStrings.t("Sync error")
        HostSyncStanding.UNKNOWN -> YuyuStrings.t("Unknown")
    }

/** What the computer waits for, in place of its internal words, or why sync failed there. */
internal val HostConfigSyncState.standingDetail: String?
    get() = when {
        status == "account_confirm" -> YuyuStrings.t(
            "The content on this computer was synced with another account. Confirm on the computer whether to merge it.",
        )
        status == "generation_mismatch" ->
            YuyuStrings.t("The synced content in the cloud was reset. Confirm on the computer to go on syncing.")
        status == "locked" && keyInitialized ->
            YuyuStrings.t("The cloud content has a new recovery code. Enter it on the computer.")
        status == "pro_required" -> YuyuStrings.t("The current account plan does not include cloud sync.")
        // The computer still sends its last failure while it tries again and once sync is off.
        standing == HostSyncStanding.FAILED -> YuyuStrings.t("see why on the Cloud sync page of the computer")
        else -> null
    }

internal val SYNC_CORE_DOMAINS = listOf(
    "settings", "themes", "skills", "mcp", "workflows", "commands-roles", "plugins", "memory", "secrets",
    "hosts-network", "tasks-board", "client-prefs",
)

/** Off until the user turns them on. */
internal val SYNC_OPTIONAL_DOMAINS = listOf("botPersonas", "routines", "sshBookmarks", "modelProviders")

/** Whether a kind of content syncs, or null when the computer did not say. */
internal fun HostConfigSyncState.syncs(domain: String): Boolean? = coreDomains[domain] ?: optionalDomains[domain]

/** A kind this app does not know is "Other content". Its key would tell the user nothing. */
internal fun syncDomainName(domain: String): String = when (domain) {
    "settings" -> YuyuStrings.t("Settings & preferences")
    "themes" -> YuyuStrings.t("Themes")
    "skills" -> YuyuStrings.t("Skills")
    "mcp" -> YuyuStrings.t("MCP servers")
    "workflows" -> YuyuStrings.t("Workflows")
    "commands-roles" -> YuyuStrings.t("Slash commands & roles")
    "plugins" -> YuyuStrings.t("Plugins")
    "memory" -> YuyuStrings.t("Memory (global, project & bot)")
    "secrets" -> YuyuStrings.t("Credentials vault (E2EE)")
    "hosts-network" -> YuyuStrings.t("Hosts & relay preferences")
    "tasks-board" -> YuyuStrings.t("Projects & scripts metadata")
    "client-prefs" -> YuyuStrings.t("Cross-platform UI preferences")
    "botPersonas" -> YuyuStrings.t("Bot personas")
    "routines" -> YuyuStrings.t("Routines templates")
    "sshBookmarks" -> YuyuStrings.t("SSH server bookmarks")
    "modelProviders" -> YuyuStrings.t("Model providers")
    "optional" -> YuyuStrings.t("Extra content")
    else -> YuyuStrings.t("Other content")
}

/** Use a placeholder for a missing name instead of a computer, backend or item id. */
internal fun syncName(name: String): String = name.ifBlank { YuyuStrings.t("No name") }

internal val HostSyncPendingApproval.shownName: String
    get() {
        val label = when (kind) {
            "mcp_stdio" -> YuyuStrings.t("MCP server")
            "plugin_code" -> YuyuStrings.t("Plugin")
            "workflow" -> YuyuStrings.t("Workflow")
            else -> syncDomainName(domain)
        }
        return "$label · ${syncName(summary)}"
    }

/**
 * Whether a computer sent an id because it knows no name: the item's, or for a key the provider's.
 * Workflows and plugins always have a name, which may be the same as their id.
 */
private fun isId(title: String, itemId: String, domain: String): Boolean =
    if (title == itemId) domain != "workflows" && domain != "plugins"
    else domain == "secrets" && itemId.endsWith(":$title")

internal val HostSyncConflict.shownName: String
    get() = "${syncDomainName(domain)} · ${syncName(title.takeUnless { isId(it, itemId, domain) }.orEmpty())}"

/** The two computers that each changed it. */
internal val HostSyncConflict.shownDevices: String
    get() = "${shownDevice(localDeviceName)} vs ${shownDevice(remoteDeviceName)}"

/** What the computer could not sync. Once sync is off, its list says nothing about now. */
internal val HostConfigSyncState.shownIssues: List<HostSyncIssue>
    get() = if (enabled && keyInitialized) issues else emptyList()

/** One of the computer's own texts for that list. */
internal fun syncIssuesText(name: String, count: Int = 0): String =
    HostMessage("sync.issues.$name", JsonObject(mapOf("count" to JsonPrimitive(count)))).text.orEmpty()

/** "2 items did not sync", or null while there are none. */
internal val HostConfigSyncState.issuesTitle: String?
    get() = shownIssues.size.takeIf { it > 0 }?.let { syncIssuesText("title", it) }

/** That the rest still syncs, while it does. */
internal val HostConfigSyncState.issuesDetail: String
    get() = when (standing) {
        HostSyncStanding.SYNCED, HostSyncStanding.SYNCING -> syncIssuesText("body")
        else -> ""
    }

/** Only what kind of item it is where the computer knows no name, or means all of that kind. */
internal val HostSyncIssue.shownName: String
    get() {
        val kind = syncDomainName(domain)
        return when {
            domain == "settings" && itemId.startsWith("conflict-notice-") -> HostMessage("sync.noticeTitle").text ?: kind
            title.isBlank() || isId(title, itemId, domain) -> kind
            else -> "$kind · $title"
        }
    }

internal val HostSyncIssue.shownReason: String
    get() {
        // The limit an item passed depends on what it is, so the desktop has a text for each.
        val name = when {
            reason == "read_failed" && itemId.isEmpty() -> "folder_failed"
            reason != "too_large" -> reason
            domain == "commands-roles" -> "too_large_command"
            domain == "workflows" -> "too_large_workflow"
            domain == "skills" -> "too_large_skill"
            else -> reason
        }
        return syncIssuesText("reasons.$name").ifEmpty { YuyuStrings.t("see why on the Cloud sync page of the computer") }
    }

/** "MacBook Air asks Mac Studio for the sync key", for a transfer that [computer] told of. */
internal fun HostSyncKeyHandoffRequest.requestText(computer: String): String =
    if (isOutgoing) {
        YuyuStrings.tf("%@ asks %@ for the sync key", computer, shownDevice(peerDeviceName))
    } else {
        YuyuStrings.tf(
            "%@ asks %@ for the sync key",
            peerDeviceName.ifBlank { YuyuStrings.t("The other computer") },
            computer,
        )
    }

/** The code to compare and the computer to confirm on, which is the one that has the key. */
internal fun HostSyncKeyHandoffRequest.confirmText(computer: String, code: String): String {
    val peer = shownDevice(peerDeviceName)
    return if (isOutgoing) {
        YuyuStrings.tf(
            "Security code %@. Check that %@ shows the same one, and confirm there in Settings › Cloud sync.",
            code, peer,
        )
    } else {
        YuyuStrings.tf(
            "Security code %@. Check that %@ shows the same one, and confirm on %@ in Settings › Cloud sync.",
            code, peer, computer,
        )
    }
}

/** A computer, inside a sentence. */
private fun shownDevice(name: String): String = name.ifBlank { YuyuStrings.t("the other computer") }
