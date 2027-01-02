package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts.Relay as RelayResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class RdNodeRef internal constructor(grant: RdRelayGrant) {
    val id = grant.id
    internal val authorization = grant.authorization
    fun sameRoute(other: RdNodeRef?) = authorization === other?.authorization
    private val pin = grant.pin
    private val generation = grant.generation
    internal fun matches(grant: RdRelayGrant) = id == grant.id && pin == grant.pin && generation == grant.generation
}

const val RD_APPROVAL_TIMEOUT_MS: Long = 120_000L

/** Supplied only by a single viewer. Consent may suspend until the user answers. */
class RdRelayRequest(
    val viewerId: String,
    val consent: (suspend (String) -> Boolean)?,
    val languageTag: String = Locale.getDefault().toLanguageTag(),
    val purpose: String? = null,
    val consentTimeoutMs: Long = RD_APPROVAL_TIMEOUT_MS,
    val lost: (HostRpcException) -> Unit,
) {
    internal var trace: RdDesktopTrace? = null
    internal var lastNode: RdNodeRef? = null
    internal var switchTo: RdNodeRef? = null
    internal var lastWay: RdWay? = null
    internal var nowMs: () -> Long = { System.nanoTime() / 1_000_000 }
    internal var accept: suspend (ClientDataLane) -> Boolean = { true }

    init {
        require(purpose == null || purpose == COMPUTER_LIVE_FEATURE)
    }
}

/** A node can be tried more than once, but a yes applies only to that exact grant. */
internal class RdNodeAttempt(
    private val request: RdRelayRequest,
    private val dial: RdViewerDial<ClientDataLane>,
) {
    var viewerId = request.viewerId
    var broken = false
    @Volatile var taken = false
    private var agreed: RdRelayGrant? = null

    fun begin(again: Boolean) {
        if (again) viewerId = RemoteDesktopBinarySession.generateViewerId()
        broken = false
    }

    suspend fun approve(grant: RdRelayGrant, valid: () -> Boolean, ask: suspend () -> Boolean): Boolean {
        if (agreed?.sameRoute(grant) == true) return true
        return dial.ask {
            check(valid())
            ask().also { if (it && valid()) agreed = grant }
        }
    }
}

internal val rdSocketClient by lazy {
    OkHttpRelaySocket.defaultOkHttpClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .build()
}

internal fun openRdRelaySocket(url: String, pin: String): RelaySocket =
    OkHttpRelaySocket(url, pin, rdSocketClient)

/** The capability probe has no Authorization header and never follows redirects. */
internal suspend fun probeRdRelay(url: String, pin: String): Boolean {
    val request = Request.Builder().url(url).get().build()
    return Discovery.buildHttpClient(pin).executeCancellable(request) { response ->
        val body = response.body ?: return@executeCancellable false
        if (response.code != 200 || body.source().request(16_385L)) return@executeCancellable false
        RelayInfo.fromJsonBytes(body.bytes())?.features?.contains(RD_RELAY_FEATURE) == true
    }
}

internal fun rdRelayFailure(error: Throwable): RelayResult {
    val closed = (error as? RelaySocketClosedException) ?: error.cause as? RelaySocketClosedException
    return when (closed?.code) {
        4430 -> RelayResult.BUSY
        4431 -> RelayResult.ACCOUNT_LIMIT
        4401, 4403 -> RelayResult.FORBIDDEN
        else -> RelayResult.NODE_FAILED
    }
}

internal fun rdPreparedRefusal(reason: String): RelayResult = when (reason) {
    "signed-out" -> RelayResult.HOST_SIGNED_OUT
    "policy" -> RelayResult.HOST_DISABLED
    "forbidden" -> RelayResult.FORBIDDEN
    "busy" -> RelayResult.BUSY
    "account-limit" -> RelayResult.ACCOUNT_LIMIT
    "approval-timeout" -> RelayResult.APPROVAL_TIMEOUT
    else -> RelayResult.NODE_FAILED
}

