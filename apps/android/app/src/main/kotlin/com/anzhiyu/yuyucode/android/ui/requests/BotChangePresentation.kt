package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.BotSshTarget
import com.anzhiyu.yuyucode.android.app.sshTargets
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.BotV2Labels
import com.anzhiyu.yuyucode.android.ui.session.McpCall
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotLimits
import com.anzhiyu.yuyucode.kit.model.BotToolItem
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.PermissionScope

internal data class BotChangeDiffRow(
    val label: String,
    val beforeText: String?,
    val afterText: String,
    val tone: Tone = Tone.NORMAL,
) {
    enum class Tone { NORMAL, ADDED, REMOVED }
}

internal data class BotChangeToolRow(
    val label: String,
    val kindLabel: String,
    val added: Boolean,
    val note: String?,
)

/**
 * Trusted local directory used to look up computer, project, and SSH server names by ID on
 * Bot grant rows rather than echoing agent-supplied `hostName` or `name` strings.
 */
internal data class BotGrantLookup(
    val selfHostId: String? = null,
    val selfHostName: String? = null,
    val hostNamesById: Map<String, String> = emptyMap(),
    val projectNamesByHostAndPath: Map<Pair<String, String>, String> = emptyMap(),
    val sshNamesById: Map<String, String> = emptyMap(),
    val sshEndpointsById: Map<String, String> = emptyMap(),
    val namedSshIds: Set<String> = emptySet(),
    val sshServers: List<ManagedSshServer> = emptyList(),
) {
    private fun hostNameCount(name: String): Int {
        var count = 0
        val cleanSelfId = selfHostId?.trim()?.takeIf { it.isNotEmpty() }
        val cleanSelfName = selfHostName?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanSelfName == name) count++
        for ((id, candidate) in hostNamesById) {
            val cleanId = id.trim()
            if (cleanId.isEmpty() || cleanId == cleanSelfId) continue
            if (candidate.trim() == name) count++
        }
        return count
    }

    /** True computer label for a `Whole computer` grant; unknown non-null IDs show the ID, never the current computer. */
    fun resolveComputerLabel(hostId: String?): String {
        val cleanId = hostId?.trim()?.takeIf { it.isNotEmpty() }
        val cleanSelfId = selfHostId?.trim()?.takeIf { it.isNotEmpty() }
        val cleanSelfName = selfHostName?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanId == null) {
            if (cleanSelfName == null) return YuyuStrings.t("This computer")
            return if (hostNameCount(cleanSelfName) > 1) {
                "$cleanSelfName (${YuyuStrings.t("This computer")})"
            } else {
                cleanSelfName
            }
        }
        if (cleanId == cleanSelfId) {
            val name = cleanSelfName ?: return cleanId
            return if (hostNameCount(name) > 1) "$name ($cleanId)" else name
        }
        val known = hostNamesById[cleanId]?.trim()?.takeIf { it.isNotEmpty() } ?: return cleanId
        return if (hostNameCount(known) > 1) "$known ($cleanId)" else known
    }

    /** Computer label placed before a project/folder path; null only when local (`hostId == null`) and local name is unknown. */
    fun resolvePlaceHostLabel(hostId: String?): String? {
        val cleanId = hostId?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanId == null) {
            val cleanSelfName = selfHostName?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return if (hostNameCount(cleanSelfName) > 1) {
                "$cleanSelfName (${YuyuStrings.t("This computer")})"
            } else {
                cleanSelfName
            }
        }
        return resolveComputerLabel(cleanId)
    }

    /** Registered project name for `(hostId, path)` when present in trusted lists; null falls back to last path segment. */
    fun resolveProjectName(hostId: String?, path: String): String? {
        val norm = normalizeGrantPathForLookup(path)
        if (norm.isEmpty()) return null
        val cleanId = hostId?.trim()?.takeIf { it.isNotEmpty() }
        val cleanSelfId = selfHostId?.trim()?.takeIf { it.isNotEmpty() }
        val direct = projectNamesByHostAndPath[(cleanId ?: "") to norm]?.trim()?.takeIf { it.isNotEmpty() }
        if (direct != null) return direct
        if (cleanId != null && cleanId == cleanSelfId) {
            return projectNamesByHostAndPath["" to norm]?.trim()?.takeIf { it.isNotEmpty() }
        }
        return null
    }

    /** Whether [hostId] (null for current computer) already has a known name in this directory. */
    fun knowsHostId(hostId: String?): Boolean {
        val cleanId = hostId?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanId == null) return !selfHostName.isNullOrBlank()
        if (cleanId == selfHostId?.trim()?.takeIf { it.isNotEmpty() }) return !selfHostName.isNullOrBlank()
        return !hostNamesById[cleanId]?.trim().isNullOrEmpty()
    }

    private fun sshNameCount(name: String): Int {
        var count = 0
        for ((id, candidate) in sshNamesById) {
            if (id.trim().isEmpty()) continue
            if (candidate.trim() == name) count++
        }
        return count
    }

    private fun sshNameAndEndpointCount(name: String, endpoint: String): Int {
        var count = 0
        for ((id, candidate) in sshNamesById) {
            val cleanId = id.trim()
            if (cleanId.isEmpty()) continue
            if (candidate.trim() == name && sshEndpointsById[cleanId]?.trim() == endpoint) {
                count++
            }
        }
        return count
    }

    /**
     * A named server always shows its address. Older hosts supply only the alias.
     * When multiple servers share an alias, appends username and address (and ID if identical)
     * so each server stays distinguishable on approval cards and grant pickers.
     */
    fun resolveSshName(serverId: String): String? {
        val cleanId = serverId.trim()
        if (cleanId.isEmpty()) return null
        val name = sshNamesById[cleanId]?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val endpoint = sshEndpointsById[cleanId]?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanId in namedSshIds) {
            val target = when {
                endpoint == null -> cleanId
                sshNameAndEndpointCount(name, endpoint) > 1 -> "$endpoint, $cleanId"
                else -> endpoint
            }
            return namedSshServerLabel(name, target)
        }
        if (sshNameCount(name) <= 1) return name
        if (endpoint == null || endpoint == name) {
            return "$name ($cleanId)"
        }
        return if (sshNameAndEndpointCount(name, endpoint) > 1) {
            "$name ($endpoint, $cleanId)"
        } else {
            "$name ($endpoint)"
        }
    }

    companion object {
        val EMPTY = BotGrantLookup()

        fun from(
            hostState: HostUiState?,
            pairedHosts: List<HostModel> = emptyList(),
        ): BotGrantLookup {
            if (hostState == null && pairedHosts.isEmpty()) return EMPTY

            val selfId = hostState?.id?.trim()?.takeIf { it.isNotEmpty() }
            val selfTarget = hostState?.botTargets?.firstOrNull { it.isSelf || it.hostId == null }
            val selfName = hostState?.name?.trim()?.takeIf { it.isNotEmpty() }
                ?: selfTarget?.name?.trim()?.takeIf { it.isNotEmpty() }

            val hosts = linkedMapOf<String, String>()
            hostState?.botTargets.orEmpty().forEach { target ->
                val id = target.hostId?.trim()?.takeIf { it.isNotEmpty() } ?: return@forEach
                val name = target.name.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                hosts.putIfAbsent(id, name)
            }
            pairedHosts.forEach { paired ->
                val id = paired.id.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                val name = paired.state.value.name.trim().takeIf { it.isNotEmpty() }
                    ?: paired.knownHost.name.trim().takeIf { it.isNotEmpty() }
                    ?: return@forEach
                hosts.putIfAbsent(id, name)
            }
            if (selfId != null && selfName != null) {
                hosts.putIfAbsent(selfId, selfName)
            }

            val projects = linkedMapOf<Pair<String, String>, String>()
            hostState?.projects.orEmpty().forEach { proj ->
                val norm = normalizeGrantPathForLookup(proj.path)
                val name = proj.name.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                if (norm.isNotEmpty()) {
                    projects.putIfAbsent("" to norm, name)
                    if (selfId != null) projects.putIfAbsent(selfId to norm, name)
                }
            }
            hostState?.botTargets.orEmpty().forEach { target ->
                val hostKey = if (target.isSelf || target.hostId.isNullOrBlank()) "" else target.hostId!!.trim()
                target.projects.forEach { proj ->
                    val norm = normalizeGrantPathForLookup(proj.path)
                    val name = proj.name.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                    if (norm.isNotEmpty()) projects.putIfAbsent(hostKey to norm, name)
                }
            }
            pairedHosts.forEach { paired ->
                val hostKey = paired.id.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                paired.state.value.projects.forEach { proj ->
                    val norm = normalizeGrantPathForLookup(proj.path)
                    val name = proj.name.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                    if (norm.isNotEmpty()) projects.putIfAbsent(hostKey to norm, name)
                }
            }

            val ssh = linkedMapOf<String, String>()
            val sshEndpoints = linkedMapOf<String, String>()
            val namedSshIds = mutableSetOf<String>()
            val servers = hostState?.sshServers.orEmpty().filter { it.deletedAt == null }
            servers.forEach { srv ->
                val id = srv.id.trim().takeIf { it.isNotEmpty() } ?: return@forEach
                val address = formatSshServerAddress(srv)
                if (address != null) {
                    sshEndpoints.putIfAbsent(id, address)
                }
                val displayName = srv.name?.takeIf { it.isNotBlank() }?.let(::visibleRequestSingleLine)
                val name = displayName ?: srv.alias.trim().ifEmpty { address } ?: return@forEach
                if (ssh.putIfAbsent(id, name) == null && displayName != null) namedSshIds += id
            }

            return BotGrantLookup(
                selfHostId = selfId,
                selfHostName = selfName,
                hostNamesById = hosts,
                projectNamesByHostAndPath = projects,
                sshNamesById = ssh,
                sshEndpointsById = sshEndpoints,
                namedSshIds = namedSshIds,
                sshServers = servers,
            )
        }
    }
}

