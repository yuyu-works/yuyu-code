package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.client.PendingPublishes
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.str
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Base64

/** 标准 Base64 字节数组序列化器，与 iOS `JSONEncoder`/`JSONDecoder` 的 `Data` 编码格式兼容。 */
object Base64ByteArraySerializer : KSerializer<ByteArray> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("Base64ByteArray", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: ByteArray) {
        encoder.encodeString(Base64.getEncoder().encodeToString(value))
    }

    override fun deserialize(decoder: Decoder): ByteArray =
        Base64.getDecoder().decode(decoder.decodeString())
}

/**
 * Per-host relay route override controlling how this device chooses among the host's relays:
 * - [FOLLOW] (default): follow the host's advertised routing policy (or auto for legacy hosts);
 * - [AUTO]: pick the best reachable relay automatically by RTT + stability score;
 * - [PREFER_OFFICIAL]: prioritize paid Official Relay nodes (with failover to remaining tiers);
 * - [PREFER_COMMUNITY]: prioritize Community Sponsored Pool nodes (with failover);
 * - [PreferOwn]: prioritize a specific self-hosted relay origin (with failover);
 * - [OWN] / [OFFICIAL]: legacy aliases preserved cleanly for backward compatibility.
 */
@Serializable(with = HostRelayPreferenceSerializer::class)
sealed class HostRelayPreference {
    abstract val rawValue: String

    data object FOLLOW : HostRelayPreference() {
        override val rawValue: String = "follow"
    }

    data object AUTO : HostRelayPreference() {
        override val rawValue: String = "auto"
    }

    data object PREFER_OFFICIAL : HostRelayPreference() {
        override val rawValue: String = "prefer:official"
    }

    data object PREFER_COMMUNITY : HostRelayPreference() {
        override val rawValue: String = "prefer:community"
    }

    data class PreferOwn(val origin: String) : HostRelayPreference() {
        override val rawValue: String = "prefer:own:$origin"
    }

    /** Legacy preference preferring self-hosted relays over cloud relays. */
    data object OWN : HostRelayPreference() {
        override val rawValue: String = "own"
    }

    /** Legacy preference preferring cloud relays over self-hosted relays. */
    data object OFFICIAL : HostRelayPreference() {
        override val rawValue: String = "official"
    }

    /** True when this preference explicitly targets a preferred tier/origin rather than follow/auto. */
    val isPreferOverride: Boolean
        get() = this == PREFER_OFFICIAL ||
            this == PREFER_COMMUNITY ||
            this is PreferOwn ||
            this == OWN ||
            this == OFFICIAL

    companion object {
        fun fromRawValue(value: String?): HostRelayPreference {
            val trimmed = value?.trim() ?: return FOLLOW
            return when {
                trimmed == "follow" -> FOLLOW
                trimmed == "auto" -> AUTO
                trimmed == "prefer:official" -> PREFER_OFFICIAL
                trimmed == "prefer:community" -> PREFER_COMMUNITY
                trimmed == "own" -> OWN
                trimmed == "official" -> OFFICIAL
                trimmed.startsWith("prefer:own:") -> {
                    val origin = Relay.origin(trimmed.removePrefix("prefer:own:"))
                    if (origin != null) PreferOwn(origin) else FOLLOW
                }
                else -> FOLLOW
            }
        }
    }
}

object HostRelayPreferenceSerializer : KSerializer<HostRelayPreference> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("HostRelayPreference", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: HostRelayPreference) {
        encoder.encodeString(value.rawValue)
    }

    override fun deserialize(decoder: Decoder): HostRelayPreference =
        HostRelayPreference.fromRawValue(decoder.decodeString())
}

/**
 * Known Kettu host record storing identity, reachability addresses, relay routing,
 * push verification key, account scope, and per-host relay route preference.
 */
