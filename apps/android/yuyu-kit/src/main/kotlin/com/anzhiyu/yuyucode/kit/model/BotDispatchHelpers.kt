package com.anzhiyu.yuyucode.kit.model

import java.util.Locale

// ============================================================================
// Pure domain helpers for Bot quick dispatch target filtering, permission
// ceiling summaries, and detach-to-regular-session eligibility.
// ============================================================================

/** Single selectable `(computer, project)` target option for Bot quick dispatch. */
data class BotDispatchTargetOption(
    /** Null refers to the Bot's local Home Host. */
    val hostId: String?,
    val hostName: String,
    val platform: String,
    val online: Boolean,
    val isSelf: Boolean,
    val projectPath: String,
    val projectName: String,
    val agents: List<BotHostAgent> = emptyList(),
) {
    val id: String get() = "${hostId ?: "__self__"}::$projectPath"
}

/** Target computer and project authorization helpers matching host rules. */
object BotTargetAuthorization {

    /** Normalizes a host identifier so null, blank strings, and [homeHostId] map to null (Home Host). */
    fun normalizeHostId(hostId: String?, homeHostId: String? = null): String? {
        val trimmed = hostId?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        if (homeHostId != null && trimmed == homeHostId) return null
        return trimmed
    }

    /**
     * Normalizes a project path for comparison using the target host's platform rules.
     * Windows paths use backslashes and case-insensitive matching; POSIX paths are case-sensitive.
     */
    fun normalizeProjectPath(projectPath: String, platform: String): String {
        val trimmed = projectPath.trim()
        if (trimmed.isEmpty()) return ""
        if (isWindowsPlatform(platform)) {
            val cleaned = stripWindowsExtendedPrefix(trimmed).replace('/', '\\')
            if (cleaned.startsWith("\\\\")) {
                val rest = cleaned.substring(2)
                val parts = rest.split('\\')
                if (parts.size >= 2 && parts[0].isNotEmpty() && parts[1].isNotEmpty()) {
                    val tail = normalizeSegments(parts.drop(2), allowLeadingParent = false)
                    val joined = if (tail.isEmpty()) {
                        "\\\\${parts[0]}\\${parts[1]}"
                    } else {
                        "\\\\${parts[0]}\\${parts[1]}\\${tail.joinToString("\\")}"
                    }
                    return joined.lowercase(Locale.ROOT)
                }
            }
            if (cleaned.length >= 2 && cleaned[0].isAsciiLetter() && cleaned[1] == ':') {
                val drive = cleaned.substring(0, 2)
                val rest = cleaned.substring(2)
                val segments = normalizeSegments(rest.split('\\'), allowLeadingParent = false)
                val joined = if (segments.isEmpty()) "$drive\\" else "$drive\\${segments.joinToString("\\")}"
                return joined.lowercase(Locale.ROOT)
            }
            val isRooted = cleaned.startsWith("\\")
            val segments = normalizeSegments(cleaned.split('\\'), allowLeadingParent = !isRooted)
            val joined = if (isRooted) "\\${segments.joinToString("\\")}" else segments.joinToString("\\")
            return joined.lowercase(Locale.ROOT)
        }
        val isAbsolute = trimmed.startsWith("/")
        val segments = normalizeSegments(trimmed.split('/'), allowLeadingParent = !isAbsolute)
        return if (isAbsolute) "/${segments.joinToString("/")}" else segments.joinToString("/")
    }

    /** Extracts the folder basename of a project path using the target host's path separator. */
    fun projectBasename(projectPath: String, platform: String): String {
        val trimmed = projectPath.trim()
        if (trimmed.isEmpty()) return projectPath
        val isWindows = isWindowsPlatform(platform)
        var cleaned = if (isWindows) {
            stripWindowsExtendedPrefix(trimmed).replace('/', '\\')
        } else {
            trimmed
        }
        val separator = if (isWindows) '\\' else '/'
        while (cleaned.length > 1 && cleaned.last() == separator) {
            cleaned = cleaned.dropLast(1)
        }
        if (cleaned.isEmpty()) return projectPath
        val lastIndex = cleaned.lastIndexOf(separator)
        if (lastIndex >= 0) {
            val tail = cleaned.substring(lastIndex + 1)
            return tail.ifEmpty { cleaned }
        }
        return cleaned
    }