/** Sanitized single-line display pieces for one Bot grant, without the level pill text. */
internal data class BotGrantDisplay(
    val title: String,
    val detail: String?,
)

/** Structured grant row for Bot create/update confirmation cards; level renders as separate badge(s). */
internal data class BotChangeGrantRow(
    val kind: Kind,
    val title: String,
    val detail: String?,
    val grant: BotGrant,
    val previousGrant: BotGrant? = null,
) {
    enum class Kind { ADDED, REMOVED, CHANGED }
}

internal data class BotChangeRoleChange(
    val beforeMarkdown: String?,
    val afterMarkdown: String,
)

internal data class BotChangePresentation(
    val diffRows: List<BotChangeDiffRow>,
    val toolRows: List<BotChangeToolRow>,
    val grantDiffRows: List<BotChangeGrantRow>,
    val createGrantRows: List<BotChangeGrantRow>,
    val roleChange: BotChangeRoleChange?,
    val showCreateGrantsList: Boolean,
    val unsupported: Boolean,
    val sshTargets: List<BotSshTarget>? = emptyList(),
) {
    val incompleteOnPhone: Boolean get() = unsupported || sshTargets == null
    val hasStructuredChanges: Boolean
        get() = diffRows.isNotEmpty() || toolRows.isNotEmpty() || grantDiffRows.isNotEmpty() || roleChange != null
}