@Serializable
data class KnownHost(
    val name: String,
    /** Host X25519 static public key (32 bytes). */
    @Serializable(with = Base64ByteArraySerializer::class)
    val publicKey: ByteArray,
    /** Direct LAN/VPN addresses announced by the latest welcome. */
    val addresses: List<DirectAddress> = emptyList(),
    /** Host OS platform identifier (e.g. darwin, linux, win32). */
    val platform: String? = null,
    /** Host Kettu version string. */
    val version: String? = null,
    /** Name assigned by the host to this device. */
    val deviceName: String? = null,
    /** True when the host removed this device; stops automatic reconnects until re-paired. */
    val wasRemoved: Boolean = false,
    /** Host relay routing metadata; null for direct-only hosts. */
    val relay: HostRelay? = null,
    /** Most recent relay origin that successfully connected. */
    val lastRelay: String? = null,
    /** Host Ed25519 signing public key used to verify end-to-end push notices. */
    @Serializable(with = Base64ByteArraySerializer::class)
    val signingKey: ByteArray? = null,
    /** Associated Kettu account ID; null for local/own-relay hosts not bound to an account. */
    val accountId: String? = null,
    /** Per-host relay route override (`follow`, `auto`, `prefer:*`, or legacy `own`/`official`); defaults to `follow`. */
    val relayRoutePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
    /** Optional device-local display name (alias) overriding [name] in UI and surviving reconnects/re-pairing. */
    val displayName: String? = null,
    /** Legacy pairing marker retained for storage migration. It never overrides the owner. */
    val unsignedLocalPairing: Boolean = false,
) {
    /** 主机唯一标识：公钥 SHA-256 前 16 字节小写十六进制（与主机端设备 ID 算法一致）。 */
    val id: String
        get() = deviceId(publicKey)

    /** Effective display name: user-chosen local [displayName] alias if non-blank, otherwise canonical [name]. */
    val effectiveName: String
        get() = normalizeHostDisplayName(displayName) ?: name

    /** 推送通知中标识该主机的 ID（Ed25519 签名公钥的 Relay hostId）。 */
    val signingId: String?
        get() = signingKey?.let { Relay.hostId(it) }

    /**
     * Merges device-local metadata from [existing] (custom [displayName], [relayRoutePreference],
     * push [signingKey], fallback [deviceName], and optionally self-hosted relay endpoints) so
     * re-pairing or signing in never wipes prior local configuration for the same host.
     */
    fun preservingLocalStateFrom(
        existing: KnownHost,
        preserveExistingOwnRelays: Boolean = false,
        mainOrigin: String = Relay.MAIN,
        isOfficialOrigin: (String) -> Boolean = { Relay.isTrusted(it, mainOrigin) },
    ): KnownHost {
        val mergedDisplayName = normalizeHostDisplayName(displayName)
            ?: normalizeHostDisplayName(existing.displayName)
        val mergedPreference = if (relayRoutePreference != HostRelayPreference.FOLLOW) {
            relayRoutePreference
        } else {
            existing.relayRoutePreference
        }
        val mergedRelay = if (preserveExistingOwnRelays) {
            mergeOwnRelays(
                incoming = relay,
                existing = existing.relay,
                mainOrigin = mainOrigin,
                isOfficialOrigin = isOfficialOrigin,
            )
        } else {
            relay
        }
        return copy(
            displayName = mergedDisplayName,
            deviceName = deviceName ?: existing.deviceName,
            relay = mergedRelay,
            signingKey = signingKey ?: existing.signingKey,
            relayRoutePreference = mergedPreference,
        )
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is KnownHost) return false
        return name == other.name &&
            displayName == other.displayName &&
            publicKey.contentEquals(other.publicKey) &&
            addresses == other.addresses &&
            platform == other.platform &&
            version == other.version &&
            deviceName == other.deviceName &&
            wasRemoved == other.wasRemoved &&
            relay == other.relay &&
            lastRelay == other.lastRelay &&
            ((signingKey == null && other.signingKey == null) ||
                (signingKey != null && other.signingKey != null && signingKey.contentEquals(other.signingKey))) &&
            accountId == other.accountId &&
            unsignedLocalPairing == other.unsignedLocalPairing &&
            relayRoutePreference == other.relayRoutePreference
    }

    override fun hashCode(): Int {
        var result = name.hashCode()
        result = 31 * result + (displayName?.hashCode() ?: 0)
        result = 31 * result + publicKey.contentHashCode()
        result = 31 * result + addresses.hashCode()
        result = 31 * result + (platform?.hashCode() ?: 0)
        result = 31 * result + (version?.hashCode() ?: 0)
        result = 31 * result + (deviceName?.hashCode() ?: 0)
        result = 31 * result + wasRemoved.hashCode()
        result = 31 * result + (relay?.hashCode() ?: 0)
        result = 31 * result + (lastRelay?.hashCode() ?: 0)
        result = 31 * result + (signingKey?.contentHashCode() ?: 0)
        result = 31 * result + (accountId?.hashCode() ?: 0)
        result = 31 * result + unsignedLocalPairing.hashCode()
        result = 31 * result + relayRoutePreference.hashCode()
        return result
    }

    fun belongsToOtherAccount(signedInAccountId: String?): Boolean =
        accountId != null && accountId != signedInAccountId

    companion object {
        /** 派生密钥对应的主机/设备 ID（SHA-256 前 16 字节小写 hex）。 */
        fun deviceId(publicKey: ByteArray): String =
            HexCodec.encode(CryptoPrimitives.sha256(publicKey).copyOfRange(0, 16))

        /** Normalizes a device-local custom host alias (trimmed, control chars stripped, max 64 code points). */
        fun normalizeHostDisplayName(raw: String?): String? =
            raw?.let { normalizedDeviceName(it) }

        /**
         * Preserves self-hosted relay endpoints (including SPKI pins) from [existing] when
         * [incoming] is null or omits them (e.g., fallback relay construction on re-pair/reconnect).
         */
        internal fun mergeOwnRelays(
            incoming: HostRelay?,
            existing: HostRelay?,
            mainOrigin: String = Relay.MAIN,
            isOfficialOrigin: (String) -> Boolean = { Relay.isTrusted(it, mainOrigin) },
        ): HostRelay? {
            if (existing == null) return incoming
            val existingOwns = existing.ownEndpoints(mainOrigin, isOfficialOrigin)
            if (existingOwns.isEmpty()) return incoming
            if (incoming == null) return existing

            val incomingOwns = incoming.ownEndpoints(mainOrigin, isOfficialOrigin)
            val existingPinByUrl = existingOwns.associate { it.url to it.pin }
            val merged = LinkedHashMap<String, OwnRelayEndpoint>()
            for (ep in incomingOwns) {
                merged[ep.url] = if (ep.pin == null) ep.copy(pin = existingPinByUrl[ep.url]) else ep
            }
            for (ep in existingOwns) {
                merged.putIfAbsent(ep.url, ep)
            }
            val list = merged.values.toList()
            return incoming.copy(
                own = list.firstOrNull(),
                owns = list.takeIf { it.isNotEmpty() },
            )
        }
    }
}

