package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.kit.client.MarketplaceLinkResult
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.resolveMarketplaceLink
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

    /** Whether this host is still connecting, which is not the same as offline, see [HostModel.isConnecting]. */
    val isConnecting: Boolean

    /** Whether this host is known to be offline. One not reached so far is not, see [HostModel.isOffline]. */
    val isOffline: Boolean
    val sessionIds: Set<String>

    /** Whether this host may have sessions [sessionIds] does not list yet, see [HostModel.sessionsPending]. */
    val sessionsPending: Boolean

    /** Has the session list read again, unless that is already under way. */
    fun readSessions()

    /** Returns true when this host currently holds [artifactId] (live or in trash). Throws when it does not answer. */
    suspend fun hasArtifact(artifactId: String): Boolean

    suspend fun lookupListing(link: YuyuLink.Marketplace): MarketplaceLinkResult
}

internal class HostModelLinkHandle(private val host: HostModel) : YuyuLinkHostHandle {
    override val id: String get() = host.id
    override val name: String get() = host.state.value.name
    override val isOnline: Boolean get() = host.isOnline
    override val isConnecting: Boolean get() = host.isConnecting
    override val isOffline: Boolean get() = host.isOffline
    override val sessionIds: Set<String>
        get() = host.state.value.sessions.mapTo(HashSet()) { it.id }
    override val sessionsPending: Boolean get() = host.sessionsPending

    override fun readSessions() = host.refreshIfIdle()

    override suspend fun lookupListing(link: YuyuLink.Marketplace) = host.client.resolveMarketplaceLink(link)

