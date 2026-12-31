package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/** 中继错峰并发拨号的结果。 */
sealed class RelayDialResult {
    /** 成功接入目标主机，返回已就绪的 WebSocket 及所经中继源地址。 */
    data class Joined(val socket: RelaySocket, val relay: String) : RelayDialResult()

    /** 所有响应的中继均表明主机当前离线。 */
    data object Offline : RelayDialResult()

    /** 中继拒绝当前账号（令牌无效或与主机账号不一致）。 */
    data object Forbidden : RelayDialResult()

    /** Relay refused the connection for another reason (e.g. rate limit, timeout, malformed). */
    data class Refused(val refusal: RelayRefusal) : RelayDialResult()

    /** Pinned relay certificate SPKI fingerprint did not match the server certificate. */
    data object PinMismatch : RelayDialResult()

    /** No relay could be reached or all attempts timed out. */
    data object Unreachable : RelayDialResult()
}

/** 单次中继拨号尝试结果（供每日统计上报计数）。 */
enum class RelayAttempt {
    /** 成功与主机对接。 */
    JOINED,

    /** 无法连通该中继。 */
    UNREACHABLE,

    /** 中继已响应但未接通主机（如主机未登录）。 */
    ANSWERED,

    /** A listed node did not take the token made for it. */
    REFUSED_NODE_TOKEN,
}

/** A dial and its retry have one deadline. Only time spent asking for a credential pauses it. */
internal class RelayTokenWait(val nowMs: () -> Long = { System.nanoTime() / 1_000_000L }) {
    private val start = nowMs()
    private var pausedAt = 0L
    private var elapsed = 0L
    private var resumed: CompletableDeferred<Unit>? = null

    val waiting: Boolean get() = synchronized(this) { resumed != null }

    fun elapsedIncludingWaitMs(): Long = nowMs() - start

    fun update(waiting: Boolean) {
        val signal = synchronized(this) {
            if (waiting) {
                if (resumed != null) return
                pausedAt = nowMs()
                resumed = CompletableDeferred()
                return
            }
            val pending = resumed ?: return
            elapsed += nowMs() - pausedAt
            resumed = null
            pending
        }
        signal.complete(Unit)
    }

    fun remainingMs(limit: Long): Long = synchronized(this) {
        val now = if (resumed == null) nowMs() else pausedAt
        limit - (now - start - elapsed)
    }

    suspend fun awaitTimeout(limit: Long) {
        while (true) {
            val pending = synchronized(this) { resumed }
            if (pending != null) {
                pending.await()
                continue
            }
            val left = remainingMs(limit)
            if (left <= 0) return
            delay(left)
        }
    }
}

/** A fast clock can put a fresh legacy grant past expiry. Only this request's main relay may try it. */
internal class MainRelayPermit : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<MainRelayPermit>

    private class Issued(val token: String, val generation: Long)
    private val issued = AtomicReference<Issued?>()

    fun offer(token: String, generation: Long) = issued.set(Issued(token, generation))

    fun allows(token: String, generation: Long, consume: Boolean): Boolean {
        val pending = issued.get() ?: return false
        if (pending.generation != generation || pending.token != token) return false
        return !consume || issued.compareAndSet(pending, null)
    }
}

/** The attempts in a race share even a missing answer and are cancelled together. */
internal class DialToken(
    val clock: RelayTokenWait,
    private val timeoutMs: Long,
    private val waiting: (Boolean) -> Unit,
    private val fetch: suspend () -> String?,
) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<DialToken>

    val mainPermit = MainRelayPermit()

    private val started = AtomicBoolean()
    private val answer = CompletableDeferred<String?>()
    @Volatile private var waitedTogether = false
    private var receivedAt = 0L
    var given: String? = null
        private set
    var timedOut = false
        private set
    @Volatile var usedNodeToken = false
    @Volatile var nodesReady = false
    @Volatile var refusedMainToken: String? = null

    suspend fun value(): String? {
        currentCoroutineContext().ensureActive()
        if (!started.compareAndSet(false, true)) {
            if (!answer.isCompleted) waitedTogether = true
            return answer.await()
        }
        clock.update(true)
        waiting(true)
        try {
            // The service can still be working for another channel. A winner never waits for it.
            val lookup = CoroutineScope(currentCoroutineContext().minusKey(Job) + this + mainPermit)
            suspend fun request() = lookup.async(start = CoroutineStart.UNDISPATCHED) { fetch() }.await()
            try {
                given = if (timeoutMs > 0) {
                    var completed = false
                    val result = withTimeoutOrNull(timeoutMs) { request().also { completed = true } }
                    timedOut = !completed
                    result
                } else {
                    request()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                given = null
            } finally {
                lookup.cancel()
            }
            return given
        } finally {
            receivedAt = clock.nowMs()
            clock.update(false)
            waiting(false)
            answer.complete(given)
        }
    }

    suspend fun delaySponsor(scheduled: Long, mixed: Boolean, needsGrant: Boolean) {
        val from = when {
            receivedAt > scheduled && (needsGrant || waitedTogether) -> receivedAt
            mixed -> maxOf(receivedAt, scheduled)
            else -> return
        }
        delay(from + Relay.SPONSOR_START_DELAY_MS - clock.nowMs())
    }
}

