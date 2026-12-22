package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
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
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.voice.VoiceInputSecretStore
import java.io.IOException
import java.net.URI
import java.net.URLDecoder

/**
 * 持久化保存本机登录态（仅存 refreshToken 与最近拉取的账号档案，accessToken 只保存在内存中）。
 */
class AccountStore(
    private val store: SecretStore,
    private val voice: VoiceInputSecretStore = VoiceInputSecretStore(store),
    private val resetVoiceEngine: () -> Unit = {},
) {
    @Serializable
    internal data class Stored(
        val refreshToken: String? = null,
        val account: SignedInAccount,
        /** Stored only for refreshless self-hosted sessions within their short 15-minute lifetime. */
        val accessToken: String? = null,
        val accessExpiresAtMs: Long? = null,
    )

    internal fun read(): Stored? {
        val raw = store.read(ITEM_KEY) ?: return null
        return YuyuJson.decodeFromString(Stored.serializer(), raw.toString(Charsets.UTF_8))
    }

    internal fun write(stored: Stored) {
        val bytes = YuyuJson.encodeToString(Stored.serializer(), stored).toByteArray(Charsets.UTF_8)
        store.write(bytes, ITEM_KEY)
    }

    internal fun remove() {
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
    )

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

    /** Whether the browser sign-in that [callbackUrl] ends was started with this store and is still open. */
    fun awaitsCallback(callbackUrl: String): Boolean {
        val pending = runCatching { readPending() }.getOrNull() ?: return false
        return pending.state == YuyuAccount.parseQueryParams(callbackUrl)["state"]
    }

    internal val daemonRequests = DaemonRequests(store)

    companion object {
        const val ITEM_KEY: String = "kettu-account"
        const val PENDING_KEY: String = "kettu-account-sign-in"
    }
}

/**
 * Kettu 账号状态管理器（对照 iOS `Account/YuyuAccount.swift`）：
 * - 通过 PKCE 拉起浏览器登录并在回调后校验 `state`、换取令牌并拉取 `/api/v1/me`；
 * - 并发安全的单飞（single-flight）刷新机制，防止旧刷新令牌被重复使用触发家族吊销；
 * - 通过 [status] `StateFlow` 实时向 UI 与中继服务广播登录状态变更。
 */
