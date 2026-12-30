package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.DisposableHandle
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.voice.VoiceInputSecretStore
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.UUID

/**
 * 持久化保存本机登录态（仅存 refreshToken 与最近拉取的账号档案，accessToken 只保存在内存中）。
 */
class AccountStore(
    internal val store: SecretStore,
    private val voice: VoiceInputSecretStore = VoiceInputSecretStore(store),
    relayVault: SecretStore? = null,
    private val resetVoiceEngine: () -> Unit = {},
) {
    @Serializable
    internal data class Stored(
        val refreshToken: String? = null,
        val account: SignedInAccount,
        /** Stored only for refreshless self-hosted sessions within their short 15-minute lifetime. */
        val accessToken: String? = null,
        val accessExpiresAtMs: Long? = null,
        /** Set with [refreshToken] for a company sign-in that is renewed, which [CompanySession] reads and writes. */
        val session: Session? = null,
        /** Carries the same relay binding through a verified refresh of this hosted sign-in. */
        val relayLogin: RelayLogin? = null,
    ) {
        override fun toString(): String = "Stored(accessExpiresAtMs=$accessExpiresAtMs, session=$session)"
    }

    @Serializable
    internal class RelayLogin(val original: String, val current: String)

    /** What it takes to renew a company sign-in, beside its refresh token. */
    @Serializable
    internal data class Session(
        /** [SessionKey.forStore]. */
        val key: String,
        /** When the browser is needed again whatever happens. */
        val endsAtMs: Long? = null,
    ) {
        override fun toString(): String = "Session(endsAtMs=$endsAtMs)"
    }

    internal val keptRelays = relayVault?.let(::RelayVault)

    internal fun read(): Stored? = store.read(ITEM_KEY)?.let(::decode)

    internal fun write(stored: Stored) = store.write(encode(stored), ITEM_KEY)

    internal fun remove(relayBinding: String? = null) {
        keptRelays?.clear(relayBinding)
        store.delete(ITEM_KEY)
    }

    internal fun clearVoiceInput() {
        try {
            try {
                voice.clear()
            } catch (_: IllegalStateException) {
                voice.clear()
            }
        } finally {
            resetVoiceEngine()
        }
    }

    /** A browser sign-in waiting for its callback: its PKCE verifier, state, and owning instance. */
    @Serializable
    internal data class PendingSignIn(
        val verifier: String,
        val state: String,
        val instanceKey: String? = null,
        /** [SessionKey.forStore] of the key it was started with, where the company server renews sign-ins. */
        val key: String? = null,
        /** The address of the server it began at. */
        val server: String? = null,
    ) {
        override fun toString(): String = "PendingSignIn(instanceKey=$instanceKey)"
    }

    internal fun readPending(): PendingSignIn? {
        val raw = store.read(PENDING_KEY) ?: return null
        return YuyuJson.decodeFromString(PendingSignIn.serializer(), raw.toString(Charsets.UTF_8))
    }

    internal fun writePending(pending: PendingSignIn) {
        val bytes = YuyuJson.encodeToString(PendingSignIn.serializer(), pending).toByteArray(Charsets.UTF_8)
        store.write(bytes, PENDING_KEY)
    }

    internal fun removePending() {
        store.delete(PENDING_KEY)
    }

    /**
     * Takes a sign-in that is of no more use off this device, as to a company server that is not in use any
     * more. One still waiting for its browser stays.
     */
    fun forgetSignIn() {
        // One that cannot be read is no use either.
        val isThere = runCatching { store.read(ITEM_KEY) != null }.getOrDefault(true)
        if (isThere) remove()
    }

    /** Whether the browser sign-in that [callbackUrl] ends was started with this store and is still open. */
    fun awaitsCallback(callbackUrl: String): Boolean {
        val pending = runCatching { readPending() }.getOrNull() ?: return false
        return YuyuAccount.matchesExpectedCallback(callbackUrl, pending.state, AccountService.DEFAULT_REDIRECT_URI)
    }

    internal val daemonRequests = DaemonRequests(store)

    companion object {
        const val ITEM_KEY: String = "kettu-account"
        const val PENDING_KEY: String = "kettu-account-sign-in"

        internal fun decode(raw: ByteArray): Stored =
            YuyuJson.decodeFromString(Stored.serializer(), raw.toString(Charsets.UTF_8))

        internal fun encode(stored: Stored): ByteArray =
            YuyuJson.encodeToString(Stored.serializer(), stored).toByteArray(Charsets.UTF_8)
    }
}

/**
 * Kettu 账号状态管理器（对照 iOS `Account/YuyuAccount.swift`）：
 * - 通过 PKCE 拉起浏览器登录并在回调后校验 `state`、换取令牌并拉取 `/api/v1/me`；
 * - 并发安全的单飞（single-flight）刷新机制，防止旧刷新令牌被重复使用触发家族吊销；
 * - 通过 [status] `StateFlow` 实时向 UI 与中继服务广播登录状态变更。
 *
 * A company sign-in that its server renews is [CompanySession]'s, and this follows what becomes of it.
 */
