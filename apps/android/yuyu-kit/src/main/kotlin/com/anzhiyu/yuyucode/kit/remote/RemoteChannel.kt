package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.client.PendingPublishes
import com.anzhiyu.yuyucode.kit.core.CancelledBeforeSend
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.coroutineContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.PlacedAnswer
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.binaryUploadRef
import com.anzhiyu.yuyucode.kit.core.binaryUploadRefKey
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantSerializer
import com.anzhiyu.yuyucode.kit.model.ComputerLiveStatus
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.push.NotificationsState
import com.anzhiyu.yuyucode.kit.push.NotificationsUpdate
import com.anzhiyu.yuyucode.kit.push.PushException
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/**
 * Structured diagnostic reason for a failed connection or reconnection attempt.
 */
enum class ConnectionFailure(val rawValue: String) {
    /** Relay server could not be reached over the network (DNS, TCP, TLS, timeout, or drop). */
    RELAY_UNREACHABLE("relay_unreachable"),

    /** No offered self-hosted relay was permitted by the company. */
    COMPANY_RELAY_DENIED("company_relay_denied"),

    /** Signed in, but refreshing or exchanging the auth/relay token failed (usually a network issue). */
    TOKEN_REFRESH_FAILED("token_refresh_failed"),

    /** Kettu relay is turned off or Local mode is enabled on this device, and direct addresses could not be reached. */
    RELAY_DISABLED("relay_disabled"),

    /** Relay refused the connection due to too many active connections or rate limiting (4429). */
    RELAY_TOO_MANY("relay_too_many"),

    /** Relay timed out waiting for the connection handshake (4408). */
    RELAY_TIMEOUT("relay_timeout"),

    /** Self-hosted relay TLS certificate pin did not match the server certificate fingerprint. */
    TLS_PIN_MISMATCH("tls_pin_mismatch"),

    /** Host closed the connection during the encrypted handshake (e.g. key mismatch or invalid pairing code). */
    HANDSHAKE_REFUSED("handshake_refused"),

    /** Encrypted handshake completed, but the connection dropped or timed out before welcome arrived. */
    WELCOME_TIMEOUT("welcome_timeout"),

    /** Direct LAN/VPN addresses could not be reached and no relay route is configured for this computer. */
    DIRECT_UNREACHABLE("direct_unreachable"),

    /** No direct addresses or relay routes are available for this computer. */
    NO_ROUTES("no_routes"),
}

/**
 * The five connection states exposed by [RemoteChannel].
 */
sealed class ConnectionState {
    /** Handshake completed and welcome received; channel is online. */
    data object Online : ConnectionState()

    /** Establishing initial connection. */
    data object Connecting : ConnectionState()

    /** Connection dropped; actively retrying with backoff while keeping existing UI state. */
    data object Reconnecting : ConnectionState()

    /** Connection failed or terminated with an explicit diagnostic reason. */
    data class Failed(
        val reason: ClosingReason? = null,
        val problem: RelayProblem? = null,
        val failure: ConnectionFailure? = null,
    ) : ConnectionState()

    /** Relay confirmed the target computer is currently offline. */
    data class Offline(val sinceMs: Long? = null) : ConnectionState()
}

/** Evidence from the original pairing session, independent of local token revocation. */
enum class PairingRollbackOutcome { NOT_GRANTED, REVOKED, PRESERVED, UNCONFIRMED }

/**
 * 远程通道向外发出的完整事件流（对照 iOS `ChannelMessage`）。
 */
sealed class ChannelMessage {
    data class State(val state: ConnectionState) : ChannelMessage()
    data class Event(val payload: JsonElement) : ChannelMessage()
    data class DeviceName(val name: String) : ChannelMessage()
    data class Host(val host: KnownHost) : ChannelMessage()
    data class Features(val features: Set<String>) : ChannelMessage()
    data class Terminal(val allowed: Boolean) : ChannelMessage()
    data class TerminalsRestarted(val ids: List<String>) : ChannelMessage()
    data class Reach(val reach: HostReach) : ChannelMessage()
    data class Waiting(val attempt: Int, val untilEpochMs: Long) : ChannelMessage()
    data class Closing(val reason: ClosingReason) : ChannelMessage()
    data object Resumed : ChannelMessage()
    data object Resync : ChannelMessage()
    data class PatchResync(val sessionId: String, val seq: Int) : ChannelMessage()
}

/**
 * Kettu 客户端与单台远程主机的加密通信通道，实现 [HostChannel]（对照 iOS `Remote/RemoteChannel.swift`）。
 *
 * 核心能力：
 * - 直连地址与中继并发拨号竞争，先完成 Noise 握手者胜出；
 * - 智能选路与无感换路：直连优先（1.2x）、明显更快（<= 0.7x）切换、standby 备用中继零握手瞬切与回退重领；
 * - 指数退避断线重连（1s -> 30s），协议 v2+ 会话恢复（前台 60s / 后台 5 分钟），批量 ack 与 pace 节流；
 * - 协议 v3+ 双向保活：空闲 10 秒发 ping（等 5 秒），在途请求 2 秒提前 ping（等 3 秒），回前台超静默阈值先快速 ping 探测，后台保活开启时支持断线自动重连；
 * - 断线期间请求自动排队与恢复重发，支持五种连接状态枚举及扫码配对首连。
 */
