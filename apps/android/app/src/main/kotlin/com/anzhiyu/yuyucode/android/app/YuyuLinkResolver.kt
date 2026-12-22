package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.ProviderImportLink

/**
 * Lightweight host abstraction used by [resolveYuyuLink] so cross-host artifact and session
 * routing can be verified deterministically in unit tests without live channels.
 */
internal interface YuyuLinkHostHandle {
    val id: String
    val name: String
    val isOnline: Boolean
    val sessionIds: Set<String>

    /** Whether this host may have sessions [sessionIds] does not list yet, see [HostModel.sessionsPending]. */
    val sessionsPending: Boolean

    /** Has the session list read again, unless that is already under way. */
    fun readSessions()

    /** Returns true when this host currently holds [artifactId] (live or in trash). */
    suspend fun hasArtifact(artifactId: String): Boolean
}

internal class HostModelLinkHandle(private val host: HostModel) : YuyuLinkHostHandle {
    override val id: String get() = host.id
    override val name: String get() = host.state.value.name
    override val isOnline: Boolean get() = host.isOnline
    override val sessionIds: Set<String>
        get() = host.state.value.sessions.mapTo(HashSet()) { it.id }
    override val sessionsPending: Boolean get() = host.sessionsPending

    override fun readSessions() = host.refreshIfIdle()

    override suspend fun hasArtifact(artifactId: String): Boolean {
        val live = runCatching { host.client.artifacts(deleted = false) }.getOrNull()
        if (live != null && live.any { it.id == artifactId }) return true
        val deleted = runCatching { host.client.artifacts(deleted = true) }.getOrNull()
        if (deleted != null && deleted.any { it.id == artifactId }) return true
        return false
    }
}

/** Resolution outcome for an incoming or tapped `kettu://` link. */
internal sealed class YuyuLinkResolution {
    data class OpenRoute(
        val route: AppRoute,
        val noticeKey: String? = null,
        val noticeArg: String? = null,
    ) : YuyuLinkResolution()

    data class Notice(
        val messageKey: String,
        val arg: String? = null,
        /** The same link may well open in a moment. */
        val canRetry: Boolean = false,
    ) : YuyuLinkResolution()

    data class OpenProviderImport(
        val hostId: String,
        val draft: ProviderImportLink,
        val noticeKey: String? = null,
        val noticeArg: String? = null,
    ) : YuyuLinkResolution()

    data class OAuth(val rawUri: String) : YuyuLinkResolution()
}

/** How long a link waits for the first computer to connect, as when it is what started the app. */
private const val FIRST_HOST_WAIT_MS = 2_500L

/** How long a session link waits for computers that may still have the session, about one try to connect. */
private const val SESSION_LIST_WAIT_MS = 10_000L

private const val LINK_POLL_MS = 100L

/**
 * Waits until [resolveYuyuLink] can tell where [link] leads, or for as long as that is worth it. A session
 * link waits for a computer that lists the session, or else for the lists of all that may still have it,
 * and calls [onWait] when it starts to. Any other link waits for the first computer to connect.
 */
internal suspend fun awaitLinkHosts(
    link: YuyuLink?,
    hosts: () -> List<YuyuLinkHostHandle>,
    preferredHostId: String? = null,
    onWait: () -> Unit = {},
) {
    // An artifact link tapped on a computer's page is about that computer alone.
    if (preferredHostId != null && link is YuyuLink.Artifact) return
    // The page of a session says itself how its computer is doing.
    if (link is YuyuLink.Session && link.hostId != null) return
    var waitedMs = 0L
    while (true) {
        val paired = hosts()
        val worthMs = when {
            paired.isEmpty() -> 0L
            link is YuyuLink.Session && paired.any { link.sessionId in it.sessionIds } -> 0L
            link is YuyuLink.Session && paired.any { it.sessionsPending } -> SESSION_LIST_WAIT_MS
            paired.any { it.isOnline } -> 0L
            else -> FIRST_HOST_WAIT_MS
        }
        if (waitedMs >= worthMs) return
        if (waitedMs == 0L && link is YuyuLink.Session) {
            onWait()
            // A computer reads its list as it connects. One whose read failed would not try again by itself.
            paired.filter { it.isOnline && it.sessionsPending }.forEach { it.readSessions() }
        }
        delay(LINK_POLL_MS)
        waitedMs += LINK_POLL_MS
    }
}

/**
 * Resolves a `kettu://` URI against available paired computers.
 *
 * - Artifact links tapped inside a host-scoped screen belong to [preferredHostId].
 *   External artifact links try [hostFilter] first, then the other online computers.
 * - Session links open on the computer they name, or else on the one that lists the session.
 * - Produces specific, user-readable notices for invalid paths, offline hosts, missing artifacts,
 *   and other-computer/container mismatches. A session is called missing only when no computer
 *   may still have it, see [awaitLinkHosts].
 */
