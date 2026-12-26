package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.computerLiveReasonCode
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Local results for one failed dial. These are never inferred from host error text. */
data class DataLaneAttempts(
    val direct: Direct,
    val p2p: P2p,
    val relay: Relay,
    val nodeName: String? = null,
    val maxStreams: Int? = null,
) {
    enum class Direct { NO_ADDRESS, FILTERED, UNREACHABLE, TIMED_OUT, HANDSHAKE_FAILED }
    enum class P2p { NO_CONTROL, UNSUPPORTED, NEGOTIATION_FAILED, HANDSHAKE_FAILED }
    enum class Relay {
        NO_ROUTE, FAILED, DECLINED, APPROVAL_TIMEOUT, BUSY, ACCOUNT_LIMIT, HOST_SIGNED_OUT, HOST_DISABLED,
        FORBIDDEN, UNSUPPORTED, NODE_FAILED,
    }
}

val RemoteChannel.DataLaneContext.supportsComputerLive: Boolean
    get() = supportsDataLane && COMPUTER_LIVE_FEATURE in hostFeatures

/** Only a known protocol reason or a local diagnostic can become a window status. */
val HostRpcException.computerLiveReason: String
    get() {
        computerLiveReasonCode(reason)?.takeUnless { it == "unknown" }?.let { return it }
        return when (dataLaneAttempts?.relay) {
            DataLaneAttempts.Relay.DECLINED -> "relay_declined"
            DataLaneAttempts.Relay.APPROVAL_TIMEOUT -> "relay_approval_timeout"
            DataLaneAttempts.Relay.BUSY -> "busy"
            DataLaneAttempts.Relay.ACCOUNT_LIMIT -> "account-limit"
            DataLaneAttempts.Relay.HOST_SIGNED_OUT -> "signed-out"
            DataLaneAttempts.Relay.FORBIDDEN -> "account_mismatch"
            DataLaneAttempts.Relay.HOST_DISABLED -> "policy"
            DataLaneAttempts.Relay.UNSUPPORTED -> "update_host"
            DataLaneAttempts.Relay.NODE_FAILED -> "host_offline"
            else -> when {
                isOfficialRelayRestricted -> "relay_restricted"
                code == "timeout" -> "host_timeout"
                code == "unsupported" -> "update_host"
                code == "forbidden" || code == "busy" -> code
                else -> "host_offline"
            }
        }
    }

/** A fresh lane serves just one subscribed viewer. A failed stream open consumes the reservation too. */
internal class ComputerLiveStreamScope(viewerId: String) {
    private val metadata = jsonObj("v" to 1, "viewerId" to viewerId)
    private val reserved = AtomicBoolean(false)

    fun reserve(target: LaneTarget, meta: JsonObject?) {
        if (target != LaneTarget.Core(CoreLaneService.COMPUTER_LIVE) || meta != metadata ||
            !reserved.compareAndSet(false, true)
        ) {
            throw HostRpcException(
                "forbidden",
                "Stream is outside this window viewer's connection",
                reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN,
            )
        }
    }
}

// Independent client Data Lane (`Noise_IK` + `hello.role = "data"` + `StreamMux`) with strict
// relay policy enforcement (`NO_OFFICIAL` for Remote Desktop), automatic direct LAN/VPN &
// self-hosted relay dialing, WebRTC P2P (`kettu-data`) fallback, keepalive, and 60s idle close.

/**
 * Thread-safe Noise-encrypted transport adapter for [StreamMux].
 * Seals and writes frames atomically under a lock so Noise send nonces stay strictly ordered
 * across concurrent streams while the receive loop decrypts independently using its own [NoiseChannel].
 */
class NoiseStreamMuxTransport(
    private val transport: Transport,
    private val sendChannel: NoiseChannel,
) : StreamMuxTransport {
    private val sendLock = Any()
    private var closed: Boolean = false

    override fun sendJson(message: DataLaneControlMessage) {
        sendRawJson(message.toJson())
    }

    fun sendRawJson(value: JsonElement) {
        send(NoiseChannel.Message.Json(value))
    }

    override fun sendBytes(stream: UInt, data: ByteArray) {
        send(NoiseChannel.Message.Bytes(stream, data))
    }

    override fun bufferedBytes(): Int =
        (transport as? DataChannelTransport)?.bufferedBytes ?: 0

    override suspend fun drained(below: Int) {
        transport.drained(below)
    }

    internal fun markClosed() {
        synchronized(sendLock) { closed = true }
    }

    private fun send(message: NoiseChannel.Message) {
        synchronized(sendLock) {
            if (closed) throw TransportException(TransportException.Reason.CLOSED, "Data lane transport closed")
            val frames = sendChannel.seal(message)
            for (frame in frames) {
                transport.send(frame)
            }
        }
    }
}

