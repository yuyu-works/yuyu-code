package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.RelayGrant
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.account.without
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.jsonObjNullable
import com.anzhiyu.yuyucode.kit.core.str
import java.io.File
import java.net.ProtocolException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Anonymous daily P2P punch counters included in `POST /v1/reports` (no IPs, host IDs, or device IDs).
 */
@Serializable
data class P2pDayStats(
    var attempts: Int = 0,
    var opened: Int = 0,
    var failedTimeout: Int? = null,
    var failedSymmetricNat: Int? = null,
    var failedUdpBlocked: Int? = null,
) {
    /**
     * Clamps every counter to `0..MAX_COUNT`, ensures `opened + failed* <= attempts`, and omits
     * zero failure buckets so the wire JSON stays strictly compliant with the report schema.
     */
    fun normalized(): P2pDayStats {
        val clampedAttempts = attempts.coerceIn(0, MAX_COUNT)
        var remaining = clampedAttempts
        fun take(raw: Int?): Int {
            val value = (raw ?: 0).coerceIn(0, MAX_COUNT)
            val taken = minOf(value, remaining)
            remaining -= taken
            return taken
        }
        val clampedOpened = take(opened)
        val clampedTimeout = take(failedTimeout)
        val clampedSymmetric = take(failedSymmetricNat)
        val clampedUdpBlocked = take(failedUdpBlocked)
        return P2pDayStats(
            attempts = clampedAttempts,
            opened = clampedOpened,
            failedTimeout = clampedTimeout.takeIf { it > 0 },
            failedSymmetricNat = clampedSymmetric.takeIf { it > 0 },
            failedUdpBlocked = clampedUdpBlocked.takeIf { it > 0 },
        )
    }

    fun toJson(): JsonObject {
        val norm = normalized()
        val map = LinkedHashMap<String, JsonElement>(5)
        map["attempts"] = JsonPrimitive(norm.attempts)
        map["opened"] = JsonPrimitive(norm.opened)
        norm.failedTimeout?.let { map["failedTimeout"] = JsonPrimitive(it) }
        norm.failedSymmetricNat?.let { map["failedSymmetricNat"] = JsonPrimitive(it) }
        norm.failedUdpBlocked?.let { map["failedUdpBlocked"] = JsonPrimitive(it) }
        return JsonObject(map)
    }

    companion object {
        const val MAX_COUNT: Int = 1_000_000
    }
}

/**
 * 每日中继往返延迟与连接成功率统计（对照 iOS `Remote/RelayStats.swift` 与主机端 `relay-report.ts`）。
 * 按本地自然日累计各区域 RTT 样本、成功次数与失败次数，次日生成一份匿名汇总报告发往主中继 `POST /v1/reports`。
 */
@Serializable
data class RelayStats(
    var current: Day? = null,
    var pending: Day? = null,
    var sentOn: String? = null,
) {
    @Serializable
    data class Region(
        val rtts: MutableList<Int> = mutableListOf(),
        var connects: Int = 0,
        var failures: Int = 0,
    )

    @Serializable
    data class Day(
        val day: String,
        val regions: MutableMap<String, Region> = LinkedHashMap(),
        var p2p: P2pDayStats = P2pDayStats(),
    )

    /** 记录某区域的一次往返耗时（毫秒）。 */
    fun sample(id: String, rtt: Int, atMs: Long, zone: ZoneId = ZoneId.systemDefault()) {
        update(id, atMs, zone) { region ->
            region.rtts.add(rtt)
            if (region.rtts.size > MAX_SAMPLES) {
                region.rtts.removeAt(0)
            }
        }
    }

    /** 记录通过某区域的一次连接尝试结果。 */
    fun connected(id: String, ok: Boolean, atMs: Long, zone: ZoneId = ZoneId.systemDefault()) {
        update(id, atMs, zone) { region ->
            if (ok) region.connects += 1 else region.failures += 1
        }
    }

    /** Records an anonymous WebRTC P2P punch attempt outcome for the current local day. */
    fun punched(
        opened: Boolean,
        reason: P2pFailureReason? = null,
        atMs: Long,
        zone: ZoneId = ZoneId.systemDefault(),
    ) {
        roll(atMs, zone)
        val day = current ?: Day(day = localDay(atMs, zone)).also { current = it }
        if (day.p2p.attempts >= P2pDayStats.MAX_COUNT) return
        day.p2p.attempts += 1
        if (opened) {
            day.p2p.opened += 1
        } else {
            when (reason) {
                P2pFailureReason.TIMEOUT -> day.p2p.failedTimeout = (day.p2p.failedTimeout ?: 0) + 1
                P2pFailureReason.SYMMETRIC_NAT -> day.p2p.failedSymmetricNat = (day.p2p.failedSymmetricNat ?: 0) + 1
                P2pFailureReason.UDP_BLOCKED -> day.p2p.failedUdpBlocked = (day.p2p.failedUdpBlocked ?: 0) + 1
                // Without STUN servers nothing measured the network, so only the attempt counts.
                P2pFailureReason.NO_STUN,
                P2pFailureReason.ICE_FAILED,
                P2pFailureReason.RATE_LIMITED,
                P2pFailureReason.UNSUPPORTED,
                P2pFailureReason.CLOSED,
                null,
                -> Unit
            }
        }
        day.p2p = day.p2p.normalized()
    }

    /** 若昨日存在待上报数据且今日尚未上报，返回待提交的 JSON 报文，否则返回 null。 */
    fun due(
        atMs: Long,
        app: String = "android",
        zone: ZoneId = ZoneId.systemDefault(),
    ): JsonObject? {
        roll(atMs, zone)
        val pendingDay = pending ?: return null
        if (sentOn == localDay(atMs, zone)) return null
        val regionsList = ArrayList<JsonElement>(pendingDay.regions.size)
        for ((id, region) in pendingDay.regions.entries.sortedBy { it.key }) {
            val pct = RelayRegions.percentiles(region.rtts)
            regionsList.add(
                jsonObjNullable(
                    "id" to id,
                    "rttMedian" to pct?.first,
                    "rttP90" to pct?.second,
                    "connects" to region.connects,
                    "failures" to region.failures,
                ),
            )
        }
        val p2p = pendingDay.p2p.normalized()
        if (regionsList.isEmpty() && p2p.attempts <= 0) return null
        return jsonObj(
            "v" to 1,
            "day" to pendingDay.day,
            "app" to app,
            "regions" to JsonArray(regionsList),
            "p2p" to p2p.toJson(),
        )
    }

    /** 标记某日报告已上报（或服务端明确拒绝无需重试），当日不再重复发送。 */
    fun sent(day: String, atMs: Long, zone: ZoneId = ZoneId.systemDefault()) {
        if (pending?.day == day) pending = null
        sentOn = localDay(atMs, zone)
    }

    private fun update(id: String, atMs: Long, zone: ZoneId, change: (Region) -> Unit) {
        if (!RelayRegions.isRegionId(id)) return
        roll(atMs, zone)
        val day = current ?: Day(day = localDay(atMs, zone)).also { current = it }
        if (id !in day.regions && day.regions.size >= MAX_REGIONS) return
        val region = day.regions.getOrPut(id) { Region() }
        change(region)
    }

    private fun roll(atMs: Long, zone: ZoneId) {
        val today = localDay(atMs, zone)
        val yesterday = dayBefore(atMs, zone)
        if (pending != null && pending?.day != yesterday) {
            pending = null
        }
        val cur = current ?: return
        if (cur.day == today) return
        pending = if (cur.day == yesterday) cur else null
        current = null
    }

    companion object {
        const val MAX_SAMPLES: Int = 500
        const val MAX_REGIONS: Int = 48
        private val DAY_FORMATTER: DateTimeFormatter = DateTimeFormatter.ISO_LOCAL_DATE

        fun localDay(epochMs: Long, zone: ZoneId = ZoneId.systemDefault()): String =
            Instant.ofEpochMilli(epochMs).atZone(zone).toLocalDate().format(DAY_FORMATTER)

        fun dayBefore(epochMs: Long, zone: ZoneId = ZoneId.systemDefault()): String =
            Instant.ofEpochMilli(epochMs).atZone(zone).toLocalDate().minusDays(1).format(DAY_FORMATTER)
    }
}

/** Cloud relay tier classification for a non-self-hosted Kettu relay origin. */
enum class CloudRelayTier {
    /** Paid Official Relay tier (Pro; permitted for Remote Desktop). */
    OFFICIAL,

    /** Free Community Sponsored Pool tier (blocked for Remote Desktop). */
    COMMUNITY,

    /** Primary fallback main relay (blocked for Remote Desktop). */
    MAIN,
}

/** Resolved effective relay routing policy combining host policy and per-host client override. */
data class EffectiveRelayPolicy(
    val mode: RelayRoutingMode,
    val order: List<String>,
    val hasHostPolicy: Boolean,
)

/** A saved pick can outlive the company's permission to use that relay. */
internal fun HostRelayPreference.allowedPick(allowsOwnRelay: (String) -> Boolean): HostRelayPreference =
    if (this is HostRelayPreference.PreferOwn && !allowsOwnRelay(Relay.origin(origin) ?: origin)) {
        HostRelayPreference.FOLLOW
    } else this

/** Relay candidates and routing mode selected for dialing an independent Data Lane. */
data class DataLaneRelaySelection(
    val endpoints: List<RelayEndpoint>,
    val mode: RelayRoutingMode,
    val excludedBlockedRelay: Boolean,
)

/**
 * 中继区域调度与测速服务（对照 iOS `Remote/RelayRegionService.swift`）：
 * - 每 10 分钟凭 ETag 刷新主中继签名区域列表，并在节点失败时立即刷新（防抖 30s）；
 * - 前台每 4 小时并发（最多 4 路）对各区域执行两次热连接 `GET /v1/ping` 测速；
 * - 汇总主机上报的 `relay.regions` 与本机测速结果，按全路径 RTT 排序并生成 `relay.prefer`；
 * - 管理短期中继令牌（到期前 10 分钟提前续签），并在无中继令牌时限制访问令牌仅发给主中继；
 * - 每日向主中继上报一次昨日匿名测速与连通统计。
 */