internal fun formatBotAgentDisplayName(agentId: String): String = when (agentId.trim().lowercase()) {
    "claude-code" -> "Claude Code"
    "codex" -> "Codex"
    "gemini" -> "Gemini"
    "kiro" -> "Kiro"
    "opencode" -> "OpenCode"
    "pi" -> "Pi"
    "amp" -> "Amp"
    "cursor" -> "Cursor"
    "qwen-code" -> "Qwen Code"
    else -> agentId.ifBlank { YuyuStrings.t("Agent") }
}

internal fun formatBotLimitsSummary(limits: BotLimits): String {
    val parts = buildList {
        limits.maxConcurrent?.let { add(YuyuStrings.tf("%lld at once", it.toLong())) }
        limits.maxDaily?.let { add(YuyuStrings.tf("%lld a day", it.toLong())) }
        limits.timeLimitMinutes?.let { add(YuyuStrings.tf("%lld min each", it.toLong())) }
        limits.maxUnattendedRounds?.let { add(YuyuStrings.tf("%lld unattended rounds", it.toLong())) }
        limits.inactivityLimitMinutes?.let { add(YuyuStrings.tf("%lld min idle", it.toLong())) }
    }
    return if (parts.isEmpty()) YuyuStrings.t("Unlimited") else parts.joinToString(" · ")
}

internal fun namedSshServerLabel(name: String, endpoint: String): String =
    visibleRequestSingleLine(if (YuyuStrings.isChinese()) "$name（$endpoint）" else "$name ($endpoint)")

internal fun formatSshServerAddress(server: ManagedSshServer): String? {
    val host = server.host.trim()
    if (host.isEmpty()) return null
    val user = server.username.trim()
    val hostPart = if (server.port > 0 && server.port != 22) "$host:${server.port}" else host
    return if (user.isNotEmpty()) "$user@$hostPart" else hostPart
}

private fun normalizeGrantPathForLookup(path: String): String =
    path.trim().trimEnd('/', '\\')

