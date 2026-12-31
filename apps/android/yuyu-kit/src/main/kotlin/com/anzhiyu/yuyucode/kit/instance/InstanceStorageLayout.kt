package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions

/**
 * Per-instance physical storage layout and AndroidKeyStore vault identifiers.
 *
 * The built-in official instance keeps existing legacy filenames and vault aliases so existing
 * upgrades retain device keys, accounts, and paired hosts seamlessly. Every company instance
 * receives an isolated subdirectory tree (`instances/<key>/`), its own SharedPreferences file,
 * and its own AndroidKeyStore master-key alias so instances never read each other's secrets or cache.
 */
data class InstanceStorageLayout(
    val instanceKey: String,
    val filesRoot: File,
    val cacheRoot: File,
    val noBackupRoot: File,
    val keystoreAlias: String,
    val secureVaultName: String,
    val prefsName: String,
    val knownHostsFile: File,
    val deviceCacheDir: File,
    val draftsDir: File,
    val newSessionDraftsDir: File,
    val avatarsDir: File,
    val faviconsDir: File,
    val artifactsCacheDir: File,
    val picturesDir: File,
    val relayRegionsFile: File,
    val deviceIdDir: File,
    /** What was read of teams. The keys to it are in a vault of their own, apart from the sign-in. */
    val teamsDir: File,
    val teamKeystoreAlias: String,
    val teamVaultName: String,
) {
    /** Creates isolated company directories with owner-only (`0700`) POSIX permissions. */
    fun ensurePrivateDirectories() {
        if (instanceKey == ServerInstance.OFFICIAL_KEY) return
        ensurePrivateDir(filesRoot.parentFile)
        ensurePrivateDir(filesRoot)
        ensurePrivateDir(cacheRoot.parentFile)
        ensurePrivateDir(cacheRoot)
        ensurePrivateDir(noBackupRoot.parentFile)
        ensurePrivateDir(noBackupRoot)
        ensurePrivateDir(draftsDir)
        ensurePrivateDir(newSessionDraftsDir)
        ensurePrivateDir(avatarsDir)
        ensurePrivateDir(faviconsDir)
        ensurePrivateDir(artifactsCacheDir)
        ensurePrivateDir(picturesDir)
        ensurePrivateDir(deviceCacheDir)
    }

    /** Removes all on-disk files and caches belonging exclusively to a company instance. True when none are left. */
    fun deleteCompanyData(): Boolean {
        check(instanceKey != ServerInstance.OFFICIAL_KEY) {
            "Refusing to delete built-in official storage roots"
        }
        val roots = listOf(filesRoot, cacheRoot, noBackupRoot)
        var cleared = true
        for (root in roots) {
            // A failed stat is not evidence that an inaccessible directory is gone.
            if (!runCatching { root.deleteRecursively() && Files.notExists(root.toPath()) }.getOrDefault(false)) {
                cleared = false
            }
        }
        return cleared
    }

    companion object {
        const val OFFICIAL_KEYSTORE_ALIAS: String = "sh.kettu.android.master_key.v1"
        const val OFFICIAL_VAULT_NAME: String = "kettu_secure_vault"
        const val OFFICIAL_PREFS_NAME: String = "kettu_app_prefs"

        private const val COMPANY_KEYSTORE_ALIAS_PREFIX = "com.anzhiyu.yuyucode.android.instance_key.v1."
        private const val COMPANY_VAULT_PREFIX = "yuyu_secure_vault_"
        private const val COMPANY_PREFS_PREFIX = "yuyu_instance_prefs_"
        private const val TEAMS_DIRNAME = "teams"
        private const val TEAM_KEYSTORE_ALIAS_PREFIX = "com.anzhiyu.yuyucode.android.team_key.v1."
        private const val TEAM_VAULT_PREFIX = "yuyu_team_vault_"

        private const val PICTURES_DIR = "pictures"

        /** Where the servers this app has been used with keep pictures, which share one limit. */
        fun allPicturesDirs(appCacheDir: File): List<File> =
            (listOf(appCacheDir) + File(appCacheDir, "instances").listFiles().orEmpty()).map { File(it, PICTURES_DIR) }

        internal fun ensurePrivateDir(dir: File?) {
            if (dir == null) return
            if (!dir.exists()) dir.mkdirs()
            runCatching {
                Files.setPosixFilePermissions(dir.toPath(), PosixFilePermissions.fromString("rwx------"))
            }
        }

        internal fun setOwnerOnlyFile(file: File) {
            runCatching {
                Files.setPosixFilePermissions(file.toPath(), PosixFilePermissions.fromString("rw-------"))
            }
        }

        /**
         * Resolves isolated storage roots and Keystore names for [instanceKey]. The recovery
         * placeholder has empty storage of its own: pointed at another server's, the account code
         * would take that server's sign-in for a stale one and delete it.
         */
        fun forInstance(
            appFilesDir: File,
            appCacheDir: File,
            appNoBackupDir: File,
            instanceKey: String,
        ): InstanceStorageLayout {
            require(ServerInstance.isValidStorageKey(instanceKey) || instanceKey == ServerInstance.RECOVERY_BLOCKED_KEY) {
                "Invalid instance storage key: $instanceKey"
            }
            if (instanceKey == ServerInstance.OFFICIAL_KEY) {
                return InstanceStorageLayout(
                    instanceKey = instanceKey,
                    filesRoot = appFilesDir,
                    cacheRoot = appCacheDir,
                    noBackupRoot = appNoBackupDir,
                    keystoreAlias = OFFICIAL_KEYSTORE_ALIAS,
                    secureVaultName = OFFICIAL_VAULT_NAME,
                    prefsName = OFFICIAL_PREFS_NAME,
                    knownHostsFile = File(appFilesDir, "known_hosts.json"),
                    deviceCacheDir = File(appCacheDir, "kettu_device_cache"),
                    draftsDir = File(appFilesDir, "drafts"),
                    newSessionDraftsDir = File(appFilesDir, "new-session"),
                    avatarsDir = File(appFilesDir, "account_avatars"),
                    faviconsDir = File(appCacheDir, "favicons"),
                    artifactsCacheDir = File(appCacheDir, "artifacts"),
                    picturesDir = File(appCacheDir, PICTURES_DIR),
                    relayRegionsFile = File(appFilesDir, "relay_regions.json"),
                    deviceIdDir = appNoBackupDir,
                    teamsDir = File(appNoBackupDir, TEAMS_DIRNAME),
                    teamKeystoreAlias = "$TEAM_KEYSTORE_ALIAS_PREFIX$instanceKey",
                    teamVaultName = "$TEAM_VAULT_PREFIX$instanceKey",
                )
            }
            val instFiles = File(File(appFilesDir, "instances"), instanceKey)
            val instCache = File(File(appCacheDir, "instances"), instanceKey)
            val instNoBackup = File(File(appNoBackupDir, "instances"), instanceKey)
            return InstanceStorageLayout(
                instanceKey = instanceKey,
                filesRoot = instFiles,
                cacheRoot = instCache,
                noBackupRoot = instNoBackup,
                keystoreAlias = "$COMPANY_KEYSTORE_ALIAS_PREFIX$instanceKey",
                secureVaultName = "$COMPANY_VAULT_PREFIX$instanceKey",
                prefsName = "$COMPANY_PREFS_PREFIX$instanceKey",
                knownHostsFile = File(instFiles, "known_hosts.json"),
                deviceCacheDir = File(instCache, "device_cache"),
                draftsDir = File(instFiles, "drafts"),
                newSessionDraftsDir = File(instFiles, "new-session"),
                avatarsDir = File(instFiles, "account_avatars"),
                faviconsDir = File(instCache, "favicons"),
                artifactsCacheDir = File(instCache, "artifacts"),
                picturesDir = File(instCache, PICTURES_DIR),
                relayRegionsFile = File(instFiles, "relay_regions.json"),
                deviceIdDir = instNoBackup,
                teamsDir = File(instNoBackup, TEAMS_DIRNAME),
                teamKeystoreAlias = "$TEAM_KEYSTORE_ALIAS_PREFIX$instanceKey",
                teamVaultName = "$TEAM_VAULT_PREFIX$instanceKey",
            )
        }
    }
}