    /**
     * Resolves a Bot's explicit per-host authorization rules.
     * Returns null only for legacy unrestricted Bots (`authorizedHosts == null` with `targetMode == All`,
     * or an older host payload omitting both `authorizedHosts` and `targetMode` while `targets` is empty).
     */
    fun effectiveAuthorizedHosts(
        bot: BotView,
        homeHostId: String? = null,
    ): List<BotAuthorizedHost>? {
        val explicit = bot.authorizedHosts
        if (explicit != null) {
            return normalizeAuthorizedHosts(explicit, homeHostId)
        }
        return when (bot.targetMode) {
            BotTargetMode.Local -> listOf(
                BotAuthorizedHost(
                    hostId = null,
                    projectMode = BotHostProjectMode.ALL_PROJECTS,
                    projects = emptyList(),
                ),
            )
            BotTargetMode.All -> null
            BotTargetMode.Selected -> groupLegacyTargets(bot.targets, homeHostId)
            null, is BotTargetMode.Other -> {
                if (bot.targets.isEmpty()) null else groupLegacyTargets(bot.targets, homeHostId)
            }
        }
    }

    /**
     * Filters discovered host targets down to computers and registered projects authorized for [bot].
     * Preserves Home Host first, followed by remote computers sorted by display name.
     * Offline remote hosts without a live project list retain their explicitly authorized projects
     * so users can still inspect offline status and queue `waiting_host` dispatches.
     */
    fun authorizedTargets(
        bot: BotView,
        allTargets: List<BotHostTarget>,
        homeHostId: String? = null,
    ): List<BotHostTarget> {
        val normalizedAll = deduplicatedTargets(allTargets, homeHostId)
        val rules = effectiveAuthorizedHosts(bot, homeHostId) ?: return sortTargets(normalizedAll)
        if (rules.isEmpty()) return emptyList()

        val rulesByHost = rules.associateBy { it.hostId }
        val authorized = mutableListOf<BotHostTarget>()
        val matchedHostIds = HashSet<String>()

        for (host in normalizedAll) {
            val key = if (host.isSelf) null else normalizeHostId(host.hostId, homeHostId)
            val rule = rulesByHost[key] ?: continue
            matchedHostIds += key ?: "__self__"

            if (rule.projectMode == BotHostProjectMode.ALL_PROJECTS) {
                authorized += host
                continue
            }
            if (rule.projects.isEmpty()) continue

            val allowedKeys = rule.projects
                .map { normalizeProjectPath(it.path, host.platform) }
                .filter { it.isNotEmpty() }
                .toHashSet()
            if (host.isSelf || host.online || host.projects.isNotEmpty()) {
                val projects = host.projects.filter {
                    normalizeProjectPath(it.path, host.platform) in allowedKeys
                }
                if (projects.isEmpty()) continue
                authorized += host.copy(projects = projects)
            } else {
                val projects = offlineAllowedProjects(rule.projects, host.platform)
                if (projects.isEmpty()) continue
                authorized += host.copy(projects = projects)
            }
        }

        // Keep explicitly authorized offline remote hosts that were not returned in the live snapshot.
        for (rule in rules) {
            val idKey = rule.hostId ?: "__self__"
            val remoteHostId = rule.hostId ?: continue
            if (idKey in matchedHostIds) continue
            if (rule.projectMode != BotHostProjectMode.SELECTED_PROJECTS) continue
            val projects = offlineAllowedProjects(rule.projects, platform = "linux")
            if (projects.isEmpty()) continue
            val fallbackName = rule.hostName?.trim()?.takeIf { it.isNotEmpty() } ?: remoteHostId
            authorized += BotHostTarget(
                hostId = remoteHostId,
                name = fallbackName,
                platform = "linux",
                online = false,
                isSelf = false,
                projects = projects,
            )
        }

        return sortTargets(authorized)
    }

    /** Returns paired remote computers from [allTargets] that are not currently authorized for [bot]. */
    fun unassignedRemoteHosts(
        bot: BotView,
        allTargets: List<BotHostTarget>,
        homeHostId: String? = null,
    ): List<BotHostTarget> {
        val normalizedAll = deduplicatedTargets(allTargets, homeHostId)
        val authorizedIds = authorizedTargets(bot, normalizedAll, homeHostId)
            .mapTo(HashSet()) { if (it.isSelf) "__self__" else (it.hostId ?: "__self__") }
        return sortTargets(
            normalizedAll.filter { host ->
                !host.isSelf && host.hostId != null && host.hostId !in authorizedIds
            },
        )
    }