/** Only a locally validated node grant may reach either credential-bearing message. */
internal class RdRelayDial(
    private val probe: suspend (String, String) -> Boolean,
    private val open: (String, String) -> RelaySocket,
    private val current: (RdRelayGrant) -> Boolean,
    private val renew: suspend (RdRelayGrant, Boolean) -> RdRelayGrant?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private fun valid(grant: RdRelayGrant): Boolean = grant.validForDial(now()) && current(grant)

    suspend fun connect(
        hostId: String,
        initial: RdRelayGrant,
        timeoutMs: Long,
    ): Pair<RelaySocket, RdRelayGrant> {
        check(Relay.isHostId(hostId))
        var grant = initial
        repeat(2) { attempt ->
            currentCoroutineContext().ensureActive()
            check(valid(grant))
            val capable = withTimeoutOrNull(timeoutMs) { probe(grant.url + "/v1", grant.pin) }
            currentCoroutineContext().ensureActive()
            check(capable == true && valid(grant))
            val path = "/v1/rd/hosts/$hostId/connect"
            val socket = open(checkNotNull(Relay.socketUrl(grant.url, path)), grant.pin)
            try {
                val joined = withTimeoutOrNull(minOf(timeoutMs, grant.expiresAtMs - now())) {
                    socket.open()
                    currentCoroutineContext().ensureActive()
                    check(valid(grant))
                    socket.send(RelaySocketMessage.Text(jsonObj("type" to "connect", "token" to grant.token).toString()))
                    val reply = socket.receive() as? RelaySocketMessage.Text
                    reply != null && Relay.isJoined(reply.text)
                }
                currentCoroutineContext().ensureActive()
                check(joined == true && valid(grant))
                return socket to grant
            } catch (error: Throwable) {
                socket.close()
                if (attempt != 0 || error !is RelaySocketClosedException || rdRelayFailure(error) != RelayResult.FORBIDDEN) {
                    throw error
                }
                currentCoroutineContext().ensureActive()
                val fresh = withTimeoutOrNull(15_000L) { renew(grant, true) }
                if (fresh == null || !grant.sameRoute(fresh) || fresh.token == grant.token || !valid(fresh)) throw error
                grant = fresh
            }
        }
        error("No remaining Desktop relay attempts")
    }

    /** Renew on the joined connect socket. The old expiry is a hard deadline, including refresh time. */
    suspend fun maintain(socket: RelaySocket, grant: AtomicReference<RdRelayGrant>) {
        while (true) {
            val previous = grant.get()
            delay((previous.expiresAtMs - now() - 60_000L).coerceAtLeast(0L))
            if (!valid(previous)) return
            val next = withTimeoutOrNull(minOf(15_000L, previous.expiresAtMs - now())) {
                renew(previous, false)
            }
            currentCoroutineContext().ensureActive()
            if (next == null) {
                // A withdrawal still cancels the lane through the independent catalog watcher.
                if (valid(previous)) delay((previous.expiresAtMs - now()).coerceAtLeast(0L))
                return
            }
            if (previous.expiresAtMs <= now() || !previous.sameRoute(next) || !valid(next) ||
                next.expiresAtMs <= previous.expiresAtMs || next.token == previous.token
            ) return
            socket.send(RelaySocketMessage.Text(jsonObj("type" to "token", "token" to next.token).toString()))
            grant.set(next)
        }
    }
}

/** Each paired viewer reserves a desktop pair with optional sound and images or one bidirectional window stream. */
internal class RdRelayTransport(
    socket: RelaySocket,
    val binding: RdRelayBinding,
    val nodeName: String,
    private val lost: (RelayResult) -> Unit,
) : Transport by RelayTransport(socket) {
    @Volatile var closeCode: Int? = null
        private set
    var nodeRef: RdNodeRef? = null
    private var controlReserved = false
    private var videoReserved = false
    private val window = if (binding.purpose == COMPUTER_LIVE_FEATURE) ComputerLiveStreamScope(binding.viewerId) else null

    @Synchronized
    fun reserveStream(target: LaneTarget, meta: JsonObject?) {
        if (window != null) return window.reserve(target, meta)
        if (target is LaneTarget.Plugin && target.pluginId == RemoteDesktopBinaryConstants.PLUGIN_ID &&
            meta.str("viewerId") == binding.viewerId
        ) {
            when (target.channel) {
                RemoteDesktopBinaryConstants.CONTROL_CHANNEL -> if (!controlReserved) {
                    controlReserved = true
                    return
                }
                RemoteDesktopBinaryConstants.CLIP_CHANNEL,
                RemoteDesktopBinaryConstants.AUDIO_CHANNEL -> if (videoReserved &&
                    meta == jsonObj("viewerId" to binding.viewerId, "v" to 1)
                ) return
                RemoteDesktopBinaryConstants.VIDEO_CHANNEL -> if (controlReserved && !videoReserved) {
                    videoReserved = true
                    return
                }
            }
        }
        throw HostRpcException(
            "forbidden",
            "Stream is outside this viewer's dedicated connection",
            reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN,
        )
    }

    @Synchronized
    fun pairEnded(activeCount: Int): Boolean = activeCount == 0 || (videoReserved && activeCount < 2)

    fun reportClosed(error: Throwable) {
        if (error is CancellationException) return
        closeCode = ((error as? RelaySocketClosedException) ?: error.cause as? RelaySocketClosedException)?.code
        lost(rdRelayFailure(error))
    }
}

