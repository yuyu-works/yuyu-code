package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.ProjectMcpEntry

internal enum class ProjectMcpMode {
    FOLDER_TRUST,
    INSTRUCTIONS,
    PROJECT_CONFIG,
}

internal data class ProjectMcpPresentation(
    val mode: ProjectMcpMode,
    val title: String,
    val explanation: String?,
    val loadsHeading: String?,
    val rows: List<Pair<String, String>>,
    val primaryLabel: String,
    val secondaryLabel: String?,
    val declineLabel: String,
)

internal fun resolveSessionAgentName(hostState: HostUiState?, sessionId: String?): String? {
    if (hostState == null || sessionId.isNullOrBlank()) return null
    val session = hostState.sessions.firstOrNull { it.id == sessionId } ?: return null
    val agentId = session.agentId.takeIf { it.isNotBlank() } ?: return null
    val known = hostState.agents.firstOrNull { it.id == agentId }?.name?.takeIf { it.isNotBlank() }
    return known ?: formatBotAgentDisplayName(agentId)
}

internal fun resolveProjectMcpAgentName(
    entry: ProjectMcpEntry,
    sessionAgentName: String? = null,
): String? {
    entry.agentName?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    entry.agent?.trim()?.takeIf { it.isNotEmpty() }?.let { return formatBotAgentDisplayName(it) }
    return sessionAgentName?.trim()?.takeIf { it.isNotEmpty() }
}

private fun projectMcpItemKindLabel(kind: String): String = when (kind.trim().lowercase()) {
    "server" -> YuyuStrings.t("MCP server")
    "hook" -> "Hook"
    "plugin" -> YuyuStrings.t("Plugin")
    "command" -> YuyuStrings.t("Command")
    "env" -> YuyuStrings.t("Environment")
    "provider" -> YuyuStrings.t("Provider")
    "setting" -> YuyuStrings.t("Setting")
    else -> kind
}

internal fun buildProjectMcpRows(entry: ProjectMcpEntry): List<Pair<String, String>> = buildList {
    entry.servers.forEach { server ->
        add(server.name to server.target)
    }
    entry.items.orEmpty().forEach { item ->
        add(projectMcpItemKindLabel(item.kind) to item.target)
    }
}

internal fun buildProjectMcpPresentation(
    entry: ProjectMcpEntry,
    sessionAgentName: String? = null,
): ProjectMcpPresentation {
    val rows = buildProjectMcpRows(entry)
    val agent = resolveProjectMcpAgentName(entry, sessionAgentName)?.let { visibleRequestText(it) }

    if (entry.folderTrust == true) {
        val title = if (agent != null) {
            YuyuStrings.tf("Trust this folder for %@?", agent)
        } else {
            YuyuStrings.t("Trust this folder?")
        }
        val explanation = if (agent != null) {
            YuyuStrings.tf(
                "Once trusted, %@ no longer asks before every command here and loads this folder's settings, hooks, and servers.",
                agent,
            )
        } else {
            YuyuStrings.t(
                "Once trusted, the agent no longer asks before every command here and loads this folder's settings, hooks, and servers.",
            )
        }
        return ProjectMcpPresentation(
            mode = ProjectMcpMode.FOLDER_TRUST,
            title = title,
            explanation = explanation,
            loadsHeading = if (rows.isNotEmpty()) YuyuStrings.t("What this folder loads or runs") else null,
            rows = rows,
            primaryLabel = YuyuStrings.t("Trust"),
            secondaryLabel = null,
            declineLabel = YuyuStrings.t("Skip"),
        )
    }

    if (entry.instructions == true) {
        val named = buildList {
            entry.files.orEmpty().filter { it.isNotBlank() }.forEach { add(it) }
            if (isEmpty()) {
                entry.items.orEmpty().map { it.target }.filter { it.isNotBlank() }.forEach { add(it) }
            }
        }
        val explanation = if (named.isNotEmpty()) {
            YuyuStrings.tf(
                "%@ is not loaded. Trust this folder so new sessions here load its instructions automatically.",
                visibleRequestText(named.joinToString(", ")),
            )
        } else {
            YuyuStrings.t(
                "Project instructions are not loaded. Trust this folder so new sessions here load its instructions automatically.",
            )
        }
        return ProjectMcpPresentation(
            mode = ProjectMcpMode.INSTRUCTIONS,
            title = YuyuStrings.t("Trust folder instructions?"),
            explanation = explanation,
            loadsHeading = null,
            rows = rows,
            primaryLabel = YuyuStrings.t("Trust"),
            secondaryLabel = null,
            declineLabel = YuyuStrings.t("Skip"),
        )
    }

    val count = if (rows.isNotEmpty()) rows.size else entry.servers.size
    return ProjectMcpPresentation(
        mode = ProjectMcpMode.PROJECT_CONFIG,
        title = YuyuStrings.tf("%lld MCP servers", count.toLong()),
        explanation = null,
        loadsHeading = null,
        rows = rows,
        primaryLabel = YuyuStrings.t("Use"),
        secondaryLabel = YuyuStrings.t("Allow all"),
        declineLabel = YuyuStrings.t("Skip"),
    )
}