    /** Flattens authorized targets into selectable `(computer, project)` options for quick dispatch. */
    fun dispatchOptions(
        bot: BotView,
        allTargets: List<BotHostTarget>,
        homeHostId: String? = null,
    ): List<BotDispatchTargetOption> {
        val options = mutableListOf<BotDispatchTargetOption>()
        for (host in authorizedTargets(bot, allTargets, homeHostId)) {
            val hostId = if (host.isSelf) null else host.hostId
            for (project in host.projects) {
                options += BotDispatchTargetOption(
                    hostId = hostId,
                    hostName = host.name,
                    platform = host.platform,
                    online = host.online,
                    isSelf = host.isSelf,
                    projectPath = project.path,
                    projectName = project.name.ifEmpty { projectBasename(project.path, host.platform) },
                    agents = host.agents,
                )
            }
        }
        return options
    }

    /**
     * Derives a valid non-empty task title (at most 160 characters) for `bots.dispatch`.
     * Uses the user's explicit title when non-empty; otherwise extracts the first non-empty line of [prompt].
     */
    fun derivedTaskTitle(title: String, prompt: String, maxDerivedChars: Int = 72): String {
        val cleanTitle = title.trim()
        if (cleanTitle.isNotEmpty()) {
            return cleanTitle.take(160)
        }
        val firstLine = prompt
            .lineSequence()
            .map { it.trim() }
            .firstOrNull { it.isNotEmpty() }
            .orEmpty()
        val collapsed = firstLine.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        if (collapsed.isEmpty()) return ""
        val limit = maxDerivedChars.coerceIn(16, 160)
        if (collapsed.length <= limit) return collapsed
        return collapsed.take(limit - 3).trimEnd() + "..."
    }

    private fun isWindowsPlatform(platform: String): Boolean {
        val lower = platform.trim().lowercase(Locale.ROOT)
        return lower == "win32" || lower == "windows" || lower.startsWith("win")
    }

    private fun Char.isAsciiLetter(): Boolean = (this in 'a'..'z') || (this in 'A'..'Z')

    private fun stripWindowsExtendedPrefix(value: String): String = when {
        value.startsWith("\\\\?\\UNC\\") -> "\\\\" + value.substring(8)
        value.startsWith("\\\\?\\") -> value.substring(4)
        else -> value
    }

    private fun normalizeSegments(rawSegments: List<String>, allowLeadingParent: Boolean): List<String> {
        val out = mutableListOf<String>()
        for (part in rawSegments) {
            if (part.isEmpty() || part == ".") continue
            if (part == "..") {
                if (out.isNotEmpty() && out.last() != "..") {
                    out.removeAt(out.lastIndex)
                } else if (allowLeadingParent) {
                    out += ".."
                }
                continue
            }
            out += part
        }
        return out
    }

    private fun normalizeAuthorizedHosts(
        hosts: List<BotAuthorizedHost>,
        homeHostId: String?,
    ): List<BotAuthorizedHost> {
        val order = mutableListOf<String?>()
        val byHost = HashMap<String?, BotAuthorizedHost>()

        for (raw in hosts) {
            val hostId = normalizeHostId(raw.hostId, homeHostId)
            val cleanHostName = raw.hostName?.trim()?.takeIf { it.isNotEmpty() }
            val cleanProjects = mutableListOf<BotAuthorizedProject>()
            if (raw.projectMode == BotHostProjectMode.SELECTED_PROJECTS) {
                val seen = HashSet<String>()
                for (proj in raw.projects) {
                    val cleanPath = proj.path.trim()
                    if (cleanPath.isEmpty() || !seen.add(cleanPath)) continue
                    val cleanName = proj.name?.trim()?.takeIf { it.isNotEmpty() }
                    cleanProjects += BotAuthorizedProject(path = cleanPath, name = cleanName)
                }
            }

            val existing = byHost[hostId]
            if (existing != null) {
                if (existing.projectMode == BotHostProjectMode.ALL_PROJECTS ||
                    raw.projectMode == BotHostProjectMode.ALL_PROJECTS
                ) {
                    byHost[hostId] = BotAuthorizedHost(
                        hostId = hostId,
                        hostName = cleanHostName ?: existing.hostName,
                        projectMode = BotHostProjectMode.ALL_PROJECTS,
                        projects = emptyList(),
                    )
                } else {
                    val merged = existing.projects.toMutableList()
                    val seen = merged.mapTo(HashSet()) { it.path }
                    for (proj in cleanProjects) {
                        if (seen.add(proj.path)) merged += proj
                    }
                    byHost[hostId] = BotAuthorizedHost(
                        hostId = hostId,
                        hostName = cleanHostName ?: existing.hostName,
                        projectMode = BotHostProjectMode.SELECTED_PROJECTS,
                        projects = merged,
                    )
                }
            } else {
                order += hostId
                byHost[hostId] = BotAuthorizedHost(
                    hostId = hostId,
                    hostName = cleanHostName,
                    projectMode = raw.projectMode,
                    projects = if (raw.projectMode == BotHostProjectMode.ALL_PROJECTS) emptyList() else cleanProjects,
                )
            }
        }

        return order.mapNotNull { byHost[it] }
    }