class RelayRegionService(
    val main: String = Relay.MAIN,
    private val keys: Map<String, String> = RelayRegions.KEYS,
    private val file: File? = null,
    private val accessToken: suspend (refused: String?) -> String?,
    private val exchangeRelayToken: suspend () -> RelayToken,
    private val fetcher: AccountHttpFetcher = defaultFetcher,
    private val pinger: (suspend (RelayEndpoint) -> Int?)? = null,
    private val timing: Timing = Timing(),
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val zone: ZoneId = ZoneId.systemDefault(),
    initialPreference: RelayPreference = RelayPreference.Automatic,
    initialOfficialOnly: Boolean = false,
    private val proRelay: Boolean = YuyuBrand.PRO_RELAY,
    private val rdAccount: () -> String? = { null },
    private val accountSession: () -> Long = { 0L },
    private val allowActivation: () -> Boolean = { true },
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
    internal val rdConsent: RdNodeConsent? = null,
    val allowsOwnRelay: (String) -> Boolean = { true },
    readRelayRest: () -> String? = { null },
    private val writeRelayRest: ((String) -> Unit)? = null,
    private val relayAccount: YuyuAccount? = null,
    private val elapsedMs: () -> Long = nowMs,
    private val exchangeRdToken: (suspend () -> RelayToken)? = null,
    private val bootId: () -> Int? = { null },
) {
    /** 服务调度与过期时间参数配置（毫秒）。 */
    data class Timing(
        /** 定期检查主中继能力与签名区域列表间隔（10 分钟）。 */
        val checkMs: Long = 10 * 60_000L,
        /** 节点失败后触发重新拉取列表的最小防抖间隔（30 秒）。 */
        val retryGapMs: Long = 30_000L,
        /** 区域 RTT 重测间隔（4 小时）。 */
        val measureEveryMs: Long = 4 * 60 * 60_000L,
        /** 测速失败后的最短重试间隔（5 分钟），避免短暂网络抖动导致节点长时间不重测。 */
        val retryMeasureMs: Long = 5 * 60_000L,
        /** 收到节点 `drain` 后降级排到最后的时长（2 分钟）。 */
        val drainedMs: Long = 2 * 60_000L,
        /** 中继令牌提前续签窗口（10 分钟）。 */
        val renewMs: Long = 10 * 60_000L,
        /** 启动后首次尝试发送昨日统计报告的延迟（60 秒）。 */
        val firstReportMs: Long = 60_000L,
    )

    /** Snapshot rendered by UI screens: official regions, known forwarded regions, own relays, RTTs, and preference. */
    data class Snapshot(
        val regions: List<ListedRegion> = emptyList(),
        val roundTrips: Map<String, Int> = emptyMap(),
        val ownRoundTrips: Map<String, Int> = emptyMap(),
        val names: Map<String, String> = emptyMap(),
        /** Localized names by origin for all known regions. */
        val localizedNames: Map<String, Map<String, String>> = emptyMap(),
        val serial: Int? = null,
        /** All verified regions known from both the device list and host-forwarded signed lists. */
        val knownRegions: List<ListedRegion> = emptyList(),
        val preference: RelayPreference = RelayPreference.Automatic,
        /** All current grants in viewer preference order. Never populated by disk or peers. */
        val rdRegionIds: List<String> = emptyList(),
    ) {
        val rdRegionId: String? get() = rdRegionIds.firstOrNull()

        /** Looks up a known region by origin, normalizing scheme, casing, default ports, and trailing slashes. */
        fun findRegionByOrigin(origin: String): ListedRegion? {
            val trimmed = origin.trim()
            if (trimmed.isEmpty()) return null
            val target = RelayRegions.normalizeOrigin(trimmed) ?: trimmed
            regions.firstOrNull { sameOrigin(it.origin, target) }?.let { return it }
            return knownRegions.firstOrNull { sameOrigin(it.origin, target) }
        }

        /** Looks up a known region by region ID (exact match first, then case-insensitive). */
        fun findRegionById(id: String): ListedRegion? {
            val trimmed = id.trim()
            if (trimmed.isEmpty()) return null
            regions.firstOrNull { it.id == trimmed }?.let { return it }
            knownRegions.firstOrNull { it.id == trimmed }?.let { return it }
            regions.firstOrNull { it.id.equals(trimmed, ignoreCase = true) }?.let { return it }
            return knownRegions.firstOrNull { it.id.equals(trimmed, ignoreCase = true) }
        }

        /** Looks up a known region by its default (fallback) display name. */
        fun findRegionByDefaultName(name: String): ListedRegion? {
            val trimmed = name.trim()
            if (trimmed.isEmpty()) return null
            regions.firstOrNull { it.name.equals(trimmed, ignoreCase = true) }?.let { return it }
            return knownRegions.firstOrNull { it.name.equals(trimmed, ignoreCase = true) }
        }

        /** Returns the measured round-trip latency in ms for the given relay origin, if available. */
        fun roundTripFor(origin: String): Int? {
            roundTrips[origin]?.let { return it }
            val target = RelayRegions.normalizeOrigin(origin) ?: return null
            roundTrips[target]?.let { return it }
            return roundTrips.entries.firstOrNull { sameOrigin(it.key, target) }?.value
        }

        /** Returns the measured round-trip latency in ms for an owner-hosted relay origin, if available. */
        fun ownRoundTripFor(origin: String): Int? {
            ownRoundTrips[origin]?.let { return it }
            val target = RelayRegions.normalizeOrigin(origin) ?: return null
            ownRoundTrips[target]?.let { return it }
            return ownRoundTrips.entries.firstOrNull { sameOrigin(it.key, target) }?.value
        }

        /** Returns whether the given origin matches any verified region in this snapshot. */
        fun isKnownOrigin(origin: String): Boolean {
            if (findRegionByOrigin(origin) != null) return true
            val target = RelayRegions.normalizeOrigin(origin) ?: origin.trim()
            return names.keys.any { sameOrigin(it, target) } ||
                localizedNames.keys.any { sameOrigin(it, target) }
        }

        /** Resolves the localized display name for a relay origin from this snapshot, or null if unknown. */
        fun localizedNameFor(origin: String, languageTag: String): String? {
            findRegionByOrigin(origin)?.let { return it.localizedName(languageTag) }
            val trimmed = origin.trim()
            if (trimmed.isEmpty()) return null
            val target = RelayRegions.normalizeOrigin(trimmed) ?: trimmed
            val fallback = names[trimmed]
                ?: names[target]
                ?: names.entries.firstOrNull { sameOrigin(it.key, target) }?.value
            val localized = localizedNames[trimmed]
                ?: localizedNames[target]
                ?: localizedNames.entries.firstOrNull { sameOrigin(it.key, target) }?.value
                ?: emptyMap()
            if (fallback != null) {
                return RelayRegions.localizedName(fallback = fallback, names = localized, languageTag = languageTag)
            }
            if (localized.isNotEmpty()) {
                val resolved = RelayRegions.localizedName(fallback = "", names = localized, languageTag = languageTag)
                if (resolved.isNotEmpty()) return resolved
            }
            return null
        }

        /** Resolves the localized display name for a region ID from this snapshot, or null if unknown. */
        fun localizedNameById(id: String, languageTag: String): String? =
            findRegionById(id)?.localizedName(languageTag)

        private fun sameOrigin(candidate: String, normalizedTarget: String): Boolean {
            if (candidate == normalizedTarget) return true
            val normalizedCandidate = RelayRegions.normalizeOrigin(candidate) ?: candidate.trim()
            return normalizedCandidate == normalizedTarget
        }
    }

    @Serializable
    private data class Saved(
        var version: Int = 1,
        var signed: SignedRegionList? = null,
        var etag: String? = null,
        var serial: Int = -1,
        var forwarded: List<SignedRegionList> = emptyList(),
        var stats: RelayStats = RelayStats(),
        /** The sponsors' list and the newest serial seen of one, apart from the official list's. */
        var sponsors: SignedRegionList? = null,
        var sponsorSerial: Int = -1,
    )

    private data class TimedSample(val rtt: Int?, val atMs: Long)
    private data class VerifiedForward(val list: RegionList, val stateChanged: Boolean)
    private data class HostOwnLiveState(
        val owns: List<RelayOwnEntry>,
        val groups: List<RelayGroup>? = null,
        val policy: RelayPolicy? = null,
    )

    private val mutex = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val _changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    private var saved: Saved = Saved()
    private var list: RegionList? = null
    // The nodes other people share, null before a list of them verified.
    private var sponsorList: RegionList? = null
    @Volatile
    private var officialOnly: Boolean = initialOfficialOnly
    private var nodeTokensAskedAtMs: Long? = null
    private var renewAfterMs = 0L
    private var renewalBackoffMs = 0L
    private var serverRenewAfterMs = 0L
    private var features: Set<String>? = null
    private var featuresAtMs: Long? = null
    private var grant: RelayGrant? = null
    private val relay: RelayToken? get() = grant?.credentials
    private var restored = false
    private var needsRestore = false
    private var restoring: CompletableDeferred<Unit>? = null
    private var lastRestoreMs: Long? = null
    private var grantRevision = 0L
    private var rdCredential: RelayToken? = null
    private var accessFingerprint: String? = null
    private var activeOwner: YuyuAccount.ReportOwner? = null
    private val refusedGrants = mutableMapOf<String, Long>()
    @Volatile private var activeSession: Long = 0L
    private var activeAccount: String? = null
    private val rdRefreshMutex = Mutex()

    /** Never serialized or populated from a mirror, a peer, or a previous login. */
    private class RdLogin(val account: String, val session: Long, val family: String) {
        var regions: List<ListedRegion> = emptyList()
        var etag: String? = null
        val refreshes = mutableMapOf<String, Long>()
    }

    private class RdLive(val login: RdLogin, val grants: Map<String, RdRelayGrant>, val mainExpiresAt: Long)
    private var rdLogin: RdLogin? = null
    @Volatile private var rdLive: RdLive? = null
    // Tracks recently issued relay tokens so concurrent rejections of an already-cleared relay
    // token do not treat it as an account access token and trigger unnecessary OAuth refreshes.
    private val recentRelayTokens = ArrayDeque<String>()
    private var lastReadMs: Long? = null
    private val times = HashMap<String, TimedSample>()
    private val measuring = HashSet<String>()
    // Memory only. The snapshot and daily statistics keep the first pass as before.
    private val waits = HashMap<String, RoundTrips>()
    private val waitsDue = HashMap<String, Long>()
    private var waitGeneration = 0L
    private val waitSlots = Semaphore(4)
    /** Only the first measurement is safe until the app knows the default network. */
    @Volatile
    var cellularOnly: Boolean? = null
        set(value) {
            if (field == value) return
            field = value
            if (value == false) scope.launch {
                val regions = mutex.withLock {
                    list?.regions.orEmpty() + usableSponsorsLocked() +
                        hosts.values.flatten().map { it.region } + sponsorHosts.values.flatten().map { it.region }
                }
                measureWaits(regions)
            }
        }
    private var ownRelays = HashMap<String, OwnRelayEndpoint>()
    private val ownTimes = HashMap<String, TimedSample>()
    private val measuringOwn = HashSet<String>()
    private val hosts = HashMap<String, List<HostLegRegion>>()
    // Each host's sponsor nodes with its leg, by the host's id.
    private val sponsorHosts = HashMap<String, List<HostLegRegion>>()
    private val sponsorOrigins = ConcurrentHashMap.newKeySet<String>()
    // Discovered origins queued when seedHostRegions() runs before the signed region list arrives.
    private val pendingSeededOrigins = HashMap<String, LinkedHashSet<String>>()
    private val hostOwnState = HashMap<String, HostOwnLiveState>()
    private val drainedUntilMs = HashMap<String, Long>()
    // Per-origin recent connection failure timestamps retained up to 15 minutes.
    private val regionFailures = HashMap<String, MutableList<Long>>()
    // Per-origin 15-minute repeated-failure cooldown deadlines (>= 2 failures within 10 minutes).
    private val regionRepeatedCooldownUntil = HashMap<String, Long>()
    private var history = RelayHistory.empty
    private var historyWritable = false
    private var retryOnReturn = false
    private class Retry(val endpoint: RelayEndpoint, val until: Long) {
        var job: Job? = null
    }
    private val retries = mutableMapOf<String, Retry>()
    // Verified official regions keyed by normalized origin alongside the highest accepted list serial.
    private val knownByOrigin = LinkedHashMap<String, Pair<Int, ListedRegion>>()
    // Verified host-forwarded region lists kept newest-serial-first so STUN endpoints survive when main hasn't loaded yet.
    private val verifiedForwardedLists = ArrayList<RegionList>()
    // Thread-safe mirror of verified official regional origins for synchronous checks (e.g. onKettuRelay).
    private val knownOfficialOrigins = ConcurrentHashMap.newKeySet<String>()
    // Thread-safe mirror of verified region cloud groups (`official` vs `community`) for synchronous routing checks.
    private val knownRegionGroups = ConcurrentHashMap<String, RelayGroup>()
    // Thread-safe mirror of per-host live own-relay state for synchronous routing/failback checks.
    private val hostOwnSnapshot = ConcurrentHashMap<String, HostOwnLiveState>()
    // Lock-free wake mirrors used by RemoteChannel.regionWatchJob to detect positive readiness transitions.
    @Volatile
    private var latestActive: Boolean = false
    @Volatile
    private var latestListSerial: Int? = null
    @Volatile
    private var latestGrant: RelayGrant? = null
    private val hostRegionVersions = ConcurrentHashMap<String, Int>()
    @Volatile
    private var preference: RelayPreference = initialPreference
    private var active: Boolean = false
    @Volatile
    private var activeGeneration: Long = 0L
    private var foreground: Boolean = false
    private var tickerJob: Job? = null
    private var readingJob: Deferred<Boolean>? = null
    private var featuresJob: Job? = null
    // A validated restore can release dials. Other callers still need the exchange itself.
    private class RelayExchange(val generation: Long) {
        // A refusal can retire the credentials while the request still owes us a Retry-After.
        var discardCredentials = false
        // Dials recheck the live grant under the lock. Only a one-shot legacy reply travels here.
        val dialReady = CompletableDeferred<RelayToken?>()
        val result = CompletableDeferred<RelayToken?>()
    }
    private var relayTokenJob: RelayExchange? = null

    /** Lightweight readiness snapshot observed by offline channels to wake from backoff without wake storms. */
    internal data class WakeState(
        val active: Boolean,
        val listSerial: Int?,
        val hasValidRelayToken: Boolean,
        val hostRegionsVersion: Int,
    )

    internal fun wakeStateNow(hostId: String): WakeState = WakeState(
        active = latestActive,
        listSerial = latestListSerial,
        hasValidRelayToken = latestActive && latestGrant?.let { batch ->
            val now = batch.checkedTime(nowMs(), elapsedMs(), bootId())
            batch.credentials.deadlineMs > now || batch.credentials.nodeTokens.values.any { (it.validUntilMs ?: 0L) > now }
        } == true,
        hostRegionsVersion = hostRegionVersions[hostId] ?: 0,
    )

    private fun syncWakeMirrorsLocked() {
        latestActive = active
        latestListSerial = list?.serial ?: verifiedForwardedLists.firstOrNull()?.serial
        latestGrant = grant
    }

    private fun bumpHostRegionVersionLocked(hostId: String) {
        hostRegionVersions[hostId] = (hostRegionVersions[hostId] ?: 0) + 1
    }

    init {
        try {
            RelayHistory.restore(readRelayRest(), nowMs())?.let {
                history = it
                historyWritable = true
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Keep unreadable preferences intact.
        }
        if (file != null && file.exists()) {
            try {
                val kept = YuyuJson.decodeFromString(Saved.serializer(), file.readText(Charsets.UTF_8))
                saved = kept
                var dirty = false

                // Re-verify persisted forwarded lists so cold starts retain cross-region official bare-IP nodes.
                val verifiedForwarded = ArrayList<Pair<SignedRegionList, RegionList>>()
                val seenForwarded = HashSet<String>()
                for (entry in kept.forwarded) {
                    if (!seenForwarded.add(entry.payload)) {
                        dirty = true
                        continue
                    }
                    val verified = RelayRegions.verify(entry, main, keys)
                    if (verified != null) {
                        verifiedForwarded.add(entry to verified)
                    } else {
                        dirty = true
                    }
                }
                if (verifiedForwarded.size > MAX_FORWARDED_LISTS) {
                    dirty = true
                }
                val boundedForwarded = verifiedForwarded.take(MAX_FORWARDED_LISTS)
                if (dirty) {
                    saved.forwarded = boundedForwarded.map { it.first }
                }

                // Re-verify the local signed list. When a higher-serial forwarded list previously
                // advanced `saved.serial` ahead of `saved.signed`, keep the verified local list as
                // fallback and clear `etag` to force a refresh instead of discarding cached regions.
                val signed = kept.signed
                val verifiedLocal = signed?.let { RelayRegions.verify(it, main, keys) }
                if (verifiedLocal != null) {
                    list = verifiedLocal
                    if (verifiedLocal.serial < kept.serial && saved.etag != null) {
                        saved.etag = null
                        dirty = true
                    }
                    for (r in verifiedLocal.regions) {
                        rememberKnownRegionLocked(r, verifiedLocal.serial)
                    }
                } else if (signed != null) {
                    saved.signed = null
                    saved.etag = null
                    dirty = true
                }

                // Merge forwarded lists using latest-serial-wins semantics so stale lists never downgrade newer entries.
                for ((_, verified) in boundedForwarded) {
                    verifiedForwardedLists.add(verified)
                    for (r in verified.regions) {
                        rememberKnownRegionLocked(r, verified.serial)
                    }
                }
                verifiedForwardedLists.sortByDescending { it.serial }

                val verifiedSponsors = kept.sponsors?.takeIf { YuyuBrand.SPONSOR_NODES }
                    ?.let { RelayRegions.verify(it, main, keys, sponsors = true) }
                    ?.takeIf { it.serial >= kept.sponsorSerial }
                if (verifiedSponsors != null) {
                    sponsorList = verifiedSponsors.withoutProRouting()
                    if (sponsorList !== verifiedSponsors) saved.etag = null
                    for (r in verifiedSponsors.regions) rememberKnownRegionLocked(r, verifiedSponsors.serial)
                } else {
                    saved.sponsors = null
                }

                if (dirty) {
                    saveLocked()
                }
                syncWakeMirrorsLocked()
            } catch (_: Exception) {
                saved = Saved()
            }
        }
    }

    /** 订阅列表、RTT、主机区域或中继令牌状态变更通知。 */
    fun changes(): Flow<Unit> = _changes.asSharedFlow()

    /** 开启或关闭中继服务（登录且未开启纯本地模式时为 true；关闭时立即清除中继令牌并停止轮询）。 */
    suspend fun setActive(active: Boolean, keepRelay: Boolean = false) {
        val effective = active && allowActivation()
        mutex.withLock {
            val session = accountSession()
            val account = rdAccount()
            val owner = relayAccount?.reportOwners?.value
            val switched = session != activeSession || account != activeAccount || owner !== activeOwner
            if (this.active == effective && !switched) {
                restoreLaterLocked()
                return
            }
            if (this.active && !effective && !switched && !keepRelay && owner != null && account != null) {
                relayAccount?.keepRelay(owner, account, null, nowMs(), elapsedMs())
            }
            activeOwner = owner
            if (switched && (activeAccount != null || session != 0L)) rdConsent?.clear()
            activeSession = session
            activeAccount = account
            this.active = effective
            activeGeneration += 1L
            needsRestore = effective
            restoring?.complete(Unit)
            restoring = null
            lastRestoreMs = null
            restored = false
            cancelRetriesLocked()
            if (!effective || switched) {
                clearWaitsLocked()
                grant = null
                relayTokenJob = null
                rdCredential = null
                accessFingerprint = null
                recentRelayTokens.clear()
                refusedGrants.clear()
                nodeTokensAskedAtMs = null
                renewAfterMs = 0L
                renewalBackoffMs = 0L
                if (switched) serverRenewAfterMs = 0L
                val previous = sponsorList
                sponsorList = previous?.withoutProRouting()
                if (switched || previous !== sponsorList) saved.etag = null
                syncRdLocked()
            }
            restoreLaterLocked()
            syncWakeMirrorsLocked()
            rescheduleLocked()
        }
        emitChanged()
    }

    /** First use never waits for a locked key. Retry a missed read or a failed write on a later dial. */
    private fun restoreLaterLocked() {
        val login = relayAccount ?: return
        val owner = activeOwner ?: return
        val account = activeAccount ?: return
        if (restoring != null || !currentLoginLocked() || features?.contains(Relay.RELAY_TOKENS_FEATURE) == false) return
        if ((!needsRestore || grant != null) && !login.needsRelayRetry) return
        val now = elapsedMs()
        if (lastRestoreMs?.let { now - it in 0L until 5_000L } == true) return
        val readFinished = CompletableDeferred<Unit>()
        restoring = readFinished
        lastRestoreMs = now
        val generation = activeGeneration
        val revision = grantRevision
        scope.launch {
            // Repair can erase the marker before this coroutine gets the region lock again.
            val refused = login.refusedRelays(owner, account)
            if (!refused.isNullOrEmpty()) mutex.withLock {
                if (generation != activeGeneration) return@launch
                if (currentLoginLocked()) rememberRefusalsLocked(refused)
            }
            val read = login.restoreRelay(owner, account, nowMs(), elapsedMs(), bootId())
            mutex.withLock {
                if (generation != activeGeneration) return@launch
                restoring = null
                // The waiting lookup rechecks the login and the installed grant under this lock.
                readFinished.complete(Unit)
                if (read == null || !currentLoginLocked()) return@launch
                needsRestore = false
                if (features?.contains(Relay.RELAY_TOKENS_FEATURE) == false || grant != null || revision != grantRevision) return@launch
                rememberRefusalsLocked(read.refused)
                val kept = read.grant?.without(refusedGrants.keys) ?: return@launch
                val elapsed = elapsedMs()
                val boot = bootId()
                val rebooted = kept.rebooted(elapsed, boot)
                grant = if (rebooted) {
                    // Fix the new origin once, even if BOOT_COUNT is unavailable and uptime later catches up.
                    val wall = nowMs()
                    val server = kept.checkedTime(wall, elapsed, boot)
                    RelayGrant(kept.credentials.copy(serverTimeMs = server), wall, elapsed, boot)
                } else kept
                restored = true
                if (kept.credentials.token.isNotEmpty()) rememberMainLocked(kept.credentials.token)
                if (rebooted) {
                    saveGrantLocked()
                    renewInBackgroundLocked(force = true)
                }
                relayTokenJob?.takeIf { it.generation == generation }?.let { exchange ->
                    if (readyForDialLocked() != null || independentNodesLocked()) exchange.dialReady.complete(null)
                }
                syncRdLocked()
                syncWakeMirrorsLocked()
            }
            emitChanged()
        }
    }

    /** Transitions foreground/background mode; triggers due measurements in the foreground. */
    suspend fun setForeground(foreground: Boolean) {
        val ownToMeasure = mutex.withLock {
            if (this.foreground == foreground) return
            this.foreground = foreground
            rescheduleLocked()
            if (foreground) ownRelays.values.toList() else emptyList()
        }
        if (ownToMeasure.isNotEmpty()) {
            scope.launch { measureOwn(ownToMeasure) }
        }
    }

    /** Updates the user's preferred relay selection across official regions and own relays. */
    suspend fun setPreference(next: RelayPreference) {
        val changed = mutex.withLock {
            if (preference == next) false else {
                preference = next
                true
            }
        }
        if (changed) emitChanged()
    }

    /** Whether only the project's own nodes may be used; sponsor nodes in use are left at once. */
    suspend fun setOfficialOnly(next: Boolean) {
        val sponsors = mutex.withLock {
            if (officialOnly == next) return
            officialOnly = next
            scheduleRetriesLocked()
            syncRdLocked()
            usableSponsorsLocked()
        }
        emitChanged()
        if (sponsors.isNotEmpty()) scope.launch { measure(sponsors) }
        if (!next && mutex.withLock { foreground && rdEnabledLocked() }) scope.launch {
            readList()
            prepareDesktopCatalog()
        }
    }

    private val sponsorsOn: Boolean
        get() = YuyuBrand.SPONSOR_NODES && !officialOnly

    internal fun allowsRdRelay(hostId: String, hostRelay: HostRelay): Boolean {
        if (!latestActive || !sponsorsOn) return false
        val groups = hostOwnSnapshot[hostId]?.groups ?: hostRelay.groups
        return if (groups != null) RelayGroup.COMMUNITY in groups else !hostRelay.isOwn(main, ::isOfficialOrigin)
    }

    internal val desktopLogin: Long get() = accountSession()

    internal fun rdAccountCurrent(account: String): Boolean =
        latestActive && account.isNotEmpty() && rdAccount() == account && activeSession == accountSession()

    /** Active sockets may survive a token rotation only while their original authorization survives. */
    internal fun isRdGrantCurrent(grant: RdRelayGrant): Boolean {
        val live = rdLive ?: return false
        val current = live.grants[grant.id] ?: return false
        val now = nowMs()
        return sponsorsOn && rdAccountCurrent(live.login.account) && live.login.session == accountSession() &&
            live.mainExpiresAt > now && grant.expiresAtMs > now && current.expiresAtMs > now &&
            grant.sameRoute(current)
    }

    private fun rdEnabledLocked(): Boolean =
        currentLoginLocked() && sponsorsOn && activeAccount != null &&
            features?.contains(Relay.RELAY_TOKENS_FEATURE) != false && features?.contains(Relay.REGIONS_FEATURE) != false

    // An rd=1 exchange has a shorter lifetime even for its main token. Keep it out of the ordinary vault.
    private fun desktopTokenLocked(): RelayToken? =
        if (exchangeRdToken != null) rdCredential else mainGrantLocked()?.takeUnless { restored }

    /** Called under rdRefreshMutex. The regular relay must never wait for a desktop exchange. */
    private suspend fun refreshDesktopToken(gen: Long): RelayToken? {
        val exchange = exchangeRdToken ?: return renewRelayToken(force = true)
        val fresh = try {
            exchange()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return null
        }
        return mutex.withLock {
            if (activeGeneration != gen || !rdEnabledLocked() || fresh.expiresAtMs <= nowMs()) return null
            rdCredential = fresh
            syncRdLocked()
            fresh
        }
    }

    /** Make eligible routes visible in settings before any viewer starts. */
    private suspend fun prepareDesktopCatalog() {
        if (exchangeRdToken == null) return
        rdRefreshMutex.withLock {
            val gen = mutex.withLock {
                if (!rdEnabledLocked() || usableSponsorsLocked().none { it.rd != null }) return
                if ((rdCredential?.expiresAtMs ?: 0L) > nowMs() + timing.renewMs) return
                activeGeneration
            }
            if (refreshDesktopToken(gen) != null && mutex.withLock { rdLogin?.regions.isNullOrEmpty() }) readList()
        }
    }

    /** Rotate the login before accepting responses. Recompute on every token or policy change. */
    private fun syncRdLocked() {
        if (activeAccount == null && rdLogin == null) return
        val held = desktopTokenLocked()
        val now = nowMs()
        val account = activeAccount?.takeIf { rdEnabledLocked() }
        val family = account?.let { held?.rdFamily(it, now) }
        val old = rdLogin
        val login = when {
            account == null || family == null -> null
            old?.account == account && old.session == activeSession && old.family == family -> old
            else -> RdLogin(account, activeSession, family)
        }
        if (old !== login) {
            rdLogin = login
            saved.etag = null
        }
        val previous = rdLive
        var next: RdLive? = null
        if (login != null && held != null && login.regions.isNotEmpty()) {
            val prior = previous?.takeIf { it.login === login && it.mainExpiresAt > now }
            val grants = buildMap {
                for (region in login.regions) {
                    val oldGrant = prior?.grants?.get(region.id)?.takeIf { it.expiresAtMs > now }
                    val grant = region.rdGrant(held, now, oldGrant) ?: continue
                    put(region.id, grant)
                }
            }
            if (grants.isNotEmpty()) next = RdLive(login, grants, held.expiresAtMs)
        }
        rdLive = next
        if (previous?.grants?.keys != next?.grants?.keys || next?.grants?.any { (id, grant) ->
                val before = previous?.grants?.get(id)
                before == null || grant.authorization !== before.authorization || grant.token != before.token
            } == true
        ) emitChanged()
    }

    private fun rankedRdRegionsLocked(): List<ListedRegion> {
        val live = rdLive ?: return emptyList()
        return live.login.regions.filter { region ->
            live.grants[region.id]?.let(::isRdGrantCurrent) == true
        }.rankedRdRegions { times[it]?.rtt }
    }

    /** A selection identifies a live route, never a credential or a remembered region. */
    fun desktopNode(id: String): RdNodeRef? =
        rdLive?.grants?.get(id)?.takeIf(::isRdGrantCurrent)?.let(::RdNodeRef)

    suspend fun confirmDesktopSwitch(
        target: RdNodeRef,
        languageTag: String,
        allowed: () -> Boolean,
        ask: suspend (String) -> Boolean,
    ): Boolean {
        val consent = rdConsent ?: return false
        val live = rdLive ?: return false
        val grant = live.grants[target.id] ?: return false
        fun valid() = target.authorization === grant.authorization && isRdGrantCurrent(grant) && allowed()
        if (!valid() || !ask(RelayRegions.localizedName(grant.name, grant.names, languageTag))) return false
        if (!valid()) return false
        consent.remember(live.login.account, grant, ::valid)
        return valid() && consent.approved(live.login.account, grant)
    }

    private fun preferredRdGrantLocked(last: RdNodeRef?): RdRelayGrant? {
        if (last != null) {
            rdLive?.grants?.get(last.id)?.takeIf { last.matches(it) && isRdGrantCurrent(it) }?.let { return it }
        }
        val ranked = rankedRdRegionsLocked()
        val id = (preference as? RelayPreference.Official)?.id
        val selected = ranked.firstOrNull { it.id == id } ?: ranked.firstOrNull() ?: return null
        return rdLive?.grants?.get(selected.id)
    }

    private fun clearRdViewLocked() {
        val login = rdLogin ?: return
        login.regions = emptyList()
        login.etag = null
        saved.etag = null
        syncRdLocked()
    }

    /** A newer forwarded view can revoke existing grants but can never add one or change its rank. */
    private fun narrowRdViewLocked(forwarded: RegionList) {
        val login = rdLogin ?: return
        login.etag = null
        login.regions = login.regions.filter { region ->
            val peer = forwarded.regionById(region.id) ?: return@filter false
            val marker = peer.rd ?: return@filter false
            peer.origin == region.origin && peer.pin == region.pin && region.rd?.copy(load = marker.load) == marker
        }
        syncRdLocked()
    }

    /** Consent and preparation bind an exact grant, even when another node becomes faster. */
    internal suspend fun rdGrant(prepared: RdRelayGrant? = null, last: RdNodeRef? = null): RdRelayGrant? =
        revalidateRd(prepared, last = last)

    internal suspend fun renewRdGrant(grant: RdRelayGrant, rejected: Boolean = false): RdRelayGrant? =
        revalidateRd(grant, renewal = true, rejected = rejected)

    private suspend fun revalidateRd(
        previous: RdRelayGrant?,
        renewal: Boolean = false,
        rejected: Boolean = false,
        last: RdNodeRef? = null,
    ): RdRelayGrant? = rdRefreshMutex.withLock {
        if (previous != null && !isRdGrantCurrent(previous)) return null
        val gen = mutex.withLock {
            if (!rdEnabledLocked()) return null
            activeGeneration
        }
        if (previous == null && mutex.withLock { (desktopTokenLocked()?.expiresAtMs ?: 0L) <= nowMs() }) {
            refreshDesktopToken(gen) ?: return null
        }
        val login = mutex.withLock {
            if (activeGeneration != gen) return null
            syncRdLocked()
            rdLogin ?: return null
        }
        if (!readList()) return null
        mutex.withLock {
            syncRdLocked()
            if (rdLogin !== login) return null
            if (previous == null) {
                preferredRdGrantLocked(last)?.let { return it }
            } else {
                if (!isRdGrantCurrent(previous)) return null
                val grant = rdLive?.grants?.get(previous.id) ?: return null
                if (!renewal || grant.token != previous.token) return grant
            }
            // A single exchange supplies every missing node token. Rate-limit rejections per node.
            val now = nowMs()
            login.refreshes.entries.removeAll { now - it.value >= NODE_TOKENS_GAP_MS }
            val ids = if (previous != null) listOf(previous.id) else login.regions.map { it.id }
            if (ids.all { it in login.refreshes }) return null
            for (id in ids) login.refreshes.putIfAbsent(id, now)
        }
        refreshDesktopToken(gen)
        if (mutex.withLock { rdLogin !== login }) return null
        if (!readList()) return null
        mutex.withLock {
            syncRdLocked()
            if (rdLogin !== login) return null
            if (previous == null) return preferredRdGrantLocked(last)
            val renewed = rdLive?.grants?.get(previous.id) ?: return null
            if (!isRdGrantCurrent(previous) || renewed.token == previous.token ||
                (!rejected && renewed.expiresAtMs <= previous.expiresAtMs)
            ) return null
            renewed
        }
    }

    private fun usableSponsorsLocked(): List<ListedRegion> =
        if (sponsorsOn) sponsorList?.regions.orEmpty().filter { it.state == ListedRegion.State.ACTIVE } else emptyList()

    /** Whether [origin] is a sponsor node this device may not use now. */
    fun isBarred(origin: String): Boolean = !sponsorsOn && (Relay.origin(origin) ?: origin) in sponsorOrigins

    // Host-forwarded catalogs can identify a node, but describe another account's plan.
    private fun proPoolLocked(region: ListedRegion): ProSponsorPool? {
        if (!region.isSponsor) return null
        val current = sponsorList ?: return null
        val local = current.regionById(region.id)
        if (local != null && local.origin == region.origin && local.pin == region.pin) return local.proPool
        return ProSponsorPool.SPONSOR.takeIf { current.regions.any { it.proPool != null } }
    }

    private fun RegionList.withoutProRouting(): RegionList =
        if (regions.none { it.proPool != null }) this else copy(regions = regions.map { it.copy(proPool = null) })

    /** The regions a host is signed in to, with its sponsor nodes while those are used. */
    private fun legsLocked(hostId: String): List<HostLegRegion>? {
        val regions = hosts[hostId] ?: return null
        return if (sponsorsOn) regions + sponsorHosts[hostId].orEmpty() else regions
    }

    /**
     * [endpoints] with what each gets: the main relay the caller's token, a listed node the one made
     * for it alone. A node without one is left out, and new tokens are asked for. While the main
     * relay takes no relay tokens, there are none for nodes either, and the caller's token is never
     * a sponsor node's to see.
     */
    suspend fun authorized(endpoints: List<RelayEndpoint>, comparing: String? = null): List<RelayEndpoint> =
        authorized(endpoints, forDial = false, comparing = comparing)

    /** A pending plan includes peers without grants. Only actual alternatives can keep a node at rest. */
    internal suspend fun availableAfterToken(
        endpoint: RelayEndpoint,
        candidates: List<RelayEndpoint>,
        comparing: String?,
    ): Boolean {
        if (mutex.withLock { (history.nodes[endpoint.origin]?.until ?: 0L) <= 0L }) return true
        return authorized(candidates, forDial = true, requestMissing = false, comparing = comparing)
            .any { it.origin == endpoint.origin && it.sendsToken }
    }

    /** Recheck the pin, entitlement and grant together after a lookup or renewal. */
    internal suspend fun authorizedForDial(endpoint: RelayEndpoint): RelayEndpoint? {
        if (!endpoint.sendsToken || isBarred(endpoint.origin)) return null
        if (endpoint.token != null && normalizedOrigin(endpoint.origin) == normalizedOrigin(main)) return null
        return authorized(listOf(endpoint), forDial = true).firstOrNull()
    }

    internal fun dialGeneration(): Long = activeGeneration

    /** Legacy dials selected a live grant before opening and let the relay decide after that. */
    internal suspend fun legacyMainForDial(token: String): RelayToken? = mutex.withLock {
        mainGrantLocked()?.takeIf { held ->
            held.token == token && held.validUntilMs == null && held.nodeTokens.values.none { it.validUntilMs != null }
        }
    }

    /** The main relay alone can fall back to access without waiting for a pending grant exchange. */
    suspend fun mainRelayFallback(): String? {
        return accessForDial(activeGeneration, refused = null, dial = null)
    }

    /** Renewing a grant does not end a sign-in or invalidate a socket already using it. */
    internal suspend fun dialCurrent(generation: Long?, sent: String? = null): Boolean = mutex.withLock {
        generation == activeGeneration && currentLoginLocked() &&
            (sent == null || fingerprint(sent) !in refusedGrants)
    }

    private suspend fun authorized(
        endpoints: List<RelayEndpoint>,
        forDial: Boolean,
        requestMissing: Boolean = true,
        comparing: String? = null,
    ): List<RelayEndpoint> {
        var missing = false
        val usable = mutex.withLock {
            val normalizedMain = Relay.origin(main) ?: main
            val held = relay?.takeIf { hasRelayTokenLocked() }
            val legacy = held == null && features?.let { Relay.RELAY_TOKENS_FEATURE !in it } == true
            val now = nowMs()
            val strict = forDial || history.nodes.values.any { it.until > 0L }
            val granted = endpoints.mapNotNull { endpoint ->
                if (!endpoint.sendsToken || normalizedOrigin(endpoint.origin) == normalizedMain) return@mapNotNull endpoint
                if (isBarred(endpoint.origin)) return@mapNotNull null
                if (legacy) return@mapNotNull endpoint.takeIf {
                    normalizedOrigin(it.origin) !in sponsorOrigins && (!strict ||
                        (it.pin == null && it.token == null && !it.isSponsor && Relay.isTrusted(it.origin, main) &&
                            (proRelay || cloudRelayTier(it.origin) != CloudRelayTier.OFFICIAL)))
                }
                val region = verifiedRegionLocked(endpoint.origin)
                if (strict) {
                    if (region == null || region.state != ListedRegion.State.ACTIVE || region.pin != endpoint.pin) return@mapNotNull null
                    // Older entries still identify cloud origins, even after a new list leaves them out.
                    val latest = if (region.isSponsor) saved.sponsorSerial else saved.serial
                    val serial = knownByOrigin[normalizedOrigin(endpoint.origin)]?.first ?: return@mapNotNull null
                    if (serial < latest) return@mapNotNull null
                    if (endpoint.group != null && endpoint.group != region.effectiveGroup) return@mapNotNull null
                    if (region.effectiveGroup == RelayGroup.OFFICIAL &&
                        (!proRelay || held?.relayGroups?.contains(RelayGroup.OFFICIAL) == false)
                    ) return@mapNotNull null
                }
                val own = region?.let { held?.nodeTokens?.get(it.id) }
                if (own == null || own.deadlineMs <= grantTimeLocked()) {
                    missing = held != null
                    return@mapNotNull null
                }
                endpoint.copy(token = own.token, isSponsor = region.isSponsor, proPool = proPoolLocked(region))
            }
            availableLocked(granted, now, comparing) { if (it.sendsToken) it.origin else main }
        }
        if (missing && requestMissing) askNodeTokens()
        return usable
    }

    /** Only a dial can take candidates without grants. Other callers need usable endpoints now. */
    private suspend fun candidates(
        endpoints: List<RelayEndpoint>,
        pending: Boolean,
        comparing: String? = null,
    ): List<RelayEndpoint> {
        if (!pending) return authorized(endpoints, comparing)
        return mutex.withLock {
            endpoints.filterNot { isBarred(it.origin) }.map { endpoint ->
                val region = verifiedRegionLocked(endpoint.origin) ?: return@map endpoint
                endpoint.copy(isSponsor = region.isSponsor, proPool = proPoolLocked(region))
            }
        }
    }

    private suspend fun tokenScope(awaitingToken: Boolean) = mutex.withLock {
        val held = hasRelayTokenLocked()
        val pending = awaitingToken && !held && features?.contains(Relay.RELAY_TOKENS_FEATURE) != false
        Triple(pending, if (pending) null else relay?.relayGroups, pending || held)
    }

    /** Asks for new tokens because a node had none or did not take it, once a minute at most. */
    private suspend fun askNodeTokens() {
        mutex.withLock {
            val now = elapsedMs()
            val asked = nodeTokensAskedAtMs
            if (asked != null && now - asked in 0L until NODE_TOKENS_GAP_MS) return
            if (renewalDeferredLocked()) return
            nodeTokensAskedAtMs = now
            renewInBackgroundLocked(force = true)
        }
    }

    /** Returns the current user relay preference. */
    suspend fun currentPreference(): RelayPreference = mutex.withLock { preference }

    /** Lock-free read of the current relay preference for immediate SharedFlow subscription setup. */
    internal fun currentPreferenceNow(): RelayPreference = preference

    /** Returns whether [origin] is a trusted Kettu relay or a verified signed regional node (including bare-IP). */
    fun isOfficialOrigin(origin: String): Boolean {
        val normalized = Relay.origin(origin) ?: origin
        if (Relay.isTrusted(normalized, main)) return true
        return normalized in knownOfficialOrigins
    }

    /**
     * Synchronously classifies a cloud relay origin into [CloudRelayTier.MAIN],
     * [CloudRelayTier.OFFICIAL], or [CloudRelayTier.COMMUNITY] (defaulting to COMMUNITY when omitted).
     */
    fun cloudRelayTier(origin: String): CloudRelayTier {
        val normalized = Relay.origin(origin) ?: origin
        val normalizedMain = Relay.origin(main) ?: main
        if (normalized == normalizedMain) return CloudRelayTier.MAIN
        return when (knownRegionGroups[normalized]) {
            RelayGroup.OFFICIAL -> CloudRelayTier.OFFICIAL
            RelayGroup.COMMUNITY, null -> CloudRelayTier.COMMUNITY
        }
    }

    /** Synchronously resolves the effective routing policy for [hostId] combining host policy and per-host override. */
    fun resolveEffectivePolicy(
        hostId: String?,
        hostRelay: HostRelay?,
        routePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
    ): EffectiveRelayPolicy {
        val live = hostId?.let { hostOwnSnapshot[it] }
        val hostPolicy = live?.policy ?: hostRelay?.policy
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it) }
        val owns = resolvedOwnEndpointsSync(hostId, hostRelay, isOfficial)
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
        return when (val pick = routePreference.allowedPick(allowsOwnRelay)) {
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

    /**
     * Synchronously computes the 0-based priority tier index for [origin] under the host's effective
     * policy, or null when the effective routing mode is [RelayRoutingMode.AUTO].
     */
    fun relayTierFor(
        hostId: String?,
        hostRelay: HostRelay?,
        routePreference: HostRelayPreference,
        origin: String,
        isOwn: Boolean,
    ): Int? {
        val effective = resolveEffectivePolicy(hostId, hostRelay, routePreference)
        if (effective.mode != RelayRoutingMode.PRIORITY) return null
        return slotTierIndex(origin = origin, isOwn = isOwn, order = effective.order)
    }

    /** Returns live own-relay connection status advertised by the host in `relay.own`, or null if unknown. */
    fun ownRelayConnected(hostId: String, origin: String): Boolean? {
        val normalized = Relay.origin(origin) ?: origin
        return hostOwnSnapshot[hostId]?.owns?.firstOrNull { it.url == normalized }?.connected
    }

    private fun slotTierIndex(origin: String, isOwn: Boolean, order: List<String>): Int {
        val normalized = Relay.origin(origin) ?: origin
        if (isOwn) {
            val idx = order.indexOf("own:$normalized")
            return if (idx >= 0) idx else order.size
        }
        val slot = when (cloudRelayTier(normalized)) {
            CloudRelayTier.OFFICIAL -> "official"
            CloudRelayTier.COMMUNITY, CloudRelayTier.MAIN -> "community"
        }
        val idx = order.indexOf(slot)
        return if (idx >= 0) idx else order.size
    }

    private fun resolvedOwnEndpointsSync(
        hostId: String?,
        hostRelay: HostRelay?,
        isOfficial: (String) -> Boolean,
    ): List<OwnRelayEndpoint> {
        if (hostRelay != null) {
            return hostRelay.ownEndpoints(main, isOfficial)
        }
        val live = hostId?.let { hostOwnSnapshot[it] }
        if (live != null && live.owns.isNotEmpty()) {
            return live.owns
                .filter { !isOfficial(it.url) }
                .take(Relay.MAX_ENABLED_OWN_RELAYS)
                .map { it.toEndpoint() }
        }
        return emptyList()
    }

    /** Returns all known verified official relay origins (including primary main and bare-IP regional nodes). */
    suspend fun officialOrigins(): Set<String> = mutex.withLock {
        val set = LinkedHashSet<String>(knownByOrigin.size + 1)
        set.add(Relay.origin(main) ?: main)
        set.addAll(knownByOrigin.keys)
        set
    }

    /**
     * Returns signed STUN server entries (`host:port` / `[ipv6]:port`) from the verified region list.
     * Returns empty when relay access is inactive (e.g. Local-only mode or signed out).
     */
    suspend fun stunServers(): List<String> = mutex.withLock {
        if (!active) return@withLock emptyList()
        val primary = list?.stun
        if (!primary.isNullOrEmpty()) return@withLock primary
        verifiedForwardedLists.firstOrNull { it.stun.isNotEmpty() }?.stun ?: emptyList()
    }

    /** Records an anonymous WebRTC P2P punch outcome into daily stats when relay service is active. */
    suspend fun recordP2pPunch(opened: Boolean, reason: P2pFailureReason? = null) {
        mutex.withLock {
            if (!active) return
            saved.stats.punched(opened = opened, reason = reason, atMs = nowMs(), zone = zone)
            saveLocked()
        }
    }

    /** Returns the verified SPKI pin for [origin] when it matches a known signed official region. */
    suspend fun pinForOrigin(origin: String): String? = mutex.withLock {
        val normalized = RelayRegions.normalizeOrigin(origin) ?: origin.trim()
        if (normalized.isEmpty()) return@withLock null
        knownByOrigin[normalized]?.second?.pin ?: list?.regionByOrigin(normalized)?.pin
    }

    /** Returns the latest verified [ListedRegion] metadata for [origin], or null when unknown. */
    suspend fun regionMeta(origin: String): ListedRegion? = mutex.withLock {
        val normalized = RelayRegions.normalizeOrigin(origin) ?: origin.trim()
        if (normalized.isEmpty()) return@withLock null
        knownByOrigin[normalized]?.second ?: list?.regionByOrigin(normalized)
    }

    /** Registers owner-hosted relays declared by paired hosts, prunes removed relays, and probes due endpoints. */
    suspend fun registerOwnRelays(endpoints: List<OwnRelayEndpoint>) {
        val (listToMeasure, changed) = mutex.withLock {
            val next = HashMap<String, OwnRelayEndpoint>()
            for (ep in endpoints) {
                val origin = Relay.origin(ep.url) ?: ep.url
                if (isOfficialOriginLocked(origin)) continue
                next[origin] = ep.copy(url = origin)
            }
            for ((_, state) in hostOwnState) {
                for (entry in state.owns) {
                    val origin = entry.url
                    if (!isOfficialOriginLocked(origin) && origin !in next) {
                        next[origin] = entry.toEndpoint()
                    }
                }
            }
            val relaysChanged = ownRelays != next
            ownRelays = next
            val staleTimesRemoved = ownTimes.keys.retainAll(next.keys)
            next.values.toList() to (relaysChanged || staleTimesRemoved)
        }
        if (changed) emitChanged()
        if (listToMeasure.isNotEmpty()) {
            measureOwn(listToMeasure)
        }
    }

    /** Clears cached regional and own-relay state for a removed or no-longer-visible host. */
    suspend fun removeHost(hostId: String) {
        val changed = mutex.withLock {
            sponsorHosts.remove(hostId)
            val removedRegions = hosts.remove(hostId) != null
            pendingSeededOrigins.remove(hostId)
            hostRegionVersions.remove(hostId)
            val removedOwn = hostOwnState.remove(hostId)
            hostOwnSnapshot.remove(hostId)
            var stateChanged = removedRegions || removedOwn != null
            if (removedOwn != null) {
                for (entry in removedOwn.owns) {
                    val origin = entry.url
                    val stillReferenced = hostOwnState.values.any { state -> state.owns.any { it.url == origin } }
                    if (!stillReferenced) {
                        if (ownRelays.remove(origin) != null) stateChanged = true
                        if (ownTimes.remove(origin) != null) stateChanged = true
                    }
                }
            }
            stateChanged
        }
        if (changed) emitChanged()
    }

    /**
     * Seeds verified active official regions discovered for an offline host so immediate reconnect
     * attempts can dial bare-IP pinned regions before the next welcome arrives.
     * Unknown origins (e.g. discovered before the latest signed list arrives) are retained as
     * pending and promoted once verified, triggering a debounced region-list refresh.
     * Returns true when the host's verified region list changed.
     */
    suspend fun seedHostRegions(hostId: String, origins: List<String>): Boolean {
        if (origins.isEmpty()) return false
        val (changed, hasPendingUnknown) = mutex.withLock {
            val normalized = origins.mapNotNull { Relay.origin(it) }.distinct()
            val existing = hosts[hostId].orEmpty()
            val merged = ArrayList<HostLegRegion>(existing.size + normalized.size)
            val seen = HashSet<String>()
            var unknownFound = false
            val pending = pendingSeededOrigins[hostId]
            for (origin in normalized) {
                val region = knownByOrigin[origin]?.second ?: list?.regionByOrigin(origin)
                if (region != null && !region.isSponsor && region.state == ListedRegion.State.ACTIVE && seen.add(region.origin)) {
                    val prevRtt = existing.firstOrNull { it.region.origin == region.origin }?.hostRtt
                    merged.add(HostLegRegion(region = region, hostRtt = prevRtt))
                    pending?.remove(origin)
                } else if (region == null) {
                    val bucket = pendingSeededOrigins.getOrPut(hostId) { LinkedHashSet() }
                    if (bucket.size < Relay.MAX_REGIONS) {
                        bucket.add(origin)
                    }
                    unknownFound = true
                }
            }
            if (pending != null && pending.isEmpty()) {
                pendingSeededOrigins.remove(hostId)
            }
            for (entry in existing) {
                if (seen.add(entry.region.origin)) {
                    merged.add(entry)
                }
            }
            val updated = if (merged.isEmpty() || merged == existing) {
                false
            } else {
                hosts[hostId] = merged
                bumpHostRegionVersionLocked(hostId)
                true
            }
            updated to unknownFound
        }
        if (changed) emitChanged()
        if (hasPendingUnknown) failed()
        return changed
    }

    /** Updates a host's active own relay(s), groups, policy, and host-side leg RTTs from a `relay.own` message. */
    suspend fun hostOwnRelay(hostId: String, message: RelayOwnMessage) {
        val rawEntries = message.resolvedEntries()
        val hasMultiMetadata = message.groups != null || message.policy != null
        if (rawEntries.isEmpty() && !hasMultiMetadata) {
            val removed = mutex.withLock {
                hostOwnSnapshot.remove(hostId)
                hostOwnState.remove(hostId) != null
            }
            if (removed) emitChanged()
            return
        }
        val (toMeasure, changed) = mutex.withLock {
            val normalizedEntries = ArrayList<RelayOwnEntry>(rawEntries.size)
            for (entry in rawEntries) {
                if (normalizedEntries.size >= Relay.MAX_ENABLED_OWN_RELAYS) break
                val normalizedUrl = Relay.origin(entry.url) ?: entry.url
                if (isOfficialOriginLocked(normalizedUrl)) continue
                if (normalizedEntries.any { it.url == normalizedUrl }) continue
                val cleanEntry = entry.copy(url = normalizedUrl)
                normalizedEntries.add(cleanEntry)
                ownRelays[normalizedUrl] = cleanEntry.toEndpoint()
            }
            val nextState = HostOwnLiveState(
                owns = normalizedEntries,
                groups = message.groups,
                policy = message.policy,
            )
            val before = hostOwnState[hostId]
            hostOwnState[hostId] = nextState
            hostOwnSnapshot[hostId] = nextState
            normalizedEntries.map { it.toEndpoint() } to (before != nextState)
        }
        if (changed) emitChanged()
        if (toMeasure.isNotEmpty()) {
            measureOwn(toMeasure)
        }
    }

    /** Forces immediate measurement of official regions (when active) and registered own relays. */
    suspend fun measureAll() {
        val (isFg, isAct, officialList, ownList) = mutex.withLock {
            if (foreground && active) retryRenewalLocked()
            data class State(val fg: Boolean, val act: Boolean, val regions: List<ListedRegion>, val own: List<OwnRelayEndpoint>)
            State(foreground, active, list?.regions ?: emptyList(), ownRelays.values.toList())
        }
        if (!isFg) return
        if (isAct) {
            readFeatures()
            val shouldReadList = mutex.withLock {
                features?.contains(Relay.REGIONS_FEATURE) ?: (list != null)
            }
            if (shouldReadList) readList()
            val refreshedRegions = mutex.withLock { (list?.regions ?: officialList) + usableSponsorsLocked() }
            measure(refreshedRegions, all = true)
        }
        if (ownList.isNotEmpty()) {
            measureOwn(ownList, all = true)
        }
    }

    /** 停止后台协程，释放资源。 */
    fun close() {
        tickerJob?.cancel()
        scope.cancel()
        rdLive = null
        emitChanged()
    }

    /**
     * 获取当前可用于连接中继的令牌（优先复用本地有效短期中继令牌，主中继不支持时回退账号访问令牌）。
     * 若 [refused] 刚被中继拒绝，则放弃该令牌并重新申请；已有未临期中继令牌时绝不无谓触发账号 OAuth 刷新。
     */
    suspend fun token(refused: String? = null): String? {
        if (refused != null) refusedMainToken(refused)
        val dial = currentCoroutineContext()[DialToken]
        val (wasRelay, eligible, generation) = mutex.withLock {
            restoreLaterLocked()
            val current = mainGrantLocked()
            readyForDialLocked(current)?.let { return it.token }
            val wasRelay = refused != null && (refused.startsWith("kr1.") || fingerprint(refused) in recentRelayTokens)
            val supported = features?.contains(Relay.RELAY_TOKENS_FEATURE) != false
            val independent = independentNodesLocked(current)
            if (independent) renewInBackgroundLocked()
            Triple(wasRelay, currentLoginLocked() && supported && !independent, activeGeneration)
        }
        if (eligible) {
            startReadFeaturesAsync()
            val issued = renewRelayToken(expectedGeneration = generation, forDial = true)
            val permit = currentCoroutineContext()[MainRelayPermit]
            mutex.withLock {
                if (generation != activeGeneration || !currentLoginLocked()) return null
                mainGrantLocked()?.let { return it.token }
                if (permit != null && issued != null && features?.contains(Relay.RELAY_TOKENS_FEATURE) != false &&
                    fingerprint(issued.token) !in refusedGrants
                ) {
                    rememberMainLocked(issued.token)
                    permit.offer(issued.token, generation)
                    return issued.token
                }
            }
        }
        // A refused main has already raced the nodes. Keep its single access-token retry.
        return accessForDial(
            generation, if (wasRelay) null else refused, dial.takeIf { refused == null },
            requireLogin = relayAccount != null || dial != null,
        )
    }

    /** A vault read can outlast the failed exchange and finish during the access-token fallback. */
    private suspend fun accessForDial(
        generation: Long,
        refused: String?,
        dial: DialToken?,
        requireLogin: Boolean = true,
    ): String? {
        fun current() = activeGeneration == generation && (!requireLogin || currentLoginLocked())
        fun preferNodes(): Boolean {
            if (dial == null || !independentNodesLocked()) return false
            dial.nodesReady = true
            return true
        }
        val pending = mutex.withLock {
            if (!current()) return null
            mainGrantLocked()?.let { return it.token }
            if (preferNodes()) return null
            restoring
        }
        val access = if (pending == null) accessToken(refused) else {
            // The account may be rotating its refresh token for other callers too.
            val lookup = scope.async { if (mutex.withLock { current() }) accessToken(refused) else null }
            val readFirst = select<Boolean> {
                pending.onAwait { true }
                lookup.onJoin { false }
            }
            if (readFirst) mutex.withLock {
                if (!current()) return null
                mainGrantLocked()?.let { return it.token }
                if (preferNodes()) return null
            }
            lookup.await()
        }
        return mutex.withLock {
            if (!current()) return null
            mainGrantLocked()?.let { return it.token }
            if (preferNodes()) return null
            access?.also { accessFingerprint = fingerprint(it) }
        }
    }

    /**
     * Clears stale per-region failure cooldowns and `/v1` probe failure suppression (for example on
     * a real network transition or manual Retry). When [refreshRegions] is true and the service is
     * active, also clears the region-list debounce and triggers an immediate list refresh.
     */
    suspend fun clearTransientCooldowns(refreshRegions: Boolean = false) {
        val (changed, shouldRefresh) = mutex.withLock {
            retryRenewalLocked()
            val hadCooldowns = regionFailures.isNotEmpty() || regionRepeatedCooldownUntil.isNotEmpty()
            regionFailures.clear()
            regionRepeatedCooldownUntil.clear()
            if (features == null || refreshRegions) {
                featuresAtMs = null
            }
            if (refreshRegions) {
                lastReadMs = null
            }
            hadCooldowns to (refreshRegions && active)
        }
        if (changed) emitChanged()
        if (shouldRefresh) failed()
    }

    /** Resets transient cooldowns and refreshes regions after a real network switch or recovery. */
    suspend fun onNetworkRecovered() {
        val regions = mutex.withLock {
            clearWaitsLocked()
            cancelRetriesLocked()
            retryOnReturn = history.nodes.isNotEmpty()
            scheduleRetriesLocked()
            list?.regions.orEmpty() + usableSponsorsLocked()
        }
        clearTransientCooldowns(refreshRegions = true)
        scope.launch { measure(regions) }
    }

    private fun clearWaitsLocked() {
        waitGeneration++
        waits.clear()
        waitsDue.clear()
    }

    /**
     * 过滤某主机声明的中继源地址列表：持有中继令牌或主中继不支持 relay-tokens 时全部放行，
     * 否则仅允许向主中继本身发送账号访问令牌。
     */
    suspend fun allowed(origins: List<String>): List<String> = allowed(origins, awaitingToken = false)

    private suspend fun allowed(origins: List<String>, awaitingToken: Boolean): List<String> = mutex.withLock {
        val available = if (proRelay) origins else origins.filter { cloudRelayTier(it) != CloudRelayTier.OFFICIAL }
        if (awaitingToken || hasRelayTokenLocked()) return@withLock available
        val feat = features
        if (feat != null && Relay.RELAY_TOKENS_FEATURE !in feat) return@withLock available
        origins.filter { it == main }
    }

    /** Triggers a 30s-debounced refresh of the signed region list after an unreachable/draining node. */
    suspend fun failed() {
        val shouldTrigger = mutex.withLock {
            if (!active || readingJob?.isActive == true) return@withLock false
            val last = lastReadMs
            last == null || (nowMs() - last) >= timing.retryGapMs
        }
        if (shouldTrigger) {
            scope.launch { tick(reporting = false) }
        }
    }

    /**
     * Records an unexpected drop or dial/probe failure on [origin], activating the 90-second
     * single-drop cooldown and (after >= 2 failures within 10 minutes) the 15-minute repeated-failure
     * cooldown. Notifies listeners when an official region enters repeated-failure cooldown or
     * changes [preferMessage].
     */
    suspend fun failed(origin: String, unexpected: Boolean = true) {
        val shouldNotify = mutex.withLock {
            val normalized = normalizedOrigin(origin)
            val now = nowMs()
            val official = isOfficialOriginLocked(normalized)
            val wasRepeated = if (official) isRepeatedFailureCoolingDownLocked(normalized, now) else false
            val preferBefore = if (official) preferMessageLocked(now) else null
            val record = official && unexpected && !isDrainedLocked(normalized, now)
            if (record) {
                saveHistoryLocked(history.failed(normalized, normalizedOrigin(main), now))
                scheduleRetriesLocked()
            }
            val existingUntil = regionRepeatedCooldownUntil[normalized]
            if (existingUntil != null && now >= existingUntil) {
                regionRepeatedCooldownUntil.remove(normalized)
            }
            val kept = retainedFailuresLocked(normalized, now).toMutableList()
            kept.add(now)
            regionFailures[normalized] = kept
            val inWindow = kept.count { recorded ->
                val age = now - recorded
                age in 0L..PathTimes.FAILURE_WINDOW_MS
            }
            if (inWindow >= 2) {
                val until = now + PathTimes.REPEATED_FAILURE_COOLDOWN_MS
                val prev = regionRepeatedCooldownUntil[normalized]
                regionRepeatedCooldownUntil[normalized] = if (prev != null) maxOf(prev, until) else until
            }
            if (official) {
                val nowRepeated = isRepeatedFailureCoolingDownLocked(normalized, now)
                val preferAfter = preferMessageLocked(now)
                record || (!wasRepeated && nowRepeated) || preferBefore != preferAfter
            } else {
                false
            }
        }
        if (shouldNotify) emitChanged()
    }

    /** Returns the number of failures recorded for [origin] within the 10-minute failure window. */
    suspend fun recentFailureCount(origin: String): Int = mutex.withLock {
        recentFailureCountLocked(origin, nowMs())
    }

    /** Returns whether [origin] is in 90-second single-drop or 15-minute repeated-failure cooldown. */
    suspend fun isCoolingDown(origin: String): Boolean = mutex.withLock {
        isCoolingDownLocked(origin, nowMs())
    }

    /** Returns whether [origin] is currently in 15-minute repeated-failure cooldown. */
    suspend fun isRepeatedFailureCoolingDown(origin: String): Boolean = mutex.withLock {
        isRepeatedFailureCoolingDownLocked(origin, nowMs())
    }

    /** Returns whether [origin] is currently marked as draining. */
    suspend fun isDrained(origin: String): Boolean = mutex.withLock {
        isDrainedLocked(origin, nowMs())
    }

    /** Returns the server-reported load penalty (ms) for an official region, or 0 for own/unknown relays. */
    suspend fun regionPenalty(origin: String): Int = mutex.withLock {
        regionPenaltyLocked(origin)
    }

    /** Returns verified server-reported load penalties (ms) keyed by normalized official origin. */
    suspend fun regionPenalties(): Map<String, Int> = mutex.withLock {
        val result = LinkedHashMap<String, Int>()
        for ((origin, entry) in knownByOrigin) {
            val penalty = maxOf(0, entry.second.penaltyMs)
            if (penalty > 0) result[origin] = penalty
        }
        for (region in list?.regions.orEmpty()) {
            val normalized = normalizedOrigin(region.origin)
            if (normalized !in result) {
                val penalty = maxOf(0, region.penaltyMs)
                if (penalty > 0) result[normalized] = penalty
            }
        }
        result
    }

    /** Processes a host's `relay.regions` message, verifies its signature, merges regions, and probes new nodes. */
    suspend fun hostRegions(hostId: String, messageJson: JsonElement) {
        val isActive = mutex.withLock { active }
        if (!isActive) return
        val message = RelayRegionsMessage.fromJson(messageJson) ?: return
        val forwardResult = verifyForwarded(message.list)
        val forwarded = forwardResult?.list
        val (resolved, changed) = mutex.withLock {
            val candidateLists = listOfNotNull(forwarded, list).sortedByDescending { it.serial }
            var knownChanged = forwardResult?.stateChanged == true
            val listResolved = ArrayList<HostLegRegion>()
            for (entry in message.regions) {
                val matched = candidateLists.firstNotNullOfOrNull { candidate ->
                    candidate.regionById(entry.id)?.let { candidate.serial to it }
                } ?: continue
                val normalizedOrigin = Relay.origin(matched.second.origin) ?: matched.second.origin
                val region = knownByOrigin[normalizedOrigin]?.second ?: matched.second
                if (region.state != ListedRegion.State.ACTIVE) continue
                listResolved.add(HostLegRegion(region = region, hostRtt = entry.rtt))
                if (rememberKnownRegionLocked(matched.second, matched.first)) knownChanged = true
            }
            if (listResolved.isEmpty() && forwarded == null) {
                return@withLock emptyList<HostLegRegion>() to knownChanged
            }
            val before = hosts[hostId]
            if (listResolved.isNotEmpty()) {
                pendingSeededOrigins.remove(hostId)
            }
            hosts[hostId] = listResolved
            if (before != listResolved) {
                bumpHostRegionVersionLocked(hostId)
            }
            val refsRefreshed = refreshHostRegionRefsLocked()
            syncWakeMirrorsLocked()
            listResolved to (before != listResolved || knownChanged || refsRefreshed)
        }
        if (changed) emitChanged()
        if (resolved.isNotEmpty()) {
            measure(resolved.map { it.region })
        }
    }

    /** Processes a host's `relay.sponsors`, as [hostRegions] does its `relay.regions`. */
    suspend fun hostSponsors(hostId: String, messageJson: JsonElement) {
        if (!YuyuBrand.SPONSOR_NODES || !mutex.withLock { active }) return
        val message = RelayRegionsMessage.fromJson(messageJson, type = "relay.sponsors") ?: return
        val verified = RelayRegions.verify(message.list, main, keys, sponsors = true)
        var newer = false
        val (toMeasure, changed) = mutex.withLock {
            val forwarded = verified?.takeIf { it.serial >= saved.sponsorSerial }
            if (forwarded != null) {
                saved.sponsorSerial = forwarded.serial
                for (r in forwarded.regions) rememberKnownRegionLocked(r, forwarded.serial)
                scheduleRetriesLocked()
                newer = forwarded.serial > (sponsorList?.serial ?: -1)
                if (newer) {
                    saved.etag = null
                    narrowRdViewLocked(forwarded)
                }
                saveLocked()
            }
            val lists = listOfNotNull(forwarded, sponsorList)
            val resolved = message.regions.mapNotNull { entry ->
                lists.firstNotNullOfOrNull { it.regionById(entry.id) }
                    ?.takeIf { it.state == ListedRegion.State.ACTIVE }
                    ?.let { HostLegRegion(region = it, hostRtt = entry.rtt) }
            }
            if (resolved.isEmpty() && forwarded == null) return
            val before = sponsorHosts.put(hostId, resolved)
            (if (sponsorsOn) resolved.map { it.region } else emptyList()) to (before != resolved)
        }
        if (newer) failed()
        if (changed) emitChanged()
        if (toMeasure.isNotEmpty()) measure(toMeasure)
    }

    /**
     * Returns the host's regions ordered best-first: healthy (non-draining & non-cooling-down) first,
     * cooling-down next, draining last, sorted by composite stability score within each tier;
     * returns null without a relay token or before the host reports regions.
     */
    suspend fun ranked(hostId: String): List<ListedRegion>? {
        val regions = ranked(hostId, awaitingToken = false) ?: return null
        return mutex.withLock { availableLocked(regions, nowMs()) { it.origin } }
    }

    private fun <T> availableLocked(
        candidates: List<T>,
        now: Long,
        comparing: String? = null,
        origin: (T) -> String,
    ): List<T> {
        if (history.nodes.values.none { it.until > 0L }) return candidates
        // Cold starts, public rankings and preference messages can reach this point before
        // authorized(). A node without a usable grant cannot stand in for a resting node.
        val held = relay?.takeIf { hasRelayTokenLocked() }
        val primary = normalizedOrigin(main)
        fun granted(url: String): Boolean {
            if (held == null || url == primary) return true
            val region = verifiedRegionLocked(url) ?: return false
            if (region.isSponsor && !sponsorsOn) return false
            if (region.effectiveGroup == RelayGroup.OFFICIAL &&
                (!proRelay || held.relayGroups?.contains(RelayGroup.OFFICIAL) == false)
            ) return false
            return (held.nodeTokens[region.id]?.deadlineMs ?: 0L) > grantTimeLocked()
        }
        val eligible = candidates.filter { granted(origin(it)) }
        val manual = (preference as? RelayPreference.Official)?.let { officialOriginLocked(it.id) }
        val current = comparing?.let { normalizedOrigin(it) }?.takeIf { isOfficialOriginLocked(it) && granted(it) }
        // An expired deadline stays pending until the probe answers or a newer join wins.
        return history.available(eligible, primary, manual, now, current, pending = { url ->
            (history.nodes[url]?.until ?: 0L) > 0L && retryEndpointLocked(url) != null
        }, origin = origin)
    }

    private suspend fun ranked(hostId: String, awaitingToken: Boolean): List<ListedRegion>? = mutex.withLock {
        if (!awaitingToken && !hasRelayTokenLocked()) return@withLock null
        val hostList = legsLocked(hostId) ?: return@withLock null
        val now = nowMs()
        val ordered = RelayRegions.rank(
            regions = withLatestRoutingLocked(hostList),
            deviceRtt = { waitLocked(it.origin) },
            failures = { recentFailureCountLocked(it.origin, now) },
        )
        val healthy = ArrayList<ListedRegion>(ordered.size)
        val coolingDown = ArrayList<ListedRegion>()
        val drained = ArrayList<ListedRegion>()
        for (region in ordered) {
            if (!proRelay && region.effectiveGroup == RelayGroup.OFFICIAL) continue
            when {
                isDrainedLocked(region.origin, now) -> drained.add(region)
                isCoolingDownLocked(region.origin, now) -> coolingDown.add(region)
                else -> healthy.add(region)
            }
        }
        healthy + coolingDown + drained
    }

    private fun sortedActiveVerifiedRegionsLocked(
        excluding: String?,
        excludeMain: Boolean,
        permitted: (String) -> Boolean,
    ): List<ListedRegion> {
        val now = nowMs()
        val normalizedMain = normalizedOrigin(main)
        val normalizedExcl = excluding?.let { normalizedOrigin(it) }
        val pool = ArrayList<ListedRegion>()
        val seen = HashSet<String>()
        fun consider(candidate: ListedRegion) {
            val norm = normalizedOrigin(candidate.origin)
            val latest = knownByOrigin[norm]?.second ?: candidate
            if (latest.state != ListedRegion.State.ACTIVE) return
            // knownByOrigin also holds sponsor nodes, which are no fallback for an unseen host.
            if (latest.isSponsor) return
            if (!proRelay && latest.effectiveGroup == RelayGroup.OFFICIAL) return
            if (excludeMain && norm == normalizedMain) return
            if (normalizedExcl != null && norm == normalizedExcl) return
            if (!permitted(latest.origin)) return
            if (seen.add(norm)) {
                pool.add(latest)
            }
        }
        list?.regions?.forEach(::consider)
        for ((_, entry) in knownByOrigin) {
            consider(entry.second)
        }
        data class Entry(
            val region: ListedRegion,
            val tier: Int,
            val score: Double?,
            val unknownPenalty: Double,
            val order: Int,
        )
        return pool.mapIndexed { order, region ->
            val penalty = maxOf(0, region.penaltyMs).toDouble()
            val failPenalty = PathTimes.failurePenalty(recentFailureCountLocked(region.origin, now))
            val score = waitLocked(region.origin)?.let {
                PathTimes.effectiveRtt(it.toDouble()) + penalty + failPenalty
            }
            val tier = when {
                isDrainedLocked(region.origin, now) -> 2
                isCoolingDownLocked(region.origin, now) -> 1
                else -> 0
            }
            Entry(region, tier, score, penalty + failPenalty, order)
        }.sortedWith { a, b ->
            when {
                a.tier != b.tier -> a.tier.compareTo(b.tier)
                a.score != null && b.score != null && a.score != b.score -> a.score.compareTo(b.score)
                a.score == null && b.score != null -> 1
                a.score != null && b.score == null -> -1
                a.unknownPenalty != b.unknownPenalty -> a.unknownPenalty.compareTo(b.unknownPenalty)
                else -> a.order.compareTo(b.order)
            }
        }.map { it.region }
    }

    /**
     * Returns up to [limit] best active verified official regions ordered by tier (healthy first,
     * cooling-down next, draining last) and composite stability score (including bare-IP SPKI-pinned
     * nodes), or empty when no relay token is held.
     */
    suspend fun fastestActiveRegions(
        limit: Int = PAIRING_FASTEST_REGIONS,
        excluding: String? = null,
        permitted: (String) -> Boolean = { true },
    ): List<ListedRegion> = mutex.withLock {
        if (!hasRelayTokenLocked() || limit <= 0) return@withLock emptyList()
        val sorted = sortedActiveVerifiedRegionsLocked(
            excluding = excluding,
            excludeMain = false,
            permitted = permitted,
        )
        availableLocked(sorted, nowMs(), excluding) { it.origin }.take(limit)
    }

    /**
     * Cold-start active region fallback mirroring Desktop `coldStartActiveRegions`: when a host
     * has no in-memory ranked region list yet, includes up to [Relay.MAX_REGIONS] permitted
     * `official` nodes and up to [PAIRING_FASTEST_REGIONS] fastest permitted `community` nodes
     * (including verified bare-IP SPKI-pinned regions from both local and forwarded signed lists).
     */
    private suspend fun coldStartActiveRegions(
        excluding: String?,
        permitted: (String) -> Boolean,
        awaitingToken: Boolean,
    ): List<ListedRegion> = mutex.withLock {
        if (!awaitingToken && !hasRelayTokenLocked()) return@withLock emptyList()
        val sorted = sortedActiveVerifiedRegionsLocked(
            excluding = excluding,
            excludeMain = true,
            permitted = permitted,
        )
        // Give usable nodes the limited slots first. Keep the rest for the final
        // authorization pass, which also applies data-lane exclusions and asks for missing grants.
        val first = if (awaitingToken) sorted else availableLocked(sorted, nowMs(), excluding) { it.origin }
        val ordered = if (first.size == sorted.size) sorted else first + (sorted - first.toSet())
        val out = ArrayList<ListedRegion>(Relay.MAX_REGIONS + PAIRING_FASTEST_REGIONS)
        var officialCount = 0
        var communityCount = 0
        for (region in ordered) {
            when (cloudRelayTier(region.origin)) {
                CloudRelayTier.OFFICIAL -> {
                    if (officialCount < Relay.MAX_REGIONS) {
                        out.add(region)
                        officialCount += 1
                    }
                }
                CloudRelayTier.COMMUNITY -> {
                    if (communityCount < PAIRING_FASTEST_REGIONS) {
                        out.add(region)
                        communityCount += 1
                    }
                }
                CloudRelayTier.MAIN -> Unit
            }
        }
        out
    }

    /**
     * Returns combined endpoints to try for `hostId` in effective routing order, blending official
     * relays, community pool relays, and 0..5 owner-hosted relays under host policy + per-host
     * [routePreference], global preference (when healthy), composite stability score, failure
     * cooldowns, and drain status.
     */
    suspend fun rankedEndpoints(
        hostId: String,
        hostRelay: HostRelay,
        includeOfficial: Boolean,
        excluding: String? = null,
        routePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
        includeFastestRegions: Boolean = false,
        lastRelay: String? = null,
        awaitingToken: Boolean = false,
        checkingPick: Boolean = false,
    ): List<RelayEndpoint> {
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it) }
        val live = hostOwnSnapshot[hostId]
        val activeGroups = live?.groups ?: hostRelay.groups
        val ownList = resolvedOwnEndpointsSync(hostId, hostRelay, isOfficial)
        val hasCloudConfigured = if (activeGroups != null) {
            activeGroups.isNotEmpty()
        } else {
            !hostRelay.isOwn(main, isOfficial)
        }
        val (pending, tokenGroups, includeRegions) = tokenScope(awaitingToken)

        fun cloudGroupPermitted(origin: String): Boolean {
            val tier = cloudRelayTier(origin)
            if (activeGroups != null) {
                val allowedByHost = when (tier) {
                    CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL in activeGroups
                    CloudRelayTier.COMMUNITY, CloudRelayTier.MAIN -> RelayGroup.COMMUNITY in activeGroups
                }
                if (!allowedByHost) return false
            }
            if (tokenGroups != null && tier == CloudRelayTier.OFFICIAL && RelayGroup.OFFICIAL !in tokenGroups) {
                return false
            }
            return true
        }

        val official = if (includeOfficial && hasCloudConfigured) {
            val rankedOfficial = (ranked(hostId, pending) ?: emptyList())
                .filter { it.origin != excluding && cloudGroupPermitted(it.origin) }
            val result = rankedOfficial.map { it.endpoint }.toMutableList()
            val normalizedExcl = excluding?.let { Relay.origin(it) ?: it }
            val normalizedLast = lastRelay?.let { Relay.origin(it) ?: it }

            // Preserve persisted lastRelay (including verified bare-IP pinned regions) and place it
            // ahead of unmeasured cold-start peers when the host has no in-memory ranked list yet.
            if (normalizedLast != null &&
                normalizedLast != normalizedExcl &&
                isOfficial(normalizedLast) &&
                cloudGroupPermitted(normalizedLast)
            ) {
                val allowedLast = allowed(listOf(normalizedLast), pending)
                if (normalizedLast in allowedLast && result.none { it.origin == normalizedLast }) {
                    val lastMeta = regionMeta(normalizedLast)
                    val usable = if (Relay.isTrusted(normalizedLast, main)) {
                        lastMeta == null || lastMeta.state == ListedRegion.State.ACTIVE
                    } else {
                        includeRegions &&
                            lastMeta != null &&
                            lastMeta.state == ListedRegion.State.ACTIVE &&
                            lastMeta.pin != null
                    }
                    if (usable) {
                        val tier = cloudRelayTier(normalizedLast)
                        val ep = lastMeta?.endpoint ?: RelayEndpoint(
                            origin = normalizedLast,
                            pin = pinForOrigin(normalizedLast),
                            penaltyMs = regionPenalty(normalizedLast),
                            group = when (tier) {
                                CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL
                                CloudRelayTier.COMMUNITY -> RelayGroup.COMMUNITY
                                CloudRelayTier.MAIN -> null
                            },
                        )
                        if (rankedOfficial.isEmpty()) {
                            result.add(0, ep)
                        } else {
                            result.add(ep)
                        }
                    }
                }
            }

            // Retain verified bare-IP SPKI-pinned official URLs advertised in hostRelay.urls
            // (which Relay.relays() drops because they are not trusted main-domain subdomains).
            if (includeRegions) {
                for (rawUrl in allowed(hostRelay.officialUrls(main, isOfficial), pending)) {
                    val norm = Relay.origin(rawUrl) ?: rawUrl
                    if (norm == normalizedExcl || !cloudGroupPermitted(norm)) continue
                    if (Relay.isTrusted(norm, main)) continue
                    if (result.any { it.origin == norm }) continue
                    val meta = regionMeta(norm)
                    if (meta != null && meta.state == ListedRegion.State.ACTIVE && meta.pin != null) {
                        result.add(meta.endpoint)
                    }
                }
            }

            // Cold-start & pairing fallback: when no host-reported ranked list is in memory yet
            // (including cold start for already-paired hosts), fill permitted active verified regions.
            if (includeRegions && (rankedOfficial.isEmpty() || includeFastestRegions)) {
                val extraRegions = if (rankedOfficial.isEmpty()) {
                    coldStartActiveRegions(
                        excluding = excluding,
                        permitted = ::cloudGroupPermitted,
                        awaitingToken = pending,
                    )
                } else {
                    mutex.withLock {
                        sortedActiveVerifiedRegionsLocked(excluding, excludeMain = false, permitted = ::cloudGroupPermitted)
                            .take(PAIRING_FASTEST_REGIONS)
                    }
                }
                for (region in extraRegions) {
                    if (cloudGroupPermitted(region.origin) && result.none { it.origin == region.origin }) {
                        result.add(region.endpoint)
                    }
                }
            }

            val named = Relay.relays(hostRelay, main, normalizedLast)
                .filter { it != normalizedExcl && cloudGroupPermitted(it) }
            for (origin in allowed(named, pending)) {
                if (result.none { it.origin == origin }) {
                    val tier = cloudRelayTier(origin)
                    result.add(
                        RelayEndpoint(
                            origin = origin,
                            pin = pinForOrigin(origin),
                            penaltyMs = regionPenalty(origin),
                            group = when (tier) {
                                CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL
                                CloudRelayTier.COMMUNITY -> RelayGroup.COMMUNITY
                                CloudRelayTier.MAIN -> null
                            },
                        ),
                    )
                }
            }
            // Inspect only current grants. A comparison must not start another token exchange.
            if (checkingPick) authorized(result, forDial = true, requestMissing = false)
            else candidates(result, pending, comparing = excluding)
        } else {
            emptyList()
        }

        val ownEndpoints = ownList
            .filter { it.url != excluding }
            .map { RelayEndpoint(origin = it.url, pin = it.pin, sendsToken = false) }

        val candidates = ArrayList<RelayEndpoint>(official.size + ownEndpoints.size)
        candidates.addAll(official)
        for (ownEp in ownEndpoints) {
            if (candidates.none { it.origin == ownEp.origin }) {
                candidates.add(ownEp)
            }
        }
        if (candidates.isEmpty()) return emptyList()

        val effective = resolveEffectivePolicy(hostId, hostRelay, routePreference)
        return orderEndpointsLocked(
            hostId = hostId,
            candidates = candidates,
            effective = effective,
        )
    }

    /**
     * Builds ordered relay endpoints for an independent Data Lane honoring [policy]
     * (`NO_COMMUNITY` for Remote Desktop allows own + paid official relays ONLY and strictly
     * excludes community-relay & main-relay; `NO_OFFICIAL` allows own relays ONLY).
     */
    suspend fun rankedDataLaneEndpoints(
        hostId: String,
        hostRelay: HostRelay,
        includeOfficial: Boolean,
        policy: DataLaneRelayPolicy,
        routePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
        awaitingToken: Boolean = false,
    ): DataLaneRelaySelection {
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it) }
        val live = hostOwnSnapshot[hostId]
        val activeGroups = live?.groups ?: hostRelay.groups
        val ownList = resolvedOwnEndpointsSync(hostId, hostRelay, isOfficial)
        val hasCloudConfigured = if (activeGroups != null) {
            activeGroups.isNotEmpty()
        } else {
            !hostRelay.isOwn(main, isOfficial)
        }
        val allowOfficialGroup = policy != DataLaneRelayPolicy.NO_OFFICIAL
        val allowCommunityGroup = policy == DataLaneRelayPolicy.ANY || policy == DataLaneRelayPolicy.NO_MAIN
        val allowMainRelay = policy == DataLaneRelayPolicy.ANY
        val (pending, tokenGroups, includeRegions) = tokenScope(awaitingToken)

        var excludedBlockedRelay = false
        val cloudCandidates = ArrayList<RelayEndpoint>()
        val seenCloud = HashSet<String>()

        if (hasCloudConfigured && !allowOfficialGroup) {
            excludedBlockedRelay = true
        } else if (includeOfficial && hasCloudConfigured) {
            fun considerCloud(origin: String, pin: String?, penaltyMs: Int) {
                val norm = Relay.origin(origin) ?: origin
                if (norm in seenCloud) return
                val tier = cloudRelayTier(norm)
                if (activeGroups != null) {
                    val hostAllows = when (tier) {
                        CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL in activeGroups
                        CloudRelayTier.COMMUNITY, CloudRelayTier.MAIN -> RelayGroup.COMMUNITY in activeGroups
                    }
                    if (!hostAllows) return
                }
                if (tokenGroups != null && tier == CloudRelayTier.OFFICIAL && RelayGroup.OFFICIAL !in tokenGroups) {
                    return
                }
                when (tier) {
                    CloudRelayTier.MAIN -> {
                        if (!allowMainRelay) {
                            if (policy == DataLaneRelayPolicy.NO_COMMUNITY || policy == DataLaneRelayPolicy.NO_OFFICIAL) {
                                excludedBlockedRelay = true
                            }
                            return
                        }
                    }
                    CloudRelayTier.COMMUNITY -> {
                        if (!allowCommunityGroup) {
                            excludedBlockedRelay = true
                            return
                        }
                    }
                    CloudRelayTier.OFFICIAL -> {
                        if (!allowOfficialGroup) {
                            excludedBlockedRelay = true
                            return
                        }
                    }
                }
                seenCloud.add(norm)
                cloudCandidates.add(
                    RelayEndpoint(
                        origin = norm,
                        pin = pin,
                        sendsToken = true,
                        penaltyMs = penaltyMs,
                        group = when (tier) {
                            CloudRelayTier.OFFICIAL -> RelayGroup.OFFICIAL
                            CloudRelayTier.COMMUNITY -> RelayGroup.COMMUNITY
                            CloudRelayTier.MAIN -> null
                        },
                    ),
                )
            }

            val rankedOfficial = ranked(hostId, pending) ?: emptyList()
            for (r in rankedOfficial.filter { it.bulk }) {
                considerCloud(r.origin, r.pin, r.penaltyMs)
            }
            for (r in rankedOfficial.filter { !it.bulk }) {
                considerCloud(r.origin, r.pin, r.penaltyMs)
            }
            if (includeRegions) {
                for (rawUrl in allowed(hostRelay.officialUrls(main, isOfficial), pending)) {
                    val norm = Relay.origin(rawUrl) ?: rawUrl
                    if (Relay.isTrusted(norm, main)) continue
                    val meta = regionMeta(norm)
                    if (meta != null && meta.state == ListedRegion.State.ACTIVE && meta.pin != null) {
                        considerCloud(meta.origin, meta.pin, meta.penaltyMs)
                    }
                }
                if (rankedOfficial.isEmpty()) {
                    val coldStart = coldStartActiveRegions(excluding = null, permitted = { true }, awaitingToken = pending)
                    for (r in coldStart.filter { it.bulk }) {
                        considerCloud(r.origin, r.pin, r.penaltyMs)
                    }
                    for (r in coldStart.filter { !it.bulk }) {
                        considerCloud(r.origin, r.pin, r.penaltyMs)
                    }
                }
            }
            val named = Relay.relays(hostRelay, main, null)
            for (origin in allowed(named, pending)) {
                considerCloud(origin, pinForOrigin(origin), regionPenalty(origin))
            }
        }

        val ownCandidates = ownList.map { own ->
            RelayEndpoint(origin = own.url, pin = own.pin, sendsToken = false)
        }
        val combined = ArrayList<RelayEndpoint>(cloudCandidates.size + ownCandidates.size)
        combined.addAll(candidates(cloudCandidates, pending))
        for (ownEp in ownCandidates) {
            if (combined.none { it.origin == ownEp.origin }) combined.add(ownEp)
        }
        val effective = resolveEffectivePolicy(hostId, hostRelay, routePreference)
        val ordered = if (combined.isEmpty()) {
            emptyList()
        } else {
            orderEndpointsLocked(hostId = hostId, candidates = combined, effective = effective)
        }
        return DataLaneRelaySelection(
            endpoints = ordered,
            mode = effective.mode,
            excludedBlockedRelay = excludedBlockedRelay,
        )
    }

    /**
     * Lightweight, non-network check for whether cloud relays may be permitted for a Data Lane
     * under [policy] once a relay token is fetched or refreshed.
     */
    suspend fun mayHaveCloudDataLaneRelays(
        hostId: String,
        hostRelay: HostRelay,
        includeOfficial: Boolean,
        policy: DataLaneRelayPolicy,
    ): Boolean {
        if (!includeOfficial || policy == DataLaneRelayPolicy.NO_OFFICIAL) return false
        if (!proRelay && policy == DataLaneRelayPolicy.NO_COMMUNITY) return false
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it) }
        val live = hostOwnSnapshot[hostId]
        val activeGroups = live?.groups ?: hostRelay.groups
        val hasCloudConfigured = if (activeGroups != null) {
            activeGroups.isNotEmpty()
        } else {
            !hostRelay.isOwn(main, isOfficial)
        }
        if (!hasCloudConfigured) return false
        if (policy == DataLaneRelayPolicy.NO_COMMUNITY &&
            activeGroups != null &&
            RelayGroup.OFFICIAL !in activeGroups
        ) {
            return false
        }
        val (hasFreshToken, tokenGroups) = mutex.withLock {
            val current = mainGrantLocked()
            val fresh = current != null && (current.expiresAtMs - grantTimeLocked()) > timing.renewMs
            fresh to current?.relayGroups
        }
        if (hasFreshToken &&
            policy == DataLaneRelayPolicy.NO_COMMUNITY &&
            tokenGroups != null &&
            RelayGroup.OFFICIAL !in tokenGroups
        ) {
            return false
        }
        return true
    }

    /**
     * Lightweight, non-network check for whether [hostId] has any self-hosted or potentially
     * permitted cloud relays under [policy]. Used before Stage 1 direct dialing so direct probe
     * timeout capping does not block on a cloud token exchange.
     */
    suspend fun hasPotentialDataLaneRelays(
        hostId: String,
        hostRelay: HostRelay,
        includeOfficial: Boolean,
        policy: DataLaneRelayPolicy,
        routePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
    ): Boolean {
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it) }
        if (resolvedOwnEndpointsSync(hostId, hostRelay, isOfficial).any { allowsOwnRelay(it.url) }) {
            return true
        }
        if (!mayHaveCloudDataLaneRelays(hostId, hostRelay, includeOfficial, policy)) {
            return false
        }
        val hasValidToken = mutex.withLock { hasRelayTokenLocked() }
        if (!hasValidToken) {
            return true
        }
        return rankedDataLaneEndpoints(
            hostId = hostId,
            hostRelay = hostRelay,
            includeOfficial = includeOfficial,
            policy = policy,
            routePreference = routePreference,
        ).endpoints.isNotEmpty()
    }

    private suspend fun orderEndpointsLocked(
        hostId: String,
        candidates: List<RelayEndpoint>,
        effective: EffectiveRelayPolicy,
    ): List<RelayEndpoint> = mutex.withLock {
        val now = nowMs()
        val normalizedMain = Relay.origin(main) ?: main
        val liveOwns = hostOwnState[hostId]?.owns.orEmpty()

        fun healthTier(ep: RelayEndpoint): Int = when {
            isDrainedLocked(ep.origin, now) -> 2
            isCoolingDownLocked(ep.origin, now) -> 1
            else -> 0
        }

        /** What a round trip takes through the relay to the host, and to the relay alone. */
        fun roundTrips(ep: RelayEndpoint): Pair<Int?, Int?> {
            val device: Int?
            val hostLeg: Int?
            if (!ep.sendsToken) {
                device = ownTimes[ep.origin]?.rtt
                hostLeg = liveOwns.firstOrNull { it.url == ep.origin }?.rtt
            } else {
                device = waitLocked(ep.origin)
                hostLeg = legsLocked(hostId)?.firstOrNull { it.region.origin == ep.origin }?.hostRtt
            }
            return (if (device != null && hostLeg != null) device + hostLeg else null) to device
        }

        /** Set for a relay that may be moved to, so not for one being drained. */
        fun knownRtt(ep: RelayEndpoint): Int? = if (healthTier(ep) < 2) roundTrips(ep).first else null

        fun scores(ep: RelayEndpoint): Triple<Double?, Double?, Double> {
            val penalty = if (ep.sendsToken) {
                maxOf(0, verifiedRegionLocked(ep.origin)?.penaltyMs ?: ep.penaltyMs).toDouble()
            } else {
                0.0
            }
            val failPenalty = PathTimes.failurePenalty(recentFailureCountLocked(ep.origin, now))
            val (full, device) = roundTrips(ep)
            val handicap = if (ep.startsLate) RelayRegions.SPONSOR_HANDICAP_MS else 0
            val fullScore = full?.let { PathTimes.effectiveRtt((it + handicap).toDouble()) + penalty + failPenalty }
            val deviceScore = device?.let { PathTimes.effectiveRtt((it + handicap).toDouble()) + penalty + failPenalty }
            return Triple(fullScore, deviceScore, penalty + failPenalty)
        }

        fun compareHealthAndScore(lhsIdx: Int, lhs: RelayEndpoint, rhsIdx: Int, rhs: RelayEndpoint): Int {
            val lt = healthTier(lhs)
            val rt = healthTier(rhs)
            if (lt != rt) return lt.compareTo(rt)
            val (laFull, laDev, laUnknown) = scores(lhs)
            val (rbFull, rbDev, rbUnknown) = scores(rhs)
            return when {
                laFull != null && rbFull != null && laFull != rbFull -> laFull.compareTo(rbFull)
                laFull == null && rbFull != null -> 1
                laFull != null && rbFull == null -> -1
                laDev != null && rbDev != null && laDev != rbDev -> laDev.compareTo(rbDev)
                laDev == null && rbDev != null -> 1
                laDev != null && rbDev == null -> -1
                laUnknown != rbUnknown -> laUnknown.compareTo(rbUnknown)
                else -> lhsIdx.compareTo(rhsIdx)
            }
        }

        if (effective.mode == RelayRoutingMode.PRIORITY) {
            val pref = preference
            val preferredOfficialOrigin = if (pref is RelayPreference.Official) {
                officialOriginLocked(pref.id)?.let { Relay.origin(it) ?: it }
            } else {
                null
            }
            return@withLock candidates.withIndex().map { (idx, ep) ->
                val isOwn = !ep.sendsToken
                val hTier = healthTier(ep)
                val slotTier = slotTierIndex(ep.origin, isOwn = isOwn, order = effective.order)
                val origin = Relay.origin(ep.origin) ?: ep.origin
                val isMain = !isOwn && origin == normalizedMain
                val isPicked = !isOwn && origin == preferredOfficialOrigin
                val ranked = ep.copy(tier = slotTier, coolingDown = hTier > 0, isPicked = isPicked, rttMs = knownRtt(ep))
                Triple(idx, ranked, Pair(hTier, isMain))
            }.sortedWith { a, b ->
                val aHealth = a.third.first
                val bHealth = b.third.first
                if (aHealth != bHealth) return@sortedWith aHealth.compareTo(bHealth)
                val aSlot = a.second.tier ?: Int.MAX_VALUE
                val bSlot = b.second.tier ?: Int.MAX_VALUE
                if (aSlot != bSlot) return@sortedWith aSlot.compareTo(bSlot)
                if (preferredOfficialOrigin != null && a.second.sendsToken && b.second.sendsToken) {
                    if (a.second.isPicked != b.second.isPicked) return@sortedWith if (a.second.isPicked) -1 else 1
                }
                val aMain = a.third.second
                val bMain = b.third.second
                if (a.second.sendsToken && b.second.sendsToken && aMain != bMain) {
                    return@sortedWith if (aMain) 1 else -1
                }
                compareHealthAndScore(a.first, a.second, b.first, b.second)
            }.map { it.second }
        }

        val orderedAuto = candidates.withIndex().sortedWith { lhs, rhs ->
            compareHealthAndScore(lhs.index, lhs.value, rhs.index, rhs.value)
        }.map { (_, ep) ->
            ep.copy(tier = null, coolingDown = healthTier(ep) > 0, rttMs = knownRtt(ep))
        }

        when (val pref = preference) {
            RelayPreference.Automatic -> orderedAuto
            is RelayPreference.Own -> {
                if (!allowsOwnRelay(pref.origin)) return@withLock orderedAuto
                val idx = orderedAuto.indexOfFirst { !it.sendsToken && it.origin == pref.origin && !it.coolingDown }
                if (idx > 0) {
                    val copy = orderedAuto.toMutableList()
                    val chosen = copy.removeAt(idx)
                    copy.add(0, chosen)
                    copy
                } else {
                    orderedAuto
                }
            }
            is RelayPreference.Official -> {
                val targetOrigin = officialOriginLocked(pref.id)
                val idx = if (targetOrigin != null) {
                    orderedAuto.indexOfFirst { it.sendsToken && it.origin == targetOrigin && !it.coolingDown }
                } else {
                    orderedAuto.indexOfFirst { it.sendsToken && Relay.region(it.origin, main) == pref.id && !it.coolingDown }
                }
                if (idx > 0) {
                    val copy = orderedAuto.toMutableList()
                    val chosen = copy.removeAt(idx)
                    copy.add(0, chosen)
                    copy
                } else {
                    orderedAuto
                }
            }
        }
    }

    /**
     * Under host priority a healthy pick applies only when comparing a relay of equal or
     * lower priority. Initial dialing still follows the host's tier order.
     */
    suspend fun preferredOrigin(
        hostId: String,
        hostRelay: HostRelay?,
        includeOfficial: Boolean,
        routePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
        comparing: String? = null,
    ): String? {
        if (hostRelay == null) return null
        val effective = resolveEffectivePolicy(hostId, hostRelay, routePreference)
        if (routePreference == HostRelayPreference.FOLLOW &&
            effective.hasHostPolicy &&
            effective.mode == RelayRoutingMode.PRIORITY
        ) {
            if (comparing == null || preference !is RelayPreference.Official) return null
            val tier = slotTierIndex(comparing, isOwn = !isOfficialOrigin(comparing), order = effective.order)
            return rankedEndpoints(hostId, hostRelay, includeOfficial, checkingPick = true).firstOrNull {
                it.isPicked && !it.coolingDown && (it.tier ?: Int.MAX_VALUE) <= tier
            }?.origin
        }
        val isOfficial: (String) -> Boolean = { isOfficialOrigin(it) }
        val ownOrigins = resolvedOwnEndpointsSync(hostId, hostRelay, isOfficial)
            .map { Relay.origin(it.url) ?: it.url }
            .filter(allowsOwnRelay)
        val primaryOwn = ownOrigins.firstOrNull()
        if (routePreference is HostRelayPreference.PreferOwn) {
            val target = Relay.origin(routePreference.origin) ?: routePreference.origin
            if (target !in ownOrigins) return null
            return mutex.withLock {
                val now = nowMs()
                if (isDrainedLocked(target, now) || isCoolingDownLocked(target, now)) null else target
            }
        }
        if (routePreference == HostRelayPreference.OWN) {
            if (primaryOwn == null) return null
            return mutex.withLock {
                val now = nowMs()
                if (isDrainedLocked(primaryOwn, now) || isCoolingDownLocked(primaryOwn, now)) null else primaryOwn
            }
        }
        val officialAvailable = includeOfficial && hostRelay.hasCloudRelays(main, isOfficial)
        val officialOrigins: List<String> = if (officialAvailable) {
            val rankedOrigins = (ranked(hostId) ?: emptyList()).map { Relay.origin(it.origin) ?: it.origin }
            val namedOrigins = allowed(Relay.relays(hostRelay, main, null)).map { Relay.origin(it) ?: it }
            mutex.withLock { availableLocked((rankedOrigins + namedOrigins).distinct(), nowMs()) { it } }
        } else {
            emptyList()
        }

        if (routePreference == HostRelayPreference.PREFER_OFFICIAL) {
            val matching = officialOrigins.filter { cloudRelayTier(it) == CloudRelayTier.OFFICIAL }
            return mutex.withLock {
                val now = nowMs()
                matching.firstOrNull { !isDrainedLocked(it, now) && !isCoolingDownLocked(it, now) }
            }
        }
        if (routePreference == HostRelayPreference.PREFER_COMMUNITY) {
            val matching = officialOrigins.filter {
                val t = cloudRelayTier(it)
                t == CloudRelayTier.COMMUNITY || t == CloudRelayTier.MAIN
            }
            return mutex.withLock {
                val now = nowMs()
                matching.firstOrNull { !isDrainedLocked(it, now) && !isCoolingDownLocked(it, now) }
            }
        }

        return mutex.withLock {
            val now = nowMs()
            val resolved: String? = when (val pref = preference) {
                RelayPreference.Automatic -> null
                is RelayPreference.Own -> {
                    if (routePreference == HostRelayPreference.OFFICIAL && officialAvailable) {
                        null
                    } else {
                        val target = Relay.origin(pref.origin) ?: pref.origin
                        if (target in ownOrigins) target else null
                    }
                }
                is RelayPreference.Official -> {
                    if (!officialAvailable || officialOrigins.isEmpty()) {
                        null
                    } else {
                        val targetOrigin = officialOriginLocked(pref.id)?.let { Relay.origin(it) ?: it }
                        if (targetOrigin != null) {
                            officialOrigins.firstOrNull { it == targetOrigin }
                        } else {
                            officialOrigins.firstOrNull { Relay.region(it, main) == pref.id }
                        }
                    }
                }
            }
            if (resolved == null || isDrainedLocked(resolved, now) || isCoolingDownLocked(resolved, now)) {
                null
            } else {
                resolved
            }
        }
    }

    private fun officialOriginLocked(id: String): String? {
        if (id == "main") return main
        return list?.regionById(id)?.origin
            ?: knownByOrigin.values
                .filter { it.second.id == id }
                .maxByOrNull { it.first }
                ?.second
                ?.origin
    }

    /** Whether a connected `HostReach` satisfies the user's explicit node preference. */
    suspend fun matchesPreference(reach: HostReach, hostRelay: HostRelay?): Boolean = mutex.withLock {
        val relayReach = reach as? HostReach.Relay ?: return@withLock false
        val normalizedReach = Relay.origin(relayReach.origin) ?: relayReach.origin
        val normalizedMain = Relay.origin(main) ?: main
        val ownUrl = hostRelay?.ownEndpoint(main) { isOfficialOriginLocked(it) }?.url
            ?.let { Relay.origin(it) ?: it }
        val isOwn = relayReach.own ?: when {
            isOfficialOriginLocked(normalizedReach) -> false
            ownUrl != null -> ownUrl == normalizedReach
            !relayReach.region.isNullOrEmpty() -> false
            else -> Relay.isOwn(normalizedReach, main)
        }
        when (val pref = preference) {
            RelayPreference.Automatic -> false
            is RelayPreference.Own -> {
                val prefOrigin = Relay.origin(pref.origin) ?: pref.origin
                isOwn && normalizedReach == prefOrigin && ownUrl == prefOrigin && allowsOwnRelay(prefOrigin)
            }
            is RelayPreference.Official -> {
                if (isOwn) return@withLock false
                if (pref.id == "main") return@withLock normalizedReach == normalizedMain
                knownByOrigin[normalizedReach]?.second?.id == pref.id ||
                    (list?.regionById(pref.id)?.origin?.let { Relay.origin(it) ?: it } == normalizedReach) ||
                    Relay.region(normalizedReach, main) == pref.id
            }
        }
    }

    /**
     * Generates `relay.prefer` with the best healthy regional nodes by `effectiveRtt(deviceRtt) + penaltyMs`,
     * excluding regions in 15-minute repeated-failure cooldown (falling back if all active regions are
     * cooling down) and prioritizing the user's selected official region when healthy.
     * Never spends one of the regional slots on "main", which hosts already connect to directly.
     */
    suspend fun preferMessage(): JsonObject? = mutex.withLock {
        preferMessageLocked(nowMs())
    }

    /** Decide whether every alternative rests before splitting the two preference messages. */
    private fun preferenceRegionsLocked(sponsors: Boolean, now: Long): List<ListedRegion> {
        val active = list?.regions.orEmpty().filter {
            it.state == ListedRegion.State.ACTIVE && (proRelay || it.effectiveGroup != RelayGroup.OFFICIAL)
        } + usableSponsorsLocked()
        return availableLocked(active, now) { it.origin }.filter { it.isSponsor == sponsors }
    }

    private fun preferMessageLocked(now: Long): JsonObject? {
        if (!hasRelayTokenLocked()) return null
        val currentList = list ?: return null
        val signed = saved.signed ?: return null
        // Wait for the refreshed list when a peer already advanced the serial floor past our cached copy.
        if (currentList.serial < saved.serial) return null
        val normalizedMain = RelayRegions.normalizeOrigin(main) ?: main
        val regionalOnly = currentList.copy(
            regions = preferenceRegionsLocked(sponsors = false, now = now).filter { r ->
                r.id != "main" && (RelayRegions.normalizeOrigin(r.origin) ?: r.origin) != normalizedMain
            },
        )
        var selected = RelayRegions.fastest(
            list = regionalOnly,
            deviceRtt = { waitLocked(it.origin) },
            isCoolingDown = { isRepeatedFailureCoolingDownLocked(it.origin, now) },
        )
        val pref = preference
        if (pref is RelayPreference.Official && pref.id != "main") {
            val target = regionalOnly.regionById(pref.id)
            if (target != null &&
                target.state == ListedRegion.State.ACTIVE &&
                !isRepeatedFailureCoolingDownLocked(target.origin, now)
            ) {
                selected = (listOf(target.id) + selected.filter { it != target.id }).take(RelayRegions.PREFERRED)
            }
        }
        return if (selected.isEmpty()) null else RelayRegions.preferMessage(selected, signed)
    }

    /**
     * What this device tells a host that reads it, `relay.prefer-sponsor`: its fastest sponsor nodes and
     * its leg to each. While the user chose one of them the legs stay out, as `regions` then decides.
     */
    suspend fun preferSponsorMessage(): JsonObject? = mutex.withLock {
        val sponsors = sponsorList
        val signed = saved.sponsors
        if (!hasRelayTokenLocked() || !sponsorsOn || sponsors == null || signed == null) return@withLock null
        val now = nowMs()
        val currentList = sponsors.copy(regions = preferenceRegionsLocked(sponsors = true, now = now))
        var selected = RelayRegions.fastest(
            list = currentList,
            deviceRtt = { waitLocked(it.origin) },
            isCoolingDown = { isRepeatedFailureCoolingDownLocked(it.origin, now) },
        )
        val chosen = (preference as? RelayPreference.Official)?.let { currentList.regionById(it.id) }
        var legs: List<Pair<String, Int?>>? = null
        if (chosen?.state == ListedRegion.State.ACTIVE) {
            selected = (listOf(chosen.id) + selected.filter { it != chosen.id }).take(RelayRegions.PREFERRED)
        } else {
            legs = RelayRegions.legs(
                list = currentList,
                isTimed = { it.origin in times },
                deviceRtt = { waitLocked(it.origin) },
                isCoolingDown = { isRepeatedFailureCoolingDownLocked(it.origin, now) },
            )
        }
        if (selected.isEmpty()) null else RelayRegions.preferMessage(selected, signed, sponsors = true, legs = legs)
    }

    /** Only the attempt that sent the refused grant can identify it. Statistics may arrive much later. */
    suspend fun refusedNodeToken(origin: String, refused: String, generation: Long? = null) {
        mutex.withLock {
            if (!currentLoginLocked() || (generation != null && generation != activeGeneration)) return
            val id = Relay.nodeOfToken(refused) ?: return
            if (generation == null && verifiedRegionLocked(origin)?.id != id) return
            rememberRefusalLocked(refused)
            val held = relay
            if (held == null || held.nodeTokens[id]?.token != refused) {
                saveGrantLocked()
                return
            }
            grant = grant?.withTokens(held.copy(nodeTokens = held.nodeTokens - id))
            retireExchangeLocked()
            saveGrantLocked()
        }
        askNodeTokens()
    }

    /** Records an official relay dial outcome (including bare-IP pinned regions) into daily stats, cooldowns, and stale-list refresh. */
    suspend fun dialed(origin: String, attempt: RelayAttempt, official: Boolean? = null) {
        val normalized = Relay.origin(origin) ?: origin
        val isOfficial = official ?: mutex.withLock {
            isOfficialOriginLocked(normalized)
        }
        if (!isOfficial) return
        when (attempt) {
            RelayAttempt.ANSWERED, RelayAttempt.REFUSED_NODE_TOKEN -> return
            RelayAttempt.JOINED -> {
                countStat(normalized) { stats, id, now -> stats.connected(id, ok = true, atMs = now, zone = zone) }
                mutex.withLock {
                    if (normalized != normalizedOrigin(main) && isOfficialOriginLocked(normalized)) {
                        saveHistoryLocked(history.joined(normalized, nowMs()))
                        scheduleRetriesLocked()
                    }
                }
            }
            RelayAttempt.UNREACHABLE -> {
                countStat(normalized) { stats, id, now -> stats.connected(id, ok = false, atMs = now, zone = zone) }
                failed(normalized)
                failed()
            }
        }
    }

    /** Marks a relay origin as draining for 2 minutes; refreshes the official list only for official origins. */
    suspend fun drained(origin: String) {
        val normalized = Relay.origin(origin) ?: origin
        val isOfficial = mutex.withLock {
            drainedUntilMs[normalized] = nowMs() + timing.drainedMs
            isOfficialOriginLocked(normalized)
        }
        if (isOfficial) {
            failed()
        }
    }

    /** Looks up a human-readable region name by relay origin; returns null for the main relay or unknown origins. */
    suspend fun name(origin: String): String? = mutex.withLock {
        val normalizedMain = RelayRegions.normalizeOrigin(main) ?: main
        val normalizedOrigin = RelayRegions.normalizeOrigin(origin) ?: origin.trim()
        if (normalizedOrigin == normalizedMain) null else knownByOrigin[normalizedOrigin]?.second?.name
    }

    /** Returns a UI snapshot of official regions, known forwarded regions, own relays, latencies, and preference. */
    suspend fun snapshot(): Snapshot = mutex.withLock {
        val activeRegions = (list?.regions ?: emptyList()).mapNotNull { r ->
            val norm = Relay.origin(r.origin) ?: r.origin
            val latest = knownByOrigin[norm]?.second ?: r
            latest.takeIf { it.state == ListedRegion.State.ACTIVE && (proRelay || it.effectiveGroup != RelayGroup.OFFICIAL) }
        }
        val rtts = LinkedHashMap<String, Int>()
        for ((origin, sample) in times) {
            if (sample.rtt != null) rtts[origin] = sample.rtt
        }
        val normalizedMain = RelayRegions.normalizeOrigin(main) ?: main
        val ownRtts = LinkedHashMap<String, Int>()
        for ((origin, sample) in ownTimes) {
            if (sample.rtt != null) ownRtts[origin] = sample.rtt
        }
        val namesMap = LinkedHashMap<String, String>()
        val localizedNamesMap = LinkedHashMap<String, Map<String, String>>()
        val knownRegionsList = ArrayList<ListedRegion>(knownByOrigin.size)
        for ((origin, entry) in knownByOrigin) {
            val region = entry.second
            knownRegionsList.add(region)
            val normalizedOrigin = RelayRegions.normalizeOrigin(origin) ?: origin
            if (normalizedOrigin != normalizedMain) {
                namesMap[origin] = region.name
                if (region.names.isNotEmpty()) localizedNamesMap[origin] = region.names
            }
        }
        val visible = activeRegions + usableSponsorsLocked()
        val desktop = rankedRdRegionsLocked().filter { region ->
            visible.singleOrNull { it.id == region.id } == region
        }
        Snapshot(
            regions = visible,
            roundTrips = rtts,
            ownRoundTrips = ownRtts,
            names = namesMap,
            localizedNames = localizedNamesMap,
            serial = list?.serial,
            knownRegions = knownRegionsList,
            preference = preference,
            rdRegionIds = desktop.map { it.id },
        )
    }

    private fun currentLoginLocked(): Boolean = scope.isActive && active && activeSession == accountSession() &&
        activeAccount == rdAccount() && activeOwner === relayAccount?.reportOwners?.value

    private fun grantTimeLocked(): Long =
        if (currentLoginLocked()) grant?.checkedTime(nowMs(), elapsedMs(), bootId()) ?: Long.MAX_VALUE else Long.MAX_VALUE

    private fun mainGrantLocked(): RelayToken? = relay?.takeIf { it.token.isNotEmpty() && it.deadlineMs > grantTimeLocked() }

    private fun readyForDialLocked(current: RelayToken? = mainGrantLocked()): RelayToken? {
        if (current == null) return null
        if (current.expiresAtMs - grantTimeLocked() > timing.renewMs) return current
        // Legacy live responses keep their synchronous pre-expiry renewal.
        if (grant?.extended != true) return null
        renewInBackgroundLocked()
        return current
    }

    private fun hasRelayTokenLocked(): Boolean {
        val held = relay ?: return false
        val now = grantTimeLocked()
        return (held.token.isNotEmpty() && held.deadlineMs > now) ||
            held.nodeTokens.values.any { it.validUntilMs != null && it.deadlineMs > now }
    }

    private fun rememberMainLocked(token: String) {
        val key = fingerprint(token)
        if (key !in recentRelayTokens) {
            recentRelayTokens.addLast(key)
            while (recentRelayTokens.size > 4) recentRelayTokens.removeFirst()
        }
    }

    private fun fingerprint(token: String) = Base64Url.encode(CryptoPrimitives.sha256(token.encodeToByteArray()))

    private suspend fun saveGrantLocked(discard: Boolean = false) {
        val exhausted = relay?.token?.isEmpty() == true && !hasRelayTokenLocked()
        if (exhausted) grant = null
        syncRdLocked()
        syncWakeMirrorsLocked()
        val account = activeAccount ?: return
        val owner = activeOwner ?: return
        if (currentLoginLocked()) {
            if (grant != null || discard || exhausted) grantRevision++
            relayAccount?.keepRelay(owner, account, grant, nowMs(), elapsedMs(), refusedGrants.keys, discard || exhausted, bootId())
        }
    }

    private suspend fun forgetGrantLocked() {
        grant = null
        relayTokenJob = null
        saveGrantLocked(discard = true)
    }

    private fun retireExchangeLocked() {
        // Do not start a second background exchange before the first response arrives.
        if (grant?.extended == true && hasRelayTokenLocked()) relayTokenJob?.discardCredentials = true
        else relayTokenJob = null
    }

    /** A rejection retires the exact credential even when another socket won the race. */
    suspend fun refusedMainToken(refused: String, generation: Long? = null) = mutex.withLock {
        if (!currentLoginLocked() || (generation != null && generation != activeGeneration)) return@withLock
        if (rdCredential?.token == refused) {
            rdCredential = null
            syncRdLocked()
        }
        if (accessFingerprint == fingerprint(refused)) accessFingerprint = null
        if (refused != relay?.token && !refused.startsWith("kr1.") && fingerprint(refused) !in recentRelayTokens) return@withLock
        rememberRefusalLocked(refused)
        val matched = relay?.token == refused
        if (matched) {
            grant = grant?.without(refusedGrants.keys)
            retireExchangeLocked()
        }
        saveGrantLocked(discard = matched)
    }

    private fun rememberRefusalLocked(sent: String) = rememberRefusalsLocked(setOf(fingerprint(sent)))

    private fun rememberRefusalsLocked(refused: Set<String>, now: Long = elapsedMs()) {
        refusedGrants.entries.removeAll { it.value <= now }
        val until = now + RelayToken.MAX_LIFETIME_MS
        refused.forEach { refusedGrants[it] = until }
    }

    /** Re-check the login after opening a socket. A normal renewal may have replaced the token. */
    internal suspend fun mainTokenForSend(
        token: String,
        legacyDial: RelayToken? = null,
        mainDial: MainRelayPermit? = null,
        consumeLegacy: Boolean = true,
    ): String? = mutex.withLock {
        val key = fingerprint(token)
        when {
            key in refusedGrants -> null
            key in recentRelayTokens -> mainGrantLocked()?.token?.also {
                if (consumeLegacy) mainDial?.allows(token, activeGeneration, consume = true)
            } ?: when {
                !currentLoginLocked() || features?.contains(Relay.RELAY_TOKENS_FEATURE) == false -> null
                legacyDial === relay && legacyDial?.token == token -> token
                mainDial?.allows(token, activeGeneration, consumeLegacy) == true -> token
                else -> null
            }
            token.startsWith("kr1.") -> null
            relayAccount == null || (currentLoginLocked() && key == accessFingerprint) -> token
            else -> null
        }
    }

    /** A node's own later deadline can outlive the main credential. */
    private fun independentNodesLocked(current: RelayToken? = mainGrantLocked()): Boolean =
        current == null && hasRelayTokenLocked()

    suspend fun hasIndependentNodeToken(): Boolean = mutex.withLock {
        val independent = independentNodesLocked()
        if (independent) renewInBackgroundLocked()
        independent
    }

    /** A dial without a usable credential, and legacy synchronous renewal, never wait on backoff. */
    private fun renewalDeferredLocked(): Boolean =
        elapsedMs() < maxOf(renewAfterMs, serverRenewAfterMs) && grant?.extended == true && hasRelayTokenLocked()

    private fun recordRenewalLocked(success: Boolean) {
        if (grant?.extended != true || !hasRelayTokenLocked()) return
        renewalBackoffMs = when {
            success -> 0L
            renewalBackoffMs == 0L -> NODE_TOKENS_GAP_MS
            else -> minOf(2 * renewalBackoffMs, 10 * 60_000L)
        }
        renewAfterMs = elapsedMs() + maxOf(NODE_TOKENS_GAP_MS, renewalBackoffMs)
    }

    /** A user retry or a new network can bypass local delays, but not the service's Retry-After. */
    private fun retryRenewalLocked() {
        if (grant?.extended != true || !hasRelayTokenLocked() || relayTokenJob != null) return
        renewAfterMs = 0L
        nodeTokensAskedAtMs = null
        if (elapsedMs() < serverRenewAfterMs) return
        val current = mainGrantLocked()
        if (renewalBackoffMs > 0L || current == null || current.expiresAtMs - grantTimeLocked() <= timing.renewMs) {
            renewInBackgroundLocked(force = true)
        }
    }

    private fun renewInBackgroundLocked(force: Boolean = false) {
        if (relayTokenJob != null || renewalDeferredLocked()) return
        val generation = activeGeneration
        scope.launch { renewRelayToken(force, generation) }
    }

    internal suspend fun stable(origin: String, elapsedMs: Long) {
        mutex.withLock {
            val next = history.stable(normalizedOrigin(origin), elapsedMs)
            if (next == history) return
            saveHistoryLocked(next)
            scheduleRetriesLocked()
        }
        emitChanged()
    }

    private fun saveHistoryLocked(next: RelayHistory) {
        history = next
        if (!historyWritable || writeRelayRest == null) return
        try {
            writeRelayRest(next.encode())
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A failed preference write must not prevent dialing.
        }
    }

    private fun cancelRetriesLocked() {
        for (retry in retries.values) retry.job?.cancel()
        retries.clear()
    }

    /** A saved address alone is never authority to contact a relay. */
    private fun retryEndpointLocked(origin: String): RelayEndpoint? {
        if (origin == normalizedOrigin(main)) return null
        // knownByOrigin deliberately retains removed entries for classifying old connections.
        // Retry only from the current signed lists, whose serials advance independently.
        val official = list?.takeIf { it.serial >= saved.serial }
            ?: verifiedForwardedLists.firstOrNull { it.serial >= saved.serial }
        val region = official?.regionByOrigin(origin)
            ?: sponsorList?.takeIf { it.serial >= saved.sponsorSerial }?.regionByOrigin(origin)
            ?: return null
        if (region.state != ListedRegion.State.ACTIVE || (region.isSponsor && !sponsorsOn) ||
            (!proRelay && region.effectiveGroup == RelayGroup.OFFICIAL)
        ) return null
        return RelayEndpoint(origin = region.origin, pin = region.pin)
    }

    /** One pending probe per node, independent of how many hosts use this service. */
    private fun scheduleRetriesLocked() {
        if (!active || !foreground) {
            cancelRetriesLocked()
            return
        }
        val now = nowMs()
        if (retryOnReturn) {
            retryOnReturn = false
            saveHistoryLocked(history.networkChanged(now))
        }
        for ((origin, retry) in retries.toMap()) {
            if (history.nodes[origin]?.until != retry.until || retryEndpointLocked(origin) != retry.endpoint) {
                retries.remove(origin)
                retry.job?.cancel()
            }
        }
        for ((origin, node) in history.nodes) {
            if (node.until <= 0 || origin in retries) continue
            val endpoint = retryEndpointLocked(origin) ?: continue
            val retry = Retry(endpoint, node.until)
            retries[origin] = retry
            retry.job = scope.launch {
                delay(retry.until - nowMs())
                retryNode(retry)
            }
        }
    }

    private suspend fun retryNode(retry: Retry) {
        val origin = retry.endpoint.origin
        fun current() = active && foreground && retries[origin] === retry &&
            history.nodes[origin]?.until == retry.until && retryEndpointLocked(origin) == retry.endpoint
        mutex.withLock {
            if (!current()) return
            if (nowMs() < retry.until) {
                retries.remove(origin)
                scheduleRetriesLocked()
                return
            }
        }
        // One answer, even a refusal, proves reachability. It is neither a join nor an RTT.
        val unreachable = try {
            currentCoroutineContext().ensureActive()
            fetcher.fetch(AccountHttpRequest(url = origin + Relay.PING_PATH, pin = retry.endpoint.pin, timeoutMs = 5_000L))
            false
        } catch (e: CancellationException) {
            throw e
        } catch (_: InstanceEgressBlockedException) {
            // Consume the due retry without a verdict. Leaving it pending would prolong the rest.
            // A subsequent dial still has to pass the socket guard.
            false
        } catch (_: Exception) {
            true
        }
        mutex.withLock {
            if (!current()) return
            retries.remove(origin)
            val next = history.retried(origin)
            saveHistoryLocked(if (unreachable) next.failed(origin, normalizedOrigin(main), nowMs()) else next)
            scheduleRetriesLocked()
        }
        emitChanged()
    }

    private fun rescheduleLocked() {
        scheduleRetriesLocked()
        tickerJob?.cancel()
        tickerJob = null
        if (!active || !foreground) return
        tickerJob = scope.launch {
            tick(reporting = false)
            delay(timing.firstReportMs)
            report()
            while (true) {
                delay(timing.checkMs)
                tick(reporting = true)
            }
        }
    }

    private suspend fun tick(reporting: Boolean) {
        coroutineScope {
            val featuresDeferred = async { readFeatures() }
            val tokenDeferred = async { relayTokenNow() }
            featuresDeferred.await()
            tokenDeferred.await()
        }
        val shouldReadList = mutex.withLock {
            features?.contains(Relay.REGIONS_FEATURE) != false
        }
        if (shouldReadList) {
            readList()
            if (exchangeRdToken != null) scope.launch { prepareDesktopCatalog() }
        }
        val ownRegions = mutex.withLock { list?.regions.orEmpty() + usableSponsorsLocked() }
        measure(ownRegions)
        if (reporting) {
            report()
        }
    }

    private suspend fun relayTokenNow(): String? {
        val (eligible, existingValid) = mutex.withLock {
            val explicitlyUnsupported = features?.let { Relay.RELAY_TOKENS_FEATURE !in it } == true
            val ok = currentLoginLocked() && !explicitlyUnsupported
            val current = mainGrantLocked()
            if (ok && current != null && grant?.extended == true) {
                if (current.expiresAtMs - grantTimeLocked() <= timing.renewMs) renewInBackgroundLocked()
                return current.token
            }
            if (ok && current == null && hasRelayTokenLocked()) {
                renewInBackgroundLocked()
                return null
            }
            val valid = if (current != null && (current.expiresAtMs - grantTimeLocked()) > timing.renewMs) current.token else null
            ok to valid
        }
        if (!eligible) return null
        if (existingValid != null) return existingValid
        return renewRelayToken()?.token
    }

    /**
     * Exchanges a short-lived relay token single-flight on [scope] (matching `readFeatures()` and
     * `YuyuAccount.accessTokenOrThrow()`), so cancelling or timing out a single channel dial
     * never aborts an in-flight `POST /api/v1/relay/token` exchange. With [force], a token that is
     * still good is exchanged too, for the node tokens that come with it.
     */
    private suspend fun renewRelayToken(
        force: Boolean = false,
        expectedGeneration: Long? = null,
        forDial: Boolean = false,
    ): RelayToken? {
        val job = mutex.withLock {
            if (expectedGeneration != null && expectedGeneration != activeGeneration) return null
            if (!currentLoginLocked() || features?.contains(Relay.RELAY_TOKENS_FEATURE) == false) return null
            val current = mainGrantLocked()
            // Restore may have finished between the first lookup and joining this exchange.
            if (forDial) {
                if (readyForDialLocked(current) != null || independentNodesLocked(current)) return null
            } else if (!force && current != null && (current.expiresAtMs - grantTimeLocked()) > timing.renewMs) {
                return current
            }
            val existing = relayTokenJob
            if (existing != null && existing.generation == activeGeneration &&
                (!existing.discardCredentials || hasRelayTokenLocked())
            ) {
                existing
            } else {
                if (renewalDeferredLocked()) return current.takeUnless { forDial }
                val gen = activeGeneration
                val owner = activeOwner
                val account = activeAccount
                val created = RelayExchange(gen)
                relayTokenJob = created
                scope.launch {
                    var result: RelayToken? = null
                    var changed = false
                    try {
                        var retryAfterMs: Long? = null
                        val fresh = try {
                            exchangeRelayToken()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: AccountServiceException) {
                            if (e.status == 429) retryAfterMs = e.retryAfterMs
                            null
                        } catch (_: Throwable) {
                            null
                        }
                        val refused = if (fresh != null && relayAccount != null && owner != null && account != null) {
                            relayAccount.refusedRelays(owner, account)
                        } else emptySet()
                        val settled = withContext(NonCancellable) {
                            mutex.withLock {
                                if (activeGeneration != gen || !currentLoginLocked() || !scope.isActive ||
                                    features?.contains(Relay.RELAY_TOKENS_FEATURE) == false
                                ) return@withLock null to false
                                // The server limit belongs to this login, independent of which grant survived.
                                retryAfterMs?.takeIf { it > 0 }?.let {
                                    serverRenewAfterMs = maxOf(serverRenewAfterMs, elapsedMs() + it)
                                }
                                if (relayTokenJob !== created) return@withLock null to false
                                relayTokenJob = null
                                if (created.discardCredentials) {
                                    recordRenewalLocked(success = fresh != null)
                                    return@withLock null to false
                                }
                                val hadValid = hasRelayTokenLocked()
                                val hadNodes = relay?.nodeTokens?.keys
                                val wall = nowMs()
                                val now = fresh?.serverTimeMs ?: wall
                                val elapsed = elapsedMs()
                                rememberRefusalsLocked(refused.orEmpty(), elapsed)
                                val latest = if (relayAccount != null) now + RelayToken.MAX_LIFETIME_MS else Long.MAX_VALUE
                                val next = fresh?.takeIf { refused != null }?.let { RelayGrant(it, wall, elapsed, bootId()) }
                                    ?.forExchange(grant, activeAccount.takeIf { relayAccount != null })
                                    ?.takeUnless { fingerprint(it.credentials.token) in refusedGrants }
                                if (next != null && next.credentials.deadlineMs in (now + 1)..latest) {
                                    val nodes = next.credentials.nodeTokens.filterValues {
                                        it.deadlineMs in (now + 1)..latest && fingerprint(it.token) !in refusedGrants
                                    }
                                    grant = next.withTokens(next.credentials.copy(nodeTokens = nodes))
                                    restored = false
                                    rememberMainLocked(next.credentials.token)
                                    recordRenewalLocked(success = true)
                                    saveGrantLocked()
                                } else if (hadValid) {
                                    recordRenewalLocked(success = false)
                                } else {
                                    if (grant != null) forgetGrantLocked()
                                    // Only the dial that requested a legacy grant may try the fresh response.
                                    // It is already expired by this clock, so never install or persist it.
                                    if (next != null && !next.extended && next.credentials.expiresAtMs in 1..now) {
                                        created.dialReady.complete(next.credentials)
                                    }
                                }
                                mainGrantLocked() to (hadValid != hasRelayTokenLocked() || hadNodes != relay?.nodeTokens?.keys)
                            }
                        }
                        result = settled.first
                        changed = settled.second
                    } finally {
                        withContext(NonCancellable) {
                            mutex.withLock {
                                if (relayTokenJob === created) relayTokenJob = null
                            }
                        }
                        created.dialReady.complete(null)
                        created.result.complete(result)
                    }
                    if (changed) emitChanged()
                }
                created
            }
        }
        return if (forDial) job.dialReady.await() else job.result.await()
    }

    private suspend fun startReadFeaturesAsync(): Job? = mutex.withLock {
        val lastAt = featuresAtMs
        val now = nowMs()
        val gap = if (features == null) minOf(timing.retryGapMs, FEATURES_FAILURE_RETRY_MS) else timing.checkMs
        if (lastAt != null && (now - lastAt) < gap) return@withLock null
        featuresJob?.takeIf { it.isActive } ?: scope.launch {
            val resp = try {
                fetcher.fetch(
                    AccountHttpRequest(
                        url = main + Relay.INFO_PATH,
                        method = "GET",
                        headers = mapOf("Accept" to "application/json"),
                        timeoutMs = INFO_TIMEOUT_MS,
                    ),
                )
            } catch (_: Throwable) {
                null
            }
            val parsed = if (resp != null && resp.statusCode == 200) {
                RelayInfo.fromJsonBytes(resp.body)?.features
            } else {
                null
            }
            mutex.withLock {
                if (parsed != null) {
                    val unsupported = features?.contains(Relay.RELAY_TOKENS_FEATURE) == false
                    features = parsed
                    if (Relay.RELAY_TOKENS_FEATURE !in parsed) {
                        // A feature list is not a rejection. Stop using the grant but keep the copy.
                        grant = null
                        relayTokenJob = null
                        syncWakeMirrorsLocked()
                    } else if (unsupported) {
                        needsRestore = true
                        restoreLaterLocked()
                    }
                    syncRdLocked()
                }
                featuresAtMs = nowMs()
                featuresJob = null
            }
        }.also { featuresJob = it }
    }

    private suspend fun readFeatures() {
        startReadFeaturesAsync()?.join()
    }

    private suspend fun readList(): Boolean {
        val job = mutex.withLock {
            readingJob?.takeIf { it.isActive } ?: run {
                lastReadMs = nowMs()
                scope.async { fetchList() }.also { readingJob = it }
            }
        }
        job.join()
        return !job.isCancelled && job.await()
    }

    private enum class CatalogRead { ACCEPTED, UNAVAILABLE, INVALID }

    /** Mirrors can supply ordinary routes. Only a successful main read authorizes a new viewer. */
    private suspend fun fetchList(): Boolean {
        val mainHeaders = LinkedHashMap<String, String>()
        var ordinary: String? = null
        mainHeaders["Accept"] = "application/json"
        val (mirrors, login, generation) = mutex.withLock {
            syncRdLocked()
            val login = rdLogin
            val etag = if (login != null) login.etag else saved.etag
            // Without a sponsors' list yet, the answer is read whole.
            if (etag != null && list != null && (sponsorList != null || !YuyuBrand.SPONSOR_NODES)) {
                mainHeaders["If-None-Match"] = etag
            }
            // The main relay alone hears who asks, to order the list for the account's plan.
            ordinary = mainGrantLocked()?.token
            val credential = ordinary ?: rdCredential?.takeIf { login != null && it.expiresAtMs > nowMs() }?.token
            credential?.let { mainHeaders["Authorization"] = "Bearer $it" }
            Triple(regionMirrorsLocked(), login, activeGeneration)
        }
        try {
            when (tryFetchListFrom(
                origin = main, pin = null, headers = mainHeaders, saveEtag = true,
                login = login, generation = generation, ordinary = ordinary,
            )) {
                CatalogRead.ACCEPTED -> return true
                CatalogRead.UNAVAILABLE -> Unit
                CatalogRead.INVALID -> mutex.withLock { if (rdLogin === login) clearRdViewLocked() }
            }
            // Fall back to cached active regional mirrors (with verified SPKI pins) when main fails.
            val mirrorHeaders = mapOf("Accept" to "application/json")
            for (mirror in mirrors) {
                if (tryFetchListFrom(
                        origin = mirror.origin,
                        pin = mirror.pin,
                        headers = mirrorHeaders,
                        saveEtag = false,
                    ) == CatalogRead.ACCEPTED
                ) break
            }
            return false
        } finally {
            mutex.withLock { readingJob = null }
        }
    }

    /** The initial request may sit in DNS, TLS or the connection pool while its grant rotates. */
    private suspend fun fetchMain(
        request: AccountHttpRequest,
        offered: String,
        generation: Long,
    ): Pair<AccountHttpResponse, String> {
        suspend fun credential(): String? = mutex.withLock {
            if (generation != activeGeneration || !currentLoginLocked() || !allowActivation() ||
                fingerprint(offered) in refusedGrants
            ) return@withLock null
            mainGrantLocked()?.token
        }
        var sent = credential() ?: throw ProtocolException("Relay no longer authorized")
        val response = fetcher.fetch(request.copy(
            headers = request.headers + ("Authorization" to "Bearer $sent"),
            beforeRelayWrite = { credential()?.also { sent = it } },
        ))
        if (response.statusCode == 401 || response.statusCode == 403) {
            withContext(NonCancellable) { refusedMainToken(sent, generation) }
        }
        return response to "Bearer $sent"
    }

    private suspend fun tryFetchListFrom(
        origin: String,
        pin: String?,
        headers: Map<String, String>,
        saveEtag: Boolean,
        login: RdLogin? = null,
        generation: Long? = null,
        ordinary: String? = null,
    ): CatalogRead {
        val (resp, authorization) = try {
            val request = AccountHttpRequest(
                url = origin + Relay.REGIONS_PATH,
                method = "GET",
                headers = headers,
                timeoutMs = if (saveEtag) null else INFO_TIMEOUT_MS,
                pin = pin,
            )
            if (ordinary != null && generation != null) fetchMain(request, ordinary, generation)
            else fetcher.fetch(request) to headers["Authorization"]
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            return CatalogRead.UNAVAILABLE
        }
        if (saveEtag && ordinary == null && resp.statusCode in listOf(401, 403)) {
            headers["Authorization"]?.removePrefix("Bearer ")?.let { refusedMainToken(it, generation) }
        }
        if (resp.statusCode == 429 || resp.statusCode in 500..599) return CatalogRead.UNAVAILABLE
        val etag = resp.headers.entries.firstOrNull { it.key.equals("ETag", ignoreCase = true) }?.value
        if (saveEtag && resp.statusCode == 304) {
            return mutex.withLock {
                syncRdLocked()
                val sent = headers["If-None-Match"]
                if (login != null && rdLogin === login &&
                    (sent == null || sent != login.etag || (etag != null && etag != sent))
                ) clearRdViewLocked()
                // A peer can advance the serial while this conditional request is in flight.
                // Keep the old routes for dialing, but try the mirrors for a current signed list.
                val current = list
                if (current == null || current.serial < saved.serial) CatalogRead.INVALID else CatalogRead.ACCEPTED
            }
        }
        if (resp.statusCode != 200) return CatalogRead.INVALID
        val json = try {
            strictJson.parseToJsonElement(resp.body.toString(Charsets.UTF_8))
        } catch (_: Throwable) {
            return CatalogRead.INVALID
        }
        // Taken first and apart, so that neither list costs the other when it is bad.
        if (saveEtag && mutex.withLock { rdLogin !== login }) return CatalogRead.ACCEPTED
        val offered = (json as? JsonObject)?.get("sponsors")
        val sponsors = takeSponsors(offered, fromMirror = !saveEtag, authorization = authorization)
        val sponsorsGood = !YuyuBrand.SPONSOR_NODES || offered == null || sponsors != null
        val signed = SignedRegionList.fromJson(json) ?: return CatalogRead.INVALID
        val verified = RelayRegions.verify(signed, main, keys) ?: return CatalogRead.INVALID

        val (accepted, changed, ownRegions) = mutex.withLock {
            syncRdLocked()
            if (saveEtag && rdLogin !== login) return@withLock Triple(true, false, emptyList())
            if (verified.serial < saved.serial) return@withLock Triple(false, false, emptyList())
            saved.serial = verified.serial
            val same = saved.signed == signed
            list = verified
            saved.signed = signed
            saved.etag = etag.takeIf { saveEtag && sponsorsGood }
            if (saveEtag && login != null) {
                val current = sponsors?.takeIf { it.serial >= saved.sponsorSerial }
                val before = login.regions
                login.regions = current?.regions.orEmpty().filter { region ->
                    val marker = region.rd ?: return@filter false
                    val dedicated = region.rdOrigin(marker)
                    verified.regions.none { it.id == region.id || it.origin == region.origin || it.origin == dedicated }
                }
                login.etag = etag?.takeIf { current != null && RD_ETAG.matches(it) }
                syncRdLocked()
                if (before != login.regions) emitChanged()
            }
            var knownChanged = false
            for (r in verified.regions) {
                if (rememberKnownRegionLocked(r, verified.serial)) knownChanged = true
            }
            val refsRefreshed = refreshHostRegionRefsLocked()
            scheduleRetriesLocked()
            syncWakeMirrorsLocked()
            saveLocked()
            Triple(true, !same || knownChanged || refsRefreshed, verified.regions)
        }
        if (!accepted) return CatalogRead.INVALID
        if (changed) {
            emitChanged()
            scope.launch { measure(ownRegions, all = true) }
        }
        return CatalogRead.ACCEPTED
    }

    /** Only return the verified sponsors from this exact response, never a cached substitute. */
    private suspend fun takeSponsors(json: JsonElement?, fromMirror: Boolean, authorization: String?): RegionList? {
        if (!YuyuBrand.SPONSOR_NODES || json == null) return null
        val signed = SignedRegionList.fromJson(json) ?: return null
        val verified = RelayRegions.verify(signed, main, keys, sponsors = true) ?: return null
        val changed = mutex.withLock {
            if (verified.serial < saved.sponsorSerial) return null
            if (fromMirror && verified.serial > saved.sponsorSerial) narrowRdViewLocked(verified)
            val authenticated = !fromMirror && mainGrantLocked() != null && authorization == "Bearer ${relay?.token}"
            val view = if (authenticated) verified else verified.withoutProRouting()
            val same = sponsorList == view && saved.sponsors == signed
            saved.sponsorSerial = verified.serial
            saved.sponsors = signed
            sponsorList = view
            for (r in verified.regions) rememberKnownRegionLocked(r, verified.serial)
            scheduleRetriesLocked()
            saveLocked()
            !same
        }
        if (changed) {
            emitChanged()
            scope.launch { measure(mutex.withLock { usableSponsorsLocked() }, all = true) }
        }
        return verified
    }

    private fun regionMirrorsLocked(): List<ListedRegion> {
        val normalizedMain = RelayRegions.normalizeOrigin(main) ?: main
        val candidates = ArrayList<ListedRegion>()
        val seen = HashSet<String>()
        for (r in list?.regions.orEmpty()) {
            val norm = RelayRegions.normalizeOrigin(r.origin) ?: r.origin
            val latest = knownByOrigin[norm]?.second ?: r
            if (latest.state == ListedRegion.State.ACTIVE && norm != normalizedMain && seen.add(norm)) {
                candidates.add(latest)
            }
        }
        for ((_, entry) in knownByOrigin) {
            val r = entry.second
            if (r.isSponsor) continue
            val norm = RelayRegions.normalizeOrigin(r.origin) ?: r.origin
            if (r.state == ListedRegion.State.ACTIVE && norm != normalizedMain && seen.add(norm)) {
                candidates.add(r)
            }
        }
        val now = nowMs()
        data class MirrorEntry(
            val region: ListedRegion,
            val tier: Int,
            val score: Double?,
            val unknownPenalty: Double,
            val order: Int,
        )
        if (!proRelay) candidates.removeAll { it.effectiveGroup == RelayGroup.OFFICIAL }
        return candidates.mapIndexed { order, region ->
            val penalty = maxOf(0, region.penaltyMs).toDouble()
            val failPenalty = PathTimes.failurePenalty(recentFailureCountLocked(region.origin, now))
            val score = times[region.origin]?.rtt?.let {
                PathTimes.effectiveRtt(it.toDouble()) + penalty + failPenalty
            }
            val tier = when {
                isDrainedLocked(region.origin, now) -> 2
                isCoolingDownLocked(region.origin, now) -> 1
                else -> 0
            }
            MirrorEntry(region, tier, score, penalty + failPenalty, order)
        }.sortedWith { a, b ->
            when {
                a.tier != b.tier -> a.tier.compareTo(b.tier)
                a.score != null && b.score != null && a.score != b.score -> a.score.compareTo(b.score)
                a.score == null && b.score != null -> 1
                a.score != null && b.score == null -> -1
                a.unknownPenalty != b.unknownPenalty -> a.unknownPenalty.compareTo(b.unknownPenalty)
                else -> a.order.compareTo(b.order)
            }
        }.map { it.region }
    }

    private fun normalizedOrigin(origin: String): String = Relay.origin(origin) ?: origin

    private fun verifiedRegionLocked(origin: String): ListedRegion? {
        val normalized = RelayRegions.normalizeOrigin(origin) ?: origin.trim()
        if (normalized.isEmpty()) return null
        return knownByOrigin[normalized]?.second ?: list?.regionByOrigin(normalized)
    }

    private fun regionPenaltyLocked(origin: String): Int {
        val normalized = normalizedOrigin(origin)
        if (!isOfficialOriginLocked(normalized)) return 0
        return maxOf(0, verifiedRegionLocked(normalized)?.penaltyMs ?: 0)
    }

    private fun withLatestRoutingLocked(regions: List<HostLegRegion>): List<HostLegRegion> =
        regions.map { leg ->
            val penalty = verifiedRegionLocked(leg.region.origin)?.penaltyMs ?: leg.region.penaltyMs
            val pool = proPoolLocked(leg.region)
            if (penalty != leg.region.penaltyMs || pool != leg.region.proPool) {
                leg.copy(region = leg.region.copy(penaltyMs = penalty, proPool = pool))
            } else {
                leg
            }
        }

    private fun retainedFailuresLocked(origin: String, now: Long): List<Long> {
        val normalized = normalizedOrigin(origin)
        val existing = regionFailures[normalized] ?: return emptyList()
        return existing.filter { recorded ->
            val age = now - recorded
            age in 0L..PathTimes.REPEATED_FAILURE_COOLDOWN_MS
        }
    }

    private fun recentFailureCountLocked(origin: String, now: Long): Int =
        retainedFailuresLocked(origin, now).count { recorded ->
            val age = now - recorded
            age in 0L..PathTimes.FAILURE_WINDOW_MS
        }

    private fun isRepeatedFailureCoolingDownLocked(origin: String, now: Long): Boolean {
        val normalized = normalizedOrigin(origin)
        val until = regionRepeatedCooldownUntil[normalized] ?: return false
        return now < until
    }

    private fun isCoolingDownLocked(origin: String, now: Long): Boolean {
        if (isRepeatedFailureCoolingDownLocked(origin, now)) return true
        val last = retainedFailuresLocked(origin, now).lastOrNull() ?: return false
        val age = now - last
        return age in 0L until PathTimes.RECENT_DROP_COOLDOWN_MS
    }

    private fun isOfficialOriginLocked(origin: String): Boolean {
        val normalized = Relay.origin(origin) ?: origin
        return Relay.isTrusted(normalized, main) || normalized in knownByOrigin
    }

    private fun isDrainedLocked(origin: String, now: Long): Boolean {
        val normalized = Relay.origin(origin) ?: origin
        return (drainedUntilMs[normalized] ?: Long.MIN_VALUE) > now
    }

    private fun rememberKnownRegionLocked(region: ListedRegion, serial: Int): Boolean {
        val normalized = Relay.origin(region.origin) ?: region.origin
        val existing = knownByOrigin[normalized]
        // The two lists count their serials apart, and an official region is no sponsor's.
        if (existing != null) {
            if (existing.second.isSponsor == region.isSponsor) {
                if (serial < existing.first) return false
            } else if (region.isSponsor) {
                return false
            }
        }
        if (region.isSponsor) sponsorOrigins.add(normalized) else sponsorOrigins.remove(normalized)
        knownOfficialOrigins.add(normalized)
        val effectiveGroup = region.effectiveGroup
        if (effectiveGroup != null) {
            knownRegionGroups[normalized] = effectiveGroup
        } else {
            knownRegionGroups.remove(normalized)
        }
        val next = serial to region
        return knownByOrigin.put(normalized, next) != next
    }

    private fun refreshHostRegionRefsLocked(): Boolean {
        var changedAny = false
        for ((hostId, legs) in hosts) {
            var hostChanged = false
            val refreshed = legs.map { leg ->
                val normalized = Relay.origin(leg.region.origin) ?: leg.region.origin
                val latest = knownByOrigin[normalized]?.second
                if (latest != null && latest != leg.region) {
                    hostChanged = true
                    leg.copy(region = latest)
                } else {
                    leg
                }
            }
            if (hostChanged) {
                hosts[hostId] = refreshed
                bumpHostRegionVersionLocked(hostId)
                changedAny = true
            }
        }
        if (pendingSeededOrigins.isNotEmpty()) {
            val iter = pendingSeededOrigins.entries.iterator()
            while (iter.hasNext()) {
                val (hostId, pendingOrigins) = iter.next()
                val existing = hosts[hostId].orEmpty()
                val merged = ArrayList<HostLegRegion>(existing.size + pendingOrigins.size)
                val seen = HashSet<String>()
                val resolvedOrigins = ArrayList<String>()
                for (origin in pendingOrigins) {
                    val region = knownByOrigin[origin]?.second ?: list?.regionByOrigin(origin)
                    if (region != null) {
                        resolvedOrigins.add(origin)
                        // As in seedHostRegions: a sponsor node comes only from the host's own list.
                        if (!region.isSponsor && region.state == ListedRegion.State.ACTIVE && seen.add(region.origin)) {
                            val prevRtt = existing.firstOrNull { it.region.origin == region.origin }?.hostRtt
                            merged.add(HostLegRegion(region = region, hostRtt = prevRtt))
                        }
                    }
                }
                for (entry in existing) {
                    if (seen.add(entry.region.origin)) {
                        merged.add(entry)
                    }
                }
                for (resolved in resolvedOrigins) {
                    pendingOrigins.remove(resolved)
                }
                if (pendingOrigins.isEmpty()) {
                    iter.remove()
                }
                if (merged.isNotEmpty() && merged != existing) {
                    hosts[hostId] = merged
                    bumpHostRegionVersionLocked(hostId)
                    changedAny = true
                }
            }
        }
        return changedAny
    }

    private suspend fun verifyForwarded(signed: SignedRegionList): VerifiedForward? {
        val verified = RelayRegions.verify(signed, main, keys) ?: return null
        val (result, needRefresh) = mutex.withLock {
            if (verified.serial < saved.serial) return null
            var stateChanged = false
            saved.serial = verified.serial
            for (r in verified.regions) {
                if (rememberKnownRegionLocked(r, verified.serial)) stateChanged = true
            }
            val nextForwarded = buildList(minOf(MAX_FORWARDED_LISTS, saved.forwarded.size + 1)) {
                add(signed)
                for (existing in saved.forwarded) {
                    if (size >= MAX_FORWARDED_LISTS) break
                    if (existing != signed && existing.payload != signed.payload) {
                        add(existing)
                    }
                }
            }
            if (saved.forwarded != nextForwarded) {
                saved.forwarded = nextForwarded
            }
            verifiedForwardedLists.removeAll { it.serial == verified.serial && it.stun == verified.stun }
            verifiedForwardedLists.add(0, verified)
            verifiedForwardedLists.sortByDescending { it.serial }
            while (verifiedForwardedLists.size > MAX_FORWARDED_LISTS) {
                verifiedForwardedLists.removeAt(verifiedForwardedLists.lastIndex)
            }
            if (refreshHostRegionRefsLocked()) stateChanged = true
            scheduleRetriesLocked()
            syncWakeMirrorsLocked()
            val cur = list
            val refresh = cur == null || verified.serial > cur.serial
            if (refresh) clearRdViewLocked()
            if (refresh && saved.etag != null) {
                saved.etag = null
            }
            saveLocked()
            VerifiedForward(list = verified, stateChanged = stateChanged) to refresh
        }
        if (needRefresh) failed()
        return result
    }

    private suspend fun ping(endpoint: RelayEndpoint, warmUp: Boolean = true): Int? {
        // A paired computer can announce a relay directly, after the last discovery.
        fun permitted() = endpoint.sendsToken || allowsOwnRelay(endpoint.origin)
        if (!permitted()) return null
        return if (pinger == null) defaultPing(endpoint, warmUp, ::permitted) else pinger(endpoint)
    }

    private fun waitLocked(origin: String): Int? = RelayRegions.wait(times[origin]?.rtt, waits[origin])

    private suspend fun measure(regions: List<ListedRegion>, all: Boolean = false) {
        measureOnce(regions, all)
        measureWaits(regions)
    }

    private suspend fun measureWaits(regions: List<ListedRegion>) {
        // A new list, a manual measurement and a tick can overlap. Claim each origin only once.
        val (generation, due) = mutex.withLock {
            if (!active || !foreground || cellularOnly != false) return
            val now = nowMs()
            val due = regions.distinctBy { it.origin }.filter {
                (proRelay || it.effectiveGroup != RelayGroup.OFFICIAL) && !isBarred(it.origin) && it.origin !in measuring &&
                    times[it.origin]?.rtt != null && (waitsDue[it.origin] ?: Long.MIN_VALUE) <= now
            }
            for (region in due) waitsDue[region.origin] = Long.MAX_VALUE
            waitGeneration to due
        }
        if (due.isNotEmpty()) scope.launch {
            val changed = due.map { region ->
                async { waitSlots.withPermit { timeWaits(region, generation) } }
            }.awaitAll()
            if (changed.any { it }) emitChanged()
        }
    }

    private suspend fun timeWaits(region: ListedRegion, generation: Long): Boolean {
        fun allowed() = active && foreground && cellularOnly == false && generation == waitGeneration && !isBarred(region.origin)
        val took = ArrayList<Double>(PathTimes.WAITS_LEAST)
        val origin = region.origin
        try {
            repeat(PathTimes.WAITS_LEAST) {
                delay(WAITS_GAP_MS)
                if (!mutex.withLock { allowed() }) return false
                val ms = try {
                    ping(region.endpoint, warmUp = false)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    null
                } ?: return false
                took.add(ms.toDouble())
            }
            val known = roundTrips(took)
            return mutex.withLock {
                if (!allowed()) return@withLock false
                val before = waitLocked(origin)
                waits[origin] = known
                waitsDue[origin] = nowMs() + timing.measureEveryMs
                waitLocked(origin) != before
            }
        } finally {
            withContext(NonCancellable) {
                mutex.withLock {
                    if (generation == waitGeneration && waitsDue[origin] == Long.MAX_VALUE) {
                        waitsDue[origin] = nowMs() + timing.retryMeasureMs
                    }
                }
            }
        }
    }

    private suspend fun measureOnce(regions: List<ListedRegion>, all: Boolean) {
        val due = mutex.withLock {
            if (!active || !foreground) return
            val now = nowMs()
            val filtered = regions.distinctBy { it.origin }.filter { region ->
                if (!proRelay && region.effectiveGroup == RelayGroup.OFFICIAL) return@filter false
                if (region.origin in measuring) return@filter false
                val last = times[region.origin]
                val cooldown = if (last?.rtt == null) timing.retryMeasureMs else timing.measureEveryMs
                if (last == null || all) true else (now - last.atMs) >= cooldown
            }
            for (r in filtered) measuring.add(r.origin)
            filtered
        }
        if (due.isEmpty()) return

        var cleared = false
        var differs = false
        try {
            val semaphore = Semaphore(4)
            val results = coroutineScope {
                due.map { region ->
                    async {
                        semaphore.withPermit {
                            region to try {
                                ping(region.endpoint)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Throwable) {
                                null
                            }
                        }
                    }
                }.awaitAll()
            }

            differs = mutex.withLock {
                try {
                    var changed = false
                    val now = nowMs()
                    for ((region, rtt) in results) {
                        if (times[region.origin]?.rtt != rtt) changed = true
                        times[region.origin] = TimedSample(rtt = rtt, atMs = now)
                        val id = regionIdForStatsLocked(region.origin)
                        if (id != null && rtt != null) {
                            saved.stats.sample(id, rtt, now, zone)
                        }
                    }
                    saveLocked()
                    changed
                } finally {
                    for (r in due) measuring.remove(r.origin)
                    cleared = true
                }
            }
        } finally {
            if (!cleared) {
                withContext(NonCancellable) {
                    mutex.withLock {
                        for (r in due) measuring.remove(r.origin)
                    }
                }
            }
        }
        if (differs) emitChanged()
    }

    /** Probes due owner-hosted relay endpoints in the foreground without writing official stats. */
    private suspend fun measureOwn(endpoints: List<OwnRelayEndpoint>, all: Boolean = false) {
        val due = mutex.withLock {
            if (!foreground) return
            val now = nowMs()
            val filtered = endpoints.distinctBy { Relay.origin(it.url) ?: it.url }.filter { ep ->
                val origin = Relay.origin(ep.url) ?: ep.url
                if (origin in measuringOwn) return@filter false
                val last = ownTimes[origin]
                val cooldown = if (last?.rtt == null) timing.retryMeasureMs else timing.measureEveryMs
                if (last == null || all) true else (now - last.atMs) >= cooldown
            }
            for (ep in filtered) {
                measuringOwn.add(Relay.origin(ep.url) ?: ep.url)
            }
            filtered
        }
        if (due.isEmpty()) return

        var cleared = false
        var differs = false
        try {
            val semaphore = Semaphore(4)
            val results = coroutineScope {
                due.map { ep ->
                    val origin = Relay.origin(ep.url) ?: ep.url
                    async {
                        semaphore.withPermit {
                            origin to try {
                                ping(RelayEndpoint(origin = origin, pin = ep.pin, sendsToken = false))
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Throwable) {
                                null
                            }
                        }
                    }
                }.awaitAll()
            }

            differs = mutex.withLock {
                try {
                    var changed = false
                    val now = nowMs()
                    for ((origin, rtt) in results) {
                        if (ownTimes[origin]?.rtt != rtt) changed = true
                        ownTimes[origin] = TimedSample(rtt = rtt, atMs = now)
                    }
                    changed
                } finally {
                    for (ep in due) {
                        measuringOwn.remove(Relay.origin(ep.url) ?: ep.url)
                    }
                    cleared = true
                }
            }
        } finally {
            if (!cleared) {
                withContext(NonCancellable) {
                    mutex.withLock {
                        for (ep in due) {
                            measuringOwn.remove(Relay.origin(ep.url) ?: ep.url)
                        }
                    }
                }
            }
        }
        if (differs) emitChanged()
    }

    private suspend fun report() {
        val canReport = mutex.withLock { active && features?.contains(Relay.REPORTS_FEATURE) == true }
        if (!canReport) return
        val generation = dialGeneration()
        val token = relayTokenNow() ?: return
        val (body, day) = mutex.withLock {
            val due = saved.stats.due(nowMs(), zone = zone) ?: return@withLock null to null
            saveLocked()
            due to due.str("day")
        }
        if (body == null || day == null) return

        try {
            val payload = YuyuJson.encodeToString(JsonObject.serializer(), body).toByteArray(Charsets.UTF_8)
            val (resp, _) = fetchMain(
                AccountHttpRequest(
                    url = main + Relay.REPORTS_PATH,
                    method = "POST",
                    headers = mapOf(
                        "Content-Type" to "application/json",
                    ),
                    body = payload,
                    contentType = "application/json",
                ),
                token, generation,
            )
            // 非 5xx、非 401/429 视为处理完成，当日不再重传。
            if (resp.statusCode < 500 && resp.statusCode != 401 && resp.statusCode != 429) {
                mutex.withLock {
                    saved.stats.sent(day, nowMs(), zone)
                    saveLocked()
                }
            }
        } catch (_: Throwable) {
        }
    }

    private suspend fun countStat(origin: String, change: (RelayStats, String, Long) -> Unit) {
        mutex.withLock {
            val id = regionIdForStatsLocked(origin) ?: return
            change(saved.stats, id, nowMs())
            saveLocked()
        }
    }

    private fun regionIdForStatsLocked(origin: String): String? {
        val normalized = Relay.origin(origin) ?: origin
        val normalizedMain = Relay.origin(main) ?: main
        return if (normalized == normalizedMain) {
            knownByOrigin[normalized]?.second?.id ?: "main"
        } else {
            knownByOrigin[normalized]?.second?.id
        }
    }

    private fun saveLocked() {
        val target = file ?: return
        try {
            target.parentFile?.mkdirs()
            val encoded = YuyuJson.encodeToString(Saved.serializer(), saved)
            val tmp = File(target.parentFile, "${target.name}.tmp")
            tmp.writeText(encoded, Charsets.UTF_8)
            try {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: Exception) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } catch (_: Exception) {
        }
    }

    private fun emitChanged() {
        _changes.tryEmit(Unit)
    }

    companion object {
        const val PAIRING_FASTEST_REGIONS: Int = 3
        private const val MAX_FORWARDED_LISTS: Int = 8
        private const val INFO_TIMEOUT_MS: Long = 5_000L
        private const val NODE_TOKENS_GAP_MS: Long = 60_000L
        private val RD_ETAG = Regex("\"[!#-~]+\"")
        /** Shorter retry cooldown after a cold-start `GET /v1` probe fails (5 s instead of 30 s). */
        private const val FEATURES_FAILURE_RETRY_MS: Long = 5_000L
        private val strictJson = Json { ignoreUnknownKeys = true; isLenient = false }

        @Volatile
        private var baseHttpClientInitialized: Boolean = false

        private val baseHttpClient: OkHttpClient by lazy {
            baseHttpClientInitialized = true
            OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .build()
        }

        /** Evicts idle pooled connections after a network transition. */
        fun evictConnections() {
            if (baseHttpClientInitialized) {
                baseHttpClient.connectionPool.evictAll()
            }
        }

        /** Relay requests must honor the verified pin even when wrapped by the app's egress guard. */
        val defaultFetcher: AccountHttpFetcher = AccountHttpFetcher { req ->
            val builder = Request.Builder().url(req.url)
            for ((k, v) in req.headers) builder.header(k, v)
            if (req.method.equals("POST", ignoreCase = true)) {
                val body = (req.body ?: ByteArray(0)).toRequestBody(
                    (req.contentType ?: "application/json").toMediaType(),
                )
                builder.post(body)
            } else {
                builder.get()
            }
            val timedClient = req.timeoutMs?.let { ms ->
                baseHttpClient.newBuilder()
                    .connectTimeout(ms, TimeUnit.MILLISECONDS)
                    .readTimeout(ms, TimeUnit.MILLISECONDS)
                    .writeTimeout(ms, TimeUnit.MILLISECONDS)
                    .callTimeout(ms, TimeUnit.MILLISECONDS)
                    .build()
            } ?: baseHttpClient
            val pinned = RelayPin.applyPin(timedClient, req.pin)
            val beforeWrite = req.beforeRelayWrite
            val client = if (beforeWrite == null) pinned else pinned.newBuilder().addNetworkInterceptor { chain ->
                val credential = runBlocking { beforeWrite() }
                if (credential == null) {
                    chain.call().cancel()
                    throw ProtocolException("Relay no longer authorized")
                }
                chain.proceed(chain.request().newBuilder().header("Authorization", "Bearer $credential").build())
            }.build()
            client.executeCancellable(builder.build()) { resp ->
                val hdrs = LinkedHashMap<String, String>()
                for (name in resp.headers.names()) {
                    resp.headers[name]?.let { hdrs[name] = it }
                }
                AccountHttpResponse(
                    statusCode = resp.code,
                    body = if (beforeWrite != null && (resp.code == 401 || resp.code == 403)) ByteArray(0)
                        else resp.body?.bytes() ?: ByteArray(0),
                    headers = hdrs,
                )
            }
        }

        private const val WAITS_GAP_MS = 200L

        /** Only the first measurement needs a warm-up. Both kinds honor the endpoint pin. */
        private suspend fun defaultPing(endpoint: RelayEndpoint, warmUp: Boolean, permitted: () -> Boolean): Int? {
            val client = RelayPin.applyPin(
                baseHttpClient.newBuilder()
                    .connectTimeout(5, TimeUnit.SECONDS)
                    .readTimeout(5, TimeUnit.SECONDS)
                    .callTimeout(5, TimeUnit.SECONDS)
                    .build(),
                endpoint.pin,
            )
            val request = Request.Builder().url(endpoint.origin + Relay.PING_PATH).get().build()
            suspend fun once(): Boolean = try {
                permitted() && client.executeCancellable(request) { resp -> resp.code in 200..299 }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                false
            }
            if (warmUp && !once()) return null
            val startNs = System.nanoTime()
            if (!once()) return null
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
            return kotlin.math.round(elapsedMs).toInt()
        }
    }
}