class YuyuAccount(
    private val service: AccountService,
    private val store: AccountStore,
    private val clientProvider: suspend () -> AccountClientInfo,
    private val language: () -> String = { "en" },
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val instanceKey: String = ServerInstance.OFFICIAL_KEY,
    private val canSignIn: () -> Boolean = { true },
    /** Asks the company server what it does now, which each sign-in there begins with. */
    private val discover: (suspend () -> InstanceDiscoveryResult)? = null,
    company: CompanySession? = null,
    private val log: (String) -> Unit = {},
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val companyAllowsCloudVoice: () -> Boolean = { false },
    private val onSignInDiscovery: suspend (InstanceDiscoveryResult.Success) -> InstanceDiscovery? = { it.discovery },
) {
    /** 兼容静态 [AccountClientInfo] 构造入口。 */
    constructor(
        service: AccountService,
        store: AccountStore,
        client: AccountClientInfo,
        language: () -> String = { "en" },
        nowMs: () -> Long = System::currentTimeMillis,
        instanceKey: String = ServerInstance.OFFICIAL_KEY,
        canSignIn: () -> Boolean = { true },
        discover: (suspend () -> InstanceDiscoveryResult)? = null,
        company: CompanySession? = null,
        log: (String) -> Unit = {},
        dispatcher: CoroutineDispatcher = Dispatchers.IO,
    ) : this(
        service = service,
        store = store,
        clientProvider = { client },
        language = language,
        nowMs = nowMs,
        instanceKey = instanceKey,
        canSignIn = canSignIn,
        discover = discover,
        company = company,
        log = log,
        dispatcher = dispatcher,
    )

    private data class CachedAccess(val token: String, val expiresAtMs: Long)
    private class SignedOutMidflightException : Exception()

    /** A company sign-in that is renewed has no access for now, and its session has judged why. */
    private class NoAccessException(override val cause: Throwable) : Exception(cause)

    /** 待同步或已同步到账号服务端的本机客户端元数据快照。 */
    private data class ClientMetadataTarget(
        val generation: Long,
        val accountId: String,
        val name: String,
        val version: String?,
        val os: String?,
        val arch: String?,
        val deviceId: String?,
    )

    /** 最近一次由 `GET /api/v1/me/clients` 或 `PATCH /api/v1/me/clients/current` 观察到的服务端本机状态。 */
    private data class ReportedClientState(
        val generation: Long,
        val accountId: String,
        val name: String,
        val version: String?,
        val os: String?,
        val arch: String?,
    )

    /** A try to sign in. What the browser hands back for one that was given up is dropped. */
    private class Attempt(
        val verifier: String,
        val state: String,
        /** The address of the server it began at; null for one kept by a version that did not write it down. */
        val server: String?,
        /** Whether it takes the place of a sign-in that is renewed, which goes on until the new one is there. */
        val replaces: Boolean,
        /** Set once its company server said that it renews sign-ins. */
        var key: SessionKey? = null,
    )

    private class Timer(val dueMs: Long) {
        var job: Job? = null
    }

    /** Whether this is the app's own account service. What an added server says of itself does not count. */
    private val isOfficial = instanceKey == ServerInstance.OFFICIAL_KEY && !service.isSelfHosted

    private val mutex = Mutex()
    private val backgroundScope = CoroutineScope(SupervisorJob() + dispatcher)

    private val company: CompanySession? = if (service.isSelfHosted) {
        company ?: CompanySession(store.store, SessionTime(wallMs = nowMs), dispatcher = dispatcher)
    } else {
        null
    }

    /** The company sign-in this follows, while there is one that is renewed. */
    private var renewing: Long? = null

    /** The store did not say at the start whether there is a company sign-in, which is not the same as none. */
    @Volatile
    private var isUnread = false
    @Volatile
    private var attempt: Attempt? = null

    /** Hears of what becomes of the company sign-in, only while there is one: an account nobody uses is let go. */
    private var listening: Job? = null

    /** What wakes this for the company sign-in, and when that is due. */
    private var timer: Timer? = null

    @Volatile
    private var isInFront = false
    private val _renewal = MutableStateFlow(SignInRenewal())

    /** What there is to say of the renewal of a company sign-in. */
    val renewal: StateFlow<SignInRenewal> = _renewal.asStateFlow()

    private val renewer = CompanySession.Renewer(service) { clientProvider().versionForServer }

    private var stored: AccountStore.Stored? = null
    private var access: CachedAccess? = null
    private var refreshing: CompletableDeferred<String>? = null
    /** 标记内存中已有较新的 refreshToken/档案但磁盘写盘曾经失败，需在后续操作中补写。 */
    private var dirtyStored: Boolean = false

    /** 每次切换账号、取消或登出递增，用于丢弃过期并发请求的返回结果。 */
    class Session internal constructor(
        val generation: Long,
        private val companyAllowsCloudVoice: (() -> Boolean)? = null,
    ) {
        internal val ended = CompletableDeferred<Unit>()
        val isCurrent: Boolean get() = !ended.isCompleted
        fun onEnd(stop: () -> Unit): DisposableHandle = ended.invokeOnCompletion { stop() }

        @Volatile private var cloudVoiceEnded = CompletableDeferred<Unit>()
        val allowsCloudVoice: Boolean
            get() = isCurrent && !cloudVoiceEnded.isCompleted && companyAllowsCloudVoice?.invoke() != false

        fun onCloudVoiceEnd(stop: () -> Unit): DisposableHandle = cloudVoiceEnded.invokeOnCompletion { stop() }

        /** Stop existing streams. A later policy change can allow a new stream under the same login. */
        @Synchronized
        fun recheckCloudVoicePolicy() {
            if (companyAllowsCloudVoice?.invoke() != false || cloudVoiceEnded.isCompleted) return
            val previous = cloudVoiceEnded
            cloudVoiceEnded = CompletableDeferred()
            previous.complete(Unit)
        }

        /** Leaving a server stops speech even when its sign-in stays on this phone. */
        @Synchronized
        fun endCloudVoice() { cloudVoiceEnded.complete(Unit) }
    }

    private fun newSession(generation: Long, signedIn: Boolean) =
        Session(generation, if (service.isSelfHosted && signedIn) companyAllowsCloudVoice else null)

    private val _status = MutableStateFlow(loadLocked())
    private val activeSession = MutableStateFlow(newSession(0L, _status.value is AccountStatus.SignedIn))
    val sessions = activeSession.asStateFlow()

    // A profile refresh can change the speaker without ending the login used by other features.
    private val activeVoiceSession = MutableStateFlow(newSession(0L, _status.value is AccountStatus.SignedIn))
    val voiceSessions = activeVoiceSession.asStateFlow()

    /** A server switch also ends on-device recognition, even when the sign-in is kept. */
    fun endVoice() {
        val owner = activeVoiceSession.value
        owner.ended.complete(Unit)
        owner.endCloudVoice()
    }

    /** A generation alone cannot distinguish two profiles on the same login. */
    suspend fun <T : Any> commitVoiceIfCurrent(owner: Session, commit: () -> T): T? = mutex.withLock {
        if (owner === activeVoiceSession.value && owner.isCurrent) commit() else null
    }

    // A profile refresh can replace the account without a new sign-in.
    class ReportOwner internal constructor(internal val session: Session) {
        @Volatile internal var supportsSubmissions = false
    }
    private val activeReportOwner = MutableStateFlow(ReportOwner(sessions.value))
    val reportOwners = activeReportOwner.asStateFlow()

    /** Opaque identity replaced on every login or profile change, even on a quick return to the same id. */
    val profileIdentities: StateFlow<Any> get() = reportOwners

    private val generation get() = activeSession.value.generation

    private fun advanceSession(signingOut: Boolean = false, signedIn: Boolean = false) {
        val old = activeSession.value
        old.ended.complete(Unit)
        old.endCloudVoice()
        endVoice()
        if (signingOut) runCatching { store.clearVoiceInput() }
        activeSession.value = newSession(old.generation + 1L, signedIn)
        activeVoiceSession.value = newSession(old.generation + 1L, signedIn)
    }

    /** Identity of the login, including sign-out followed by a return to the same account. */
    val sessionGeneration: Long get() = generation

    /** Serialize a local commit with login changes. Never hold the mutex across network calls. */
    suspend fun <T : Any> commitIfCurrent(expected: Long, commit: () -> T): T? = mutex.withLock {
        if (generation == expected) commit() else null
    }

    /** 客户端元数据同步去重与串行队列状态（对齐桌面端 `syncClientName()`）。 */
    private var syncedClientMetadata: ClientMetadataTarget? = null
    private var reportedClientState: ReportedClientState? = null
    private var desiredClientMetadata: ClientMetadataTarget? = null
    private var inFlightClientMetadata: ClientMetadataTarget? = null
    private var syncingClientMetadata: CompletableDeferred<Unit>? = null
    private var clientMetadataSyncUnsupportedGen: Long? = null
    private var clientMetadataSyncVersion: Long = 0L
    private var lastSyncedClient: AccountClient? = null

    /** 当前账号状态流。 */
    val status: StateFlow<AccountStatus>
        get() = _status.asStateFlow()

    /** 兼容 iOS `statuses()` 语义的状态流。 */
    fun statuses(): Flow<AccountStatus> = status

    init {
        followLocked()
    }

    /** Takes up the sign-in that the store holds, and says how things stand with it. */
    private fun loadLocked(): AccountStatus {
        val loaded = try {
            if (company == null) store.read()
            else company.resume(service.expectedInstanceId)?.also { renewing = it.signIn }?.record
        } catch (_: Exception) {
            isUnread = company != null
            null
        }
        if (loaded == null) return AccountStatus.PlainSignedOut
        if (renewing != null) {
            stored = loaded
            return AccountStatus.SignedIn(loaded.account)
        }
        if (service.isSelfHosted) {
            val expectedId = service.expectedInstanceId
            val token = loaded.accessToken?.takeIf { it.isNotEmpty() }
            val expiresAt = loaded.accessExpiresAtMs ?: 0L
            val idMatches = expectedId == null || loaded.account.instanceId == expectedId
            if (!idMatches || token == null || expiresAt <= nowMs()) {
                runCatching { store.remove() }
                return AccountStatus.SignedOut(
                    reason = if (idMatches && token != null) SignedOutReason.EXPIRED else null,
                    failure = null,
                )
            }
            stored = loaded
            access = CachedAccess(token = token, expiresAtMs = expiresAt)
            return AccountStatus.SignedIn(loaded.account.copy(accessExpiresAtMs = expiresAt))
        }
        if (loaded.refreshToken.isNullOrEmpty()) return AccountStatus.PlainSignedOut
        stored = loaded
        return AccountStatus.SignedIn(loaded.account)
    }

    /** Takes over the company sign-in that the store did not give at the start, if it does now. */
    private fun readAgainLocked() {
        if (!isUnread || _status.value !is AccountStatus.SignedOut) return
        isUnread = false
        val found = loadLocked()
        if (found == AccountStatus.PlainSignedOut) return
        advanceSession(signedIn = found is AccountStatus.SignedIn)
        setStatusLocked(found)
        followLocked()
    }

    /** 构造指定语言下的官网路径（如 `/account/`、`/account/devices/`）。 */
    fun page(path: String): String = service.page(path, language())

    /**
     * 执行完整网页 OAuth 2.0 PKCE 登录流程：
     * [openWeb] 负责拉起系统浏览器/Custom Tabs 并返回最终重定向回来的回调 URI 字符串；
     * 用户主动取消请抛出 [SignInCancelledException]。
     *
     * Returns how it ended. A company server is asked first whether it renews sign-ins, and without an answer the
     * browser stays closed. A company sign-in that is renewed can be replaced while it is good, as just before its
     * end: it goes on until the new one is there, and [status] stays as it is if that never comes.
     *
     * [isWanted] is asked once the sign-in is saved. One that was given up in that moment is signed out again.
     */
    suspend fun signIn(
        isWanted: () -> Boolean = { true },
        openWeb: suspend (url: String) -> String,
    ): AccountStatus {
        if (isUnread) {
            withStoredLock { readAgainLocked() }
            if (_status.value is AccountStatus.SignedIn) return _status.value
        }
        val pkce = PKCE.generate()
        val (trying, client) = mutex.withLock {
            val replaces = renewing != null
            if (!replaces && _status.value !is AccountStatus.SignedOut) return _status.value
            val next = Attempt(
                verifier = pkce.verifier,
                state = randomToken(24),
                server = service.normalizedBase,
                replaces = replaces,
            )
            if (!canSignIn()) return endLocked(next, SignInFailure.POLICY_BLOCKED)
            val client = try {
                clientProvider()
            } catch (_: IOException) {
                return endLocked(next, SignInFailure.LOCAL)
            }
            beginLocked(next)
            next to client
        }

        val callbackUrl = try {
            askServer(trying)?.let { return giveUp(trying, it) }
            if (mutex.withLock { attempt !== trying }) return _status.value
            // Kept until its callback is read, so one that comes after Android ended the app still signs in.
            keepPending(
                AccountStore.PendingSignIn(
                    verifier = trying.verifier,
                    state = trying.state,
                    instanceKey = instanceKey,
                    key = trying.key?.forStore(),
                    server = trying.server,
                ),
            )
            openWeb(
                service.signInUrl(
                    challenge = pkce.challenge,
                    state = trying.state,
                    client = client,
                    language = language(),
                    keyFingerprint = trying.key?.fingerprint,
                ),
            )
        } catch (e: Throwable) {
            // A caller that went away, as a page closed with its activity, leaves the callback to completeSignIn.
            if (e !is CancellationException) dropPending()
            val isGivenUp = e is SignInCancelledException || e is CancellationException
            return giveUp(trying, if (isGivenUp) null else SignInFailure.LOCAL)
        }
        dropPending()
        return finishSignIn(trying, callbackUrl, isWanted)
    }

    /**
     * Gives a sign-in to a company server its key, where that server renews sign-ins. Others refuse to hear of
     * keys. Returns why the sign-in cannot go on: no answer is not a no, and access for some minutes would take the
     * place of a sign-in for days.
     */
    private suspend fun askServer(trying: Attempt): SignInFailure? {
        val company = company ?: return null
        val verified = when (val answer = discover?.invoke() ?: return null) {
            is InstanceDiscoveryResult.Success -> answer
            is InstanceDiscoveryResult.CertificateChanged -> return SignInFailure.CERTIFICATE_CHANGED
            is InstanceDiscoveryResult.NetworkError ->
                return if (answer.cause is InstanceEgressBlockedException) SignInFailure.POLICY_BLOCKED else SignInFailure.NETWORK
            is InstanceDiscoveryResult.HttpError,
            is InstanceDiscoveryResult.InvalidDocument,
            InstanceDiscoveryResult.RedirectRejected,
            -> return SignInFailure.SERVER_ERROR
        }
        if (verified.discovery.instanceId != service.expectedInstanceId) return SignInFailure.SERVER_ERROR
        // A browser callback can outlive this process. Keep the verified policy before opening it.
        if (mutex.withLock { attempt !== trying }) return null
        val server = onSignInDiscovery(verified) ?: return SignInFailure.SERVER_ERROR
        if (!canSignIn()) return SignInFailure.POLICY_BLOCKED
        if (server.renewsSignIns && service.proofInstanceId != null) {
            // Without a safe place for a key there is none, and the server gives access for a few minutes only.
            trying.key = withContext(dispatcher) { if (company.canKeep()) SessionKey.generate() else null }
        }
        return null
    }

    /** True when [rawUri] matches this account service's canonical OAuth redirect URI. */
    fun isCallbackAddress(rawUri: String): Boolean =
        Companion.isCallbackAddress(rawUri, service.redirectUri)

    /**
     * True when [rawUri] is a canonical OAuth callback whose `state` matches the in-process
     * browser sign-in currently waiting in [signIn].
     */
    fun matchesActiveSignIn(rawUri: String): Boolean {
        val expectedState = attempt?.state ?: return false
        return matchesExpectedCallback(rawUri, expectedState, service.redirectUri)
    }

    /**
     * Completes a sign-in whose callback came with no sign-in waiting for it, as after Android
     * ended the app while the browser was open, with the verifier and state kept when it started;
     * null when this is not the answer to such a sign-in, or another one is under way. [isWanted] is asked as in
     * [signIn].
     */
    suspend fun completeSignIn(callbackUrl: String, isWanted: () -> Boolean = { true }): AccountStatus? {
        val pending = withContext(dispatcher) { runCatching { store.readPending() }.getOrNull() } ?: return null
        if (pending.instanceKey != null && pending.instanceKey != instanceKey) return null
        // The answer to another sign-in, and this one still waits for its own.
        if (!matchesExpectedCallback(callbackUrl, pending.state, service.redirectUri)) return null
        val trying = mutex.withLock {
            val replaces = renewing != null
            if (!replaces && _status.value !is AccountStatus.SignedOut) return null
            if (!canSignIn()) return null
            Attempt(
                verifier = pending.verifier,
                state = pending.state,
                server = pending.server ?: service.normalizedBase.takeIf { isOfficial },
                replaces = replaces,
                key = pending.key?.let(SessionKey::fromStore),
            ).also(::beginLocked)
        }
        dropPending()
        return finishSignIn(trying, callbackUrl, isWanted)
    }

    private fun beginLocked(trying: Attempt) {
        attempt = trying
        if (trying.replaces) return
        advanceSession()
        setStatusLocked(AccountStatus.SigningIn)
    }

    /** Ends a try that came to nothing. The sign-in it was to replace is not touched by that. */
    private fun endLocked(trying: Attempt, failure: SignInFailure?): AccountStatus {
        attempt = null
        val outcome = AccountStatus.SignedOut(reason = null, failure = failure)
        return if (trying.replaces) outcome else setStatusLocked(outcome)
    }

    /** Ends a try that came to nothing, unless it was over before. */
    private suspend fun giveUp(trying: Attempt, failure: SignInFailure?): AccountStatus = withContext(NonCancellable) {
        mutex.withLock { if (attempt === trying) endLocked(trying, failure) else _status.value }
    }

    private suspend fun keepPending(pending: AccountStore.PendingSignIn) {
        withContext(NonCancellable + dispatcher) { runCatching { store.writePending(pending) } }
    }

    private suspend fun dropPending() {
        withContext(NonCancellable + dispatcher) { runCatching { store.removePending() } }
    }

    /**
     * Checks which server answered in [callbackUrl]: it has to be the one the sign-in began at, which is where its
     * code goes. Only the app's own account service may leave its name out.
     */
    private fun isFromItsServer(trying: Attempt, callbackUrl: String): Boolean {
        val named = queryItems(callbackUrl).filter { it.first == "iss" }.map { it.second }
        val isRight = when {
            trying.server != service.normalizedBase -> false
            named.isEmpty() -> isOfficial
            else -> named.singleOrNull() == trying.server
        }
        // Never the address, which holds the code.
        if (!isRight) log("A sign-in came back ${if (named.isEmpty()) "without its server" else "from another server"}")
        return isRight
    }

    private suspend fun finishSignIn(
        trying: Attempt,
        callbackUrl: String,
        isWanted: () -> Boolean,
    ): AccountStatus {
        val query = parseQueryParams(callbackUrl)
        val code = query["code"]?.takeIf { it.isNotEmpty() }
        val failure = when (query["error"]) {
            null -> SignInFailure.SERVICE.takeIf { code == null }
            "access_denied" -> null
            "device_limit" -> SignInFailure.DEVICE_LIMIT
            "group_not_allowed" -> SignInFailure.NOT_ALLOWED
            "provider_failed" -> SignInFailure.PROVIDER_FAILED
            "account_disabled" -> SignInFailure.DISABLED
            "client_upgrade_required" -> SignInFailure.UPGRADE_REQUIRED
            else -> SignInFailure.SERVICE
        }
        mutex.withLock {
            if (attempt !== trying) return _status.value
            if (!matchesExpectedCallback(callbackUrl, trying.state, service.redirectUri)) return endLocked(trying, SignInFailure.SERVICE)
            if (!isFromItsServer(trying, callbackUrl)) return endLocked(trying, SignInFailure.WRONG_SERVER)
            if (code == null || query["error"] != null) return endLocked(trying, failure)
        }

        // What the server gave and nobody has kept.
        var given: Exchanged? = null
        return try {
            val exchanged = exchange(checkNotNull(code), trying).also { given = it }
            currentCoroutineContext().ensureActive()
            val reading = service.me(exchanged.tokens.accessToken, language())
            withStoredLock {
                if (attempt !== trying) throw SignedOutMidflightException()
                keepLocked(exchanged, reading.account)
                given = null
            }
            // One that took the place of another stays, since there is no way back to that.
            if (!trying.replaces && !isWanted()) signOut()
            _status.value
        } catch (e: Throwable) {
            given?.let { unkept ->
                backgroundScope.launch {
                    runCatching {
                        val refresh = unkept.tokens.refreshToken
                        if (refresh != null) service.revoke(refresh)
                        else if (service.isSelfHosted) service.revokeAccessToken(unkept.tokens.accessToken)
                    }
                }
            }
            val isGivenUp = e is SignedOutMidflightException || e is CancellationException
            giveUp(trying, if (isGivenUp) null else SignInFailure.fromError(e))
        }
    }

    /** [renewable] is set where the server renews the sign-in, whose refresh token is in both. */
    private class Exchanged(val tokens: TokenSet, val renewable: CompanySession.Given?)

    private suspend fun exchange(code: String, trying: Attempt): Exchanged {
        val key = trying.key
        val company = company
        if (key == null || company == null) return Exchanged(service.exchangeCode(code, trying.verifier), null)
        // To its end, so that a sign-in nobody waits for any more can be given back.
        return withContext(NonCancellable) {
            val askedAtMs = company.time.elapsedMs()
            val given = service.exchangeCode(code, trying.verifier, key, company.clock)
            val access = service.accessOnly(given)
            if (given.refreshToken == null) Exchanged(access, null)
            else Exchanged(access.copy(refreshToken = given.refreshToken), CompanySession.Given(given, key, askedAtMs))
        }
    }

    /** 放弃进行中的登录流程，丢弃之后才到达的回调。 */
    suspend fun cancelSignIn() {
        mutex.withLock {
            val isSigningIn = _status.value is AccountStatus.SigningIn
            if (attempt == null && !isSigningIn) return
            attempt = null
            if (isSigningIn) {
                advanceSession()
                setStatusLocked(AccountStatus.PlainSignedOut)
            }
        }
        dropPending()
    }

    /** 登出当前账号：立即原子清空本地登录态并递增 generation，避免与并发刷新竞态导致登出失效；旧令牌与在途新令牌均异步吊销；服务连不上或出错（5xx）时在后台再试一次，不让调用方等。 */
    suspend fun signOut() {
        val revoking = withStoredLock {
            attempt = null
            runCatching { store.removePending() }
            // 立即递增 generation 并清空本地登录态：
            // 若此时有在途 refresh，它返回后检测到 refreshGen != generation 会自动 revoke 刚换出的新令牌，绝不覆盖登出态。
            if (_status.value is AccountStatus.SigningIn) {
                advanceSession()
                setStatusLocked(AccountStatus.PlainSignedOut)
                return@withStoredLock null
            }
            val renewed = company?.takeIf { renewing != null }
            val currentRefresh = stored?.refreshToken?.takeIf { it.isNotEmpty() }
            val currentAccess = if (service.isSelfHosted) {
                (access?.token ?: stored?.accessToken)?.takeIf { it.isNotEmpty() }
            } else {
                null
            }
            forgetStateLocked(null)
            // On its own, so leaving the page that signed out does not leave the token valid.
            when {
                renewed != null -> endAtService { renewed.tryGiveBack(service) }
                currentRefresh != null -> endAtService { revokeFailure { service.revoke(currentRefresh) } }
                currentAccess != null -> endAtService { revokeFailure { service.revokeAccessToken(currentAccess) } }
                else -> null
            }
        }
        revoking?.join()
    }

    /**
     * Runs [revoke], which returns why it did not get through, and once more when the service was away or failed. The
     * returned job is over after the first try. [revoke] holds on to the token of the sign-in that ended, so the
     * second try never meets the next one.
     */
    private fun endAtService(revoke: suspend () -> Throwable?): Job = backgroundScope.launch {
        val failure = revoke()
        val isAway = failure is AccountNetworkException || (failure is AccountServiceException && failure.status >= 500)
        if (isAway) backgroundScope.launch {
            delay(REVOKE_RETRY_DELAY_MS)
            revoke()
        }
    }

    private suspend fun revokeFailure(revoke: suspend () -> Unit): Throwable? = try {
        revoke()
        null
    } catch (e: Exception) {
        currentCoroutineContext().ensureActive()
        log("Signed out here, but not at the account service: ${(e as? AccountServiceException)?.forLog ?: "no answer"}")
        e
    }

    /** 刷新并同步最新账号档案（`/api/v1/me`）；若登录态已被服务端结束则更新为对应的 `SignedOutReason`。 */
    suspend fun check(): AccountStatus {
        val checkingGen = mutex.withLock {
            if (stored == null || _status.value !is AccountStatus.SignedIn) return _status.value
            generation
        }
        return try {
            var token = accessTokenOrThrow(checkingGen, refused = null)
            val reading = try {
                service.me(token, language())
            } catch (e: AccountServiceException) {
                // A proxy in between can call every request unauthorized. Whether a sign-in that is renewed is over is
                // for the renewal to find out.
                if (e.code == "invalid_token" || e.code == "unauthorized" && isRenewed()) {
                    token = accessTokenOrThrow(checkingGen, refused = token)
                    service.me(token, language())
                } else {
                    throw e
                }
            }
            updateAccount(checkingGen) { mergeCheckedAccount(it, reading) }
            val stillSameGen = mutex.withLock { checkingGen == generation && stored != null }
            if (stillSameGen) {
                syncClientMetadata()
            }
            _status.value
        } catch (e: Throwable) {
            handleError(e, expectedGen = checkingGen)
            _status.value
        }
    }

    /**
     * 获取账号下已登录客户端列表；若服务端返回的当前设备元数据（`name`/`version`/`os`/`arch`）
     * 与本机最新状态不一致，则自动触发去重同步并将更新后的本机条目反映到返回列表中。
     */
    suspend fun clients(): List<AccountClient> {
        val (startGen, accountId, startSyncVersion) = mutex.withLock {
            val kept = stored
            if (kept == null || _status.value !is AccountStatus.SignedIn) {
                throw AccountNotSignedInException()
            }
            Triple(generation, kept.account.profile.id, clientMetadataSyncVersion)
        }
        val list = authorized { token ->
            service.clients(token)
        }
        val info = runCatching { clientProvider() }.getOrNull()
        val shouldSync = mutex.withLock {
            if (generation != startGen || stored?.account?.profile?.id != accountId) {
                false
            } else {
                if (clientMetadataSyncVersion == startSyncVersion) {
                    val current = list.firstOrNull { it.current }
                    val reportedName = current?.let { AccountClientMetadata.normalizeClientName(it.name) }
                    if (current != null && reportedName != null) {
                        reportedClientState = ReportedClientState(
                            generation = startGen,
                            accountId = accountId,
                            name = reportedName,
                            version = AccountClientMetadata.normalizeClientField(current.version),
                            os = AccountClientMetadata.normalizeClientField(current.os),
                            arch = AccountClientMetadata.normalizeClientField(current.arch),
                        )
                    }
                }
                val target = resolveClientMetadataTarget(startGen, accountId, info, nameOverride = null)
                target != null &&
                    clientMetadataSyncUnsupportedGen != startGen &&
                    !isClientMetadataSyncedLocked(target)
            }
        }
        if (shouldSync) {
            syncClientMetadata()
            val updatedCurrent = mutex.withLock {
                if (generation == startGen && stored?.account?.profile?.id == accountId) {
                    lastSyncedClient
                } else {
                    null
                }
            }
            if (updatedCurrent != null) {
                return list.map { if (it.current) updatedCurrent else it }
            }
        }
        return list
    }

    /**
     * 将本机最新客户端元数据（`name`/`version`/`os`/`arch`）同步至 `PATCH /api/v1/me/clients/current`：
     * - 相同登录代内对一致的元数据快照去重，避免重复请求；
     * - 并发改名时按单飞队列串行收敛至最新目标快照；
     * - 旧版账号服务返回 404/405 时按登录代标记不支持并静默降级，网络异常同样静默降级。
     *
     * A company server hears of it only where it renews sign-ins.
     */
    suspend fun syncClientMetadata(nameOverride: String? = null) {
        val (gen, accountId) = mutex.withLock {
            val kept = stored
            if (kept == null || _status.value !is AccountStatus.SignedIn) return
            if (service.isSelfHosted && renewing == null) return
            if (clientMetadataSyncUnsupportedGen == generation) return
            generation to kept.account.profile.id
        }
        val info = runCatching { clientProvider() }.getOrNull()
        val target = resolveClientMetadataTarget(gen, accountId, info, nameOverride) ?: return

        val (waiter, shouldStartDrain) = mutex.withLock {
            if (
                stored == null ||
                _status.value !is AccountStatus.SignedIn ||
                generation != gen ||
                stored?.account?.profile?.id != accountId ||
                clientMetadataSyncUnsupportedGen == gen
            ) {
                return
            }
            if (isClientMetadataSyncedLocked(target)) return
            val existing = syncingClientMetadata
            if (existing != null) {
                if (!(desiredClientMetadata == null && inFlightClientMetadata == target)) {
                    desiredClientMetadata = target
                }
                existing to false
            } else {
                val created = CompletableDeferred<Unit>()
                desiredClientMetadata = target
                syncingClientMetadata = created
                created to true
            }
        }
        if (!shouldStartDrain) {
            waiter.await()
            return
        }
        drainClientMetadataSync(waiter)
    }

    private suspend fun drainClientMetadataSync(deferred: CompletableDeferred<Unit>) {
        try {
            while (true) {
                val target = mutex.withLock {
                    val next = desiredClientMetadata ?: return@withLock null
                    desiredClientMetadata = null
                    if (
                        stored == null ||
                        _status.value !is AccountStatus.SignedIn ||
                        generation != next.generation ||
                        stored?.account?.profile?.id != next.accountId ||
                        clientMetadataSyncUnsupportedGen == next.generation
                    ) {
                        return@withLock null
                    }
                    if (isClientMetadataSyncedLocked(next)) return@withLock null
                    inFlightClientMetadata = next
                    clientMetadataSyncVersion += 1L
                    next
                } ?: break

                try {
                    val updated = authorized { token ->
                        service.updateCurrentClient(
                            accessToken = token,
                            patch = CurrentClientPatch(
                                name = target.name,
                                version = target.version,
                                os = target.os,
                                arch = target.arch,
                                deviceId = target.deviceId,
                            ),
                        )
                    }
                    mutex.withLock {
                        if (generation == target.generation && stored?.account?.profile?.id == target.accountId) {
                            syncedClientMetadata = target
                            reportedClientState = ReportedClientState(
                                generation = target.generation,
                                accountId = target.accountId,
                                name = target.name,
                                version = target.version,
                                os = target.os,
                                arch = target.arch,
                            )
                            if (updated != null) {
                                lastSyncedClient = updated
                            }
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: AccountNotSignedInException) {
                    break
                } catch (e: AccountServiceException) {
                    if (e.status == 404 || e.status == 405) {
                        mutex.withLock {
                            if (generation == target.generation) {
                                clientMetadataSyncUnsupportedGen = target.generation
                            }
                        }
                        break
                    }
                    // 其他服务端错误静默降级，保留未同步状态待后续重试
                } catch (_: Throwable) {
                    // 网络异常等静默降级，不中断主流程
                } finally {
                    withContext(NonCancellable) {
                        mutex.withLock {
                            if (inFlightClientMetadata == target) {
                                inFlightClientMetadata = null
                            }
                        }
                    }
                }
            }
        } finally {
            withContext(NonCancellable) {
                mutex.withLock {
                    if (syncingClientMetadata === deferred) {
                        syncingClientMetadata = null
                    }
                }
                deferred.complete(Unit)
            }
        }
    }

    private fun resolveClientMetadataTarget(
        generation: Long,
        accountId: String,
        info: AccountClientInfo?,
        nameOverride: String?,
    ): ClientMetadataTarget? {
        val name = AccountClientMetadata.normalizeClientName(nameOverride ?: info?.name) ?: return null
        return ClientMetadataTarget(
            generation = generation,
            accountId = accountId,
            name = name,
            version = AccountClientMetadata.normalizeClientField(info?.version),
            os = AccountClientMetadata.normalizeClientField(info?.os),
            arch = AccountClientMetadata.normalizeClientField(info?.arch),
            // Which installation this is, is nothing a company's server has to know.
            deviceId = if (service.isSelfHosted) null else AccountClientMetadata.normalizeDeviceId(info?.deviceId),
        )
    }

    private fun isClientMetadataSyncedLocked(target: ClientMetadataTarget): Boolean {
        if (syncedClientMetadata == target) return true
        // The device list does not expose installation IDs, including for older sign-ins.
        if (target.deviceId != null && target.deviceId != syncedClientMetadata?.deviceId) return false
        val reported = reportedClientState ?: return false
        if (reported.generation != target.generation || reported.accountId != target.accountId) {
            return false
        }
        if (reported.name != target.name) return false
        if (target.version != null && reported.version != target.version) return false
        if (target.os != null && reported.os != target.os) return false
        if (target.arch != null && reported.arch != target.arch) return false
        return true
    }

    private fun resetClientMetadataSyncLocked() {
        syncedClientMetadata = null
        reportedClientState = null
        desiredClientMetadata = null
        inFlightClientMetadata = null
        clientMetadataSyncUnsupportedGen = null
        lastSyncedClient = null
        clientMetadataSyncVersion += 1L
    }

    /** 下线账号下的某个客户端。 */
    suspend fun signOutClient(id: String) = authorized { token ->
        service.signOutClient(id, token)
    }

    private fun relayBinding(login: AccountStore.Stored): String? {
        if (service.isSelfHosted || login.refreshToken.isNullOrEmpty()) return null
        val binding = store.keptRelays?.binding(service.normalizedBase, instanceKey, login) ?: return null
        return login.relayLogin?.takeIf { it.current == binding }?.original ?: binding
    }

    private fun relayBinding(owner: ReportOwner, id: String): String? =
        stored?.takeIf { owner.isCurrent() && it.account.profile.id == id }?.let(::relayBinding)

    internal val needsRelayRetry get() = store.keptRelays?.needsRetry == true

    internal suspend fun refusedRelays(owner: ReportOwner, id: String): Set<String>? = withStoredLock {
        val vault = store.keptRelays ?: return@withStoredLock emptySet()
        val binding = relayBinding(owner, id) ?: return@withStoredLock null
        vault.refused(binding)
    }

    /** Never wait for a keystore read with the login or the region service locked. */
    internal suspend fun restoreRelay(owner: ReportOwner, id: String, wall: Long, elapsed: Long, bootId: Int? = null): RelayVault.Read? =
        withContext(NonCancellable + dispatcher) {
            val vault = store.keptRelays ?: return@withContext RelayVault.Read()
            fun checked(binding: String, read: RelayVault.Read): RelayVault.Read {
                val kept = read.grant?.forStorage(id, wall, elapsed, bootId)
                if (read.repair || kept?.credentials != read.grant?.credentials) {
                    vault.write(binding, kept, read.refused)
                }
                return RelayVault.Read(kept, read.refused)
            }
            val binding = mutex.withLock {
                val current = relayBinding(owner, id) ?: return@withContext RelayVault.Read()
                if (vault.needsWrite) return@withContext checked(current, vault.retry(current))
                if (!vault.beginRead()) return@withContext null
                current
            }
            val read = vault.read(binding)
            mutex.withLock {
                if (!vault.endRead() || binding != relayBinding(owner, id)) return@withLock RelayVault.Read()
                read?.let { checked(binding, it) }
            }
        }

    internal suspend fun keepRelay(
        owner: ReportOwner, id: String, grant: RelayGrant?, wall: Long, elapsed: Long,
        refused: Set<String> = emptySet(), discard: Boolean = true, bootId: Int? = null,
    ) {
        withStoredLock {
            val binding = relayBinding(owner, id) ?: return@withStoredLock
            val kept = grant?.forStorage(id, wall, elapsed, bootId)
            if (grant != null && kept == null) return@withStoredLock
            store.keptRelays?.write(binding, kept, refused, discard)
        }
    }

    /** 获取短期中继令牌；当 `/api/v1/me` 未返回 `relayGroups` 时将令牌中的分组权限同步回已登录账号。 */
    suspend fun relayToken(rd: Boolean = false): RelayToken {
        val (startGen, owner) = mutex.withLock { generation to reportOwners.value }
        val result = authorized { token ->
            service.relayToken(token, rd)
        }
        val tokenGroups = result.relayGroups?.takeIf { it.isNotEmpty() }
            ?: Relay.relayTokenGroups(result.token)?.takeIf { it.isNotEmpty() }
        if (tokenGroups != null) {
            updateAccount(startGen) {
                if (owner.isCurrent() && it.relayGroups == null) it.copy(relayGroups = tokenGroups) else it
            }
        }
        return result
    }

    private fun daemonKey(owner: String, host: String): String {
        val scope = "${service.baseUrl}\u0000$owner\u0000$host".toByteArray()
        return "yuyu-daemon-retry-" + Base64Url.encode(CryptoPrimitives.sha256(scope))
    }

    /** Only the button for a displayed target may call this, never lookup or backfill. */
    fun reviewDaemon(host: String, session: Long = sessionGeneration): DaemonApproval? {
        val owner = (status.value as? AccountStatus.SignedIn)?.account?.profile?.id ?: return null
        if (session != generation) return null
        return store.daemonRequests.review(this, session, daemonKey(owner, host))
    }

    suspend fun delegateDaemon(
        info: DaemonClientInfo,
        mode: DaemonDelegationMode = DaemonDelegationMode.NEW,
        approval: DaemonApproval? = null,
        onDeliver: () -> Unit = {},
        reapprove: suspend (DaemonReapproval) -> Boolean = { false },
        beforeIssue: () -> Unit = {},
    ): DelegatedDaemon {
        val caller = currentCoroutineContext()
        val host = requireNotNull(info.verifiedHostId?.takeIf { it.matches(Regex("[0-9a-f]{32}")) })
        val (owner, signing) = mutex.withLock {
            val owner = stored?.account?.profile?.id ?: throw AccountNotSignedInException()
            owner to generation
        }
        val attempt = store.daemonRequests.Attempt(this, signing, daemonKey(owner, host), approval, nowMs)
        fun checkOwner() {
            if (generation != signing || (status.value as? AccountStatus.SignedIn)?.account?.profile?.id != owner) {
                throw AccountNotSignedInException()
            }
            check(info.verifiedHostId == host)
        }
        fun checkApproval() {
            caller.ensureActive()
            checkOwner()
            beforeIssue()
        }

        checkApproval()
        check(info.issuing.compareAndSet(false, true)) { "Daemon delegation already in progress" }
        try {
            attempt.open()
            if (attempt.needsReplacement() && !attempt.replace(DaemonReapproval.EXPIRED, reapprove, ::checkApproval)) {
                throw AccountServiceException("request_expired", "Request expired", 409)
            }
            var livePrepare = false
            var prepared: DaemonReservation? = null
            var deliveryStarted = false
            var preparedAt = 0L
            try {
                while (prepared == null) {
                    try {
                        // Collect a late prepare response even on cancellation so we can discard it.
                        daemonRequest(::checkApproval) { bearer ->
                            withContext(NonCancellable) {
                                checkApproval()
                                val id = attempt.prepareId(::checkApproval)
                                checkApproval()
                                preparedAt = nowMs()
                                val request = info.copy().apply { pendingDeviceId = id }
                                try {
                                    prepared = service.prepareDaemon(bearer, request, mode, language())
                                } catch (e: AccountServiceException) {
                                    if (e.status == 409) livePrepare = runCatching { checkApproval() }.isSuccess
                                    throw e
                                }
                            }
                        }
                    } catch (e: AccountServiceException) {
                        if (!attempt.conflict(e, livePrepare) ||
                            !attempt.replace(DaemonReapproval.REVOKED, reapprove, ::checkApproval)
                        ) throw e
                        livePrepare = false
                    }
                }
                val reservation = checkNotNull(prepared)
                if (reservation.account.id != owner) throw AccountNotSignedInException()
                val issued = daemonRequest(::checkApproval) { bearer ->
                    checkApproval()
                    check(nowMs() - preparedAt in 0L until 300_000L) { "Daemon reservation expired" }
                    onDeliver()
                    deliveryStarted = true
                    try {
                        service.deliverDaemon(bearer, reservation, language())
                    } catch (e: AccountServiceException) {
                        if (e.isBearerChallenge()) deliveryStarted = false
                        throw e
                    }
                }
                checkApproval()
                return issued
            } catch (e: AccountServiceException) {
                if (prepared != null) attempt.conflict(e, false)
                throw e
            } finally {
                val unused = prepared
                if (unused != null && unused.account.id == owner && !deliveryStarted) {
                    // Only the original issuer may abandon the original, unclaimed ticket.
                    withContext(NonCancellable) {
                        runCatching {
                            daemonRequest(::checkOwner) { bearer ->
                                service.discardDaemon(bearer, unused, language())
                            }
                        }
                    }
                }
            }
        } finally {
            attempt.finish()
            info.issuing.set(false)
        }
    }

    private fun AccountServiceException.isBearerChallenge(): Boolean =
        status == 401 && (code == "invalid_token" || code == "unauthorized")

    // An invalid_grant from handoff refers to the ticket, not the phone's OAuth login.
    private suspend fun <T> daemonRequest(validate: () -> Unit, post: suspend (String) -> T): T {
        validate()
        val token = accessToken() ?: throw AccountNotSignedInException()
        validate()
        return try {
            post(token)
        } catch (e: AccountServiceException) {
            if (!e.isBearerChallenge()) throw e
            validate()
            val fresh = accessToken(refused = token) ?: throw AccountNotSignedInException()
            validate()
            post(fresh)
        }
    }

    private fun ReportOwner.isCurrent(): Boolean = session.isCurrent && this === reportOwners.value

    suspend fun supportsReportAssistant(owner: ReportOwner): Boolean {
        if (!isOfficial || !service.canAskReportAssistant || !owner.isCurrent()) return false
        return try {
            authorized { token ->
                owner.isCurrent() && service.supportsReportAssistant(token) && owner.isCurrent()
            }.also { owner.supportsSubmissions = it }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }

    /** Submits a diagnostic report bundle and returns its report id (e.g. `KR-XXXXXX`). */
    suspend fun submitReport(
        bundle: ByteArray,
        description: String,
        version: String,
        platform: String,
        owner: ReportOwner = reportOwners.value,
        assistantConsent: Boolean = false,
    ): String {
        val submissionId = if (owner.supportsSubmissions && isOfficial) UUID.randomUUID() else null
        if (assistantConsent && submissionId == null) throw AccountNotSignedInException()
        return authorized { token ->
            if (!owner.isCurrent()) throw AccountNotSignedInException()
            val receipt = service.submitReport(
                token, bundle, description, version, platform, language = language(),
                assistantConsent = assistantConsent, submissionId = submissionId,
            )
            if (!owner.isCurrent()) throw AccountNotSignedInException()
            receipt
        }
    }

    /**
     * 获取当前有效的访问令牌；若已过期或与 [refused] 相同则串行刷新。
     * 未登录或网络失败返回 null；若服务端吊销了登录态则自动登出。
     * With [owner], only while that account is the one signed in.
     */
    suspend fun accessToken(refused: String? = null, owner: String? = null): String? {
        val startGen = mutex.withLock {
            val signedIn = stored
            if (signedIn == null || _status.value !is AccountStatus.SignedIn) return null
            if (owner != null && signedIn.account.profile.id != owner) return null
            generation
        }
        return try {
            accessTokenOrThrow(startGen, refused)
        } catch (e: Throwable) {
            handleError(e, expectedGen = startGen)
            null
        }
    }

    private suspend fun <T> authorized(block: suspend (accessToken: String) -> T): T {
        val startGen = mutex.withLock {
            if (stored == null || _status.value !is AccountStatus.SignedIn) throw AccountNotSignedInException()
            generation
        }
        return try {
            val token = accessTokenOrThrow(startGen, refused = null)
            try {
                block(token)
            } catch (e: AccountServiceException) {
                // Report uploads can receive either bearer rejection code.
                if (e.code == "invalid_token" || e.code == "unauthorized") {
                    block(accessTokenOrThrow(startGen, refused = token))
                } else {
                    throw e
                }
            }
        } catch (_: SignedOutMidflightException) {
            throw AccountNotSignedInException()
        } catch (e: NoAccessException) {
            throw e.cause
        } catch (e: Throwable) {
            handleError(e, expectedGen = startGen)
            throw e
        }
    }

    private suspend fun isRenewed(): Boolean = mutex.withLock { renewing != null }

    private suspend fun accessTokenOrThrow(expectedGen: Long, refused: String?): String {
        val renewed = mutex.withLock {
            if (generation != expectedGen) throw SignedOutMidflightException()
            renewing
        }
        if (renewed != null && company != null) {
            val token = try {
                withContext(dispatcher) { company.access(renewed, refused, renewer) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                throw NoAccessException(e)
            } finally {
                follow()
            }
            if (generation != expectedGen) throw SignedOutMidflightException()
            return token
        }
        val deferred: CompletableDeferred<String> = mutex.withLock {
            // A late rejection must never borrow a replacement sign-in's cached token.
            if (generation != expectedGen) throw SignedOutMidflightException()
            val current = access
            if (current != null && current.token != refused && current.expiresAtMs > nowMs()) {
                return current.token
            }
            if (service.isSelfHosted) {
                throw AccountServiceException(
                    code = "invalid_grant",
                    message = "Self-hosted sign-in expired",
                    status = 401,
                    reason = "expired",
                )
            }
            val inFlight = refreshing
            if (inFlight != null) {
                inFlight
            } else {
                val rt = stored?.refreshToken?.takeIf { it.isNotEmpty() } ?: throw SignedOutMidflightException()
                val refreshGen = generation
                val created = CompletableDeferred<String>()
                refreshing = created
                // 必须在独立的 backgroundScope 中执行 Refresh Token 轮转：
                // OAuth 刷新令牌为单次使用，若直接跑在调用方协程（如 UI LaunchedEffect 或重连任务），
                // 用户按返回键/切后台取消调用方协程会导致新 refreshToken 未落盘而旧 token 已在服务端作废，
                // 下次打开立刻触发 refresh_token_reused 吊销整个登录态。
                backgroundScope.launch {
                    try {
                        val tokens = service.refresh(rt)
                        val rotatedRefresh = tokens.refreshToken?.takeIf { it.isNotEmpty() }
                            ?: throw AccountServiceException("server_error", "Missing refresh_token", 200, reason = "invalid_response")
                        val newAccess = withContext(NonCancellable) {
                            mutex.withLock {
                                val kept = stored
                                if (refreshGen != generation || kept == null) {
                                    backgroundScope.launch { runCatching { service.revoke(rotatedRefresh) } }
                                    throw SignedOutMidflightException()
                                }
                                val rotated = kept.copy(refreshToken = rotatedRefresh, relayLogin = null)
                                val previous = relayBinding(kept)
                                val current = relayBinding(rotated)
                                val updated = if (previous != null && current != null && previous != current) {
                                    rotated.copy(relayLogin = AccountStore.RelayLogin(previous, current))
                                } else rotated
                                stored = updated
                                access = CachedAccess(tokens.accessToken, tokens.accessExpiresAtMs)
                                val written = writeStoredWithRetry(updated)
                                dirtyStored = !written
                                // Over before the token is out: whoever is refused it needs a new refresh, not this one.
                                refreshing = null
                                tokens.accessToken
                            }
                        }
                        created.complete(newAccess)
                    } catch (e: Throwable) {
                        withContext(NonCancellable) {
                            mutex.withLock {
                                if (refreshing === created) refreshing = null
                            }
                        }
                        created.completeExceptionally(e)
                    }
                }
                created
            }
        }
        val token = deferred.await()
        if (generation != expectedGen) throw SignedOutMidflightException()
        return token
    }

    /**
     * Changes the kept sign-in and writes or removes it under one lock. Let go in between, an older
     * copy could land on a newer refresh token, or bring back a sign-in that was signed out. All of
     * it runs on the IO threads, so the lock never waits for the caller's thread, such as the UI's.
     */
    private suspend fun <T> withStoredLock(change: suspend () -> T): T =
        withContext(NonCancellable + dispatcher) { mutex.withLock { change() } }

    /** Changes the account kept with the sign-in, and writes again what could not be written before. */
    private suspend fun updateAccount(expectedGen: Long, change: (SignedInAccount) -> SignedInAccount) {
        withStoredLock {
            val kept = stored
            if (expectedGen != generation || kept == null) return@withStoredLock
            val changed = change(kept.account)
            val updated = kept.copy(
                account = changed,
                relayLogin = kept.relayLogin?.takeIf { kept.account.profile.id == changed.profile.id },
            )
            val renewed = renewing
            if (renewed != null) {
                stored = updated
                setStatusLocked(AccountStatus.SignedIn(updated.account))
                company?.update(updated.account, renewed)
                return@withStoredLock
            }
            if (updated == kept && !dirtyStored) return@withStoredLock
            if (kept.account.profile.id != updated.account.profile.id) store.keptRelays?.clear(relayBinding(kept))
            stored = updated
            setStatusLocked(AccountStatus.SignedIn(updated.account))
            dirtyStored = !writeStoredWithRetry(updated)
        }
    }

    /** 在 IO 线程持久化账号刷新令牌，遇到底层密钥库瞬态抖动时短重试最多 3 次，返回是否成功落盘。 */
    private suspend fun writeStoredWithRetry(updated: AccountStore.Stored): Boolean =
        withContext(dispatcher) {
            for (attempt in 0 until 3) {
                try {
                    store.write(updated)
                    return@withContext true
                } catch (_: Throwable) {
                    if (attempt < 2) delay(50L * (attempt + 1))
                }
            }
            false
        }

    private fun mergeCheckedAccount(previous: SignedInAccount, reading: AccountReading): SignedInAccount {
        val incoming = reading.account
        if (previous.profile.id != incoming.profile.id) return incoming
        val mergedProfile = incoming.profile.copy(
            name = if (reading.nameAuthoritative) incoming.profile.name else previous.profile.name,
            avatarUrl = if (reading.avatarUrlAuthoritative) incoming.profile.avatarUrl else previous.profile.avatarUrl,
        )
        return if (mergedProfile == incoming.profile) incoming else incoming.copy(profile = mergedProfile)
    }

    private fun keepLocked(given: Exchanged, account: SignedInAccount) {
        val tokens = given.tokens
        // The access of a sign-in that is renewed runs out unseen, and only its session holds what renews it.
        val isShort = service.isSelfHosted && given.renewable == null
        val persistedAccount = if (isShort) account.copy(accessExpiresAtMs = tokens.accessExpiresAtMs) else account
        val kept = AccountStore.Stored(
            refreshToken = if (given.renewable == null) tokens.refreshToken else null,
            account = persistedAccount,
            accessToken = if (isShort) tokens.accessToken else null,
            accessExpiresAtMs = if (isShort) tokens.accessExpiresAtMs else null,
        )
        val replaced = company?.takeIf { renewing != null }
        if (company != null) renewing = company.adopt(kept, given.renewable) else store.write(kept)
        attempt = null
        isUnread = false
        val before = stored?.account?.profile?.id
        store.keptRelays?.clear(stored?.let(::relayBinding))
        advanceSession(signingOut = before != null && before != account.profile.id, signedIn = true)
        stored = kept
        dirtyStored = false
        access = if (given.renewable == null) CachedAccess(tokens.accessToken, tokens.accessExpiresAtMs) else null
        resetClientMetadataSyncLocked()
        setStatusLocked(AccountStatus.SignedIn(persistedAccount))
        followLocked()
        // Nobody has to wait for the sign-in this one took the place of.
        if (replaced != null) backgroundScope.launch { replaced.giveBack(service) }
    }

    // Company sign-ins that are renewed

    /**
     * Tells whether the app is in front. Only there is a company sign-in renewed by itself, before its access runs
     * out; coming back catches up at once.
     */
    fun setForeground(isInFront: Boolean) {
        if (company == null || this.isInFront == isInFront) return
        this.isInFront = isInFront
        backgroundScope.launch { if (isInFront) wake() else follow() }
    }

    /**
     * Renews a company sign-in now if that is due or failed before, as once the network is back or the user asks.
     * What did not work when one began or ended is made up for as well. Only for an app in front: Android can stop
     * one in the background while the answer is on its way.
     */
    suspend fun wake() {
        val company = company ?: return
        val isRenewed = withStoredLock {
            company.catchUp()
            readAgainLocked()
            renewing != null
        }
        backgroundScope.launch { company.giveBack(service) }
        if (!isRenewed) return
        withContext(dispatcher) { company.renewIfDue(renewer, urgently = true) }
        follow()
    }

    private suspend fun follow() = withStoredLock { followLocked() }

    /** Takes over what became of the company sign-in, whoever renewed, replaced or ended it. */
    private fun followLocked() {
        val renewed = renewing
        if (company != null && renewed != null) {
            val view = company.view()
            if (view.signIn == null || view.account == null) return forgetStateLocked(view.ended)
            if (view.signIn != renewed) {
                renewing = view.signIn
                advanceSession(signedIn = true)
                resetClientMetadataSyncLocked()
                stored = AccountStore.Stored(account = view.account)
                setStatusLocked(AccountStatus.SignedIn(view.account))
            }
            _renewal.value = view.renewal
        } else {
            _renewal.value = SignInRenewal()
        }
        listenLocked()
        planLocked()
    }

    private fun listenLocked() {
        val session = company?.takeIf { renewing != null }
        if (session == null) {
            listening?.cancel()
            listening = null
        } else if (listening == null) {
            listening = backgroundScope.launch { session.changes.collect { follow() } }
        }
    }

    /** Sets the timer for what comes next of the company sign-in. */
    private fun planLocked() {
        val company = company ?: return
        val dueMs = if (isInFront && renewing != null) company.nextWakeMs() else null
        val set = timer
        // One that is due sooner plans again anyway, so not every request sets a new one.
        if (dueMs != null && set != null && set.dueMs <= dueMs) return
        set?.job?.cancel()
        timer = dueMs?.let { Timer(it) }?.also { next ->
            val pauseMs = maxOf(next.dueMs - company.time.elapsedMs(), 1_000L)
            next.job = backgroundScope.launch {
                delay(pauseMs)
                val isGivenUp = withStoredLock {
                    if (timer !== next) return@withStoredLock true
                    timer = null
                    false
                }
                if (isGivenUp) return@launch
                company.renewIfDue(renewer)
                follow()
            }
        }
    }

    /**
     * Releases credentials when switching away from this server instance:
     * - For official hosted accounts, only clears in-memory caches and leaves the persisted
     *   personal sign-in intact so switching back or restarting never logs out the user.
     * - For self-hosted company accounts, revokes the short-lived bearer token on the server,
     *   clears local storage, and transitions status to [SignedOutReason.EXPIRED] so stale
     *   "Signed in" state never remains.
     *
     * With [keepSignIn], as when the same server gets a new scope over the same store, the saved
     * sign-in stays valid whatever the server.
     *
     * [onForgotten] runs before the server is told, which may take long to answer or never do.
     */
    suspend fun clearInMemoryForSwitch(keepSignIn: Boolean = false, onForgotten: () -> Unit = {}) {
        val revoke: (suspend () -> Unit)? = withContext(NonCancellable) {
            mutex.withLock {
                attempt = null
                val renewed = company?.takeIf { renewing != null }
                if (service.isSelfHosted && !keepSignIn) {
                    // It can hold the key of a sign-in that was never finished.
                    runCatching { store.removePending() }
                    val hadSession = stored != null || access != null || _status.value is AccountStatus.SignedIn
                    val currentAccess = (access?.token ?: stored?.accessToken)?.takeIf { it.isNotEmpty() }
                    forgetStateLocked(if (hadSession) SignedOutReason.EXPIRED else null)
                    when {
                        renewed != null -> suspend { renewed.giveBack(service) }
                        currentAccess != null -> suspend { service.revokeAccessToken(currentAccess) }
                        else -> null
                    }
                } else {
                    if (!keepSignIn) store.keptRelays?.clear(stored?.let(::relayBinding))
                    advanceSession(signedIn = _status.value is AccountStatus.SignedIn)
                    access = null
                    refreshing = null
                    resetClientMetadataSyncLocked()
                    if (renewed != null) {
                        // From here on it is the new scope's, so nothing here may end it.
                        renewing = null
                        stored = null
                        followLocked()
                    }
                    null
                }
            }
        }
        onForgotten()
        if (revoke != null) {
            backgroundScope.launch { runCatching { revoke() } }.join()
        }
    }

    /** 仅在错误对应当前 generation 时执行登出，防止旧请求迟到错误误踢刚登录的新账号。 */
    private suspend fun handleError(error: Throwable, expectedGen: Long) {
        val serviceErr = error as? AccountServiceException ?: return
        withStoredLock<Unit> {
            if (expectedGen != generation) return@withStoredLock
            val renewed = company?.takeIf { renewing != null }
            // The session judges what a renewal is told. Here only the refusal of a request itself counts.
            if (renewed != null && serviceErr.status !in 401..403) return@withStoredLock
            val reason = when (serviceErr.code) {
                "invalid_grant" -> SignedOutReason.fromServiceReason(serviceErr.reason)
                "account_disabled" -> SignedOutReason.DISABLED
                "invalid_token" -> {
                    if (serviceErr.reason == "account_disabled") SignedOutReason.DISABLED
                    else if (service.isSelfHosted) SignedOutReason.EXPIRED
                    else SignedOutReason.INVALID
                }
                "unauthorized" -> {
                    if (!service.isSelfHosted) return@withStoredLock
                    if (serviceErr.reason == "account_disabled") SignedOutReason.DISABLED
                    else SignedOutReason.EXPIRED
                }
                else -> return@withStoredLock
            }
            forgetStateLocked(reason)
            if (renewed != null) backgroundScope.launch { renewed.giveBack(service) }
        }
    }

    private fun forgetStateLocked(reason: SignedOutReason?) {
        val binding = stored?.let(::relayBinding)
        advanceSession(signingOut = stored != null)
        stored = null
        access = null
        dirtyStored = false
        resetClientMetadataSyncLocked()
        val renewed = renewing
        renewing = null
        setStatusLocked(AccountStatus.SignedOut(reason = reason, failure = null))
        // One of its own only: the next one may be there already.
        if (company != null && renewed != null) company.discard(renewed) else runCatching { store.remove(binding) }
        followLocked()
    }

    private fun setStatusLocked(next: AccountStatus): AccountStatus {
        val newLogin = activeReportOwner.value.session !== sessions.value
        val newProfile = _status.value.accountOrNull?.profile?.id != next.accountOrNull?.profile?.id
        if (!newLogin && newProfile) {
            endVoice()
            activeVoiceSession.value = newSession(generation, next is AccountStatus.SignedIn)
        }
        if (newLogin || newProfile) {
            activeReportOwner.value = ReportOwner(sessions.value)
        }
        if (_status.value != next) {
            _status.value = next
        }
        return _status.value
    }

    companion object {
        /** How long a sign-out waits before it asks a service that was away once more. */
        internal const val REVOKE_RETRY_DELAY_MS = 1_500L

        /**
         * Returns true only when [rawUri] has the exact scheme, authority, and path of
         * [expectedRedirectUri] (defaulting to [AccountService.DEFAULT_REDIRECT_URI]).
         */
        fun isCallbackAddress(
            rawUri: String,
            expectedRedirectUri: String = AccountService.DEFAULT_REDIRECT_URI,
        ): Boolean {
            val trimmed = rawUri.trim()
            if (trimmed != rawUri || trimmed.isEmpty() || trimmed.any { it.code <= 0x1F || it.code == 0x7F }) return false
            val incoming = runCatching { URI(trimmed) }.getOrNull() ?: return false
            val expected = runCatching { URI(expectedRedirectUri.trim()) }.getOrNull() ?: return false
            val incomingScheme = incoming.scheme ?: return false
            val expectedScheme = expected.scheme ?: return false
            if (!incomingScheme.equals(expectedScheme, ignoreCase = true)) return false
            val incomingAuth = incoming.rawAuthority.orEmpty()
            val expectedAuth = expected.rawAuthority.orEmpty()
            if (!incomingAuth.equals(expectedAuth, ignoreCase = true)) return false
            return incoming.rawPath == expected.rawPath && incoming.rawFragment == null
        }

        internal fun matchesExpectedCallback(rawUri: String, expectedState: String, redirect: String): Boolean {
            if (!isCallbackAddress(rawUri, redirect)) return false
            val items = queryItems(rawUri)
            val incomingState = items.singleOrNull { it.first == "state" }?.second
                ?.takeIf { it.isNotEmpty() } ?: return false
            val result = items.singleOrNull { it.first == "code" || it.first == "error" } ?: return false
            if (result.second.isBlank()) return false
            return constantTimeEquals(incomingState, expectedState)
        }

        private fun constantTimeEquals(a: String, b: String): Boolean =
            MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

        /** The first value of each name. */
        internal fun parseQueryParams(url: String): Map<String, String> {
            val out = LinkedHashMap<String, String>()
            for ((name, value) in queryItems(url)) if (name !in out) out[name] = value
            return out
        }

        /** Every name and value in the query of [url], in their order. */
        private fun queryItems(url: String): List<Pair<String, String>> {
            val rawQuery = try {
                URI(url).rawQuery
            } catch (_: Exception) {
                url.substringAfter('?', "").substringBefore('#').takeIf { it.isNotEmpty() }
            } ?: return emptyList()
            val out = ArrayList<Pair<String, String>>()
            for (part in rawQuery.split('&')) {
                if (part.isEmpty()) continue
                val eq = part.indexOf('=')
                val rawKey = if (eq >= 0) part.substring(0, eq) else part
                val rawVal = if (eq >= 0) part.substring(eq + 1) else ""
                val key = runCatching { URLDecoder.decode(rawKey.replace("+", "%20"), Charsets.UTF_8.name()) }.getOrNull() ?: continue
                val value = runCatching { URLDecoder.decode(rawVal.replace("+", "%20"), Charsets.UTF_8.name()) }.getOrNull() ?: ""
                out += key to value
            }
            return out
        }
    }
}