    private fun groupLegacyTargets(
        targets: List<BotTargetRef>,
        homeHostId: String?,
    ): List<BotAuthorizedHost> {
        val order = mutableListOf<String?>()
        val grouped = HashMap<String?, MutableList<BotAuthorizedProject>>()
        for (ref in targets) {
            val cleanPath = ref.projectPath.trim()
            if (cleanPath.isEmpty()) continue
            val hostId = normalizeHostId(ref.hostId, homeHostId)
            if (!grouped.containsKey(hostId)) order += hostId
            grouped.getOrPut(hostId) { mutableListOf() }
                .add(BotAuthorizedProject(path = cleanPath, name = ref.projectName))
        }
        return normalizeAuthorizedHosts(
            order.map { hostId ->
                BotAuthorizedHost(
                    hostId = hostId,
                    projectMode = BotHostProjectMode.SELECTED_PROJECTS,
                    projects = grouped[hostId].orEmpty(),
                )
            },
            homeHostId,
        )
    }

    private fun deduplicatedTargets(
        targets: List<BotHostTarget>,
        homeHostId: String?,
    ): List<BotHostTarget> {
        val seen = HashSet<String>()
        val out = mutableListOf<BotHostTarget>()
        for (target in targets) {
            val normalizedId = if (target.isSelf) null else normalizeHostId(target.hostId, homeHostId)
            val key = normalizedId ?: "__self__"
            if (!seen.add(key)) continue
            out += target.copy(hostId = normalizedId, isSelf = normalizedId == null)
        }
        return out
    }

    private fun offlineAllowedProjects(
        projects: List<BotAuthorizedProject>,
        platform: String,
    ): List<BotHostProject> {
        val seen = HashSet<String>()
        val out = mutableListOf<BotHostProject>()
        for (proj in projects) {
            val key = normalizeProjectPath(proj.path, platform)
            if (key.isEmpty() || !seen.add(key)) continue
            val name = proj.name?.trim()?.takeIf { it.isNotEmpty() } ?: projectBasename(proj.path, platform)
            out += BotHostProject(path = proj.path, name = name)
        }
        return out
    }

    private fun sortTargets(targets: List<BotHostTarget>): List<BotHostTarget> =
        targets.sortedWith(
            compareByDescending<BotHostTarget> { it.isSelf }
                .thenBy { it.name.lowercase(Locale.ROOT) },
        )
}