internal data class RelayDialOutcome(
    val result: RelayDialResult,
    val endpoints: List<RelayEndpoint>,
    val hadToken: Boolean,
    val tokenTimedOut: Boolean,
)

internal val RemoteChannel.RelayAccess.canUseOfficial: Boolean get() = allowed() && isSignedIn()

internal class NodePlan(val routes: List<RelayEndpoint>, val credential: DialToken, val fallback: RelayEndpoint?)

/** Renew once on an official refusal. A renewal can change the allowed nodes and their grants. */
internal suspend fun RemoteChannel.RelayAccess.dial(
    id: String,
    timeoutMs: Long,
    tokenTimeoutMs: Long,
    plan: suspend () -> Pair<List<RelayEndpoint>, RelayRoutingMode>,
    clock: RelayTokenWait = RelayTokenWait(),
    waiting: (Boolean) -> Unit = {},
    autoStaggerMs: Long = staggerMs,
    tierStaggerMs: Long = Relay.PRIORITY_TIER_STAGGER_MS,
    isCoolingDown: (String) -> Boolean = { false },
    comparing: String? = null,
    allowAfterToken: suspend (RelayEndpoint) -> Boolean = { true },
    attempted: (String, RelayAttempt, Boolean) -> Unit = { _, _, _ -> },
): RelayDialOutcome {
    val generation = regions?.dialGeneration()
    fun credential(refused: String?) = DialToken(clock, tokenTimeoutMs, waiting) {
        if (canUseOfficial && regions?.dialCurrent(generation) != false) token(refused) else null
    }
    fun mainFallback(route: RelayEndpoint?) = DialToken(clock, tokenTimeoutMs, waiting) {
        if (route != null && canUseOfficial && regions?.dialCurrent(generation) == true) regions.mainRelayFallback() else null
    }
    var shared = credential(null)
    var refreshed = false
    var replanned = false
    var expiredResult: RelayDialResult = RelayDialResult.Unreachable
    while (true) {
        currentCoroutineContext().ensureActive()
        val (initial, mode) = plan()
        var endpoints = initial
        val independent = !refreshed && endpoints.any { it.sendsToken } && canUseOfficial &&
            regions?.dialCurrent(generation) == true && regions.hasIndependentNodeToken()
        var fallback = endpoints.firstOrNull { independent && it.sendsToken && it.origin == main }
        if (fallback != null && !replanned && endpoints.none { it.sendsToken && it.origin != main }) {
            // The vault can finish after the caller selected main but before it returned the plan.
            replanned = true
            continue
        }
        if (independent) shared = mainFallback(fallback)
        val result = RelayDial.dial(
            relays = endpoints, id = id, shared = shared, timeoutMs = timeoutMs, fallback = fallback,
            staggerMs = autoStaggerMs, mode = mode, tierStaggerMs = tierStaggerMs,
            expiredResult = expiredResult, generation = generation,
            onNodesReady = {
                val routes = plan().first
                if (!canUseOfficial || regions?.dialCurrent(generation) != true) null else {
                    endpoints = routes
                    fallback = routes.firstOrNull { it.sendsToken && it.origin == main }
                    shared = mainFallback(fallback)
                    NodePlan(routes, shared, fallback)
                }
            },
            allowAfterToken = { endpoint ->
                allowAfterToken(endpoint) && regions?.availableAfterToken(endpoint, endpoints, comparing) != false
            },
            isCoolingDown = isCoolingDown, allowed = { canUseOfficial }, regions = regions, open = open,
            allowsOwnRelay = allowsOwnRelay,
            attempted = { origin, attempt -> attempted(origin, attempt, endpoints.any { it.origin == origin && it.sendsToken }) },
        )
        val refused = result is RelayDialResult.Forbidden ||
            (result is RelayDialResult.Refused && result.refusal == RelayRefusal.UNAUTHORIZED)
        val current = shared.refusedMainToken
        // A retry would pass this refusal back to the credential provider under a different login.
        if (refused && current != null && regions?.dialCurrent(generation) == false) {
            return RelayDialOutcome(RelayDialResult.Unreachable, endpoints, true, shared.timedOut)
        }
        if (refused && !refreshed && fallback == null && current != null && canUseOfficial && clock.remainingMs(timeoutMs) > 0) {
            val renewal = credential(current)
            val fresh = renewal.value()
            if (fresh != null && fresh != current) {
                // Rebuilding the plan can use up the last of the dial budget before any retry starts.
                expiredResult = result
                shared = renewal
                refreshed = true
                continue
            }
        }
        if (result is RelayDialResult.Joined && endpoints.any { it.origin == result.relay && it.sendsToken } &&
            (!canUseOfficial || regions?.isBarred(result.relay) == true)
        ) {
            result.socket.close()
            continue
        }
        return RelayDialOutcome(result, endpoints, shared.given != null || shared.usedNodeToken, shared.timedOut)
    }
}