/** 按当前账号折叠隔离后的主机分组视图。 */
data class AccountHostGroups(
    /** 当前登录账号可见的主机列表（含属于当前账号的主机及未绑定账号的本地/自建中继主机）。 */
    val current: List<KnownHost>,
    /** 其他账号下的主机（按账号 ID 折叠隔离，切换回对应账号前默认收起且不混入当前视图）。 */
    val otherAccounts: Map<String, List<KnownHost>>,
)

/** What this device got out of the file of its paired computers. */
data class PairingsReadout(
    /** False until the file was read once. Nothing is saved before. */
    val opened: Boolean,
    /** How many entries of the file do not describe a computer. They stay in the file. */
    val damaged: Int = 0,
    /** The file as a whole makes no sense. False for one that is only out of reach for now. */
    val fileDamaged: Boolean = false,
    /** The copy of a damaged file. */
    val copy: File? = null,
    /** Why there is no copy of a damaged file. */
    val copyProblem: String? = null,
    /** A confirmed account binding is in effect but has not reached the file yet. */
    val bindingPending: Boolean = false,
) {
    val complete: Boolean get() = opened && damaged == 0 && !bindingPending

    /** Whether the damaged file may be given up for an empty list. */
    val canStartOver: Boolean get() = !opened && fileDamaged && copy != null
}

/** The file of paired computers was not read yet, so a change to it was not made. */
class PairingsNotOpenedException(file: File) : IOException("${file.name} has not been read")

/**
 * 已知主机持久化仓库：线程安全、原子落盘、支持 [StateFlow] 观察以及按账号折叠隔离。
 *
 * The file's own list is what the store works on: a change touches the entry of one computer and
 * leaves every other as it stands in the file, also one that this version of the app cannot read.
 */
class KnownHostStore(val file: File) {
    private val lock = Any()
    private val publishes = mutableMapOf<Pair<String, String?>, PendingPublishes>()

    // Sign-out hides a pairing but leaves it here. Nothing from this map goes into its file.
    internal fun pendingPublishes(host: KnownHost): PendingPublishes = synchronized(lock) {
        publishes.getOrPut(host.id to host.accountId) { PendingPublishes() }
    }