    override suspend fun hasArtifact(artifactId: String): Boolean {
        if (host.client.artifacts(deleted = false).any { it.id == artifactId }) return true
        val deleted = runCatching { host.client.artifacts(deleted = true) }.getOrNull()
        return deleted != null && deleted.any { it.id == artifactId }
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

/** How long a link waits for a computer to start to connect, as when the app has only just come back. */
private const val FIRST_HOST_WAIT_MS = 2_500L

/** How long a link waits for computers that are still connecting, about one try to connect. */
private const val CONNECTING_HOST_WAIT_MS = 10_000L

private const val LINK_POLL_MS = 100L

/**
 * Waits until [resolveYuyuLink] can tell where [link] leads, or for as long as that is worth it, and calls
 * [onWait] when it starts to. A session link waits for a computer that lists the session, or else for the
 * lists of all that may still have it. Provider and Marketplace links wait for a computer to connect. An artifact
 * link waits as it is resolved, since each computer has to be asked for the artifact.
 */
internal suspend fun awaitLinkHosts(
    link: YuyuLink?,
    hosts: () -> List<YuyuLinkHostHandle>,
    hostsInitialized: () -> Boolean = { true },
    onWait: () -> Unit = {},
) {
    if (link !is YuyuLink.Session && link !is YuyuLink.ProviderImport && link !is YuyuLink.Marketplace) return
    // The page of a session says itself how its computer is doing.
    if (link is YuyuLink.Session && link.hostId != null) return
    var waitedMs = 0L
    while (true) {
        val paired = hosts()
        val worthMs = when {
            link is YuyuLink.Marketplace && !hostsInitialized() -> CONNECTING_HOST_WAIT_MS
            paired.isEmpty() -> 0L
            link is YuyuLink.Session && paired.any { link.sessionId in it.sessionIds } -> 0L
            link is YuyuLink.Session && paired.any { it.sessionsPending } -> CONNECTING_HOST_WAIT_MS
            paired.any { it.isOnline } -> 0L
            paired.any { it.isConnecting } -> CONNECTING_HOST_WAIT_MS
            else -> FIRST_HOST_WAIT_MS
        }
        if (waitedMs >= worthMs) return
        if (waitedMs == 0L) {
            onWait()
            // A computer reads its list as it connects. One whose read failed would not try again by itself.
            if (link is YuyuLink.Session) {
                paired.filter { it.isOnline && it.sessionsPending }.forEach { it.readSessions() }
            }
        }
        delay(LINK_POLL_MS)
        waitedMs += LINK_POLL_MS
    }
}

/**
 * Resolves a `kettu://` URI against available paired computers.
 *
 * - Artifact links tapped inside a host-scoped screen belong to [preferredHostId].
 *   External artifact links try [hostFilter] first, then the other online computers. Those still
 *   connecting are waited for and asked too, after a call of [onWait].
 * - Session links open on the computer they name, or else on the one that lists the session.
 * - Produces specific, user-readable notices for invalid paths, offline hosts, missing artifacts,
 *   and other-computer/container mismatches. A session or an artifact is called missing only when
 *   no computer may still have it, see [awaitLinkHosts].
 */
internal suspend fun resolveYuyuLink(
    rawUri: String,
    hosts: () -> List<YuyuLinkHostHandle>,
    preferredHostId: String? = null,
    hostFilter: String? = null,
    otherAccountHostCount: Int = 0,
    onWait: () -> Unit = {},
): YuyuLinkResolution {
    val parsed = YuyuLink.parse(rawUri)
        ?: return YuyuLinkResolution.Notice("Unsupported Kettu link.")

    return when (parsed) {
        YuyuLink.OAuthCallback -> YuyuLinkResolution.OAuth(rawUri)
        is YuyuLink.Invalid -> invalidNotice(parsed.reason)
        is YuyuLink.Artifact -> resolveArtifactLink(
            link = parsed,
            hosts = { if (preferredHostId == null) hosts() else hosts().filter { it.id == preferredHostId } },
            preferredHostId = preferredHostId,
            hostFilter = hostFilter,
            otherAccountHostCount = if (preferredHostId == null) otherAccountHostCount else 0,
            onWait = onWait,
        )
        is YuyuLink.Session -> resolveSessionLink(
            link = parsed,
            hosts = hosts(),
            preferredHostId = preferredHostId,
            hostFilter = hostFilter,
            otherAccountHostCount = otherAccountHostCount,
        )
        is YuyuLink.Marketplace -> resolveMarketplaceLink(parsed, hosts(), preferredHostId ?: hostFilter, onWait)
        is YuyuLink.ProviderImport -> resolveProviderImportLink(
            link = parsed,
            hosts = hosts(),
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
    YuyuLink.InvalidReason.INVALID_MARKETPLACE_LINK ->
        YuyuLinkResolution.Notice("Invalid Marketplace link. Check the author and listing name.")
    YuyuLink.InvalidReason.INVALID_PROVIDER_IMPORT ->
        YuyuLinkResolution.Notice("Invalid provider import link.")
    YuyuLink.InvalidReason.UNKNOWN_ROUTE ->
        YuyuLinkResolution.Notice("Unsupported Kettu link.")
}

private suspend fun resolveMarketplaceLink(
    link: YuyuLink.Marketplace,
    hosts: List<YuyuLinkHostHandle>,
    preferredId: String?,
    onWait: () -> Unit,
): YuyuLinkResolution {
    val host = hosts.firstOrNull { it.id == preferredId && it.isOnline } ?: hosts.firstOrNull { it.isOnline }
        ?: return YuyuLinkResolution.Notice("Connect a computer to open this Marketplace listing.", canRetry = true)
    onWait()
    val answer = try {
        host.lookupListing(link)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        return YuyuLinkResolution.Notice("Couldn't read this listing", canRetry = true)
    }
    return when (answer) {
        is MarketplaceLinkResult.Found -> YuyuLinkResolution.OpenRoute(
            AppRoute.MarketItem(host.id, "community", answer.id),
        )
        MarketplaceLinkResult.Gone -> YuyuLinkResolution.Notice("Marketplace listing not found.")
        MarketplaceLinkResult.TakenDown -> YuyuLinkResolution.Notice("Taken down")
        MarketplaceLinkResult.Newer -> YuyuLinkResolution.Notice("Update on your computer")
    }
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
        val unanswered = preferred?.takeIf { !it.isOffline } ?: hosts.firstOrNull { !it.isOffline }
        if (unanswered != null) {
            return YuyuLinkResolution.Notice(
                messageKey = "Can't import this provider yet. %@ hasn't answered.",
                arg = unanswered.name,
                canRetry = true,
            )
        }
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
    hosts: () -> List<YuyuLinkHostHandle>,
    preferredHostId: String?,
    hostFilter: String?,
    otherAccountHostCount: Int,
    onWait: () -> Unit,
): YuyuLinkResolution {
    val placePath = link.place?.toPathString()
    val contextHostId = preferredHostId ?: hostFilter
    // The computers asked for the artifact so far, and whether they answered.
    val answered = HashMap<String, Boolean>()
    var waitedMs = 0L
    while (true) {
        val paired = hosts()
        if (paired.isEmpty()) {
            return YuyuLinkResolution.Notice("No computer connected. Pair a computer first to open this artifact.")
        }
        val online = paired.filter { it.isOnline }
        // One that dropped is asked again once it is back.
        answered.keys.retainAll(online.mapTo(HashSet()) { it.id })
        val found = askForArtifact(link.artifactId, online.filter { it.id !in answered }, contextHostId, answered)
        if (found != null) {
            val showSwitchNotice = contextHostId != null && found.id != contextHostId
            return YuyuLinkResolution.OpenRoute(
                route = AppRoute.Artifact(
                    hostId = found.id,
                    artifactId = link.artifactId,
                    initialPlace = placePath,
                ),
                noticeKey = if (showSwitchNotice) "Opened artifact from %@" else null,
                noticeArg = if (showSwitchNotice) found.name else null,
            )
        }
        val unanswered = paired.filter { !it.isOffline && answered[it.id] != true }
        val worthMs = when {
            // Some may have connected while others were asked.
            unanswered.any { it.isConnecting || it.isOnline && it.id !in answered } -> CONNECTING_HOST_WAIT_MS
            online.isEmpty() && preferredHostId == null -> FIRST_HOST_WAIT_MS
            else -> 0L
        }
        if (waitedMs >= worthMs) {
            return missingArtifactNotice(
                hosts = paired,
                unanswered = unanswered,
                preferredHost = paired.firstOrNull { it.id == contextHostId },
                otherAccountHostCount = otherAccountHostCount,
            )
        }
        if (waitedMs == 0L) onWait()
        delay(LINK_POLL_MS)
        waitedMs += LINK_POLL_MS
    }
}

/** Asks [hosts] for the artifact, notes in [answered] who did answer and returns the one that has it. */
private suspend fun askForArtifact(
    artifactId: String,
    hosts: List<YuyuLinkHostHandle>,
    contextHostId: String?,
    answered: MutableMap<String, Boolean>,
): YuyuLinkHostHandle? {
    // The active context host first so same-host links open with zero extra fan-out.
    val (context, others) = hosts.partition { it.id == contextHostId }
    for (group in listOf(context, others)) {
        val has = coroutineScope { group.map { async { probeArtifactSafely(it, artifactId) } }.awaitAll() }
        group.zip(has) { host, answer -> answered[host.id] = answer != null }
        group.getOrNull(has.indexOf(true))?.let { return it }
    }
    return null
}

private fun missingArtifactNotice(
    hosts: List<YuyuLinkHostHandle>,
    unanswered: List<YuyuLinkHostHandle>,
    preferredHost: YuyuLinkHostHandle?,
    otherAccountHostCount: Int,
): YuyuLinkResolution.Notice {
    if (unanswered.size == 1) {
        return YuyuLinkResolution.Notice(
            messageKey = "Can't open this artifact yet. %@ hasn't answered.",
            arg = unanswered.single().name,
            canRetry = true,
        )
    }
    if (unanswered.isNotEmpty()) {
        return YuyuLinkResolution.Notice(
            messageKey = "Can't open this artifact yet. Some computers haven't answered.",
            canRetry = true,
        )
    }
    if (preferredHost != null && !preferredHost.isOnline) {
        return YuyuLinkResolution.Notice(
            messageKey = "%@ is offline. Connect to open this artifact.",
            arg = preferredHost.name,
        )
    }
    if (hosts.none { it.isOnline }) {
        return YuyuLinkResolution.Notice("All computers are offline. Connect a computer to open this artifact.")
    }
    if (hosts.any { !it.isOnline }) {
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

    val pending = hosts.filter { it.sessionsPending || !it.isOnline && !it.isOffline }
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

/** Whether [host] has the artifact, or null when it did not answer. */
private suspend fun probeArtifactSafely(host: YuyuLinkHostHandle, artifactId: String): Boolean? =
    try {
        host.hasArtifact(artifactId)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        null
    }