internal suspend fun resolveYuyuLink(
    rawUri: String,
    hosts: List<YuyuLinkHostHandle>,
    preferredHostId: String? = null,
    hostFilter: String? = null,
    otherAccountHostCount: Int = 0,
): YuyuLinkResolution {
    val parsed = YuyuLink.parse(rawUri)
        ?: return YuyuLinkResolution.Notice("Unsupported Kettu link.")

    return when (parsed) {
        YuyuLink.OAuthCallback -> YuyuLinkResolution.OAuth(rawUri)
        is YuyuLink.Invalid -> invalidNotice(parsed.reason)
        is YuyuLink.Artifact -> resolveArtifactLink(
            link = parsed,
            hosts = if (preferredHostId == null) hosts else hosts.filter { it.id == preferredHostId },
            preferredHostId = preferredHostId,
            hostFilter = hostFilter,
            otherAccountHostCount = if (preferredHostId == null) otherAccountHostCount else 0,
        )
        is YuyuLink.Session -> resolveSessionLink(
            link = parsed,
            hosts = hosts,
            preferredHostId = preferredHostId,
            hostFilter = hostFilter,
            otherAccountHostCount = otherAccountHostCount,
        )
        is YuyuLink.ProviderImport -> resolveProviderImportLink(
            link = parsed,
            hosts = hosts,
            preferredHostId = preferredHostId,
            hostFilter = hostFilter,
        )
    }
}

private fun invalidNotice(reason: YuyuLink.InvalidReason): YuyuLinkResolution.Notice = when (reason) {
    YuyuLink.InvalidReason.INVALID_ARTIFACT_ID,
    YuyuLink.InvalidReason.INVALID_ARTIFACT_PLACE,
    -> YuyuLinkResolution.Notice("Invalid artifact link.")
    YuyuLink.InvalidReason.INVALID_SESSION_ID ->
        YuyuLinkResolution.Notice("Invalid session link.")
    YuyuLink.InvalidReason.INVALID_PROVIDER_IMPORT ->
        YuyuLinkResolution.Notice("Invalid provider import link.")
    YuyuLink.InvalidReason.UNKNOWN_ROUTE ->
        YuyuLinkResolution.Notice("Unsupported Kettu link.")
}

private fun resolveProviderImportLink(
    link: YuyuLink.ProviderImport,
    hosts: List<YuyuLinkHostHandle>,
    preferredHostId: String?,
    hostFilter: String?,
): YuyuLinkResolution {
    if (hosts.isEmpty()) {
        return YuyuLinkResolution.Notice("No computer connected. Pair a computer first to import this provider.")
    }
    val contextHostId = preferredHostId ?: hostFilter
    val preferred = contextHostId?.let { id -> hosts.firstOrNull { it.id == id } }
    val target = when {
        preferred != null && preferred.isOnline -> preferred
        else -> hosts.firstOrNull { it.isOnline } ?: preferred ?: hosts.first()
    }
    if (!target.isOnline) {
        return YuyuLinkResolution.Notice(
            messageKey = "%@ is offline. Connect to import this provider.",
            arg = target.name,
        )
    }
    val switched = contextHostId != null && target.id != contextHostId
    return YuyuLinkResolution.OpenProviderImport(
        hostId = target.id,
        draft = link.draft,
        noticeKey = if (switched) "Importing on %@" else null,
        noticeArg = if (switched) target.name else null,
    )
}