class YuyuAccount(
    private val service: AccountService,
    private val store: AccountStore,
    private val clientProvider: suspend () -> AccountClientInfo,
    private val language: () -> String = { "en" },
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val instanceKey: String = ServerInstance.OFFICIAL_KEY,
    private val canSignIn: () -> Boolean = { true },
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
    ) : this(
        service = service,
        store = store,
        clientProvider = { client },
        language = language,
        nowMs = nowMs,
        instanceKey = instanceKey,
        canSignIn = canSignIn,
    )

    private data class CachedAccess(val token: String, val expiresAtMs: Long)
    private class SignedOutMidflightException : Exception()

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

    private val mutex = Mutex()
    private val backgroundScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var stored: AccountStore.Stored?
    private var access: CachedAccess? = null
    private var refreshing: CompletableDeferred<String>? = null
    /** 标记内存中已有较新的 refreshToken/档案但磁盘写盘曾经失败，需在后续操作中补写。 */
    private var dirtyStored: Boolean = false

    /** 每次切换账号、取消或登出递增，用于丢弃过期并发请求的返回结果。 */
    class Session internal constructor(val generation: Long) {
        internal val ended = CompletableDeferred<Unit>()
        val isCurrent: Boolean get() = !ended.isCompleted
    }

    private val activeSession = MutableStateFlow(Session(0L))
    val sessions = activeSession.asStateFlow()

    private val generation get() = activeSession.value.generation

    private fun advanceSession(signingOut: Boolean = false) {
        val old = activeSession.value
        old.ended.complete(Unit)
        if (signingOut) runCatching { store.clearVoiceInput() }
        activeSession.value = Session(old.generation + 1L)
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

    private val _status: MutableStateFlow<AccountStatus>

    /** 当前账号状态流。 */
    val status: StateFlow<AccountStatus>
        get() = _status.asStateFlow()

    /** 兼容 iOS `statuses()` 语义的状态流。 */
    fun statuses(): Flow<AccountStatus> = status

    init {
        val loaded = try {
            store.read()
        } catch (_: Exception) {
            null
        }
        val initial = if (loaded == null) {
            stored = null
            AccountStatus.PlainSignedOut
        } else if (service.isSelfHosted) {
            val expectedId = service.expectedInstanceId
            val token = loaded.accessToken?.takeIf { it.isNotEmpty() }
            val expiresAt = loaded.accessExpiresAtMs ?: 0L
            val idMatches = expectedId == null || loaded.account.instanceId == expectedId
            if (!idMatches || token == null || expiresAt <= nowMs()) {
                stored = null
                access = null
                runCatching { store.remove() }
                AccountStatus.SignedOut(
                    reason = if (idMatches && token != null) SignedOutReason.EXPIRED else null,
                    failure = null,
                )
            } else {
                stored = loaded
                access = CachedAccess(token = token, expiresAtMs = expiresAt)
                AccountStatus.SignedIn(loaded.account.copy(accessExpiresAtMs = expiresAt))
            }
        } else if (loaded.refreshToken.isNullOrEmpty()) {
            stored = null
            AccountStatus.PlainSignedOut
        } else {
            stored = loaded
            AccountStatus.SignedIn(loaded.account)
        }
        _status = MutableStateFlow(initial)
    }

    /** 构造指定语言下的官网路径（如 `/account/`、`/account/devices/`）。 */
    fun page(path: String): String = service.page(path, language())

    /**
     * 执行完整网页 OAuth 2.0 PKCE 登录流程：
     * [openWeb] 负责拉起系统浏览器/Custom Tabs 并返回最终重定向回来的回调 URI 字符串；
     * 用户主动取消请抛出 [SignInCancelledException]。
     */
    suspend fun signIn(openWeb: suspend (url: String) -> String): AccountStatus {
        val (signingGen, pkce, state, signInUrl) = mutex.withLock {
            if (_status.value !is AccountStatus.SignedOut) return _status.value
            if (!canSignIn()) {
                return setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.POLICY_BLOCKED))
            }
            val client = try {
                clientProvider()
            } catch (_: IOException) {
                return setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.LOCAL))
            }
            val p = PKCE.generate()
            val s = randomToken(24)
            advanceSession()
            val gen = generation
            setStatusLocked(AccountStatus.SigningIn)
            val url = service.signInUrl(challenge = p.challenge, state = s, client = client, language = language())
            Quadruple(gen, p, s, url)
        }
        // Kept until its callback is read, so one that comes after Android ended the app still signs in.
        keepPending(AccountStore.PendingSignIn(verifier = pkce.verifier, state = state, instanceKey = instanceKey))

        val callbackUrl = try {
            openWeb(signInUrl)
        } catch (e: Throwable) {
            // A caller that went away, as a page closed with its activity, leaves the callback to completeSignIn.
            if (e !is CancellationException) dropPending()
            return mutex.withLock {
                if (generation != signingGen) return@withLock _status.value
                if (e is SignInCancelledException || e is CancellationException) {
                    setStatusLocked(AccountStatus.PlainSignedOut)
                } else {
                    setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.LOCAL))
                }
            }
        }
        dropPending()
        return finishSignIn(signingGen, pkce.verifier, state, callbackUrl)
    }

    /**
     * Completes a sign-in whose callback came with no sign-in waiting for it, as after Android
     * ended the app while the browser was open, with the verifier and state kept when it started;
     * null when no such sign-in was started, or another one is under way.
     */
    suspend fun completeSignIn(callbackUrl: String): AccountStatus? {
        val pending = withContext(Dispatchers.IO) { runCatching { store.readPending() }.getOrNull() } ?: return null
        if (pending.instanceKey != null && pending.instanceKey != instanceKey) return null
        dropPending()
        val signingGen = mutex.withLock {
            if (_status.value !is AccountStatus.SignedOut) return null
            if (!canSignIn()) return null
            advanceSession()
            setStatusLocked(AccountStatus.SigningIn)
            generation
        }
        return finishSignIn(signingGen, pending.verifier, pending.state, callbackUrl)
    }

    private suspend fun keepPending(pending: AccountStore.PendingSignIn) {
        withContext(NonCancellable + Dispatchers.IO) { runCatching { store.writePending(pending) } }
    }

    private suspend fun dropPending() {
        withContext(NonCancellable + Dispatchers.IO) { runCatching { store.removePending() } }
    }

    private suspend fun finishSignIn(signingGen: Long, verifier: String, state: String, callbackUrl: String): AccountStatus {
        val query = parseQueryParams(callbackUrl)
        val callbackError = mutex.withLock<AccountStatus?> {
            if (generation != signingGen) return@withLock _status.value
            if (query["state"] != state) {
                return@withLock setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.SERVICE))
            }
            when (query["error"]) {
                null -> null
                "access_denied" -> setStatusLocked(AccountStatus.PlainSignedOut)
                "device_limit" -> setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.DEVICE_LIMIT))
                "group_not_allowed" -> setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.NOT_ALLOWED))
                "provider_failed" -> setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.PROVIDER_FAILED))
                "account_disabled" -> setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.DISABLED))
                "client_upgrade_required" -> setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.UPGRADE_REQUIRED))
                else -> setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.SERVICE))
            }
        }
        if (callbackError != null) return callbackError

        val code = query["code"]?.takeIf { it.isNotEmpty() }
            ?: return mutex.withLock {
                if (generation != signingGen) _status.value
                else setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.SERVICE))
            }

        var exchanged: TokenSet? = null
        return try {
            val tokens = service.exchangeCode(code, verifier)
            exchanged = tokens
            val reading = service.me(tokens.accessToken, language())
            mutex.withLock {
                if (generation != signingGen) throw SignedOutMidflightException()
                keepLocked(tokens, reading.account)
                _status.value
            }
        } catch (e: Throwable) {
            val refreshToRevoke = exchanged?.refreshToken?.takeIf { it.isNotEmpty() }
            val accessToRevoke = if (service.isSelfHosted) exchanged?.accessToken?.takeIf { it.isNotEmpty() } else null
            if (refreshToRevoke != null) {
                backgroundScope.launch { runCatching { service.revoke(refreshToRevoke) } }
            } else if (accessToRevoke != null) {
                backgroundScope.launch { runCatching { service.revokeAccessToken(accessToRevoke) } }
            }
            mutex.withLock {
                if (generation != signingGen) return@withLock _status.value
                if (e is SignedOutMidflightException || e is CancellationException) {
                    setStatusLocked(AccountStatus.PlainSignedOut)
                } else {
                    setStatusLocked(AccountStatus.SignedOut(reason = null, failure = SignInFailure.fromError(e)))
                }
            }
        }
    }

    /** 放弃进行中的登录流程，丢弃之后才到达的回调。 */
    suspend fun cancelSignIn() {
        mutex.withLock {
            if (_status.value !is AccountStatus.SigningIn) return
            advanceSession()
            setStatusLocked(AccountStatus.PlainSignedOut)
        }
        dropPending()
    }

    /** 登出当前账号：立即原子清空本地登录态并递增 generation，避免与并发刷新竞态导致登出失效；旧令牌与在途新令牌均异步吊销。 */
    suspend fun signOut() {
        val revoking = withStoredLock {
            // 立即递增 generation 并清空本地登录态：
            // 若此时有在途 refresh，它返回后检测到 refreshGen != generation 会自动 revoke 刚换出的新令牌，绝不覆盖登出态。
            if (_status.value is AccountStatus.SigningIn) {
                advanceSession()
                setStatusLocked(AccountStatus.PlainSignedOut)
                return@withStoredLock null
            }
            val currentRefresh = stored?.refreshToken?.takeIf { it.isNotEmpty() }
            val currentAccess = if (service.isSelfHosted) {
                (access?.token ?: stored?.accessToken)?.takeIf { it.isNotEmpty() }
            } else {
                null
            }
            forgetStateLocked(null)
            // On its own, so leaving the page that signed out does not leave the token valid.
            when {
                currentRefresh != null -> backgroundScope.launch { runCatching { service.revoke(currentRefresh) } }
                currentAccess != null -> backgroundScope.launch { runCatching { service.revokeAccessToken(currentAccess) } }
                else -> null
            }
        }
        revoking?.join()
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
                if (e.code == "invalid_token") {
                    token = accessTokenOrThrow(checkingGen, refused = token)
                    service.me(token, language())
                } else {
                    throw e
                }
            }
            updateAccount(checkingGen) { mergeCheckedAccount(it, reading) }
            val stillSameGen = mutex.withLock { checkingGen == generation && stored != null }
            if (stillSameGen && !service.isSelfHosted) {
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
     */
    suspend fun syncClientMetadata(nameOverride: String? = null) {
        val (gen, accountId) = mutex.withLock {
            val kept = stored
            if (kept == null || _status.value !is AccountStatus.SignedIn) return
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
            deviceId = AccountClientMetadata.normalizeDeviceId(info?.deviceId),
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

    /** 获取短期中继令牌；当 `/api/v1/me` 未返回 `relayGroups` 时将令牌中的分组权限同步回已登录账号。 */
    suspend fun relayToken(rd: Boolean = false): RelayToken {
        val startGen = mutex.withLock { generation }
        val result = authorized { token ->
            service.relayToken(token, rd)
        }
        val tokenGroups = result.relayGroups?.takeIf { it.isNotEmpty() }
            ?: Relay.relayTokenGroups(result.token)?.takeIf { it.isNotEmpty() }
        if (tokenGroups != null) {
            updateAccount(startGen) { if (it.relayGroups == null) it.copy(relayGroups = tokenGroups) else it }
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

    /** Submits a diagnostic report bundle and returns its report id (e.g. `KR-XXXXXX`). */
    suspend fun submitReport(
        bundle: ByteArray,
        description: String,
        version: String,
        platform: String,
    ): String = authorized { token ->
        service.submitReport(token, bundle, description, version, platform, language = language())
    }

    /**
     * 获取当前有效的访问令牌；若已过期或与 [refused] 相同则串行刷新。
     * 未登录或网络失败返回 null；若服务端吊销了登录态则自动登出。
     */
    suspend fun accessToken(refused: String? = null): String? {
        val startGen = mutex.withLock {
            if (stored == null || _status.value !is AccountStatus.SignedIn) return null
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
        } catch (e: Throwable) {
            handleError(e, expectedGen = startGen)
            throw e
        }
    }

    private suspend fun accessTokenOrThrow(expectedGen: Long, refused: String?): String {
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
                                val updated = kept.copy(refreshToken = rotatedRefresh)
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
        withContext(NonCancellable + Dispatchers.IO) { mutex.withLock { change() } }

    /** Changes the account kept with the sign-in, and writes again what could not be written before. */
    private suspend fun updateAccount(expectedGen: Long, change: (SignedInAccount) -> SignedInAccount) {
        withStoredLock {
            val kept = stored
            if (expectedGen != generation || kept == null) return@withStoredLock
            val updated = kept.copy(account = change(kept.account))
            if (updated == kept && !dirtyStored) return@withStoredLock
            stored = updated
            setStatusLocked(AccountStatus.SignedIn(updated.account))
            dirtyStored = !writeStoredWithRetry(updated)
        }
    }

    /** 在 IO 线程持久化账号刷新令牌，遇到底层密钥库瞬态抖动时短重试最多 3 次，返回是否成功落盘。 */
    private suspend fun writeStoredWithRetry(updated: AccountStore.Stored): Boolean =
        withContext(Dispatchers.IO) {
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

    private fun keepLocked(tokens: TokenSet, account: SignedInAccount) {
        val persistedAccount = if (service.isSelfHosted) {
            account.copy(accessExpiresAtMs = tokens.accessExpiresAtMs)
        } else {
            account
        }
        val kept = AccountStore.Stored(
            refreshToken = tokens.refreshToken,
            account = persistedAccount,
            accessToken = if (service.isSelfHosted) tokens.accessToken else null,
            accessExpiresAtMs = if (service.isSelfHosted) tokens.accessExpiresAtMs else null,
        )
        store.write(kept)
        advanceSession()
        stored = kept
        dirtyStored = false
        access = CachedAccess(tokens.accessToken, tokens.accessExpiresAtMs)
        resetClientMetadataSyncLocked()
        setStatusLocked(AccountStatus.SignedIn(persistedAccount))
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
        val tokenToRevoke = withContext(NonCancellable) {
            mutex.withLock {
                if (service.isSelfHosted && !keepSignIn) {
                    val hadSession = stored != null || access != null || _status.value is AccountStatus.SignedIn
                    val currentAccess = (access?.token ?: stored?.accessToken)?.takeIf { it.isNotEmpty() }
                    forgetStateLocked(if (hadSession) SignedOutReason.EXPIRED else null)
                    currentAccess
                } else {
                    advanceSession(signingOut = false)
                    access = null
                    refreshing = null
                    resetClientMetadataSyncLocked()
                    null
                }
            }
        }
        onForgotten()
        if (tokenToRevoke != null) {
            backgroundScope.launch { runCatching { service.revokeAccessToken(tokenToRevoke) } }.join()
        }
    }

    /** 仅在错误对应当前 generation 时执行登出，防止旧请求迟到错误误踢刚登录的新账号。 */
    private suspend fun handleError(error: Throwable, expectedGen: Long) {
        val serviceErr = error as? AccountServiceException ?: return
        withStoredLock<Unit> {
            if (expectedGen != generation) return@withStoredLock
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
        }
    }

    private fun forgetStateLocked(reason: SignedOutReason?) {
        advanceSession(signingOut = stored != null)
        stored = null
        access = null
        dirtyStored = false
        resetClientMetadataSyncLocked()
        setStatusLocked(AccountStatus.SignedOut(reason = reason, failure = null))
        runCatching { store.remove() }
    }

    private fun setStatusLocked(next: AccountStatus): AccountStatus {
        if (_status.value != next) {
            _status.value = next
        }
        return _status.value
    }

    private data class Quadruple<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

    companion object {
        internal fun parseQueryParams(url: String): Map<String, String> {
            val rawQuery = try {
                URI(url).rawQuery
            } catch (_: Exception) {
                url.substringAfter('?', "").substringBefore('#').takeIf { it.isNotEmpty() }
            } ?: return emptyMap()
            val out = LinkedHashMap<String, String>()
            for (part in rawQuery.split('&')) {
                if (part.isEmpty()) continue
                val eq = part.indexOf('=')
                val rawKey = if (eq >= 0) part.substring(0, eq) else part
                val rawVal = if (eq >= 0) part.substring(eq + 1) else ""
                val key = runCatching { URLDecoder.decode(rawKey.replace("+", "%20"), Charsets.UTF_8.name()) }.getOrNull() ?: continue
                val value = runCatching { URLDecoder.decode(rawVal.replace("+", "%20"), Charsets.UTF_8.name()) }.getOrNull() ?: ""
                if (key !in out) {
                    out[key] = value
                }
            }
            return out
        }
    }
}
