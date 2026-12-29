package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import com.anzhiyu.yuyucode.kit.core.str
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * 可移交读取所有权的传输包装器（对照 iOS `Standby.swift` 中的 `HandoffTransport`）。
 * 支持当前读取者通过 [release] 让出读取权而不丢失在途帧，或通过 [putBack] 将已读未消费的帧放回队头，
 * 使同一条物理连接能在主会话与 standby 备用通道之间无缝交接；内部泵至多预读 1 帧以保持背压。
 */
class HandoffTransport(
    val inner: Transport,
    dispatcher: CoroutineDispatcher = Dispatchers.Default,
    internal val joinedGroup: RelayGroup? = null,
) : Transport {
    /** 当前读取者被 [release] 主动释放时抛出的内部信号异常。 */
    class ReleasedException : Exception("HandoffTransport 读取权已移交")

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val lock = Any()
    private val ready = ArrayDeque<ByteArray>()
    private var ended: Throwable? = null
    private var reader: Continuation<ByteArray>? = null
    private var pumping: Boolean = false
    private var pumpWaiter: Continuation<Unit>? = null

    internal val queuedBytes: Long get() = (inner as? RelayTransport)?.queuedBytes ?: 0L
    internal val probes = ConnectionPings()

    override fun send(message: ByteArray) = inner.send(message)

    override suspend fun drained(below: Int) = inner.drained(below)

    override fun close() {
        inner.close()
        val (r, p) = synchronized(lock) {
            if (ended == null) ended = TransportException(TransportException.Reason.CLOSED)
            val oldReader = reader
            val oldPump = pumpWaiter
            reader = null
            pumpWaiter = null
            oldReader to oldPump
        }
        r?.resumeWithException(TransportException(TransportException.Reason.CLOSED))
        p?.resume(Unit)
        scope.cancel()
    }

    override suspend fun receive(): ByteArray = receive { false }

    /**
     * Also ends with [ReleasedException] when [released] already holds: a reader still busy with the
     * last message has no read waiting that [release] could end.
     */
    suspend fun receive(released: () -> Boolean): ByteArray {
        startPump()
        return suspendCancellableCoroutine { cont ->
            var immediateData: ByteArray? = null
            var immediateError: Throwable? = null
            var wakePump: Continuation<Unit>? = null
            synchronized(lock) {
                if (released()) {
                    immediateError = ReleasedException()
                } else if (ready.isNotEmpty()) {
                    immediateData = ready.removeFirst()
                    if (ready.isEmpty()) {
                        wakePump = pumpWaiter
                        pumpWaiter = null
                    }
                } else if (ended != null) {
                    immediateError = ended
                } else {
                    reader = cont
                }
            }
            wakePump?.resume(Unit)
            when {
                immediateData != null -> cont.resume(immediateData!!)
                immediateError != null -> cont.resumeWithException(immediateError!!)
                else -> cont.invokeOnCancellation {
                    // Only tear down the transport if this waiter was still active and had not
                    // already handed off ownership via release() or received a frame.
                    val wasWaiting = synchronized(lock) {
                        if (reader === cont) {
                            reader = null
                            true
                        } else {
                            false
                        }
                    }
                    if (wasWaiting) {
                        close()
                    }
                }
            }
        }
    }

    /** 释放当前挂起的 [receive] 调用（抛出 [ReleasedException]），后续到达的帧留给下一任读取者。 */
    fun release() {
        val current = synchronized(lock) {
            val r = reader
            reader = null
            r
        }
        current?.resumeWithException(ReleasedException())
    }

    /** 将一条已读出但尚未处理的帧放回队首，供下一任读取者最先读到。 */
    fun putBack(message: ByteArray) {
        val current = synchronized(lock) {
            val r = reader
            if (r != null) {
                reader = null
                r
            } else {
                ready.addFirst(message)
                null
            }
        }
        current?.resume(message)
    }

    private fun startPump() {
        val shouldStart = synchronized(lock) {
            if (pumping) false else {
                pumping = true
                true
            }
        }
        if (!shouldStart) return
        scope.launch {
            while (true) {
                val frame = try {
                    inner.receive()
                } catch (e: CancellationException) {
                    return@launch
                } catch (e: Throwable) {
                    val waiting = synchronized(lock) {
                        ended = e
                        val r = reader
                        reader = null
                        r
                    }
                    waiting?.resumeWithException(e)
                    return@launch
                }
                val directReader = synchronized(lock) {
                    val r = reader
                    if (r != null) {
                        reader = null
                        r
                    } else {
                        ready.addLast(frame)
                        null
                    }
                }
                if (directReader != null) {
                    directReader.resume(frame)
                } else {
                    // 等待下一任读取者取走该帧，避免无界预读破坏背压。
                    suspendCancellableCoroutine<Unit> { cont ->
                        val alreadyTaken = synchronized(lock) {
                            if (ready.isEmpty() || ended != null) {
                                true
                            } else {
                                pumpWaiter = cont
                                false
                            }
                        }
                        if (alreadyTaken) cont.resume(Unit)
                    }
                }
            }
        }
    }
}