private fun lastGrantPathSegment(path: String): String {
    val trimmed = path.trim().trimEnd('/', '\\')
    if (trimmed.isEmpty()) return path.trim()
    val idx = maxOf(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    return if (idx >= 0 && idx < trimmed.lastIndex) trimmed.substring(idx + 1) else trimmed
}

/**
 * Resolves a grant's single-line display title and location detail using trusted ID lookups.
 * Agent-supplied `hostName` / `name` strings are ignored; every piece passes through
 * [visibleRequestSingleLine] before joining so embedded line breaks become `↵`.
 */
internal fun resolveBotGrantDisplay(
    grant: BotGrant,
    lookup: BotGrantLookup = BotGrantLookup.EMPTY,
): BotGrantDisplay = when (grant) {
    is BotGrant.Computer -> BotGrantDisplay(
        title = visibleRequestSingleLine(YuyuStrings.t("Whole computer")),
        detail = visibleRequestSingleLine(lookup.resolveComputerLabel(grant.hostId)),
    )
    is BotGrant.Project -> {
        val rawTitle = lookup.resolveProjectName(grant.hostId, grant.path)
            ?: lastGrantPathSegment(grant.path).ifBlank { grant.path }
        val hostPart = lookup.resolvePlaceHostLabel(grant.hostId)?.let(::visibleRequestSingleLine)
        val pathPart = grant.path.takeIf { it.isNotBlank() }?.let(::visibleRequestSingleLine)
        BotGrantDisplay(
            title = visibleRequestSingleLine(rawTitle),
            detail = listOfNotNull(hostPart, pathPart).joinToString(" · ").takeIf { it.isNotBlank() },
        )
    }
    is BotGrant.Folder -> {
        val rawTitle = lastGrantPathSegment(grant.path).ifBlank { grant.path }
        val hostPart = lookup.resolvePlaceHostLabel(grant.hostId)?.let(::visibleRequestSingleLine)
        val pathPart = grant.path.takeIf { it.isNotBlank() }?.let(::visibleRequestSingleLine)
        BotGrantDisplay(
            title = visibleRequestSingleLine(rawTitle),
            detail = listOfNotNull(hostPart, pathPart).joinToString(" · ").takeIf { it.isNotBlank() },
        )
    }
    is BotGrant.Ssh -> {
        val rawTitle = lookup.resolveSshName(grant.serverId) ?: grant.serverId
        BotGrantDisplay(
            title = visibleRequestSingleLine(rawTitle),
            detail = lookup.sshEndpointsById[grant.serverId]
                ?.takeIf { rawTitle == lookup.sshNamesById[grant.serverId] && it != rawTitle }
                ?.let(::visibleRequestSingleLine),
        )
    }
    is BotGrant.McpTool -> BotGrantDisplay(
        title = visibleRequestSingleLine(
            if (grant.server == McpCall.KETTU) McpCall.builtinTitle(grant.tool) else grant.displayName,
        ),
        detail = null,
    )
}

/**
 * Trusted single-line target label for confirmation dialogs such as "Grant Full access?".
 * Whole-computer grants always include which computer they target; project/folder grants include
 * the computer name/ID and full path.
 */
internal fun formatBotGrantDialogTarget(
    grant: BotGrant,
    lookup: BotGrantLookup = BotGrantLookup.EMPTY,
): String {
    val display = resolveBotGrantDisplay(grant, lookup)
    return when (grant) {
        is BotGrant.Computer -> listOfNotNull(display.title, display.detail).joinToString(" · ")
        is BotGrant.Project, is BotGrant.Folder -> if (!display.detail.isNullOrBlank()) {
            "${display.title} (${display.detail})"
        } else {
            display.title
        }
        is BotGrant.Ssh, is BotGrant.McpTool -> display.title
    }
}

/** Directories that should be refreshed once when a confirmation card cites an unlisted ID. */
internal data class BotGrantMissingLookup(
    val needsBotTargets: Boolean,
    val needsSshServers: Boolean,
) {
    val any: Boolean get() = needsBotTargets || needsSshServers
}

internal fun botGrantsMissingLookup(
    grants: List<BotGrant>,
    lookup: BotGrantLookup,
): BotGrantMissingLookup {
    var needsTargets = false
    var needsSsh = false
    for (grant in grants) {
        when (grant) {
            is BotGrant.Computer -> if (!lookup.knowsHostId(grant.hostId)) needsTargets = true
            is BotGrant.Project -> if (!lookup.knowsHostId(grant.hostId) || lookup.resolveProjectName(grant.hostId, grant.path) == null) {
                needsTargets = true
            }
            is BotGrant.Folder -> if (!lookup.knowsHostId(grant.hostId)) needsTargets = true
            is BotGrant.Ssh -> if (lookup.resolveSshName(grant.serverId) == null) needsSsh = true
            is BotGrant.McpTool -> Unit
        }
    }
    return BotGrantMissingLookup(
        needsBotTargets = needsTargets,
        needsSshServers = needsSsh,
    )
}

private fun formatGrantLevel(grant: BotGrant): String = when (grant) {
    is BotGrant.Project -> BotV2Labels.grantLevelLabel(grant.level)
    is BotGrant.Folder -> BotV2Labels.grantLevelLabel(grant.level)
    is BotGrant.Computer -> BotV2Labels.grantLevelLabel(grant.level)
    is BotGrant.Ssh -> BotV2Labels.sshLevelLabel(grant.level)
    is BotGrant.McpTool -> YuyuStrings.t("Always allow")
}

private fun toolKindLabel(kind: BotToolItem.Kind): String = when (kind) {
    BotToolItem.Kind.SKILL -> YuyuStrings.t("Skill")
    BotToolItem.Kind.MCP -> YuyuStrings.t("MCP")
}

private fun formatInstalledToolsChoice(enabled: Boolean): String =
    if (enabled) YuyuStrings.t("Use installed") else YuyuStrings.t("Do not use installed")

private fun formatShowWorkInProjects(show: Boolean): String =
    if (show) YuyuStrings.t("Show in projects") else YuyuStrings.t("Bot private")


private fun formatBotAvatarLabel(avatar: BotAvatar): String = when (avatar) {
    is BotAvatar.Preset -> listOfNotNull(
        avatar.preset.rawValue,
        avatar.palette.rawValue,
        avatar.outfit?.takeIf { it.isNotBlank() && it != "none" },
    ).joinToString(" · ")
    is BotAvatar.Monogram -> listOfNotNull(
        avatar.text.takeIf { it.isNotBlank() },
        avatar.palette.rawValue,
    ).joinToString(" · ").ifBlank { YuyuStrings.t("Avatar") }
    is BotAvatar.Image -> avatar.file.ifBlank { YuyuStrings.t("Image") }
    is BotAvatar.Pack -> avatar.file.ifBlank { YuyuStrings.t("Avatar") }
    is BotAvatar.Unknown -> YuyuStrings.t("Avatar")
}

internal fun buildBotChangePresentation(
    entry: BotChangeEntry,
    grantLookup: BotGrantLookup = BotGrantLookup.EMPTY,
    resolveModelName: (String, String?) -> String? = { _, model ->
        AgentProviderRouting.formatModelChoiceLabel(model)
    },
    resolveEffortName: (String, String?, String?) -> String? = { agentId, model, effort ->
        AgentProviderRouting.formatEffortChoiceLabel(agentId, model, effort)
    },
): BotChangePresentation {
    fun toCreateGrantRows(grants: List<BotGrant>): List<BotChangeGrantRow> = grants.map { grant ->
        val display = resolveBotGrantDisplay(grant, grantLookup)
        BotChangeGrantRow(
            kind = BotChangeGrantRow.Kind.ADDED,
            title = display.title,
            detail = display.detail,
            grant = grant,
        )
    }

    if (entry.action == BotChangeEntry.Action.DELETE) {
        val deleteGrants = toCreateGrantRows(entry.bot.grants.orEmpty())
        return BotChangePresentation(
            diffRows = emptyList(),
            toolRows = emptyList(),
            grantDiffRows = emptyList(),
            createGrantRows = deleteGrants,
            roleChange = null,
            showCreateGrantsList = deleteGrants.isNotEmpty(),
            unsupported = false,
        )
    }

    val sshTargets = entry.sshTargets(grantLookup.selfHostId, grantLookup.sshServers)
    val after = entry.bot
    val before = entry.before
    val diffRows = mutableListOf<BotChangeDiffRow>()
    val toolRows = mutableListOf<BotChangeToolRow>()
    val grantDiffRows = mutableListOf<BotChangeGrantRow>()
    var roleChange: BotChangeRoleChange? = null

    if (entry.action == BotChangeEntry.Action.CREATE) {
        if (after.description.isNotBlank()) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Description"),
                beforeText = null,
                afterText = visibleRequestText(after.description),
            )
        }
        diffRows += BotChangeDiffRow(
            label = YuyuStrings.t("Agent"),
            beforeText = null,
            afterText = visibleRequestText(formatBotAgentDisplayName(after.agentId)),
        )
        after.model?.takeIf { it.isNotBlank() }?.let { model ->
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Model"),
                beforeText = null,
                afterText = visibleRequestSingleLine(resolveModelName(after.agentId, model) ?: model),
            )
        }
        after.effort?.takeIf { it.isNotBlank() }?.let { effort ->
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Effort"),
                beforeText = null,
                afterText = visibleRequestSingleLine(resolveEffortName(after.agentId, after.model, effort) ?: effort),
            )
        }
        if (after.limits != BotLimits.STANDARD) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Limits"),
                beforeText = null,
                afterText = formatBotLimitsSummary(after.limits),
            )
        }
        after.showWorkInProjects?.let { showInProjects ->
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Project sidebar"),
                beforeText = null,
                afterText = formatShowWorkInProjects(showInProjects),
            )
        }
        if (after.installedTools == false) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Installed on computer"),
                beforeText = null,
                afterText = formatInstalledToolsChoice(false),
            )
        }
        after.ownTools.orEmpty().forEach { item ->
            toolRows += BotChangeToolRow(
                label = visibleRequestText(item.displayLabel),
                kindLabel = toolKindLabel(item.kind),
                added = true,
                note = null,
            )
        }
        after.roleMarkdown?.takeIf { it.isNotBlank() }?.let { role ->
            roleChange = BotChangeRoleChange(beforeMarkdown = null, afterMarkdown = role)
        }
        val unshownLegacyCreate = after.grants == null && (
            after.authorizedHosts.orEmpty().isNotEmpty() ||
                after.targets.isNotEmpty() ||
                after.scope != PermissionScope.STANDARD
            )
        val createGrants = toCreateGrantRows(after.grants.orEmpty())
        return BotChangePresentation(
            diffRows = diffRows,
            toolRows = toolRows,
            grantDiffRows = emptyList(),
            createGrantRows = createGrants,
            roleChange = roleChange,
            showCreateGrantsList = createGrants.isNotEmpty(),
            unsupported = entry.hasUnknownFieldDiff || unshownLegacyCreate,
            sshTargets = sshTargets,
        )
    }

    // UPDATE or ROLE_EDIT
    if (before != null) {
        if (before.name != after.name) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Name"),
                beforeText = visibleRequestSingleLine(before.name.ifBlank { YuyuStrings.t("None") }),
                afterText = visibleRequestSingleLine(after.name.ifBlank { YuyuStrings.t("None") }),
            )
        }
        if (before.handle != after.handle) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Handle"),
                beforeText = visibleRequestSingleLine(before.handle.takeIf { it.isNotBlank() }?.let { "@$it" } ?: YuyuStrings.t("None")),
                afterText = visibleRequestSingleLine(after.handle.takeIf { it.isNotBlank() }?.let { "@$it" } ?: YuyuStrings.t("None")),
            )
        }
        if (before.description != after.description) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Description"),
                beforeText = visibleRequestText(before.description.ifBlank { YuyuStrings.t("None") }),
                afterText = visibleRequestText(after.description.ifBlank { YuyuStrings.t("None") }),
            )
        }
        if (before.agentId != after.agentId) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Agent"),
                beforeText = visibleRequestText(formatBotAgentDisplayName(before.agentId)),
                afterText = visibleRequestText(formatBotAgentDisplayName(after.agentId)),
            )
        }
        if (before.model != after.model) {
            val beforeModel = before.model?.takeIf { it.isNotBlank() }
                ?.let { resolveModelName(before.agentId, it) ?: it }
                ?: YuyuStrings.t("Default")
            val afterModel = after.model?.takeIf { it.isNotBlank() }
                ?.let { resolveModelName(after.agentId, it) ?: it }
                ?: YuyuStrings.t("Default")
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Model"),
                beforeText = visibleRequestSingleLine(beforeModel),
                afterText = visibleRequestSingleLine(afterModel),
            )
        }
        if (before.effort != after.effort) {
            val beforeEffort = before.effort?.takeIf { it.isNotBlank() }
                ?.let { resolveEffortName(before.agentId, before.model, it) ?: it }
                ?: YuyuStrings.t("Default")
            val afterEffort = after.effort?.takeIf { it.isNotBlank() }
                ?.let { resolveEffortName(after.agentId, after.model, it) ?: it }
                ?: YuyuStrings.t("Default")
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Effort"),
                beforeText = visibleRequestSingleLine(beforeEffort),
                afterText = visibleRequestSingleLine(afterEffort),
            )
        }
        if (before.limits != after.limits) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Limits"),
                beforeText = formatBotLimitsSummary(before.limits),
                afterText = formatBotLimitsSummary(after.limits),
            )
        }
        if ((before.showWorkInProjects ?: false) != (after.showWorkInProjects ?: false)) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Project sidebar"),
                beforeText = formatShowWorkInProjects(before.showWorkInProjects ?: false),
                afterText = formatShowWorkInProjects(after.showWorkInProjects ?: false),
            )
        }
        val beforeUsesInstalled = before.installedTools != false
        val afterUsesInstalled = after.installedTools != false
        if (beforeUsesInstalled != afterUsesInstalled) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Installed on computer"),
                beforeText = formatInstalledToolsChoice(beforeUsesInstalled),
                afterText = formatInstalledToolsChoice(afterUsesInstalled),
            )
        }
        if (before.avatar != after.avatar) {
            diffRows += BotChangeDiffRow(
                label = YuyuStrings.t("Avatar"),
                beforeText = visibleRequestText(formatBotAvatarLabel(before.avatar)),
                afterText = visibleRequestText(formatBotAvatarLabel(after.avatar)),
            )
        }

        // Tools diff (skills & MCP)
        val beforeTools = before.ownTools.orEmpty().associateBy { it.identityKey }
        val afterTools = after.ownTools.orEmpty().associateBy { it.identityKey }
        after.ownTools.orEmpty().forEach { item ->
            val prev = beforeTools[item.identityKey]
            if (prev == null || prev != item) {
                toolRows += BotChangeToolRow(
                    label = visibleRequestText(item.displayLabel),
                    kindLabel = toolKindLabel(item.kind),
                    added = true,
                    note = null,
                )
            }
        }
        before.ownTools.orEmpty().forEach { item ->
            if (item.identityKey !in afterTools) {
                toolRows += BotChangeToolRow(
                    label = visibleRequestText(item.displayLabel),
                    kindLabel = toolKindLabel(item.kind),
                    added = false,
                    note = YuyuStrings.t("Will be uninstalled from the computer"),
                )
            }
        }

        // Grants diff (structured so UI renders separate name, path/computer, and level pill)
        val beforeGrants = before.grants.orEmpty().associateBy { it.id }
        val afterGrants = after.grants.orEmpty().associateBy { it.id }
        after.grants.orEmpty().forEach { grant ->
            val prev = beforeGrants[grant.id]
            if (prev == null) {
                val display = resolveBotGrantDisplay(grant, grantLookup)
                grantDiffRows += BotChangeGrantRow(
                    kind = BotChangeGrantRow.Kind.ADDED,
                    title = display.title,
                    detail = display.detail,
                    grant = grant,
                )
            } else if (formatGrantLevel(prev) != formatGrantLevel(grant)) {
                val display = resolveBotGrantDisplay(grant, grantLookup)
                grantDiffRows += BotChangeGrantRow(
                    kind = BotChangeGrantRow.Kind.CHANGED,
                    title = display.title,
                    detail = display.detail,
                    grant = grant,
                    previousGrant = prev,
                )
            }
        }
        before.grants.orEmpty().forEach { grant ->
            if (grant.id !in afterGrants) {
                val display = resolveBotGrantDisplay(grant, grantLookup)
                grantDiffRows += BotChangeGrantRow(
                    kind = BotChangeGrantRow.Kind.REMOVED,
                    title = display.title,
                    detail = display.detail,
                    grant = grant,
                )
            }
        }

        // Role diff
        val beforeRole = before.roleMarkdown.orEmpty()
        val afterRole = after.roleMarkdown.orEmpty()
        if (beforeRole != afterRole) {
            roleChange = BotChangeRoleChange(
                beforeMarkdown = beforeRole.takeIf { it.isNotBlank() },
                afterMarkdown = afterRole,
            )
        }

        val bothHaveGrants = before.grants != null && after.grants != null
        val unshownDecodedDiff = !bothHaveGrants && (
            before.authorizedHosts.orEmpty() != after.authorizedHosts.orEmpty() ||
                before.targets != after.targets ||
                before.scope != after.scope
            )
        val hasAnyVisibleChange = diffRows.isNotEmpty() || toolRows.isNotEmpty() ||
            grantDiffRows.isNotEmpty() || roleChange != null
        val incomplete = entry.hasUnknownFieldDiff || unshownDecodedDiff || !hasAnyVisibleChange

        return BotChangePresentation(
            diffRows = diffRows,
            toolRows = toolRows,
            grantDiffRows = grantDiffRows,
            createGrantRows = emptyList(),
            roleChange = roleChange,
            showCreateGrantsList = false,
            unsupported = incomplete,
            sshTargets = sshTargets,
        )
    }

    // UPDATE or ROLE_EDIT without `before` snapshot
    if (entry.action == BotChangeEntry.Action.ROLE_EDIT) {
        roleChange = BotChangeRoleChange(
            beforeMarkdown = null,
            afterMarkdown = after.roleMarkdown.orEmpty(),
        )
        return BotChangePresentation(
            diffRows = emptyList(),
            toolRows = emptyList(),
            grantDiffRows = emptyList(),
            createGrantRows = emptyList(),
            roleChange = roleChange,
            showCreateGrantsList = false,
            unsupported = entry.hasUnknownFieldDiff,
        )
    }

    // UPDATE with no `before`: show current proposed snapshot so user isn't blind, and block if unknown fields exist.
    if (after.description.isNotBlank()) {
        diffRows += BotChangeDiffRow(
            label = YuyuStrings.t("Description"),
            beforeText = null,
            afterText = visibleRequestText(after.description),
        )
    }
    after.ownTools.orEmpty().forEach { item ->
        toolRows += BotChangeToolRow(
            label = visibleRequestText(item.displayLabel),
            kindLabel = toolKindLabel(item.kind),
            added = true,
            note = null,
        )
    }
    if (after.installedTools == false) {
        diffRows += BotChangeDiffRow(
            label = YuyuStrings.t("Installed on computer"),
            beforeText = null,
            afterText = formatInstalledToolsChoice(false),
        )
    }
    after.roleMarkdown?.takeIf { it.isNotBlank() }?.let { role ->
        roleChange = BotChangeRoleChange(beforeMarkdown = null, afterMarkdown = role)
    }
    val unshownLegacyUpdate = after.grants == null && (
        after.authorizedHosts.orEmpty().isNotEmpty() ||
            after.targets.isNotEmpty() ||
            after.scope != PermissionScope.STANDARD
        )
    val hasShownItems = diffRows.isNotEmpty() || toolRows.isNotEmpty() ||
        roleChange != null || after.grants.orEmpty().isNotEmpty()
    val snapshotGrants = toCreateGrantRows(after.grants.orEmpty())
    return BotChangePresentation(
        diffRows = diffRows,
        toolRows = toolRows,
        grantDiffRows = emptyList(),
        createGrantRows = snapshotGrants,
        roleChange = roleChange,
        showCreateGrantsList = snapshotGrants.isNotEmpty(),
        unsupported = entry.hasUnknownFieldDiff || unshownLegacyUpdate || !hasShownItems,
        sshTargets = sshTargets,
    )
}
internal enum class BotChangeTimelineStatusTone {
    WAITING,
    SUCCESS,
    DANGER,
    MUTED,
}