internal suspend fun dialRdRelay(
    via: RemoteChannel,
    ctx: RemoteChannel.DataLaneContext,
    request: RdRelayRequest,
    deviceKey: NoiseKeyPair,
    attempts: DataLaneAttempts,
    p2pReason: P2pFailureReason,
    retryAfterMs: Int?,
    timeoutMs: Long,
    onStage: ((ClientDataLane.DialStage) -> Unit)?,
    onEnded: (() -> Unit)?,
    node: RdNodeAttempt? = null,
): ClientDataLane? {
    val approve = request.consent ?: return null
    val session = ctx.rdSession ?: return null
    val relay = ctx.host.relay ?: return null
    val access = ctx.relay ?: return null
    val catalog = access.regions ?: return null
    fun unavailable(reason: String): ClientDataLane? {
        if (request.purpose == COMPUTER_LIVE_FEATURE) {
            throw HostRpcException(
                "restricted", "Window relay unavailable", reason = reason,
                dataLaneAttempts = attempts, p2pReason = p2pReason, retryAfterMs = retryAfterMs,
            )
        }
        return null
    }
    val account = ctx.client.account?.takeIf(::isAccountId) ?: return unavailable("signed-out")
    if (ctx.host.wasRemoved || !Relay.isHostId(relay.id) ||
        !request.viewerId.matches(Regex("[A-Za-z0-9_-]{1,128}"))
    ) return null
    var bindingForCheck: RdRelayBinding? = null
    fun current() = if (request.purpose == COMPUTER_LIVE_FEATURE) via.computerLiveCurrent(ctx)
        else bindingForCheck?.let { via.rdNodeCurrent(ctx, it) } ?: via.rdCurrent(ctx)
    fun allowed() = current() && access.allowed() && access.isSignedIn() &&
        catalog.rdAccountCurrent(account) && catalog.allowsRdRelay(ctx.host.id, relay)
    if (!current()) return unavailable("host_offline")
    if (!access.isSignedIn()) return unavailable("signed-out")
    if (!allowed()) return unavailable("policy")
    if (ctx.host.accountId != null && ctx.host.accountId != account) {
        throw ClientDataLane.officialRelayRestrictedError(
            p2pReason, retryAfterMs, attempts.copy(relay = RelayResult.FORBIDDEN),
        )
    }
    val offered = try {
        withTimeoutOrNull(15_000L) { catalog.rdGrant(last = request.switchTo ?: request.lastNode) }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    } ?: return unavailable("no_rd_node")
    // An explicit switch cannot substitute a fallback or a reissued route with the same ID.
    request.switchTo?.let { if (it.authorization !== offered.authorization) return unavailable("no_rd_node") }
    request.trace?.step(RdDesktopTrace.Stage.GRANT)
    if (!allowed() || !offered.validForDial() || !catalog.isRdGrantCurrent(offered)) return null
    val name = RelayRegions.localizedName(offered.name, offered.names, request.languageTag)
    fun failure(reason: RelayResult) = ClientDataLane.officialRelayRestrictedError(
        p2pReason,
        retryAfterMs,
        attempts.copy(relay = reason, nodeName = name, maxStreams = offered.maxStreams),
    )
    if (via.dataLaneContext().rdSession !== session) return null
    if (!ctx.supportsDataLane || RD_RELAY_FEATURE !in ctx.hostFeatures) throw failure(RelayResult.UNSUPPORTED)

    val binding = RdRelayBinding(offered.id, offered.generation, node?.viewerId ?: request.viewerId, request.purpose)
    bindingForCheck = binding
    val grant = AtomicReference(offered)
    val active = AtomicReference<ClientDataLane?>()
    val lifetime = SupervisorJob()
    val scope = CoroutineScope(lifetime + Dispatchers.Default)
    val reported = AtomicBoolean(false)
    fun lost(reason: RelayResult) {
        if (node?.taken != false && reported.compareAndSet(false, true)) runCatching { request.lost(failure(reason)) }
    }
    fun release() {
        lifetime.cancel()
        via.cancelRdRelay(binding)
    }
    var handedOff = false
    try {
        val opened = coroutineScope {
            val pending = coroutineContext.job
            fun revoked() {
                active.get()?.let {
                    val reason = when {
                        request.purpose != COMPUTER_LIVE_FEATURE -> RelayResult.NODE_FAILED
                        !access.isSignedIn() -> RelayResult.HOST_SIGNED_OUT
                        !access.allowed() || !catalog.allowsRdRelay(ctx.host.id, relay) -> RelayResult.HOST_DISABLED
                        else -> RelayResult.NODE_FAILED
                    }
                    if (!it.isClosed) lost(reason)
                    it.endDesktop(withdrawn = true)
                }
                pending.cancel()
            }
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                catalog.changes().collect {
                    if (!allowed() || !catalog.isRdGrantCurrent(grant.get())) revoked()
                }
            }
            if (!allowed() || !catalog.isRdGrantCurrent(offered)) return@coroutineScope null
            via.openRdRelay(binding, session)
            suspend fun ask() = withTimeoutOrNull(request.consentTimeoutMs) { approve(name) }
                ?: throw failure(RelayResult.APPROVAL_TIMEOUT)
            fun valid() = allowed() && offered.validForDial() && catalog.isRdGrantCurrent(offered)
            val consent = catalog.rdConsent
            val remembered = consent?.approved(account, offered) == true
            val accepted = remembered || (node?.approve(offered, ::valid, ::ask) ?: ask())
            request.trace?.step(RdDesktopTrace.Stage.CONSENT)
            if (!accepted) throw failure(RelayResult.DECLINED)
            coroutineContext.ensureActive()
            if (!current()) return@coroutineScope unavailable("host_offline")
            if (!valid()) return@coroutineScope null
            if (!remembered) consent?.remember(account, offered, ::valid)
            if (!valid()) return@coroutineScope null
            onStage?.invoke(ClientDataLane.DialStage.DIALING_RELAY)
            when (val reply = via.prepareRdRelay(binding, session, ::revoked)) {
                null -> Unit
                "unavailable" -> return@coroutineScope null
                else -> {
                    node?.broken = reply == "failed"
                    throw failure(rdPreparedRefusal(reply))
                }
            }
            request.trace?.step(RdDesktopTrace.Stage.PREPARE)
            // The notice and paired preparation can outlive the original catalog.
            val fresh = withTimeoutOrNull(15_000L) { catalog.rdGrant(offered) } ?: return@coroutineScope null
            if (!offered.sameRoute(fresh)) return@coroutineScope null
            val dial = RdRelayDial(
                probe = access.rdProbe,
                open = access.rdOpen,
                current = { allowed() && via.isRdRelayActive(binding) && catalog.isRdGrantCurrent(it) },
                renew = { previous, rejected -> catalog.renewRdGrant(previous, rejected) },
            )
            val (socket, connected) = dial.connect(relay.id, fresh, timeoutMs)
            request.trace?.step(RdDesktopTrace.Stage.NODE_JOIN)
            grant.set(connected)
            val transport = RdRelayTransport(socket, binding, name, ::lost)
            transport.nodeRef = RdNodeRef(connected)
            scope.launch {
                try {
                    dial.maintain(socket, grant)
                } catch (_: CancellationException) {
                    currentCoroutineContext().ensureActive()
                } catch (_: Exception) {
                    // Fail closed on network or credential errors.
                }
                revoked()
            }
            val lane = ClientDataLane.handshake(
                transport = transport,
                hostKey = ctx.host.publicKey,
                deviceKey = deviceKey,
                client = ctx.client,
                routeKind = DataLaneRouteKind.RD_RELAY,
                p2pFeature = false,
                desktop = node != null,
                welcomeTimeoutMs = if (node != null) 8000L else DataLaneConstants.WELCOME_TIMEOUT_MS,
                onEnded = {
                    release()
                    onEnded?.invoke()
                },
            )
            request.trace?.step(RdDesktopTrace.Stage.NODE_HELLO)
            active.set(lane)
            coroutineContext.ensureActive()
            check(!lane.isClosed && via.isRdRelayActive(binding) && allowed() && catalog.isRdGrantCurrent(grant.get()))
            if (node != null) {
                check(via.keepRdViewer(ctx, binding, lane.routeKind, lane::endDesktop))
                if (lane.isClosed) {
                    via.cancelRdRelay(binding)
                    return@coroutineScope null
                }
            }
            lane
        }
        currentCoroutineContext().ensureActive()
        handedOff = opened != null
        return opened
    } catch (cancelled: CancellationException) {
        currentCoroutineContext().ensureActive()
        throw failure(RelayResult.NODE_FAILED)
    } catch (error: HostRpcException) {
        if (error.isOfficialRelayRestricted || error.reason == "update_host") throw error
        throw failure(if (error.code == "forbidden") RelayResult.FORBIDDEN else RelayResult.NODE_FAILED)
    } catch (error: Exception) {
        val code = ((error as? RelaySocketClosedException) ?: error.cause as? RelaySocketClosedException)?.code
        val left = code == 1000 || code == 4404
        if (node != null && left && "remote-desktop-replaces" !in ctx.hostFeatures && via.desktopAnswers(session)) {
            throw HostRpcException("forbidden", "Desktop ended", reason = "host_disconnected")
        }
        node?.broken = left || code == null || code !in 4400..4499
        throw failure(rdRelayFailure(error))
    } finally {
        if (!handedOff) {
            release()
            active.get()?.close()
        }
    }
}