/** 用于派发 UI 展示的 Bot 权限上限与可选运行限额摘要。 */
data class BotPermissionCapInfo(
    val level: PermissionScope.Level,
    val webAllowed: Boolean,
    val maxConcurrent: Int?,
    val maxDaily: Int?,
    val todayCount: Int,
    val activeCount: Int,
    val timeLimitMinutes: Int?,
    val isPaused: Boolean,
) {
    sealed class DispatchBlocker {
        data object Paused : DispatchBlocker()
        data class DailyLimitReached(val limit: Int) : DispatchBlocker()
    }

    constructor(bot: BotView) : this(
        scope = bot.scope,
        limits = bot.limits,
        todayCount = bot.todayCount,
        activeCount = bot.activeCount,
        paused = bot.paused,
    )

    constructor(
        scope: PermissionScope,
        limits: BotLimits,
        todayCount: Int = 0,
        activeCount: Int = 0,
        paused: Boolean = false,
    ) : this(
        level = scope.level,
        webAllowed = scope.web,
        maxConcurrent = limits.maxConcurrent,
        maxDaily = limits.maxDaily,
        todayCount = maxOf(0, todayCount),
        activeCount = maxOf(0, activeCount),
        timeLimitMinutes = limits.timeLimitMinutes,
        isPaused = paused,
    )

    /** True when dispatched work sessions may edit files within authorized projects. */
    val canEditFiles: Boolean get() = level != PermissionScope.Level.READ

    /** True when dispatched work sessions may run terminal commands within authorized projects. */
    val canRunCommands: Boolean get() = level == PermissionScope.Level.COMMANDS

    /** Every Bot permission ceiling enforces project boundaries and prompts inside Kettu beyond its cap. */
    val requiresApprovalOutsideCap: Boolean get() = true

    /** 距离每日派发上限还剩余的次数；未设置每日上限（maxDaily == null）时返回 null。 */
    val remainingDailyDispatches: Int?
        get() = maxDaily?.let { maxOf(0, it - todayCount) }

    /** 仅在设置了每日上限且今日计数已达到或超过上限时返回 true。 */
    val isDailyLimitReached: Boolean
        get() = maxDaily != null && todayCount >= maxDaily

    /** 阻止立即派发的主要原因（若有）。 */
    val dispatchBlocker: DispatchBlocker?
        get() {
            if (isPaused) return DispatchBlocker.Paused
            val dailyCap = maxDaily
            if (dailyCap != null && todayCount >= dailyCap) {
                return DispatchBlocker.DailyLimitReached(limit = dailyCap)
            }
            return null
        }

    /** True when neither pause state nor daily dispatch limits block dispatching. */
    val canDispatch: Boolean get() = dispatchBlocker == null

    /** Canonical English label for the permission ceiling level. */
    val canonicalLevelTitle: String
        get() = when (level) {
            PermissionScope.Level.READ -> "Read only"
            PermissionScope.Level.EDIT -> "Edit project files"
            PermissionScope.Level.COMMANDS -> "Edit & run commands"
        }

    /** Compact English label for badges and chips. */
    val canonicalCompactLabel: String
        get() = when (level) {
            PermissionScope.Level.READ -> "Read only"
            PermissionScope.Level.EDIT -> "Edit files"
            PermissionScope.Level.COMMANDS -> "Edit & cmds"
        }
}

/**
 * Eligibility rules for promoting a Bot work session into a regular project session (`bots.detachSession`).
 * Only created work sessions running on the Bot's own Home Host are eligible.
 */
object BotSessionDetachPolicy {

    /** True when [targetHostId] refers to the Bot's own Home Host (null, blank, or equal to [homeHostId]). */
    fun isOnBotHost(targetHostId: String?, homeHostId: String): Boolean {
        val trimmed = targetHostId?.trim().orEmpty()
        if (trimmed.isEmpty()) return true
        return trimmed == homeHostId
    }

    /**
     * Determines whether a Bot work session can be moved to regular project sessions via `bots.detachSession`.
     * - Requires a non-empty [sessionId].
     * - Requires the work session to run on the Bot's Home Host.
     * - If a cached [sessionSummary] is available, requires `isBotWork` (already detached sessions return false).
     * - Otherwise falls back to checking that [requestArchivedAt] is null.
     */
    fun isEligible(
        sessionId: String?,
        targetHostId: String?,
        homeHostId: String,
        sessionSummary: SessionSummary? = null,
        requestArchivedAt: Double? = null,
    ): Boolean {
        val sid = sessionId?.trim().orEmpty()
        if (sid.isEmpty()) return false
        if (!isOnBotHost(targetHostId, homeHostId)) return false
        if (sessionSummary != null) return sessionSummary.isBotWork
        return requestArchivedAt == null
    }

    /** Convenience check for a Home Host [BotRequest] ledger record. */
    fun isEligible(
        request: BotRequest,
        homeHostId: String,
        sessionSummary: SessionSummary? = null,
    ): Boolean = isEligible(
        sessionId = request.sessionId,
        targetHostId = request.targetHostId,
        homeHostId = homeHostId,
        sessionSummary = sessionSummary,
        requestArchivedAt = request.archivedAt,
    )

    /** Convenience check for a [BotDispatchEntry] thread card merged with its optional live [BotRequest]. */
    fun isEligible(
        entry: BotDispatchEntry,
        liveRequest: BotRequest? = null,
        homeHostId: String,
        sessionSummary: SessionSummary? = null,
    ): Boolean = isEligible(
        sessionId = liveRequest?.sessionId ?: entry.sessionId,
        targetHostId = liveRequest?.targetHostId ?: entry.targetHostId,
        homeHostId = homeHostId,
        sessionSummary = sessionSummary,
        requestArchivedAt = liveRequest?.archivedAt,
    )
}