internal data class BotChangeTimelineGrantRow(
    val title: String,
    val detail: String?,
    val grant: BotGrant,
)

internal data class BotChangeTimelineModel(
    val waiting: Boolean,
    val actionTitle: String,
    val proposerLine: String?,
    val statusText: String,
    val statusTone: BotChangeTimelineStatusTone,
    val widerThanProposer: Boolean,
    val visibleGrants: List<BotChangeTimelineGrantRow>,
    val extraGrantsCount: Int,
    val missingLookup: BotGrantMissingLookup,
    val canEditFirst: Boolean,
    val editPrefill: com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill?,
)

internal fun buildBotChangeTimelineModel(
    entry: BotChangeEntry,
    grantLookup: BotGrantLookup = BotGrantLookup.EMPTY,
    hasEditHandler: Boolean = false,
    sessionId: String? = null,
    hostId: String? = null,
): BotChangeTimelineModel {
    val waiting = entry.outcome == null
    val safeBotName = visibleRequestSingleLine(entry.bot.name.ifBlank { YuyuStrings.t("Bot") })
    val actionTitle = when (entry.action) {
        BotChangeEntry.Action.CREATE -> YuyuStrings.tf("Create Bot %@", safeBotName)
        BotChangeEntry.Action.UPDATE -> YuyuStrings.tf("Update Bot %@", safeBotName)
        BotChangeEntry.Action.DELETE -> YuyuStrings.tf("Delete Bot %@", safeBotName)
        BotChangeEntry.Action.ROLE_EDIT -> YuyuStrings.tf("Update role for %@", safeBotName)
    }
    val proposerLine = entry.proposer?.botName?.takeIf { it.isNotBlank() }?.let { proposer ->
        YuyuStrings.tf("Proposed by %@", visibleRequestSingleLine(proposer))
    }
    val statusText = when (val out = entry.outcome) {
        null -> YuyuStrings.t("Waiting for confirmation")
        is BotChangeEntry.Outcome.Done -> YuyuStrings.t("Confirmed")
        BotChangeEntry.Outcome.Declined -> YuyuStrings.t("Declined")
        BotChangeEntry.Outcome.Expired -> YuyuStrings.t("Expired")
        BotChangeEntry.Outcome.Ended -> YuyuStrings.t("Ended")
        is BotChangeEntry.Outcome.Failed -> out.message.ifBlank { YuyuStrings.t("Failed") }
    }
    val statusTone = when (entry.outcome) {
        null -> BotChangeTimelineStatusTone.WAITING
        is BotChangeEntry.Outcome.Done -> BotChangeTimelineStatusTone.SUCCESS
        is BotChangeEntry.Outcome.Failed -> BotChangeTimelineStatusTone.DANGER
        else -> BotChangeTimelineStatusTone.MUTED
    }
    val grants = entry.bot.grants.orEmpty()
    val visibleGrants = grants.take(4).map { grant ->
        val display = resolveBotGrantDisplay(grant, grantLookup)
        BotChangeTimelineGrantRow(
            title = display.title,
            detail = display.detail,
            grant = grant,
        )
    }
    val extraGrantsCount = (grants.size - visibleGrants.size).coerceAtLeast(0)
    val missingLookup = botGrantsMissingLookup(grants, grantLookup)
    val unshownLegacyCreate = entry.action == BotChangeEntry.Action.CREATE &&
        entry.bot.grants == null && (
            entry.bot.authorizedHosts.orEmpty().isNotEmpty() ||
                entry.bot.targets.isNotEmpty() ||
                entry.bot.scope != PermissionScope.STANDARD
            )
    val canEditFirst = waiting &&
        hasEditHandler &&
        entry.action == BotChangeEntry.Action.CREATE &&
        entry.bot.ownTools.orEmpty().isEmpty() &&
        entry.bot.installedTools != false &&
        !entry.hasUnknownFieldDiff &&
        !unshownLegacyCreate
    val editPrefill = if (canEditFirst) {
        com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill(
            name = entry.bot.name,
            handle = entry.bot.handle,
            description = entry.bot.description,
            avatar = entry.bot.avatar,
            agentId = entry.bot.agentId,
            model = entry.bot.model,
            effort = entry.bot.effort,
            roleMarkdown = entry.bot.roleMarkdown.orEmpty(),
            grants = grants,
            changeRequestId = entry.id,
            changeSessionId = sessionId,
            changeHostId = hostId,
        )
    } else {
        null
    }
    return BotChangeTimelineModel(
        waiting = waiting,
        actionTitle = actionTitle,
        proposerLine = proposerLine,
        statusText = statusText,
        statusTone = statusTone,
        widerThanProposer = entry.proposer?.widerGrantIndices.orEmpty().isNotEmpty(),
        visibleGrants = visibleGrants,
        extraGrantsCount = extraGrantsCount,
        missingLookup = missingLookup,
        canEditFirst = canEditFirst,
        editPrefill = editPrefill,
    )
}