/**
 * 中继错峰并发拨号器（对照 iOS `Remote/RelayDial.swift`）：
 * 按优先级依次启动各中继连接；若前一个在 [staggerMs] 内未接通或提前失败则立即启动下一个，
 * 取首个返回 `joined` 的连接并取消关闭其余所有尝试。
 */
object RelayDial {
    private sealed class DialEvent {
        class Joined(val socket: RelaySocket, val endpoint: RelayEndpoint, val tierIndex: Int, val sent: String?) : DialEvent()
        data class Settled(
            val refusal: RelayRefusal?,
            val pinMismatch: Boolean = false,
            val sendsToken: Boolean = true,
            val tierIndex: Int = -1,
        ) : DialEvent()
        data class Stagger(val marker: Int, val batch: DialToken) : DialEvent()
        data object NodesReady : DialEvent()
        data object Timeout : DialEvent()
    }

    private fun isPinFailure(pin: String?, error: Throwable?): Boolean {
        if (pin == null) return false
        var current: Throwable? = error
        var depth = 0
        while (current != null && depth < 12) {
            if (current is java.security.cert.CertificateException ||
                current is javax.net.ssl.SSLPeerUnverifiedException ||
                current is javax.net.ssl.SSLHandshakeException
            ) {
                return true
            }
            current = current.cause
            depth++
        }
        return false
    }

    private fun refusalFromHttpStatus(status: Int?, unsentCredential: Boolean): RelayRefusal? = when (status) {
        // A cloud upgrade cannot reject a credential. An owner relay still answered as before.
        401 -> if (unsentCredential) null else RelayRefusal.UNAUTHORIZED
        403 -> if (unsentCredential) null else RelayRefusal.FORBIDDEN
        404 -> RelayRefusal.OFFLINE
        408 -> RelayRefusal.TIMEOUT
        429 -> RelayRefusal.TOO_MANY
        else -> null
    }

    suspend fun dial(
        relays: List<RelayEndpoint>,
        id: String,
        token: suspend () -> String?,
        timeoutMs: Long,
        staggerMs: Long = Relay.STAGGER_MS,
        mode: RelayRoutingMode = RelayRoutingMode.AUTO,
        tierStaggerMs: Long = Relay.PRIORITY_TIER_STAGGER_MS,
        isCoolingDown: (origin: String) -> Boolean = { false },
        tokenTimeoutMs: Long = 15_000L,
        nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
        open: (url: String, pin: String?) -> RelaySocket = { url, pin -> OkHttpRelaySocket(url, pin) },
        allowsOwnRelay: (String) -> Boolean = { true },
        attempted: (origin: String, attempt: RelayAttempt) -> Unit = { _, _ -> },
    ): RelayDialResult = dial(
        relays, id, DialToken(RelayTokenWait(nowMs), tokenTimeoutMs, {}, token), timeoutMs,
        staggerMs, mode, tierStaggerMs, isCoolingDown, { true }, null, open, attempted,
        allowsOwnRelay = allowsOwnRelay,
    )