/** Factory providing a physically isolated [SecretStore] per server instance. */
interface InstanceSecretStoreFactory {
    fun secretStoreFor(layout: InstanceStorageLayout): SecretStore
    fun destroyVault(layout: InstanceStorageLayout) {}
}

/**
 * Error raised when a server's `instanceId` unexpectedly changes for an already-registered origin.
 * Installation IDs are created on install and remain constant across upgrades and restores.
 */
class InstanceIdentityMismatchException(
    val origin: String,
    val expectedInstanceId: String,
    val receivedInstanceId: String,
) : Exception("Instance identity changed for $origin (expected $expectedInstanceId, got $receivedInstanceId)")

/** Raised when no further company server can be saved on this device. */
class InstanceLimitReachedException : IllegalStateException(
    "Maximum configured server limit (${InstanceRegistryStore.MAX_INSTANCES}) reached",
)

/**
 * Persistent registry of configured server instances (`server_instances.json`).
 * Stores only public instance metadata, discovery snapshots, and confirmed certificate records —
 * never tokens or private keys.
 */
class InstanceRegistryStore(
    private val file: File?,
    private val managedPolicy: () -> ManagedInstancePolicy? = { null },
) {
    private val lock = Any()
    private val _state: MutableStateFlow<InstanceRegistryState>
    private val recordedRequests = mutableMapOf<String, Long>()
    private var unreadable: Boolean

    val state: StateFlow<InstanceRegistryState>
        get() = _state.asStateFlow()

    init {
        val loaded = loadFromDisk()
        unreadable = loaded.corrupt
        _state = MutableStateFlow(normalizeState(loaded.state, diskCorrupt = loaded.corrupt))
    }

    companion object {
        /** Consistent maximum number of stored server instances (including built-in official). */
        const val MAX_INSTANCES: Int = 32

        const val MAX_COMPANY_SERVERS: Int = MAX_INSTANCES - 1
    }

    val currentState: InstanceRegistryState
        get() = _state.value

    val activeInstance: ServerInstance
        get() = _state.value.activeInstance

    fun findByKey(key: String): ServerInstance? =
        _state.value.instances.firstOrNull { it.key == key }

    fun findByOrigin(origin: String): ServerInstance? {
        val canonical = InstanceOrigin.canonicalize(origin, allowLoopbackHttp = true) ?: return null
        return _state.value.instances.firstOrNull { it.origin == canonical }
    }

    /**
     * Switches the active instance to [instanceKey]. Returns the newly active instance, or null
     * when [instanceKey] does not exist or is disallowed by a local managed device lock.
     */
    fun select(instanceKey: String): ServerInstance? = synchronized(lock) {
        val current = _state.value
        val target = current.instances.firstOrNull { it.key == instanceKey } ?: return@synchronized null
        if (!isAllowedOnThisDevice(target)) return@synchronized null
        if (current.activeKey == target.key && !current.recoveryBlocked) return@synchronized target
        val next = current.copy(activeKey = target.key, recoveryBlocked = false)
        // An explicit personal choice is usable now, but cannot overwrite unknown removals.
        if (!unreadable) persist(next)
        _state.value = next
        target
    }

    /** True only when this registration restored a previously unreadable list. */
    fun recoverForRegistration(): Boolean = synchronized(lock) {
        if (!unreadable) return@synchronized false
        val loaded = loadFromDisk().state ?: throw IOException("Cannot read the server registry")
        val restored = if (_state.value.recoveryBlocked) loaded else {
            loaded.copy(activeKey = _state.value.activeKey, recoveryBlocked = false)
        }
        val next = normalizeState(restored, diskCorrupt = false)
        unreadable = false
        try {
            // A pending removal can still prevent registration. Keep the user's choice independently.
            if (restored != loaded) persist(next)
        } catch (e: Exception) {
            unreadable = true
            throw e
        }
        _state.value = next
        true
    }

    /**
     * Registers a new company server or updates an existing one with a refreshed discovery /
     * certificate record. Rejects silent `instanceId` substitution for the same origin and
     * enforces [MAX_INSTANCES] consistently before writing to disk.
     */
    fun upsert(instance: ServerInstance, select: Boolean = false): ServerInstance = synchronized(lock) {
        require(ServerInstance.isValidStorageKey(instance.key)) {
            "Invalid instance storage key: ${instance.key}"
        }
        val current = _state.value
        check(instance.key !in current.removedKeys) { "Company storage cleanup is pending" }
        val existingByOrigin = current.instances.firstOrNull { it.origin == instance.origin }
        if (existingByOrigin != null && !existingByOrigin.isOfficial && existingByOrigin.instanceId != instance.instanceId) {
            throw InstanceIdentityMismatchException(
                origin = instance.origin,
                expectedInstanceId = existingByOrigin.instanceId,
                receivedInstanceId = instance.instanceId,
            )
        }
        val existing = existingByOrigin ?: current.instances.firstOrNull { it.key == instance.key }
        if (existing == null && current.instances.size >= MAX_INSTANCES) {
            throw InstanceLimitReachedException()
        }
        val effectivePolicyVersion = maxOf(
            existing?.lastPolicyVersion ?: 0L,
            instance.discovery?.policy?.version ?: 0L,
            instance.lastPolicyVersion,
        )
        val merged = if (existing != null) {
            instance.copy(
                key = existing.key,
                addedAtMs = if (existing.addedAtMs > 0L) existing.addedAtMs else instance.addedAtMs,
                lastPolicyVersion = effectivePolicyVersion,
            )
        } else {
            instance.copy(lastPolicyVersion = effectivePolicyVersion)
        }
        val updatedList = if (existing != null) {
            current.instances.map { if (it.key == existing.key) merged else it }
        } else {
            current.instances + merged
        }
        val clearRecovery = select && isAllowedOnThisDevice(merged)
        val nextActiveKey = if (clearRecovery) {
            merged.key
        } else {
            current.activeKey
        }
        val next = normalizeState(
            InstanceRegistryState(
                activeKey = nextActiveKey,
                instances = updatedList,
                recoveryBlocked = if (clearRecovery) false else current.recoveryBlocked,
                removedKeys = current.removedKeys,
            ),
            diskCorrupt = false,
        )
        persist(next)
        // An outstanding read of a previous registration cannot update this one.
        recordedRequests[merged.key] = InstanceDiscoveryClient.nextRequestNumber()
        _state.value = next
        merged
    }

    fun recordAnswer(instanceKey: String, discovery: InstanceDiscovery, nowMs: Long): ServerInstance? =
        recordAnswer(instanceKey, InstanceDiscoveryResult.Success(discovery), nowMs)

    /**
     * Takes in what the server behind [instanceKey] answered at [nowMs]. Hearing from a server is no
     * choice of it, so this neither selects it nor ends a recovery state. Null when nothing is taken in, as from
     * one that says it is hosted.
     *
     * @throws InstanceIdentityMismatchException when another installation answers at its address.
     */
    fun recordAnswer(instanceKey: String, answer: InstanceDiscoveryResult.Success, nowMs: Long): ServerInstance? =
        synchronized(lock) {
            val current = _state.value
            val known = current.instances.firstOrNull { it.key == instanceKey && !it.isOfficial }
                ?: return@synchronized null
            val discovery = answer.discovery
            if (discovery.instanceId != known.instanceId) {
                throw InstanceIdentityMismatchException(known.origin, known.instanceId, discovery.instanceId)
            }
            if (discovery.mode != InstanceMode.SELF_HOSTED) return@synchronized null
            // The monitor and sign-in can finish in either order, even at the same policy version.
            if (answer.requestNumber <= (recordedRequests[instanceKey] ?: 0L)) return@synchronized known
            val updated = known.copy(
                name = discovery.name,
                mode = discovery.mode,
                discovery = discovery,
                lastVerifiedAtMs = maxOf(known.lastVerifiedAtMs, nowMs),
                lastPolicyVersion = maxOf(known.lastPolicyVersion, discovery.policy?.version ?: 0L),
            )
            val next = current.copy(
                instances = current.instances.map { if (it.key == instanceKey) updated else it },
            )
            persist(next)
            recordedRequests[instanceKey] = answer.requestNumber
            _state.value = next
            updated
        }

    /** Applies the device's management settings again, after they changed while the app was running. */
    fun reapplyManagedPolicy() = synchronized(lock) {
        _state.value = normalizeState(_state.value, diskCorrupt = false)
    }

    /** Updates the confirmed certificate trust record for an existing instance. */
    fun updateCertificateTrust(instanceKey: String, trust: CertificateTrustRecord): ServerInstance? = synchronized(lock) {
        val current = _state.value
        val target = current.instances.firstOrNull { it.key == instanceKey } ?: return@synchronized null
        val updated = target.copy(
            certificateTrust = trust,
            lastVerifiedAtMs = maxOf(target.lastVerifiedAtMs, trust.confirmedAtMs),
        )
        val next = current.copy(
            instances = current.instances.map { if (it.key == instanceKey) updated else it },
        )
        persist(next)
        _state.value = next
        updated
    }

    /**
     * Removes a company server from the registry (never removes the built-in official entry).
     * Removing one is no choice of another, so a recovery state stays until [select] ends it.
     * It stays in [InstanceRegistryState.removedKeys] until [forgetRemoved].
     */
    fun remove(instanceKey: String): ServerInstance? = synchronized(lock) {
        if (instanceKey == ServerInstance.OFFICIAL_KEY) return@synchronized null
        val current = _state.value
        val removed = current.instances.firstOrNull { it.key == instanceKey } ?: return@synchronized null
        val remaining = current.instances.filterNot { it.key == instanceKey }
        val nextActiveKey = if (current.activeKey == instanceKey) {
            remaining.firstOrNull { isAllowedOnThisDevice(it) }?.key ?: ServerInstance.OFFICIAL_KEY
        } else {
            current.activeKey
        }
        val next = normalizeState(
            InstanceRegistryState(
                activeKey = nextActiveKey,
                instances = remaining,
                recoveryBlocked = current.recoveryBlocked,
                removedKeys = current.removedKeys + instanceKey,
            ),
            diskCorrupt = false,
        )
        persist(next)
        recordedRequests.remove(instanceKey)
        _state.value = next
        removed
    }

    /** Drops the last trace of a removed server, once nothing of it is left on this device. */
    fun forgetRemoved(instanceKey: String) = synchronized(lock) {
        val next = _state.value.copy(removedKeys = _state.value.removedKeys - instanceKey)
        persist(next)
        _state.value = next
    }

    private fun isAllowedOnThisDevice(instance: ServerInstance): Boolean =
        managedPolicy()?.allows(instance) != false

    private fun normalizeState(raw: InstanceRegistryState?, diskCorrupt: Boolean): InstanceRegistryState {
        val seenKeys = LinkedHashSet<String>()
        val cleaned = ArrayList<ServerInstance>()
        val rawInstances = raw?.instances.orEmpty()
        val hasOfficial = rawInstances.any { it.key == ServerInstance.OFFICIAL_KEY }
        if (!hasOfficial) {
            cleaned.add(ServerInstance.official())
            seenKeys.add(ServerInstance.OFFICIAL_KEY)
        }
        for (inst in rawInstances) {
            if (!isValidPersistedInstance(inst)) continue
            if (!seenKeys.add(inst.key)) continue
            cleaned.add(inst)
        }
        val bounded = if (cleaned.size > MAX_INSTANCES) {
            val activeKey = raw?.activeKey
            val kept = ArrayList<ServerInstance>(MAX_INSTANCES)
            cleaned.firstOrNull { it.key == ServerInstance.OFFICIAL_KEY }?.let { kept.add(it) }
            if (activeKey != null && activeKey != ServerInstance.OFFICIAL_KEY) {
                cleaned.firstOrNull { it.key == activeKey }?.let { kept.add(it) }
            }
            for (inst in cleaned) {
                if (kept.size >= MAX_INSTANCES) break
                if (kept.none { it.key == inst.key }) kept.add(inst)
            }
            kept
        } else {
            cleaned
        }

        val rawActiveKey = raw?.activeKey
        val activeMissingOrCorrupt = rawActiveKey != null &&
            rawActiveKey != ServerInstance.OFFICIAL_KEY &&
            bounded.none { it.key == rawActiveKey }
        val isRecoveryBlocked = diskCorrupt || activeMissingOrCorrupt || (raw?.recoveryBlocked == true)

        // When nothing is allowed, as with management settings that cannot be read, the choice stays
        // as it was, so that the device is back where it was once they can.
        val saved = bounded.firstOrNull { it.key == rawActiveKey }
        val preferredActive = (
            saved?.takeIf(::isAllowedOnThisDevice)
                ?: bounded.firstOrNull(::isAllowedOnThisDevice)
                ?: saved
            )?.key ?: ServerInstance.OFFICIAL_KEY
        return InstanceRegistryState(
            activeKey = preferredActive,
            instances = bounded,
            recoveryBlocked = isRecoveryBlocked,
            removedKeys = raw?.removedKeys.orEmpty().distinct().filter { key ->
                key != ServerInstance.OFFICIAL_KEY && ServerInstance.isValidStorageKey(key) &&
                    bounded.none { it.key == key }
            },
        )
    }

    private fun isValidPersistedInstance(inst: ServerInstance): Boolean {
        if (!ServerInstance.isValidStorageKey(inst.key)) return false
        if (inst.key == ServerInstance.OFFICIAL_KEY) {
            return inst.mode == InstanceMode.HOSTED && inst.origin == ServerInstance.official().origin
        }
        val origin = InstanceOrigin.canonicalize(inst.origin, allowLoopbackHttp = true) ?: return false
        if (origin != inst.origin) return false
        val host = InstanceOrigin.hostAndPort(origin)?.first ?: return false
        if (InstanceOrigin.isOfficialHost(host)) return false
        if (inst.key != ServerInstance.deriveCompanyKey(origin, inst.instanceId)) return false
        val disc = inst.discovery
        if (disc != null && !InstanceDiscovery.isValidPersisted(disc, expectedOrigin = origin)) return false
        val trust = inst.certificateTrust
        if (trust != null) {
            if (!FingerprintFormat.isValidSha256Hex(trust.fingerprintSha256) || trust.spkiPinSha256.isBlank()) {
                return false
            }
        }
        return true
    }

    private data class DiskLoad(val state: InstanceRegistryState?, val corrupt: Boolean)

    private fun loadFromDisk(): DiskLoad {
        val target = file ?: return DiskLoad(null, corrupt = false)
        if (Files.notExists(target.toPath())) return DiskLoad(null, corrupt = false)
        if (!target.isFile) return DiskLoad(null, corrupt = true)
        val decoded = runCatching {
            YuyuJson.decodeFromString(InstanceRegistryState.serializer(), target.readText(Charsets.UTF_8))
        }.getOrNull()
        return if (decoded != null) {
            DiskLoad(decoded, corrupt = false)
        } else {
            DiskLoad(null, corrupt = true)
        }
    }

    private fun persist(state: InstanceRegistryState) {
        val target = file ?: return
        if (unreadable) throw IOException("Cannot replace an unreadable server registry")
        val parent = target.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()
        val encoded = YuyuJson.encodeToString(InstanceRegistryState.serializer(), state)
        val tmp = File(parent ?: File("."), "${target.name}.tmp.${System.nanoTime()}")
        tmp.writeText(encoded, Charsets.UTF_8)
        InstanceStorageLayout.setOwnerOnlyFile(tmp)
        try {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Throwable) {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
        InstanceStorageLayout.setOwnerOnlyFile(target)
    }
}
