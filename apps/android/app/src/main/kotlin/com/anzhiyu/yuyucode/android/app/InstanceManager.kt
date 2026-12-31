package com.anzhiyu.yuyucode.android.app

import android.content.Context
import android.content.RestrictionsManager
import android.graphics.BitmapFactory
import android.os.Build
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.share.FilePendingBotShareStorage
import com.anzhiyu.yuyucode.android.share.PendingBotShareStore
import com.anzhiyu.yuyucode.android.system.AndroidInstanceSecretStoreFactory
import com.anzhiyu.yuyucode.android.system.AndroidSecureStore
import com.anzhiyu.yuyucode.android.ui.common.isDecodableAvatarImage
import com.anzhiyu.yuyucode.android.ui.newsession.AndroidNewSessionAttachmentStorage
import com.anzhiyu.yuyucode.android.ui.files.FileEditorDraftStore
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionDrafts
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineTextDrafts
import com.anzhiyu.yuyucode.kit.account.AccountAvatarFetchResult
import com.anzhiyu.yuyucode.kit.account.AccountAvatarFetcher
import com.anzhiyu.yuyucode.kit.account.AccountAvatarStore
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.CompanySession
import com.anzhiyu.yuyucode.kit.account.SessionTime
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustRecord
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.EgressCategory
import com.anzhiyu.yuyucode.kit.instance.EgressDecision
import com.anzhiyu.yuyucode.kit.instance.InstanceCertificateProbe
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressGuard
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyEvaluator
import com.anzhiyu.yuyucode.kit.instance.InstanceRegistryStore
import com.anzhiyu.yuyucode.kit.instance.InstanceStorageLayout
import com.anzhiyu.yuyucode.kit.instance.InstanceTlsClientFactory
import com.anzhiyu.yuyucode.kit.instance.ManagedInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.client.PictureStore
import com.anzhiyu.yuyucode.android.ui.usage.UsageSessionCacheStore
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftStore
import com.anzhiyu.yuyucode.kit.model.SiteIconStore
import com.anzhiyu.yuyucode.kit.remote.DeviceKeyStore
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.remote.RdNodeConsent
import com.anzhiyu.yuyucode.kit.remote.RelayPreference
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.teams.ServerTeams
import com.anzhiyu.yuyucode.kit.teams.TeamDirectory
import com.anzhiyu.yuyucode.kit.voice.VoiceInputSecretStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/** Process-local external-link egress hook kept in sync with the active server instance policy. */
object InstanceExternalLinkPolicy {
    @Volatile
    var isAllowed: (String) -> Boolean = { true }

    fun canOpen(url: String): Boolean = runCatching { isAllowed(url) }.getOrDefault(false)
}

/** Carries a live server certificate mismatch detected during network access on a known server. */
data class PendingCertificateChange(
    val instanceKey: String,
    val origin: String,
    val serverName: String,
    val previous: CertificateTrustRecord,
    val current: CertificateInfo,
)

/** A scope's account service keeps the addresses it started with, even when the policy changes. */
internal fun ServerInstance.hasSameAccountRoutesAs(other: ServerInstance): Boolean =
    endpoints == other.endpoints && discovery?.oidcProvider?.start == other.discovery?.oidcProvider?.start

/**
 * Isolated runtime container for one server instance (official hosted or a company server).
 * Owns its own hardware-backed Keystore vault, account state, paired hosts, offline cache,
 * drafts, shares waiting for Bots, avatars, favicons, relay regions, and egress-guarded HTTP fetchers.
 */