private suspend fun resolveArtifactLink(
    link: YuyuLink.Artifact,
    hosts: List<YuyuLinkHostHandle>,
    preferredHostId: String?,
    hostFilter: String?,
    otherAccountHostCount: Int,
): YuyuLinkResolution {
    if (hosts.isEmpty()) {
        return YuyuLinkResolution.Notice("No computer connected. Pair a computer first to open this artifact.")
    }

    val placePath = link.place?.toPathString()
    val contextHostId = preferredHostId ?: hostFilter
    val preferredHost = contextHostId?.let { target -> hosts.firstOrNull { it.id == target } }

    // Probe the active context host first so same-host links open with zero extra fan-out.
    if (preferredHost != null && preferredHost.isOnline) {
        if (probeArtifactSafely(preferredHost, link.artifactId)) {
            return YuyuLinkResolution.OpenRoute(
                route = AppRoute.Artifact(
                    hostId = preferredHost.id,
                    artifactId = link.artifactId,
                    initialPlace = placePath,
                ),
            )
        }
    }

    val otherOnline = hosts.filter { it.isOnline && it.id != preferredHost?.id }
    val matchedOther = if (otherOnline.isNotEmpty()) {
        coroutineScope {
            otherOnline.map { candidate ->
                async {
                    if (probeArtifactSafely(candidate, link.artifactId)) candidate else null
                }
            }.awaitAll().firstOrNull { it != null }
        }
    } else {
        null
    }

    if (matchedOther != null) {
        val showSwitchNotice = contextHostId != null && matchedOther.id != contextHostId
        return YuyuLinkResolution.OpenRoute(
            route = AppRoute.Artifact(
                hostId = matchedOther.id,
                artifactId = link.artifactId,
                initialPlace = placePath,
            ),
            noticeKey = if (showSwitchNotice) "Opened artifact from %@" else null,
            noticeArg = if (showSwitchNotice) matchedOther.name else null,
        )
    }

    val anyOnline = hosts.any { it.isOnline }
    val anyOffline = hosts.any { !it.isOnline }

    if (preferredHost != null && !preferredHost.isOnline) {
        return YuyuLinkResolution.Notice(
            messageKey = "%@ is offline. Connect to open this artifact.",
            arg = preferredHost.name,
        )
    }
    if (!anyOnline) {
        return YuyuLinkResolution.Notice("All computers are offline. Connect a computer to open this artifact.")
    }
    if (anyOffline) {
        return YuyuLinkResolution.Notice("Artifact not found on connected computers. Some computers are offline.")
    }
    if (otherAccountHostCount > 0) {
        return YuyuLinkResolution.Notice(
            "Artifact not found on connected computers. It may belong to another computer or have been deleted.",
        )
    }
    if (hosts.size == 1) {
        return YuyuLinkResolution.Notice(
            messageKey = "Artifact not found on %@. It may have been deleted or created on another computer.",
            arg = hosts.first().name,
        )
    }
    return YuyuLinkResolution.Notice(
        "Artifact not found. It may have been deleted or created on another computer.",
    )
}

private fun resolveSessionLink(
    link: YuyuLink.Session,
    hosts: List<YuyuLinkHostHandle>,
    preferredHostId: String?,
    hostFilter: String?,
    otherAccountHostCount: Int,
): YuyuLinkResolution {
    if (hosts.isEmpty()) {
        return YuyuLinkResolution.Notice("No computer connected. Pair a computer first to open this session.")
    }

    val explicitHost = link.hostId?.let { id -> hosts.firstOrNull { it.id == id } }
    if (link.hostId != null && explicitHost == null) {
        return YuyuLinkResolution.Notice(
            "Session not found. Its computer is not paired on this device.",
        )
    }
    if (explicitHost != null) {
        return YuyuLinkResolution.OpenRoute(AppRoute.Session(SessionRef(explicitHost.id, link.sessionId)))
    }

    val contextHostId = preferredHostId ?: hostFilter
    val ordered = buildList {
        contextHostId?.let { id -> hosts.firstOrNull { it.id == id }?.let(::add) }
        hosts.filter { it.id != contextHostId }.forEach(::add)
    }

    val matched = ordered.firstOrNull { link.sessionId in it.sessionIds }
    if (matched != null) {
        val showSwitchNotice = contextHostId != null && matched.id != contextHostId
        return YuyuLinkResolution.OpenRoute(
            route = AppRoute.Session(SessionRef(matched.id, link.sessionId)),
            noticeKey = if (showSwitchNotice) "Opened session from %@" else null,
            noticeArg = if (showSwitchNotice) matched.name else null,
        )
    }

    val pending = hosts.filter { it.sessionsPending }
    if (pending.size == 1) {
        return YuyuLinkResolution.Notice(
            messageKey = "Can't open this session yet. %@ hasn't sent its list.",
            arg = pending.single().name,
            canRetry = true,
        )
    }
    if (pending.isNotEmpty()) {
        return YuyuLinkResolution.Notice(
            messageKey = "Can't open this session yet. Some computers haven't sent their lists.",
            canRetry = true,
        )
    }
    val preferredHost = contextHostId?.let { id -> hosts.firstOrNull { it.id == id } }
    if (preferredHost != null && !preferredHost.isOnline) {
        return YuyuLinkResolution.Notice(
            messageKey = "%@ is offline. Connect to open this session.",
            arg = preferredHost.name,
        )
    }
    if (hosts.none { it.isOnline }) {
        return YuyuLinkResolution.Notice("All computers are offline. Connect a computer to open this session.")
    }
    if (hosts.any { !it.isOnline } || otherAccountHostCount > 0) {
        return YuyuLinkResolution.Notice(
            "Session not found on connected computers. It may belong to another computer or have been deleted.",
        )
    }
    return YuyuLinkResolution.Notice("Session not found. It may have been deleted or created on another computer.")
}

private suspend fun probeArtifactSafely(host: YuyuLinkHostHandle, artifactId: String): Boolean =
    try {
        host.hasArtifact(artifactId)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        false
    }