/**
 * 维持在主会话旁侧的备用中继连接（对照 iOS `Standby.swift` 中的 `AsideConnection`）：
 * 不承载业务消息，仅通过 `ping`/`pong` 保活并持续测量路径 RTT；
 * 一旦主路径断线或需要切回，可通过 [promote] 立即发送 `standby.promote` 零握手接管会话。
 */
class AsideConnection(
    val transport: HandoffTransport,
    channel: NoiseChannel,
    @Volatile var reach: HostReach,
    private val quietMs: Long,
    private val answerMs: Long,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
    /** When this device dialed it. */
    val dialedAtMs: Long = nowMs(),
    dispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val onEvent: (AsideConnection, Event) -> Unit,
) {
    sealed class Event {
        /** 一次心跳往返耗时（毫秒）。 */
        data class Rtt(val rttMs: Long) : Event()

        /** 主机确认本连接已进入会话的 standby 备用态。 */
        data object StandingBy : Event()

        /** 本备用连接在接管会话前断开或因心跳超时关闭。 */
        data object Ended : Event()
    }

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val lock = Any()
    private val channel: NoiseChannel = channel
    private val pings = PaddedPings(::sendJson)
    private data class Ping(val at: Long, val from: Long)
    private val sent = ArrayDeque<Ping>()

    internal fun trial(path: PathRef) = TrialPath(path, channel, pings = pings)

    private var standing: Boolean = false
    @Volatile private var done: Boolean = false
    /** When the host was last heard on it, while it was kept aside. */
    var heardAtMs: Long = nowMs()
        get() = synchronized(lock) { field }
        private set
    private var pingedAtMs: Long? = null
    private var fastVerify: Boolean = false
    private var activeQuietMs: Long = quietMs
    private var activeAnswerMs: Long = answerMs
    private var readJob: Job? = null
    private var keepAliveJob: Job? = null

    /** 连接仍打开且已被主机确认为当前会话的 standby。 */
    val isStanding: Boolean
        get() = synchronized(lock) { standing && !done }

    /** 连接是否尚未结束。 */
    val isOpen: Boolean
        get() = synchronized(lock) { !done }

    init {
        readJob = scope.launch { readLoop() }
        synchronized(lock) { scheduleKeepAliveLocked(nowMs() + quietMs) }
    }

    /**
     * 网络切换时使用短保活参数（通常为 2 秒发 ping、3 秒无回放下）立即验证待命连接存活状态；
     * 一旦收到主机任意响应，自动恢复常规保活间隔。
     */
    fun verifyFast(fastQuietMs: Long, fastAnswerMs: Long) {
        var shouldSendPing = false
        var shouldClose = false
        synchronized(lock) {
            if (done) return
            fastVerify = true
            activeQuietMs = fastQuietMs
            activeAnswerMs = fastAnswerMs
            val now = nowMs()
            val pinged = pingedAtMs
            when {
                pinged != null && heardAtMs < pinged -> {
                    if (now - pinged >= fastAnswerMs) {
                        shouldClose = true
                    } else {
                        scheduleKeepAliveLocked(pinged + fastAnswerMs)
                    }
                }
                now - heardAtMs >= fastQuietMs -> {
                    pingedAtMs = now
                    shouldSendPing = true
                    scheduleKeepAliveLocked(now + fastAnswerMs)
                }
                else -> {
                    scheduleKeepAliveLocked(heardAtMs + fastQuietMs)
                }
            }
        }
        if (shouldClose) {
            transport.close()
            end()
        } else if (shouldSendPing) {
            sendJson(pingMessage())
        }
    }

    /**
     * Promotes this standby connection into the active session connection by sending
     * `standby.promote` and cleanly transferring ownership of [transport] and [channel] to the
     * caller. Waits for the standby reader loop to exit after [HandoffTransport.release] so any
     * frame read concurrently is put back in order before the caller starts reading.
     */
    suspend fun promote(received: Int): Pair<HandoffTransport, NoiseChannel>? {
        val handedChannel = synchronized(lock) {
            if (done) return@synchronized null
            done = true
            try {
                for (frame in channel.seal(NoiseChannel.Message.Json(standbyPromoteMessage(received)))) {
                    transport.send(frame)
                }
                channel
            } catch (_: Throwable) {
                null
            }
        }
        pings.closed.complete(Unit)
        keepAliveJob?.cancel()
        if (handedChannel == null) {
            scope.cancel()
            transport.close()
            return null
        }
        // Release the standby reader without cancelling its coroutine first, otherwise
        // HandoffTransport.receive() cancellation could close the promoted transport.
        transport.release()
        try {
            readJob?.join()
        } catch (e: CancellationException) {
            scope.cancel()
            transport.close()
            throw e
        }
        scope.cancel()
        // The reader has finished. Replies still in flight precede the new session's pings.
        transport.probes.handoff(sent.size)
        return transport to handedChannel
    }

    /** 主动关闭备用连接。 */
    fun close() {
        val wasOpen = synchronized(lock) {
            if (done) false else {
                done = true
                true
            }
        }
        pings.closed.complete(Unit)
        keepAliveJob?.cancel()
        scope.cancel()
        if (wasOpen) {
            transport.close()
        }
    }

    private suspend fun readLoop() {
        while (true) {
            val frame = try {
                transport.receive { done }
            } catch (_: HandoffTransport.ReleasedException) {
                return
            } catch (_: CancellationException) {
                return
            } catch (_: Throwable) {
                end()
                return
            }

            // 仅在仍归本对象管理时解密，否则放回帧留给提权后的新读取者。
            val openedResult: Result<NoiseChannel.Message?>? = synchronized(lock) {
                if (done) return@synchronized null
                heardAtMs = nowMs()
                if (fastVerify) {
                    fastVerify = false
                    activeQuietMs = quietMs
                    activeAnswerMs = answerMs
                }
                runCatching { channel.open(frame) }
            }
            if (openedResult == null) {
                transport.putBack(frame)
                return
            }
            if (openedResult.isFailure) {
                transport.close()
                end()
                return
            }
            val msg = openedResult.getOrNull() as? NoiseChannel.Message.Json ?: continue
            when (msg.value.str("type")) {
                "ping" -> sendJson(pongMessage())
                "pong" -> {
                    if (pings.receive(msg.value) || transport.probes.takePrevious()) continue
                    val ping = synchronized(lock) {
                        val first = sent.removeFirstOrNull()
                        if (sent.isEmpty()) pingedAtMs = null
                        first
                    }
                    // A pong after a long trial answer or a previous session's data times that queue.
                    if (ping != null && channel.received - ping.from < PathTimes.LOAD_BYTES) {
                        onEvent(this, Event.Rtt(maxOf(0L, nowMs() - ping.at)))
                    }
                }
                "standby" -> {
                    val first = synchronized(lock) {
                        if (!standing && !done) {
                            standing = true
                            true
                        } else {
                            false
                        }
                    }
                    if (first) onEvent(this, Event.StandingBy)
                }
                "closing" -> {
                    transport.close()
                    end()
                    return
                }
                else -> continue
            }
        }
    }

    private fun scheduleKeepAliveLocked(initialDueMs: Long) {
        keepAliveJob?.cancel()
        keepAliveJob = scope.launch { keepAliveLoop(initialDueMs) }
    }

    private suspend fun keepAliveLoop(initialDueMs: Long) {
        var dueMs = initialDueMs
        while (true) {
            val wait = dueMs - nowMs()
            if (wait > 0L) delay(wait)
            val now = nowMs()
            var action = 0 // 0=stop, 1=silent, 2=ping, 3=wait
            var nextDue = now + quietMs
            synchronized(lock) {
                if (done) {
                    action = 0
                } else {
                    val curQuietMs = activeQuietMs
                    val curAnswerMs = activeAnswerMs
                    val pinged = pingedAtMs
                    if (pinged != null && heardAtMs < pinged) {
                        if (now - pinged >= curAnswerMs) {
                            action = 1
                        } else {
                            action = 3
                            nextDue = pinged + curAnswerMs
                        }
                    } else if (now - heardAtMs < curQuietMs) {
                        action = 3
                        nextDue = heardAtMs + curQuietMs
                    } else {
                        pingedAtMs = now
                        action = 2
                        nextDue = now + curAnswerMs
                    }
                }
            }
            when (action) {
                0 -> return
                1 -> {
                    transport.close()
                    end()
                    return
                }
                2 -> {
                    sendJson(pingMessage())
                    dueMs = nextDue
                }
                3 -> {
                    dueMs = nextDue
                }
            }
        }
    }

    private fun sendJson(value: kotlinx.serialization.json.JsonObject): Boolean {
        val failed = synchronized(lock) {
            if (done) return false
            if (value.str("type") == "ping" && "pad" !in value) sent.addLast(Ping(nowMs(), channel.received))
            try {
                for (frame in channel.seal(NoiseChannel.Message.Json(value))) {
                    transport.send(frame)
                }
                false
            } catch (_: Throwable) {
                true
            }
        }
        if (failed) transport.close()
        return !failed
    }

    private fun end() {
        val wasOpen = synchronized(lock) {
            if (done) false else {
                done = true
                true
            }
        }
        pings.closed.complete(Unit)
        keepAliveJob?.cancel()
        scope.cancel()
        if (wasOpen) {
            onEvent(this, Event.Ended)
        }
    }
}