class RemoteChannel private constructor(
    initialHost: KnownHost,
    initialPairing: PairingState?,
    private val clientProvider: () -> ClientInfo,
    private val deviceKey: () -> NoiseKeyPair,
    private var store: KnownHostStore?,
    private val relay: RelayAccess?,
    private val timing: Timing,
    private val nowMonotonicMs: () -> Long,
    private val nowWallMs: () -> Long,
    private val peers: P2PPeerSystem? = null,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val connect: suspend (DirectAddress) -> Transport,
) : HostChannel {

    /** Connection parameters snapshot used by [ClientDataLane] to dial an independent `role: "data"` lane. */
    data class DataLaneContext(
        val host: KnownHost,
        val client: ClientInfo,
        val deviceKey: () -> NoiseKeyPair,
        val addresses: List<DirectAddress>,
        val connect: suspend (DirectAddress) -> Transport,
        val relay: RelayAccess?,
        val ownRelay: RelayEndpoint?,
        val ownRelays: List<RelayEndpoint> = listOfNotNull(ownRelay),
        val currentReach: HostReach?,
        val isOnOfficialRelay: Boolean,
        /** True when the active control route cannot carry legacy desktop RPCs. */
        val isOnBlockedRdRelay: Boolean = isOnOfficialRelay,
        val routePreference: HostRelayPreference = host.relayRoutePreference,
        val hostFeatures: Set<String>,
        val hasLocalPeers: Boolean,
        val isConnected: Boolean,
        val rdSession: Any? = null,
        internal val windowGeneration: Int? = null,
        internal val rdNetwork: Long = 0,
        internal val punchFailed: Boolean = false,
        internal val companyOwner: Any? = relay?.companyOwner?.invoke(),
    ) {
        val supportsDataLane: Boolean
            get() = DATA_LANE_FEATURE in hostFeatures

        val supportsP2p: Boolean
            get() = hasLocalPeers &&
                (P2PConstants.DATA_FEATURE in hostFeatures || P2PConstants.FEATURE in hostFeatures)
    }

    /** Relay access dependencies injected by the application layer. */
    data class RelayAccess(
        val main: String = Relay.MAIN,
        val token: suspend (refused: String?) -> String?,
        val regions: RelayRegionService? = null,
        val staggerMs: Long = Relay.STAGGER_MS,
        val allowed: () -> Boolean = { true },
        val isSignedIn: () -> Boolean = { true },
        val open: (url: String, pin: String?) -> RelaySocket = { url, pin -> OkHttpRelaySocket(url, pin) },
        val rdProbe: suspend (String, String) -> Boolean = ::probeRdRelay,
        val rdOpen: (String, String) -> RelaySocket = ::openRdRelaySocket,
        /** A fresh identity for every company sign-in and profile change. Personal access has none. */
        val companyOwner: () -> Any? = { null },
        val allowsOwnRelay: (String) -> Boolean = { true },
    )

    /** 通道超时、心跳与重连退避时间配置（毫秒）。 */
    data class Timing(
        /** 单轮拨号与 Noise 握手的超时（10 秒，与鉴权和等待 welcome 解耦）。 */
        val attemptMs: Long = 10_000L,
        /** 获取或刷新中继/账号令牌的独立超时预算（默认 15 秒，自定义短 attemptMs 时自动对齐）。 */
        val tokenMs: Long = if (attemptMs == 10_000L) 15_000L else attemptMs,
        /** Noise 握手完成后等待主机返回 `welcome` 的独立超时（默认 15 秒，对齐桌面端）。 */
        val welcomeMs: Long = if (attemptMs == 10_000L) 15_000L else attemptMs,
        /** 配对模式总尝试期限（15 秒）。 */
        val pairingMs: Long = 15_000L,
        /** 断线后展示 Reconnecting 多久转为 Failed/Offline（5 秒）。 */
        val reconnectingMs: Long = 5_000L,
        /** 首次失败后的初始退避时间（1 秒）。 */
        val backoffMs: Long = 1_000L,
        /** 退避上限（30 秒）。 */
        val maxBackoffMs: Long = 30_000L,
        /** 前台断线后主机保留会话时长（60 秒）。 */
        val resumeMs: Long = 60_000L,
        /** 后台断线后主机保留会话时长（5 分钟 = 300 秒）。 */
        val backgroundResumeMs: Long = 300_000L,
        /** ack 聚合等待时间（20 毫秒）。 */
        val ackMs: Long = 20L,
        /** Idle keepalive quiet interval (10s). */
        val quietMs: Long = 10_000L,
        /** Idle keepalive ping response timeout (5s). */
        val answerMs: Long = 5_000L,
        /** Direct path waiting-for-request-answer quiet interval before ping (2s). */
        val waitingQuietMs: Long = 2_000L,
        /** Direct path waiting-for-request-answer ping response timeout (3s; 5s total). */
        val waitingAnswerMs: Long = 3_000L,
        /** Relay waiting-for-request-answer quiet interval before ping (3s). */
        val relayWaitingQuietMs: Long = 3_000L,
        /** Relay waiting-for-request-answer delay after ping before non-destructive path compare (+2s; 5s total). */
        val relayWaitingEarlyCompareMs: Long = 2_000L,
        /** Relay waiting-for-request-answer ping response timeout before hard disconnect (+12s; 15s total). */
        val relayWaitingAnswerMs: Long = 12_000L,
        /** Host silence threshold (20s); returning to foreground past this triggers an immediate fast ping probe. */
        val hostSilenceMs: Long = 20_000L,
        /** 在中继建连或收到新地址/区域后触发选路测速的延迟（3 秒）。 */
        val compareAfterMs: Long = 3_000L,
        /** 候选路径探测握手超时（4 秒）。 */
        val probeMs: Long = PathTimes.PROBE_TIMEOUT_MS,
        /** standby 提权等待 welcome 超时（5 秒）。 */
        val promoteMs: Long = 5_000L,
        /** standby 断开后重新建立 standby 的延迟（10 秒）。 */
        val rejoinMs: Long = 10_000L,
        /** 后台断线或刚回前台时的静默恢复窗口（2 秒）。 */
        val returningMs: Long = 2_000L,
        /** Least time from one path comparison to the next that slow pings ask for (2 min). */
        val slowCompareGapMs: Long = PathTimes.SLOW_COMPARE_GAP_MS,
        /** How long after a comparison the paths it left in doubt are tried again (10 s). */
        val compareAgainMs: Long = PathTimes.COMPARE_AGAIN_MS,
        /** Stagger delay before spilling into the next priority tier on silent/blackholed endpoints (1.8 s). */
        val priorityTierStaggerMs: Long = Relay.PRIORITY_TIER_STAGGER_MS,
        /** Anti-flap cooldown before priority-mode auto-failback promotes to a higher-priority tier (60 s). */
        val failbackCooldownMs: Long = Relay.FAILBACK_COOLDOWN_MS,
    )

    private data class ActiveSession(
        val transport: Transport,
        val channel: NoiseChannel,
        var reach: HostReach,
        /** When this device dialed its connection. */
        val dialedAtMs: Long,
        var version: Int = 1,
        var features: Set<String> = emptySet(),
        val handshakeMs: Long? = null,
        val sentAccount: String? = null,
    ) {
        var intentionalClose = false
        var readEnded = false
        var routeCheck: Job? = null
        var relaySinceMs: Long? = null
        val rdSession = Any()
        val preparations = mutableMapOf<String, RdPreparation>()
        /** The desktops whose node somebody is being asked about, which the host has not heard of yet. */
        val openings = mutableListOf<RdRelayBinding>()
        val directAddress: DirectAddress?
            get() = (reach as? HostReach.Direct)?.address
    }

    private sealed class Ending {
        data object Dropped : Ending()
        data class Closing(val reason: ClosingReason?) : Ending()
        data class Moved(val heldFrame: ByteArray?) : Ending()
        data class Reclaimed(val welcome: Welcome) : Ending()
    }

    private sealed class AttemptResult {
        data class Welcomed(
            val session: ActiveSession,
            val welcome: Welcome,
            val joining: JoiningRelay? = null,
        ) : AttemptResult()
        data class Closing(val reason: ClosingReason) : AttemptResult()
        data class Failed(val relay: RelayProblem?, val failure: ConnectionFailure? = null) : AttemptResult()
        data object Refused : AttemptResult()
        data object Lost : AttemptResult()
        data object Interrupted : AttemptResult()
    }

    private class PairingState(
        val secret: ByteArray,
        val device: PairingDevice,
        val addresses: List<DirectAddress>,
        val relay: HostRelay?,
        var deadlineMs: Long? = null,
        var waiter: CompletableDeferred<KnownHost>? = null,
        var confirming: ((String) -> Unit)? = null,
    )

    private data class PendingMove(
        val session: ActiveSession,
        val welcome: Welcome,
        val resume: ResumeRequest?,
    )

    private class OpenedRoute(
        val transport: Transport,
        val ciphers: NoiseTransportCiphers,
        val reach: HostReach,
        val rttMs: Long,
        val handshakeHash: ByteArray,
    ) {
        // A trial may leave a multi-frame answer in progress when hello takes over.
        val channel by lazy { NoiseChannel(ciphers, handshakeMs = rttMs.toDouble()) }

        fun trial(path: PathRef) = TrialPath(path, channel, transport as HandoffTransport)
    }

    private data class Candidate(
        /** The path, where it is known before it opens. */
        val direct: HostReach.Direct?,
        val open: suspend () -> Pair<Transport, HostReach>,
    )

    private sealed class ProbeResult {
        data class Opened(val route: OpenedRoute) : ProbeResult()
        data class Failed(val reach: HostReach?) : ProbeResult()
    }

    private class RefusedException : Exception()
    private class MissedException(
        val relay: RelayProblem?,
        val failure: ConnectionFailure? = null,
    ) : Exception()

    private class PendingCall(
        val id: Int,
        val method: String,
        val params: JsonElement,
        val deferred: CompletableDeferred<JsonElement?>,
        val binaryUploads: Map<String, ByteArray> = emptyMap(),
        val batchAnswer: Boolean = false,
        var connectionId: Int? = null,
        var posted: Boolean = false,
        var wireId: Int? = null,
        var cancelled: Boolean = false,
        val uploadStreams: MutableList<UInt> = mutableListOf(),
        var pendingResult: JsonElement? = null,
        val waitingStreams: MutableSet<UInt> = HashSet(),
        val receivedStreams: MutableMap<UInt, ByteArray> = HashMap(),
        /** The events read before its answer started. */
        var place: Long = 0L,
        var listRead: ListAnswers.Read? = null,
        var responseEtag: String? = null,
        var unconditional: Boolean = false,
    )

    /** 接收中的字节流类型：常规回答内的二进制字段流，或整条流式大 JSON 回答（`response.stream`）。 */
    private sealed interface DownloadKind {
        data object Field : DownloadKind
        // Regular class (not data class) so stream etags are never auto-formatted by toString().
        class Response(
            val deflated: Boolean,
            val listRead: ListAnswers.Read? = null,
            val etag: String? = null,
        ) : DownloadKind
    }

    private class ActiveDownload(
        val callId: Int,
        val expectedSize: Int?,
        val kind: DownloadKind = DownloadKind.Field,
        val buffer: ByteArrayOutputStream = ByteArrayOutputStream(),
    )

    /** Completed `response.stream` payload detached from `lock` for off-lock inflate and JSON parsing. */
    private class PendingStreamDecode(
        val callId: Int,
        val raw: ByteArray,
        val deflated: Boolean,
        val listRead: ListAnswers.Read? = null,
        val etag: String? = null,
    )

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val lock = Any()

    private var _host: KnownHost = initialHost
    private var pairing: PairingState? = initialPairing
    private var pairedResult: Result<KnownHost>? = null
    // Ownership ends at durable publication. A replaced channel can lose its store again.
    private var provisionalPairing = initialPairing != null && store == null
    private class PairingRelay(val reach: HostReach.Relay, val transport: Transport) {
        var withdrawn = false
    }
    private var pairingRelay: PairingRelay? = null
    private val joiningRelays = mutableSetOf<JoiningRelay>()

    /** One actual relay per dial after joined. Keep it visible until installation under the channel lock. */
    private inner class JoiningRelay(val forStandby: Boolean = false) {
        private val owner = relay?.companyOwner?.invoke()
        private val account = clientProvider().account
        private var closed = false
        private lateinit var reach: HostReach
        lateinit var transport: Transport
            private set

        fun attachLocked(connection: Transport, path: HostReach): Boolean {
            reach = path
            transport = connection
            if (!allowedLocked()) return false
            joiningRelays.add(this)
            return true
        }

        fun allowedLocked(): Boolean = !closed && !stopped &&
            owner === relay?.companyOwner?.invoke() &&
            (owner == null || clientProvider().account == account) &&
            if (onKettuRelay(reach)) !officialUnavailable(reach) && clientProvider().account == account
            else !ownRelayWithdrawn(reach)

        fun releaseLocked() {
            closed = true
            joiningRelays.remove(this)
        }
    }
    private class PairingRollback {
        val reply = CompletableDeferred<JsonElement?>()
        val result = CompletableDeferred<PairingRollbackOutcome>()
        var outcome = PairingRollbackOutcome.UNCONFIRMED
    }
    private var pairingRollback: PairingRollback? = null
    private var grantPossible = false
    private var attachMayHaveSucceeded = false

    private val _connectionState = MutableStateFlow<ConnectionState>(ConnectionState.Connecting)
    private val _hostState = MutableStateFlow(initialHost)
    private val _reachState = MutableStateFlow<HostReach?>(null)
    private val _welcomeState = MutableStateFlow<Welcome?>(null)
    private val _computerLiveConnection = MutableStateFlow<Int?>(null)
    private var computerLiveGeneration = 0
    private val windows = mutableMapOf<String, WindowSubscription>()
    private val cancelledWindows = ArrayDeque<String>()
    // Keeps every message until it is read, as on iOS: the channel starts before its model listens,
    // and a change to Online that nobody hears does not come again.
    private val _messages = Channel<ChannelMessage>(Channel.UNLIMITED)
    // 桌面端 outbox 允许最多 1024 条排队 + 256 条在途回放；扩大缓冲避免突发流式补丁或重连回放时静默丢弃列表/状态消息
    private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 4096)
    /** Counts the events read, over every connection of this channel. */
    private var eventsRead: Long = 0L

    /** 实时连接状态流（五种状态：Online / Connecting / Reconnecting / Failed / Offline）。 */
    val connectionState: StateFlow<ConnectionState>
        get() = _connectionState.asStateFlow()

    /** 最新主机信息流（随 welcome、改名、地址与中继更新实时刷新）。 */
    val hostState: StateFlow<KnownHost>
        get() = _hostState.asStateFlow()

    /** 当前连接路由方式流（直连 / 中继 / 未连通）。 */
    val reachState: StateFlow<HostReach?>
        get() = _reachState.asStateFlow()

    /** 最近一次收到的主机 Welcome 快照（包含 daemon 元数据与能力列表）。 */
    val welcomeState: StateFlow<Welcome?>
        get() = _welcomeState.asStateFlow()

    /** A fresh generation on foreground and every welcome, including quiet resumes that stay Online. */
    val computerLiveConnection: StateFlow<Int?> = _computerLiveConnection.asStateFlow()

    /** All the channel says (states, events, features, terminals and more), from its first message. For one reader. */
    val messages: Flow<ChannelMessage> = _messages.consumeAsFlow()

    override val events: Flow<HostEvent>
        get() = _events.asSharedFlow()

    /** 当前最新已知主机信息快照。 */
    val host: KnownHost
        get() = synchronized(lock) { _host }

    override val pendingPublishes: PendingPublishes?
        get() = synchronized(lock) { store?.pendingPublishes(_host) }

    /** 当前是否已存在就绪的 standby 备用中继连接。 */
    val hasStandby: Boolean
        get() = synchronized(lock) { standby?.isStanding == true }

    /** 本设备在主机侧的稳定设备标识（由设备静态公钥派生，成功读取后缓存）。 */
    val ownDeviceId: String?
        get() = synchronized(lock) { ownDeviceIdLocked() }

    private fun ownDeviceIdLocked(): String? =
        cachedOwnDeviceId ?: runCatching { KnownHost.deviceId(deviceKey().publicKey) }.getOrNull()
            ?.also { cachedOwnDeviceId = it }

    // 状态机内部字段（全部由 `lock` 保护，绝不在持锁期间执行网络挂起）
    private var cachedOwnDeviceId: String? = null
    private val lists = ListAnswers()
    // Before Android reports the network, keep LAN pairing available but hold off on padded pings.
    private var cellularOnly: Boolean? = relay?.regions?.cellularOnly
    private var fastProbeActive: Boolean = false
    private var runnerJob: Job? = null
    private var regionWatchJob: Job? = null
    private var foreground: Boolean = true
    private var backgroundKeepAlive: Boolean = false
    private var stopped: Boolean = false
    private var ended: Boolean = false
    private var failures: Int = 0
    private var session: ActiveSession? = null
    private var sentAccount: String? = null
    private var connectionId: Int = 0
    private var sidebarPinsConnection: Int? = null

    val supportsSidebarPins: Boolean
        get() = synchronized(lock) { session != null && sidebarPinsConnection == connectionId }
    private var nextWireId: Int = 1
    private var nextStreamId: UInt = 1U

    private var resumeToken: String? = null
    private var receivedCount: Int = 0
    private var unackedCount: Int = 0
    private var unackedBytes: Int = 0
    private var ackTimerJob: Job? = null
    private var keptUntilMs: Long? = null
    private var keptTimerJob: Job? = null
    private var attempting: Boolean = false

    private var heardAtMs: Long = nowMonotonicMs()
    private var sentAtMs: Long = nowMonotonicMs()
    private var cameForwardAtMs: Long? = null
    /** When this device last changed its network, or came back after the host gave its connections up. */
    private var leftAtMs: Long? = null
    /** Since when the app is in the background; null in the foreground. */
    private var awaySinceMs: Long? = null
    private var quiet: Boolean = false
    private var quietTimerJob: Job? = null
    private var keepAliveJob: Job? = null
    private var aliveDueMs: Long? = null
    private var pingedAtMs: Long? = null
    /**
     * When something first came after the last ping, or null until then: a ping goes [Timing.quietMs]
     * later whatever is heard, as a host that keeps sending would hide that the path got slow.
     */
    private var answeredAtMs: Long? = null
    /** Times the path of the connection by its pings. */
    private var pings: PathPings? = null
    private var pingAnswerLimitMs: Long? = null
    private var pingEarlyCompareLimitMs: Long? = null
    private var pingEarlyCompared: Boolean = false
    private var waitingSinceMs: Long? = null
    private var earlyCompareConnectionId: Int? = null

    private val calls = HashMap<Int, PendingCall>()
    private var nextCallId: Int = 1
    private val queuedCallIds = ArrayList<Int>()
    private val inFlightByWire = HashMap<Int, Int>()
    // Keep only recent wire IDs so a late stream header can still be refused without
    // retaining the request, its caller or the keepalive's outstanding-answer state.
    private val cancelledReads = ArrayDeque<Int>()
    private var uploads: UploadQueue? = null
    private val uploadsByStream = HashMap<UInt, Int>()
    private val downloadsByStream = HashMap<UInt, ActiveDownload>()

    private var wakeSignal: CompletableDeferred<Unit>? = null
    // Monotonic counter incremented under `lock` by every wakeLocked() call to eliminate lost
    // wakeups between checking foreground/backoff state and suspending in sleepInterruptible().
    private var wakeGeneration: Long = 0L
    private var currentAttemptJob: Job? = null
    private var currentAttemptHandshaken: java.util.concurrent.atomic.AtomicBoolean? = null
    private var attemptInterrupted: Boolean = false
    private var manualRetryPending: Boolean = false
    private var retryFromMissed: Boolean = false
    private var clearRegionCooldownsBeforeAttempt: Boolean = false
    private var regionUpdatedWhileAttempting: Boolean = false
    private var reconnectingTimerJob: Job? = null
    private var reconnectingClock: RelayTokenWait? = null
    private var roundClock: RelayTokenWait? = null
    private var missedProblem: RelayProblem? = null
    private var missedFailure: ConnectionFailure? = null
    private var lastClosingReason: ClosingReason? = null
    private var lastOnlineWallMs: Long? = null

    // 换路与 standby 状态
    private var moving: Boolean = false
    private var moveGate: CompletableDeferred<Unit>? = null
    private var movedTarget: PendingMove? = null
    private var keepAside: Boolean = false
    private var reclaiming: Boolean = false
    private var reclaimedResume: ResumeRequest? = null
    private var promoting: AsideConnection? = null

    private val times = PathTimes(nowMs = nowMonotonicMs)
    private var comparison: PathTrial? = null
    /** An automatic comparison had candidates but lacked the network type for padded pings. */
    private var missedPathTrial = false
    private var comparisonRevision = 0L
    /** Somebody picked a relay, and no comparison has looked at it yet. */
    private var asked: Boolean = false
    private var compareTimerJob: Job? = null
    private var compareAtMs: Long? = null
    /** Tries the paths again that the last comparison left in doubt. */
    private var compareAgainJob: Job? = null
    /** Monotonic timestamp of the most recent route establishment or move, for 60s anti-flap failback. */
    private var lastRouteTransitionMs: Long = 0L
    /** Monotonic timestamp of the most recent priority-mode failback check, for periodic rescheduling. */
    private var lastFailbackCheckMs: Long = 0L
    private var failbackTimerJob: Job? = null
    private enum class CompareReason { SLOW, WORSE, BACKLOG }
    private val lastComparison = HashMap<CompareReason, Long>()
    private val wanted = HashSet<CompareReason>()
    /** A comparison waits until nothing in use would end with a move. */
    private var putOff: Boolean = false
    /** Leaves the path unless the ping that went at [putOffPingAtMs] is answered. */
    private var putOffJob: Job? = null
    private var putOffPingAtMs: Long? = null
    private var aside: AsideConnection? = null
    private var standby: AsideConnection? = null
    private var joiningStandby: Boolean = false
    private var standbyJoinEpoch: Long = 0L
    private var joinTimerJob: Job? = null
    private var sentPrefer: JsonObject? = null
    private var sentPreferSponsor: JsonObject? = null
    private val preferenceTurn = Mutex()

    // WebRTC P2P signaling & connection state (guarded by `lock`; teardown always happens outside `lock`).
    private val p2pOffers = HashMap<String, PeerOffer>()
    private var activePeer: PeerOffer? = null
    private class RdViewer(
        val account: String?, val relayId: String?, val needsRelay: Boolean, val peer: Boolean,
        val binding: RdRelayBinding?, val ownRelayOrigin: String?, val end: (Boolean) -> Unit,
    )

    // A live picture belongs to the resumable session. A pending preparation never does.
    private val rdViewers = java.util.IdentityHashMap<Any, RdViewer>()
    // A desktop, window or transfer can use a relay independent of its control connection.
    private val ownDataLanes = mutableSetOf<OwnDataRelay>()
    private val rdEnded = mutableListOf<RdRelayBinding>()
    private val desktopNetworks = MutableStateFlow(0L)
    val desktopNetwork = desktopNetworks.asStateFlow()
    private var rdNetwork = 0L
    private var rdPunchFailed = false
    private val p2pBackoff = P2pBackoff()

    /** 连接已知主机的构造函数（静态客户端信息快照）。 */
    constructor(
        host: KnownHost,
        client: ClientInfo,
        deviceKey: () -> NoiseKeyPair,
        store: KnownHostStore? = null,
        relay: RelayAccess? = null,
        timing: Timing = Timing(),
        nowMonotonicMs: () -> Long = { System.nanoTime() / 1_000_000L },
        nowWallMs: () -> Long = System::currentTimeMillis,
        peers: P2PPeerSystem? = null,
        dispatcher: CoroutineDispatcher = Dispatchers.Default,
        connect: suspend (DirectAddress) -> Transport = { TcpTransport.connect(it) },
    ) : this(
        initialHost = host,
        initialPairing = null,
        clientProvider = { client },
        deviceKey = deviceKey,
        store = store,
        relay = relay,
        timing = timing,
        nowMonotonicMs = nowMonotonicMs,
        nowWallMs = nowWallMs,
        peers = peers,
        dispatcher = dispatcher,
        connect = connect,
    )

    /** Connects to a known host using a live [clientProvider] so `hello.account` tracks sign-in/switch changes. */
    constructor(
        host: KnownHost,
        clientProvider: () -> ClientInfo,
        deviceKey: () -> NoiseKeyPair,
        store: KnownHostStore? = null,
        relay: RelayAccess? = null,
        timing: Timing = Timing(),
        nowMonotonicMs: () -> Long = { System.nanoTime() / 1_000_000L },
        nowWallMs: () -> Long = System::currentTimeMillis,
        peers: P2PPeerSystem? = null,
        dispatcher: CoroutineDispatcher = Dispatchers.Default,
        connect: suspend (DirectAddress) -> Transport = { TcpTransport.connect(it) },
    ) : this(
        initialHost = host,
        initialPairing = null,
        clientProvider = clientProvider,
        deviceKey = deviceKey,
        store = store,
        relay = relay,
        timing = timing,
        nowMonotonicMs = nowMonotonicMs,
        nowWallMs = nowWallMs,
        peers = peers,
        dispatcher = dispatcher,
        connect = connect,
    )

    /** 扫码配对专用构造函数：首连采用 IKpsk1，配对成功后自动平滑过渡为常规连接。 */
    constructor(
        pairingCode: PairingCode,
        device: PairingDevice,
        client: ClientInfo,
        deviceKey: () -> NoiseKeyPair,
        store: KnownHostStore? = null,
        relay: RelayAccess? = null,
        timing: Timing = Timing(),
        nowMonotonicMs: () -> Long = { System.nanoTime() / 1_000_000L },
        nowWallMs: () -> Long = System::currentTimeMillis,
        peers: P2PPeerSystem? = null,
        connect: suspend (DirectAddress) -> Transport = { TcpTransport.connect(it) },
    ) : this(
        initialHost = KnownHost(
            name = "",
            publicKey = pairingCode.hostKey,
            addresses = pairingCode.addresses,
            relay = pairingCode.relay,
        ),
        initialPairing = PairingState(
            secret = pairingCode.secret,
            device = device,
            addresses = pairingCode.addresses,
            relay = pairingCode.relay,
        ),
        clientProvider = { client },
        deviceKey = deviceKey,
        store = store,
        relay = relay,
        timing = timing,
        nowMonotonicMs = nowMonotonicMs,
        nowWallMs = nowWallMs,
        peers = peers,
        connect = connect,
    )

    /** Pairing constructor accepting a live [clientProvider] so the adopted channel tracks future account changes. */
    constructor(
        pairingCode: PairingCode,
        device: PairingDevice,
        clientProvider: () -> ClientInfo,
        deviceKey: () -> NoiseKeyPair,
        store: KnownHostStore? = null,
        relay: RelayAccess? = null,
        timing: Timing = Timing(),
        nowMonotonicMs: () -> Long = { System.nanoTime() / 1_000_000L },
        nowWallMs: () -> Long = System::currentTimeMillis,
        peers: P2PPeerSystem? = null,
        dispatcher: CoroutineDispatcher = Dispatchers.Default,
        connect: suspend (DirectAddress) -> Transport = { TcpTransport.connect(it) },
    ) : this(
        initialHost = KnownHost(
            name = "",
            publicKey = pairingCode.hostKey,
            addresses = pairingCode.addresses,
            relay = pairingCode.relay,
        ),
        initialPairing = PairingState(
            secret = pairingCode.secret,
            device = device,
            addresses = pairingCode.addresses,
            relay = pairingCode.relay,
        ),
        clientProvider = clientProvider,
        deviceKey = deviceKey,
        store = store,
        relay = relay,
        timing = timing,
        nowMonotonicMs = nowMonotonicMs,
        nowWallMs = nowWallMs,
        peers = peers,
        dispatcher = dispatcher,
        connect = connect,
    )

    /** 启动通道连接循环（可重复安全调用）。 */
    fun start() {
        val shouldStart = synchronized(lock) {
            if (runnerJob != null || stopped) false else {
                if (pairing != null) {
                    pairing?.deadlineMs = nowMonotonicMs() + timing.pairingMs
                }
                if (_host.unsignedLocalPairing) bindLocalPairingLocked(clientProvider().account)
                emitMessage(ChannelMessage.State(ConnectionState.Connecting))
                runnerJob = scope.launch { runLoop() }
                true
            }
        }
        if (shouldStart) {
            val regions = relay?.regions
            if (regions != null) {
                val hostId = synchronized(lock) { _host.id }
                var lastPreference = regions.currentPreferenceNow()
                var lastWakeState = regions.wakeStateNow(hostId)
                regionWatchJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    regions.changes().collect {
                        leaveBarredRelays(regions)
                        refreshOnlineReach()
                        val nextPreference = regions.currentPreference()
                        sendPreference()
                        if (nextPreference != lastPreference) {
                            lastPreference = nextPreference
                            onPreferenceChanged()
                        }
                        val nextWakeState = regions.wakeStateNow(hostId)
                        val positiveReadinessChange =
                            (nextWakeState.listSerial != lastWakeState.listSerial && nextWakeState.listSerial != null) ||
                                (!lastWakeState.hasValidRelayToken && nextWakeState.hasValidRelayToken) ||
                                (nextWakeState.hostRegionsVersion != lastWakeState.hostRegionsVersion) ||
                                (!lastWakeState.active && nextWakeState.active)
                        lastWakeState = nextWakeState
                        if (positiveReadinessChange) {
                            synchronized(lock) {
                                if (!stopped && !ended && session == null && shouldStayConnectedLocked()) {
                                    if (attempting) {
                                        regionUpdatedWhileAttempting = true
                                    } else {
                                        failures = 0
                                        wakeLocked()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /** Bind credential delivery to one authenticated connection, even across equal welcomes. */
    class DaemonConnection internal constructor(
        private val channel: RemoteChannel,
        private val welcome: Welcome,
        private val id: Int,
        internal val validate: () -> Unit,
    ) : HostChannel by channel {
        fun isCurrent(): Boolean = synchronized(channel.lock) {
            val info = welcome.daemon?.clientInfo ?: return false
            welcome.account == null && !welcome.daemon.ownRelayOnly && ACCOUNT_ATTACH_FEATURE in welcome.features &&
                !channel.stopped && !channel.ended && channel.pairingRollback == null &&
                channel.connectionId == id && channel._welcomeState.value === welcome &&
                info.verifiedHostId == channel._host.id && !channel.holdsRequestsLocked() &&
                channel.session?.features?.contains(ACCOUNT_ATTACH_FEATURE) == true
        }

        override suspend fun request(method: String, params: JsonObject): JsonElement? {
            require(method == "account.attach")
            return channel.requestValue(method, params, daemon = this)
        }

        /** A missing account means the host declined attach for this welcome. */
        fun recordAttach(accountId: String?) = synchronized(channel.lock) {
            if (!isCurrent()) throw PairingException.Dropped()
            validate()
            if (accountId == null) {
                channel._welcomeState.value = welcome.copy(features = welcome.features - ACCOUNT_ATTACH_FEATURE)
            } else {
                channel.lists.reset()
                channel._host = channel._host.copy(accountId = accountId, unsignedLocalPairing = false)
                channel._hostState.value = channel._host
                channel._welcomeState.value = welcome.copy(account = accountId)
                channel.keepLocked()
            }
        }
    }

    fun daemonConnection(welcome: Welcome, validate: () -> Unit = {}): DaemonConnection? = synchronized(lock) {
        DaemonConnection(this, welcome, connectionId, validate).takeIf { it.isCurrent() }
    }

    override fun hasFeature(feature: String): Boolean = synchronized(lock) {
        session?.features?.contains(feature) == true
    }

    override suspend fun request(method: String, params: JsonObject): JsonElement? =
        requestValue(method, params)

    override suspend fun requestPlaced(method: String, params: JsonObject): PlacedAnswer = ask(method, params)

    override suspend fun requestNull(method: String): JsonElement? =
        requestValue(method, JsonNull)

    override suspend fun request(
        method: String,
        params: JsonObject,
        binaryUploads: Map<String, ByteArray>,
    ): JsonElement? = requestValue(method, params, binaryUploads)

    /** 发送允许任意 [JsonElement] 参数（含 `JsonNull`）的 RPC 请求。 */
    suspend fun requestValue(
        method: String,
        params: JsonElement = JsonNull,
        binaryUploads: Map<String, ByteArray> = emptyMap(),
    ): JsonElement? = ask(method, params, binaryUploads, daemon = null).result

    private suspend fun requestValue(
        method: String,
        params: JsonElement,
        binaryUploads: Map<String, ByteArray> = emptyMap(),
        daemon: DaemonConnection?,
    ): JsonElement? = ask(method, params, binaryUploads, daemon = daemon).result

    private suspend fun ask(
        method: String,
        params: JsonElement,
        binaryUploads: Map<String, ByteArray> = emptyMap(),
        daemon: DaemonConnection? = null,
    ): PlacedAnswer {
        val batch = coroutineContext[BatchAnswerScope.Key] != null &&
            (method == "permissions.respond" || method == "sessions.requests")
        if (method != "account.attach") start()
        val deferred = CompletableDeferred<JsonElement?>()
        val callId: Int
        val call: PendingCall
        synchronized(lock) {
            if (method == "account.attach") {
                if (daemon == null || !daemon.isCurrent()) throw droppedError()
                daemon.validate()
            }
            val canAccept = !stopped && !ended && (
                _connectionState.value is ConnectionState.Connecting ||
                    _connectionState.value is ConnectionState.Reconnecting ||
                    session != null ||
                    quiet ||
                    promoting != null
                )
            if (!canAccept) {
                throw offlineError()
            }
            if (session == null || holdsRequestsLocked()) {
                reconfirmationError(method, params, batch)?.let { throw it }
            }
            callId = nextCallId++
            call = PendingCall(
                id = callId,
                method = method,
                params = params,
                deferred = deferred,
                binaryUploads = binaryUploads,
                batchAnswer = batch,
            )
            calls[callId] = call
            if (session != null && !holdsRequestsLocked()) {
                sendCallLocked(callId)
            } else {
                queuedCallIds.add(callId)
            }
        }
        return try {
            val result = deferred.await()
            PlacedAnswer(result, call.place)
        } catch (e: CancellationException) {
            cancelCall(callId)
            // A cancelled queue entry cannot be posted. A resumed call keeps its connectionId
            // even when the channel has reset posted and wireId for the next transport.
            if (method.startsWith("sharing.") && call.connectionId == null) throw CancelledBeforeSend(e)
            throw e
        }
    }

    /** 批量有序发起多个 RPC 请求并按相同顺序返回各自结果。 */
    suspend fun requests(callsList: List<Pair<String, JsonElement>>): List<Result<JsonElement?>> {
        if (callsList.isEmpty()) return emptyList()
        start()
        val entries = synchronized(lock) {
            val canAccept = !stopped && !ended && (
                _connectionState.value is ConnectionState.Connecting ||
                    _connectionState.value is ConnectionState.Reconnecting ||
                    session != null ||
                    quiet ||
                    promoting != null
                )
            if (!canAccept) {
                return callsList.map { Result.failure(offlineError()) }
            }
            val created = callsList.map { (method, params) ->
                val id = nextCallId++
                val deferred = CompletableDeferred<JsonElement?>()
                val call = PendingCall(id = id, method = method, params = params, deferred = deferred)
                calls[id] = call
                call
            }
            for (call in created) {
                if (session != null && !holdsRequestsLocked()) {
                    sendCallLocked(call.id)
                } else {
                    queuedCallIds.add(call.id)
                }
            }
            created
        }
        return coroutineScope {
            entries.map { call ->
                async {
                    try {
                        Result.success(call.deferred.await())
                    } catch (e: CancellationException) {
                        cancelCall(call.id)
                        Result.failure(e)
                    } catch (e: Throwable) {
                        Result.failure(e)
                    }
                }
            }.awaitAll()
        }
    }

    override suspend fun sendBinary(streamId: String, data: ByteArray): JsonElement? {
        if (data.size > MAX_UPLOAD_BYTES) {
            throw HostRpcException(
                "invalid_params",
                "Attachment exceeds the 20 MB limit.",
                reason = HostRpcException.REASON_ATTACHMENT_TOO_LARGE,
            )
        }
        return requestValue(
            method = "attachments.upload",
            params = jsonObj("streamId" to streamId, "size" to data.size, "data" to binaryUploadRef(streamId)),
            binaryUploads = mapOf(streamId to data),
        )
    }

    /**
     * Runs link/QR pairing and waits for the host welcome message.
     * [confirming] is invoked once the Noise IKpsk1 handshake finishes and the host is waiting
     * for confirmation, receiving the deterministic 6-digit verification code derived from the
     * handshake hash. On approval, the host is saved to [KnownHostStore] and this channel
     * transitions smoothly into normal session traffic.
     */
    suspend fun pair(confirming: (verificationCode: String) -> Unit = {}): KnownHost {
        val deferred: CompletableDeferred<KnownHost>
        synchronized(lock) {
            pairedResult?.let { return it.getOrThrow() }
            val state = pairing ?: return _host
            if (stopped) throw CancellationException("Channel stopped")
            deferred = state.waiter ?: CompletableDeferred<KnownHost>().also { state.waiter = it }
            state.confirming = confirming
        }
        start()
        return try {
            deferred.await()
        } catch (e: CancellationException) {
            if (synchronized(lock) { provisionalPairing }) abortPairing() else stop()
            throw e
        }
    }

    private fun pairingRelayDeniedLocked() = pairingRelay?.let { it.withdrawn || ownRelayWithdrawn(it.reach) } == true

    /** A QR or link pairing can wait indefinitely for approval before there is a session to close. */
    fun recheckPairingRelay() {
        val withdrawn = mutableSetOf<Transport>()
        synchronized(lock) {
            for (joining in joiningRelays.filterNot { it.allowedLocked() }) {
                joining.releaseLocked()
                if (joining.forStandby) standbyJoinEpoch++
                withdrawn.add(joining.transport)
            }
            val checking = pairingRelay
            if (checking != null && !checking.withdrawn && ownRelayWithdrawn(checking.reach)) {
                checking.withdrawn = true
                withdrawn.add(checking.transport)
            }
        }
        for (transport in withdrawn) transport.close()
    }

    /**
     * Only the original, negotiated code session may ask to undo a grant. Never enqueue
     * this for a reconnect or send a device id. A fresh grant closes with removed, while
     * existing or superseded trust gets a preserved response. Neither needs a fallback.
     */
    fun abortPairing(): Deferred<PairingRollbackOutcome>? = synchronized(lock) {
        if (!provisionalPairing) return null
        pairingRollback?.let { return it.result }
        val rollback = PairingRollback()
        pairingRollback = rollback
        if (!grantPossible || attachMayHaveSucceeded || stopped || ended ||
            session?.features?.contains(PAIRING_ROLLBACK_FEATURE) != true
        ) {
            if (!grantPossible) rollback.outcome = PairingRollbackOutcome.NOT_GRANTED
            stop()
            rollback.result.complete(rollback.outcome)
            return rollback.result
        }
        val id = nextCallId++
        calls[id] = PendingCall(id, "pairing.rollback", jsonObj(), rollback.reply)
        sendCallLocked(id)
        // The reader records the host's verdict under the channel lock. A timeout only
        // closes the transport. It cannot turn a missing acknowledgement into success.
        scope.launch {
            withTimeoutOrNull(3_000) { rollback.reply.join() }
            stop()
        }
        rollback.result
    }

    /**
     * A channel paired without a store stays private, including subsequent welcome, rename and
     * account updates. Publish its latest snapshot once, and only then let it persist updates.
     * Serialize with the previous channel's writes so a late event cannot overwrite a re-pair.
     */
    fun commitPairing(destination: KnownHostStore, replacing: RemoteChannel?): KnownHost =
        synchronized(replacing?.lock ?: lock) {
            synchronized(lock) {
                check(store == null && pairedResult?.isSuccess == true)
                if (!provisionalPairing || pairingRollback != null || stopped || ended || _host.wasRemoved ||
                    pairingRelayDeniedLocked()
                ) {
                    throw PairingException.Dropped()
                }
                val prior = destination.hosts.firstOrNull { it.id == _host.id }
                if (prior != null) {
                    // Pairing had no store to read, so what this device kept for the computer comes in here.
                    val main = relay?.main ?: Relay.MAIN
                    _host = _host.preservingLocalStateFrom(
                        existing = prior,
                        preserveExistingOwnRelays = _welcomeState.value?.relay == null,
                        mainOrigin = main,
                        isOfficialOrigin = { isOfficialOrigin(Relay.origin(it) ?: it, main) },
                    ).copy(
                        relayRoutePreference = prior.relayRoutePreference,
                        unsignedLocalPairing = _host.unsignedLocalPairing && !prior.belongsToOtherAccount(null),
                    )
                    _hostState.value = _host
                }
                destination.save(_host)
                pairingRelay = null
                provisionalPairing = false
                publishComputerLiveLocked()
                replacing?.store = null
                store = destination
                _host
            }
        }

    /** Notifies the channel of foreground/background transitions (pace, resume TTL, fast probe, P2P lifecycle, and wakeup). */
    fun setForeground(isForeground: Boolean) {
        var shouldJoinStandby = false
        var p2pToClose: List<PeerOffer> = emptyList()
        synchronized(lock) {
            if (foreground == isForeground) return
            foreground = isForeground
            if (!isForeground) {
                giveUpComparisonLocked()
                awaySinceMs = nowMonotonicMs()
                releaseWindowsLocked()
                p2pToClose = detachP2pConnectionsLocked()
                sendPaceLocked()
            } else {
                val now = nowMonotonicMs()
                cameForwardAtMs = now
                if (isGivenUpLocked()) leftAtMs = now
                awaySinceMs = null
                failures = 0
                rdNetwork++
                rdPunchFailed = false
                p2pBackoff.reset()
                val current = session
                if (current != null) {
                    val silentSentMs = now - sentAtMs
                    val silentHeardMs = now - heardAtMs
                    val exceededHostSilence = current.version >= KEEPALIVE_VERSION &&
                        (silentSentMs >= timing.hostSilenceMs || silentHeardMs >= timing.hostSilenceMs)
                    val paceSent = sendPaceLocked()
                    if (paceSent && session === current) {
                        publishComputerLiveLocked()
                        if (current.version >= KEEPALIVE_VERSION) {
                            if (exceededHostSilence) {
                                // Away past hostSilenceMs (including timer coalescing or Doze): probe with a
                                // fresh fast ping so healthy live sockets stay intact while dead sockets fail fast.
                                pingNowLocked(fast = true, forceFresh = true)
                            } else if (silentHeardMs >= timing.waitingQuietMs) {
                                // Probe immediately so half-open sockets after brief backgrounding fail fast.
                                pingNowLocked(forceFresh = true)
                            }
                        }
                        compareSoonLocked(0L)
                        shouldJoinStandby = true
                    }
                }
                if (quiet) showQuietDropLocked()
                if (current == null && !stopped && !ended &&
                    (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline)
                ) {
                    setStateLocked(ConnectionState.Reconnecting)
                }
                wakeLocked()
            }
        }
        for (offer in p2pToClose) offer.close()
        if (shouldJoinStandby) {
            scope.launch { joinStandby() }
        }
    }

    /**
     * Enables or disables background auto-reconnect while an active session or keep-alive service
     * keeps the link running in the background. When disabled in the background, [runLoop] parks
     * cleanly after any drop instead of retrying.
     */
    fun setBackgroundKeepAlive(enabled: Boolean) {
        synchronized(lock) {
            if (backgroundKeepAlive == enabled) return
            backgroundKeepAlive = enabled
            if (stopped || ended) return
            if (enabled) {
                if (!foreground && session == null) {
                    failures = 0
                    if (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline) {
                        setStateLocked(ConnectionState.Reconnecting)
                    }
                    wakeLocked()
                }
            } else if (!foreground && session == null && !attempting) {
                // Exit any pending background backoff sleep so runLoop parks cleanly without a timer.
                wakeLocked()
            }
        }
    }

    private fun shouldStayConnectedLocked(): Boolean = foreground || backgroundKeepAlive

    private fun maySendPaddedPingsLocked(active: ActiveSession): Boolean =
        cellularOnly == false && PATH_TRIAL_FEATURE in active.features

    /** Fill in the current network's capabilities without treating it as another handoff. */
    fun setCellularOnly(cellularOnly: Boolean?) {
        synchronized(lock) {
            if (this.cellularOnly == cellularOnly) return
            // A provisional pairing can lose its network before it gets networkChanged callbacks.
            if (cellularOnly != false && comparison?.allowPaddedPings == true) giveUpComparisonLocked()
            this.cellularOnly = cellularOnly
            if (cellularOnly == true) missedPathTrial = false
            resumeMissedTrialLocked()
        }
    }

    private fun resumeMissedTrialLocked() {
        // A timer would be consumed without comparing while the first handshake is in flight.
        if (!missedPathTrial || cellularOnly != false || comparison != null) return
        missedPathTrial = false
        compareSoonLocked(0L)
    }

    /**
     * 系统网络切换时调用：
     * - 用短保活（2 秒发 ping + 3 秒无回放下）验证现有连接及待命 standby 连接；
     * - 不等待保活结果，同时并行重拨或立即对比候选路径；
     * - 当 [cellularOnly] 为 true 时跳过私网/局域网直连地址，避免无效 TCP 建连阻塞。
     */
    fun networkChanged(cellularOnly: Boolean? = null) {
        val asidesToVerify: List<AsideConnection> = synchronized(lock) {
            this.cellularOnly = cellularOnly
            if (stopped || ended) return
            giveUpComparisonLocked()
            times.networkChanged()
            pings?.networkChanged()
            leftAtMs = nowMonotonicMs()
            times.clearFailures()
            clearRegionCooldownsBeforeAttempt = true
            rdNetwork++
            desktopNetworks.value = rdNetwork
            rdPunchFailed = false
            p2pBackoff.reset()
            val kept = listOfNotNull(aside, standby)
            val current = session
            if (current == null) {
                failures = 0
                missedFailure = null
                if (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline) {
                    setStateLocked(ConnectionState.Reconnecting)
                }
                interruptAttemptLocked()
                wakeLocked()
                return
            }
            if (current.version >= KEEPALIVE_VERSION) pingNowLocked(fast = true)
            compareSoonLocked(0L)
            kept
        }
        // 在锁外并行触发待命连接短保活验证（2s ping + 3s 无回放下）
        for (kept in asidesToVerify) {
            kept.verifyFast(timing.waitingQuietMs, timing.waitingAnswerMs)
        }
    }

    /** 立即探测全部候选路径，若发现明显更快路径则无感切换。 */
    suspend fun comparePaths() {
        compareNow(failing = false)
    }

    /** Updates this host's per-host relay route preference (auto, own, or official), persists it, and re-evaluates routes. */
    fun setRelayRoutePreference(preference: HostRelayPreference) {
        val changed = synchronized(lock) {
            if (_host.relayRoutePreference == preference) {
                false
            } else {
                giveUpComparisonLocked()
                _host = _host.copy(relayRoutePreference = preference)
                _hostState.value = _host
                standbyJoinEpoch += 1L
                keepLocked()
                emitMessage(ChannelMessage.Host(_host))
                true
            }
        }
        if (changed) {
            scope.launch {
                val hasSession = synchronized(lock) { session != null }
                if (hasSession) {
                    onPreferenceChanged()
                } else {
                    synchronized(lock) {
                        if (!stopped && !ended) {
                            failures = 0
                            interruptAttemptLocked()
                            wakeLocked()
                        }
                    }
                }
            }
        }
    }

    /**
     * Applies updated official relay routing discovered for an offline or disconnected host,
     * persists the update, and wakes or redials only when routes actually changed or the channel
     * is already in `Offline`/`Failed` (avoiding interrupting an active `Connecting` cold-start dial).
     * Returns true when the channel accepted the update and scheduled/woke a reconnect.
     */
    fun healOfflineRelay(
        relay: HostRelay,
        lastRelay: String? = null,
        hasNewRegional: Boolean = false,
    ): Boolean {
        val action: Int = synchronized(lock) {
            if (stopped || _host.wasRemoved || session != null) return false
            val relayChanged = _host.relay != relay
            val nextLastRelay = lastRelay ?: if (relayChanged) null else _host.lastRelay
            val lastChanged = _host.lastRelay != nextLastRelay
            val routeChanged = relayChanged || lastChanged || hasNewRegional
            if (relayChanged || lastChanged) {
                _host = _host.copy(relay = relay, lastRelay = nextLastRelay)
                checkRdViewersLocked()
                _hostState.value = _host
                keepLocked()
                emitMessage(ChannelMessage.Host(_host))
            }
            val curState = _connectionState.value
            val isMissedState = curState is ConnectionState.Offline || curState is ConnectionState.Failed
            when {
                routeChanged -> 2 // reconnectNow (interrupt stale pre-handshake dial & wake)
                isMissedState -> 1 // wake backoff cleanly without interrupting an active dial
                else -> 0 // no-op while Connecting/Reconnecting with identical route
            }
        }
        return when (action) {
            2 -> {
                synchronized(lock) {
                    if (stopped || session != null) return false
                    if (ended) {
                        if (pairing != null || _host.wasRemoved || lastClosingReason?.forgetsDevice == true) {
                            return false
                        }
                        ended = false
                        lastClosingReason = null
                        missedProblem = null
                        missedFailure = null
                        setStateLocked(ConnectionState.Connecting)
                        restartLoopLocked()
                    } else if (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline) {
                        setStateLocked(ConnectionState.Reconnecting)
                    }
                    failures = 0
                    missedFailure = null
                    interruptAttemptLocked()
                    wakeLocked()
                }
                true
            }
            1 -> {
                synchronized(lock) {
                    if (stopped || session != null || ended) return false
                    failures = 0
                    missedFailure = null
                    if (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline) {
                        setStateLocked(ConnectionState.Reconnecting)
                    }
                    wakeLocked()
                }
                true
            }
            else -> false
        }
    }

    /** Handles local relay toggle and sign-out changes; owner-hosted connections are left untouched. */
    fun relayChanged() {
        var closeAsideConn: AsideConnection? = null
        var closeStandbyConn: AsideConnection? = null
        var closeSessionTransport: Transport? = null
        var rejoinStandby = false
        synchronized(lock) {
            if (stopped || ended) return
            checkRdViewersLocked()
            standbyJoinEpoch += 1L
            if (relay?.allowed() != false && relay?.isSignedIn() != false) {
                // Re-enabling the relay mirrors a network transition: probe active or redial.
                if (session == null) {
                    failures = 0
                    wakeLocked()
                } else {
                    if (session!!.version >= KEEPALIVE_VERSION) pingNowLocked()
                    compareSoonLocked(0L)
                }
                return
            }
            if (onKettuRelay(aside?.reach)) {
                closeAsideConn = aside
                aside = null
            }
            if (onKettuRelay(standby?.reach)) {
                closeStandbyConn = standby
                standby = null
            }
            if (onKettuRelay(session?.reach)) {
                session?.intentionalClose = true
                closeSessionTransport = session?.transport
            } else if (standby == null && session?.reach?.isRelay == false) {
                rejoinStandby = true
            }
        }
        closeAsideConn?.close()
        closeStandbyConn?.close()
        closeSessionTransport?.close()
        if (rejoinStandby) {
            scope.launch { joinStandby() }
        }
    }

    /** Handles Kettu account sign-in, sign-out, or account switch:
     * - Drops official Kettu relay sessions/standbys whenever signed out or switched to another account;
     * - Keeps LAN and permitted self-hosted sessions when the owner matches or the host is unbound;
     * - Closes sessions belonging to another account immediately;
     * - Wakes disconnected or recoverable `OTHER_ACCOUNT`-ended channels so they reconnect immediately
     *   with the updated `hello.account`.
     */
    fun accountChanged() = recheckConnections(accountChanged = true)

    /** Releases in-memory conditional list answers under system memory pressure. */
    fun trimListCache() {
        synchronized(lock) {
            lists.trimMemory()
        }
    }

    /** Refreshing the company list must not cancel a LAN dial or a permitted relay handshake. */
    fun relayPolicyChanged() = recheckConnections(accountChanged = false)

    private fun recheckConnections(accountChanged: Boolean) {
        recheckPairingRelay()
        val closeProbes = mutableSetOf<Transport>()
        val withdrawnLanes: List<OwnDataRelay>
        var closeAsideConn: AsideConnection? = null
        var closeStandbyConn: AsideConnection? = null
        var closeSessionTransport: Transport? = null
        var rejoinStandby = false
        synchronized(lock) {
            if (stopped) return
            if (accountChanged) lists.clear()
            withdrawnLanes = ownDataLanes.filterNot { it.allowedLocked() }
            for (lane in withdrawnLanes) lane.withdrawLocked()
            checkRdViewersLocked()
            if (accountChanged) standbyJoinEpoch += 1L
            val signedIn = clientProvider().account
            val signedInNow = relay?.isSignedIn() ?: (signedIn != null)
            if (accountChanged) bindLocalPairingLocked(signedIn)
            val hostBelongsElsewhere = _host.belongsToOtherAccount(signedIn)
            val activeAccount = session?.sentAccount ?: sentAccount
            val mustDropOfficial = !signedInNow || signedIn != activeAccount
            fun withdrawn(reach: HostReach?) =
                (mustDropOfficial && onKettuRelay(reach)) || ownRelayWithdrawn(reach)
            comparison?.let { closeProbes.addAll(it.withdrawRelays()) }
            // A dropped connection can promote a standby outside a comparison. Once promote()
            // starts, the reader has relinquished the socket and AsideConnection.close() is a no-op.
            promoting?.takeIf { withdrawn(it.reach) }?.let { closeProbes.add(it.transport) }
            if (withdrawn(aside?.reach)) {
                closeAsideConn = aside
                aside = null
            }
            if (withdrawn(standby?.reach)) {
                closeStandbyConn = standby
                standby = null
            }
            val currentSession = session
            if (currentSession != null) {
                if (hostBelongsElsewhere || withdrawn(currentSession.reach)) {
                    currentSession.intentionalClose = true
                    closeSessionTransport = currentSession.transport
                } else if (closeStandbyConn != null && standby == null && !currentSession.reach.isRelay) {
                    rejoinStandby = true
                }
            } else if (!accountChanged) {
                if (!ended) wakeLocked()
            } else {
                times.clearFailures()
                clearRegionCooldownsBeforeAttempt = true
                if (ended) {
                    if (pairing == null && !_host.wasRemoved && lastClosingReason?.forgetsDevice != true && !hostBelongsElsewhere) {
                        ended = false
                        lastClosingReason = null
                        missedProblem = null
                        missedFailure = null
                        failures = 0
                        setStateLocked(ConnectionState.Connecting)
                        if (runnerJob?.isActive != true) {
                            runnerJob = scope.launch { runLoop() }
                        }
                        wakeLocked()
                    }
                } else {
                    failures = 0
                    missedFailure = null
                    if (!hostBelongsElsewhere &&
                        (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline)
                    ) {
                        setStateLocked(ConnectionState.Reconnecting)
                    }
                    interruptAttemptLocked()
                    wakeLocked()
                }
            }
        }
        for (lane in withdrawnLanes) lane.end()
        for (probe in closeProbes) probe.close()
        closeAsideConn?.close()
        closeStandbyConn?.close()
        closeSessionTransport?.close()
        if (rejoinStandby) {
            scope.launch { joinStandby() }
        }
    }

    /** Updates and persists this host's device-local [KnownHost.displayName] alias (pass null/blank to clear). */
    fun setDisplayName(displayName: String?) {
        val normalized = KnownHost.normalizeHostDisplayName(displayName)
        val updated = synchronized(lock) {
            if (_host.displayName == normalized) return
            _host = _host.copy(displayName = normalized)
            _hostState.value = _host
            keepLocked()
            _host
        }
        emitMessage(ChannelMessage.Host(updated))
    }

    /** The computer took [name] as its own: it shows here, and the name kept only on this device goes. */
    fun computerRenamed(name: String) {
        if (!isHostName(name)) return
        val updated = synchronized(lock) {
            if (_host.name == name && _host.displayName == null) return
            _host = _host.copy(name = name, displayName = null)
            _hostState.value = _host
            keepLocked()
            _host
        }
        emitMessage(ChannelMessage.Host(updated))
    }

    /**
     * Immediately wakes backoff or interrupts a stalled pre-handshake attempt to redial now.
     * Also restarts the loop after recoverable non-forgetting closures (e.g. UPDATE_HOST,
     * OTHER_ACCOUNT, INVALID) when the user explicitly taps Retry.
     */
    fun retry() {
        synchronized(lock) {
            if (stopped || session != null) return
            times.clearFailures()
            clearRegionCooldownsBeforeAttempt = true
            if (ended) {
                if (pairing != null || _host.wasRemoved || lastClosingReason?.forgetsDevice == true) {
                    return
                }
                ended = false
                lastClosingReason = null
                missedProblem = null
                missedFailure = null
                failures = 0
                manualRetryPending = true
                setStateLocked(ConnectionState.Connecting)
                restartLoopLocked()
                wakeLocked()
                return
            }
            failures = 0
            missedFailure = null
            manualRetryPending = true
            if (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline) {
                setStateLocked(ConnectionState.Reconnecting)
            }
            interruptAttemptLocked()
            wakeLocked()
        }
    }

    /** Starts the loop again after [endChannel]. The loop that called it may still be returning, so this one waits. */
    private fun restartLoopLocked() {
        val previous = runnerJob
        runnerJob = scope.launch {
            previous?.join()
            runLoop()
        }
    }

    private fun interruptAttemptLocked() {
        if (currentAttemptHandshaken?.get() == true) return
        attemptInterrupted = true
        currentAttemptJob?.cancel()
    }

    /** 请求主机将本设备重命名为 [name]（先按主机规则规范化，空白名称抛 `invalid_params`）。 */
    fun rename(name: String) {
        val clean = normalizedDeviceName(name)
            ?: throw HostRpcException(
                "invalid_params",
                "Device name is empty.",
                reason = HostRpcException.REASON_EMPTY_DEVICE_NAME,
            )
        synchronized(lock) {
            val current = session ?: throw offlineError()
            try {
                for (frame in current.channel.seal(NoiseChannel.Message.Json(renameMessage(clean)))) {
                    current.transport.send(frame)
                }
                sentLocked()
            } catch (_: Throwable) {
                current.transport.close()
                throw droppedError()
            }
        }
    }

    /** 读取本设备在主机上的推送通知设置，并同步缓存主机 Ed25519 签名公钥。 */
    suspend fun notifications(): NotificationsState =
        notificationsRequest("notifications.get", JsonNull)

    /** 更新本设备在主机上的推送目标与通知偏好设置。 */
    suspend fun setNotifications(update: NotificationsUpdate): NotificationsState =
        notificationsRequest("notifications.set", update.toJson())

    private suspend fun notificationsRequest(method: String, params: JsonElement): NotificationsState {
        val result = try {
            requestValue(method, params)
        } catch (e: HostRpcException) {
            if (e.code == "unavailable") throw PushException(PushException.Reason.UNSUPPORTED, "Host does not support push notifications")
            throw e
        }
        val state = NotificationsState.fromJson(result)
            ?: throw PushException(PushException.Reason.INVALID_STATE, "Host returned invalid notification state")
        val relayId = synchronized(lock) { _host.relay?.id }
        if (relayId != null && relayId != state.hostId) {
            throw PushException(PushException.Reason.INVALID_STATE, "Host signing key does not match relay ID")
        }
        synchronized(lock) {
            if (_host.signingKey == null || !_host.signingKey!!.contentEquals(state.hostKey)) {
                _host = _host.copy(signingKey = state.hostKey)
                _hostState.value = _host
                keepLocked()
            }
        }
        return state
    }

    /** 永久停止通道，释放连接、定时器与所有等待中的请求。 */
    fun stop() {
        val rollback: PairingRollback?
        val pairingWaiter: CompletableDeferred<KnownHost>?
        val movedTransport: Transport?
        val ownLanes: List<OwnDataRelay>
        val joining: List<Transport>
        val asides: List<AsideConnection>
        val p2pToClose: List<PeerOffer>
        synchronized(lock) {
            if (stopped) return
            stopped = true
            lists.reset()
            rollback = pairingRollback
            pairingWaiter = pairing?.waiter
            if (pairingWaiter != null) {
                pairedResult = Result.failure(CancellationException("Channel stopped"))
                pairing = null
            }
            runnerJob?.cancel()
            runnerJob = null
            currentAttemptJob?.cancel()
            currentAttemptJob = null
            currentAttemptHandshaken = null
            regionWatchJob?.cancel()
            regionWatchJob = null
            compareTimerJob?.cancel()
            compareTimerJob = null
            compareAgainJob?.cancel()
            compareAgainJob = null
            clearPutOffLocked()
            failbackTimerJob?.cancel()
            failbackTimerJob = null
            movedTransport = movedTarget?.session?.transport
            movedTarget = null
            joining = joiningRelays.map { it.transport }
            joiningRelays.clear()
            ownLanes = ownDataLanes.toList()
            ownDataLanes.clear()
            asides = clearAsidesLocked()
            reconnectingTimerJob?.cancel()
            reconnectingTimerJob = null
            quietTimerJob?.cancel()
            quietTimerJob = null
            p2pToClose = dropLocked(keepingSession = false)
            failQueuedLocked()
            wakeLocked()
        }
        pairingWaiter?.completeExceptionally(CancellationException("Channel stopped"))
        movedTransport?.close()
        for (transport in joining) transport.close()
        for (lane in ownLanes) lane.end()
        for (a in asides) a.close()
        for (offer in p2pToClose) offer.close()
        scope.cancel()
        // The result outlives the channel job, including a late abort by the same owner.
        rollback?.result?.complete(rollback.outcome)
    }

    // ==================== 连接主循环 ====================

    private suspend fun runLoop() {
        val removed = synchronized(lock) { _host.wasRemoved }
        if (removed) {
            emitMessage(ChannelMessage.Closing(ClosingReason.REMOVED))
            endChannel(ClosingReason.REMOVED, null)
            return
        }

        while (true) {
            val check = synchronized(lock) {
                if (stopped) return
                val move = movedTarget
                movedTarget = null
                LoopCheck(shouldStayConnectedLocked(), move, pairing, wakeGeneration)
            }
            val keepConnected = check.keepConnected
            val move = check.move
            val currentPairing = check.pairing
            if (!keepConnected && move == null) {
                sleepInterruptible(
                    durationMs = null,
                    expectedWakeGen = check.wakeGen,
                    requireBackground = true,
                )
                continue
            }
            if (currentPairing != null) {
                val noRouteOrExpired = synchronized(lock) {
                    pairingTimeLeftLocked() <= 0L || (_host.addresses.isEmpty() && _host.relay == null)
                }
                if (noRouteOrExpired) {
                    val failure = synchronized(lock) { pairingFailureFromRelay(missedProblem, missedFailure) }
                    failPairing(failure ?: PairingException.Unreachable())
                    return
                }
            }

            val resumeReq = if (move != null) {
                move.resume
            } else {
                synchronized(lock) { resumeToken?.let { ResumeRequest(it, receivedCount) } }
            }

            val result: AttemptResult = if (move != null) {
                AttemptResult.Welcomed(move.session, move.welcome)
            } else {
                synchronized(lock) {
                    attempting = true
                    regionUpdatedWhileAttempting = false
                    if (pairing == null &&
                        (_connectionState.value is ConnectionState.Failed || _connectionState.value is ConnectionState.Offline)
                    ) {
                        retryFromMissed = true
                        setStateLocked(ConnectionState.Reconnecting)
                    } else {
                        retryFromMissed = false
                    }
                }
                try {
                    attemptRound(resumeReq)
                } finally {
                    synchronized(lock) {
                        attempting = false
                        roundClock = null
                        reconnectingClock?.update(false)
                    }
                }
            }

            if (synchronized(lock) { pairing != null && !stopped }) {
                val failure = pairingFailureFromAttempt(result)
                if (failure != null) {
                    failPairing(failure)
                    return
                }
            }

            when (result) {
                is AttemptResult.Welcomed -> {
                    val active = result.session
                    val welcome = result.welcome
                    var shouldJoinStandby = false
                    var asidesToClose: List<AsideConnection> = emptyList()
                    var dropStaleWelcome = false
                    var droppedPairing = false
                    val stoppedNow = synchronized(lock) {
                        val withdrawn = result.joining?.let {
                            val denied = !it.allowedLocked()
                            it.releaseLocked()
                            denied
                        } == true
                        if (stopped) return@synchronized true
                        val currentAccount = clientProvider().account
                        val staleOfficial = onKettuRelay(active.reach) &&
                            (officialUnavailable(active.reach) || (pairing == null && active.sentAccount != currentAccount))
                        val staleOwn = ownRelayWithdrawn(active.reach) || pairingRelay?.withdrawn == true
                        if (staleOfficial || staleOwn || withdrawn) {
                            droppedPairing = currentPairing != null && (staleOwn || withdrawn)
                            dropStaleWelcome = true
                            return@synchronized false
                        }
                        failures = 0
                        active.version = welcome.version
                        active.features = welcome.features
                        val resumed = resumeReq != null && welcome.resumed != null
                        val wasQuiet = quiet
                        endQuietLocked(showing = false)
                        if (!resumed) {
                            endSessionLocked()
                            if (move != null || wasQuiet) {
                                setStateLocked(ConnectionState.Reconnecting)
                            }
                            asidesToClose = clearAsidesLocked()
                        }
                        keptTimerJob?.cancel()
                        keptTimerJob = null
                        keptUntilMs = null
                        resumeToken = welcome.resume
                        if (active.handshakeMs != null) {
                            times.sample(active.reach.pathKey, active.handshakeMs.toDouble())
                        }
                        if (onKettuRelay(active.reach)) active.relaySinceMs = nowMonotonicMs()
                        session = active
                        sentAccount = active.sentAccount
                        connectionId += 1
                        val handoff = active.transport as? HandoffTransport
                        val paced = active.reach.pacesUploads(active.version, handoff?.joinedGroup) { cloudRelayTier(it) }
                        val probes = handoff?.probes ?: ConnectionPings()
                        uploads = UploadQueue(lock, scope, nowMonotonicMs, paced, probes) { verifiesRoute ->
                            sendMessageLocked(NoiseChannel.Message.Json(pingMessage()), closeOnFailure = !verifiesRoute)
                        }
                        sentAtMs = nowMonotonicMs()
                        missedProblem = null
                        missedFailure = null
                        lastClosingReason = null
                        manualRetryPending = false
                        retryFromMissed = false
                        regionUpdatedWhileAttempting = false
                        rememberWelcomeLocked(welcome, active.reach)
                        lists.welcome(
                            hostId = _host.id,
                            deviceId = welcome.deviceId,
                            localDeviceId = ownDeviceIdLocked(),
                            hostAccount = _host.accountId,
                            clientAccount = active.sentAccount,
                            welcome = welcome,
                        )
                        if (resumed) {
                            checkRdViewersLocked(welcome)
                            tellRdEndedLocked()
                        }
                        emitMessage(ChannelMessage.Host(_host))
                        emitMessage(ChannelMessage.Features(welcome.features))
                        emitMessage(ChannelMessage.Terminal(welcome.terminal))
                        sendPaceLocked()
                        sentPrefer = null
                        sentPreferSponsor = null
                        if (welcome.version >= KEEPALIVE_VERSION) {
                            startKeepAliveLocked(connectionId)
                        }
                        // A quiet reconnect or a move can resume without an Online transition.
                        if (resumed) emitMessage(ChannelMessage.Resumed)
                        sayReachLocked(active.reach, always = true)
                        // A relay picked during the move need not wait for the anti-flap failback.
                        val transitionedAt = nowMonotonicMs()
                        lastRouteTransitionMs = transitionedAt - if (asked) timing.failbackCooldownMs else 0L
                        lastFailbackCheckMs = lastRouteTransitionMs
                        setStateLocked(ConnectionState.Online)
                        finishPairingLocked()
                        publishComputerLiveLocked()
                        val again = if (resumed) resendingCallsLocked(welcome.resumed ?: 0) else emptyList()
                        val waiting = (again + queuedCallIds).sorted()
                        queuedCallIds.clear()
                        for (id in waiting) sendCallLocked(id)
                        expectAnswerLocked()
                        if (active.reach.isRelay) {
                            compareSoonLocked(if (asked) 0L else timing.compareAfterMs)
                            scheduleFailbackCheckLocked()
                        } else {
                            clearFailbackTimerLocked()
                            if (times.awayFrom(active.reach.pathKey)) compareSoonLocked(PathTimes.AWAY_COMPARE_MS)
                            shouldJoinStandby = true
                        }
                        false
                    }
                    for (a in asidesToClose) a.close()
                    if (stoppedNow) {
                        active.transport.close()
                        return
                    }
                    if (dropStaleWelcome) {
                        active.transport.close()
                        if (droppedPairing) {
                            failPairing(PairingException.Dropped())
                            return
                        }
                        continue
                    }
                    relay?.regions?.let(::leaveBarredRelays)
                    scope.launch { sendPreference() }
                    if (shouldJoinStandby) {
                        scope.launch { joinStandby() }
                    }

                    val ending = serveLoop()
                    synchronized(lock) { cancelComparisonLocked() }
                    // The ten-minute mark can fall between the last pong and this end.
                    confirmRelayStability()
                    // Before commit, a lost connection ends this attempt. Replaying an
                    // attach or rollback on a new session could affect another approval.
                    synchronized(lock) {
                        if (provisionalPairing) {
                            stop()
                            return
                        }
                    }
                    when (ending) {
                        is Ending.Moved -> {
                            var oldAsideToClose: AsideConnection? = null
                            synchronized(lock) {
                                val old = session
                                val keep = keepAside
                                keepAside = false
                                closeConnectionLocked(closingTransport = !keep)
                                if (keep && old != null && old.transport is HandoffTransport) {
                                    if (ending.heldFrame != null) old.transport.putBack(ending.heldFrame)
                                    oldAsideToClose = aside
                                    aside = makeAsideLocked(old.transport, old.channel, old.reach, old.dialedAtMs)
                                }
                            }
                            oldAsideToClose?.close()
                            continue
                        }
                        is Ending.Reclaimed -> {
                            synchronized(lock) {
                                val current = session
                                if (current != null) {
                                    // A reclaimed transport still has a new welcome and new viewer leases.
                                    movedTarget = PendingMove(current.copy(), ending.welcome, reclaimedResume)
                                }
                                reclaimedResume = null
                                closeConnectionLocked(closingTransport = false)
                            }
                            continue
                        }
                        is Ending.Dropped, is Ending.Closing -> Unit
                    }

                    // Record unexpected drops immediately (including on RelayRegionService) so
                    // reconnects and standby fallbacks skip the just-dropped node.
                    if (ending is Ending.Dropped) {
                        val (dropped, heardMs, unexpected) = synchronized(lock) {
                            val current = session.takeUnless { stopped }
                            Triple(current, heardAtMs, current?.intentionalClose == false)
                        }
                        if (dropped != null) failed(dropped.reach, dropped.dialedAtMs, heardMs, unexpectedDrop = unexpected)
                    }

                    // If a standby connection is ready and the session can resume, promote it immediately.
                    val keptAside: AsideConnection? = synchronized(lock) {
                        if (stopped) return
                        if (ending is Ending.Dropped && resumeToken != null) {
                            val candidate = takeAsideLocked()
                            if (candidate != null) {
                                lastOnlineWallMs = nowWallMs()
                                closeConnectionLocked(closingTransport = true)
                                promoting = candidate
                            }
                            candidate
                        } else {
                            null
                        }
                    }
                    if (keptAside != null) {
                        val promotedMove = try {
                            promoteAside(keptAside)
                        } catch (e: CancellationException) {
                            keptAside.transport.close()
                            throw e
                        } catch (_: Throwable) {
                            null
                        } finally {
                            synchronized(lock) { promoting = null }
                        }
                        val (stoppedMeanwhile, shouldContinue) = synchronized(lock) {
                            val accepted = !stopped && promotedMove != null && !ownRelayWithdrawn(promotedMove.session.reach)
                            if (accepted) movedTarget = promotedMove
                            stopped to accepted
                        }
                        if (!shouldContinue) promotedMove?.session?.transport?.close()
                        if (stoppedMeanwhile) return
                        if (shouldContinue) continue
                    }

                    val closingReason = (ending as? Ending.Closing)?.reason
                    var p2pToClose: List<PeerOffer> = emptyList()
                    val (wasStopped, terminalStop) = synchronized(lock) {
                        val keepSession = resumeToken != null && ending !is Ending.Closing
                        if (closingReason != null && (!closingReason.reconnects || closingReason == ClosingReason.REMOTE_OFF)) {
                            endRdViewersLocked(withdrawn = true)
                        }
                        p2pToClose = dropLocked(keepingSession = keepSession)
                        if (stopped) return@synchronized true to true
                        if (closingReason != null) {
                            hostClosedLocked(closingReason)
                            if (!closingReason.reconnects) {
                                return@synchronized false to true
                            }
                        }
                        if (closingReason == null && keptUntilMs != null && (!foreground || isReturningLocked())) {
                            quiet = true
                            if (foreground) showQuietDropLocked()
                        } else {
                            setStateLocked(ConnectionState.Reconnecting)
                        }
                        false to false
                    }
                    for (offer in p2pToClose) offer.close()
                    if (wasStopped) return
                    if (terminalStop) {
                        endChannel(closingReason, null)
                        return
                    }
                    continue
                }
                is AttemptResult.Closing -> {
                    val stopAfter = synchronized(lock) {
                        if (!result.reason.reconnects || result.reason == ClosingReason.REMOTE_OFF) {
                            endRdViewersLocked(withdrawn = true)
                        }
                        endSessionLocked()
                        missedFailure = null
                        manualRetryPending = false
                        retryFromMissed = false
                        regionUpdatedWhileAttempting = false
                        hostClosedLocked(result.reason)
                        !result.reason.reconnects
                    }
                    if (stopAfter) {
                        endChannel(result.reason, null)
                        return
                    }
                }
                is AttemptResult.Failed -> {
                    synchronized(lock) {
                        expireKeptLocked()
                        missedProblem = result.relay
                        missedFailure = result.failure
                        sayReachLocked(HostReach.Missed(result.relay))
                    }
                }
                AttemptResult.Refused -> {
                    synchronized(lock) {
                        expireKeptLocked()
                        missedProblem = null
                        missedFailure = ConnectionFailure.HANDSHAKE_REFUSED
                        sayReachLocked(HostReach.Missed(null))
                    }
                }
                AttemptResult.Lost -> {
                    synchronized(lock) {
                        expireKeptLocked()
                        missedProblem = null
                        missedFailure = ConnectionFailure.WELCOME_TIMEOUT
                        sayReachLocked(HostReach.Missed(null))
                    }
                }
                AttemptResult.Interrupted -> {
                    // Interrupted by manual retry(), heal, or networkChanged(); redial immediately without backoff.
                    synchronized(lock) {
                        retryFromMissed = false
                        regionUpdatedWhileAttempting = false
                    }
                    continue
                }
            }

            val waitCheck = synchronized(lock) {
                if (stopped) return
                // A state observer can retry inline before this round starts waiting.
                val waitGeneration = wakeGeneration
                failures += 1
                if (pairing != null) {
                    minOf(backoffMsLocked(), maxOf(pairingTimeLeftLocked(), 0L)) to wakeGeneration
                } else {
                    endQuietLocked(showing = true)
                    val wakeNow = regionUpdatedWhileAttempting
                    regionUpdatedWhileAttempting = false
                    // Pause the timer during a lookup, but count the whole wait once a round has failed.
                    val overdue = reconnectingClock?.let { it.elapsedIncludingWaitMs() >= timing.reconnectingMs } == true
                    val showImmediately = overdue || manualRetryPending || retryFromMissed || !isTransientFailureLocked()
                    manualRetryPending = false
                    retryFromMissed = false
                    if (result !is AttemptResult.Closing) {
                        if (showImmediately) {
                            setStateLocked(missedStateLocked())
                        } else if (_connectionState.value is ConnectionState.Connecting) {
                            if (timing.reconnectingMs > 0L) {
                                setStateLocked(ConnectionState.Reconnecting)
                            } else {
                                setStateLocked(missedStateLocked())
                            }
                        } else if (_connectionState.value !is ConnectionState.Reconnecting) {
                            setStateLocked(missedStateLocked())
                        }
                    }
                    if (wakeNow) {
                        failures = 0
                        0L to wakeGeneration
                    } else if (wakeGeneration != waitGeneration) {
                        0L to waitGeneration
                    } else {
                        val wait = backoffMsLocked()
                        emitMessage(ChannelMessage.Waiting(attempt = failures + 1, untilEpochMs = nowWallMs() + wait))
                        wait to waitGeneration
                    }
                }
            }
            sleepInterruptible(durationMs = waitCheck.first, expectedWakeGen = waitCheck.second)
        }
    }

    private data class LoopCheck(
        val keepConnected: Boolean,
        val move: PendingMove?,
        val pairing: PairingState?,
        val wakeGen: Long,
    )

    // ==================== 并发拨号与握手 ====================

    private fun defaultMissFailure(hasRelayRoute: Boolean, relayDisabled: Boolean): ConnectionFailure = when {
        hasRelayRoute -> ConnectionFailure.RELAY_UNREACHABLE
        relayDisabled -> ConnectionFailure.RELAY_DISABLED
        else -> ConnectionFailure.DIRECT_UNREACHABLE
    }

    /**
     * Whether the app has been in the background, and this device silent, for as long as the host
     * waits before it gives a connection up, which was dialed at [dialedMs]. An app that is kept
     * alive there goes on pinging, unless the device sleeps.
     */
    private fun isGivenUpLocked(dialedMs: Long? = null): Boolean {
        val away = awaySinceMs ?: return false
        val activeMs = maxOf(away, sentAtMs, dialedMs ?: away)
        return nowMonotonicMs() - activeMs >= timing.hostSilenceMs
    }

    /**
     * Whether this device left a connection, dialed at [dialedMs] and last heard on at [heardMs],
     * for another network or for the background until the host gave it up. That it ended then says
     * nothing of its path. A connection heard on for longer than [LEFT_BEHIND_MS] after was not left.
     */
    private fun hasLeftLocked(dialedMs: Long, heardMs: Long = dialedMs): Boolean {
        val left = leftAtMs
        return (left != null && dialedMs < left && heardMs < left + LEFT_BEHIND_MS) || isGivenUpLocked(dialedMs)
    }

    /** Notes that this device sent something, perhaps after a silence too long for the host. */
    private fun sentLocked() {
        val now = nowMonotonicMs()
        if (isGivenUpLocked()) leftAtMs = now
        sentAtMs = now
    }

    /**
     * Counts a failure of a path, which is then tried after the others for a while, unless this
     * device left its connection. A dial that failed was never heard on.
     */
    private suspend fun failed(
        reach: HostReach,
        dialedMs: Long,
        heardMs: Long = dialedMs,
        unexpectedDrop: Boolean = false,
    ) {
        synchronized(lock) {
            if (hasLeftLocked(dialedMs, heardMs)) return
            times.failed(reach.pathKey)
        }
        if (reach is HostReach.Relay) {
            clearRegionCooldownsIfAsked()
            relay?.regions?.failed(reach.origin, unexpected = unexpectedDrop && reach.own != true)
        }
    }

    /**
     * A dial of a relay ended. One that did not reach it counts as a failure of its path, unless this
     * device left meanwhile. The region service counts an official relay's dials for the day, and
     * its failures with them.
     */
    private fun relayDialed(origin: String, attempt: RelayAttempt, isOfficial: Boolean, dialedMs: Long): Job? {
        val unreachable = attempt == RelayAttempt.UNREACHABLE
        if (unreachable) {
            synchronized(lock) {
                if (hasLeftLocked(dialedMs)) return null
                times.failed("relay $origin")
            }
        }
        val regions = relay?.regions ?: return null
        if (!isOfficial && !unreachable) return null
        return scope.launch {
            if (unreachable) clearRegionCooldownsIfAsked()
            if (isOfficial) regions.dialed(origin, attempt, official = true) else regions.failed(origin, unexpected = false)
        }
    }

    /**
     * Has the region service forget its failures, once, after a network change or a retry: before
     * the next attempt, or before it is told of a new one, which is not to be forgotten with them.
     */
    private suspend fun clearRegionCooldownsIfAsked() {
        val asked = synchronized(lock) {
            clearRegionCooldownsBeforeAttempt.also { clearRegionCooldownsBeforeAttempt = false }
        }
        if (asked) relay?.regions?.clearTransientCooldowns(refreshRegions = false)
    }

    private suspend fun attemptRound(resume: ResumeRequest?): AttemptResult {
        val joining = JoiningRelay()
        var welcomed = false
        try {
            val result = attemptRound(resume, joining)
            if (result is AttemptResult.Welcomed && result.session.reach.isRelay) {
                welcomed = true
                return result.copy(joining = joining)
            }
            return result
        } finally {
            if (!welcomed) synchronized(lock) { joining.releaseLocked() }
        }
    }

    private suspend fun attemptRound(resume: ResumeRequest?, joining: JoiningRelay): AttemptResult {
        clearRegionCooldownsIfAsked()
        val clock = RelayTokenWait(nowMonotonicMs)
        val ctx = synchronized(lock) {
            val p = pairing
            if (p == null) roundClock = clock
            val pairingLeft = if (p == null) null else maxOf(1L, pairingTimeLeftLocked())
            val dialLimit = if (pairingLeft == null) timing.attemptMs else minOf(timing.attemptMs, pairingLeft)
            val tokenLimit = if (pairingLeft == null) timing.tokenMs else minOf(timing.tokenMs, pairingLeft)
            val hostRelay = _host.relay
            val relayAccess = relay
            val isOfficial: (String) -> Boolean = { origin ->
                if (relayAccess != null) isOfficialOrigin(origin, relayAccess.main) else false
            }
            val hasCloudConfigured = hostRelay != null && relayAccess != null && hostRelay.hasCloudRelays(relayAccess.main, isOfficial)
            val relayDisabled = hasCloudConfigured && !relayAccess.allowed()
            attemptInterrupted = false
            AttemptContext(
                host = _host,
                secret = p?.secret,
                device = p?.device,
                dialLimitMs = dialLimit,
                pairingLimitMs = pairingLeft,
                welcomeLimitMs = timing.welcomeMs,
                relayRoute = buildRelayRouteLocked(
                    excluding = null,
                    dialTimeoutMs = dialLimit,
                    tokenTimeoutMs = tokenLimit,
                    clock = clock,
                ),
                regions = relayAccess?.regions != null,
                relayDisabled = relayDisabled,
                cellularOnly = cellularOnly == true,
            )
        }
        val hostSnapshot = ctx.host
        val pairingSecret = ctx.secret
        val pairingDev = ctx.device
        val dialLimitMs = ctx.dialLimitMs
        val pairingLimitMs = ctx.pairingLimitMs
        val welcomeLimitMs = ctx.welcomeLimitMs
        val relayRoute = ctx.relayRoute
        val hasRegions = ctx.regions
        val relayDisabled = ctx.relayDisabled
        val directAddresses = filterDirectAddresses(hostSnapshot.addresses, ctx.cellularOnly)
        if (directAddresses.isEmpty() && relayRoute == null) {
            return AttemptResult.Failed(
                relay = null,
                failure = when {
                    relayDisabled -> ConnectionFailure.RELAY_DISABLED
                    hostSnapshot.addresses.isNotEmpty() -> ConnectionFailure.DIRECT_UNREACHABLE
                    else -> ConnectionFailure.NO_ROUTES
                },
            )
        }

        val handshakenFlag = java.util.concurrent.atomic.AtomicBoolean(false)
        val dialedMs = nowMonotonicMs()
        val joinedRelay = java.util.concurrent.atomic.AtomicReference<HostReach.Relay?>(null)
        val settledRelay = java.util.concurrent.atomic.AtomicReference<Pair<RelayProblem?, ConnectionFailure?>?>(null)
        val sawRefused = java.util.concurrent.atomic.AtomicBoolean(false)
        val openedTransport = java.util.concurrent.atomic.AtomicReference<Transport?>(null)
        val attemptResult: AttemptResult = try {
            coroutineScope {
                val work = async {
                    val key = deviceKey()
                    val opened = raceHandshakes(
                        joining = joining,
                        addresses = directAddresses,
                        relayRoute = relayRoute,
                        hostKey = hostSnapshot.publicKey,
                        key = key,
                        psk = pairingSecret,
                        dialLimitMs = dialLimitMs,
                        clock = clock,
                        relayDisabled = relayDisabled,
                        onMissed = { problem, failure ->
                            settledRelay.set(problem to failure)
                            synchronized(lock) {
                                missedProblem = problem
                                missedFailure = failure
                            }
                        },
                        onRefused = {
                            sawRefused.set(true)
                        },
                    )
                    openedTransport.set(opened.transport)
                    handshakenFlag.set(true)
                    (opened.reach as? HostReach.Relay)?.let { joinedRelay.set(it) }
                    try {
                        val channel = opened.channel
                        val clientSnapshot = clientProvider()
                        val hello = helloMessage(
                            client = clientSnapshot,
                            pairing = pairingDev,
                            pairingRollback = pairingDev != null && synchronized(lock) { provisionalPairing },
                            resume = resume,
                            regions = hasRegions,
                            toolOutputAppend = true,
                            responseStream = true,
                            deviceListWatch = true,
                            rdRelay = true,
                            computerLive = true,
                            p2p = peers != null,
                        )
                        synchronized(lock) {
                            if (opened.reach.isRelay && !joining.allowedLocked()) throw PairingException.Dropped()
                            if (pairingDev == null) return@synchronized
                            check(!stopped && pairingRollback == null)
                            val reach = opened.reach
                            if (reach is HostReach.Relay && !onKettuRelay(reach)) {
                                pairingRelay = PairingRelay(reach, opened.transport)
                                if (pairingRelayDeniedLocked()) throw PairingException.Dropped()
                            }
                            grantPossible = true
                        }
                        for (frame in channel.seal(NoiseChannel.Message.Json(hello))) {
                            opened.transport.send(frame)
                        }
                        if (pairingSecret != null) {
                            val verificationCode = PairingCode.verificationCode(opened.handshakeHash)
                            val confirming = synchronized(lock) {
                                if (pairingRelayDeniedLocked()) throw PairingException.Dropped()
                                pairing?.confirming
                            }
                            confirming?.invoke(verificationCode)
                        }
                        suspend fun readWelcome(): AttemptResult {
                            while (true) {
                                val frame = opened.transport.receive()
                                val msg = channel.open(frame) as? NoiseChannel.Message.Json ?: continue
                                val welcome = Welcome.fromJson(msg.value)
                                if (welcome != null) {
                                    return AttemptResult.Welcomed(
                                        ActiveSession(
                                            transport = opened.transport,
                                            channel = channel,
                                            reach = opened.reach,
                                            dialedAtMs = dialedMs,
                                            handshakeMs = opened.rttMs,
                                            sentAccount = clientSnapshot.account,
                                        ),
                                        welcome,
                                    )
                                }
                                opened.transport.close()
                                if (msg.value.str("type") == "closing") {
                                    val reason = ClosingReason.fromRawValue(msg.value.str("reason"))
                                    if (reason != null) return AttemptResult.Closing(reason)
                                }
                                return AttemptResult.Lost
                            }
                        }
                        if (pairingSecret != null) {
                            // After the pairing handshake succeeds, let the host owner confirm at their own pace.
                            readWelcome()
                        } else {
                            withTimeoutOrNull(welcomeLimitMs) {
                                readWelcome()
                            } ?: run {
                                opened.transport.close()
                                AttemptResult.Lost
                            }
                        }
                    } catch (e: Throwable) {
                        opened.transport.close()
                        throw e
                    }
                }
                synchronized(lock) {
                    currentAttemptJob = work
                    currentAttemptHandshaken = handshakenFlag
                    // An interruption since the route was read found no job to cancel.
                    if (attemptInterrupted) interruptAttemptLocked()
                }
                val pairingTimeoutJob = if (pairingLimitMs != null) {
                    launch {
                        delay(pairingLimitMs)
                        // After the pairing handshake succeeds, let the host owner confirm at their own pace.
                        if (handshakenFlag.get()) return@launch
                        work.cancel()
                    }
                } else {
                    null
                }
                try {
                    work.await()
                } finally {
                    pairingTimeoutJob?.cancel()
                    synchronized(lock) {
                        if (currentAttemptJob === work) {
                            currentAttemptJob = null
                            currentAttemptHandshaken = null
                        }
                    }
                }
            }
        } catch (_: RefusedException) {
            AttemptResult.Refused
        } catch (e: CancellationException) {
            // A welcome that came just as this was cancelled is lost with its connection still open.
            openedTransport.get()?.close()
            val (wasStopped, wasInterrupted) = synchronized(lock) {
                val interrupted = attemptInterrupted
                attemptInterrupted = false
                stopped to interrupted
            }
            if (wasStopped) throw e
            if (wasInterrupted) {
                AttemptResult.Interrupted
            } else if (handshakenFlag.get()) {
                AttemptResult.Lost
            } else {
                val settled = settledRelay.get()
                when {
                    settled != null -> AttemptResult.Failed(settled.first, settled.second)
                    sawRefused.get() -> AttemptResult.Refused
                    else -> AttemptResult.Failed(
                        relay = if (relayRoute == null) null else RelayProblem.UNREACHABLE,
                        failure = defaultMissFailure(relayRoute != null, relayDisabled),
                    )
                }
            }
        } catch (e: MissedException) {
            AttemptResult.Failed(e.relay, e.failure)
        } catch (_: Throwable) {
            if (handshakenFlag.get()) {
                AttemptResult.Lost
            } else {
                val settled = settledRelay.get()
                if (settled != null) {
                    AttemptResult.Failed(settled.first, settled.second)
                } else {
                    AttemptResult.Failed(
                        relay = if (relayRoute == null) null else RelayProblem.UNREACHABLE,
                        failure = defaultMissFailure(relayRoute != null, relayDisabled),
                    )
                }
            }
        }
        if (attemptResult is AttemptResult.Lost && pairingSecret == null) {
            joinedRelay.get()?.let { failed(it, dialedMs) }
        }
        return attemptResult
    }

    private data class AttemptContext(
        val host: KnownHost,
        val secret: ByteArray?,
        val device: PairingDevice?,
        val dialLimitMs: Long,
        val pairingLimitMs: Long?,
        val welcomeLimitMs: Long,
        val relayRoute: (suspend () -> Pair<Transport, HostReach>)?,
        val regions: Boolean,
        val relayDisabled: Boolean,
        val cellularOnly: Boolean,
    )

    private sealed class RaceOutcome {
        data class Branch(val isDirect: Boolean, val result: Result<OpenedRoute>) : RaceOutcome()
        data object DirectTimedOut : RaceOutcome()
    }

    private suspend fun raceHandshakes(
        joining: JoiningRelay,
        addresses: List<DirectAddress>,
        relayRoute: (suspend () -> Pair<Transport, HostReach>)?,
        hostKey: ByteArray,
        key: NoiseKeyPair,
        psk: ByteArray?,
        dialLimitMs: Long,
        clock: RelayTokenWait,
        relayDisabled: Boolean = false,
        onMissed: (RelayProblem?, ConnectionFailure?) -> Unit = { _, _ -> },
        onRefused: () -> Unit = {},
    ): OpenedRoute {
        val results = Channel<RaceOutcome>(Channel.UNLIMITED) { undelivered ->
            (undelivered as? RaceOutcome.Branch)?.result?.getOrNull()?.transport?.close()
        }
        // Detach child races onto a channel-owned SupervisorJob so the first handshake winner
        // returns immediately without waiting for slow direct-IP sockets to unwind.
        val raceJob = SupervisorJob(scope.coroutineContext[Job])
        val raceScope = CoroutineScope(raceJob + dispatcher)
        val directJobs = ArrayList<Job>(addresses.size)

        for (address in addresses) {
            val job = raceScope.launch {
                var openedTransport: Transport? = null
                val res = runCatching {
                    val (tr, reach) = connect(address) to HostReach.Direct(address)
                    openedTransport = tr
                    if (!raceJob.isActive || coroutineContext[Job]?.isActive != true) {
                        tr.close()
                        throw CancellationException("Handshake race already finished")
                    }
                    val route = shake(tr, reach, hostKey, key, psk)
                    openedTransport = null
                    route
                }
                if (res.isFailure) {
                    openedTransport?.close()
                }
                val route = res.getOrNull()
                if (route != null && (!raceJob.isActive || coroutineContext[Job]?.isActive != true)) {
                    route.transport.close()
                    return@launch
                }
                if (!results.trySend(RaceOutcome.Branch(isDirect = true, result = res)).isSuccess) {
                    route?.transport?.close()
                }
            }
            directJobs.add(job)
        }
        if (addresses.isNotEmpty()) {
            raceScope.launch {
                delay(dialLimitMs)
                results.trySend(RaceOutcome.DirectTimedOut)
            }
        }
        if (relayRoute != null) {
            raceScope.launch {
                var openedTransport: Transport? = null
                val res = runCatching {
                    val (tr, reach) = relayRoute()
                    openedTransport = tr
                    if (!synchronized(lock) { raceJob.isActive && joining.attachLocked(tr, reach) }) {
                        tr.close()
                        throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_UNREACHABLE)
                    }
                    val route = withTimeoutOrNull(clock.remainingMs(dialLimitMs)) {
                        shake(tr, reach, hostKey, key, psk)
                    } ?: run {
                        tr.close()
                        throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_UNREACHABLE)
                    }
                    openedTransport = null
                    route
                }
                if (res.isFailure) {
                    openedTransport?.close()
                }
                val route = res.getOrNull()
                if (route != null && !raceJob.isActive) {
                    route.transport.close()
                    return@launch
                }
                if (!results.trySend(RaceOutcome.Branch(isDirect = false, result = res)).isSuccess) {
                    route?.transport?.close()
                }
            }
        }

        var directRemaining = addresses.size
        var relayRemaining = if (relayRoute != null) 1 else 0
        var directTimedOut = false
        var problem: RelayProblem? = null
        var failure: ConnectionFailure? = null
        var refused = false
        var winner: OpenedRoute? = null
        var handedOff = false
        try {
            while ((directRemaining > 0 || relayRemaining > 0) && winner == null) {
                when (val outcome = results.receive()) {
                    RaceOutcome.DirectTimedOut -> {
                        if (!directTimedOut) {
                            directTimedOut = true
                            directRemaining = 0
                            for (j in directJobs) j.cancel()
                        }
                    }
                    is RaceOutcome.Branch -> {
                        if (outcome.isDirect) {
                            if (directTimedOut) {
                                outcome.result.getOrNull()?.transport?.close()
                                continue
                            }
                            directRemaining = maxOf(0, directRemaining - 1)
                        } else {
                            relayRemaining = maxOf(0, relayRemaining - 1)
                        }
                        val res = outcome.result
                        if (res.isSuccess) {
                            val opened = res.getOrThrow()
                            val unavailable = !outcome.isDirect && synchronized(lock) { !joining.allowedLocked() }
                            if (unavailable) {
                                opened.transport.close()
                                continue
                            }
                            winner = opened
                        } else {
                            val err = res.exceptionOrNull()
                            if (err is RefusedException && (outcome.isDirect || synchronized(lock) { joining.allowedLocked() })) {
                                refused = true
                                onRefused()
                            }
                            if (err is MissedException) {
                                problem = err.relay
                                failure = err.failure
                                onMissed(err.relay, err.failure)
                            }
                        }
                    }
                }
            }
            val chosen = winner
            if (chosen != null) {
                coroutineContext.ensureActive()
                handedOff = true
                return chosen
            }
            if (refused && (psk != null || problem == null || problem == RelayProblem.UNREACHABLE)) {
                throw RefusedException()
            }
            throw MissedException(
                relay = problem ?: if (relayRoute == null) null else RelayProblem.UNREACHABLE,
                failure = failure ?: if (problem == RelayProblem.HOST_OFFLINE ||
                    problem == RelayProblem.WRONG_ACCOUNT ||
                    problem == RelayProblem.SIGNED_OUT
                ) {
                    null
                } else {
                    defaultMissFailure(relayRoute != null, relayDisabled)
                },
            )
        } finally {
            raceJob.cancel()
            if (winner?.reach?.isRelay != true) synchronized(lock) { joining.releaseLocked() }
            results.close()
            while (true) {
                val late = results.tryReceive().getOrNull() ?: break
                (late as? RaceOutcome.Branch)?.result?.getOrNull()?.transport?.close()
            }
            if (!handedOff) {
                winner?.transport?.close()
            }
        }
    }

    private suspend fun shake(
        transport: Transport,
        reach: HostReach,
        hostKey: ByteArray,
        key: NoiseKeyPair,
        psk: ByteArray?,
    ): OpenedRoute {
        return try {
            val handshake = NoiseHandshake(
                pattern = if (psk == null) NoisePattern.IK else NoisePattern.IKpsk1,
                role = NoiseHandshake.Role.Initiator(hostKey),
                staticKey = key,
                psk = psk,
            )
            val started = nowMonotonicMs()
            transport.send(handshake.writeMessage())
            val reply = try {
                transport.receive()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                throw RefusedException()
            }
            val rtt = maxOf(0L, nowMonotonicMs() - started)
            handshake.readMessage(reply)
            val handshakeHash = handshake.handshakeHash()
            OpenedRoute(
                transport = transport,
                ciphers = handshake.split(),
                reach = reach,
                rttMs = rtt,
                handshakeHash = handshakeHash,
            )
        } catch (e: Throwable) {
            transport.close()
            throw e
        }
    }

    /**
     * Builds the dial route combining allowed cloud relays and 0..5 owner-hosted relays under
     * effective policy, with optional priority tier filtering ([maxTier] / [exactTier]) and
     * background failback semantics ([forFailback]). With [among], only those relays are dialed.
     * Relays that would beat a path which scores [beating] go first.
     */
    private fun buildRelayRouteLocked(
        excluding: String?,
        dialTimeoutMs: Long = timing.attemptMs,
        tokenTimeoutMs: Long = timing.tokenMs,
        clock: RelayTokenWait? = null,
        maxTier: Int? = null,
        exactTier: Int? = null,
        forFailback: Boolean = false,
        ownOnly: Boolean = false,
        among: Set<String>? = null,
        onlyPicked: String? = null,
        beating: Double? = null,
        trial: PathTrial? = null,
    ): (suspend () -> Pair<Transport, HostReach>)? {
        if (among?.isEmpty() == true) return null
        val hostRelay = _host.relay ?: return null
        val access = relay ?: return null
        val isPairing = pairing != null
        val routePref = if (isPairing) HostRelayPreference.FOLLOW else _host.relayRoutePreference
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it, access.main) }
        val ownList = hostRelay.ownEndpoints(access.main, isOfficial)
        val hasCloudConfigured = hostRelay.hasCloudRelays(access.main, isOfficial)
        val hasOfficial = !ownOnly && hasCloudConfigured && access.allowed()
        val allowedOwns = ownList.filter { it.url != excluding }

        val hostId = _host.id
        val lastRelay = _host.lastRelay
        val timeoutMs = maxOf(1L, dialTimeoutMs)
        val regions = access.regions
        val effective = resolveEffectivePolicyLocked(hostRelay, routePref, access.main)
        val hasTierFilter = exactTier != null || maxTier != null

        fun tierMatches(tier: Int?): Boolean {
            if (!hasTierFilter) return true
            if (tier == null) return false
            return when {
                exactTier != null -> tier == exactTier
                maxTier != null -> tier <= maxTier
                else -> true
            }
        }

        fun slotMatchesTierFilter(slot: String): Boolean {
            if (!hasTierFilter) return true
            if (effective.mode != RelayRoutingMode.PRIORITY) return false
            val idx = effective.order.indexOf(slot).let { if (it >= 0) it else effective.order.size }
            return tierMatches(idx)
        }

        val tierAllowsCloud = !hasTierFilter ||
            slotMatchesTierFilter("official") ||
            slotMatchesTierFilter("community")
        val filteredOwns = if (!hasTierFilter) {
            allowedOwns
        } else {
            allowedOwns.filter { ownEp ->
                val tier = relayTierForLocked(
                    hostRelay = hostRelay,
                    routePref = routePref,
                    origin = ownEp.url,
                    isOwn = true,
                    main = access.main,
                )
                tierMatches(tier)
            }
        }
        val officialNamed = if (hasOfficial && tierAllowsCloud) {
            Relay.relays(hostRelay, access.main, lastRelay).filter { it != excluding }
        } else {
            emptyList()
        }
        val effectiveHasOfficial = hasOfficial && tierAllowsCloud && (regions != null || officialNamed.isNotEmpty())
        val allowOwn = filteredOwns.isNotEmpty()
        if (!effectiveHasOfficial && !allowOwn) return null

        val officialSet = hostRelay.officialUrls(access.main, isOfficial).toSet()
        val ownOrigins = ownList.mapTo(HashSet()) { it.url }

        return {
            fun sortFallback(list: List<RelayEndpoint>): List<RelayEndpoint> {
                if (list.isEmpty()) return list
                return synchronized(lock) {
                    val at = nowMonotonicMs()
                    val annotated = list.map { ep ->
                        val key = "relay ${ep.origin}"
                        val cooling = times.isCoolingDown(key, at)
                        val slotTier = if (effective.mode == RelayRoutingMode.PRIORITY) {
                            relayTierForLocked(
                                hostRelay = hostRelay,
                                routePref = routePref,
                                origin = ep.origin,
                                isOwn = !ep.sendsToken,
                                main = access.main,
                            )
                        } else {
                            null
                        }
                        ep.copy(tier = slotTier, coolingDown = cooling)
                    }
                    if (annotated.size <= 1) return@synchronized annotated
                    annotated.withIndex().sortedWith { lhs, rhs ->
                        val leftKey = "relay ${lhs.value.origin}"
                        val rightKey = "relay ${rhs.value.origin}"
                        val leftCooling = lhs.value.coolingDown
                        val rightCooling = rhs.value.coolingDown
                        if (leftCooling != rightCooling) return@sortedWith if (leftCooling) 1 else -1
                        if (effective.mode == RelayRoutingMode.PRIORITY) {
                            val lt = lhs.value.tier ?: Int.MAX_VALUE
                            val rt = rhs.value.tier ?: Int.MAX_VALUE
                            if (lt != rt) return@sortedWith lt.compareTo(rt)
                        }
                        val leftPenalty = PathTimes.failurePenalty(times.recentFailureCount(leftKey, at))
                        val rightPenalty = PathTimes.failurePenalty(times.recentFailureCount(rightKey, at))
                        if (leftPenalty != rightPenalty) return@sortedWith leftPenalty.compareTo(rightPenalty)
                        lhs.index.compareTo(rhs.index)
                    }.map { it.value }
                }
            }

            suspend fun resolveEndpoints(): List<RelayEndpoint> {
                val includeOfficial = effectiveHasOfficial && access.canUseOfficial
                var resolved: List<RelayEndpoint>? = null
                if (regions != null) {
                    val combined = regions.rankedEndpoints(
                        hostId = hostId,
                        hostRelay = hostRelay,
                        includeOfficial = includeOfficial,
                        excluding = excluding,
                        routePreference = routePref,
                        includeFastestRegions = isPairing,
                        lastRelay = lastRelay,
                        awaitingToken = true,
                    )
                    if (combined.isNotEmpty()) {
                        resolved = synchronized(lock) {
                            val at = nowMonotonicMs()
                            combined.map { ep ->
                                val cooling = ep.coolingDown || times.isCoolingDown("relay ${ep.origin}", at)
                                ep.copy(coolingDown = cooling)
                            }
                        }
                    }
                }
                if (resolved == null) {
                    val fallback = ArrayList<RelayEndpoint>()
                    if (includeOfficial) {
                        val groups = hostRelay.groups
                        fun isPermittedFallback(origin: String): Boolean {
                            if (groups == null) return true
                            val tier = cloudRelayTier(origin, access.main)
                            return when (tier) {
                                CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL in groups
                                CloudRelayTier.COMMUNITY, CloudRelayTier.MAIN -> RelayGroup.COMMUNITY in groups
                            }
                        }
                        if (regions != null) {
                            val pinnedCandidates = buildList {
                                lastRelay?.let { add(it) }
                                addAll(hostRelay.officialUrls(access.main, isOfficial))
                            }.mapNotNull { Relay.origin(it) }.distinct()
                            val allowedPinned = regions.allowed(pinnedCandidates)
                            for (origin in allowedPinned) {
                                if (origin == excluding || Relay.isTrusted(origin, access.main)) continue
                                if (!isPermittedFallback(origin)) continue
                                val meta = regions.regionMeta(origin)
                                if (meta != null && meta.state == ListedRegion.State.ACTIVE && meta.pin != null) {
                                    if (fallback.none { it.origin == meta.origin }) {
                                        fallback.add(meta.endpoint)
                                    }
                                }
                            }
                        }
                        for (origin in officialNamed) {
                            if (!isPermittedFallback(origin)) continue
                            if (fallback.none { it.origin == origin }) {
                                fallback.add(
                                    RelayEndpoint(
                                        origin = origin,
                                        pin = regions?.pinForOrigin(origin),
                                        penaltyMs = regions?.regionPenalty(origin) ?: 0,
                                    ),
                                )
                            }
                        }
                    }
                    if (allowOwn) {
                        for (ownEp in filteredOwns) {
                            if (fallback.none { it.origin == ownEp.url }) {
                                fallback.add(RelayEndpoint(origin = ownEp.url, pin = ownEp.pin, sendsToken = false))
                            }
                        }
                    }
                    resolved = sortFallback(regions?.authorized(fallback, comparing = excluding) ?: fallback)
                }
                var filtered = if (onlyPicked != null) {
                    resolved.filter { it.origin == onlyPicked && it.isPicked && !it.coolingDown }
                } else if (hasTierFilter) {
                    resolved.filter { tierMatches(it.tier) }
                } else {
                    resolved
                }
                if (among != null) filtered = filtered.filter { it.origin in among }
                if (forFailback && regions != null && filtered.isNotEmpty()) {
                    val eligible = ArrayList<RelayEndpoint>(filtered.size)
                    for (ep in filtered) {
                        if (ep.sendsToken) {
                            if (regions.isDrained(ep.origin)) continue
                        } else if (regions.ownRelayConnected(hostId, ep.origin) == false) {
                            continue
                        }
                        eligible.add(ep)
                    }
                    filtered = eligible
                }
                if (beating != null) {
                    val (worthMoving, rest) = synchronized(lock) {
                        filtered.map { ep ->
                            val path = PathRef("relay ${ep.origin}", relay = true, penaltyMs = ep.penaltyMs)
                            val rttMs = ep.rttMs?.toDouble() ?: return@map ep
                            ep.copy(isWorthMoving = times.isWorthMoving(path, rttMs, beating))
                        }.partition { it.isWorthMoving }
                    }
                    filtered = worthMoving + rest
                }
                return filtered
            }

            val joinReports = mutableMapOf<String, Job>()
            var dialedMs = nowMonotonicMs()
            val outcome = access.dial(
                id = hostRelay.id,
                timeoutMs = timeoutMs,
                tokenTimeoutMs = tokenTimeoutMs,
                plan = {
                    val relays = resolveEndpoints()
                    if (trial != null) synchronized(lock) { trial.willDial(relays) }
                    dialedMs = nowMonotonicMs()
                    relays to if (isPairing) RelayRoutingMode.AUTO else effective.mode
                },
                clock = clock ?: RelayTokenWait(nowMonotonicMs),
                waiting = { waiting ->
                    if (clock != null) synchronized(lock) {
                        // The direct route can win before a cancelled lookup unwinds.
                        if (roundClock === clock) reconnectingClock?.update(waiting)
                    }
                },
                autoStaggerMs = if (isPairing) 0L else access.staggerMs,
                tierStaggerMs = timing.priorityTierStaggerMs,
                isCoolingDown = { origin -> synchronized(lock) { times.isCoolingDown("relay $origin") } },
                comparing = excluding,
                allowAfterToken = { endpoint ->
                    // A comparison can start with expired grants. Only a live pick can
                    // exclude its peers, after the dial's shared lookup or renewal.
                    if (!hasTierFilter || routePref != HostRelayPreference.FOLLOW || regions == null ||
                        regions.currentPreferenceNow() !is RelayPreference.Official
                    ) return@dial true
                    val pick = regions.preferredOrigin(hostId, hostRelay, access.canUseOfficial, comparing = excluding)
                        ?: return@dial true
                    synchronized(lock) {
                        if (times.isCoolingDown("relay $pick")) return@synchronized true
                        trial?.renewedPick = pick
                        endpoint.origin == pick
                    }
                },
                attempted = { origin, attempt, official ->
                    val report = relayDialed(origin, attempt, official, dialedMs)
                    if (attempt == RelayAttempt.JOINED && report != null) {
                        synchronized(lock) { joinReports[origin] = report }
                    }
                },
            )
            val endpoints = outcome.endpoints
            val result = outcome.result
            when (result) {
                is RelayDialResult.Joined -> {
                    val joinedEndpoint = endpoints.firstOrNull { it.origin == result.relay }
                    val isOwnJoined = if (joinedEndpoint != null) {
                        !joinedEndpoint.sendsToken
                    } else {
                        result.relay in ownOrigins &&
                            result.relay !in officialSet &&
                            regions?.isOfficialOrigin(result.relay) != true &&
                            Relay.isOwn(result.relay, access.main)
                    }
                    val reach = if (isOwnJoined) {
                        HostReach.Relay(
                            origin = result.relay,
                            region = null,
                            regionNames = emptyMap(),
                            own = true,
                        )
                    } else {
                        try {
                            // A drop can follow the welcome immediately. Finish this socket's join
                            // before handing it off, without waiting for any other dial's reports.
                            synchronized(lock) { joinReports[result.relay] }?.join()
                            resolveOfficialRelayReach(
                                origin = result.relay,
                                main = access.main,
                                regions = regions,
                            )
                        } catch (e: Throwable) {
                            // Reading the region may wait, and the try be given up meanwhile.
                            result.socket.close()
                            throw e
                        }
                    }
                    lateinit var handoff: HandoffTransport
                    handoff = HandoffTransport(
                        RelayTransport(result.socket) {
                            val dropped = synchronized(lock) {
                                session?.takeIf { it.transport === handoff }?.intentionalClose = true
                                comparison?.discard(handoff) == true
                            }
                            if (dropped) handoff.close()
                            scope.launch { onRegionDrained(result.relay, isOwnJoined, dropped) }
                        },
                        dispatcher,
                        joinedGroup = joinedEndpoint?.group,
                    )
                    handoff to reach
                }
                RelayDialResult.Offline -> throw MissedException(RelayProblem.HOST_OFFLINE, null)
                RelayDialResult.Forbidden ->
                    if (endpoints.any { it.sendsToken }) {
                        throw MissedException(RelayProblem.WRONG_ACCOUNT, null)
                    } else {
                        throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_UNREACHABLE)
                    }
                RelayDialResult.PinMismatch ->
                    throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.TLS_PIN_MISMATCH)
                is RelayDialResult.Refused -> when (result.refusal) {
                    RelayRefusal.UNAUTHORIZED ->
                        if (!access.isSignedIn()) {
                            throw MissedException(RelayProblem.SIGNED_OUT, null)
                        } else if (endpoints.any { it.sendsToken }) {
                            throw MissedException(RelayProblem.WRONG_ACCOUNT, null)
                        } else {
                            throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_UNREACHABLE)
                        }
                    RelayRefusal.TOO_MANY ->
                        throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_TOO_MANY)
                    RelayRefusal.TIMEOUT ->
                        throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_TIMEOUT)
                    else -> throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_UNREACHABLE)
                }
                RelayDialResult.Unreachable -> {
                    if (access.companyOwner() != null && endpoints.isNotEmpty() &&
                        endpoints.all { !it.sendsToken && !access.allowsOwnRelay(it.origin) }
                    ) {
                        throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.COMPANY_RELAY_DENIED)
                    }
                    if (effectiveHasOfficial && !outcome.hadToken) {
                        if (!outcome.tokenTimedOut && !access.isSignedIn()) {
                            throw MissedException(RelayProblem.SIGNED_OUT, null)
                        }
                        if (outcome.tokenTimedOut || endpoints.any { it.sendsToken }) {
                            throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.TOKEN_REFRESH_FAILED)
                        }
                    }
                    throw MissedException(RelayProblem.UNREACHABLE, ConnectionFailure.RELAY_UNREACHABLE)
                }
            }
        }
    }

    private fun isOfficialOrigin(origin: String, main: String = relay?.main ?: Relay.MAIN): Boolean {
        val normalized = Relay.origin(origin) ?: origin
        return Relay.isTrusted(normalized, main) || relay?.regions?.isOfficialOrigin(normalized) == true
    }

    private fun cloudRelayTier(origin: String, main: String = relay?.main ?: Relay.MAIN): CloudRelayTier {
        val regions = relay?.regions
        if (regions != null) return regions.cloudRelayTier(origin)
        val normalized = Relay.origin(origin) ?: origin
        val normalizedMain = Relay.origin(main) ?: main
        return if (normalized == normalizedMain) CloudRelayTier.MAIN else CloudRelayTier.COMMUNITY
    }

    private fun resolveEffectivePolicyLocked(
        hostRelay: HostRelay?,
        routePref: HostRelayPreference,
        main: String = relay?.main ?: Relay.MAIN,
    ): EffectiveRelayPolicy {
        val regions = relay?.regions
        if (regions != null) {
            return regions.resolveEffectivePolicy(_host.id, hostRelay, routePref)
        }
        val hostPolicy = hostRelay?.policy
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it, main) }
        val owns = hostRelay?.ownEndpoints(main, isOfficial) ?: emptyList()
        val ownById = owns.mapNotNull { ep -> ep.id?.let { it to ep.url } }.toMap()
        val defaultOrder = buildList {
            for (rawSlot in hostPolicy?.order.orEmpty()) {
                val canonical = when {
                    rawSlot == "official" || rawSlot == "community" -> rawSlot
                    rawSlot.startsWith("own:") -> {
                        val ref = rawSlot.removePrefix("own:")
                        val mappedUrl = ownById[ref] ?: Relay.origin(ref) ?: ref
                        "own:$mappedUrl"
                    }
                    ownById.containsKey(rawSlot) -> "own:${ownById[rawSlot]}"
                    else -> rawSlot
                }
                if (canonical !in this) add(canonical)
            }
            for (own in owns) {
                val slot = "own:${own.url}"
                if (slot !in this) add(slot)
            }
            if ("official" !in this) add("official")
            if ("community" !in this) add("community")
        }
        return when (val pick = routePref.allowedPick(::allowsOwnPick)) {
            HostRelayPreference.AUTO -> EffectiveRelayPolicy(
                mode = RelayRoutingMode.AUTO,
                order = defaultOrder,
                hasHostPolicy = hostPolicy != null,
            )
            HostRelayPreference.PREFER_OFFICIAL -> EffectiveRelayPolicy(
                mode = RelayRoutingMode.PRIORITY,
                order = listOf("official") + defaultOrder.filter { it != "official" },
                hasHostPolicy = true,
            )
            HostRelayPreference.PREFER_COMMUNITY -> EffectiveRelayPolicy(
                mode = RelayRoutingMode.PRIORITY,
                order = listOf("community") + defaultOrder.filter { it != "community" },
                hasHostPolicy = true,
            )
            is HostRelayPreference.PreferOwn -> {
                val targetSlot = "own:${Relay.origin(pick.origin) ?: pick.origin}"
                EffectiveRelayPolicy(
                    mode = RelayRoutingMode.PRIORITY,
                    order = listOf(targetSlot) + defaultOrder.filter { it != targetSlot },
                    hasHostPolicy = true,
                )
            }
            HostRelayPreference.OWN -> {
                val ownSlots = owns.map { "own:${it.url}" }
                val rest = defaultOrder.filter { !it.startsWith("own:") }
                EffectiveRelayPolicy(
                    mode = RelayRoutingMode.PRIORITY,
                    order = ownSlots + rest,
                    hasHostPolicy = true,
                )
            }
            HostRelayPreference.OFFICIAL -> {
                val cloudSlots = defaultOrder.filter { it == "official" || it == "community" }
                val rest = defaultOrder.filter { it != "official" && it != "community" }
                EffectiveRelayPolicy(
                    mode = RelayRoutingMode.PRIORITY,
                    order = cloudSlots + rest,
                    hasHostPolicy = true,
                )
            }
            HostRelayPreference.FOLLOW -> {
                if (hostPolicy != null) {
                    EffectiveRelayPolicy(
                        mode = hostPolicy.mode,
                        order = defaultOrder,
                        hasHostPolicy = true,
                    )
                } else {
                    EffectiveRelayPolicy(
                        mode = RelayRoutingMode.AUTO,
                        order = defaultOrder,
                        hasHostPolicy = false,
                    )
                }
            }
        }
    }

    private fun relayTierForLocked(
        hostRelay: HostRelay?,
        routePref: HostRelayPreference,
        origin: String,
        isOwn: Boolean,
        main: String = relay?.main ?: Relay.MAIN,
    ): Int? {
        val regions = relay?.regions
        if (regions != null) {
            return regions.relayTierFor(_host.id, hostRelay, routePref, origin, isOwn)
        }
        val effective = resolveEffectivePolicyLocked(hostRelay, routePref, main)
        if (effective.mode != RelayRoutingMode.PRIORITY) return null
        val normalized = Relay.origin(origin) ?: origin
        val slot = if (isOwn) {
            "own:$normalized"
        } else {
            when (cloudRelayTier(normalized, main)) {
                CloudRelayTier.OFFICIAL -> "official"
                CloudRelayTier.COMMUNITY, CloudRelayTier.MAIN -> "community"
            }
        }
        val idx = effective.order.indexOf(slot)
        return if (idx >= 0) idx else effective.order.size
    }

    private fun clearFailbackTimerLocked() {
        failbackTimerJob?.cancel()
        failbackTimerJob = null
    }

    /**
     * Schedules a single anti-flap failback check (60s cooldown since [lastRouteTransitionMs]) when
     * connected over a lower-priority relay tier in effective [RelayRoutingMode.PRIORITY] mode.
     */
    private fun scheduleFailbackCheckLocked() {
        if (stopped || ended) {
            clearFailbackTimerLocked()
            return
        }
        val active = session
        val relayReach = active?.reach as? HostReach.Relay
        val hostRelay = _host.relay
        if (active == null || relayReach == null || hostRelay == null) {
            clearFailbackTimerLocked()
            return
        }
        val mainOrigin = relay?.main ?: Relay.MAIN
        val effective = resolveEffectivePolicyLocked(hostRelay, _host.relayRoutePreference, mainOrigin)
        if (effective.mode != RelayRoutingMode.PRIORITY) {
            clearFailbackTimerLocked()
            return
        }
        val currentTier = relayTierForLocked(
            hostRelay = hostRelay,
            routePref = _host.relayRoutePreference,
            origin = relayReach.origin,
            isOwn = !onKettuRelay(relayReach),
            main = mainOrigin,
        )
        if (currentTier == null || currentTier <= 0) {
            clearFailbackTimerLocked()
            return
        }
        val baseline = maxOf(lastRouteTransitionMs, lastFailbackCheckMs)
        val elapsed = nowMonotonicMs() - baseline
        val waitMs = maxOf(0L, timing.failbackCooldownMs - elapsed)
        if (waitMs == 0L) {
            clearFailbackTimerLocked()
            compareSoonLocked(0L)
            return
        }
        if (failbackTimerJob?.isActive == true) return
        failbackTimerJob = scope.launch {
            delay(waitMs)
            synchronized(lock) {
                failbackTimerJob = null
                if (!stopped && !ended && session?.reach is HostReach.Relay) {
                    compareSoonLocked(0L)
                }
            }
        }
    }

    private suspend fun resolveOfficialRelayReach(
        origin: String,
        main: String,
        regions: RelayRegionService?,
    ): HostReach.Relay {
        val normalizedOrigin = Relay.origin(origin) ?: origin
        val normalizedMain = Relay.origin(main) ?: main
        if (normalizedOrigin == normalizedMain) {
            return HostReach.Relay(
                origin = origin,
                region = null,
                regionNames = emptyMap(),
                own = false,
            )
        }
        val meta = regions?.regionMeta(origin)
        val regionName = meta?.name ?: regions?.name(origin) ?: Relay.region(origin, main)
        val regionNames = meta?.names ?: emptyMap()
        return HostReach.Relay(
            origin = origin,
            region = regionName,
            regionNames = regionNames,
            own = false,
        )
    }

    private suspend fun refreshOfficialRelayReach(
        current: HostReach.Relay,
        main: String,
        regions: RelayRegionService?,
    ): HostReach.Relay {
        val normalizedOrigin = Relay.origin(current.origin) ?: current.origin
        val normalizedMain = Relay.origin(main) ?: main
        if (normalizedOrigin == normalizedMain) {
            return current.copy(region = null, regionNames = emptyMap(), own = false)
        }
        val meta = regions?.regionMeta(current.origin)
        val nextRegion = meta?.name ?: current.region ?: Relay.region(current.origin, main)
        val nextNames = meta?.names ?: current.regionNames
        return current.copy(
            region = nextRegion,
            regionNames = nextNames,
            own = false,
        )
    }

    /**
     * Refreshes the active session's and aside connections' official relay reach metadata whenever
     * [RelayRegionService] learns new or higher-serial verified region names.
     */
    private suspend fun refreshOnlineReach() {
        val access = relay ?: return
        val regions = access.regions ?: return
        val (connId, activeRelay, currentAside, currentStandby) = synchronized(lock) {
            if (stopped || ended) return
            val sReach = (session?.reach as? HostReach.Relay)?.takeIf { onKettuRelay(it) }
            val aEntry = aside?.let { conn ->
                (conn.reach as? HostReach.Relay)?.takeIf { onKettuRelay(it) }?.let { conn to it }
            }
            val stEntry = standby?.let { conn ->
                (conn.reach as? HostReach.Relay)?.takeIf { onKettuRelay(it) }?.let { conn to it }
            }
            Quad(connectionId, sReach, aEntry, stEntry)
        }

        val updatedActive = activeRelay?.let { refreshOfficialRelayReach(it, access.main, regions) }
        val updatedAside = currentAside?.let { (conn, r) -> conn to refreshOfficialRelayReach(r, access.main, regions) }
        val updatedStandby = currentStandby?.let { (conn, r) -> conn to refreshOfficialRelayReach(r, access.main, regions) }

        synchronized(lock) {
            if (stopped || ended || connectionId != connId) return
            if (activeRelay != null && updatedActive != null && updatedActive != activeRelay) {
                val active = session
                if (active != null && active.reach == activeRelay) {
                    active.reach = updatedActive
                    sayReachLocked(updatedActive)
                }
            }
            if (updatedAside != null && aside === updatedAside.first && updatedAside.first.reach == currentAside.second) {
                updatedAside.first.reach = updatedAside.second
            }
            if (updatedStandby != null && standby === updatedStandby.first && updatedStandby.first.reach == currentStandby.second) {
                updatedStandby.first.reach = updatedStandby.second
            }
        }
    }

    private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

    private fun ownRelayWithdrawn(reach: HostReach?): Boolean =
        reach is HostReach.Relay && !onKettuRelay(reach) && relay?.allowsOwnRelay(reach.origin) == false

    private fun officialUnavailable(reach: HostReach): Boolean =
        relay == null || !relay.canUseOfficial || relay.regions?.bars(reach) == true

    /**
     * Classifies whether the actual [reach] uses an official Kettu relay (including bare-IP pinned
     * official regions) rather than an owner-hosted relay. Inspects explicit [HostReach.Relay.own]
     * first so disabling official relay or signing out disconnects bare-IP official sessions while
     * leaving active own-relay sessions on dual-relay hosts untouched.
     */
    private fun onKettuRelay(reach: HostReach?): Boolean {
        if (reach !is HostReach.Relay) return false
        reach.own?.let { return !it }
        val main = relay?.main ?: Relay.MAIN
        val normalizedOrigin = Relay.origin(reach.origin) ?: reach.origin
        if (isOfficialOrigin(normalizedOrigin, main)) return true
        val ownUrls = _host.relay?.ownEndpoints(main) { isOfficialOrigin(it, main) }
            ?.map { Relay.origin(it.url) ?: it.url }
            .orEmpty()
        if (normalizedOrigin in ownUrls) return false
        if (!reach.region.isNullOrEmpty()) return true
        val hostRelay = _host.relay
        if (hostRelay != null && hostRelay.isOwn(main) { isOfficialOrigin(it, main) }) {
            return false
        }
        return true
    }

    private fun allowsOwnPick(origin: String): Boolean {
        val access = relay ?: return false
        return access.allowsOwnRelay(origin) && access.regions?.allowsOwnRelay?.invoke(origin) != false
    }

    private suspend fun resolvePreferredOrigin(
        svc: RelayRegionService?,
        hostId: String,
        hostRelay: HostRelay?,
        includeOfficial: Boolean,
        routePref: HostRelayPreference,
        main: String,
        comparing: String? = null,
    ): String? {
        if (hostRelay == null) return null
        if (svc != null) {
            return svc.preferredOrigin(
                hostId = hostId,
                hostRelay = hostRelay,
                includeOfficial = includeOfficial,
                routePreference = routePref,
                comparing = comparing,
            )
        }
        return when (routePref) {
            HostRelayPreference.OWN -> hostRelay.ownEndpoints(main) { isOfficialOrigin(it, main) }
                .firstOrNull { allowsOwnPick(it.url) }?.url
            is HostRelayPreference.PreferOwn -> {
                val target = Relay.origin(routePref.origin) ?: routePref.origin
                hostRelay.ownEndpoints(main) { isOfficialOrigin(it, main) }
                    .firstOrNull { it.url == target && allowsOwnPick(target) }?.url
            }
            else -> null
        }
    }

    // ==================== 智能选路、换路与 Standby ====================

    /** Keep a way off a failing path. A pick interrupted during its handshake still takes precedence. */
    private fun giveUpComparisonLocked(barred: Boolean = false) {
        val current = comparison
        if (current?.skipped == true && !barred) return
        if (current?.picked == true && !moving && movedTarget == null) asked = true
        cancelComparisonLocked()
    }

    private fun cancelComparisonLocked() {
        comparisonRevision++
        missedPathTrial = false
        comparison?.cancel()
        comparison = null
        compareAgainJob?.cancel()
        compareAgainJob = null
    }

    private fun compareSoonLocked(delayMs: Long) {
        if (stopped || ended) return
        val at = nowMonotonicMs() + delayMs
        val currentAt = compareAtMs
        if (compareTimerJob?.isActive == true && currentAt != null && currentAt <= at) return
        compareTimerJob?.cancel()
        compareAtMs = at
        compareTimerJob = scope.launch(start = CoroutineStart.LAZY) {
            if (delayMs > 0L) delay(delayMs)
            val timer = coroutineContext[Job]
            synchronized(lock) {
                if (compareTimerJob !== timer) return@launch
                compareTimerJob = null
                compareAtMs = null
            }
            compareNow(failing = false)
        }
        compareTimerJob?.start()
    }

    /** Each reason has its own cooldown. A comparison already under way may have missed this ping. */
    private fun compareAfterLocked(reason: CompareReason, sinceMs: Long = Long.MAX_VALUE) {
        wanted.add(reason)
        val gap = if (reason == CompareReason.WORSE) PathTimes.WORSE_COMPARE_GAP_MS else timing.slowCompareGapMs
        compareSoonLocked(PathTimes.slowCompareDelayMs(
            lastCompareAtMs = lastComparison[reason]?.takeIf { it < sinceMs },
            nowMs = nowMonotonicMs(),
            gapMs = gap,
        ))
    }

    /** Tries the paths again that a comparison left in doubt, unless another comparison comes first. */
    private fun compareAgainLocked(doubted: List<HostReach>) {
        if (stopped || ended || doubted.isEmpty()) return
        compareAgainJob?.cancel()
        compareAgainJob = scope.launch {
            delay(timing.compareAgainMs)
            val timer = coroutineContext[Job]
            synchronized(lock) {
                if (compareAgainJob !== timer) return@launch
                compareAgainJob = null
            }
            compareNow(failing = false, again = doubted)
        }
    }

    /**
     * Whether a move would cut off something in use: a remote desktop through a node of its own, or
     * the view of a window an agent uses. Older hosts also tie a desktop to its connection.
     */
    private fun isInUseLocked(): Boolean {
        val active = session ?: return false
        return rdViewers.values.any { it.binding != null } || active.preparations.isNotEmpty() || active.openings.isNotEmpty() || windows.isNotEmpty()
    }

    /**
     * Has the paths compared once nothing is in use, rather than now. No path is tried meanwhile,
     * however often a comparison is asked for.
     */
    private fun putOffCompareLocked() {
        putOff = true
        useEndedLocked()
        val pingAt = pingedAtMs
        if (!putOff || !isPingPendingLocked() || pingAt == putOffPingAtMs) return
        // As after the network changed: a connection that went is left before its ping is given up.
        val connId = connectionId
        putOffPingAtMs = pingAt
        putOffJob?.cancel()
        putOffJob = scope.launch {
            delay(timing.relayWaitingEarlyCompareMs)
            synchronized(lock) {
                if (connectionId == connId && pingedAtMs == pingAt && isPingPendingLocked()) compareEarlyLocked()
            }
        }
    }

    /** Something in use may have ended: a comparison put off begins, unless more is in use. */
    private fun useEndedLocked() {
        if (!putOff || session == null || isInUseLocked() || comparison != null || holdsRequestsLocked() || movedTarget != null) return
        clearPutOffLocked()
        compareSoonLocked(0L)
    }

    private fun clearPutOffLocked() {
        putOff = false
        putOffJob?.cancel()
        putOffJob = null
        putOffPingAtMs = null
    }

    /** Compares the paths as a ping is late, without waiting for the check that one may be. */
    private fun compareEarlyLocked() {
        comparison?.let {
            it.skip()
            return
        }
        earlyCompareConnectionId = connectionId
        pings?.stopWaiting()
        compareSoonLocked(0L)
    }

    /** [reach] as ranking knows it, with what its relay counts slower for its load. */
    private fun pathRefLocked(reach: HostReach, penalties: Map<String, Int>): PathRef {
        if (reach !is HostReach.Relay || !onKettuRelay(reach)) return PathRef(reach)
        return PathRef(reach, penaltyMs = penalties[Relay.origin(reach.origin) ?: reach.origin] ?: 0)
    }

    private data class CompareSnapshot(
        val reach: HostReach,
        val hostId: String,
        val hostRelay: HostRelay?,
        val svc: RelayRegionService?,
        val includeOfficial: Boolean,
        val routePref: HostRelayPreference,
        val main: String,
        val lastRelay: String? = null,
        val backlogMs: Long = 0L,
        val isEarlyCompare: Boolean = false,
        /** The only paths to try, which the last comparison left in doubt. */
        val doubted: List<HostReach>? = null,
    )

    /**
     * Compares the paths, and moves to the best one when that is clearly better. With [again] it
     * tries only those, which the last comparison left in doubt. While a move would cut off something
     * in use, only a failing path is left, or one for the relay somebody just picked; any other
     * comparison waits.
     */
    private suspend fun compareNow(failing: Boolean, again: List<HostReach>? = null): Boolean {
        // The last round trip here is not to go by while it is being checked.
        val (revision, check) = synchronized(lock) {
            comparisonRevision to (if (failing || asked || isEarlyCompareLocked()) null else pings?.checking)
        }
        check?.join()
        var picked = false
        val snap = synchronized(lock) {
            val active = session
            val earlyCompare = isEarlyCompareLocked()
            if (stopped || ended || (!foreground && !failing && !earlyCompare) || comparison != null ||
                revision != comparisonRevision || holdsRequestsLocked() || movedTarget != null ||
                active == null || resumeToken == null || active.version < RESUME_VERSION
            ) return false
            if (earlyCompareConnectionId == connectionId) earlyCompareConnectionId = null
            // A relay picked meanwhile makes it a comparison like any other.
            val doubted = again?.takeUnless { asked || earlyCompare }
            // One off a failing path takes the best there is, whatever was picked.
            if (!failing && !earlyCompare) {
                picked = asked
                if (!picked && isInUseLocked()) {
                    putOffCompareLocked()
                    return false
                }
            }
            val access = relay
            val mainOrigin = access?.main ?: Relay.MAIN
            val officialAllowed = access != null && access.allowed() && access.isSignedIn() &&
                _host.relay?.isOwn(mainOrigin) { isOfficialOrigin(it, mainOrigin) } != true
            CompareSnapshot(
                reach = active.reach,
                hostId = _host.id,
                hostRelay = _host.relay,
                svc = access?.regions,
                includeOfficial = officialAllowed,
                routePref = _host.relayRoutePreference,
                main = mainOrigin,
                lastRelay = _host.lastRelay,
                backlogMs = if (failing || earlyCompare || picked || doubted != null) 0L else pings?.backlogMs ?: 0L,
                isEarlyCompare = earlyCompare,
                doubted = doubted,
            )
        }
        val suspect = failing || snap.isEarlyCompare
        val currentRelayOrigin = (snap.reach as? HostReach.Relay)?.origin?.let { Relay.origin(it) ?: it }
        val preferredOrigin = if (suspect) {
            null
        } else {
            resolvePreferredOrigin(
                svc = snap.svc,
                hostId = snap.hostId,
                hostRelay = snap.hostRelay,
                includeOfficial = snap.includeOfficial,
                routePref = snap.routePref,
                main = snap.main,
                comparing = currentRelayOrigin,
            )
        }
        val lockedOnPreferred = !suspect &&
            snap.reach is HostReach.Relay &&
            preferredOrigin != null &&
            currentRelayOrigin == preferredOrigin
        val doubtedRelays = snap.doubted?.mapNotNullTo(HashSet()) { (it as? HostReach.Relay)?.origin }
        val knownPenalties = snap.svc?.regionPenalties() ?: emptyMap()
        // Resolve the list outside the channel lock. Each dial below still checks its own grant.
        val origins = if (snap.backlogMs > 0 && preferredOrigin == null && snap.hostRelay != null) {
            snap.svc?.rankedEndpoints(
                hostId = snap.hostId, hostRelay = snap.hostRelay, includeOfficial = snap.includeOfficial,
                excluding = currentRelayOrigin, routePreference = snap.routePref, lastRelay = snap.lastRelay,
            )?.map { it.origin } ?: buildList {
                if (snap.includeOfficial && snap.hostRelay.hasCloudRelays(snap.main)) {
                    addAll(Relay.relays(snap.hostRelay, snap.main, snap.lastRelay))
                }
                addAll(snap.hostRelay.ownEndpoints(snap.main).map { it.url })
            }
        } else emptyList()

        val prep = synchronized(lock) {
            val active = session
            if (revision != comparisonRevision) return false
            if (stopped || ended || (!foreground && !suspect) || comparison != null || holdsRequestsLocked() || movedTarget != null ||
                active == null || resumeToken == null || active.version < RESUME_VERSION
            ) {
                return false
            }
            if (picked) asked = false
            val fromConn = connectionId
            val currentReach = active.reach
            val effectivePolicy = resolveEffectivePolicyLocked(snap.hostRelay, snap.routePref, snap.main)
            val currentTier = if (!suspect &&
                effectivePolicy.mode == RelayRoutingMode.PRIORITY &&
                currentReach is HostReach.Relay
            ) {
                relayTierForLocked(
                    hostRelay = snap.hostRelay,
                    routePref = snap.routePref,
                    origin = currentReach.origin,
                    isOwn = !onKettuRelay(currentReach),
                    main = snap.main,
                )
            } else {
                null
            }
            val automatic = !suspect && preferredOrigin == null && currentTier == null && !picked
            val backlogMs = if (automatic) snap.backlogMs else 0L
            val failbackReady = (nowMonotonicMs() - maxOf(lastRouteTransitionMs, lastFailbackCheckMs)) >= timing.failbackCooldownMs
            // What another relay has to beat. One that would goes before those that only rank higher, as
            // few are tried; off a failing path any will do, and a preferred one is tried first anyway.
            val toBeat = if (suspect || preferredOrigin != null || backlogMs > 0) {
                null
            } else {
                times.score(pathRefLocked(currentReach, knownPenalties))
            }
            var attemptedHigherFailback = false
            val trial = PathTrial(
                lock, times, nowMonotonicMs, suspect, picked,
                allowPaddedPings = automatic && maySendPaddedPingsLocked(active),
                withdrawn = ::ownRelayWithdrawn,
            )
            val candidates = ArrayList<Candidate>()
            for (addr in filterDirectAddresses(_host.addresses, cellularOnly == true)) {
                val direct = HostReach.Direct(addr)
                if (addr.key != active.directAddress?.key && snap.doubted?.none { it.pathKey == direct.pathKey } != true) {
                    candidates.add(Candidate(direct) { connect(addr) to direct })
                }
            }
            val rawStandby = standby?.takeIf { it.isStanding }
            var staleStandby: AsideConnection? = null
            val keptStandby = if (rawStandby != null && !standbyReachAllowedLocked(rawStandby.reach)) {
                standby = null
                staleStandby = rawStandby
                null
            } else {
                rawStandby
            }
            val priorityPick = preferredOrigin?.takeIf {
                currentTier != null && snap.routePref == HostRelayPreference.FOLLOW
            }
            if (priorityPick != null && !lockedOnPreferred) {
                val open = buildRelayRouteLocked(
                    excluding = currentRelayOrigin, dialTimeoutMs = timing.probeMs, onlyPicked = priorityPick, trial = trial,
                )
                if (open != null) candidates.add(Candidate(direct = null, open = open))
            } else if (backlogMs > 0) {
                if (effectivePolicy.mode != RelayRoutingMode.PRIORITY) {
                    for (origin in times.carriers(origins, currentReach.pathKey, keptStandby?.reach?.pathKey)) {
                        val open = buildRelayRouteLocked(
                            excluding = currentRelayOrigin, dialTimeoutMs = timing.probeMs, among = setOf(origin), trial = trial,
                        ) ?: continue
                        candidates.add(Candidate(direct = null, open = open))
                    }
                }
            } else if (currentReach is HostReach.Relay) {
                if (!lockedOnPreferred || priorityPick != null) {
                    if (currentTier != null) {
                        if (currentTier > 0 && snap.doubted == null) {
                            if (failbackReady) {
                                attemptedHigherFailback = true
                                val higher = buildRelayRouteLocked(
                                    trial = trial,
                                    excluding = currentReach.origin,
                                    dialTimeoutMs = timing.probeMs,
                                    maxTier = currentTier - 1,
                                    forFailback = true,
                                    ownOnly = lockedOnPreferred,
                                )
                                if (higher != null) candidates.add(Candidate(direct = null, open = higher))
                            } else {
                                scheduleFailbackCheckLocked()
                            }
                        }
                        if (!lockedOnPreferred) {
                            val sameTier = buildRelayRouteLocked(
                                trial = trial,
                                excluding = currentReach.origin,
                                dialTimeoutMs = timing.probeMs,
                                exactTier = currentTier,
                                among = doubtedRelays,
                                beating = toBeat,
                            )
                            if (sameTier != null) candidates.add(Candidate(direct = null, open = sameTier))
                        }
                    } else {
                        val alt = buildRelayRouteLocked(
                            trial = trial,
                            excluding = currentReach.origin,
                            dialTimeoutMs = timing.probeMs,
                            among = doubtedRelays,
                            beating = toBeat,
                        )
                        if (alt != null) candidates.add(Candidate(direct = null, open = alt))
                    }
                }
            } else if (standby == null) {
                val alt = buildRelayRouteLocked(
                    excluding = null, dialTimeoutMs = timing.probeMs, among = doubtedRelays, trial = trial,
                )
                if (alt != null) {
                    candidates.add(Candidate(direct = null, open = alt))
                }
            }
            if (candidates.isEmpty() && keptStandby == null) {
                clearPutOffLocked()
                if (attemptedHigherFailback) {
                    lastFailbackCheckMs = nowMonotonicMs()
                    scheduleFailbackCheckLocked()
                }
                staleStandby?.let { toDrop ->
                    scope.launch { toDrop.close() }
                }
                return false
            }
            val key = try { deviceKey() } catch (_: Throwable) {
                staleStandby?.let { toDrop ->
                    scope.launch { toDrop.close() }
                }
                return false
            }
            val beside = if (trial.allowPaddedPings && backlogMs == 0L && times.inQuestion(currentReach.pathKey)) {
                when (currentReach) {
                    is HostReach.Direct -> Candidate(currentReach) { connect(currentReach.address) to currentReach }
                    is HostReach.Relay -> buildRelayRouteLocked(
                        excluding = null, dialTimeoutMs = timing.probeMs, among = setOf(currentReach.origin), trial = trial,
                    )?.let { Candidate(null, it) }
                    else -> null
                }
            } else null
            keptStandby?.let { trial.track(it.transport, it.reach) }
            comparison = trial
            missedPathTrial = automatic && cellularOnly == null && PATH_TRIAL_FEATURE in active.features
            val dialedMs = nowMonotonicMs()
            for (reason in wanted) lastComparison[reason] = dialedMs
            wanted.clear()
            if (again == null) compareAgainJob?.cancel()
            compareAgainJob = null
            ComparePrep(
                fromConn, active, currentReach, heardAtMs, dialedMs, candidates, keptStandby, _host.publicKey, key,
                attemptedHigherFailback, trial, beside, backlogMs, staleStandby,
            )
        }
        prep.staleStandbyToClose?.close()
        try {
            return compareOpened(prep, snap, preferredOrigin, lockedOnPreferred, failing, picked)
        } catch (e: CancellationException) {
            coroutineContext.ensureActive()
            if (!synchronized(lock) { prep.trial.cancelled }) throw e
            return false
        } finally {
            synchronized(lock) {
                if (comparison === prep.trial) {
                    comparison = null
                    if (prep.trial.skipped) missedPathTrial = false
                    resumeMissedTrialLocked()
                    if (asked || (wanted.isNotEmpty() && compareTimerJob == null)) compareSoonLocked(0L)
                    if (times.awayFrom(prep.currentReach.pathKey)) compareSoonLocked(PathTimes.AWAY_COMPARE_MS)
                    useEndedLocked()
                }
            }
            prep.trial.finished.complete(Unit)
        }
    }

    private suspend fun compareOpened(
        prep: ComparePrep,
        snap: CompareSnapshot,
        initialPreferredOrigin: String?,
        lockedOnPreferred: Boolean,
        failing: Boolean,
        picked: Boolean,
    ): Boolean {
        val trial = prep.trial
        var chosenOpened: OpenedRoute? = null
        var promoteStandby: AsideConnection? = null
        var effectiveFailing = failing
        val toClose = ArrayList<Transport>()
        try {
            val probed = probeCandidates(prep)
            val preferredOrigin = initialPreferredOrigin ?: synchronized(lock) { trial.renewedPick }
            for (result in probed) if (result is ProbeResult.Opened) toClose.add(result.route.transport)
            val beside = if (prep.beside != null) (probed.last() as? ProbeResult.Opened)?.route else null
            val routes = prep.candidates.indices.mapNotNull { i -> (probed[i] as? ProbeResult.Opened)?.route }
            if (synchronized(lock) { trial.cancelled }) return false
            for (i in prep.candidates.indices) {
                val miss = probed[i] as? ProbeResult.Failed ?: continue
                val missed = miss.reach ?: prep.candidates[i].direct
                if (missed != null) failed(missed, prep.dialedMs)
            }
            val penalties = snap.svc?.regionPenalties() ?: emptyMap()
            fun makePathRef(reach: HostReach) = pathRefLocked(reach, penalties)
            val testing = synchronized(lock) {
                if (trial.cancelled || session !== prep.current || holdsRequestsLocked()) return false
                val opened = routes.filter { trial.accepts(it.reach) }
                for (route in opened) times.sample(route.reach.pathKey, route.rttMs.toDouble())
                if (!trial.allowPaddedPings || trial.skipped || isInUseLocked()) null else {
                    val candidates = opened.map { it.trial(makePathRef(it.reach)) }.toMutableList()
                    prep.keptStandby?.takeIf { it === standby && it.isStanding && trial.accepts(it.reach) }?.let {
                        candidates.add(it.trial(makePathRef(it.reach)))
                    }
                    Triple(makePathRef(prep.currentReach), candidates, pings?.countMore())
                }
            }
            if (testing != null) {
                val (current, others, burst) = testing
                val parallel = beside?.takeIf { synchronized(lock) { trial.accepts(it.reach) } }
                trial.run(current, others, parallel?.trial(current), burst, prep.backlogMs > 0)
            }

            synchronized(lock) {
                if (trial.cancelled || stopped || session !== prep.current || holdsRequestsLocked()) return false
                val opened = routes.filter { trial.accepts(it.reach) }
                effectiveFailing = failing || trial.draining || (trial.skipped && isPingPendingLocked())
                val backlogMs = if (trial.skipped) 0L else prep.backlogMs
                val openedPreferredIdx = ArrayList<Int>()
                val effectivePolicy = resolveEffectivePolicyLocked(snap.hostRelay, snap.routePref, snap.main)
                val currentTier = if (!effectiveFailing &&
                    effectivePolicy.mode == RelayRoutingMode.PRIORITY &&
                    prep.currentReach is HostReach.Relay
                ) {
                    relayTierForLocked(
                        hostRelay = snap.hostRelay,
                        routePref = snap.routePref,
                        origin = prep.currentReach.origin,
                        isOwn = !onKettuRelay(prep.currentReach),
                        main = snap.main,
                    )
                } else {
                    null
                }
                if (!effectiveFailing && !lockedOnPreferred && prep.currentReach.isRelay && preferredOrigin != null) {
                    for ((idx, route) in opened.withIndex()) {
                        val origin = (route.reach as? HostReach.Relay)?.origin?.let { Relay.origin(it) ?: it }
                        if (origin == preferredOrigin) openedPreferredIdx.add(idx)
                    }
                }
                val currentPath = makePathRef(prep.currentReach)
                val validKeptStandby = prep.keptStandby?.takeIf {
                    it === standby && it.isStanding && trial.accepts(it.reach) && standbyReachAllowedLocked(it.reach)
                }
                val keptPath = validKeptStandby?.let { makePathRef(it.reach) }
                val paths = ArrayList<PathRef>()
                paths.add(currentPath)
                if (keptPath != null) paths.add(keptPath)
                for (o in opened) paths.add(makePathRef(o.reach))

                val target = when {
                    backlogMs > 0 -> times.shouldCarry(currentPath, paths, backlogMs)
                    else -> times.rank(paths.filter { times.shouldMove(currentPath, it, effectiveFailing) }).firstOrNull()
                }
                val directTargetIdx = if (target != null && !target.relay) {
                    opened.indexOfFirst { it.reach.pathKey == target.key }
                } else {
                    -1
                }
                var chosenIdx: Int = when {
                    directTargetIdx >= 0 -> directTargetIdx
                    !effectiveFailing && effectivePolicy.mode == RelayRoutingMode.PRIORITY && currentTier != null -> {
                        val now = nowMonotonicMs()
                        val elapsed = now - maxOf(lastRouteTransitionMs, lastFailbackCheckMs)
                        var priorityIdx = -1
                        var promotedToHigherTier = false
                        if (currentTier > 0) {
                            if (elapsed >= timing.failbackCooldownMs) {
                                // Anti-flap cooldown elapsed: seamlessly promote to highest-priority reachable tier.
                                val higher = opened.mapIndexedNotNull { idx, route ->
                                    val r = route.reach as? HostReach.Relay ?: return@mapIndexedNotNull null
                                    val tier = relayTierForLocked(
                                        hostRelay = snap.hostRelay,
                                        routePref = snap.routePref,
                                        origin = r.origin,
                                        isOwn = !onKettuRelay(r),
                                        main = snap.main,
                                    ) ?: return@mapIndexedNotNull null
                                    if (tier < currentTier) idx to tier else null
                                }.sortedBy { it.second }
                                if (higher.isNotEmpty()) {
                                    val bestTier = higher.first().second
                                    val sameBestIndices = higher.filter { it.second == bestTier }.map { it.first }
                                    val sameBestPaths = sameBestIndices.map { makePathRef(opened[it].reach) }
                                    val bestInTier = times.rank(sameBestPaths).firstOrNull()
                                    priorityIdx = bestInTier?.let { b ->
                                        sameBestIndices.firstOrNull { opened[it].reach.pathKey == b.key }
                                    } ?: sameBestIndices.first()
                                    promotedToHigherTier = true
                                }
                            } else {
                                scheduleFailbackCheckLocked()
                            }
                        }
                        // A pick confirmed before or during renewal takes precedence over same-tier RTT.
                        if (priorityIdx < 0 && snap.routePref == HostRelayPreference.FOLLOW && preferredOrigin != null) {
                            priorityIdx = openedPreferredIdx.firstOrNull() ?: -1
                        } else if (priorityIdx < 0) {
                            // Within the same priority tier, allow RTT improvement via MOVE_RATIO without downgrading tiers.
                            val sameTierIndices = opened.indices.filter { idx ->
                                val r = opened[idx].reach as? HostReach.Relay ?: return@filter false
                                relayTierForLocked(
                                    hostRelay = snap.hostRelay,
                                    routePref = snap.routePref,
                                    origin = r.origin,
                                    isOwn = !onKettuRelay(r),
                                    main = snap.main,
                                ) == currentTier
                            }
                            if (sameTierIndices.isNotEmpty()) {
                                val samePaths = ArrayList<PathRef>(sameTierIndices.size + 1)
                                samePaths.add(currentPath)
                                for (idx in sameTierIndices) samePaths.add(makePathRef(opened[idx].reach))
                                val sameBest = times.rank(samePaths).firstOrNull()
                                if (sameBest != null && times.shouldMove(from = currentPath, to = sameBest, failing = false)) {
                                    priorityIdx = sameTierIndices.firstOrNull { opened[it].reach.pathKey == sameBest.key } ?: -1
                                }
                            }
                        }
                        if (currentTier > 0 && prep.attemptedHigherFailback && !promotedToHigherTier) {
                            lastFailbackCheckMs = now
                            scheduleFailbackCheckLocked()
                        }
                        priorityIdx
                    }
                    !effectiveFailing && openedPreferredIdx.isNotEmpty() -> openedPreferredIdx.first()
                    !effectiveFailing && lockedOnPreferred && prep.currentReach.isRelay ->
                        target?.let { t -> opened.indexOfFirst { it.reach.pathKey == t.key && !it.reach.isRelay } } ?: -1
                    else ->
                        target?.let { t -> opened.indexOfFirst { it.reach.pathKey == t.key } } ?: -1
                }
                var takesOver = chosenIdx < 0 && target != null && target.key == keptPath?.key
                // The path answered after all, or its use began during the handshakes.
                val waits = (chosenIdx >= 0 || takesOver) && !effectiveFailing && !picked && isInUseLocked()
                if (waits) {
                    chosenIdx = -1
                    takesOver = false
                }
                chosenOpened = opened.getOrNull(chosenIdx)
                chosenOpened?.let { toClose.remove(it.transport) }
                if (takesOver) promoteStandby = validKeptStandby
                val next = chosenOpened?.let { makePathRef(it.reach) } ?: keptPath?.takeIf { takesOver } ?: currentPath
                if (snap.doubted == null && backlogMs == 0L) {
                    val others = opened.filter { it !== chosenOpened }.map { it.reach }
                    compareAgainLocked(others.filter { times.doubt(makePathRef(it), next) })
                }
                if (waits) {
                    putOffCompareLocked()
                } else if (chosenIdx < 0 && !takesOver) {
                    clearPutOffLocked()
                    times.settled(currentPath.key)
                } else if (!effectiveFailing && preferredOrigin == null && currentTier == null) {
                    times.moved(currentPath.key, next.key, backlogMs > 0)
                }
            }
        } finally {
            for (tr in toClose) tr.close()
        }

        val targetRoute = chosenOpened
        if (targetRoute != null) {
            val moved = moveToRoute(targetRoute, prep)
            if (moved && !failing && !trial.draining && effectiveFailing) {
                failed(prep.currentReach, prep.current.dialedAtMs, prep.heardMs)
            }
            if (!moved && prep.attemptedHigherFailback) {
                synchronized(lock) {
                    lastFailbackCheckMs = nowMonotonicMs()
                    scheduleFailbackCheckLocked()
                }
            }
            return moved
        }
        val kept = promoteStandby
        if (kept != null) {
            val took = takeOverStandby(kept, prep)
            if (took && !failing && !trial.draining && effectiveFailing) {
                failed(prep.currentReach, prep.current.dialedAtMs, prep.heardMs)
            }
            return took
        }
        return false
    }

    private data class ComparePrep(
        val fromConn: Int,
        val current: ActiveSession,
        val currentReach: HostReach,
        /** When the host was last heard on the current path. */
        val heardMs: Long,
        /** When the candidates are dialed. */
        val dialedMs: Long,
        val candidates: List<Candidate>,
        val keptStandby: AsideConnection?,
        val hostKey: ByteArray,
        val deviceKey: NoiseKeyPair,
        val attemptedHigherFailback: Boolean,
        val trial: PathTrial,
        val beside: Candidate?,
        val backlogMs: Long,
        val staleStandbyToClose: AsideConnection? = null,
    )

    private suspend fun probeCandidates(prep: ComparePrep): List<ProbeResult> {
        val candidates = prep.candidates + listOfNotNull(prep.beside)
        val out = Array<ProbeResult>(candidates.size) { ProbeResult.Failed(null) }
        try {
            coroutineScope {
                val opening = coroutineContext[Job]
                synchronized(lock) {
                    if (prep.trial.cancelled) throw CancellationException("Comparison ended")
                    prep.trial.opening = opening
                }
                val jobs = candidates.mapIndexed { idx, candidate ->
                    launch {
                        if (candidate === prep.beside) {
                            val job = coroutineContext[Job]
                            synchronized(lock) {
                                if (prep.trial.skipped) return@launch
                                prep.trial.beside = job
                            }
                        }
                        var transport: Transport? = null
                        try {
                            out[idx] = withTimeoutOrNull(timing.probeMs) {
                                var openedReach: HostReach? = null
                                try {
                                    val (raw, reach) = candidate.open()
                                    val tr = if (prep.trial.allowPaddedPings && raw !is HandoffTransport) {
                                        HandoffTransport(raw, dispatcher)
                                    } else raw
                                    transport = tr
                                    openedReach = reach
                                    val allowed = synchronized(lock) {
                                        prep.trial.track(tr, reach)
                                        prep.trial.accepts(reach)
                                    }
                                    if (!allowed) return@withTimeoutOrNull null
                                    ProbeResult.Opened(shake(tr, reach, prep.hostKey, prep.deviceKey, null))
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Throwable) {
                                    ProbeResult.Failed(openedReach)
                                }
                            } ?: ProbeResult.Failed(null)
                        } finally {
                            // The time may run out with the handshake done and its result not yet kept.
                            if (out[idx] !is ProbeResult.Opened) transport?.close()
                        }
                    }
                }
                for (j in jobs) j.join()
            }
            return out.toList()
        } catch (e: Throwable) {
            // Close any probe transports that completed before cancellation interrupted the group.
            for (result in out) {
                if (result is ProbeResult.Opened) {
                    result.route.transport.close()
                }
            }
            throw e
        }
    }

    private suspend fun moveToRoute(target: OpenedRoute, prep: ComparePrep): Boolean {
        val fromConn = prep.fromConn
        val move = synchronized(lock) {
            val current = session
            val token = resumeToken
            if (prep.trial.cancelled || stopped || connectionId != fromConn || current == null ||
                holdsRequestsLocked() || token == null || !prep.trial.accepts(target.reach) ||
                relay?.regions?.bars(target.reach) == true
            ) {
                return@synchronized null
            }
            val res = ResumeRequest(token, receivedCount)
            val supportsStandby = STANDBY_FEATURE in current.features
            val shouldKeep = supportsStandby && current.reach.isRelay && !target.reach.isRelay && current.transport is HandoffTransport
            pings?.stop()
            moving = true
            moveGate = CompletableDeferred()
            Triple(res, shouldKeep, supportsStandby)
        }
        if (move == null) {
            target.transport.close()
            return false
        }
        val (resume, keep, standbys) = move

        var releaseTransport: Transport? = null
        var closeOldTransport: Transport? = null
        var targetHandedOff = false
        var sent = false
        val movedOk = try {
            val greeted = greet(
                target = target,
                trial = prep.trial,
                resume = resume,
                standby = if (keep) StandbyRequest.KEEP else null,
                limitMs = timing.attemptMs,
                onSent = { sent = true },
            )

            synchronized(lock) {
                val accepted = prep.trial.accepts(target.reach)
                if (greeted == null || stopped || connectionId != fromConn || session == null ||
                    !accepted || relay?.regions?.bars(target.reach) == true
                ) {
                    if (!prep.trial.wasWithdrawn(target.reach) && !stopped &&
                        session === prep.current && !prep.current.readEnded && standbys
                    ) {
                        reclaimLocked(resume)
                    }
                    false
                } else {
                    val (newChannel, welcome, greetedAccount) = greeted
                    movedTarget = PendingMove(
                        session = ActiveSession(
                            transport = target.transport,
                            channel = newChannel,
                            reach = target.reach,
                            dialedAtMs = prep.dialedMs,
                            sentAccount = greetedAccount,
                        ),
                        welcome = welcome,
                        resume = resume,
                    )
                    targetHandedOff = true
                    keepAside = keep
                    val old = session!!.transport
                    if (keep && old is HandoffTransport) {
                        releaseTransport = old
                    } else {
                        closeOldTransport = old
                    }
                    endMovingLocked()
                    true
                }
            }
        } finally {
            synchronized(lock) {
                if (!targetHandedOff && moving) closeOldTransport = endFailedMoveLocked(prep, target.reach, sent)
            }
            if (!targetHandedOff) {
                target.transport.close()
            }
            (releaseTransport as? HandoffTransport)?.release()
            closeOldTransport?.close()
        }
        if (!movedOk) failed(target.reach, prep.dialedMs)
        return movedOk
    }

    private suspend fun takeOverStandby(kept: AsideConnection, prep: ComparePrep): Boolean {
        val fromConn = prep.fromConn
        var disallowedToClose: AsideConnection? = null
        val allowed = synchronized(lock) {
            if (prep.trial.cancelled || !prep.trial.accepts(kept.reach) ||
                stopped || connectionId != fromConn || session == null || holdsRequestsLocked() || kept !== standby) {
                false
            } else if (!standbyReachAllowedLocked(kept.reach)) {
                standby = null
                disallowedToClose = kept
                false
            } else {
                standby = null
                pings?.stop()
                moving = true
                moveGate = CompletableDeferred()
                true
            }
        }
        disallowedToClose?.close()
        if (!allowed) return false
        var oldTransport: Transport? = null
        var moveHandedOff = false
        var promotedMove: PendingMove? = null
        var sent = false
        return try {
            val move = try {
                promoteAside(kept) { sent = true }
            } catch (e: CancellationException) {
                kept.transport.close()
                throw e
            }
            promotedMove = move
            synchronized(lock) {
                if (move == null || stopped || connectionId != fromConn || session == null ||
                    !prep.trial.accepts(move.session.reach) || !standbyReachAllowedLocked(move.session.reach)
                ) {
                    false
                } else {
                    movedTarget = move
                    moveHandedOff = true
                    oldTransport = session?.transport
                    endMovingLocked()
                    true
                }
            }
        } finally {
            synchronized(lock) {
                if (!moveHandedOff && moving) oldTransport = endFailedMoveLocked(prep, kept.reach, sent)
            }
            if (!moveHandedOff) {
                promotedMove?.session?.transport?.close()
            }
            oldTransport?.close()
        }
    }

    /** The host can drop the source before its welcome arrives on the withdrawn candidate. */
    private fun endFailedMoveLocked(prep: ComparePrep, target: HostReach, sent: Boolean): Transport? {
        val active = prep.current
        var close: Transport? = null
        if (sent && !stopped && session === active && !active.readEnded && prep.trial.wasWithdrawn(target)) {
            // An outstanding keepalive may have been answered before the switch. Ask once more
            // on this particular connection, keeping new and queued requests off it until then.
            if (active.intentionalClose || ownRelayWithdrawn(active.reach) || active.version < KEEPALIVE_VERSION ||
                uploads?.ping(null, verifiesRoute = true) != true
            ) {
                active.readEnded = true
                close = active.transport
            } else {
                active.routeCheck = scope.launch {
                    delay(timing.waitingAnswerMs)
                    val timer = coroutineContext[Job]
                    synchronized(lock) {
                        if (stopped || session !== active || active.routeCheck !== timer) return@launch
                        active.readEnded = true
                    }
                    active.transport.close()
                }
            }
        }
        endMovingLocked()
        return close
    }

    private fun endMovingLocked() {
        moving = false
        moveGate?.complete(Unit)
        moveGate = null
        if (movedTarget == null) {
            tellRdEndedLocked()
            flushQueuedLocked()
            if (asked) compareSoonLocked(0L)
            useEndedLocked()
        }
    }

    private fun holdsRequestsLocked(): Boolean =
        moving || reclaiming || promoting != null || session?.readEnded == true || session?.routeCheck != null

    private fun flushQueuedLocked() {
        if (session == null || holdsRequestsLocked() || queuedCallIds.isEmpty()) return
        val waiting = queuedCallIds.toList()
        queuedCallIds.clear()
        for (id in waiting) sendCallLocked(id)
    }

    private fun reclaimLocked(resume: ResumeRequest) {
        reclaimedResume = resume
        reclaiming = true
        if (!sendJsonLocked(standbyPromoteMessage(resume.received))) return
        val currentConn = connectionId
        scope.launch {
            delay(timing.promoteMs)
            synchronized(lock) {
                if (reclaiming && connectionId == currentConn) {
                    session?.transport?.close()
                }
            }
        }
    }

    private suspend fun promoteAside(kept: AsideConnection, onSent: () -> Unit = {}): PendingMove? {
        val resume = synchronized(lock) {
            if (stopped || ownRelayWithdrawn(kept.reach)) null else resumeToken?.let { ResumeRequest(it, receivedCount) }
        }
        if (resume == null) {
            kept.close()
            return null
        }
        val promoted = kept.promote(resume.received)
        if (promoted == null) {
            failed(kept.reach, kept.dialedAtMs, kept.heardAtMs)
            return null
        }
        val (transport, channel) = promoted
        onSent()
        val welcomed = awaitWelcome(transport, channel, timing.promoteMs)
        if (welcomed == null) {
            transport.close()
            failed(kept.reach, kept.dialedAtMs, kept.heardAtMs)
            return null
        }
        val access = relay
        val currentReach = kept.reach
        val promotedReach = if (currentReach is HostReach.Relay) {
            val isOfficial = synchronized(lock) { onKettuRelay(currentReach) }
            if (isOfficial && access != null) {
                refreshOfficialRelayReach(currentReach, access.main, access.regions).also {
                    kept.reach = it
                }
            } else {
                currentReach
            }
        } else {
            currentReach
        }
        val promotedAccount = synchronized(lock) { session?.sentAccount ?: sentAccount }
        return PendingMove(
            session = ActiveSession(
                transport = transport,
                channel = welcomed.first,
                reach = promotedReach,
                dialedAtMs = kept.dialedAtMs,
                sentAccount = promotedAccount,
            ),
            welcome = welcomed.second,
            resume = resume,
        )
    }

    private fun takeAsideLocked(): AsideConnection? {
        val a = aside
        if (a != null && a.isOpen && standbyReachAllowedLocked(a.reach)) {
            aside = null
            return a
        }
        val s = standby
        if (s != null && s.isStanding && standbyReachAllowedLocked(s.reach)) {
            standby = null
            return s
        }
        return null
    }

    private data class StandbyPrep(
        val fromConn: Int,
        val fromEpoch: Long,
        val fromAccount: String?,
        val route: suspend () -> Pair<Transport, HostReach>,
        val hostKey: ByteArray,
        val deviceKey: NoiseKeyPair,
    )

    /**
     * Checks whether any relay route is currently permitted for a standby connection before
     * dialing (host still has a relay, and official relay is allowed and signed in unless an own
     * relay is configured).
     */
    private fun hasAllowedStandbyRouteLocked(): Boolean {
        val access = relay ?: return false
        val hostRelay = _host.relay ?: return false
        val active = session ?: return false
        if (active.reach.isRelay) return false
        val mainOrigin = access.main
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it, mainOrigin) }
        if (hostRelay.ownEndpoints(mainOrigin, isOfficial).any { access.allowsOwnRelay(it.url) }) return true
        if (!access.allowed() || !access.isSignedIn()) return false
        val signedIn = clientProvider().account
        if (_host.accountId != null && _host.accountId != signedIn) return false
        return hostRelay.hasCloudRelays(mainOrigin, isOfficial)
    }

    /**
     * Checks whether [reach] is currently permitted as a standby relay under the active host relay
     * configuration, official-relay toggle, sign-in state, and allowed origins.
     */
    private fun standbyReachAllowedLocked(reach: HostReach): Boolean {
        val relayReach = reach as? HostReach.Relay ?: return false
        val access = relay ?: return false
        val hostRelay = _host.relay ?: return false
        val active = session ?: return false
        if (active.reach.isRelay) return false
        val mainOrigin = access.main
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it, mainOrigin) }
        val normalizedOrigin = Relay.origin(relayReach.origin) ?: relayReach.origin

        if (onKettuRelay(relayReach)) {
            if (officialUnavailable(relayReach)) return false
            val signedIn = clientProvider().account
            if (active.sentAccount != signedIn) return false
            if (_host.accountId != null && _host.accountId != signedIn) return false
            if (!hostRelay.hasCloudRelays(mainOrigin, isOfficial)) return false
            val groups = hostRelay.groups
            if (groups != null) {
                val tier = cloudRelayTier(normalizedOrigin, mainOrigin)
                val groupAllowed = when (tier) {
                    CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL in groups
                    CloudRelayTier.COMMUNITY, CloudRelayTier.MAIN -> RelayGroup.COMMUNITY in groups
                }
                if (!groupAllowed) return false
            }
            val namedOfficial = Relay.relays(hostRelay, mainOrigin, _host.lastRelay)
                .any { (Relay.origin(it) ?: it) == normalizedOrigin }
            val knownRegion = access.regions?.isOfficialOrigin(normalizedOrigin) == true
            return namedOfficial || knownRegion
        }

        return access.allowsOwnRelay(normalizedOrigin) && hostRelay.ownEndpoints(mainOrigin, isOfficial)
            .any { (Relay.origin(it.url) ?: it.url) == normalizedOrigin }
    }

    private suspend fun joinStandby() {
        val joining = JoiningRelay(forStandby = true)
        val prep = synchronized(lock) {
            val active = session
            if (stopped || ended || !foreground || joiningStandby || standby != null || aside != null ||
                holdsRequestsLocked() || active == null || active.reach.isRelay ||
                STANDBY_FEATURE !in active.features || resumeToken == null ||
                !hasAllowedStandbyRouteLocked()
            ) {
                return
            }
            val route = buildRelayRouteLocked(excluding = null) ?: return
            val key = try { deviceKey() } catch (_: Throwable) { return }
            joiningStandby = true
            StandbyPrep(
                fromConn = connectionId,
                fromEpoch = standbyJoinEpoch,
                fromAccount = clientProvider().account,
                route = route,
                hostKey = _host.publicKey,
                deviceKey = key,
            )
        }
        val dialedMs = nowMonotonicMs()
        try {
            var transport: Transport? = null
            var handedOff = false
            try {
                val opened = withTimeoutOrNull(timing.attemptMs) {
                    try {
                        val (tr, reach) = prep.route()
                        transport = tr
                        val allowedBeforeShake = synchronized(lock) {
                            !stopped && connectionId == prep.fromConn && standbyJoinEpoch == prep.fromEpoch &&
                                session != null && standby == null && aside == null &&
                                (!onKettuRelay(reach) || clientProvider().account == prep.fromAccount) &&
                                standbyReachAllowedLocked(reach) && joining.attachLocked(tr, reach)
                        }
                        if (!allowedBeforeShake) return@withTimeoutOrNull null
                        shake(tr, reach, prep.hostKey, prep.deviceKey, null)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        null
                    }
                } ?: return
                synchronized(lock) {
                    val handoff = opened.transport as? HandoffTransport
                    val token = resumeToken
                    if (stopped || connectionId != prep.fromConn || standbyJoinEpoch != prep.fromEpoch ||
                        session == null || standby != null || aside != null ||
                        handoff == null || token == null ||
                        (onKettuRelay(opened.reach) && clientProvider().account != prep.fromAccount) ||
                        !standbyReachAllowedLocked(opened.reach) || !joining.allowedLocked()
                    ) {
                        return@synchronized
                    }
                    val ch = opened.channel
                    val clientSnapshot = clientProvider()
                    val hello = helloMessage(
                        client = clientSnapshot,
                        resume = ResumeRequest(token, receivedCount),
                        regions = relay?.regions != null,
                        standby = StandbyRequest.JOIN,
                        toolOutputAppend = true,
                        responseStream = true,
                        deviceListWatch = true,
                        rdRelay = true,
                        computerLive = true,
                        p2p = peers != null,
                    )
                    try {
                        for (frame in ch.seal(NoiseChannel.Message.Json(hello))) {
                            handoff.send(frame)
                        }
                        times.sample(opened.reach.pathKey, opened.rttMs.toDouble())
                        standby = makeAsideLocked(handoff, ch, opened.reach, dialedMs)
                        joining.releaseLocked()
                        handedOff = true
                    } catch (_: Throwable) {
                        handedOff = false
                    }
                }
            } finally {
                if (!handedOff) {
                    synchronized(lock) { joining.releaseLocked() }
                    transport?.close()
                }
            }
            relay?.regions?.let(::leaveBarredRelays)
        } finally {
            var retryStandby = false
            synchronized(lock) {
                joiningStandby = false
                if (!stopped && !ended && foreground && connectionId == prep.fromConn &&
                    standbyJoinEpoch != prep.fromEpoch && standby == null && aside == null &&
                    hasAllowedStandbyRouteLocked() && buildRelayRouteLocked(excluding = null) != null
                ) {
                    retryStandby = true
                }
            }
            if (retryStandby) {
                scope.launch { joinStandby() }
            }
        }
    }

    private fun joinSoonLocked() {
        if (stopped || joinTimerJob?.isActive == true) return
        joinTimerJob = scope.launch {
            delay(timing.rejoinMs)
            synchronized(lock) { joinTimerJob = null }
            joinStandby()
        }
    }

    private fun makeAsideLocked(
        transport: HandoffTransport,
        channel: NoiseChannel,
        reach: HostReach,
        dialedMs: Long,
    ): AsideConnection =
        AsideConnection(
            transport = transport,
            channel = channel,
            reach = reach,
            quietMs = timing.quietMs,
            answerMs = timing.answerMs,
            nowMs = nowMonotonicMs,
            dialedAtMs = dialedMs,
            dispatcher = dispatcher,
        ) { kept, event ->
            onAsideEvent(kept, event)
        }

    private fun onAsideEvent(kept: AsideConnection, event: AsideConnection.Event) {
        var oldToClose: AsideConnection? = null
        synchronized(lock) {
            when (event) {
                is AsideConnection.Event.Rtt -> times.sample(kept.reach.pathKey, event.rttMs.toDouble())
                AsideConnection.Event.StandingBy -> {
                    if (kept === aside && kept.isOpen) {
                        aside = null
                        if (!standbyReachAllowedLocked(kept.reach)) {
                            oldToClose = kept
                        } else {
                            val previous = standby
                            standby = kept
                            if (previous != null && previous !== kept) oldToClose = previous
                        }
                    }
                }
                AsideConnection.Event.Ended -> {
                    if (kept !== aside && kept !== standby) return
                    if (kept === aside) aside = null
                    if (kept === standby) standby = null
                    joinSoonLocked()
                }
            }
        }
        oldToClose?.close()
    }

    private fun clearAsidesLocked(): List<AsideConnection> {
        standbyJoinEpoch += 1L
        val list = listOfNotNull(aside, standby)
        aside = null
        standby = null
        joinTimerJob?.cancel()
        joinTimerJob = null
        return list
    }

    private suspend fun greet(
        target: OpenedRoute,
        trial: PathTrial,
        resume: ResumeRequest?,
        standby: StandbyRequest?,
        limitMs: Long,
        onSent: () -> Unit,
    ): Triple<NoiseChannel, Welcome, String?>? {
        val transport = target.transport
        val channel = target.channel
        val regions = relay?.regions
        val clientSnapshot = clientProvider()
        try {
            val hello = helloMessage(
                client = clientSnapshot,
                resume = resume,
                regions = regions != null,
                standby = standby,
                toolOutputAppend = true,
                responseStream = true,
                deviceListWatch = true,
                rdRelay = true,
                computerLive = true,
                p2p = peers != null,
            )
            synchronized(lock) {
                if (trial.cancelled || !trial.accepts(target.reach) || regions?.bars(target.reach) == true) return null
                for (frame in channel.seal(NoiseChannel.Message.Json(hello))) transport.send(frame)
                onSent()
            }
        } catch (_: Throwable) {
            return null
        }
        val welcomed = awaitWelcome(transport, channel, limitMs) ?: return null
        return Triple(welcomed.first, welcomed.second, clientSnapshot.account)
    }

    private suspend fun awaitWelcome(
        transport: Transport,
        channel: NoiseChannel,
        limitMs: Long,
    ): Pair<NoiseChannel, Welcome>? = withTimeoutOrNull(limitMs) {
        try {
            while (true) {
                val frame = transport.receive()
                val msg = channel.open(frame) as? NoiseChannel.Message.Json ?: continue
                val welcome = Welcome.fromJson(msg.value)
                if (welcome != null) return@withTimeoutOrNull channel to welcome
                when (msg.value.str("type")) {
                    "pong" -> if (!isPadded(msg.value)) (transport as? HandoffTransport)?.probes?.takePrevious()
                    "ping", "standby" -> continue
                    else -> return@withTimeoutOrNull null
                }
            }
            @Suppress("UNREACHABLE_CODE")
            null
        } catch (_: Throwable) {
            null
        }
    }

    // ==================== 在线消息接收循环 ====================

    /** Only time on the same live session counts, never a comparison or standby dial. */
    private suspend fun confirmRelayStability() {
        val (origin, elapsed) = synchronized(lock) {
            val active = session ?: return
            val since = active.relaySinceMs ?: return
            val reach = active.reach as? HostReach.Relay ?: return
            val duration = nowMonotonicMs() - since
            if (duration < RelayHistory.STABLE_MS || hasLeftLocked(active.dialedAtMs, heardAtMs)) return
            active.relaySinceMs = null
            reach.origin to duration
        }
        relay?.regions?.stable(origin, elapsed)
    }

    private suspend fun serveLoop(): Ending {
        while (true) {
            val transport = synchronized(lock) { session?.transport } ?: return Ending.Dropped
            val frame = try {
                transport.receive()
            } catch (_: HandoffTransport.ReleasedException) {
                null
            } catch (_: Throwable) {
                null
            }

            val gate = synchronized(lock) {
                // A failed move must never flush unsent calls to a connection already lost.
                if (moving && frame == null) session?.readEnded = true
                if (moving) moveGate else null
            }
            gate?.await()

            var sponsorsToForward: Pair<RelayRegionService, Pair<String, JsonElement>>? = null
            var regionsToForward: Pair<RelayRegionService, Pair<String, JsonElement>>? = null
            var ownRelayToForward: Pair<RelayRegionService, Pair<String, RelayOwnMessage>>? = null
            var p2pToSignal: Pair<PeerOffer, P2pMessage>? = null
            var asidesToCloseOnRelayMove: List<AsideConnection> = emptyList()
            var rejoinStandbyOnRelayMove = false
            var pendingStreamDecode: PendingStreamDecode? = null
            var relayPong = false
            val outcome: Ending? = synchronized(lock) {
                if (movedTarget != null) return@synchronized Ending.Moved(frame)
                val active = session
                if (frame == null || active == null) return@synchronized Ending.Dropped
                heardAtMs = nowMonotonicMs()
                if (answeredAtMs == null) answeredAtMs = heardAtMs
                pingedAtMs = null
                pingAnswerLimitMs = null
                pingEarlyCompareLimitMs = null
                pingEarlyCompared = false
                fastProbeActive = false
                val message = try {
                    active.channel.open(frame)
                } catch (_: Throwable) {
                    return@synchronized Ending.Dropped
                }
                if (active.channel.longPart) pings?.hold()
                if (reclaiming) {
                    val json = (message as? NoiseChannel.Message.Json)?.value ?: return@synchronized null
                    return@synchronized when (json.str("type")) {
                        "welcome" -> {
                            val w = Welcome.fromJson(json) ?: return@synchronized Ending.Dropped
                            reclaiming = false
                            Ending.Reclaimed(w)
                        }
                        "ping" -> {
                            sendJsonLocked(pongMessage())
                            null
                        }
                        "pong" -> {
                            if (!isPadded(json)) uploads?.pong(null, behindOf(json))
                            null
                        }
                        "closing" -> Ending.Closing(ClosingReason.fromRawValue(json.str("reason")))
                        else -> null
                    }
                }
                when (message) {
                    null -> return@synchronized null
                    is NoiseChannel.Message.Bytes -> {
                        pings?.hold()
                        onStreamBytesLocked(message.stream, message.data)
                        countedLocked(message.data.size)
                        return@synchronized null
                    }
                    is NoiseChannel.Message.Json -> {
                        val value = message.value
                        val type = value.str("type")
                        if (type != "closing" && type != "ping" && type != "pong") {
                            countedLocked(0)
                        }
                        when (type) {
                            "computer.live.status" -> ComputerLiveStatus.fromJson(value)?.let(::windowStatusLocked)
                            "rd.prepared" -> {
                                if (value is JsonObject) active.preparations[value.str("viewerId")]?.receive(value)
                            }
                            "response" -> {
                                val wire = value.int("id")
                                val callId = wire?.let { inFlightByWire.remove(it) }
                                val obj = value as? JsonObject
                                if (callId != null) {
                                    if (value.bool("notModified") == true) {
                                        onNotModifiedLocked(callId, value.str("etag"))
                                    } else {
                                        val call = calls[callId]
                                        if (call != null) {
                                            val hasResult = obj != null && "result" in obj
                                            if (!hasResult && (call.listRead != null || call.unconditional)) {
                                                finishCallLocked(callId, Result.failure(brokenStreamError()))
                                            } else {
                                                call.place = eventsRead
                                                call.responseEtag = if (hasResult) value.str("etag") else null
                                                val result = obj?.get("result") ?: JsonNull
                                                onResponseLocked(result, callId)
                                            }
                                        }
                                    }
                                } else if (wire != null && cancelledReads.remove(wire)) {
                                    val result = obj?.get("result") ?: JsonNull
                                    for ((sid, _) in findStreamRefs(result)) cancelLateStreamLocked(sid)
                                }
                            }
                            "response.stream" -> {
                                val wire = value.int("id")
                                val callId = wire?.let { inFlightByWire.remove(it) }
                                if (callId != null) {
                                    // Its place is where it starts: events come between its parts, and are not in it.
                                    calls[callId]?.place = eventsRead
                                    onResponseStreamLocked(value, callId)
                                } else if (wire != null && cancelledReads.remove(wire)) {
                                    parseStreamId((value as? JsonObject)?.get("stream"))?.let(::cancelLateStreamLocked)
                                }
                            }
                            "error" -> {
                                val wire = value.int("id")
                                val callId = wire?.let { inFlightByWire.remove(it) }
                                if (callId != null) {
                                    finishCallLocked(callId, Result.failure(parseHostError((value as? JsonObject)?.get("error"))))
                                }
                            }
                            "stream.end" -> {
                                parseStreamId((value as? JsonObject)?.get("stream"))?.let { sid ->
                                    pendingStreamDecode = onStreamEndLocked(sid)
                                }
                            }
                            "stream.cancel" -> {
                                parseStreamId((value as? JsonObject)?.get("stream"))?.let {
                                    onStreamCancelledLocked(it, (value as? JsonObject)?.get("error"))
                                }
                            }
                            "terminal" -> {
                                value.bool("allowed")?.let { emitMessage(ChannelMessage.Terminal(it)) }
                            }
                            "terminals.restarted" -> {
                                val ids = value.arr("ids")?.mapNotNull { it.strVal() } ?: emptyList()
                                emitMessage(ChannelMessage.TerminalsRestarted(ids))
                            }
                            "event" -> {
                                val payload = (value as? JsonObject)?.get("event") ?: JsonNull
                                emitMessage(ChannelMessage.Event(payload))
                                val eventName = payload.str("type") ?: "event"
                                eventsRead++
                                _events.tryEmit(HostEvent(name = eventName, payload = payload, order = eventsRead))
                            }
                            "addresses" -> {
                                rememberAddressesLocked(Welcome.parseAddresses((value as? JsonObject)?.get("addresses")), active.directAddress)
                                if (active.reach.isRelay) compareSoonLocked(timing.compareAfterMs)
                            }
                            "renamed" -> {
                                val name = value.str("name")
                                if (name != null) {
                                    _host = _host.copy(deviceName = name)
                                    keepLocked()
                                    _hostState.value = _host
                                    emitMessage(ChannelMessage.DeviceName(name))
                                }
                            }
                            "host.renamed" -> {
                                val name = value.str("name")
                                if (name != null && isHostName(name)) {
                                    _host = _host.copy(name = name)
                                    keepLocked()
                                    _hostState.value = _host
                                    emitMessage(ChannelMessage.Host(_host))
                                }
                            }
                            "relay" -> {
                                val movedElem = (value as? JsonObject)?.get("relay")
                                if (movedElem != null) {
                                    val updatedRelay = if (movedElem is JsonNull) {
                                        null
                                    } else {
                                        HostRelay.fromJson(movedElem) ?: return@synchronized null
                                    }
                                    _host = _host.copy(relay = updatedRelay, lastRelay = null)
                                    checkRdViewersLocked()
                                    keepLocked()
                                    _hostState.value = _host
                                    // 主机切换中继时立即释放基于旧中继的备用连接；若当前走直连且仍有新中继则重新挂 standby
                                    asidesToCloseOnRelayMove = clearAsidesLocked()
                                    rejoinStandbyOnRelayMove = updatedRelay != null && !active.reach.isRelay
                                    scheduleFailbackCheckLocked()
                                    emitMessage(ChannelMessage.Host(_host))
                                }
                            }
                            "resync" -> {
                                val sessionId = value.str("sessionId")
                                val seq = value.int("seq")
                                if (sessionId != null && seq != null) {
                                    emitMessage(ChannelMessage.PatchResync(sessionId, seq))
                                } else {
                                    emitMessage(ChannelMessage.Resync)
                                }
                            }
                            "relay.regions" -> {
                                val svc = relay?.regions
                                if (svc != null && RelayRegions.CHANNEL_FEATURE in active.features) {
                                    regionsToForward = svc to (_host.id to value)
                                    if (active.reach.isRelay) compareSoonLocked(timing.compareAfterMs)
                                }
                            }
                            "relay.sponsors" -> {
                                val svc = relay?.regions
                                if (svc != null && RelayRegions.SPONSORS_FEATURE in active.features) {
                                    sponsorsToForward = svc to (_host.id to value)
                                    if (active.reach.isRelay) compareSoonLocked(timing.compareAfterMs)
                                }
                            }
                            "relay.own" -> {
                                val mainOrigin = relay?.main ?: Relay.MAIN
                                val parsed = RelayOwnMessage.fromJson(value, mainOrigin)
                                if (parsed != null) {
                                    val safeEntries = parsed.resolvedEntries()
                                        .filter { !isOfficialOrigin(it.url, mainOrigin) }
                                    val safeEndpoints = safeEntries.map { it.toEndpoint() }
                                    val primaryOwn = safeEndpoints.firstOrNull()
                                    val sanitized = parsed.copy(
                                        own = primaryOwn,
                                        hostRtt = safeEntries.firstOrNull()?.rtt,
                                        owns = if (parsed.owns != null) safeEntries else null,
                                    )
                                    val curRelay = _host.relay
                                    if (curRelay != null) {
                                        val nextRelay = curRelay.copy(
                                            own = primaryOwn,
                                            owns = safeEndpoints.takeIf { it.isNotEmpty() },
                                            groups = parsed.groups ?: curRelay.groups,
                                            policy = parsed.policy ?: curRelay.policy,
                                        )
                                        if (nextRelay != curRelay) {
                                            _host = _host.copy(relay = nextRelay)
                                            checkRdViewersLocked()
                                            standbyJoinEpoch += 1L
                                            keepLocked()
                                            _hostState.value = _host
                                            val ownChanged = curRelay.own != nextRelay.own || curRelay.owns != nextRelay.owns
                                            val dropped = ArrayList<AsideConnection>()
                                            aside?.takeIf { (ownChanged && !onKettuRelay(it.reach)) || !standbyReachAllowedLocked(it.reach) }?.let {
                                                aside = null
                                                dropped.add(it)
                                            }
                                            standby?.takeIf { (ownChanged && !onKettuRelay(it.reach)) || !standbyReachAllowedLocked(it.reach) }?.let {
                                                standby = null
                                                dropped.add(it)
                                            }
                                            if (dropped.isNotEmpty()) {
                                                asidesToCloseOnRelayMove = asidesToCloseOnRelayMove + dropped
                                                rejoinStandbyOnRelayMove = !active.reach.isRelay
                                            }
                                            emitMessage(ChannelMessage.Host(_host))
                                        }
                                    }
                                    val svc = relay?.regions
                                    if (svc != null) {
                                        ownRelayToForward = svc to (_host.id to sanitized)
                                    }
                                    scheduleFailbackCheckLocked()
                                    if (active.reach.isRelay) compareSoonLocked(timing.compareAfterMs)
                                }
                            }
                            "ping" -> {
                                pings?.hold()
                                if (active.version >= KEEPALIVE_VERSION) sendJsonLocked(pongMessage())
                            }
                            "pong" -> if (!isPadded(value)) {
                                if (uploads?.pong(pings, behindOf(value)) == true) {
                                    if (active.readEnded || active.intentionalClose || ownRelayWithdrawn(active.reach)) {
                                        return@synchronized Ending.Dropped
                                    }
                                    active.routeCheck?.cancel()
                                    active.routeCheck = null
                                    tellRdEndedLocked()
                                    flushQueuedLocked()
                                    useEndedLocked()
                                    if (asked) compareSoonLocked(0L)
                                }
                                relayPong = active.relaySinceMs != null
                            }
                            "closing" -> {
                                val reason = ClosingReason.fromRawValue(value.str("reason"))
                                val rollback = pairingRollback
                                if (reason == ClosingReason.REMOVED && rollback != null && rollback.reply.isActive) {
                                    rollback.outcome = PairingRollbackOutcome.REVOKED
                                }
                                return@synchronized Ending.Closing(reason)
                            }
                            else -> {
                                if (P2pMessage.isP2pMessage(value)) {
                                    val signal = P2pMessage.fromJson(value)
                                    val target = signal?.let { p2pOffers[it.id] }
                                    if (signal != null && target != null) {
                                        p2pToSignal = target to signal
                                    }
                                }
                            }
                        }
                        null
                    }
                }
            }
            if (relayPong) confirmRelayStability()
            if (pendingStreamDecode != null) {
                val decode = pendingStreamDecode!!
                val decoded = runCatching {
                    val jsonBytes = if (decode.deflated) {
                        RawDeflate.inflate(decode.raw, NoiseChannel.MAX_MESSAGE)
                    } else {
                        decode.raw
                    }
                    val text = Charsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(jsonBytes))
                        .toString()
                    YuyuJson.parseToJsonElement(text) to jsonBytes.size
                }.getOrNull()
                synchronized(lock) {
                    val call = calls[decode.callId]
                    if (call != null) {
                        val result = when {
                            call.cancelled -> Result.failure(CancellationException("Request cancelled"))
                            decoded == null -> Result.failure(brokenStreamError())
                            else -> {
                                val (parsed, rawJsonBytes) = decoded
                                val read = decode.listRead
                                if (read != null && call.listRead === read) {
                                    lists.save(read, decode.etag, parsed, rawBytesSize = rawJsonBytes)
                                }
                                Result.success(parsed)
                            }
                        }
                        finishCallLocked(decode.callId, result)
                    }
                }
            }
            for (a in asidesToCloseOnRelayMove) a.close()
            if (rejoinStandbyOnRelayMove) {
                scope.launch { joinStandby() }
            }
            if (regionsToForward != null) {
                val (svc, pair) = regionsToForward!!
                scope.launch { svc.hostRegions(pair.first, pair.second) }
            }
            sponsorsToForward?.let { (svc, pair) ->
                scope.launch { svc.hostSponsors(pair.first, pair.second) }
            }
            if (ownRelayToForward != null) {
                val (svc, pair) = ownRelayToForward!!
                scope.launch { svc.hostOwnRelay(pair.first, pair.second) }
            }
            if (p2pToSignal != null) {
                val (targetOffer, signal) = p2pToSignal!!
                targetOffer.signal(signal)
            }
            if (outcome != null) return outcome
        }
    }

    /**
     * Re-evaluates active paths and standby links when global or per-host relay preference changes.
     * Direct connections only rotate their standby relay socket when the new per-host preferred
     * origin is non-null and differs from the standby's origin (or when per-host route preference
     * disallows the current standby route).
     */
    private suspend fun onPreferenceChanged() {
        val snap = synchronized(lock) {
            if (stopped || ended) return
            giveUpComparisonLocked()
            asked = true
            pings?.stopWaiting()
            val access = relay
            val mainOrigin = access?.main ?: Relay.MAIN
            val officialAllowed = access != null && access.allowed() && access.isSignedIn() &&
                _host.relay?.isOwn(mainOrigin) { isOfficialOrigin(it, mainOrigin) } != true
            CompareSnapshot(
                reach = session?.reach ?: HostReach.Missed(null),
                hostId = _host.id,
                hostRelay = _host.relay,
                svc = access?.regions,
                includeOfficial = officialAllowed,
                routePref = _host.relayRoutePreference,
                main = mainOrigin,
            )
        }
        val preferred = resolvePreferredOrigin(
            svc = snap.svc,
            hostId = snap.hostId,
            hostRelay = snap.hostRelay,
            includeOfficial = snap.includeOfficial,
            routePref = snap.routePref,
            main = snap.main,
        )
        val standbyToClose: AsideConnection? = synchronized(lock) {
            val currentStandby = standby ?: return@synchronized null
            val standbyOrigin = (currentStandby.reach as? HostReach.Relay)?.origin?.let { Relay.origin(it) ?: it }
            val routeMismatch = when (val pref = snap.routePref.allowedPick(::allowsOwnPick)) {
                HostRelayPreference.FOLLOW, HostRelayPreference.AUTO -> false
                HostRelayPreference.OWN -> {
                    val ownOrigins = snap.hostRelay?.ownEndpoints(snap.main) { isOfficialOrigin(it, snap.main) }
                        ?.map { Relay.origin(it.url) ?: it.url }?.filter(::allowsOwnPick).orEmpty()
                    ownOrigins.isNotEmpty() && standbyOrigin !in ownOrigins
                }
                is HostRelayPreference.PreferOwn -> {
                    val target = Relay.origin(pref.origin) ?: pref.origin
                    standbyOrigin != target
                }
                HostRelayPreference.OFFICIAL -> {
                    snap.includeOfficial && standbyOrigin != null && !onKettuRelay(currentStandby.reach)
                }
                HostRelayPreference.PREFER_OFFICIAL -> {
                    snap.includeOfficial && standbyOrigin != null &&
                        (!onKettuRelay(currentStandby.reach) || cloudRelayTier(standbyOrigin, snap.main) != CloudRelayTier.OFFICIAL)
                }
                HostRelayPreference.PREFER_COMMUNITY -> {
                    snap.includeOfficial && standbyOrigin != null &&
                        (!onKettuRelay(currentStandby.reach) || cloudRelayTier(standbyOrigin, snap.main) == CloudRelayTier.OFFICIAL)
                }
            }
            // The list may have changed while resolving a global or per-host pick.
            val shouldRotate = routeMismatch || (preferred != null && standbyOrigin != preferred &&
                (isOfficialOrigin(preferred, snap.main) || allowsOwnPick(preferred)))
            if (shouldRotate) {
                standby = null
                currentStandby
            } else {
                null
            }
        }
        standbyToClose?.close()
        var shouldRejoin = false
        synchronized(lock) {
            val active = session ?: return
            if (active.reach.isRelay) {
                // Explicit preference switch resets failback dwell so higher-priority target can promote immediately.
                lastRouteTransitionMs = nowMonotonicMs() - timing.failbackCooldownMs
                lastFailbackCheckMs = lastRouteTransitionMs
                scheduleFailbackCheckLocked()
                compareSoonLocked(0L)
            } else if (standby == null) {
                shouldRejoin = true
            }
        }
        if (shouldRejoin) {
            scope.launch { joinStandby() }
        }
    }

    private suspend fun sendPreference() {
        // One at a time: side by side, a message worked out before a change could go out after the newer one.
        // A call that had to wait starts from the connection there is by then.
        preferenceTurn.withLock {
            val (regions, currentConn) = synchronized(lock) {
                val svc = relay?.regions ?: return
                val active = session ?: return
                if (RelayRegions.CHANNEL_FEATURE !in active.features) return
                svc to connectionId
            }
            val prefer = regions.preferMessage()
            val sponsors = regions.preferSponsorMessage()
            synchronized(lock) {
                val active = session
                if (connectionId != currentConn || active == null) return
                if (prefer != null && prefer != sentPrefer) {
                    sentPrefer = prefer
                    sendJsonLocked(prefer)
                }
                if (sponsors != null && sponsors != sentPreferSponsor && RelayRegions.SPONSORS_FEATURE in active.features) {
                    sentPreferSponsor = sponsors
                    sendJsonLocked(sponsors)
                }
            }
        }
    }

    /**
     * Ends what goes through a sponsor node once those are turned off. Asked again of each path as
     * it is taken up, since one may have been on its way when they were.
     */
    private fun leaveBarredRelays(regions: RelayRegionService) {
        val toClose = ArrayList<AsideConnection>()
        val probes = ArrayList<Transport>()
        val transport = synchronized(lock) {
            if (stopped || ended) return
            aside?.takeIf { regions.bars(it.reach) }?.let { toClose.add(it); aside = null }
            standby?.takeIf { regions.bars(it.reach) }?.let { toClose.add(it); standby = null }
            comparison?.barredBy(regions)?.let {
                probes.addAll(it)
                giveUpComparisonLocked(barred = true)
                compareSoonLocked(0L)
            }
            session?.takeIf { regions.bars(it.reach) }?.also { it.intentionalClose = true }?.transport
        }
        for (probe in probes) probe.close()
        for (kept in toClose) kept.close()
        transport?.close()
    }

    private suspend fun onRegionDrained(origin: String, isOwn: Boolean, dropped: Boolean) {
        val ongoing = synchronized(lock) {
            if (!dropped && (session?.reach as? HostReach.Relay)?.origin == origin) {
                pings?.stopWaiting()
                comparison?.also { it.skip(drain = true) }
            } else null
        }
        if (isOwn) {
            relay?.regions?.failed(origin, unexpected = false)
        } else {
            relay?.regions?.drained(origin)
        }
        if (dropped) return
        val toClose = ArrayList<AsideConnection>()
        val isCurrentOnOrigin = synchronized(lock) {
            times.failed(HostReach.Relay(origin, null, own = isOwn).pathKey)
            for (kept in listOfNotNull(aside, standby)) {
                val r = kept.reach as? HostReach.Relay
                if (r?.origin == origin) toClose.add(kept)
            }
            val cur = session?.reach as? HostReach.Relay
            (cur?.origin == origin) to connectionId
        }
        for (a in toClose) a.close()
        if (!isCurrentOnOrigin.first) return
        ongoing?.finished?.await()
        synchronized(lock) {
            if (connectionId != isCurrentOnOrigin.second || movedTarget != null || session == null) return
        }
        if (compareNow(failing = true)) return
        synchronized(lock) {
            val cur = session?.reach as? HostReach.Relay
            if (connectionId == isCurrentOnOrigin.second && cur?.origin == origin) {
                session?.transport?.close()
            }
        }
    }

    // ==================== 会话保活、ACK 与恢复 ====================

    private fun countedLocked(bytes: Int) {
        val active = session ?: return
        if (active.version < RESUME_VERSION) return
        receivedCount += 1
        unackedCount += 1
        unackedBytes += bytes
        if (unackedCount >= ACK_EVERY || unackedBytes >= ACK_BYTES) {
            acknowledgeLocked()
            return
        }
        if (ackTimerJob?.isActive == true) return
        ackTimerJob = scope.launch {
            delay(timing.ackMs)
            synchronized(lock) { acknowledgeLocked() }
        }
    }

    private fun acknowledgeLocked() {
        ackTimerJob?.cancel()
        ackTimerJob = null
        if (unackedCount <= 0 || session == null) return
        unackedCount = 0
        unackedBytes = 0
        sendJsonLocked(ackMessage(receivedCount))
    }

    private fun isPingPendingLocked(): Boolean {
        val pinged = pingedAtMs ?: return false
        return heardAtMs < pinged
    }

    /** Whether a comparison is due as a ping is late, which the connection may yet answer. */
    private fun isEarlyCompareLocked(): Boolean = earlyCompareConnectionId == connectionId && isPingPendingLocked()

    private fun activeWaitingQuietMsLocked(active: ActiveSession): Long =
        if (active.reach.isRelay) timing.relayWaitingQuietMs else timing.waitingQuietMs

    private fun activeWaitingAnswerMsLocked(active: ActiveSession): Long =
        if (active.reach.isRelay) timing.relayWaitingAnswerMs else timing.waitingAnswerMs

    private fun activeEarlyCompareLimitMsLocked(
        active: ActiveSession,
        waiting: Boolean,
        answerLimitMs: Long,
    ): Long? {
        if (!waiting || !active.reach.isRelay) return null
        val early = timing.relayWaitingEarlyCompareMs
        return if (early > 0L && early < answerLimitMs) early else null
    }

    private fun nextPingAtMsLocked(active: ActiveSession, waiting: Boolean): Long {
        val idleAt = heardAtMs + timing.quietMs
        if (!waiting) return idleAt
        val base = waitingSinceMs?.let { maxOf(heardAtMs, it) } ?: heardAtMs
        return minOf(idleAt, base + activeWaitingQuietMsLocked(active))
    }

    /** When the keepalive checks a connection next that has no ping out. */
    private fun nextCheckAtMsLocked(active: ActiveSession, waiting: Boolean): Long {
        val quietAt = nextPingAtMsLocked(active, waiting)
        return answeredAtMs?.let { minOf(quietAt, it + timing.quietMs) } ?: quietAt
    }

    private fun startKeepAliveLocked(connId: Int) {
        heardAtMs = nowMonotonicMs()
        answeredAtMs = heardAtMs
        pingedAtMs = null
        pingAnswerLimitMs = null
        pingEarlyCompareLimitMs = null
        pingEarlyCompared = false
        waitingSinceMs = null
        scheduleAliveLocked(connId, heardAtMs + timing.quietMs)
        val active = session ?: return
        val timed = PathPings(
            times = times,
            key = active.reach.pathKey,
            nowMs = nowMonotonicMs,
            send = { uploads?.ping(pings) == true },
            later = { ms, then ->
                scope.launch {
                    delay(ms)
                    synchronized(lock) { then() }
                }
            },
            slow = { compareAfterLocked(CompareReason.SLOW, it) },
            worse = { compareAfterLocked(CompareReason.WORSE, it) },
            received = { active.channel.received },
            relay = active.reach.isRelay,
            backlog = { compareAfterLocked(CompareReason.BACKLOG) },
            heldUp = { since ->
                if (foreground && maySendPaddedPingsLocked(active) &&
                    relay?.regions?.currentPreferenceNow()?.let { it == RelayPreference.Automatic } != false &&
                    resolveEffectivePolicyLocked(_host.relay, _host.relayRoutePreference).mode == RelayRoutingMode.AUTO &&
                    times.question(active.reach.pathKey)
                ) compareAfterLocked(CompareReason.WORSE, since)
            },
        )
        pings = timed
        timed.begin()
    }

    private fun scheduleAliveLocked(connId: Int, dueMs: Long) {
        keepAliveJob?.cancel()
        aliveDueMs = dueMs
        keepAliveJob = scope.launch {
            var nextDue = dueMs
            while (true) {
                val wait = nextDue - nowMonotonicMs()
                if (wait > 0L) delay(wait)
                val now = nowMonotonicMs()
                val late = (now - nextDue) > timing.answerMs
                val computed = synchronized(lock) { checkAliveLocked(connId, now, late) } ?: return@launch
                nextDue = computed
            }
        }
    }

    private fun checkAliveLocked(connId: Int, now: Long, late: Boolean): Long? {
        val active = session
        if (connectionId != connId || active == null) return null
        val waiting = awaitsAnswerLocked()
        if (!waiting) waitingSinceMs = null
        val fast = fastProbeActive
        val answerIn = pingAnswerLimitMs ?: when {
            fast -> timing.waitingAnswerMs
            waiting -> activeWaitingAnswerMsLocked(active)
            else -> timing.answerMs
        }
        val pinged = pingedAtMs
        val next: Long = when {
            pinged != null && heardAtMs < pinged && !late -> {
                val elapsed = now - pinged
                if (elapsed >= answerIn) {
                    active.transport.close()
                    aliveDueMs = null
                    pingAnswerLimitMs = null
                    pingEarlyCompareLimitMs = null
                    pingEarlyCompared = false
                    return null
                }
                val earlyLimit = pingEarlyCompareLimitMs
                if (earlyLimit != null && !pingEarlyCompared && elapsed >= earlyLimit) {
                    pingEarlyCompared = true
                    compareEarlyLocked()
                }
                if (earlyLimit != null && !pingEarlyCompared) {
                    pinged + earlyLimit
                } else {
                    pinged + answerIn
                }
            }
            !late && now < nextPingAtMsLocked(active, waiting || fast) -> {
                pingedAtMs = null
                pingAnswerLimitMs = null
                pingEarlyCompareLimitMs = null
                pingEarlyCompared = false
                val answeredAt = answeredAtMs
                if (answeredAt != null && now >= answeredAt + timing.quietMs) {
                    // This one only times the path: a connection is given up for one after a quiet spell alone.
                    answeredAtMs = null
                    if (pings?.ping() != true) {
                        aliveDueMs = null
                        return null
                    }
                }
                nextCheckAtMsLocked(active, waiting || fast)
            }
            else -> {
                val limit = when {
                    fast -> timing.waitingAnswerMs
                    waiting -> activeWaitingAnswerMsLocked(active)
                    else -> timing.answerMs
                }
                val early = if (fast) null else activeEarlyCompareLimitMsLocked(active, waiting, limit)
                // The last ping does for this one too while it waits for its answer, unless this check
                // comes late: then it may have gone before the device slept.
                val isAsked = answeredAtMs == null && !late
                pingedAtMs = now
                answeredAtMs = null
                pingAnswerLimitMs = limit
                pingEarlyCompareLimitMs = early
                pingEarlyCompared = false
                if (!isAsked && pings?.ping() != true) {
                    aliveDueMs = null
                    pingedAtMs = null
                    pingAnswerLimitMs = null
                    pingEarlyCompareLimitMs = null
                    pingEarlyCompared = false
                    fastProbeActive = false
                    return null
                }
                now + (early ?: limit)
            }
        }
        aliveDueMs = next
        return next
    }

    private fun pingNowLocked(fast: Boolean = false, forceFresh: Boolean = false) {
        val active = session ?: return
        val now = nowMonotonicMs()
        if (fast) fastProbeActive = true
        val waiting = awaitsAnswerLocked()
        val limit = when {
            fast || fastProbeActive -> timing.waitingAnswerMs
            waiting -> activeWaitingAnswerMsLocked(active)
            else -> timing.answerMs
        }
        val early = if (fast || fastProbeActive) null else activeEarlyCompareLimitMsLocked(active, waiting, limit)
        val existing = pingedAtMs
        if (existing != null && heardAtMs < existing) {
            if ((now - existing) >= limit) {
                if (!forceFresh) {
                    active.transport.close()
                    aliveDueMs = null
                    pingAnswerLimitMs = null
                    pingEarlyCompareLimitMs = null
                    pingEarlyCompared = false
                    return
                }
                // Fall through to send a fresh probe when returning from possible background sleep
                // so any buffered pong or fresh reply can confirm a healthy socket before closing.
            } else {
                if (fast) {
                    pingAnswerLimitMs = limit
                    pingEarlyCompareLimitMs = null
                    val tightenedDue = minOf(now + limit, existing + limit)
                    val currentDue = aliveDueMs
                    if (currentDue == null || tightenedDue < currentDue) {
                        scheduleAliveLocked(connectionId, tightenedDue)
                    }
                }
                return
            }
        }
        pingedAtMs = now
        answeredAtMs = null
        pingAnswerLimitMs = limit
        pingEarlyCompareLimitMs = early
        pingEarlyCompared = false
        if (pings?.ping() == true) {
            scheduleAliveLocked(connectionId, now + (early ?: limit))
        } else {
            aliveDueMs = null
            pingedAtMs = null
            pingAnswerLimitMs = null
            pingEarlyCompareLimitMs = null
            pingEarlyCompared = false
            fastProbeActive = false
        }
    }

    private fun awaitsAnswerLocked(): Boolean =
        uploadsByStream.isEmpty() && inFlightByWire.values.any { it in calls }

    private fun expectAnswerLocked() {
        val active = session ?: return
        if (active.version < KEEPALIVE_VERSION || !awaitsAnswerLocked()) return
        val now = nowMonotonicMs()
        if (waitingSinceMs == null) waitingSinceMs = now
        if (isPingPendingLocked()) return
        val due = nextPingAtMsLocked(active, waiting = true)
        val existing = aliveDueMs
        if (existing != null && existing <= due) return
        scheduleAliveLocked(connectionId, due)
    }

    private fun sendPaceLocked(): Boolean {
        val active = session ?: return false
        if (active.version < RESUME_VERSION) return true
        return sendJsonLocked(paceMessage(if (foreground) 0 else BACKGROUND_PACE_MS))
    }

    private fun resendingCallsLocked(lastReadByHost: Int): List<Int> {
        uploadsByStream.clear()
        val again = ArrayList<Int>()
        val iterator = calls.entries.toList()
        for ((id, call) in iterator) {
            if (call.connectionId == null) continue
            val wire = call.wireId
            if (wire != null && wire <= lastReadByHost) continue
            if (wire != null) inFlightByWire.remove(wire)
            call.wireId = null
            call.posted = false
            call.listRead = null
            call.responseEtag = null
            call.uploadStreams.clear()
            if (call.cancelled || call.method == "account.attach") {
                finishCallLocked(id, Result.failure(CancellationException("Request cancelled")))
                continue
            }
            val stale = reconfirmationError(call.method, call.params, call.batchAnswer)
            if (stale != null) {
                finishCallLocked(id, Result.failure(stale))
                continue
            }
            again.add(id)
        }
        return again
    }

    private fun expireKeptLocked() {
        val until = keptUntilMs ?: return
        if (resumeToken != null && session == null && !attempting && nowMonotonicMs() >= until) {
            endSessionLocked()
        }
    }

    private fun endSessionLocked() {
        endRdViewersLocked(withdrawn = stopped)
        resumeToken = null
        keptUntilMs = null
        keptTimerJob?.cancel()
        keptTimerJob = null
        receivedCount = 0
        nextWireId = 1
        nextStreamId = 1U
        inFlightByWire.clear()
        cancelledReads.clear()
        uploadsByStream.clear()
        downloadsByStream.clear()
        waitingSinceMs = null
        val lost = calls.values.filter { it.connectionId != null }.toList()
        for (call in lost) {
            calls.remove(call.id)
            call.deferred.completeExceptionally(droppedError())
        }
    }

    // ==================== 请求发送与字节流 ====================

    private fun sendCallLocked(callId: Int) {
        if (session == null) return
        val call = calls[callId] ?: return
        if (call.cancelled) {
            finishCallLocked(callId, Result.failure(CancellationException("Request cancelled")))
            return
        }
        if (call.binaryUploads.values.any { it.size > MAX_UPLOAD_BYTES }) {
            finishCallLocked(
                callId,
                Result.failure(
                    HostRpcException(
                        "invalid_params",
                        "Attachment exceeds the 20 MB limit.",
                        reason = HostRpcException.REASON_ATTACHMENT_TOO_LARGE,
                    ),
                ),
            )
            return
        }
        val streams = ArrayList<Pair<UInt, ByteArray>>()
        val resolvedParams = if (call.binaryUploads.isEmpty()) {
            call.params
        } else {
            placeBinaryStreamsLocked(call.params, call.binaryUploads, streams)
        }
        call.connectionId = connectionId
        call.uploadStreams.clear()
        call.uploadStreams.addAll(streams.map { it.first })
        if (streams.isEmpty()) {
            postCallLocked(callId, resolvedParams)
            return
        }
        val queue = checkNotNull(uploads)
        val currentConn = connectionId
        queue.run(callId, streams.size) {
            // Admission follows stream id allocation order, even across concurrent requests.
            for ((streamId, data) in streams) {
                uploadsByStream[streamId] = callId
                if (!sendJsonLocked(streamOpenMessage(streamId, data.size))) return@run null
            }
            scope.launch { uploadStreams(callId, streams, resolvedParams, currentConn, queue) }
        }
    }

    private fun placeBinaryStreamsLocked(
        element: JsonElement,
        binaries: Map<String, ByteArray>,
        streams: MutableList<Pair<UInt, ByteArray>>,
        depth: Int = 0,
    ): JsonElement {
        if (depth >= MAX_UPLOAD_DEPTH) return element
        return when (element) {
            is JsonPrimitive -> {
                if (element.isString && element.content.startsWith(BINARY_REF_PREFIX)) {
                    val key = element.content.removePrefix(BINARY_REF_PREFIX)
                    val bytes = binaries[key]
                    if (bytes != null) {
                        val sid = nextStreamId
                        nextStreamId += 2U
                        streams.add(sid to bytes)
                        jsonObj("\$stream" to sid.toLong())
                    } else {
                        element
                    }
                } else {
                    element
                }
            }
            is JsonArray -> JsonArray(element.map { placeBinaryStreamsLocked(it, binaries, streams, depth + 1) })
            is JsonObject -> {
                val refKey = binaryUploadRefKey(element)
                if (refKey != null) {
                    val bytes = binaries[refKey]
                    if (bytes != null) {
                        val sid = nextStreamId
                        nextStreamId += 2U
                        streams.add(sid to bytes)
                        return jsonObj("\$stream" to sid.toLong())
                    }
                }
                val map = LinkedHashMap<String, JsonElement>(element.size)
                for ((k, v) in element) {
                    map[k] = placeBinaryStreamsLocked(v, binaries, streams, depth + 1)
                }
                JsonObject(map)
            }
        }
    }

    private suspend fun uploadStreams(
        callId: Int,
        streams: List<Pair<UInt, ByteArray>>,
        params: JsonElement,
        connId: Int,
        queue: UploadQueue,
    ) {
        fun currentLocked(): Boolean = connectionId == connId && session != null && movedTarget == null &&
            calls[callId]?.let { it.connectionId == connId && !it.cancelled } == true

        for ((streamId, data) in streams) {
            var offset = 0
            while (offset < data.size) {
                val size = queue.acquire(callId, data.size - offset)
                if (size == 0) return
                val chunk = data.copyOfRange(offset, offset + size)
                val transport = synchronized(lock) {
                    if (!currentLocked()) return
                    if (!sendMessageLocked(NoiseChannel.Message.Bytes(streamId, chunk))) return
                    session?.transport
                } ?: return
                offset += size
                try {
                    queue.drain(transport)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    return
                }
            }
            synchronized(lock) {
                if (!currentLocked()) return
                if (!sendJsonLocked(streamEndMessage(streamId))) return
            }
        }
        synchronized(lock) {
            if (!currentLocked()) return
            postCallLocked(callId, params)
            queue.posted(callId)
        }
    }

    private fun postCallLocked(callId: Int, params: JsonElement) {
        val active = session ?: return
        val call = calls[callId] ?: return
        // A queued or replayed write must be valid on the connection that actually sends it.
        if (call.method == "sessions.pin" && params.str("scope") == "sidebar" && sidebarPinsConnection != connectionId) {
            finishCallLocked(callId, Result.failure(
                HostRpcException("unsupported", "Host does not support global sidebar pins", notSent = true),
            ))
            return
        }
        val requiresSidebarPins = when (call.method) {
            "bots.pin" -> true
            "projects.pin" -> (params as? JsonObject)?.containsKey("scope") == true
            "tasks.update" -> (params as? JsonObject)?.containsKey("pinScope") == true
            else -> false
        }
        if (requiresSidebarPins && sidebarPinsConnection != connectionId) {
            finishCallLocked(callId, Result.failure(droppedError()))
            return
        }
        val wire = nextWireId++
        val listRead = if (!call.unconditional && call.binaryUploads.isEmpty()) {
            lists.begin(call.method, params)
        } else {
            null
        }
        call.listRead = listRead
        call.responseEtag = null
        val requestJson = if (listRead != null) {
            jsonObj(
                "type" to "request",
                "id" to wire,
                "method" to call.method,
                "params" to params,
                "ifNoneMatch" to listRead.condition,
            )
        } else {
            jsonObj(
                "type" to "request",
                "id" to wire,
                "method" to call.method,
                "params" to params,
            )
        }
        val frames = try {
            active.channel.seal(NoiseChannel.Message.Json(requestJson))
        } catch (e: NoiseChannel.Failure) {
            when (e.reason) {
                NoiseChannel.Failure.Reason.TOO_LONG -> {
                    finishCallLocked(
                        callId,
                        Result.failure(
                            HostRpcException(
                                "invalid_params",
                                "Request payload is too large.",
                                reason = HostRpcException.REASON_REQUEST_TOO_LARGE,
                            ),
                        ),
                    )
                    return
                }
                NoiseChannel.Failure.Reason.NOT_JSON -> {
                    finishCallLocked(
                        callId,
                        Result.failure(
                            HostRpcException(
                                "invalid_params",
                                "Invalid request format.",
                                reason = HostRpcException.REASON_INVALID_REQUEST,
                            ),
                        ),
                    )
                    return
                }
                else -> {
                    active.transport.close()
                    finishCallLocked(callId, Result.failure(droppedError()))
                    return
                }
            }
        } catch (_: Throwable) {
            active.transport.close()
            finishCallLocked(callId, Result.failure(droppedError()))
            return
        }
        if (provisionalPairing && call.method == "account.attach") attachMayHaveSucceeded = true
        call.posted = true
        call.wireId = wire
        inFlightByWire[wire] = callId
        try {
            for (frame in frames) active.transport.send(frame)
            sentLocked()
            expectAnswerLocked()
        } catch (_: Throwable) {
            active.transport.close()
        }
    }

    private fun onNotModifiedLocked(callId: Int, replyTag: String?) {
        val call = calls[callId] ?: return
        if (call.cancelled) {
            finishCallLocked(callId, Result.failure(CancellationException("Request cancelled")))
            return
        }
        val read = call.listRead
        if (read == null || call.unconditional || !lists.current(read)) {
            finishCallLocked(callId, Result.failure(brokenStreamError()))
            return
        }
        val cached = lists.restore(read, replyTag)
        if (cached != null) {
            call.place = eventsRead
            finishCallLocked(callId, Result.success(cached))
            return
        }
        call.unconditional = true
        call.listRead = null
        call.responseEtag = null
        call.wireId = null
        call.posted = false
        postCallLocked(callId, call.params)
    }

    private fun onResponseLocked(result: JsonElement, callId: Int) {
        val refs = findStreamRefs(result)
        val call = calls[callId] ?: return
        if (call.cancelled && refs.isNotEmpty()) {
            for ((sid, _) in refs) sendJsonLocked(streamCancelMessage(sid))
            finishCallLocked(callId, Result.failure(CancellationException("Request cancelled")))
            return
        }
        if (refs.isEmpty()) {
            val read = call.listRead
            if (read != null) {
                if (call.cancelled) {
                    finishCallLocked(callId, Result.failure(CancellationException("Request cancelled")))
                    return
                }
                lists.save(read, call.responseEtag, result)
            }
            finishCallLocked(callId, Result.success(result))
            return
        }
        call.pendingResult = result
        call.waitingStreams.clear()
        for ((sid, size) in refs) {
            call.waitingStreams.add(sid)
            downloadsByStream[sid] = ActiveDownload(callId = callId, expectedSize = size)
        }
    }

    /** 处理主机发来的流式大 JSON 回答头（`response.stream`），复用下载流管线分块收集并按需 raw deflate 解压。 */
    private fun onResponseStreamLocked(message: JsonElement, callId: Int) {
        val call = calls[callId] ?: return
        val obj = message as? JsonObject
        val sid = parseStreamId(obj?.get("stream"))
        val size = message.int("size")
        if (sid == null || size == null || size < 0 || size > NoiseChannel.MAX_MESSAGE || sid in downloadsByStream) {
            if (sid != null) sendJsonLocked(streamCancelMessage(sid))
            finishCallLocked(callId, Result.failure(brokenStreamError()))
            return
        }
        val encoding = message.str("encoding")
        val deflated = when (encoding) {
            null -> false
            "deflate" -> true
            else -> {
                sendJsonLocked(streamCancelMessage(sid))
                finishCallLocked(callId, Result.failure(brokenStreamError()))
                return
            }
        }
        if (call.cancelled) {
            sendJsonLocked(streamCancelMessage(sid))
            finishCallLocked(callId, Result.failure(CancellationException("Request cancelled")))
            return
        }
        call.waitingStreams.clear()
        call.waitingStreams.add(sid)
        downloadsByStream[sid] = ActiveDownload(
            callId = callId,
            expectedSize = size,
            kind = DownloadKind.Response(
                deflated = deflated,
                listRead = call.listRead,
                etag = message.str("etag"),
            ),
        )
    }

    private fun onStreamBytesLocked(stream: UInt, data: ByteArray) {
        val download = downloadsByStream[stream] ?: return
        download.buffer.write(data)
        val limit = download.expectedSize ?: MAX_UNKNOWN_STREAM_BYTES
        if (download.buffer.size() > limit) {
            downloadsByStream.remove(stream)
            calls[download.callId]?.waitingStreams?.remove(stream)
            sendJsonLocked(streamCancelMessage(stream))
            finishCallLocked(download.callId, Result.failure(brokenStreamError()))
        }
    }

    private fun onStreamEndLocked(stream: UInt): PendingStreamDecode? {
        val download = downloadsByStream.remove(stream) ?: return null
        val call = calls[download.callId] ?: return null
        call.waitingStreams.remove(stream)
        if (download.expectedSize != null && download.buffer.size() != download.expectedSize) {
            finishCallLocked(download.callId, Result.failure(brokenStreamError()))
            return null
        }
        return when (val kind = download.kind) {
            DownloadKind.Field -> {
                call.receivedStreams[stream] = download.buffer.toByteArray()
                if (call.waitingStreams.isEmpty()) {
                    val filled = fillStreamRefs(call.pendingResult ?: JsonNull, call.receivedStreams)
                    finishCallLocked(download.callId, Result.success(filled))
                }
                null
            }
            is DownloadKind.Response -> PendingStreamDecode(
                callId = download.callId,
                raw = download.buffer.toByteArray(),
                deflated = kind.deflated,
                listRead = kind.listRead,
                etag = kind.etag,
            )
        }
    }

    private fun onStreamCancelledLocked(stream: UInt, error: JsonElement?) {
        val uploadCallId = uploadsByStream[stream]
        if (uploadCallId != null) {
            finishCallLocked(uploadCallId, Result.failure(parseHostError(error)), gaveUpStream = stream)
            return
        }
        val download = downloadsByStream.remove(stream) ?: return
        calls[download.callId]?.waitingStreams?.remove(stream)
        finishCallLocked(download.callId, Result.failure(parseHostError(error)))
    }

    private fun cancelLateStreamLocked(sid: UInt) {
        if (sid !in downloadsByStream && sid !in uploadsByStream) sendJsonLocked(streamCancelMessage(sid))
    }

    private fun cancelCall(callId: Int) {
        synchronized(lock) {
            val call = calls[callId] ?: return
            if (call.method == "account.attach") {
                call.wireId?.let(inFlightByWire::remove)
                finishCallLocked(callId, Result.failure(CancellationException("Attach cancelled")))
                return
            }
            if (call.method in CANCELLABLE_SESSION_CALLS) {
                queuedCallIds.remove(callId)
                val wire = call.wireId
                if (wire != null && inFlightByWire.remove(wire) != null) {
                    if (cancelledReads.size == 32) cancelledReads.removeFirst()
                    cancelledReads.addLast(wire)
                }
                finishCallLocked(callId, Result.failure(CancellationException("Session read cancelled")))
                return
            }
            if ((call.uploadStreams.isNotEmpty() && !call.posted) || call.waitingStreams.isNotEmpty()) {
                finishCallLocked(callId, Result.failure(CancellationException("Request cancelled")))
                return
            }
            call.cancelled = true
        }
    }

    private fun finishCallLocked(
        callId: Int,
        result: Result<JsonElement?>,
        gaveUpStream: UInt? = null,
    ) {
        val call = calls.remove(callId) ?: return
        if (call.method == "projects.noProject" && call.connectionId == connectionId && result.isSuccess) {
            val declared = (result.getOrNull() as? JsonObject)?.get("sidebarPins") == JsonPrimitive(true)
            sidebarPinsConnection = connectionId.takeIf { declared && session != null }
        }
        // Only an explicit negative attach receipt proves the credential was not accepted.
        if (provisionalPairing && call.method == "account.attach" &&
            (result.getOrNull() as? JsonObject)?.str("status") in setOf("unsupported", "other_account")
        ) attachMayHaveSucceeded = false
        val rollback = pairingRollback
        if (rollback != null && call.deferred === rollback.reply && result.getOrNull() == JsonPrimitive("preserved")) {
            rollback.outcome = PairingRollbackOutcome.PRESERVED
        }
        for (sid in call.waitingStreams) {
            downloadsByStream.remove(sid)
            sendJsonLocked(streamCancelMessage(sid))
        }
        for (sid in call.uploadStreams) {
            if (uploadsByStream.remove(sid) == null) continue
            if (!call.posted && sid != gaveUpStream) {
                sendJsonLocked(streamCancelMessage(sid))
            }
        }
        if (call.uploadStreams.isNotEmpty()) uploads?.release(callId)
        if (!awaitsAnswerLocked()) waitingSinceMs = null
        if (result.isSuccess) {
            call.deferred.complete(result.getOrNull())
        } else {
            call.deferred.completeExceptionally(result.exceptionOrNull() ?: droppedError())
        }
    }

    private fun sendMessageLocked(message: NoiseChannel.Message, closeOnFailure: Boolean = true): Boolean {
        val active = session ?: return false
        return try {
            for (frame in active.channel.seal(message)) {
                active.transport.send(frame)
            }
            sentLocked()
            true
        } catch (_: Throwable) {
            if (closeOnFailure) active.transport.close()
            false
        }
    }

    private fun sendJsonLocked(value: JsonObject): Boolean =
        sendMessageLocked(NoiseChannel.Message.Json(value))

    // ==================== 状态变更与清理 ====================

    private fun dropLocked(keepingSession: Boolean): List<PeerOffer> {
        if (session != null) lastOnlineWallMs = nowWallMs()
        closeConnectionLocked(closingTransport = true)
        val asides = clearAsidesLocked()
        for (a in asides) a.close()
        val detachedPeers = if (keepingSession && rdViewers.values.any { it.peer }) {
            p2pOffers.values.toList().also { p2pOffers.clear() }
        } else detachP2pConnectionsLocked()
        if (!keepingSession) {
            endSessionLocked()
            return detachedPeers
        }
        val keepDuration = if (foreground) timing.resumeMs else timing.backgroundResumeMs
        keptUntilMs = nowMonotonicMs() + keepDuration
        keptTimerJob?.cancel()
        keptTimerJob = scope.launch {
            delay(keepDuration)
            val timer = coroutineContext[Job]
            synchronized(lock) {
                // An unanswered welcome may still own the RPC resume attempt when its time is up.
                if (session == null && keptTimerJob === timer) endRdViewersLocked(false)
                expireKeptLocked()
            }
        }
        return detachedPeers
    }

    // ==================== Data Lane & WebRTC P2P ====================

    private class WindowSubscription {
        val events = Channel<ComputerLiveStatus>(8, BufferOverflow.DROP_OLDEST)
        var viewerId: String? = null

        fun finish(terminal: ComputerLiveStatus? = null) {
            // close() alone leaves a buffered ready status that could start a stale data dial.
            while (events.tryReceive().isSuccess) Unit
            if (terminal != null) events.trySend(terminal)
            events.close()
        }
    }

    private fun publishComputerLiveLocked() {
        if (foreground && !stopped && !ended && session != null && pairing == null && !provisionalPairing) {
            _computerLiveConnection.value = ++computerLiveGeneration
        }
    }

    private fun windowSessionLocked(): ActiveSession? = session?.takeIf {
        foreground && !stopped && !ended && !holdsRequestsLocked() && movedTarget == null &&
            pairing == null && !provisionalPairing && _computerLiveConnection.value != null
    }

    /** Never put a viewer lease in the RPC queue, which can survive a connection handoff. */
    suspend fun subscribeComputerLive(requestId: String, sessionId: String): ReceiveChannel<ComputerLiveStatus> {
        val caller = coroutineContext
        return synchronized(lock) {
            caller.ensureActive()
            val active = windowSessionLocked()
            if (active == null || requestId in windows || requestId in cancelledWindows) {
                throw HostRpcException("offline", "Window connection unavailable.", reason = "host_offline")
            }
            if (COMPUTER_LIVE_FEATURE !in active.features || DATA_LANE_FEATURE !in active.features) {
                throw HostRpcException("unavailable", "Update the host to view a window.", reason = "update_host")
            }
            require(Regex("[A-Za-z0-9_-]{1,128}").matches(requestId) && sessionId.length in 1..256)
            val window = WindowSubscription()
            windows[requestId] = window
            window.events.invokeOnClose {
                synchronized(lock) {
                    if (windows[requestId] === window) unsubscribeComputerLive(requestId)
                }
            }
            val message = jsonObj("type" to "computer.live.subscribe", "requestId" to requestId, "sessionId" to sessionId)
            if (!sendJsonLocked(message)) {
                unsubscribeComputerLive(requestId)
                throw HostRpcException("offline", "Window connection closed.", reason = "host_offline")
            }
            window.events
        }
    }

    private fun windowStatusLocked(status: ComputerLiveStatus) {
        val id = status.requestId
        val viewer = status.viewerId
        if (cancelledWindows.remove(id)) {
            if (viewer != null && !holdsRequestsLocked() && movedTarget == null) {
                sendJsonLocked(jsonObj("type" to "computer.live.unsubscribe", "viewerId" to viewer))
            }
            return
        }
        val window = windows[id] ?: return
        if (window.viewerId != null && window.viewerId != viewer) return
        window.viewerId = viewer
        if (status.terminal) {
            windows.remove(id)
            window.finish(status)
            useEndedLocked()
        } else {
            window.events.trySend(status)
        }
    }

    fun renewComputerLive(requestId: String): Boolean = synchronized(lock) {
        val viewer = windows[requestId]?.viewerId ?: return false
        windowSessionLocked() != null &&
            sendJsonLocked(jsonObj("type" to "computer.live.renew", "viewerId" to viewer))
    }

    fun unsubscribeComputerLive(requestId: String) {
        synchronized(lock) {
            val window = windows.remove(requestId) ?: return
            window.finish()
            useEndedLocked()
            if (session == null || holdsRequestsLocked() || movedTarget != null) return
            val viewer = window.viewerId
            if (viewer != null) {
                sendJsonLocked(jsonObj("type" to "computer.live.unsubscribe", "viewerId" to viewer))
            } else {
                // A page can leave before the first status supplies the viewer to release.
                if (cancelledWindows.size == 16) cancelledWindows.removeFirst()
                cancelledWindows.addLast(requestId)
            }
        }
    }

    private fun releaseWindowsLocked() {
        _computerLiveConnection.value = null
        for (id in windows.keys.toList()) unsubscribeComputerLive(id)
        if (session == null) cancelledWindows.clear()
    }

    internal fun computerLiveCurrent(context: DataLaneContext): Boolean = synchronized(lock) {
        val active = windowSessionLocked() ?: return false
        context.windowGeneration == _computerLiveConnection.value && active.rdSession === context.rdSession &&
            _host.id == context.host.id &&
            _host.accountId == context.host.accountId && clientProvider().account == context.client.account &&
            COMPUTER_LIVE_FEATURE in active.features && DATA_LANE_FEATURE in active.features
    }

    /** Returns whether the active Control Lane connection currently runs over any Kettu cloud relay. */
    fun isOnOfficialRelay(): Boolean = synchronized(lock) { onKettuRelay(session?.reach) }

    /** Legacy RPC must never inherit a cloud control route for desktop frames. */
    fun isOnBlockedRdRelay(): Boolean = isOnOfficialRelay()

    /**
     * Somebody is about to be asked about the node of a desktop: it is in use from now on, until
     * [cancelRdRelay], so the session does not move away under the question.
     */
    internal fun openRdRelay(binding: RdRelayBinding, expectedSession: Any) {
        synchronized(lock) { session?.takeIf { it.rdSession === expectedSession }?.openings?.add(binding) }
    }

    /** The host must accept this exact viewer on the same control socket that offered the feature. */
    internal suspend fun prepareRdRelay(binding: RdRelayBinding, expectedSession: Any, lost: () -> Unit): String? {
        val request = RdPreparation(binding, lost)
        synchronized(lock) {
            val active = session ?: return "failed"
            if (stopped || ended || active.rdSession !== expectedSession || pairing != null || provisionalPairing ||
                RD_RELAY_FEATURE !in active.features || DATA_LANE_FEATURE !in active.features ||
                (binding.purpose == COMPUTER_LIVE_FEATURE &&
                    (COMPUTER_LIVE_FEATURE !in active.features || windowSessionLocked() !== active)) ||
                rdViewers.values.any { it.binding?.viewerId == binding.viewerId } || binding.viewerId in active.preparations
            ) return "failed"
            val account = clientProvider().account
            if (account?.let(::isAccountId) != true) return "signed-out"
            val hostAccount = _welcomeState.value?.account ?: return "signed-out"
            if (account != hostAccount) return "forbidden"
            active.preparations[binding.viewerId] = request
            active.openings.removeAll { it === binding }
            if (!sendJsonLocked(binding.message("rd.prepare"))) {
                active.preparations.remove(binding.viewerId)
                return "failed"
            }
        }

        var accepted = false
        try {
            val reply = withTimeoutOrNull(30_000L) { request.reply.await() } ?: return "failed"
            if (reply.reason != null) return reply.reason
            accepted = synchronized(lock) {
                session?.preparations?.get(binding.viewerId) === request &&
                    (binding.purpose != COMPUTER_LIVE_FEATURE || windowSessionLocked()?.rdSession === expectedSession)
            }
            return if (accepted) null else "failed"
        } finally {
            if (!accepted) synchronized(lock) {
                if (session?.preparations?.get(binding.viewerId) === request) cancelRdRelay(binding)
            }
        }
    }

    internal fun isRdRelayActive(binding: RdRelayBinding): Boolean = synchronized(lock) {
        binding in rdViewers || session?.preparations?.get(binding.viewerId)?.binding === binding
    }

    internal fun cancelRdRelay(binding: RdRelayBinding) {
        synchronized(lock) {
            if (rdViewers.remove(binding) != null) {
                cancelOpenedRdLocked(binding)
                return
            }
            val active = session ?: return
            active.openings.removeAll { it === binding }
            val request = active.preparations[binding.viewerId]
            if (request?.binding === binding) {
                active.preparations.remove(binding.viewerId)
                request.reply.complete(RdPreparation.Reply("failed"))
                sendJsonLocked(binding.message("rd.cancel"))
            }
            useEndedLocked()
        }
    }

    internal fun keepRdViewer(
        ctx: DataLaneContext, key: Any, route: DataLaneRouteKind, end: (withdrawn: Boolean) -> Unit,
    ): Boolean = synchronized(lock) {
        if (!rdCurrent(ctx) || holdsRequestsLocked()) return false
        val binding = key as? RdRelayBinding
        val needsRelay = binding != null || (route == DataLaneRouteKind.P2P && ctx.isOnOfficialRelay)
        val ownRelayOrigin = if (route == DataLaneRouteKind.OWN_RELAY) {
            (key as? ClientDataLane)?.ownRelayOrigin ?: return false
        } else null
        val viewer = RdViewer(
            ctx.client.account, ctx.host.relay?.id, needsRelay, route == DataLaneRouteKind.P2P, binding, ownRelayOrigin, end,
        )
        if (!permitsRdLocked(viewer)) return false
        if (binding != null) {
            val active = session ?: return false
            if (binding.purpose != null || active.preparations[binding.viewerId]?.binding !== binding) return false
            active.preparations.remove(binding.viewerId)
        }
        rdViewers[key] = viewer
        true
    }

    /** Follow one joined socket through hello, welcome, desktop selection and eventual close. */
    internal inner class OwnDataRelay(
        private val connection: Transport,
        val origin: String,
        private val account: String?,
        private val owner: Any?,
    ) : Transport by connection {
        @Volatile var withdrawn = false
            private set
        private var lane: ClientDataLane? = null
        private var closed = false

        fun allowedLocked(): Boolean = !stopped && !withdrawn && relay != null &&
            owner === relay.companyOwner() && (owner == null || clientProvider().account == account) &&
            relay.allowsOwnRelay(origin)

        fun withdrawLocked() {
            withdrawn = true
            ownDataLanes.remove(this)
            lane?.let { rdViewers.remove(it) }
        }

        private fun currentLocked(): Boolean {
            if (this !in ownDataLanes) return false
            if (allowedLocked()) return true
            withdrawLocked()
            return false
        }

        fun current(): Boolean = synchronized(lock) { currentLocked() }

        fun attach(active: ClientDataLane): Boolean = synchronized(lock) {
            if (!currentLocked()) return false
            lane = active
            true
        }

        // After removal under lock, no further attachment can take place.
        fun end() {
            lane?.endDesktop(withdrawn) ?: close()
        }

        override fun close() {
            synchronized(lock) {
                if (closed) return
                closed = true
                ownDataLanes.remove(this)
            }
            connection.close()
        }
    }

    internal fun registerOwnDataLane(ctx: DataLaneContext, origin: String, transport: Transport): OwnDataRelay? =
        synchronized(lock) {
            val entry = OwnDataRelay(transport, origin, ctx.client.account, ctx.companyOwner)
            if (!entry.allowedLocked()) return null
            ownDataLanes.add(entry)
            entry
        }

    internal fun releaseDataLane(lane: ClientDataLane) {
        synchronized(lock) { rdViewers.remove(lane) }
    }

    private fun permitsRdLocked(viewer: RdViewer, welcome: Welcome? = null): Boolean {
        if (stopped || ended || _host.wasRemoved || viewer.account != clientProvider().account ||
            (_host.accountId != null && _host.accountId != viewer.account)
        ) return false
        if (viewer.needsRelay && (relay == null || !relay.allowed() || !relay.isSignedIn())) return false
        if (viewer.ownRelayOrigin != null && relay?.allowsOwnRelay(viewer.ownRelayOrigin) != true) return false
        if (viewer.binding == null) return true
        val current = _host.relay ?: return false
        if (current.id != viewer.relayId || current.groups?.contains(RelayGroup.COMMUNITY) == false) return false
        if (welcome != null && (welcome.relay?.id != viewer.relayId || welcome.account != viewer.account ||
                RD_RELAY_FEATURE !in welcome.features || DATA_LANE_FEATURE !in welcome.features)
        ) return false
        return true
    }

    private fun cancelOpenedRdLocked(binding: RdRelayBinding) {
        if (session != null && !holdsRequestsLocked()) sendJsonLocked(binding.message("rd.cancel"))
        else if (resumeToken != null) rdEnded.add(binding)
        useEndedLocked()
    }

    private fun tellRdEndedLocked() {
        if (session == null || holdsRequestsLocked()) return
        for (binding in rdEnded) sendJsonLocked(binding.message("rd.cancel"))
        rdEnded.clear()
    }

    private fun checkRdViewersLocked(welcome: Welcome? = null) {
        for (key in rdViewers.keys.toList()) {
            val viewer = rdViewers[key] ?: continue
            if (permitsRdLocked(viewer, welcome)) continue
            rdViewers.remove(key)
            viewer.binding?.let { cancelOpenedRdLocked(it) }
            Dispatchers.Default.dispatch(kotlin.coroutines.EmptyCoroutineContext) { viewer.end(true) }
        }
    }

    private fun endRdViewersLocked(withdrawn: Boolean) {
        rdEnded.clear()
        for (viewer in rdViewers.values) {
            Dispatchers.Default.dispatch(kotlin.coroutines.EmptyCoroutineContext) { viewer.end(withdrawn) }
        }
        rdViewers.clear()
    }

    internal fun rdNodeCurrent(ctx: DataLaneContext, binding: RdRelayBinding): Boolean = synchronized(lock) {
        val viewer = rdViewers[binding]
        if (viewer != null) return permitsRdLocked(viewer)
        val hostRelay = _host.relay
        rdCurrent(ctx) && hostRelay != null && hostRelay.id == ctx.host.relay?.id &&
            hostRelay.groups?.contains(RelayGroup.COMMUNITY) != false && !holdsRequestsLocked()
    }

    enum class DesktopReadiness { READY, WAITING, OVER }

    /** Capture the identity, not the credentials, of the login which opened the page. */
    fun desktopPermission(): (RemoteDesktopRouteKind?) -> Boolean {
        val account = clientProvider().account
        val login = relay?.regions?.desktopLogin
        return { route ->
            synchronized(lock) {
                !stopped && !ended && !_host.wasRemoved && clientProvider().account == account &&
                    (_host.accountId == null || _host.accountId == account) && relay?.regions?.desktopLogin == login &&
                    (route != RemoteDesktopRouteKind.RD_RELAY ||
                        (relay != null && relay.allowed() && relay.isSignedIn() &&
                            _host.relay?.let { relay.regions?.allowsRdRelay(_host.id, it) } == true))
            }
        }
    }

    suspend fun desktopReadiness(): DesktopReadiness {
        val connection = synchronized(lock) { session?.rdSession }
        if (connection != null && desktopAnswers(connection)) return DesktopReadiness.READY
        return synchronized(lock) {
            if (stopped || ended || _host.wasRemoved) DesktopReadiness.OVER else DesktopReadiness.WAITING
        }
    }

    internal suspend fun desktopAnswers(connection: Any?): Boolean {
        val deadline = synchronized(lock) {
            val active = session ?: return false
            if (connection !== active.rdSession || stopped || ended || holdsRequestsLocked()) return false
            if (active.version < KEEPALIVE_VERSION) return true
            pingNowLocked(fast = uploadsByStream.isEmpty())
            nowMonotonicMs() + (pingAnswerLimitMs ?: timing.answerMs)
        }
        while (true) {
            synchronized(lock) {
                if (session?.rdSession !== connection || stopped || ended || holdsRequestsLocked()) return false
                if (pingedAtMs == null) return answeredAtMs != null
                if (nowMonotonicMs() >= deadline) return false
            }
            delay(50)
        }
    }

    internal fun rdCurrent(ctx: DataLaneContext): Boolean = synchronized(lock) {
        !stopped && !ended && ctx.rdSession != null && session?.rdSession === ctx.rdSession &&
            !_host.wasRemoved && clientProvider().account == ctx.client.account
    }

    internal fun rdPunchResult(ctx: DataLaneContext, failed: Boolean) {
        synchronized(lock) {
            if (rdNetwork == ctx.rdNetwork && rdCurrent(ctx)) rdPunchFailed = failed
        }
    }

    /** Returns a snapshot of connection parameters for dialing an independent `role: "data"` lane. */
    suspend fun dataLaneContext(): DataLaneContext {
        val mainOrigin = relay?.main ?: Relay.MAIN
        val knownOfficial = relay?.regions?.officialOrigins() ?: emptySet()
        return synchronized(lock) {
            val isOfficial: (String) -> Boolean = { origin ->
                val norm = Relay.origin(origin) ?: origin
                Relay.isTrusted(norm, mainOrigin) || norm in knownOfficial || relay?.regions?.isOfficialOrigin(norm) == true
            }
            val ownList = _host.relay?.ownEndpoints(mainOrigin, isOfficial)
                ?.map { RelayEndpoint(origin = it.url, pin = it.pin, sendsToken = false) }
                ?: emptyList()
            val reach = session?.reach
            val onCloud = onKettuRelay(reach)
            DataLaneContext(
                host = _host,
                client = clientProvider(),
                deviceKey = deviceKey,
                addresses = filterDirectAddresses(_host.addresses, cellularOnly == true),
                connect = connect,
                relay = relay,
                ownRelay = ownList.firstOrNull(),
                ownRelays = ownList,
                currentReach = reach,
                isOnOfficialRelay = onCloud,
                isOnBlockedRdRelay = onCloud,
                routePreference = _host.relayRoutePreference,
                hostFeatures = session?.features ?: emptySet(),
                hasLocalPeers = peers != null,
                isConnected = !stopped && !ended && session != null,
                rdSession = session?.rdSession,
                windowGeneration = _computerLiveConnection.value,
                rdNetwork = rdNetwork,
                punchFailed = rdPunchFailed,
            )
        }
    }

    /**
     * Opens a WebRTC `kettu-data` DataChannel transport over the active encrypted Control Lane.
     * Reuses an established [PeerConnection] when possible, enforces backoff unless [bypassBackoff],
     * sends `p2p.*` signaling in strict FIFO order, and records anonymous daily P2P punch stats.
     */
    suspend fun openP2pDataTransport(
        bypassBackoff: Boolean = false, trace: RdDesktopTrace.Punch? = null,
    ): DataChannelTransport {
        val (activeFeatures, existingPeer, currentConn) = synchronized(lock) {
            val active = session
            if (stopped || ended || active == null) {
                throw P2pPunchException(P2pFailureReason.CLOSED, "Host session is offline")
            }
            Triple(active.features, activePeer, connectionId)
        }
        if (P2PConstants.DATA_FEATURE !in activeFeatures && P2PConstants.FEATURE !in activeFeatures) {
            throw P2pPunchException(P2pFailureReason.UNSUPPORTED, "Host does not support WebRTC P2P")
        }
        val system = peers
            ?: throw P2pPunchException(P2pFailureReason.UNSUPPORTED, "Peer-to-peer transport is unavailable")

        coroutineContext.ensureActive()

        if (existingPeer != null && existingPeer.isReusable) {
            try {
                val transport = existingPeer.openChannel(P2pChannelLabel.DATA)
                try {
                    coroutineContext.ensureActive()
                } catch (e: CancellationException) {
                    transport.close()
                    throw e
                }
                p2pBackoff.recordSuccess()
                relay?.regions?.recordP2pPunch(opened = true)
                return transport
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                synchronized(lock) {
                    if (activePeer === existingPeer) activePeer = null
                }
            }
        }

        if (bypassBackoff) {
            p2pBackoff.reset()
        } else if (!p2pBackoff.canAttempt()) {
            val waitMs = p2pBackoff.retryAfterMs()
            throw P2pPunchException(
                reason = P2pFailureReason.RATE_LIMITED,
                message = "P2P punch cooling down (${waitMs}ms)",
                retryAfterMs = waitMs,
            )
        }

        val outbound = Channel<P2pMessage>(Channel.UNLIMITED)
        // The offer starts as it is made; listing it under lock before launching forwarder ensures no answer comes first.
        val offer = synchronized(lock) {
            PeerOffer(system = system, label = P2pChannelLabel.DATA, dispatcher = dispatcher, trace = trace) { msg ->
                outbound.trySend(msg)
            }.also { p2pOffers[it.id] = it }
        }
        // Drain the final p2p.close even when a different desktop path won.
        scope.launch {
            for (msg in outbound) {
                sendP2pMessage(msg, expectedConnection = currentConn)
            }
        }

        try {
            val transport = offer.waitForOpen()
            try {
                coroutineContext.ensureActive()
            } catch (e: CancellationException) {
                transport.close()
                offer.close()
                throw e
            }
            val replaced = synchronized(lock) {
                val prev = activePeer
                activePeer = offer
                prev?.takeIf { it !== offer }
            }
            replaced?.close()
            p2pBackoff.recordSuccess()
            relay?.regions?.recordP2pPunch(opened = true)
            return transport
        } catch (e: CancellationException) {
            offer.close()
            throw e
        } catch (e: Throwable) {
            val punchError = (e as? P2pPunchException)
                ?: P2pPunchException(P2pFailureReason.ICE_FAILED, e.message)
            p2pBackoff.recordFailure(reason = punchError.reason)
            relay?.regions?.recordP2pPunch(opened = false, reason = punchError.reason)
            throw punchError
        } finally {
            synchronized(lock) { p2pOffers.remove(offer.id) }
            outbound.close()
        }
    }

    /** Closes any active or in-flight WebRTC P2P connections (e.g. on backgrounding or disconnect). */
    fun closeP2pConnections() {
        val toClose = synchronized(lock) { detachP2pConnectionsLocked() }
        for (offer in toClose) offer.close()
    }

    private fun detachP2pConnectionsLocked(): List<PeerOffer> {
        val out = ArrayList<PeerOffer>(p2pOffers.size + 1)
        out.addAll(p2pOffers.values)
        p2pOffers.clear()
        val peer = activePeer
        activePeer = null
        if (peer != null && out.none { it === peer }) {
            out.add(peer)
        }
        return out
    }

    private fun sendP2pMessage(message: P2pMessage, expectedConnection: Int) {
        synchronized(lock) {
            if (stopped || ended || connectionId != expectedConnection || session == null) return
            sendJsonLocked(message.toJson())
        }
    }

    private fun closeConnectionLocked(closingTransport: Boolean) {
        cancelComparisonLocked()
        compareTimerJob?.cancel()
        compareTimerJob = null
        compareAtMs = null
        wanted.clear()
        val previous = session
        previous?.routeCheck?.cancel()
        uploads?.close()
        uploads = null
        sidebarPinsConnection = null
        session = null
        // The next connection compares the paths by itself.
        clearPutOffLocked()
        releaseWindowsLocked()
        if (closingTransport) previous?.transport?.close()
        // Only pending preparations and connection-bound windows remain on this socket.
        previous?.preparations?.values?.forEach { request ->
            if (!request.reply.complete(RdPreparation.Reply("failed"))) {
                // stop() cancels the channel scope immediately after releasing the lock.
                Dispatchers.Default.dispatch(kotlin.coroutines.EmptyCoroutineContext) { request.lost() }
            }
        }
        previous?.preparations?.clear()
        // A resumed channel may replay ordinary RPCs. Never replay an attach on a new connection.
        for (call in calls.values.filter { it.method == "account.attach" }) {
            call.wireId?.let(inFlightByWire::remove)
            finishCallLocked(call.id, Result.failure(droppedError()))
        }
        pings?.stop()
        pings = null
        fastProbeActive = false
        reclaiming = false
        keepAliveJob?.cancel()
        keepAliveJob = null
        aliveDueMs = null
        pingedAtMs = null
        answeredAtMs = null
        pingAnswerLimitMs = null
        pingEarlyCompareLimitMs = null
        pingEarlyCompared = false
        waitingSinceMs = null
        earlyCompareConnectionId = null
        ackTimerJob?.cancel()
        ackTimerJob = null
        unackedCount = 0
        unackedBytes = 0
    }

    private fun endChannel(reason: ClosingReason?, problem: RelayProblem?, failure: ConnectionFailure? = null) {
        synchronized(lock) {
            ended = true
            endRdViewersLocked(withdrawn = true)
            lastClosingReason = reason
            endQuietLocked(showing = false)
            setStateLocked(ConnectionState.Failed(reason = reason, problem = problem, failure = failure))
        }
    }

    private fun hostClosedLocked(reason: ClosingReason) {
        if (reason == ClosingReason.REMOVED || reason == ClosingReason.REJECTED || reason == ClosingReason.OTHER_ACCOUNT) {
            lists.reset()
        }
        if (reason == ClosingReason.REMOVED && !_host.wasRemoved) {
            _host = _host.copy(wasRemoved = true, unsignedLocalPairing = false)
            _hostState.value = _host
            keepLocked()
        }
        emitMessage(ChannelMessage.Closing(reason))
    }

    private fun failQueuedLocked() {
        val waiting = queuedCallIds.toList()
        queuedCallIds.clear()
        for (id in waiting) {
            calls.remove(id)?.deferred?.completeExceptionally(offlineError())
        }
    }

    /** Once this phone uses the desktop's account, a later sign-out must hide the host. */
    private fun bindLocalPairingLocked(account: String?) {
        if (!_host.unsignedLocalPairing) {
            if (_host.belongsToOtherAccount(account)) store?.retryPendingBindings()
            return
        }
        if (account == null || _host.accountId != account) return
        _host = _host.copy(unsignedLocalPairing = false)
        _hostState.value = _host
        store?.bindLocalPairing(_host.id, account)
    }

    private fun rememberWelcomeLocked(welcome: Welcome, reach: HostReach) {
        val existingStored = if (pairing != null) store?.find(_host.id) else null
        val baseHost = existingStored ?: _host
        val mainOrigin = relay?.main ?: Relay.MAIN
        val isOfficial: (String) -> Boolean = { origin ->
            val norm = Relay.origin(origin) ?: origin
            isOfficialOrigin(norm, mainOrigin)
        }
        val relayFromWelcome = resolveWelcomeRelay(
            welcomeRelay = welcome.relay,
            pairingRelay = pairing?.relay,
            existingRelay = baseHost.relay,
            reach = reach,
            mainOrigin = mainOrigin,
            isOfficialOrigin = isOfficial,
            onKettuRelay = onKettuRelay(reach),
        )
        val lastRelay = if (reach is HostReach.Relay) reach.origin else baseHost.lastRelay
        val addresses = if (welcome.addresses.isEmpty()) pairing?.addresses ?: emptyList() else welcome.addresses
        val direct = (reach as? HostReach.Direct)?.address
        val mergedAddresses = addresses.toMutableList()
        if (direct != null && mergedAddresses.none { it.key == direct.key }) {
            mergedAddresses.add(direct)
        }
        // Protocol 4+ omits the account when the desktop signs out. Older hosts may omit it at any time.
        val owner = if (welcome.version >= PROTOCOL_VERSION) welcome.account else welcome.account ?: baseHost.accountId
        _host = _host.copy(
            name = welcome.name,
            unsignedLocalPairing = false,
            displayName = KnownHost.normalizeHostDisplayName(_host.displayName)
                ?: KnownHost.normalizeHostDisplayName(baseHost.displayName),
            platform = welcome.platform,
            version = welcome.hostVersion,
            deviceName = welcome.deviceName ?: baseHost.deviceName,
            wasRemoved = false,
            relay = relayFromWelcome,
            lastRelay = lastRelay,
            addresses = mergedAddresses,
            signingKey = _host.signingKey ?: baseHost.signingKey,
            accountId = owner,
            relayRoutePreference = if (_host.relayRoutePreference != HostRelayPreference.FOLLOW) {
                _host.relayRoutePreference
            } else {
                baseHost.relayRoutePreference
            },
        )
        _hostState.value = _host
        welcome.daemon?.clientInfo?.verifiedHostId = _host.id
        _welcomeState.value = welcome
        if (welcome.deviceName != null) {
            emitMessage(ChannelMessage.DeviceName(welcome.deviceName))
        }
        keepLocked()
    }

    private fun rememberAddressesLocked(addresses: List<DirectAddress>, currentDirect: DirectAddress?) {
        val merged = addresses.toMutableList()
        if (currentDirect != null && merged.none { it.key == currentDirect.key }) {
            merged.add(currentDirect)
        }
        _host = _host.copy(addresses = merged)
        _hostState.value = _host
        keepLocked()
    }

    private fun keepLocked() {
        if (!stopped) runCatching { store?.save(_host) }
    }

    private fun isTransientFailureLocked(): Boolean = when {
        missedProblem == RelayProblem.HOST_OFFLINE ||
            missedProblem == RelayProblem.SIGNED_OUT ||
            missedProblem == RelayProblem.WRONG_ACCOUNT -> false
        missedFailure == ConnectionFailure.RELAY_DISABLED ||
            missedFailure == ConnectionFailure.COMPANY_RELAY_DENIED ||
            missedFailure == ConnectionFailure.NO_ROUTES ||
            missedFailure == ConnectionFailure.TLS_PIN_MISMATCH ||
            missedFailure == ConnectionFailure.HANDSHAKE_REFUSED -> false
        else -> true
    }

    private fun missedStateLocked(): ConnectionState =
        if (missedProblem == RelayProblem.HOST_OFFLINE) {
            ConnectionState.Offline(sinceMs = lastOnlineWallMs)
        } else {
            ConnectionState.Failed(reason = null, problem = missedProblem, failure = missedFailure)
        }

    private fun sayReachLocked(next: HostReach, always: Boolean = false) {
        if (!always && next == _reachState.value) return
        _reachState.value = next
        emitMessage(ChannelMessage.Reach(next))
    }

    private fun setStateLocked(next: ConnectionState) {
        if (next == _connectionState.value) return
        _connectionState.value = next
        reconnectingTimerJob?.cancel()
        reconnectingTimerJob = null
        reconnectingClock = null
        if (next is ConnectionState.Reconnecting) {
            val clock = RelayTokenWait(nowMonotonicMs)
            reconnectingClock = clock
            if (roundClock?.waiting == true) clock.update(true)
            reconnectingTimerJob = scope.launch {
                clock.awaitTimeout(timing.reconnectingMs)
                synchronized(lock) {
                    if (reconnectingClock === clock && _connectionState.value is ConnectionState.Reconnecting) {
                        setStateLocked(missedStateLocked())
                    }
                }
            }
        }
        if (next is ConnectionState.Failed || next is ConnectionState.Offline) {
            failQueuedLocked()
        }
        emitMessage(ChannelMessage.State(next))
    }

    private fun isReturningLocked(): Boolean {
        val came = cameForwardAtMs ?: return false
        return (nowMonotonicMs() - came) < timing.returningMs
    }

    private fun showQuietDropLocked() {
        quietTimerJob?.cancel()
        quietTimerJob = scope.launch {
            delay(timing.returningMs)
            synchronized(lock) { endQuietLocked(showing = true) }
        }
    }

    private fun endQuietLocked(showing: Boolean) {
        quietTimerJob?.cancel()
        quietTimerJob = null
        if (!quiet) return
        quiet = false
        if (showing && session == null) {
            setStateLocked(ConnectionState.Reconnecting)
        }
    }

    private suspend fun sleepInterruptible(
        durationMs: Long?,
        expectedWakeGen: Long,
        requireBackground: Boolean = false,
    ) {
        val signal = CompletableDeferred<Unit>()
        val skip = synchronized(lock) {
            if (stopped) return
            if (wakeGeneration != expectedWakeGen) return@synchronized true
            if (requireBackground && (shouldStayConnectedLocked() || movedTarget != null)) return@synchronized true
            wakeSignal = signal
            false
        }
        if (skip) return
        if (durationMs == null) {
            try {
                signal.await()
            } catch (_: CancellationException) {
            }
        } else if (durationMs > 0L) {
            withTimeoutOrNull(durationMs) {
                signal.await()
            }
        }
        synchronized(lock) {
            if (wakeSignal === signal) wakeSignal = null
        }
    }

    private fun wakeLocked() {
        wakeGeneration += 1L
        wakeSignal?.complete(Unit)
        wakeSignal = null
    }

    private fun backoffMsLocked(): Long = computeBackoffMs(
        failures = failures,
        backoffMs = timing.backoffMs,
        maxBackoffMs = timing.maxBackoffMs,
        randomUnit = java.util.concurrent.ThreadLocalRandom.current().nextDouble(),
    )

    // ==================== 配对生命周期辅助 ====================

    private fun pairingTimeLeftLocked(): Long {
        val deadline = pairing?.deadlineMs ?: return timing.pairingMs
        return deadline - nowMonotonicMs()
    }

    private fun pairingFailureFromAttempt(result: AttemptResult): PairingException? = when (result) {
        is AttemptResult.Welcomed -> null
        is AttemptResult.Failed -> if (synchronized(lock) { _host.addresses.isEmpty() }) {
            pairingFailureFromRelay(result.relay, result.failure)
        } else null
        is AttemptResult.Closing -> PairingException.Closing(result.reason)
        AttemptResult.Refused -> PairingException.CodeNotValid()
        AttemptResult.Lost -> PairingException.Dropped()
        AttemptResult.Interrupted -> null
    }

    private fun pairingFailureFromRelay(problem: RelayProblem?, failure: ConnectionFailure?): PairingException? = when (problem) {
        RelayProblem.SIGNED_OUT -> PairingException.SignedOut()
        RelayProblem.WRONG_ACCOUNT -> PairingException.WrongAccount()
        RelayProblem.HOST_OFFLINE, RelayProblem.UNREACHABLE, null ->
            if (failure == ConnectionFailure.COMPANY_RELAY_DENIED) PairingException.CompanyRelayDenied() else null
    }

    private fun finishPairingLocked() {
        val waiter = pairing?.waiter
        pairing = null
        if (!provisionalPairing) pairingRelay = null
        if (waiter != null) {
            pairedResult = Result.success(_host)
            waiter.complete(_host)
        }
    }

    private fun failPairing(failure: PairingException) {
        val waiter: CompletableDeferred<KnownHost>?
        synchronized(lock) {
            if (failure is PairingException.CodeNotValid || failure is PairingException.Closing) {
                grantPossible = false
            }
            pairedResult = Result.failure(failure)
            waiter = pairing?.waiter
            pairing = null
            ended = true
            setStateLocked(ConnectionState.Failed())
        }
        waiter?.completeExceptionally(failure)
        stop()
    }

    private fun emitMessage(message: ChannelMessage) {
        _messages.trySend(message)
    }

    companion object {
        /** 单帧二进制流最大载荷字节数（总载荷减 4 字节流 ID）。 */
        const val BYTES_PER_FRAME: Int = NoiseChannel.MAX_PAYLOAD - 4

        /** 流式上传高水位背压阈值（256 KiB）。 */
        const val HIGH_WATER: Int = 256 * 1024

        /** 触发立即发送 ack 的累计消息数阈值。 */
        const val ACK_EVERY: Int = 32

        /** 触发立即发送 ack 的累计流字节数阈值（256 KiB）。 */
        const val ACK_BYTES: Int = 256 * 1024

        /**
         * How long the host may still be heard on a connection that this device left. Android keeps
         * the previous network for some 30 s after a change, then ends its connections. What came
         * while the device slept is read only once it wakes.
         */
        private const val LEFT_BEHIND_MS: Long = 40_000L

        /**
         * Computes jittered exponential backoff in milliseconds (`backoffMs * 2^(failures-1)` capped
         * at `maxBackoffMs`, with bounded ±20% jitter so multiple channels/clients do not stampede).
         */
        internal fun computeBackoffMs(
            failures: Int,
            backoffMs: Long,
            maxBackoffMs: Long,
            randomUnit: Double,
        ): Long {
            val clampedMax = maxOf(1L, maxBackoffMs)
            val shift = minOf(maxOf(0, failures - 1), 16)
            val base = minOf(maxOf(1L, backoffMs) * (1L shl shift), clampedMax)
            if (base <= 1L) return base
            val u = randomUnit.coerceIn(0.0, 1.0)
            val factor = if (base >= clampedMax) {
                0.8 + 0.2 * u
            } else {
                0.8 + 0.4 * u
            }
            return (base * factor).toLong().coerceIn(1L, clampedMax)
        }

        private val CANCELLABLE_SESSION_CALLS =
            setOf("sessions.watch", "sessions.open", "sessions.snapshot", "sessions.page", "sessions.show")

        /** Maximum recursion depth when scanning request params for binary upload refs. */
        private const val MAX_UPLOAD_DEPTH: Int = 64
        private const val BINARY_REF_PREFIX = "\$kettu_binary:"

        // A grant, switch or shortcut list may have changed and returned to its original value while offline.
        private fun reconfirmationError(method: String, params: JsonElement, batch: Boolean): HostRpcException? {
            if (batch) return HostRpcException("stale", "This request changed. Review it and confirm again.")
            when (method) {
                "bots.update" -> {
                    val base = params.arr("baseGrants") ?: return null
                    val next = params.obj("changes").arr("grants") ?: return null
                    if (!widensGrants(base, next)) return null
                    return HostRpcException("stale", "This request changed. Review it and confirm again.")
                }
                "settings.update" -> {
                    if (params.obj("patch").obj("remoteDesktop")?.containsKey("shortcuts") == true)
                        return HostRpcException("stale", "Reload shortcuts before saving.")
                    val targets = params.arr("disabledAgentIds") ?: return null
                    val disabled = params.obj("patch").arr("disabledAgents") ?: return null
                    if (targets.all { it in disabled }) return null
                }
                "settings.removeAgent" -> Unit
                else -> return null
            }
            return HostRpcException("stale", "The account list changed. Check the account and confirm again.")
        }

        private fun widensGrants(base: JsonArray, next: JsonArray): Boolean {
            fun permission(raw: JsonElement): Pair<String, Int>? {
                val grant = runCatching { ModelJson.decodeFromJsonElement(BotGrantSerializer, raw) }.getOrNull()
                    ?: return null
                val (level, rank) = when (grant) {
                    is BotGrant.Project -> grant.level.rawValue to grant.level.rank
                    is BotGrant.Folder -> grant.level.rawValue to grant.level.rank
                    is BotGrant.Computer -> grant.level.rawValue to grant.level.rank
                    is BotGrant.Ssh -> grant.level.rawValue to grant.level.rank
                    is BotGrant.McpTool -> null to 0
                }
                // The display decoder falls back to read for an unknown level.
                return if (raw.str("level") == level) grant.id to rank else null
            }
            val unchanged = base.toHashSet()
            if (next.all { it in unchanged }) return false
            val before = base.mapNotNull(::permission).toMap()
            return next.any { raw ->
                if (raw in unchanged) return@any false
                val (id, rank) = permission(raw) ?: return@any true
                rank > (before[id] ?: -1)
            }
        }

        private fun offlineError(): HostRpcException = HostRpcException(
            "offline",
            "Host is offline.",
            reason = HostRpcException.REASON_HOST_OFFLINE,
            notSent = true,
        )
        private fun droppedError(): HostRpcException = HostRpcException(
            "host_restarted",
            "Connection to host dropped.",
            reason = HostRpcException.REASON_CONNECTION_DROPPED,
        )
        private fun brokenStreamError(): HostRpcException = HostRpcException(
            "internal",
            "Host binary stream length mismatch.",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )

        internal fun parseHostError(error: JsonElement?): HostRpcException =
            HostRpcException.fromHostError(error, fallbackMessage = "Host returned an invalid error payload")

        /**
         * Resolves the stored [HostRelay] after receiving a host `welcome`:
         * - When `welcome.relay` is omitted during a relay connection (or pairing), keeps the prior
         *   relay (and merges prior self-hosted endpoints into a pairing fallback) instead of wiping it;
         * - When connected over a self-hosted relay (`!onKettuRelay`), ensures the active self-hosted
         *   relay endpoint (including its verified SPKI pin) is retained even if `welcome.relay` omits it;
         * - When connected directly (`HostReach.Direct`, not pairing) and `welcome.relay == null`,
         *   honors the host's transition to direct-only mode (`null`).
         */
        internal fun resolveWelcomeRelay(
            welcomeRelay: HostRelay?,
            pairingRelay: HostRelay?,
            existingRelay: HostRelay?,
            reach: HostReach,
            mainOrigin: String = Relay.MAIN,
            isOfficialOrigin: (String) -> Boolean = { Relay.isTrusted(it, mainOrigin) },
            onKettuRelay: Boolean = reach is HostReach.Relay && isOfficialOrigin(reach.origin),
        ): HostRelay? {
            val base = when {
                welcomeRelay != null -> welcomeRelay
                pairingRelay != null -> KnownHost.mergeOwnRelays(
                    incoming = pairingRelay,
                    existing = existingRelay,
                    mainOrigin = mainOrigin,
                    isOfficialOrigin = isOfficialOrigin,
                )
                reach is HostReach.Relay -> existingRelay
                else -> null
            } ?: return null

            if (reach !is HostReach.Relay || onKettuRelay) return base

            val activeOrigin = Relay.origin(reach.origin) ?: reach.origin
            val pairingPin = pairingRelay
                ?.ownEndpoints(mainOrigin, isOfficialOrigin)
                ?.firstOrNull { (Relay.origin(it.url) ?: it.url) == activeOrigin }
                ?.pin
            val existingPin = existingRelay
                ?.ownEndpoints(mainOrigin, isOfficialOrigin)
                ?.firstOrNull { (Relay.origin(it.url) ?: it.url) == activeOrigin }
                ?.pin
            val activePin = pairingPin ?: existingPin
            val currentOwns = base.ownEndpoints(mainOrigin, isOfficialOrigin)
            val existingIdx = currentOwns.indexOfFirst { (Relay.origin(it.url) ?: it.url) == activeOrigin }
            val updatedOwns = if (existingIdx >= 0) {
                val cur = currentOwns[existingIdx]
                if (cur.pin != null || activePin == null) {
                    return base
                }
                currentOwns.toMutableList().apply {
                    this[existingIdx] = cur.copy(pin = activePin)
                }
            } else {
                currentOwns + OwnRelayEndpoint(url = activeOrigin, pin = activePin)
            }
            return base.copy(
                own = updatedOwns.firstOrNull(),
                owns = updatedOwns.takeIf { it.isNotEmpty() },
            )
        }

        private fun parseStreamId(elem: JsonElement?): UInt? {
            val value = elem.primOrNull()?.takeIf { !it.isString }?.longOrNull ?: return null
            if (value < 0L || value > UInt.MAX_VALUE.toLong()) return null
            return value.toUInt()
        }

        private const val MAX_UNKNOWN_STREAM_BYTES = 512 * 1024 * 1024

        private fun parseStreamRef(obj: JsonObject): Pair<UInt, Int?>? {
            if (obj.size != 1 && obj.size != 2) return null
            val stream = parseStreamId(obj["\$stream"]) ?: return null
            if (obj.size == 1) return stream to null
            val size = obj["size"]?.primOrNull()?.takeIf { !it.isString }?.intOrNull ?: return null
            if (size < 0) return null
            return stream to size
        }

        private fun findStreamRefs(element: JsonElement): List<Pair<UInt, Int?>> = when (element) {
            is JsonObject -> {
                val ref = parseStreamRef(element)
                if (ref != null) listOf(ref) else element.values.flatMap { findStreamRefs(it) }
            }
            is JsonArray -> element.flatMap { findStreamRefs(it) }
            else -> emptyList()
        }

        private fun fillStreamRefs(element: JsonElement, streams: Map<UInt, ByteArray>): JsonElement = when (element) {
            is JsonObject -> {
                val ref = parseStreamRef(element)
                if (ref != null) {
                    val data = streams[ref.first] ?: ByteArray(0)
                    jsonObj("\$bytes" to Base64Url.encode(data), "size" to data.size)
                } else {
                    val map = LinkedHashMap<String, JsonElement>(element.size)
                    for ((k, v) in element) map[k] = fillStreamRefs(v, streams)
                    JsonObject(map)
                }
            }
            is JsonArray -> JsonArray(element.map { fillStreamRefs(it, streams) })
            else -> element
        }
    }
}