    internal suspend fun dial(
        relays: List<RelayEndpoint>,
        id: String,
        shared: DialToken,
        timeoutMs: Long,
        staggerMs: Long,
        mode: RelayRoutingMode,
        tierStaggerMs: Long,
        isCoolingDown: (String) -> Boolean,
        allowed: () -> Boolean,
        regions: RelayRegionService?,
        open: (String, String?) -> RelaySocket,
        attempted: (String, RelayAttempt) -> Unit,
        expiredResult: RelayDialResult = RelayDialResult.Unreachable,
        allowsOwnRelay: (String) -> Boolean = { true },
        generation: Long? = regions?.dialGeneration(),
        fallback: RelayEndpoint? = null,
        onNodesReady: suspend () -> NodePlan? = { null },
        allowAfterToken: suspend (RelayEndpoint) -> Boolean = { true },
    ): RelayDialResult {
        if (shared.clock.remainingMs(timeoutMs) <= 0) return expiredResult
        if (relays.isEmpty()) return RelayDialResult.Unreachable

        // Keep the account credential out of the node race, including under a main-first policy.
        var batch = shared
        var mainLast = fallback
        var ordered = relays
        var priorityTiers: List<List<RelayEndpoint>>? = null
        fun order(routes: List<RelayEndpoint>, last: RelayEndpoint?) {
            val first = if (last == null) routes else routes - last
            ordered = if (last == null) routes else first + last
            if (mode == RelayRoutingMode.PRIORITY) {
                val tiers = buildPriorityTiers(first, isCoolingDown)
                priorityTiers = if (last == null) tiers else tiers + listOf(listOf(last))
            }
        }
        order(relays, fallback)

        var completedResult: RelayDialResult? = null
        try {
            coroutineScope {
                // A relay that joined is closed too when the dial is given up before it hears of it.
                val events = Channel<DialEvent>(Channel.UNLIMITED) { undelivered ->
                    (undelivered as? DialEvent.Joined)?.socket?.close()
                }
                val jobs = ArrayList<Job>()
                // Count only sockets that actually started, never time spent waiting for credentials.
                val inFlight = java.util.concurrent.ConcurrentHashMap<Any, String>()
                var nextIndex = 0
                var nextTierIdx = 0
                var frontierTierIdx = -1
                var frontierRemaining = 0
                var unsettled = relays.size
                val startedOwn = mutableSetOf<String>()
                var pendingOwn = 0
                val officialRefusals = ArrayList<RelayRefusal>()
                val ownRefusals = ArrayList<RelayRefusal>()
                var sawPinMismatch = false

                fun verdict(): RelayDialResult {
                    if (RelayRefusal.FORBIDDEN in officialRefusals) return RelayDialResult.Forbidden
                    if (RelayRefusal.UNAUTHORIZED in officialRefusals) {
                        return RelayDialResult.Refused(RelayRefusal.UNAUTHORIZED)
                    }
                    val allRefusals = officialRefusals + ownRefusals
                    val other = allRefusals.firstOrNull {
                        it != RelayRefusal.OFFLINE && it != RelayRefusal.FORBIDDEN && it != RelayRefusal.UNAUTHORIZED
                    }
                    if (other != null) return RelayDialResult.Refused(other)
                    if (RelayRefusal.OFFLINE in allRefusals) return RelayDialResult.Offline
                    if (ownRefusals.isNotEmpty()) return RelayDialResult.Unreachable
                    if (sawPinMismatch) return RelayDialResult.PinMismatch
                    return RelayDialResult.Unreachable
                }

                fun permitted(endpoint: RelayEndpoint): Boolean =
                    if (endpoint.sendsToken) allowed() && regions?.isBarred(endpoint.origin) != true
                    else allowsOwnRelay(endpoint.origin)

                suspend fun authorized(endpoint: RelayEndpoint): RelayEndpoint? {
                    currentCoroutineContext().ensureActive()
                    if (!permitted(endpoint)) return null
                    if (!endpoint.sendsToken || regions == null) return endpoint
                    val current = regions.authorizedForDial(endpoint) ?: return null
                    currentCoroutineContext().ensureActive()
                    return current.takeIf { permitted(it) }
                }

                // The grant may rotate in flight. Its destination, pin and sign-in must not.
                suspend fun recheck(endpoint: RelayEndpoint, previous: String?): RelayEndpoint? {
                    val current = authorized(endpoint) ?: return null
                    if (!endpoint.sendsToken || regions == null) return current
                    if (previous?.let(Relay::nodeOfToken) != current.token?.let(Relay::nodeOfToken)) return null
                    return current.takeIf { regions.dialCurrent(generation, previous) && permitted(it) }
                }

                fun launchAttempt(
                    endpoint: RelayEndpoint,
                    tierIndex: Int,
                    mixed: Boolean,
                    scheduled: Long,
                    shared: DialToken = batch,
                    fallback: RelayEndpoint? = mainLast,
                ): Job = launch {
                    val relayOrigin = endpoint.origin
                    val attemptId = Any()
                    fun report(outcome: RelayAttempt) {
                        if (inFlight.remove(attemptId) != null) attempted(relayOrigin, outcome)
                    }
                    fun skip() {
                        inFlight.remove(attemptId)
                        events.trySend(DialEvent.Settled(null, sendsToken = endpoint.sendsToken, tierIndex = tierIndex))
                    }
                    val officialToken = if (endpoint.sendsToken) {
                        if (!allowed()) return@launch skip()
                        val token = try {
                            // A node can outlive the main credential. It need not wait for the account service.
                            if (fallback != null && endpoint !== fallback) null else shared.value()
                        } catch (e: CancellationException) {
                            currentCoroutineContext().ensureActive()
                            // The provider itself cancelled. Do not turn that into a dial timeout.
                            events.close(e)
                            throw e
                        }
                        if (shared.nodesReady) {
                            events.trySend(DialEvent.NodesReady)
                            return@launch
                        }
                        if (token == null && regions == null) return@launch skip()
                        if (endpoint.startsLate) {
                            shared.delaySponsor(scheduled, mixed, needsGrant = regions != null && endpoint.token == null)
                        }
                        if (!allowAfterToken(endpoint)) return@launch skip()
                        token
                    } else {
                        null
                    }
                    val opening = authorized(endpoint) ?: return@launch skip()
                    if (opening.sendsToken && opening.token == null && (officialToken == null || endpoint.token != null)) {
                        return@launch skip()
                    }
                    val legacyDial = if (opening.token == null && officialToken != null) {
                        regions?.legacyMainForDial(officialToken)
                    } else null
                    var sentNodeToken: String? = null
                    var sentMainToken: String? = null

                    /** What a node says of its own token says nothing of the account or the host. */
                    suspend fun answered(refusal: RelayRefusal): RelayRefusal {
                        val nodeToken = sentNodeToken
                        val rejected = refusal == RelayRefusal.UNAUTHORIZED || refusal == RelayRefusal.FORBIDDEN
                        val nodeRefused = rejected && endpoint.sendsToken && (nodeToken != null || opening.token != null)
                        // Another path winning the race or an exhausted retry budget cannot undo a refusal.
                        if (rejected && endpoint.sendsToken) withContext(NonCancellable) {
                            if (nodeToken != null) regions?.refusedNodeToken(relayOrigin, nodeToken, generation)
                            else sentMainToken?.let {
                                shared.refusedMainToken = it
                                regions?.refusedMainToken(it, generation)
                            }
                        }
                        if (nodeRefused && nodeToken != null) {
                            report(RelayAttempt.REFUSED_NODE_TOKEN)
                        } else {
                            report(RelayAttempt.ANSWERED)
                        }
                        return if (nodeRefused) RelayRefusal.OFFLINE else refusal
                    }
                    inFlight[attemptId] = relayOrigin
                    val url = Relay.socketUrl(relayOrigin, Relay.connectPath(id))
                    val socket = if (url != null) {
                        try {
                            open(url, endpoint.pin)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: InstanceEgressBlockedException) {
                            // Policy stopped the socket before any connection attempt.
                            return@launch skip()
                        } catch (_: Throwable) {
                            null
                        }
                    } else {
                        null
                    }
                    if (socket == null) {
                        report(RelayAttempt.UNREACHABLE)
                        events.trySend(DialEvent.Settled(null, sendsToken = endpoint.sendsToken, tierIndex = tierIndex))
                        return@launch
                    }
                    try {
                        currentCoroutineContext().ensureActive()
                        socket.open()
                        // A grant can expire or be replaced while the socket opens.
                        val current = recheck(opening, opening.token ?: officialToken)
                        if (current == null) {
                            socket.close()
                            return@launch skip()
                        }
                        val credential = when {
                            !endpoint.sendsToken -> null
                            current.token != null -> current.token
                            opening.token != null || officialToken == null -> null
                            regions == null -> officialToken
                            else -> regions.mainTokenForSend(
                                officialToken, legacyDial,
                                mainDial = shared.mainPermit.takeIf { current.origin == regions.main },
                            )
                        }
                        currentCoroutineContext().ensureActive()
                        if (!permitted(current) || (endpoint.sendsToken && credential == null)) {
                            socket.close()
                            return@launch skip()
                        }
                        val connect = RelaySocketMessage.Text(Relay.connectMessage(credential))
                        if (socket is OkHttpRelaySocket) {
                            if (!socket.enqueue(connect)) throw RelaySocketClosedException(null)
                        } else {
                            socket.send(connect)
                        }
                        if (endpoint.sendsToken && current.token != null) {
                            sentNodeToken = current.token
                            shared.usedNodeToken = true
                        } else {
                            sentMainToken = credential
                        }
                    } catch (e: CancellationException) {
                        socket.close()
                        throw e
                    } catch (e: RelaySocketClosedException) {
                        socket.close()
                        val httpRefusal = refusalFromHttpStatus(e.httpStatus, unsentCredential = endpoint.sendsToken)
                        if (httpRefusal != null) {
                            events.trySend(DialEvent.Settled(answered(httpRefusal), sendsToken = endpoint.sendsToken, tierIndex = tierIndex))
                        } else {
                            report(RelayAttempt.UNREACHABLE)
                            events.trySend(
                                DialEvent.Settled(
                                    null,
                                    pinMismatch = isPinFailure(endpoint.pin, e),
                                    sendsToken = endpoint.sendsToken,
                                    tierIndex = tierIndex,
                                ),
                            )
                        }
                        return@launch
                    } catch (e: Throwable) {
                        socket.close()
                        report(RelayAttempt.UNREACHABLE)
                        events.trySend(
                            DialEvent.Settled(
                                null,
                                pinMismatch = isPinFailure(endpoint.pin, e),
                                sendsToken = endpoint.sendsToken,
                                tierIndex = tierIndex,
                            ),
                        )
                        return@launch
                    }
                    try {
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val msg = socket.receive()
                            if (msg is RelaySocketMessage.Text && Relay.isJoined(msg.text)) {
                                // Check in this attempt so a busy region service cannot hold up another winner.
                                val sent = sentNodeToken ?: sentMainToken
                                val current = recheck(opening, sent)
                                if (current == null) {
                                    socket.close()
                                    return@launch skip()
                                }
                                report(RelayAttempt.JOINED)
                                if (!events.trySend(DialEvent.Joined(socket, current, tierIndex, sent)).isSuccess) {
                                    socket.close()
                                }
                                return@launch
                            }
                        }
                    } catch (e: CancellationException) {
                        socket.close()
                        throw e
                    } catch (e: RelaySocketClosedException) {
                        socket.close()
                        val httpRefusal = refusalFromHttpStatus(e.httpStatus, unsentCredential = false)
                        // Until joined, connect is the only data frame this dial can have queued.
                        val unsent = endpoint.sendsToken && socket is OkHttpRelaySocket && socket.dataPendingAtClose &&
                            (e.code == RelayRefusal.UNAUTHORIZED.closeCode || e.code == RelayRefusal.FORBIDDEN.closeCode)
                        if (unsent || (e.code == null && e.cause != null && httpRefusal == null)) {
                            report(RelayAttempt.UNREACHABLE)
                            events.trySend(
                                DialEvent.Settled(
                                    null,
                                    pinMismatch = isPinFailure(endpoint.pin, e),
                                    sendsToken = endpoint.sendsToken,
                                    tierIndex = tierIndex,
                                ),
                            )
                        } else {
                            val refusal =
                                answered(RelayRefusal.fromCloseCode(e.code) ?: httpRefusal ?: RelayRefusal.OFFLINE)
                            events.trySend(DialEvent.Settled(refusal, sendsToken = endpoint.sendsToken, tierIndex = tierIndex))
                        }
                    } catch (e: Throwable) {
                        socket.close()
                        report(RelayAttempt.UNREACHABLE)
                        events.trySend(
                            DialEvent.Settled(
                                null,
                                pinMismatch = isPinFailure(endpoint.pin, e),
                                sendsToken = endpoint.sendsToken,
                                tierIndex = tierIndex,
                            ),
                        )
                    }
                }

                // Even if all nodes are silent, leave time for each remaining start and the main join.
                fun stagger(startsLeft: Int, normal: Long): Long = if (mainLast != null) {
                    minOf(normal, shared.clock.remainingMs(timeoutMs) / (startsLeft + 1))
                } else normal

                fun start(endpoint: RelayEndpoint, tier: Int = -1, mixed: Boolean = false, scheduled: Long = shared.clock.nowMs()) {
                    if (!endpoint.sendsToken) {
                        startedOwn.add(endpoint.origin)
                        pendingOwn++
                    }
                    jobs.add(launchAttempt(endpoint, tier, mixed, scheduled))
                }

                fun startNextAuto() {
                    if (nextIndex >= ordered.size) return
                    val endpoint = ordered[nextIndex++]
                    val startedCount = nextIndex
                    start(endpoint)
                    if (nextIndex < ordered.size) {
                        val wait = stagger(ordered.size - nextIndex, staggerMs)
                        val marker = DialEvent.Stagger(startedCount, batch)
                        jobs.add(launch {
                            delay(wait)
                            events.trySend(marker)
                        })
                    }
                }

                fun startNextTier() {
                    val tiers = priorityTiers ?: return
                    if (nextTierIdx >= tiers.size) return
                    val tierIdx = nextTierIdx++
                    val tierEndpoints = tiers[tierIdx]
                    frontierTierIdx = tierIdx
                    frontierRemaining = tierEndpoints.size
                    val hasEarlyStart = tierEndpoints.any { !it.startsLate }
                    val scheduled = shared.clock.nowMs()
                    for (endpoint in tierEndpoints) {
                        start(endpoint, tierIdx, hasEarlyStart, scheduled)
                    }
                    if (nextTierIdx < tiers.size) {
                        val wait = stagger(tiers.size - nextTierIdx, tierStaggerMs)
                        val marker = DialEvent.Stagger(tierIdx, batch)
                        jobs.add(launch {
                            delay(wait)
                            events.trySend(marker)
                        })
                    }
                }

                jobs.add(launch {
                    shared.clock.awaitTimeout(timeoutMs)
                    events.trySend(DialEvent.Timeout)
                })
                if (priorityTiers != null) {
                    startNextTier()
                } else {
                    startNextAuto()
                }

                // A joined socket belongs to the receiver while it checks any change since the reply.
                suspend fun accept(joined: DialEvent.Joined): Boolean {
                    var accepted = false
                    try {
                        accepted = recheck(joined.endpoint, joined.sent) != null
                        return accepted
                    } finally {
                        if (!accepted) joined.socket.close()
                    }
                }

                var chosen: RelayDialResult? = null
                try {
                    while (chosen == null) {
                        val next = events.receive()
                        val event = if (next is DialEvent.Joined && !accept(next)) {
                            DialEvent.Settled(null, sendsToken = next.endpoint.sendsToken, tierIndex = next.tierIndex)
                        } else {
                            next
                        }
                        when (event) {
                            is DialEvent.Joined -> {
                                chosen = RelayDialResult.Joined(event.socket, event.endpoint.origin)
                                completedResult = chosen
                            }
                            is DialEvent.Settled -> {
                                unsettled -= 1
                                if (!event.sendsToken) pendingOwn--
                                if (event.refusal != null) {
                                    if (event.sendsToken) {
                                        officialRefusals.add(event.refusal)
                                    } else {
                                        ownRefusals.add(event.refusal)
                                    }
                                }
                                if (event.pinMismatch) sawPinMismatch = true
                                if (unsettled == 0) {
                                    chosen = verdict()
                                } else if (priorityTiers != null) {
                                    if (event.tierIndex == frontierTierIdx) {
                                        frontierRemaining -= 1
                                        if (frontierRemaining <= 0) {
                                            // Entire frontier tier explicitly failed/refused: advance at 0 ms!
                                            startNextTier()
                                        }
                                    }
                                } else {
                                    // Previous attempt failed; start the next relay immediately.
                                    startNextAuto()
                                }
                            }
                            is DialEvent.Stagger -> {
                                if (event.batch !== batch) continue
                                if (priorityTiers != null) {
                                    if (event.marker == frontierTierIdx) {
                                        startNextTier()
                                    }
                                } else if (event.marker == nextIndex) {
                                    startNextAuto()
                                }
                            }
                            DialEvent.NodesReady -> {
                                if (batch !== shared) continue
                                // Every cloud attempt was waiting on the same lookup. Keep any
                                // owner-hosted socket and replace only the pending candidates.
                                val nextPlan = onNodesReady()
                                if (nextPlan == null) {
                                    chosen = verdict()
                                    continue
                                }
                                batch = nextPlan.credential
                                mainLast = nextPlan.fallback
                                val pending = nextPlan.routes.filter { it.sendsToken || it.origin !in startedOwn }
                                order(pending, mainLast)
                                unsettled = pending.size + pendingOwn
                                nextIndex = 0
                                nextTierIdx = 0
                                frontierTierIdx = -1
                                if (unsettled == 0) chosen = verdict()
                                else if (priorityTiers != null) startNextTier() else startNextAuto()
                            }
                            DialEvent.Timeout -> {
                                // Started relays that never answered still count as failed on round
                                // timeout, so the next round moves past them instead of repeating them.
                                if (currentCoroutineContext().isActive) {
                                    for (id in inFlight.keys) {
                                        inFlight.remove(id)?.let { attempted(it, RelayAttempt.UNREACHABLE) }
                                    }
                                }
                                chosen = verdict()
                            }
                        }
                    }
                } finally {
                    inFlight.clear()
                    for (job in jobs) job.cancel()
                    events.close()
                    // 清理在取消窗口内迟到但已接通的其他连接，避免泄露套接字。
                    while (true) {
                        val leftover = events.tryReceive().getOrNull() ?: break
                        if (leftover is DialEvent.Joined) {
                            leftover.socket.close()
                        }
                    }
                }
                completedResult = chosen ?: verdict()
            }
        } catch (e: CancellationException) {
            (completedResult as? RelayDialResult.Joined)?.socket?.close()
            throw e
        }
        return completedResult ?: RelayDialResult.Unreachable
    }

    /**
     * Groups endpoints into priority tiers for [RelayRoutingMode.PRIORITY]:
     * healthy endpoints grouped by ascending `tier` first, a picked one alone and then those worth
     * moving to before the rest of its tier, followed by cooling-down/drained endpoints grouped by
     * ascending `tier`, so unhealthy higher tiers never delay healthy failover. One worth moving to
     * is so with its failures counted, so it need not wait for the others.
     */
    private fun buildPriorityTiers(
        relays: List<RelayEndpoint>,
        isCoolingDown: (String) -> Boolean,
    ): List<List<RelayEndpoint>> {
        val healthy = LinkedHashMap<Int, MutableList<RelayEndpoint>>()
        val deferred = LinkedHashMap<Int, MutableList<RelayEndpoint>>()
        relays.forEachIndexed { idx, ep ->
            val cooling = (ep.coolingDown || isCoolingDown(ep.origin)) && !ep.isWorthMoving
            val order = if (ep.isPicked && !cooling) 0 else if (ep.isWorthMoving) 1 else 2
            val tierKey = 3 * (ep.tier ?: idx) + order
            val target = if (cooling) deferred else healthy
            target.getOrPut(tierKey) { ArrayList() }.add(ep)
        }
        val out = ArrayList<List<RelayEndpoint>>(healthy.size + deferred.size)
        for (key in healthy.keys.sorted()) {
            out.add(healthy.getValue(key))
        }
        for (key in deferred.keys.sorted()) {
            out.add(deferred.getValue(key))
        }
        return out
    }
}