    /** The file's list; null as long as the file was not read. */
    private var entries: List<JsonElement>? = null
    // Keep only the host and owner, never a channel snapshot that could undo a later edit.
    private val pendingBindings = mutableMapOf<String, String>()
    private val _hostsFlow = MutableStateFlow<List<KnownHost>>(emptyList())
    private val _readout = MutableStateFlow(PairingsReadout(opened = false))

    init {
        open()
    }

    /** 当前全部已知主机列表（实时响应变更）。 */
    val hostsFlow: StateFlow<List<KnownHost>>
        get() = _hostsFlow.asStateFlow()

    /** 当前全部已知主机快照。 */
    val hosts: List<KnownHost>
        get() = synchronized(lock) { _hostsFlow.value }

    val readout: StateFlow<PairingsReadout>
        get() = _readout.asStateFlow()

    /** Reads the file once. Returning to the foreground also retries outstanding bindings. */
    fun open(): Boolean = synchronized(lock) {
        if (entries == null) readFile() else retryPendingBindings()
        entries != null
    }

    /** Returns the stored [KnownHost] matching [id], or null if not found. */
    fun find(id: String): KnownHost? = synchronized(lock) {
        _hostsFlow.value.firstOrNull { it.id == id }
    }

    /** Account isolation takes effect immediately, even if the file cannot be replaced yet. */
    internal fun bindLocalPairing(id: String, account: String) {
        synchronized(lock) {
            val host = find(id) ?: return
            if (!host.unsignedLocalPairing || host.accountId != account) return
            pendingBindings[id] = account
            if (!retryPendingBindings()) {
                _readout.value = _readout.value.copy(bindingPending = true)
                _hostsFlow.value = applyBindings(checkNotNull(entries)).mapNotNull(::hostOf)
            }
        }
    }