/** Active client-side independent Data Lane (`role: "data"`). */
class ClientDataLane(
    private val transport: Transport,
    sendChannel: NoiseChannel,
    receiveChannel: NoiseChannel,
    val routeKind: DataLaneRouteKind,
    val welcomeVersion: Int,
    val welcomeFeatures: Set<String>,
    private val idleTimeoutMs: Long = DataLaneConstants.IDLE_TIMEOUT_MS,
    private val quietIntervalMs: Long = 10_000L,
    private val answerTimeoutMs: Long = 5_000L,
    private val nowMonotonicMs: () -> Long = { System.nanoTime() / 1_000_000L },
    private val onEnded: (() -> Unit)? = null,
) {
    /** Stage reported while dialing a new Data Lane. */
    enum class DialStage {
        DIALING_DIRECT,
        PUNCHING_P2P,
        DIALING_RELAY,
    }

    private val lock = Any()
    private val muxTransport = NoiseStreamMuxTransport(transport = transport, sendChannel = sendChannel)
    private var _closed: Boolean = false
    @Volatile internal var rdWithdrawn = false
        private set
    private var rdOwner: RemoteChannel? = null

    internal fun endDesktop(withdrawn: Boolean) {
        if (withdrawn) rdWithdrawn = true
        close()
    }

    private fun keepDesktop(via: RemoteChannel, ctx: RemoteChannel.DataLaneContext): Boolean {
        if (rd != null) return via.isRdRelayActive(rd.binding)
        if (!via.keepRdViewer(ctx, this, routeKind, ::endDesktop)) return false
        synchronized(lock) {
            if (!_closed) {
                rdOwner = via
                return true
            }
        }
        via.releaseRdViewer(this)
        return false
    }

    private var _closingReason: ClosingReason? = null
    private var heardAtMs: Long = nowMonotonicMs()
    private var pingedAtMs: Long? = null
    private var idleTimerJob: Job? = null
    private var keepaliveJob: Job? = null
    private var readJob: Job? = null

    private val rd = transport as? RdRelayTransport
    private var window: ComputerLiveStreamScope? = null
    internal val rdCloseCode: Int? get() = rd?.closeCode
    internal val rdNode: RdNodeRef? get() = rd?.nodeRef
    @Volatile internal var rdStreamEnded = false
        private set
    internal val rdViewerId: String? get() = rd?.binding?.viewerId
    val rdNodeName: String? get() = rd?.nodeName

    private val mux: StreamMux = StreamMux(
        role = StreamMuxRole.INITIATOR,
        transport = muxTransport,
        onActiveCountChange = { count -> handleActiveCountChange(count) },
    )

    init {
        require((routeKind == DataLaneRouteKind.RD_RELAY) == (rd != null))
        val reader = dataLaneScope.launch {
            readLoop(receiveChannel)
        }
        synchronized(lock) { readJob = reader }

        if (welcomeVersion >= KEEPALIVE_VERSION) {
            startKeepalive()
        }
        armIdleTimerIfNeeded()
    }

    val isClosed: Boolean
        get() = synchronized(lock) { _closed }

    val activeStreams: Int
        get() = mux.activeCount

    val closingReason: ClosingReason?
        get() = synchronized(lock) { _closingReason }

    /** Opens a logical stream over this Data Lane. */
    suspend fun openStream(
        target: LaneTarget,
        initWindow: Int? = null,
        meta: JsonObject? = null,
        timeoutMs: Long = DataLaneConstants.DEFAULT_OPEN_TIMEOUT_MS,
    ): MuxStream {
        if (isClosed) {
            throw HostRpcException("unavailable", "Data lane is closed", reason = HostRpcException.REASON_DATA_LANE_CLOSED)
        }
        val scope = window
        when {
            rd != null -> rd.reserveStream(target, meta)
            scope != null -> scope.reserve(target, meta)
            target == LaneTarget.Core(CoreLaneService.COMPUTER_LIVE) ->
                throw HostRpcException(
                    "forbidden",
                    "A window needs its own connection",
                    reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN,
                )
        }
        return mux.openStream(target = target, initWindow = initWindow, meta = meta, timeoutMs = timeoutMs)
    }

    /** Closes the Data Lane, cancelling all streams and tearing down the underlying transport. */
    fun close() {
        end()
    }

    // ==================== Read loop, Keepalive & Idle Cleanup ====================

    private suspend fun readLoop(receiveChannel: NoiseChannel) {
        while (!isClosed) {
            val frame = try {
                transport.receive()
            } catch (e: Throwable) {
                if (!isClosed) rd?.reportClosed(e)
                break
            }
            synchronized(lock) {
                heardAtMs = nowMonotonicMs()
                pingedAtMs = null
            }
            val message = try {
                receiveChannel.open(frame)
            } catch (_: Throwable) {
                break
            }
            when (message) {
                is NoiseChannel.Message.Bytes -> mux.handleBytes(message.stream, message.data)
                is NoiseChannel.Message.Json -> handleInboundJson(message.value)
                null -> continue
            }
        }
        end()
    }

    private fun handleInboundJson(value: JsonElement) {
        when (value.str("type")) {
            "ping" -> runCatching { muxTransport.sendRawJson(pongMessage()) }
            "pong" -> Unit
            "closing" -> {
                val reason = ClosingReason.fromRawValue(value.str("reason"))
                synchronized(lock) { _closingReason = reason }
                end()
            }
            else -> mux.handleJson(value)
        }
    }

    private fun startKeepalive() {
        val job = dataLaneScope.launch {
            while (true) {
                delay(1_000L)
                if (isClosed) return@launch
                val now = nowMonotonicMs()
                val action = synchronized(lock) {
                    if (_closed) return@synchronized 0
                    val pinged = pingedAtMs
                    when {
                        pinged != null && heardAtMs < pinged ->
                            if ((now - pinged) >= answerTimeoutMs) 2 else 0
                        (now - heardAtMs) >= quietIntervalMs -> {
                            pingedAtMs = now
                            1
                        }
                        else -> 0
                    }
                }
                when (action) {
                    1 -> {
                        val ok = runCatching { muxTransport.sendRawJson(pingMessage()) }.isSuccess
                        if (!ok) {
                            end()
                            return@launch
                        }
                    }
                    2 -> {
                        end()
                        return@launch
                    }
                }
            }
        }
        val cancelNow = synchronized(lock) {
            if (_closed) true else {
                keepaliveJob = job
                false
            }
        }
        if (cancelNow) job.cancel()
    }

    private fun handleActiveCountChange(count: Int) {
        if (isClosed) return
        if (rd?.pairEnded(count) == true) {
            rdStreamEnded = true
            end()
        } else if (count > 0) {
            cancelIdleTimer()
        } else {
            armIdleTimerIfNeeded()
        }
    }

    private fun armIdleTimerIfNeeded() {
        val timer = dataLaneScope.launch(start = CoroutineStart.LAZY) {
            delay(idleTimeoutMs)
            val shouldClose = synchronized(lock) {
                if (!_closed && mux.activeCount == 0) {
                    true
                } else {
                    if (idleTimerJob === coroutineContext[Job]) {
                        idleTimerJob = null
                    }
                    false
                }
            }
            if (shouldClose) {
                end()
            } else if (!isClosed && mux.activeCount == 0) {
                armIdleTimerIfNeeded()
            }
        }
        val installed = synchronized(lock) {
            val existing = idleTimerJob
            val hasLiveTimer = existing != null && !existing.isCompleted && !existing.isCancelled
            if (_closed || hasLiveTimer || mux.activeCount != 0) {
                false
            } else {
                idleTimerJob = timer
                true
            }
        }
        if (installed) {
            timer.start()
        } else {
            timer.cancel()
        }
    }

    private fun cancelIdleTimer() {
        val timer = synchronized(lock) {
            val t = idleTimerJob
            idleTimerJob = null
            t
        }
        timer?.cancel()
    }

    private fun end() {
        val teardown = synchronized(lock) {
            if (_closed) return@synchronized null
            _closed = true
            val info = Teardown(_closingReason, idleTimerJob, keepaliveJob, readJob)
            idleTimerJob = null
            keepaliveJob = null
            readJob = null
            info
        } ?: return

        rdOwner?.releaseRdViewer(this)
        teardown.idle?.cancel()
        teardown.keepalive?.cancel()
        teardown.read?.cancel()
        muxTransport.markClosed()
        val code = if (teardown.reason == ClosingReason.REMOVED || teardown.reason == ClosingReason.OTHER_ACCOUNT) {
            "forbidden"
        } else {
            "unavailable"
        }
        val msg = teardown.reason?.let { "Data lane closed by host (${it.rawValue})" } ?: "Data lane closed"
        val reasonCode = if (code == "forbidden") {
            HostRpcException.REASON_DATA_LANE_FORBIDDEN
        } else {
            HostRpcException.REASON_DATA_LANE_CLOSED
        }
        mux.close(HostRpcException(code, msg, reason = reasonCode))
        runCatching { transport.close() }
        runCatching { onEnded?.invoke() }
    }

    private data class Teardown(
        val reason: ClosingReason?,
        val idle: Job?,
        val keepalive: Job?,
        val read: Job?,
    )

    companion object {
        private const val DEFAULT_DIAL_TIMEOUT_MS: Long = 10_000L
        private const val DEFAULT_TOKEN_TIMEOUT_MS: Long = 15_000L
        private val viewerPattern = Regex("[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")

        /** Owns no pooled resources. The caller closes both stream and lane on leaving the page. */
        suspend fun openComputerLive(
            via: RemoteChannel,
            viewerId: String,
            approveNode: (suspend (String) -> Boolean)? = { false },
            languageTag: String = Locale.getDefault().toLanguageTag(),
            onStage: ((DialStage) -> Unit)? = null,
            onClose: (HostRpcException) -> Unit = {},
            consentTimeoutMs: Long = RD_APPROVAL_TIMEOUT_MS,
        ): Pair<ClientDataLane, MuxStream> {
            currentCoroutineContext().ensureActive()
            if (!viewerPattern.matches(viewerId)) {
                throw HostRpcException("forbidden", "Invalid window viewer", reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN)
            }
            val context = via.dataLaneContext()
            fun checkConnection() {
                if (!via.computerLiveCurrent(context)) {
                    throw HostRpcException("host_offline", "Host connection changed", reason = HostRpcException.REASON_HOST_OFFLINE)
                }
            }
            val lane = dial(
                via = via, ctx = context, policy = DataLaneRelayPolicy.NO_COMMUNITY, onStage = onStage,
                rd = RdRelayRequest(
                    viewerId,
                    approveNode,
                    languageTag,
                    purpose = COMPUTER_LIVE_FEATURE,
                    consentTimeoutMs = consentTimeoutMs,
                    lost = onClose,
                ),
            )
            try {
                currentCoroutineContext().ensureActive()
                checkConnection()
                val stream = lane.openStream(
                    target = LaneTarget.Core(CoreLaneService.COMPUTER_LIVE),
                    meta = jsonObj("v" to 1, "viewerId" to viewerId),
                )
                currentCoroutineContext().ensureActive()
                checkConnection()
                return lane to stream
            } catch (error: Throwable) {
                lane.close()
                throw error
            }
        }

        private sealed class DirectDialOutcome {
            data class Connected(val transport: Transport, val routeKind: DataLaneRouteKind) : DirectDialOutcome()
            data object Failed : DirectDialOutcome()
        }

        // A TCP proxy can win a connect race and then drop the handshake. Only authenticate in
        // parallel. Send hello on the winning transport alone, so the host opens just one lane.
        private class AuthenticatedDirect(
            transport: Transport,
            val ciphers: NoiseTransportCiphers,
        ) : Transport by transport

        private suspend fun authenticate(
            transport: Transport,
            hostKey: ByteArray,
            deviceKey: NoiseKeyPair,
        ): NoiseTransportCiphers {
            val handshake = NoiseHandshake(
                pattern = NoisePattern.IK,
                role = NoiseHandshake.Role.Initiator(hostKey),
                staticKey = deviceKey,
            )
            transport.send(handshake.writeMessage())
            handshake.readMessage(transport.receive())
            return handshake.split()
        }

        /**
         * Runs a `Noise_IK` handshake + `hello { role: "data" }` + `welcome` over an already-connected [transport].
         */
        suspend fun handshake(
            transport: Transport,
            hostKey: ByteArray,
            deviceKey: NoiseKeyPair,
            client: ClientInfo,
            routeKind: DataLaneRouteKind,
            p2pFeature: Boolean = true,
            welcomeTimeoutMs: Long = DataLaneConstants.WELCOME_TIMEOUT_MS,
            idleTimeoutMs: Long = DataLaneConstants.IDLE_TIMEOUT_MS,
            computerLiveViewer: String? = null,
            desktop: Boolean = false,
            onEnded: (() -> Unit)? = null,
        ): ClientDataLane {
            val deadline = dataLaneScope.launch {
                delay(welcomeTimeoutMs)
                runCatching { transport.close() }
            }
            try {
                currentCoroutineContext().ensureActive()
                val rd = transport as? RdRelayTransport
                val boundViewer = rd?.binding?.takeIf { it.purpose == COMPUTER_LIVE_FEATURE }?.viewerId
                val viewer = computerLiveViewer ?: boundViewer
                if (viewer != null) {
                    val permitted = if (rd == null) routeKind.satisfies(DataLaneRelayPolicy.NO_OFFICIAL)
                        else routeKind == DataLaneRouteKind.RD_RELAY && boundViewer == viewer
                    if (!permitted || !viewerPattern.matches(viewer)) throw officialRelayRestrictedError()
                }
                val ciphers = (transport as? AuthenticatedDirect)?.ciphers
                    ?: authenticate(transport, hostKey, deviceKey)

                // Independent NoiseChannel wrappers sharing separate send/receive cipher states.
                val sendChannel = NoiseChannel(ciphers)
                val receiveChannel = NoiseChannel(ciphers)
                val hello = helloMessage(
                    client = client,
                    role = HelloRole.DATA,
                    p2p = p2pFeature,
                    rd = rd?.binding,
                    computerLive = viewer != null,
                )
                for (frame in sendChannel.seal(NoiseChannel.Message.Json(hello))) {
                    transport.send(frame)
                }

                while (true) {
                    currentCoroutineContext().ensureActive()
                    val msg = receiveChannel.open(transport.receive()) as? NoiseChannel.Message.Json ?: continue
                    val value = msg.value
                    val welcome = Welcome.fromJson(value)
                    if (welcome != null) {
                        if (rd != null && (welcome.account == null || welcome.account != client.account)) {
                            throw HostRpcException(
                                "forbidden",
                                "Desktop account does not match the paired session",
                                reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN,
                            )
                        }
                        if (DATA_LANE_FEATURE !in welcome.features ||
                            (rd != null && RD_RELAY_FEATURE !in welcome.features) ||
                            (viewer != null && COMPUTER_LIVE_FEATURE !in welcome.features)
                        ) {
                            transport.close()
                            throw HostRpcException(
                                "unavailable",
                                "Host does not support the requested data lane",
                                reason = if (viewer != null) {
                                    HostRpcException.REASON_UPDATE_HOST
                                } else {
                                    HostRpcException.REASON_DATA_LANE_UNAVAILABLE
                                },
                            )
                        }
                        return ClientDataLane(
                            transport = transport,
                            sendChannel = sendChannel,
                            receiveChannel = receiveChannel,
                            routeKind = routeKind,
                            welcomeVersion = welcome.version,
                            welcomeFeatures = welcome.features,
                            idleTimeoutMs = idleTimeoutMs,
                            quietIntervalMs = if (desktop) 3000L else 10_000L,
                            answerTimeoutMs = if (desktop) 3000L else 5000L,
                            onEnded = onEnded,
                        ).also { if (rd == null && viewer != null) it.window = ComputerLiveStreamScope(viewer) }
                    }
                    when (value.str("type")) {
                        "closing" -> {
                            val reason = ClosingReason.fromRawValue(value.str("reason"))
                            transport.close()
                            val code = if (reason?.forgetsDevice == true || reason == ClosingReason.OTHER_ACCOUNT ||
                                value.str("reason") == "expired"
                            ) {
                                "forbidden"
                            } else {
                                "host_offline"
                            }
                            val text = reason?.let { "Host closed data lane (${it.rawValue})" } ?: "Host closed data lane"
                            val reasonCode = if (code == "forbidden") {
                                HostRpcException.REASON_DATA_LANE_FORBIDDEN
                            } else {
                                HostRpcException.REASON_HOST_OFFLINE
                            }
                            throw HostRpcException(code, text, reason = reasonCode)
                        }
                        "ping" -> {
                            for (frame in sendChannel.seal(NoiseChannel.Message.Json(pongMessage()))) {
                                transport.send(frame)
                            }
                        }
                        "pong" -> continue
                        else -> {
                            transport.close()
                            throw HostRpcException(
                                "unavailable",
                                "Unexpected message before data lane welcome",
                                reason = HostRpcException.REASON_DATA_LANE_UNAVAILABLE,
                            )
                        }
                    }
                }
            } catch (e: Throwable) {
                runCatching { transport.close() }
                throw e
            } finally {
                deadline.cancel()
            }
        }

        /**
         * Dials an independent `role: "data"` lane to the host of [via], strictly enforcing [policy].
         *
         * For Remote Desktop policies ([DataLaneRelayPolicy.NO_COMMUNITY] / [DataLaneRelayPolicy.NO_OFFICIAL]),
         * a desktop viewer races these stages. Other callers keep the following order:
         * 1. Direct LAN/VPN addresses
         * 2. WebRTC P2P NAT Traversal (`kettu-data`)
         * 3. Permitted relays in effective chain order (`own-relay` & paid `official-relay` ONLY under
         *    `NO_COMMUNITY`; `own-relay` ONLY under `NO_OFFICIAL`; strictly excluding `community-relay`
         *    and `main-relay`, and never sending Kettu tokens to self-hosted relays).
         * With a viewer request, permit only self-hosted ordinary relays in step 3, then try
         * the separately authorized viewer connection if the policy permits it.
         */
        suspend fun dial(
            via: RemoteChannel,
            policy: DataLaneRelayPolicy = DataLaneRelayPolicy.NO_COMMUNITY,
            bypassP2pBackoff: Boolean = false,
            timeoutMs: Long = 10_000L,
            onStage: ((DialStage) -> Unit)? = null,
            onEnded: (() -> Unit)? = null,
            rd: RdRelayRequest? = null,
        ): ClientDataLane = dial(
            via, via.dataLaneContext(), policy, bypassP2pBackoff, timeoutMs, onStage, onEnded, rd,
        )

        internal suspend fun dial(
            via: RemoteChannel,
            ctx: RemoteChannel.DataLaneContext,
            policy: DataLaneRelayPolicy,
            bypassP2pBackoff: Boolean = false,
            timeoutMs: Long = DEFAULT_DIAL_TIMEOUT_MS,
            onStage: ((DialStage) -> Unit)?,
            onEnded: (() -> Unit)? = null,
            rd: RdRelayRequest?,
        ): ClientDataLane {
            val viewer = rd?.takeIf { it.purpose == COMPUTER_LIVE_FEATURE }?.viewerId
            val desktop = rd != null && viewer == null && policy == DataLaneRelayPolicy.NO_COMMUNITY
            if (viewer != null) {
                if (!ctx.isConnected) throw HostRpcException("host_offline", "Host is offline", reason = HostRpcException.REASON_HOST_OFFLINE)
                if (!ctx.supportsComputerLive) throw HostRpcException("unavailable", "Update the host", reason = HostRpcException.REASON_UPDATE_HOST)
                if (!via.computerLiveCurrent(ctx)) throw HostRpcException("host_offline", "Host connection changed", reason = HostRpcException.REASON_HOST_OFFLINE)
            }
            val key = ctx.deviceKey()
            val hostKey = ctx.host.publicKey

            val mainOrigin = ctx.relay?.main ?: Relay.MAIN
            val hostRelay = ctx.host.relay
            val relayAccess = ctx.relay
            // A viewer may try configured self-hosted relays. Cloud access for this viewer
            // goes exclusively through the independently authenticated dedicated socket.
            val ordinaryPolicy = if (rd != null) DataLaneRelayPolicy.NO_OFFICIAL else policy
            fun permittedWindowRelay(endpoint: RelayEndpoint): Boolean {
                // A token flag alone cannot authorize a cloud endpoint. Recheck the same
                // configured origin and pin against the live catalog after joining too.
                return !endpoint.sendsToken && endpoint.token == null && endpoint.group == null &&
                    !Relay.isTrusted(endpoint.origin, mainOrigin) &&
                    relayAccess?.regions?.isOfficialOrigin(endpoint.origin) != true &&
                    ctx.ownRelays.any { it.origin == endpoint.origin && it.pin == endpoint.pin }
            }
            suspend fun resolveRelays(): DataLaneRelaySelection {
                val selection = resolveDataLaneRelays(ctx, ordinaryPolicy, mainOrigin)
                if (viewer == null) return selection
                return selection.copy(endpoints = selection.endpoints.filter(::permittedWindowRelay))
            }
            val hasPermittedRelays = hasPotentialPermittedRelays(
                ctx = ctx,
                policy = ordinaryPolicy,
            )

            val directConnected = AtomicBoolean(false)
            val directTimedOut = AtomicBoolean(false)
            val p2pStage = AtomicReference(if (ctx.isConnected) DataLaneAttempts.P2p.UNSUPPORTED else DataLaneAttempts.P2p.NO_CONTROL)
            val relayStage = AtomicReference(DataLaneAttempts.Relay.NO_ROUTE)
            fun attempts() = DataLaneAttempts(
                direct = when {
                    directConnected.get() -> DataLaneAttempts.Direct.HANDSHAKE_FAILED
                    directTimedOut.get() -> DataLaneAttempts.Direct.TIMED_OUT
                    ctx.addresses.isNotEmpty() -> DataLaneAttempts.Direct.UNREACHABLE
                    ctx.host.addresses.isNotEmpty() -> DataLaneAttempts.Direct.FILTERED
                    else -> DataLaneAttempts.Direct.NO_ADDRESS
                },
                p2p = p2pStage.get(),
                relay = relayStage.get(),
            )

            suspend fun direct(ended: (() -> Unit)?): ClientDataLane? {
                if (ctx.addresses.isNotEmpty()) {
                    onStage?.invoke(DialStage.DIALING_DIRECT)
                    val directTimeoutMs = if (ctx.supportsP2p || hasPermittedRelays) {
                        minOf(timeoutMs, DataLaneConstants.OFFICIAL_RELAY_DIRECT_TIMEOUT_MS)
                    } else {
                        timeoutMs
                    }
                    try {
                        val (transport, routeKind) = dialDirectTransport(
                            addresses = ctx.addresses,
                            connect = { address ->
                                val tr = ctx.connect(address)
                                try {
                                    currentCoroutineContext().ensureActive()
                                    directConnected.set(true)
                                    AuthenticatedDirect(tr, authenticate(tr, hostKey, key))
                                } catch (e: Throwable) {
                                    tr.close()
                                    throw e
                                }
                            },
                            timeoutMs = directTimeoutMs,
                            onTimeout = { directTimedOut.set(true) },
                        )
                        if (!routeKind.satisfies(ordinaryPolicy)) {
                            transport.close()
                            throw officialRelayRestrictedError(p2pReason = P2pFailureReason.UNSUPPORTED)
                        }
                        return handshake(
                            transport = transport,
                            hostKey = hostKey,
                            deviceKey = key,
                            client = ctx.client,
                            routeKind = routeKind,
                            p2pFeature = ctx.hasLocalPeers,
                            computerLiveViewer = viewer,
                            desktop = desktop,
                            onEnded = ended,
                        )
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: HostRpcException) {
                        if (e.code == "unavailable" || e.code == "forbidden" || e.isOfficialRelayRestricted) {
                            throw e
                        }
                    } catch (_: Throwable) {
                        // Direct path unreachable; proceed to Stage 2 (P2P) and Stage 3 (permitted relays).
                    }
                }
                return null
            }

            var p2pError: HostRpcException? = null
            suspend fun punch(again: Boolean, ended: (() -> Unit)?): ClientDataLane? {
                if (ctx.isConnected && ctx.supportsP2p) {
                    p2pStage.set(DataLaneAttempts.P2p.NEGOTIATION_FAILED)
                    try {
                        return dialP2p(
                            via = via,
                            ctx = ctx,
                            hostKey = hostKey,
                            deviceKey = key,
                            bypassBackoff = bypassP2pBackoff || again,
                            onStage = onStage,
                            computerLiveViewer = viewer,
                            desktop = desktop,
                            trace = rd?.trace,
                            onOpened = { p2pStage.set(DataLaneAttempts.P2p.HANDSHAKE_FAILED) },
                            onEnded = ended,
                        )
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: HostRpcException) {
                        if (e.code == "unavailable" || e.code == "forbidden") throw e
                        p2pError = e
                    }
                }
                return null
            }

            var relaySelection: DataLaneRelaySelection? = null
            suspend fun ordinary(ended: (() -> Unit)?): ClientDataLane? {
                // Fetch/refresh the relay token BEFORE resolving endpoints so RelayRegionService does not
                // filter out official/regional nodes when the cached relay token is cold or expired.
                if (hostRelay != null && relayAccess != null) {
                    val tokenTimeoutMs = if (timeoutMs == DEFAULT_DIAL_TIMEOUT_MS) DEFAULT_TOKEN_TIMEOUT_MS else timeoutMs
                    val prefetchCloudToken = shouldPrefetchCloudToken(
                        ctx = ctx,
                        policy = ordinaryPolicy,
                    )
                    var currentToken: String? = if (prefetchCloudToken) {
                        fetchRelayToken(relayAccess = relayAccess, refused = null, timeoutMs = tokenTimeoutMs)
                    } else {
                        null
                    }
                    var selection = resolveRelays()
                    if (!prefetchCloudToken && currentToken == null && selection.endpoints.any { it.sendsToken }) {
                        currentToken = fetchRelayToken(relayAccess = relayAccess, refused = null, timeoutMs = tokenTimeoutMs)
                        if (currentToken != null) {
                            selection = resolveRelays()
                        }
                    }
                    relaySelection = selection

                    var dialList = if (currentToken != null) {
                        selection.endpoints
                    } else {
                        selection.endpoints.filter { !it.sendsToken }
                    }
                    if (dialList.isNotEmpty()) {
                        relayStage.set(DataLaneAttempts.Relay.FAILED)
                        onStage?.invoke(DialStage.DIALING_RELAY)

                        suspend fun dialRelays(
                            relays: List<RelayEndpoint>,
                            tok: String?,
                            mode: RelayRoutingMode,
                        ): RelayDialResult = try {
                            RelayDial.dial(
                                relays = relays,
                                id = hostRelay.id,
                                token = tok,
                                timeoutMs = timeoutMs,
                                staggerMs = relayAccess.staggerMs,
                                mode = mode,
                                open = relayAccess.open,
                            )
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Throwable) {
                            RelayDialResult.Unreachable
                        }

                        var dialRes: RelayDialResult? = dialRelays(dialList, currentToken, selection.mode)
                        val authRejected = dialRes is RelayDialResult.Forbidden ||
                            (dialRes is RelayDialResult.Refused && dialRes.refusal == RelayRefusal.UNAUTHORIZED)
                        if (dialList.any { it.sendsToken } && currentToken != null && authRejected) {
                            val fresh = fetchRelayToken(
                                relayAccess = relayAccess,
                                refused = currentToken,
                                timeoutMs = tokenTimeoutMs,
                            )
                            if (fresh != null && fresh != currentToken) {
                                currentToken = fresh
                                selection = resolveRelays()
                                relaySelection = selection
                                dialList = selection.endpoints
                                dialRes = if (dialList.isNotEmpty()) {
                                    dialRelays(dialList, currentToken, selection.mode)
                                } else {
                                    null
                                }
                            }
                        }

                        when (val settled = dialRes) {
                            is RelayDialResult.Joined -> {
                                val joinedEp = dialList.firstOrNull { it.origin == settled.relay }
                                val routeKind = classifyJoinedRelayRoute(
                                    origin = settled.relay,
                                    endpoint = joinedEp,
                                    regions = relayAccess.regions,
                                    mainOrigin = mainOrigin,
                                )
                                // Defense-in-depth fail-closed policy assertion.
                                if (!routeKind.satisfies(ordinaryPolicy) ||
                                    (viewer != null && (joinedEp == null || !permittedWindowRelay(joinedEp)))
                                ) {
                                    settled.socket.close()
                                    throw officialRelayRestrictedError(p2pReason = P2pFailureReason.UNSUPPORTED)
                                }
                                val transport = RelayTransport(settled.socket)
                                return handshake(
                                    transport = transport,
                                    hostKey = hostKey,
                                    deviceKey = key,
                                    client = ctx.client,
                                    routeKind = routeKind,
                                    p2pFeature = ctx.hasLocalPeers,
                                    computerLiveViewer = viewer,
                                    desktop = desktop,
                                    onEnded = ended,
                                )
                            }
                            RelayDialResult.Forbidden -> {
                                if (dialList.any { it.sendsToken }) {
                                    throw HostRpcException(
                                        "forbidden",
                                        "Relay rejected this account for data lane.",
                                        reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN,
                                    )
                                }
                            }
                            is RelayDialResult.Refused -> {
                                if (settled.refusal == RelayRefusal.UNAUTHORIZED && dialList.any { it.sendsToken }) {
                                    throw HostRpcException(
                                        "forbidden",
                                        "Relay rejected authentication for data lane.",
                                        reason = HostRpcException.REASON_DATA_LANE_FORBIDDEN,
                                    )
                                }
                            }
                            else -> Unit
                        }
                    }
                }
                return null
            }

            if (rd != null && desktop) {
                val ways = buildSet {
                    if (rd.switchTo == null) {
                        if (ctx.addresses.isNotEmpty()) add(RdWay.DIRECT)
                        if (ctx.isConnected && ctx.supportsP2p) add(RdWay.PUNCH)
                        if (hasPermittedRelays) add(RdWay.RELAY)
                    }
                    if (rd.consent != null && ctx.isConnected && hostRelay != null && relayAccess?.regions != null) add(RdWay.NODE)
                }
                val race = RdViewerRace(ways, rd.lastWay, ctx.currentReach is HostReach.Relay, ctx.punchFailed)
                val start = rd.nowMs()
                val dial = RdViewerDial(race, rd.nowMs, ClientDataLane::close)
                val chosen = AtomicReference<RdWay?>()
                var nodeError: HostRpcException? = null
                val node = RdNodeAttempt(rd, dial)
                val lane = dial.run(accept = { way, candidate ->
                    chosen.set(way)
                    node.taken = way == RdWay.NODE
                    val accepted = !candidate.isClosed && candidate.keepDesktop(via, ctx) && rd.accept(candidate)
                    if (!accepted) {
                        node.taken = false
                        chosen.set(null)
                    }
                    accepted
                }) { way, again ->
                    val ended: () -> Unit = { if (chosen.get() == way) onEnded?.invoke() }
                    rd.trace?.started(way)
                    val result = when (way) {
                        RdWay.DIRECT -> direct(ended)
                        RdWay.PUNCH -> {
                            if (!via.rdCurrent(ctx)) return@run null
                            val result = punch(again, ended)
                            via.rdPunchResult(ctx, failed = result == null)
                            result
                        }
                        RdWay.RELAY -> ordinary(ended)
                        RdWay.NODE -> try {
                            node.begin(again)
                            dialRdRelay(
                                via, ctx, rd, key, attempts(), P2pFailureReason.UNSUPPORTED, null,
                                timeoutMs, onStage, ended, node,
                            )
                        } catch (e: HostRpcException) {
                            rd.trace?.ended(way, e.dataLaneAttempts?.relay)
                            if (!e.isOfficialRelayRestricted) throw e
                            if (rd.lastNode != null && (e.dataLaneAttempts?.relay == DataLaneAttempts.Relay.ACCOUNT_LIMIT ||
                                    e.dataLaneAttempts?.relay == DataLaneAttempts.Relay.BUSY)
                            ) throw e
                            nodeError = e
                            if (node.broken && via.rdCurrent(ctx)) throw RdViewerDial.Broken()
                            return@run null
                        }
                    }
                    rd.trace?.ended(way, if (result != null) null else when (way) {
                        RdWay.DIRECT -> attempts().direct
                        RdWay.PUNCH -> p2pStage.get()
                        RdWay.RELAY -> relayStage.get()
                        RdWay.NODE -> DataLaneAttempts.Relay.NO_ROUTE
                    })
                    result
                }
                if (lane != null) {
                    if (race.punchLate(rd.nowMs() - start)) via.rdPunchResult(ctx, failed = true)
                    return lane
                }
                nodeError?.let { error ->
                    val details = error.dataLaneAttempts ?: throw error
                    throw officialRelayRestrictedError(
                        p2pError?.p2pReason ?: P2pFailureReason.UNSUPPORTED, p2pError?.retryAfterMs,
                        attempts().copy(relay = details.relay, nodeName = details.nodeName, maxStreams = details.maxStreams),
                    )
                }
            } else {
                direct(onEnded)?.let { return it }
                punch(false, onEnded)?.let { return it }
                ordinary(onEnded)?.let { return it }
                if (rd != null && policy != DataLaneRelayPolicy.NO_OFFICIAL && ctx.isConnected) {
                    dialRdRelay(
                        via, ctx, rd, key, attempts(), p2pError?.p2pReason ?: P2pFailureReason.UNSUPPORTED,
                        p2pError?.retryAfterMs, timeoutMs, onStage, onEnded,
                    )?.let { return it }
                }
            }

            p2pError?.let {
                throw officialRelayRestrictedError(it.p2pReason, it.retryAfterMs, attempts())
            }
            val finalSelection = relaySelection ?: resolveRelays()
            val hasBlockedCloudFallback = finalSelection.excludedBlockedRelay ||
                ctx.isOnBlockedRdRelay ||
                (ordinaryPolicy == DataLaneRelayPolicy.NO_OFFICIAL && ctx.isOnOfficialRelay)
            if (hasBlockedCloudFallback) {
                throw officialRelayRestrictedError(
                    p2pReason = if (ctx.isConnected) P2pFailureReason.UNSUPPORTED else P2pFailureReason.CLOSED,
                    attempts = attempts(),
                )
            }
            throw HostRpcException(
                "host_offline",
                "The host is unreachable.",
                reason = HostRpcException.REASON_HOST_OFFLINE,
                dataLaneAttempts = if (viewer != null) attempts() else null,
            )
        }

        private suspend fun hasPotentialPermittedRelays(
            ctx: RemoteChannel.DataLaneContext,
            policy: DataLaneRelayPolicy,
        ): Boolean {
            val hostRelay = ctx.host.relay ?: return false
            val relayAccess = ctx.relay ?: return false
            val regions = relayAccess.regions
            if (regions != null) {
                val includeOfficial = relayAccess.allowed() && relayAccess.isSignedIn()
                return regions.hasPotentialDataLaneRelays(
                    hostId = ctx.host.id,
                    hostRelay = hostRelay,
                    includeOfficial = includeOfficial,
                    policy = policy,
                    routePreference = ctx.routePreference,
                )
            }
            return ctx.ownRelays.any { !it.sendsToken }
        }

        private suspend fun shouldPrefetchCloudToken(
            ctx: RemoteChannel.DataLaneContext,
            policy: DataLaneRelayPolicy,
        ): Boolean {
            val hostRelay = ctx.host.relay ?: return false
            val relayAccess = ctx.relay ?: return false
            val regions = relayAccess.regions ?: return false
            if (policy == DataLaneRelayPolicy.NO_OFFICIAL) return false
            if (!relayAccess.allowed() || !relayAccess.isSignedIn()) return false
            return regions.mayHaveCloudDataLaneRelays(
                hostId = ctx.host.id,
                hostRelay = hostRelay,
                includeOfficial = true,
                policy = policy,
            )
        }

        private suspend fun fetchRelayToken(
            relayAccess: RemoteChannel.RelayAccess,
            refused: String?,
            timeoutMs: Long,
        ): String? = try {
            if (timeoutMs > 0L) {
                withTimeoutOrNull(timeoutMs) { relayAccess.token(refused) }
            } else {
                relayAccess.token(refused)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        }

        private suspend fun resolveDataLaneRelays(
            ctx: RemoteChannel.DataLaneContext,
            policy: DataLaneRelayPolicy,
            mainOrigin: String,
        ): DataLaneRelaySelection {
            val hostRelay = ctx.host.relay ?: return DataLaneRelaySelection(emptyList(), RelayRoutingMode.AUTO, false)
            val relayAccess = ctx.relay ?: return DataLaneRelaySelection(emptyList(), RelayRoutingMode.AUTO, false)
            val regions = relayAccess.regions
            if (regions != null) {
                val includeOfficial = relayAccess.allowed() && relayAccess.isSignedIn()
                val sel = regions.rankedDataLaneEndpoints(
                    hostId = ctx.host.id,
                    hostRelay = hostRelay,
                    includeOfficial = includeOfficial,
                    policy = policy,
                    routePreference = ctx.routePreference,
                )
                // Defense-in-depth filter on returned endpoints.
                val safe = sel.endpoints.filter { ep ->
                    val kind = classifyJoinedRelayRoute(ep.origin, ep, regions, mainOrigin)
                    kind.satisfies(policy)
                }
                return sel.copy(endpoints = safe)
            }
            // Without a verified region list, cloud nodes cannot be verified as paid `official`;
            // fail closed by permitting only self-hosted own relays (`sendsToken == false`).
            val ownEndpoints = ctx.ownRelays.filter { !it.sendsToken }
            val hasCloud = hostRelay.hasCloudRelays(mainOrigin)
            val excludedBlocked = hasCloud && (policy == DataLaneRelayPolicy.NO_OFFICIAL || policy == DataLaneRelayPolicy.NO_COMMUNITY)
            val mode = hostRelay.policy?.mode ?: RelayRoutingMode.AUTO
            return DataLaneRelaySelection(
                endpoints = ownEndpoints,
                mode = mode,
                excludedBlockedRelay = excludedBlocked,
            )
        }

        private fun classifyJoinedRelayRoute(
            origin: String,
            endpoint: RelayEndpoint?,
            regions: RelayRegionService?,
            mainOrigin: String,
        ): DataLaneRouteKind {
            if (endpoint != null && !endpoint.sendsToken) return DataLaneRouteKind.OWN_RELAY
            val norm = Relay.origin(origin) ?: origin
            val normMain = Relay.origin(mainOrigin) ?: mainOrigin
            if (norm == normMain) return DataLaneRouteKind.MAIN_RELAY
            if (endpoint?.group == RelayGroup.OFFICIAL) return DataLaneRouteKind.OFFICIAL_RELAY
            if (endpoint?.group == RelayGroup.COMMUNITY) return DataLaneRouteKind.COMMUNITY_RELAY
            if (regions != null) {
                return when (regions.cloudRelayTier(norm)) {
                    CloudRelayTier.OFFICIAL -> DataLaneRouteKind.OFFICIAL_RELAY
                    CloudRelayTier.COMMUNITY -> DataLaneRouteKind.COMMUNITY_RELAY
                    CloudRelayTier.MAIN -> DataLaneRouteKind.MAIN_RELAY
                }
            }
            return DataLaneRouteKind.COMMUNITY_RELAY
        }

        /** Builds the canonical fail-closed relay restriction error with optional NAT diagnostics. */
        fun officialRelayRestrictedError(
            p2pReason: P2pFailureReason? = null,
            retryAfterMs: Int? = null,
            attempts: DataLaneAttempts? = null,
        ): HostRpcException = HostRpcException(
            code = "restricted",
            message = YuyuServiceText.desktopRestriction(chinese = false),
            key = HostRpcException.OFFICIAL_RELAY_RESTRICTED_KEY,
            officialRelayRestricted = true,
            p2pReason = p2pReason,
            retryAfterMs = retryAfterMs,
            dataLaneAttempts = attempts,
        )

        private suspend fun dialP2p(
            via: RemoteChannel,
            ctx: RemoteChannel.DataLaneContext,
            hostKey: ByteArray,
            deviceKey: NoiseKeyPair,
            bypassBackoff: Boolean,
            onStage: ((DialStage) -> Unit)?,
            computerLiveViewer: String?,
            desktop: Boolean,
            trace: RdDesktopTrace?,
            onOpened: () -> Unit,
            onEnded: (() -> Unit)?,
        ): ClientDataLane {
            if (!ctx.isConnected) {
                throw officialRelayRestrictedError(p2pReason = P2pFailureReason.CLOSED)
            }
            if (!ctx.supportsP2p) {
                throw officialRelayRestrictedError(p2pReason = P2pFailureReason.UNSUPPORTED)
            }
            onStage?.invoke(DialStage.PUNCHING_P2P)

            val punch = trace?.punch()
            val transport = try {
                via.openP2pDataTransport(bypassBackoff = bypassBackoff, trace = punch).also { punch?.finish() }
            } catch (e: CancellationException) {
                punch?.finish(cancelled = true)
                throw e
            } catch (e: P2pPunchException) {
                punch?.finish(e.reason)
                throw officialRelayRestrictedError(p2pReason = e.reason, retryAfterMs = e.retryAfterMs)
            } catch (_: Throwable) {
                punch?.finish(P2pFailureReason.ICE_FAILED)
                throw officialRelayRestrictedError(p2pReason = P2pFailureReason.ICE_FAILED)
            }

            onOpened()
            return try {
                handshake(
                    transport = transport,
                    hostKey = hostKey,
                    deviceKey = deviceKey,
                    client = ctx.client,
                    routeKind = DataLaneRouteKind.P2P,
                    p2pFeature = ctx.hasLocalPeers,
                    computerLiveViewer = computerLiveViewer,
                    desktop = desktop,
                    onEnded = onEnded,
                )
            } catch (e: CancellationException) {
                transport.close()
                throw e
            } catch (e: HostRpcException) {
                transport.close()
                if (e.code == "unavailable" || e.code == "forbidden" || e.isOfficialRelayRestricted) {
                    throw e
                }
                throw officialRelayRestrictedError(p2pReason = P2pFailureReason.CLOSED)
            } catch (_: Throwable) {
                transport.close()
                throw officialRelayRestrictedError(p2pReason = P2pFailureReason.CLOSED)
            }
        }

        /**
         * Returns the first direct connection to complete the supplied connect and authentication steps.
         */
        internal suspend fun dialDirectTransport(
            addresses: List<DirectAddress>,
            connect: suspend (DirectAddress) -> Transport,
            timeoutMs: Long,
            raceDispatcher: CoroutineDispatcher = Dispatchers.IO,
            onTimeout: () -> Unit = {},
        ): Pair<Transport, DataLaneRouteKind> {
            val total = addresses.size
            if (total <= 0) {
                throw TransportException(TransportException.Reason.CLOSED, "No direct addresses available")
            }

            val results = Channel<DirectDialOutcome>(Channel.UNLIMITED) { undelivered ->
                (undelivered as? DirectDialOutcome.Connected)?.transport?.let { runCatching { it.close() } }
            }
            val raceJob = SupervisorJob(currentCoroutineContext()[Job])
            val raceScope = CoroutineScope(raceJob + raceDispatcher)

            for (address in addresses) {
                raceScope.launch {
                    val outcome: DirectDialOutcome = try {
                        val tr = connect(address)
                        if (!raceJob.isActive) {
                            runCatching { tr.close() }
                            DirectDialOutcome.Failed
                        } else {
                            val kind = if (isPrivateDirectHost(address.host)) {
                                DataLaneRouteKind.LAN_DIRECT
                            } else {
                                DataLaneRouteKind.DIRECT
                            }
                            DirectDialOutcome.Connected(tr, kind)
                        }
                    } catch (_: Throwable) {
                        DirectDialOutcome.Failed
                    }
                    if (!results.trySend(outcome).isSuccess) {
                        (outcome as? DirectDialOutcome.Connected)?.transport?.let { runCatching { it.close() } }
                    }
                }
            }

            var winner: Pair<Transport, DataLaneRouteKind>? = null
            var handedOff = false
            try {
                withTimeoutOrNull(timeoutMs) {
                    var pending = total
                    while (pending > 0) {
                        val next = results.receive()
                        pending -= 1
                        if (next is DirectDialOutcome.Connected) {
                            winner = next.transport to next.routeKind
                            return@withTimeoutOrNull
                        }
                    }
                } ?: onTimeout()
                val chosen = winner
                    ?: throw TransportException(TransportException.Reason.CLOSED, "Direct Data Lane unavailable")
                currentCoroutineContext().ensureActive()
                handedOff = true
                return chosen
            } finally {
                raceJob.cancel()
                results.close()
                while (true) {
                    val res = results.tryReceive()
                    if (res.isFailure) break
                    (res.getOrNull() as? DirectDialOutcome.Connected)?.transport?.let { runCatching { it.close() } }
                }
                if (!handedOff) {
                    winner?.first?.let { runCatching { it.close() } }
                }
            }
        }
    }
}

private val dataLaneScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