/**
 * 封装已 `joined` 的中继 [RelaySocket] 为 [Transport]：
 * 透传二进制 Noise 帧，跳过中继自身文本消息（如 `pong`），收到 `drain` 时回调 [onDrained]。
 */
class RelayTransport(
    private val socket: RelaySocket,
    private val onDrained: () -> Unit = {},
) : Transport {
    internal val queuedBytes: Long get() = socket.queuedBytes

    override fun send(message: ByteArray) {
        if (message.size > MAX_NOISE_MESSAGE) {
            throw TransportException(TransportException.Reason.TOO_LONG, "Noise message exceeds 65535 bytes")
        }
        socket.send(RelaySocketMessage.Data(message))
    }

    override suspend fun receive(): ByteArray {
        while (true) {
            val msg = try {
                socket.receive()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                throw TransportException(TransportException.Reason.CLOSED, "Relay connection closed", e)
            }
            when (msg) {
                is RelaySocketMessage.Text -> {
                    if (Relay.isDrain(msg.text)) onDrained()
                }
                is RelaySocketMessage.Data -> {
                    if (msg.data.size > MAX_NOISE_MESSAGE) {
                        socket.close()
                        throw TransportException(TransportException.Reason.TOO_LONG, "Relay binary message exceeds 65535 bytes")
                    }
                    return msg.data
                }
            }
        }
    }

    override fun close() {
        socket.close()
    }

    override suspend fun drained(below: Int) {
        socket.drained(below)
    }
}