    /** False while the confirmed bindings still need saving. */
    fun retryPendingBindings(): Boolean = synchronized(lock) {
        if (pendingBindings.isEmpty()) return true
        try {
            val list = entriesForEdit()
            val bound = applyBindings(list)
            if (bound == list) show(list) else write(bound)
            true
        } catch (_: IOException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

    /** Updates the device-local [KnownHost.displayName] alias for [id], or clears it when null/blank. */
    fun setDisplayName(id: String, displayName: String?): KnownHost? = synchronized(lock) {
        find(id)?.copy(displayName = KnownHost.normalizeHostDisplayName(displayName))?.also(::save)
    }

    /** Discovery can wait for region data while the pairing changes. */
    fun updateDiscoveredRelay(expected: KnownHost, relay: HostRelay, lastRelay: String?): Boolean = synchronized(lock) {
        if (expected.wasRemoved || find(expected.id) != expected) return false
        val updated = expected.copy(relay = relay, lastRelay = lastRelay ?: expected.lastRelay)
        if (updated != expected) save(updated)
        true
    }

    /** 新增或按公钥 ID 覆盖已有主机。A damaged entry of the same computer gives way too. */
    fun save(host: KnownHost) = edit { list ->
        val written = YuyuJson.encodeToJsonElement(KnownHost.serializer(), host)
        val place = list.indexOfFirst { computerOf(it) == host.id }
        if (place < 0) {
            list + written
        } else {
            list.take(place) + written + list.drop(place + 1).filter { computerOf(it) != host.id }
        }
    }

    /** 按主机 ID 删除已知主机。 */
    fun remove(id: String) = edit { list -> list.filterNot { hostOf(it)?.id == id } }

    /** 移除某个账号下的全部主机（例如清除旧账号本地缓存时使用）。 */
    fun removeAccount(accountId: String) = edit { list -> list.filterNot { hostOf(it)?.accountId == accountId } }

    /** Takes the damaged entries out of the file. */
    fun discardDamaged() = edit { list -> list.filter { hostOf(it) != null } }

    /**
     * Gives up a damaged file, of which there is a copy, for an empty list. A file that can be read
     * by now is kept.
     */
    fun startOver() {
        synchronized(lock) {
            if (open()) return
            if (!_readout.value.canStartOver) throw PairingsNotOpenedException(file)
            write(emptyList())
        }
    }

    /** The same account boundary as [accountGroups], including for signed-out devices. */
    fun hostsForAccount(accountId: String?): List<KnownHost> = hosts.filter { host ->
        !host.belongsToOtherAccount(accountId)
    }

    /** 将全部主机按 `accountId` 分组（`null` 键表示本地/无账号绑定主机）。 */
    fun groupedByAccount(): Map<String?, List<KnownHost>> = hosts.groupBy { it.accountId }

    /** Account-bound computers stay folded after sign-out and while another account is active. */
    fun accountGroups(currentAccountId: String?): AccountHostGroups {
        val snapshot = synchronized(lock) {
            // Sign-out removes hidden channels before they can receive accountChanged.
            if (pendingBindings.values.any { it != currentAccountId }) retryPendingBindings()
            _hostsFlow.value
        }
        val current = ArrayList<KnownHost>()
        val others = LinkedHashMap<String, MutableList<KnownHost>>()
        for (host in snapshot) {
            val owner = host.accountId
            if (!host.belongsToOtherAccount(currentAccountId)) {
                current.add(host)
            } else if (owner != null) {
                others.getOrPut(owner) { ArrayList() }.add(host)
            }
        }
        return AccountHostGroups(current = current, otherAccounts = others)
    }

    private fun edit(change: (List<JsonElement>) -> List<JsonElement>) {
        synchronized(lock) {
            if (entries == null && !open()) throw PairingsNotOpenedException(file)
            write(applyBindings(change(entriesForEdit())))
        }
    }

    private fun entriesForEdit(): List<JsonElement> {
        if (pendingBindings.isEmpty()) return checkNotNull(entries)
        // A binding may follow a newer write. Never replace unreadable data with a cached list.
        return parseEntries(file.readBytes()) ?: throw PairingsNotOpenedException(file)
    }

    private fun applyBindings(list: List<JsonElement>): List<JsonElement> {
        if (pendingBindings.isEmpty()) return list
        return list.map { entry ->
            val host = hostOf(entry)
            if (entry is JsonObject && host != null && host.unsignedLocalPairing &&
                host.accountId != null && pendingBindings[host.id] == host.accountId
            ) {
                JsonObject(entry + ("unsignedLocalPairing" to JsonPrimitive(false)))
            } else entry
        }
    }

    private fun write(list: List<JsonElement>) {
        val document = JsonObject(mapOf("version" to JsonPrimitive(1), "hosts" to JsonArray(list)))
        replace(file, document.toString().toByteArray(Charsets.UTF_8))
        show(list)
    }

    private fun show(list: List<JsonElement>) {
        val readable = list.mapNotNull(::hostOf)
        if (publishes.isNotEmpty()) {
            publishes.keys.retainAll(readable.filterNot { it.wasRemoved }.map { it.id to it.accountId }.toSet())
        }
        entries = list
        pendingBindings.clear()
        _hostsFlow.value = readable
        _readout.value = PairingsReadout(opened = true, damaged = list.size - readable.size)
    }

    private fun parseEntries(content: ByteArray): JsonArray? =
        runCatching { YuyuJson.parseToJsonElement(content.toString(Charsets.UTF_8)).arr("hosts") }.getOrNull()

    private fun readFile() {
        // Only a file known to be missing is an empty list; one that is out of reach is not.
        if (Files.notExists(file.toPath())) return show(emptyList())
        val content = runCatching { file.readBytes() }.getOrNull()
        val list = content?.let(::parseEntries)
        if (list != null) {
            show(list)
        } else {
            val copy = content?.let { runCatching { copyOf(it) } }
            _readout.value = PairingsReadout(
                opened = false,
                fileDamaged = content != null,
                copy = copy?.getOrNull(),
                copyProblem = copy?.exceptionOrNull()?.let { it.localizedMessage ?: it.toString() },
            )
        }
    }

    /** The computer an entry describes; null for a damaged one. */
    private fun hostOf(entry: JsonElement): KnownHost? =
        runCatching { YuyuJson.decodeFromJsonElement(KnownHost.serializer(), entry) }.getOrNull()

    /** Whose entry it is, which a damaged one can still say. */
    private fun computerOf(entry: JsonElement): String? =
        runCatching { KnownHost.deviceId(Base64.getDecoder().decode(entry.str("publicKey"))) }.getOrNull()

    /** Puts [content] beside the file as `known_hosts.damaged-1.json` and so on, once for the same content. */
    private fun copyOf(content: ByteArray): File = generateSequence(1) { it + 1 }
        .map { File(file.parentFile, "${file.nameWithoutExtension}.damaged-$it.${file.extension}") }
        .first { copy ->
            if (!copy.exists()) replace(copy, content)
            copy.readBytes().contentEquals(content)
        }

    private fun replace(target: File, content: ByteArray) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(content)
        try {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Exception) {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }
}