class InstanceScope internal constructor(
    val instance: ServerInstance,
    val layout: InstanceStorageLayout,
    val policyProvider: () -> EffectiveInstancePolicy,
    val secureStore: AndroidSecureStore,
    val secretStore: SecretStore,
    val voiceSecrets: VoiceInputSecretStore,
    val ownRelayDiscoveryStore: OwnRelayDiscoveryStore,
    val deviceKeyStore: DeviceKeyStore,
    val knownHostStore: KnownHostStore,
    val deviceCache: DeviceCache,
    val pictures: PictureStore,
    val drafts: DraftStore,
    internal val newSessionDrafts: NewSessionDrafts,
    internal val fileEditorDrafts: FileEditorDraftStore,
    val pendingBotShares: PendingBotShareStore,
    val siteIcons: SiteIconStore,
    val accountAvatars: AccountAvatarStore,
    val accountFetcher: AccountHttpFetcher,
    val accountService: AccountService,
    val account: YuyuAccount,
    val regions: RelayRegionService,
    /** Null where the app has no teams. */
    val teams: ServerTeams?,
    private val pinnedClient: OkHttpClient?,
) {
    private fun usageFiles() = deviceCache.usageFiles((account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id)

    internal var usageCache by mutableStateOf(UsageSessionCacheStore(files = usageFiles()))
        private set

    internal fun resetUsage(removed: String? = null) {
        usageCache = if (removed == null) UsageSessionCacheStore(files = usageFiles())
            else usageCache.withoutHost(removed, usageFiles())
    }

    internal var routineDrafts by mutableStateOf(RoutineTextDrafts())

    internal fun clearRoutineDrafts() {
        routineDrafts.clear()
        routineDrafts = RoutineTextDrafts()
    }

    /** Reads and shows this server's teams until it is cancelled. */
    suspend fun followTeams(refresh: (suspend (TeamDirectory) -> Unit)? = null) {
        val line = ServerTeams.Line(account, accountFetcher)
        if (refresh == null) {
            teams?.follow(line)
        } else {
            teams?.follow(line, refresh)
        }
    }

    /** Drops the company server's idle connections, which a change of network leaves dead. */
    fun evictConnections() {
        pinnedClient?.connectionPool?.evictAll()
    }

    private fun isSignedIn() = account.status.value is AccountStatus.SignedIn

    fun allowsOwnRelay(url: String) = InstanceEgressGuard.check(
        url, EgressCategory.RELAY, instance, policyProvider(), signedIn = isSignedIn(),
    ) is EgressDecision.Allowed

    /** How a computer paired on this server is reached through relays, while [relayOn] is true. */
    fun relayAccess(relayOn: () -> Boolean = { true }): RemoteChannel.RelayAccess = RemoteChannel.RelayAccess(
        main = regions.main,
        // Matches iOS AccountModel: always obtain short-lived relay tokens through regions.token()
        // instead of sending account access tokens directly to relays.
        token = { refused -> regions.token(refused) },
        regions = regions,
        allowed = { policyProvider().allowOfficialRelay && relayOn() },
        isSignedIn = ::isSignedIn,
        open = InstanceEgressGuard.guardRelaySockets({ instance }, policyProvider, signedIn = ::isSignedIn),
        companyOwner = { if (instance.isSelfHosted) account.profileIdentities.value else null },
        allowsOwnRelay = regions.allowsOwnRelay,
    )

    /**
     * Releases in-memory credentials and pauses background relay polling when switching away.
     * For self-hosted company accounts, revokes the bearer token via this scope's own immutable
     * pinned client. [onSignedOut] (e.g. Keystore destruction on removal) does not wait for that,
     * as the server may be slow or gone and the app may be ended meanwhile.
     * [keepSignIn] is for a new scope of the same server, which goes on with the same sign-in.
     */
    suspend fun deactivateForSwitch(keepSignIn: Boolean = false, onSignedOut: () -> Unit = {}) {
        // The account below retires the grant on a server change, but keeps it on a scope rebuild.
        runCatching { regions.setActive(false, keepRelay = true) }
        runCatching { regions.setForeground(false) }
        runCatching { siteIcons.clear() }
        if (instance.isSelfHosted && !keepSignIn) deviceCache.clearUsage()
        runCatching { account.clearInMemoryForSwitch(keepSignIn, onSignedOut) }
    }
}

/**
 * What one server keeps on disk and writes a little later. There is one set for as long as the app
 * runs: the same server gets a new scope when its certificate changes, and two stores on one file
 * would undo each other.
 */
private class ServerStores(
    val deviceCache: DeviceCache,
    val pictures: PictureStore,
    val drafts: DraftStore,
    val newSessionDrafts: NewSessionDrafts,
    val fileEditorDrafts: FileEditorDraftStore,
    val pendingBotShares: PendingBotShareStore,
    /** The sign-in to a company server, whose refresh token must never be used by two at once. */
    val companySession: CompanySession?,
) {
    /** Leaves the disk alone from now on, whoever still holds one of these. */
    fun stopWriting() {
        deviceCache.stopWriting()
        pictures.stopWriting()
        drafts.stopWriting()
        newSessionDrafts.store.stopWriting()
        fileEditorDrafts.clearAll()
        pendingBotShares.close()
        companySession?.close()
    }
}

/**
 * Manages the persistent [InstanceRegistryStore], isolated per-instance AndroidKeyStore vaults,
 * effective policy evaluation, and construction/teardown of [InstanceScope] containers.
 */
class InstanceManager(
    private val context: Context,
    private val scope: CoroutineScope,
    private val chosenDeviceNameProvider: () -> String?,
    private val initialRelayPreferenceProvider: () -> RelayPreference,
    private val initialOfficialOnlyProvider: () -> Boolean,
    private val resetVoiceEngine: () -> Unit,
    private val onCertificateChanged: (PendingCertificateChange) -> Unit,
    private val managedPolicyProvider: () -> ManagedInstancePolicy? = {
        // Without company servers there is none to be held to, as on the desktop.
        if (YuyuBrand.TEAM_INSTANCES) loadAndroidManagedPolicy(context) else null
    },
    private val clientVersionProvider: () -> String = { effectiveClientVersion() },
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val vaultFactory: AndroidInstanceSecretStoreFactory = AndroidInstanceSecretStoreFactory(context),
    /** Without teams no server is asked about any, and nothing is kept of them. */
    private val hasTeams: Boolean = YuyuBrand.TEAM_INSTANCES,
    private val onSignInPolicy: suspend (String) -> Unit = {},
    private val log: (String) -> Unit = {},
) {
    /**
     * This device's management settings as last read, or null when it has none. Reading them asks
     * another process, so it happens at start and in [refreshManagedPolicy], not for every request.
     */
    @Volatile
    var managedPolicy: ManagedInstancePolicy? = managedPolicyProvider()
        private set

    val registry = InstanceRegistryStore(
        file = File(context.filesDir, REGISTRY_FILENAME),
        managedPolicy = { managedPolicy },
    )

    private val storesByServer = HashMap<String, ServerStores>()

    /** One each for as long as the app runs, as two could undo each other's work on the disk. */
    private val teamsByServer = ConcurrentHashMap<String, ServerTeams>()

    init {
        resumeRemovals()
        forgetUnusedSignIns()
    }

    private fun resumeRemovals() {
        // A former address has its own storage key. Only remove addresses explicitly retired.
        for (key in registry.currentState.removedKeys) {
            // What fails, as on a full disk, is tried again at the next start.
            runCatching { if (destroyCompanyInstanceStorage(key)) registry.forgetRemoved(key) }
        }
    }

    /**
     * Leaves no sign-in to a company server but the one in use. Leaving a server signs out there, but the
     * company that manages this device can have closed one while the app was not running.
     */
    private fun forgetUnusedSignIns() {
        val servers = registry.currentState
        // Without the saved servers there is no telling which one is in use.
        if (servers.recoveryBlocked) return
        for (server in servers.companyInstances) {
            if (server.key == servers.activeKey) continue
            runCatching { AccountStore(vaultFactory.secretStoreFor(layoutFor(server.key))).forgetSignIn() }
        }
    }

    /** Reads the management settings again and holds the saved servers to them. True when they changed. */
    fun refreshManagedPolicy(): Boolean {
        val current = managedPolicyProvider()
        if (current == managedPolicy) return false
        managedPolicy = current
        registry.reapplyManagedPolicy()
        return true
    }

    /** Resolves the startup active instance (strictly official when [YuyuBrand.TEAM_INSTANCES] is off). */
    fun initialActiveInstance(): ServerInstance =
        if (YuyuBrand.TEAM_INSTANCES) registry.activeInstance else ServerInstance.official()

    fun layoutFor(instanceKey: String): InstanceStorageLayout = InstanceStorageLayout.forInstance(
        appFilesDir = context.filesDir,
        appCacheDir = context.cacheDir,
        appNoBackupDir = context.noBackupFilesDir,
        instanceKey = instanceKey,
    )

    fun evaluatePolicy(instance: ServerInstance): EffectiveInstancePolicy =
        InstancePolicyEvaluator.evaluate(
            instance = instance,
            clientVersion = clientVersionProvider(),
            nowMs = nowMs(),
            managed = managedPolicy,
        )

    /** True when [origin] is allowed under any active OS-enforced managed device lock. */
    fun isOriginAllowedByManagedPolicy(origin: String): Boolean =
        managedPolicy?.allowsOrigin(origin) != false

    /** The company server a browser sign-in was started for, when its page is gone, as after Android ended the app. */
    fun instanceAwaitingCallback(callbackUrl: String): ServerInstance? =
        registry.currentState.companyInstances.firstOrNull { instance ->
            AccountStore(vaultFactory.secretStoreFor(layoutFor(instance.key))).awaitsCallback(callbackUrl)
        }

    /**
     * Reads saved personal computer display names from the built-in official host list (never
     * reads tokens or activates the official scope) so the computer switcher can show personal
     * computers with a one-tap switch-back row while on a company server.
     */
    fun peekPersonalComputerNames(): List<String> {
        val officialLayout = layoutFor(ServerInstance.OFFICIAL_KEY)
        if (!officialLayout.knownHostsFile.isFile) return emptyList()
        return runCatching {
            KnownHostStore(officialLayout.knownHostsFile).hosts.mapNotNull { host ->
                host.name.trim().takeIf { it.isNotEmpty() }
            }
        }.getOrDefault(emptyList())
    }

    internal var hostedTeams: HostedTeams? = null

    /** The teams on [server], in use or not. Null without teams, and while the saved servers are lost. */
    fun teamsOf(server: ServerInstance): ServerTeams? {
        if (server.isRecoveryBlocked) return null
        if (!hasTeams) return hostedTeams?.takeIf { server.isOfficial && it.visible }?.active
        return teamsByServer.getOrPut(server.key) { newHostedTeams(server) }
    }

    internal fun newHostedTeams(server: ServerInstance): ServerTeams {
        val layout = layoutFor(server.key)
        return ServerTeams(
            server = server,
            directory = layout.teamsDir,
            secrets = vaultFactory.teamStoreFor(layout),
            model = Build.MODEL?.trim()?.takeIf { it.isNotEmpty() },
            nowMs = nowMs,
            elapsedMs = SystemClock::elapsedRealtime,
            log = log,
        )
    }

    /** Builds a fully isolated [InstanceScope] bound strictly to [instance]. */
    private val bootCount by lazy {
        runCatching {
            android.provider.Settings.Global.getInt(context.contentResolver, android.provider.Settings.Global.BOOT_COUNT)
        }.getOrNull()
    }

    fun createScope(instance: ServerInstance): InstanceScope {
        val layout = layoutFor(instance.key)
        layout.ensurePrivateDirectories()
        // Freeze the instance snapshot for this scope so switching away or removing the server
        // never alters its egress policy or pinned client while server-side token revocation runs.
        val immutableInstance = instance
        val instanceProvider: () -> ServerInstance = { immutableInstance }
        // Limits follow what the server last said, which may have changed since the scope was built.
        val policyProvider: () -> EffectiveInstancePolicy = {
            evaluatePolicy(registry.findByKey(immutableInstance.key) ?: immutableInstance)
        }

        val secureStore = vaultFactory.androidStoreFor(layout)
        val secretStore = vaultFactory.secretStoreFor(layout)
        val checkedStore = vaultFactory.checkedStoreFor(layout)
        val voiceSecrets = VoiceInputSecretStore(checkedStore)
        val ownRelayDiscoveryStore = OwnRelayDiscoveryStore(secretStore)
        val deviceKeyStore = DeviceKeyStore(secretStore)
        val knownHostStore = KnownHostStore(layout.knownHostsFile)
        val stores = storesByServer.getOrPut(instance.key) {
            ServerStores(
                deviceCache = DeviceCache(layout.deviceCacheDir),
                pictures = PictureStore(
                    root = layout.picturesDir,
                    sharingLimit = { InstanceStorageLayout.allPicturesDirs(context.cacheDir) },
                ),
                drafts = DraftStore(layout.draftsDir),
                fileEditorDrafts = FileEditorDraftStore(File(layout.noBackupRoot, "file_editor_drafts")),
                newSessionDrafts = NewSessionDraftStore(layout.newSessionDraftsDir).let { store ->
                    NewSessionDrafts(
                        store = store,
                        storage = AndroidNewSessionAttachmentStorage(context, store.filesFolder),
                        scope = scope,
                    )
                },
                pendingBotShares = PendingBotShareStore(
                    storage = FilePendingBotShareStorage(File(layout.filesRoot, PENDING_BOT_SHARES_FILENAME)),
                    uncertainDeliveryMessage =
                        YuyuStrings.t("May have already been sent. Check the conversation before retrying."),
                ),
                companySession = if (instance.isSelfHosted) {
                    CompanySession(
                        store = checkedStore,
                        time = SessionTime(elapsedMs = SystemClock::elapsedRealtime, wallMs = nowMs),
                        log = log,
                    )
                } else {
                    null
                },
            )
        }

        val managedPin = if (!instance.isOfficial) {
            managedPolicy?.lockedCertificateSha256
        } else {
            null
        }
        val pinnedOkHttp = instance.certificateTrust?.let { trust ->
            InstanceTlsClientFactory.createClient(
                origin = instance.origin,
                trust = trust,
                onCertificateChanged = { previous, current ->
                    onCertificateChanged(
                        PendingCertificateChange(
                            instanceKey = instance.key,
                            origin = instance.origin,
                            serverName = instance.name,
                            previous = previous,
                            current = current,
                        ),
                    )
                },
                nowMs = nowMs,
                requiredCertificateSha256 = managedPin,
            )
        }

        val rawAccountFetcher: AccountHttpFetcher = if (pinnedOkHttp != null) {
            InstanceTlsClientFactory.fetcherFor(pinnedOkHttp)
        } else {
            AccountService.defaultFetcher
        }
        val guardedAccountFetcher = InstanceEgressGuard.wrapFetcher(
            delegate = rawAccountFetcher,
            category = EgressCategory.ACCOUNT,
            instanceProvider = instanceProvider,
            policyProvider = policyProvider,
        )

        val oidcStartPath = instance.discovery?.oidcProvider?.start
        val accountService = AccountService(
            baseUrl = instance.origin,
            fetcher = guardedAccountFetcher,
            nowMs = nowMs,
            instanceMode = instance.mode,
            expectedInstanceId = if (instance.isSelfHosted) instance.instanceId else null,
            endpoints = instance.discovery?.endpoints,
            oidcStartPath = oidcStartPath,
        )

        val deviceIdLazy = lazy {
            layout.deviceIdDir.mkdirs()
            loadAccountDeviceId(layout.deviceIdDir)
        }

        val account = YuyuAccount(
            service = accountService,
            store = AccountStore(
                secretStore,
                voiceSecrets,
                relayVault = if (instance.isSelfHosted) null else vaultFactory.relayStoreFor(layout),
            ) {
                resetVoiceEngine()
            },
            clientProvider = {
                buildAccountClientInfo(
                    chosenDeviceName = chosenDeviceNameProvider(),
                    deviceId = withContext(Dispatchers.IO) { deviceIdLazy.value },
                    versionName = clientVersionProvider(),
                )
            },
            language = { if (YuyuStrings.isChinese()) "zh-CN" else "en" },
            nowMs = nowMs,
            instanceKey = instance.key,
            canSignIn = { policyProvider().canSignIn },
            companyAllowsCloudVoice = { policyProvider().allowOfficialWebLinks },
            discover = { InstanceDiscoveryClient.fetch(immutableInstance.origin, guardedAccountFetcher) },
            onSignInDiscovery = { answer ->
                val saved = withContext(Dispatchers.IO) {
                    checkNotNull(registry.recordAnswer(immutableInstance.key, answer, nowMs()))
                }
                onSignInPolicy(saved.key)
                // The policy update may itself have replaced this scope. Retry with the new service.
                registry.findByKey(saved.key)?.takeIf { it.hasSameAccountRoutesAs(immutableInstance) }?.discovery
            },
            company = stores.companySession,
            log = log,
        )

        val siteIconValidator: (ByteArray) -> Boolean = { bytes ->
            runCatching {
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                opts.outWidth > 0 && opts.outHeight > 0
            }.getOrDefault(false)
        }
        val siteIcons = SiteIconStore(
            folder = layout.faviconsDir,
            validate = siteIconValidator,
            scope = scope,
            fetch = SiteIconStore.okHttpFetcher(
                client = SiteIconStore.defaultHttpClient(),
                validate = siteIconValidator,
            ),
            allowed = { policyProvider().allowExternalSiteIcons },
        )

        val avatarValidator: (ByteArray) -> Boolean = ::isDecodableAvatarImage
        val rawAvatarFetcher: AccountAvatarFetcher = if (pinnedOkHttp != null) {
            AccountAvatarStore.okHttpFetcher(client = pinnedOkHttp, validate = avatarValidator)
        } else {
            AccountAvatarStore.okHttpFetcher(validate = avatarValidator)
        }
        val guardedAvatarFetcher = AccountAvatarFetcher { url, etag, lastModified ->
            val decision = InstanceEgressGuard.check(
                url = url,
                category = EgressCategory.AVATAR,
                instance = instanceProvider(),
                policy = policyProvider(),
            )
            if (decision is EgressDecision.Blocked) {
                AccountAvatarFetchResult.Failed()
            } else {
                rawAvatarFetcher.fetch(url, etag, lastModified)
            }
        }
        val accountAvatars = AccountAvatarStore(
            folder = layout.avatarsDir,
            validate = avatarValidator,
            scope = scope,
            fetch = guardedAvatarFetcher,
            urlAllowed = { url ->
                InstanceEgressGuard.check(
                    url = url,
                    category = EgressCategory.AVATAR,
                    instance = instanceProvider(),
                    policy = policyProvider(),
                ) is EgressDecision.Allowed
            },
        )

        val guardedRelayFetcher = InstanceEgressGuard.wrapFetcher(
            delegate = RelayRegionService.defaultFetcher,
            category = EgressCategory.RELAY,
            instanceProvider = instanceProvider,
            policyProvider = policyProvider,
            signedIn = { account.status.value is AccountStatus.SignedIn },
        )
        val relayPrefs = context.getSharedPreferences("kettu_app_prefs", Context.MODE_PRIVATE)
        val desktopPrefs = context.getSharedPreferences("remote-desktop", Context.MODE_PRIVATE)
        val consentKey = "remoteDesktopSponsorApproval.v1"
        val regions = RelayRegionService(
            rdConsent = RdNodeConsent(
                instance.origin,
                read = { desktopPrefs.getString(consentKey, null) },
                write = { desktopPrefs.edit().putString(consentKey, it).apply() },
            ),
            file = layout.relayRegionsFile,
            accessToken = { refused -> account.accessToken(refused) },
            exchangeRelayToken = { account.relayToken() },
            exchangeRdToken = { account.relayToken(rd = true) },
            fetcher = guardedRelayFetcher,
            rdAccount = { (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id },
            accountSession = { account.sessionGeneration },
            relayAccount = account,
            elapsedMs = SystemClock::elapsedRealtime,
            bootId = { bootCount },
            initialPreference = initialRelayPreferenceProvider(),
            readRelayRest = { relayPrefs.getString("relayRest", null) },
            writeRelayRest = { relayPrefs.edit().putString("relayRest", it).apply() },
            initialOfficialOnly = initialOfficialOnlyProvider(),
            allowActivation = { policyProvider().allowOfficialRelay },
            allowsOwnRelay = { url ->
                !immutableInstance.isSelfHosted ||
                    InstanceEgressGuard.check(url, EgressCategory.RELAY, immutableInstance, policyProvider()) is EgressDecision.Allowed
            },
        )

        return InstanceScope(
            instance = instance,
            layout = layout,
            policyProvider = policyProvider,
            secureStore = secureStore,
            secretStore = secretStore,
            voiceSecrets = voiceSecrets,
            ownRelayDiscoveryStore = ownRelayDiscoveryStore,
            deviceKeyStore = deviceKeyStore,
            knownHostStore = knownHostStore,
            deviceCache = stores.deviceCache,
            pictures = stores.pictures,
            drafts = stores.drafts,
            newSessionDrafts = stores.newSessionDrafts,
            fileEditorDrafts = stores.fileEditorDrafts,
            pendingBotShares = stores.pendingBotShares,
            siteIcons = siteIcons,
            accountAvatars = accountAvatars,
            accountFetcher = guardedAccountFetcher,
            accountService = accountService,
            account = account,
            regions = regions,
            teams = if (hasTeams) teamsOf(instance) else null,
            pinnedClient = pinnedOkHttp,
        )
    }

    /** Probes TLS certificate and fetches discovery using a verified trust record. */
    suspend fun fetchDiscovery(
        origin: String,
        trust: CertificateTrustRecord,
    ): InstanceDiscoveryResult {
        if (!isOriginAllowedByManagedPolicy(origin)) {
            return InstanceDiscoveryResult.NetworkError("Blocked by managed device policy")
        }
        val client = InstanceTlsClientFactory.createClient(
            origin = origin,
            trust = trust,
            nowMs = nowMs,
            requiredCertificateSha256 = managedPolicy?.lockedCertificateSha256,
        )
        val fetcher = InstanceTlsClientFactory.fetcherFor(client)
        return InstanceDiscoveryClient.fetch(origin = origin, fetcher = fetcher)
    }

    /** Saves a company server, or what has changed about a saved one. */
    @Synchronized
    fun save(server: ServerInstance): ServerInstance {
        if (registry.recoverForRegistration()) forgetUnusedSignIns()
        resumeRemovals()
        // A delayed sign-out can also be clearing this scope. Never let it race the new registration.
        if (server.key in registry.currentState.removedKeys) {
            throw IOException("Company storage cleanup is pending")
        }
        return registry.upsert(server)
    }

    /**
     * Destroys the isolated Keystore key, prefs, and disk directories of a removed company server,
     * unless it has been added again. True when nothing is left.
     */
    @Synchronized
    fun destroyCompanyInstanceStorage(instanceKey: String): Boolean {
        if (instanceKey == ServerInstance.OFFICIAL_KEY || registry.findByKey(instanceKey) != null) return false
        val layout = layoutFor(instanceKey)
        // Keep the writer available for a retry if closing it failed.
        try {
            storesByServer[instanceKey]?.stopWriting()
            storesByServer.remove(instanceKey)
            teamsByServer[instanceKey]?.close()
            teamsByServer.remove(instanceKey)
        } catch (_: Exception) {
            return false
        }
        val vaultsCleared = runCatching { vaultFactory.destroyVault(layout) }.isSuccess
        val prefsCleared = runCatching { context.deleteSharedPreferences(layout.prefsName) }.getOrDefault(false)
        val filesCleared = layout.deleteCompanyData()
        return vaultsCleared && prefsCleared && filesCleared
    }

    companion object {
        const val REGISTRY_FILENAME: String = "server_instances.json"
        const val PENDING_BOT_SHARES_FILENAME: String = "pending_bot_shares.json"

        fun effectiveClientVersion(): String =
            BuildConfig.VERSION_NAME.trim().takeIf { it.isNotEmpty() } ?: "0.0.0"

        /**
         * Reads managed policy strictly from OS-enforced Android Enterprise Managed Restrictions
         * (never from environment variables or user-writable local files). Malformed managed
         * restrictions fail closed by locking out personal official access.
         */
        fun loadAndroidManagedPolicy(context: Context): ManagedInstancePolicy? {
            val mgr = context.getSystemService(Context.RESTRICTIONS_SERVICE) as? RestrictionsManager
                ?: return null
            return ManagedInstancePolicy.load {
                mgr.applicationRestrictions?.let { settings ->
                    @Suppress("DEPRECATION")
                    settings.keySet().associateWith { key -> settings.get(key) }
                }
            }
        }
    }
}
