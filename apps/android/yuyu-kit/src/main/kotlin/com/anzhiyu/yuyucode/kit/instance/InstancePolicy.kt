package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.remote.OkHttpRelaySocket
import com.anzhiyu.yuyucode.kit.remote.RelaySocket
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Locale

/**
 * Limits a server, or the management settings of this device, put on the app. The JSON names, their
 * types and what a broken field means are those of `parsePolicyDocument` in the desktop's
 * `src/shared/instances/protocol.ts`, so one policy reads the same on every client. The push, report,
 * pairing code and relay limits are the mobile apps' own.
 */
@Serializable
data class InstancePolicyDocument(
    val version: Long = 1L,
    val expiresAtMs: Long? = null,
    val requiredFeatures: List<String> = emptyList(),
    val disallowPersonalSpace: Boolean? = null,
    val minimumClientVersion: String? = null,
    val allowPublicEgress: Boolean? = null,
    val allowOfficialRelay: Boolean? = null,
    val allowPublicMarketplace: Boolean? = null,
    val allowUpdateChecks: Boolean? = null,
    val allowPushGateway: Boolean? = null,
    val allowExternalAvatars: Boolean? = null,
    val allowExternalSiteIcons: Boolean? = null,
    val allowCloudSync: Boolean? = null,
    val allowPublicSharing: Boolean? = null,
    val allowProblemReports: Boolean? = null,
    val allowShortPairingCodes: Boolean? = null,
    val allowedRelayOrigins: List<String>? = null,
    val allowedModelHosts: List<String> = emptyList(),
    val allowedCodeHosts: List<String> = emptyList(),
) {
    fun isExpired(nowMs: Long): Boolean = expiresAtMs != null && nowMs >= expiresAtMs

    companion object {
        /**
         * What a policy may require: the desktop's list, all of it kept by this app too. It has no
         * plugin downloads of its own to turn off. Anything else fails closed.
         */
        val SUPPORTED_FEATURES: Set<String> = setOf(
            "egress-internal",
            "disallow-personal-space",
            "min-client-version",
            "cert-pinning",
            "disable-public-updates",
            "disable-official-marketplace",
            "disable-official-relay",
            "disable-cloud-sync",
            "disable-public-sharing",
            "disable-external-avatars",
            "disable-site-icons",
            "disable-native-plugin-downloads",
        )

        /** Parses a policy, or returns null when any known field is missing its value or has another type. */
        fun fromJson(json: JsonElement?): InstancePolicyDocument? =
            (json as? JsonObject)?.let { obj ->
                try {
                    read(PolicyFields(obj))
                } catch (_: PolicyFormatException) {
                    null
                }
            }

        internal fun read(fields: PolicyFields): InstancePolicyDocument {
            // Nothing here downloads plugins or stores team data yet, but a broken value still voids the policy.
            fields.bool("allowNativePluginDownloads")
            fields.optional("retentionDays") { raw ->
                (raw as? JsonObject)?.let { days ->
                    val counts = PolicyFields(days)
                    listOf("tasks", "audit").all { (counts.wholeNumber(it) ?: 0L) >= 1L }.takeIf { it }
                }
            }
            return InstancePolicyDocument(
                version = fields.wholeNumber("policyVersion")?.takeIf { it in 1L..MAX_SAFE_INTEGER }
                    ?: throw PolicyFormatException("policyVersion"),
                expiresAtMs = fields.text("expiresAt", ::parseTime),
                requiredFeatures = fields.list("requiredCapabilities", maxLength = 64).orEmpty(),
                disallowPersonalSpace = fields.bool("disallowPersonalSpace"),
                minimumClientVersion = fields.text("minimumClientVersion") { ClientVersion.parse(it)?.toString() },
                allowPublicEgress = fields.bool("allowPublicEgress"),
                allowOfficialRelay = fields.bool("allowOfficialRelay"),
                allowPublicMarketplace = fields.bool("allowOfficialMarketplace"),
                allowUpdateChecks = fields.bool("allowPublicUpdates"),
                allowPushGateway = fields.bool("allowPushGateway"),
                allowExternalAvatars = fields.bool("allowExternalAvatars"),
                allowExternalSiteIcons = fields.bool("allowSiteIcons"),
                allowCloudSync = fields.bool("allowCloudSync"),
                allowPublicSharing = fields.bool("allowPublicSharing"),
                allowProblemReports = fields.bool("allowProblemReports"),
                allowShortPairingCodes = fields.bool("allowShortPairingCodes"),
                allowedRelayOrigins = fields.list("allowedRelayOrigins")?.map { origin ->
                    InstanceOrigin.canonicalize(origin, allowLoopbackHttp = true)
                        ?: throw PolicyFormatException("allowedRelayOrigins")
                },
                allowedModelHosts = fields.list("allowedModelEndpoints").orEmpty(),
                allowedCodeHosts = fields.list("allowedGitHosts").orEmpty(),
            )
        }

        /** The largest whole number JavaScript clients can hold exactly. */
        private const val MAX_SAFE_INTEGER: Long = (1L shl 53) - 1

        /** Accepts what the desktop's `Date.parse` does of ISO 8601: a date, or a time with or without a zone. */
        private fun parseTime(text: String): Long? = sequenceOf<(String) -> Instant>(
            { OffsetDateTime.parse(it).toInstant() },
            { LocalDateTime.parse(it).atZone(ZoneId.systemDefault()).toInstant() },
            { LocalDate.parse(it).atStartOfDay(ZoneOffset.UTC).toInstant() },
        ).firstNotNullOfOrNull { parse -> runCatching { parse(text).toEpochMilli() }.getOrNull() }
    }
}

/** A policy field that is present but not what it should be, which voids the whole policy. */
internal class PolicyFormatException(field: String) : Exception("Malformed policy field: $field")

/** Reads policy fields strictly: an absent one is null, one of another type throws. */
internal class PolicyFields(private val obj: JsonObject) {
    fun <T : Any> optional(name: String, read: (JsonElement) -> T?): T? {
        val raw = obj[name] ?: return null
        return read(raw) ?: throw PolicyFormatException(name)
    }

    fun bool(name: String): Boolean? =
        optional(name) { raw -> raw.primOrNull()?.takeIf { !it.isString }?.booleanOrNull }

    fun wholeNumber(name: String): Long? =
        optional(name) { raw -> raw.primOrNull()?.takeIf { !it.isString }?.longOrNull }

    fun <T : Any> text(name: String, read: (String) -> T?): T? =
        optional(name) { raw -> cleanText(raw, maxLength = 2048)?.let(read) }

    fun list(name: String, maxLength: Int = 256): List<String>? = optional(name) { raw ->
        (raw as? JsonArray)?.takeIf { it.size <= 64 }?.let { items ->
            items.mapNotNull { cleanText(it, maxLength) }.takeIf { it.size == items.size }
        }
    }

    private fun cleanText(raw: JsonElement, maxLength: Int): String? =
        raw.primOrNull()?.takeIf { it.isString }?.content?.trim()
            ?.takeIf { text -> text.length in 1..maxLength && text.none { it.code < 0x20 || it.code == 0x7f } }
}

/**
 * What the company that manages this device allows. It always takes precedence over a server's policy.
 * The rules are those of `parseManagedDevicePolicy` in the desktop's `src/shared/instances/protocol.ts`:
 * only a device without settings is unmanaged, and settings that cannot be read or understood allow
 * neither the official service nor a company server.
 */
data class ManagedInstancePolicy(
    val limits: InstancePolicyDocument = InstancePolicyDocument(),
    val lockedInstanceOrigin: String? = null,
    val lockedInstanceId: String? = null,
    val lockedInstanceName: String? = null,
    /** Lowercase SHA-256 of the only certificate allowed, checked at startup and on every handshake. */
    val lockedCertificateSha256: String? = null,
    val isUnreadable: Boolean = false,
) {
    /** True when the user's own space on the official service is off limits. */
    val locksOutPersonalSpace: Boolean
        get() = isUnreadable || limits.disallowPersonalSpace == true ||
            lockedInstanceOrigin != null || lockedInstanceId != null

    fun allows(instance: ServerInstance): Boolean = when {
        isUnreadable -> false
        instance.isOfficial -> !locksOutPersonalSpace
        lockedInstanceId != null && instance.instanceId != lockedInstanceId -> false
        else -> allowsOrigin(instance.origin)
    }

    /** Whether a server at [origin] may be contacted at all, before its identity is known. */
    fun allowsOrigin(origin: String): Boolean =
        !isUnreadable && (lockedInstanceOrigin == null || origin == lockedInstanceOrigin)

    /** Why these settings cannot be followed as a whole, in which case they allow nothing. */
    fun problem(
        nowMs: Long,
        supportedFeatures: Set<String> = InstancePolicyDocument.SUPPORTED_FEATURES,
    ): InstancePolicyBlock? {
        val unknown = limits.requiredFeatures.filterNot { it in supportedFeatures }
        return when {
            isUnreadable -> InstancePolicyBlock.ManagedSettingsUnreadable
            limits.isExpired(nowMs) -> InstancePolicyBlock.PolicyExpired(checkNotNull(limits.expiresAtMs), managed = true)
            unknown.isNotEmpty() -> InstancePolicyBlock.UnsupportedPolicyFeature(unknown, managed = true)
            else -> null
        }
    }

    companion object {
        private const val SCHEMA_VERSION = 1L
        private const val MAX_NAME_LENGTH = 120
        private val INSTANCE_ID = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

        /** Settings a management console holds as text, one value or several. */
        private val LIST_FIELDS =
            setOf("requiredCapabilities", "allowedModelEndpoints", "allowedGitHosts", "allowedRelayOrigins")

        /**
         * The policy for the settings [read] returns, or null when the device has none. Settings come
         * from the operating system only, never from environment variables or files the user can write.
         */
        fun load(read: () -> Map<String, Any?>?): ManagedInstancePolicy? {
            val settings = try {
                read()
            } catch (_: Exception) {
                return ManagedInstancePolicy(isUnreadable = true)
            }
            if (settings.isNullOrEmpty()) return null
            return parse(settings) ?: ManagedInstancePolicy(isUnreadable = true)
        }

        private fun parse(settings: Map<String, Any?>): ManagedInstancePolicy? = try {
            val fields = PolicyFields(
                JsonObject(settings.mapNotNull { (key, value) -> toJson(key, value)?.let { key to it } }.toMap()),
            )
            if (fields.wholeNumber("schemaVersion") != SCHEMA_VERSION) throw PolicyFormatException("schemaVersion")
            ManagedInstancePolicy(
                limits = InstancePolicyDocument.read(fields),
                lockedInstanceOrigin = fields.text("lockedInstanceOrigin") { origin ->
                    (InstanceOrigin.normalizeCompanyInput(origin) as? CompanyOriginResult.Valid)?.origin
                },
                lockedInstanceId = fields.text("lockedInstanceId") { id -> id.takeIf(INSTANCE_ID::matches) },
                lockedInstanceName = fields.text("lockedInstanceName") { name ->
                    name.takeIf { it.length <= MAX_NAME_LENGTH }
                },
                lockedCertificateSha256 = fields.text("lockedCertificateSha256", FingerprintFormat::normalizeInput),
            )
        } catch (_: PolicyFormatException) {
            null
        }

        /**
         * Turns a setting into the JSON the desktop would read. Management consoles send a text the
         * administrator never filled in as an empty one, so that is no value. A value of a kind no
         * field takes becomes null, which every known field refuses.
         */
        private fun toJson(key: String, value: Any?): JsonElement? = when (value) {
            null -> null
            is Boolean -> JsonPrimitive(value)
            is Number -> JsonPrimitive(value)
            is String -> when {
                value.isBlank() -> null
                key in LIST_FIELDS -> textToList(value.trim())
                else -> JsonPrimitive(value)
            }
            is Array<*> -> valuesToList(value.asList())
            is List<*> -> valuesToList(value)
            is Map<*, *> -> JsonObject(
                value.entries.mapNotNull { (name, inner) ->
                    toJson(name.toString(), inner)?.let { name.toString() to it }
                }.toMap(),
            )
            else -> JsonNull
        }

        private fun textToList(text: String): JsonElement =
            if (text.startsWith("[")) {
                runCatching { Json.parseToJsonElement(text) }.getOrDefault(JsonNull)
            } else {
                JsonArray(text.split(',', ';', '\n').map(String::trim).filter(String::isNotEmpty).map(::JsonPrimitive))
            }

        private fun valuesToList(values: List<Any?>): JsonElement =
            JsonArray(values.map { if (it is String) JsonPrimitive(it) else JsonNull })
    }
}

/** Blocking reason preventing normal operation under the active instance policy. */
sealed class InstancePolicyBlock {
    /** True when nothing may be reached until this is settled, not even the active server. */
    open val stopsAllTraffic: Boolean get() = false

    data class ClientUpgradeRequired(val currentVersion: String, val minimumVersion: String) : InstancePolicyBlock()
    data class PolicyExpired(val expiresAtMs: Long, val managed: Boolean = false) : InstancePolicyBlock() {
        override val stopsAllTraffic: Boolean get() = managed
    }
    data class PolicyVersionRollback(val previousVersion: Long, val receivedVersion: Long) : InstancePolicyBlock()
    data class UnsupportedPolicyFeature(val features: List<String>, val managed: Boolean = false) : InstancePolicyBlock() {
        override val stopsAllTraffic: Boolean get() = managed
    }
    data class ManagedLockViolation(val lockedOrigin: String?) : InstancePolicyBlock() {
        override val stopsAllTraffic: Boolean get() = true
    }
    data class ManagedCertificateMismatch(val expectedSha256: String, val actualSha256: String?) : InstancePolicyBlock() {
        override val stopsAllTraffic: Boolean get() = true
    }
    data object ManagedSettingsUnreadable : InstancePolicyBlock() {
        override val stopsAllTraffic: Boolean get() = true
    }
    data object RegistryRecoveryFailed : InstancePolicyBlock() {
        override val stopsAllTraffic: Boolean get() = true
    }
    data object HostedCompanyRecoveryForbidden : InstancePolicyBlock()
}

/**
 * Resolved effective client policy obtained by intersecting product hard bounds,
 * instance deployment mode/egress, server policy document, and local managed device lock.
 * Server policies may only narrow capabilities, never widen a private instance into public egress.
 */
data class EffectiveInstancePolicy(
    val isPrivateInstance: Boolean,
    val allowOfficialDomains: Boolean,
    val allowUpdateChecks: Boolean,
    val allowOfficialRelay: Boolean,
    val allowSponsorRelays: Boolean,
    val allowPublicStun: Boolean,
    val allowPublicMarketplace: Boolean,
    val allowPushGateway: Boolean,
    val allowExternalSiteIcons: Boolean,
    val allowExternalAvatars: Boolean,
    val allowShortPairingCodes: Boolean,
    val allowProblemReportUpload: Boolean,
    val allowCloudSync: Boolean,
    val allowPublicSharing: Boolean,
    val allowOfficialWebLinks: Boolean,
    val allowPersonalOfficialInstance: Boolean,
    val allowedRelayOrigins: Set<String>?,
    val allowedModelHosts: List<String>,
    val allowedCodeHosts: List<String>,
    val blocks: List<InstancePolicyBlock>,
    /** Device management may narrow a company's relay list but cannot supply one. */
    val hasServerRelayList: Boolean = false,
) {
    val canOperate: Boolean
        get() = blocks.isEmpty()

    /** Signing in also needs the way to the account service: the official one is on the public internet. */
    val canSignIn: Boolean
        get() = canOperate && (isPrivateInstance || allowOfficialDomains)

    /** True when neither the official service, a company server nor a paired computer may be reached. */
    val isLockedDown: Boolean
        get() = blocks.any { it.stopsAllTraffic }

    val upgradeRequired: InstancePolicyBlock.ClientUpgradeRequired?
        get() = blocks.filterIsInstance<InstancePolicyBlock.ClientUpgradeRequired>().firstOrNull()
}

/** Pure policy evaluator combining instance metadata, server policy, version floor, and managed lock. */
object InstancePolicyEvaluator {
    fun evaluate(
        instance: ServerInstance,
        clientVersion: String,
        nowMs: Long,
        managed: ManagedInstancePolicy? = null,
        supportedFeatures: Set<String> = InstancePolicyDocument.SUPPORTED_FEATURES,
    ): EffectiveInstancePolicy {
        val server = instance.discovery?.policy
        val device = managed?.limits
        val isPrivate = instance.isInternalOnly
        val blocks = ArrayList<InstancePolicyBlock>()

        if (instance.isRecoveryBlocked) {
            blocks.add(InstancePolicyBlock.RegistryRecoveryFailed)
        }

        val deviceProblem = managed?.problem(nowMs, supportedFeatures)
        if (deviceProblem != null) {
            blocks.add(deviceProblem)
        } else if (managed != null) {
            if (!managed.allows(instance)) {
                blocks.add(InstancePolicyBlock.ManagedLockViolation(managed.lockedInstanceOrigin))
            }
            val lockedCertificate = managed.lockedCertificateSha256
            if (lockedCertificate != null && !instance.isOfficial) {
                val saved = instance.certificateTrust?.fingerprintSha256?.let(FingerprintFormat::normalizeInput)
                if (saved == null || !FingerprintFormat.compareConstantTime(saved, lockedCertificate)) {
                    blocks.add(
                        InstancePolicyBlock.ManagedCertificateMismatch(
                            expectedSha256 = lockedCertificate,
                            actualSha256 = saved,
                        ),
                    )
                }
            }
        }

        if (instance.mode == InstanceMode.HOSTED &&
            instance.recoveryPolicy == InstanceRecoveryPolicy.COMPANY_OPTIONAL
        ) {
            blocks.add(InstancePolicyBlock.HostedCompanyRecoveryForbidden)
        }

        val minimumVersion = listOfNotNull(device?.minimumClientVersion, server?.minimumClientVersion)
            .fold(instance.minimumClientVersion) { highest, other ->
                if (ClientVersion.isBelow(highest, other)) other else highest
            }
        if (ClientVersion.isBelow(clientVersion, minimumVersion)) {
            blocks.add(
                InstancePolicyBlock.ClientUpgradeRequired(
                    currentVersion = clientVersion,
                    minimumVersion = minimumVersion,
                ),
            )
        }

        if (server != null && instance.lastPolicyVersion > 0L && server.version < instance.lastPolicyVersion) {
            blocks.add(
                InstancePolicyBlock.PolicyVersionRollback(
                    previousVersion = instance.lastPolicyVersion,
                    receivedVersion = server.version,
                ),
            )
        }
        if (server?.expiresAtMs != null && server.isExpired(nowMs)) {
            blocks.add(InstancePolicyBlock.PolicyExpired(server.expiresAtMs))
        }
        val unknownFeatures = server?.requiredFeatures.orEmpty().filterNot { it in supportedFeatures }
        if (unknownFeatures.isNotEmpty()) {
            blocks.add(InstancePolicyBlock.UnsupportedPolicyFeature(unknownFeatures))
        }

        // Narrow-only intersection: a private instance, or one that is locked down, never reaches the
        // official domains or public fallbacks, and either policy can take away but not give.
        val publicEgress = !isPrivate && blocks.none { it.stopsAllTraffic } &&
            server?.allowPublicEgress != false && device?.allowPublicEgress != false
        fun allowed(limit: (InstancePolicyDocument) -> Boolean?): Boolean =
            publicEgress && server?.let(limit) != false && device?.let(limit) != false

        val allowOfficialRelay = allowed { it.allowOfficialRelay }
        // A managed device may narrow a company's list, never provide one on its behalf.
        val serverOrigins = if (instance.isSelfHosted) server?.allowedRelayOrigins.orEmpty() else server?.allowedRelayOrigins
        val allowedRelayOrigins = listOfNotNull(serverOrigins, device?.allowedRelayOrigins)
            .map { it.toSet() }
            .reduceOrNull { some, others -> some intersect others }
            ?.filterNot { origin ->
                val host = InstanceOrigin.hostAndPort(origin)?.first
                isPrivate && host != null && InstanceEgressGuard.isOfficialOrPublicFallbackHost(host)
            }
            ?.toSet()

        return EffectiveInstancePolicy(
            isPrivateInstance = isPrivate,
            allowOfficialDomains = publicEgress,
            allowUpdateChecks = allowed { it.allowUpdateChecks },
            allowOfficialRelay = allowOfficialRelay,
            allowSponsorRelays = allowOfficialRelay && YuyuBrand.SPONSOR_NODES,
            allowPublicStun = allowOfficialRelay,
            allowPublicMarketplace = allowed { it.allowPublicMarketplace },
            allowPushGateway = allowed { it.allowPushGateway },
            allowExternalSiteIcons = allowed { it.allowExternalSiteIcons },
            allowExternalAvatars = allowed { it.allowExternalAvatars },
            allowShortPairingCodes = allowed { it.allowShortPairingCodes },
            allowProblemReportUpload = allowed { it.allowProblemReports },
            allowCloudSync = YuyuBrand.CLOUD_SYNC && allowed { it.allowCloudSync },
            allowPublicSharing = allowed { it.allowPublicSharing },
            allowOfficialWebLinks = publicEgress,
            allowPersonalOfficialInstance = deviceProblem == null && managed?.locksOutPersonalSpace != true &&
                server?.disallowPersonalSpace != true,
            allowedRelayOrigins = allowedRelayOrigins,
            hasServerRelayList = server?.allowedRelayOrigins != null,
            allowedModelHosts = narrowed(server?.allowedModelHosts, device?.allowedModelHosts),
            allowedCodeHosts = narrowed(server?.allowedCodeHosts, device?.allowedCodeHosts),
            blocks = blocks,
        )
    }

    /** Hosts both lists name; a list without entries sets no limit. */
    private fun narrowed(server: List<String>?, device: List<String>?): List<String> = when {
        server.isNullOrEmpty() -> device.orEmpty()
        device.isNullOrEmpty() -> server
        else -> server.filter { host -> device.any { it.equals(host, ignoreCase = true) } }
    }
}

/** Outbound request category guarded by [InstanceEgressGuard]. */
enum class EgressCategory {
    ACCOUNT,
    AVATAR,
    SITE_ICON,
    UPDATE,
    RELAY,
    MARKETPLACE,
    PUSH,
    SHORT_PAIRING,
    REPORT,
    EXTERNAL_LINK,
}

enum class EgressBlockReason {
    INVALID_URL,
    OFFICIAL_DOMAIN_FORBIDDEN,
    CROSS_ORIGIN_FORBIDDEN,
    POLICY_DISABLED,
    RELAY_NOT_ALLOWED,
}

sealed class EgressDecision {
    data object Allowed : EgressDecision()
    data class Blocked(val reason: EgressBlockReason) : EgressDecision()
}

/** Thrown by wrapped HTTP fetchers when an outbound request violates the active instance's egress policy. */
class InstanceEgressBlockedException(
    val url: String,
    val category: EgressCategory,
    val reason: EgressBlockReason,
) : Exception("Blocked outbound $category request to $url ($reason)")

/** Enforces that private instances never leak requests to official Yuyu/Kettu or public fallback domains. */
object InstanceEgressGuard {
    private val PUBLIC_FALLBACK_HOSTS: Set<String> = (
        YuyuBrand.SERVICE_DOMAINS +
            YuyuBrand.DOWNLOAD_REDIRECT_HOSTS +
            listOf("google.com", "www.google.com")
        ).map { it.lowercase(Locale.ROOT) }.toSet()

    fun isOfficialOrPublicFallbackHost(rawHost: String): Boolean {
        val host = rawHost.lowercase(Locale.ROOT).trim('[', ']').removeSuffix(".")
        return PUBLIC_FALLBACK_HOSTS.any { host == it || host.endsWith(".$it") }
    }

    /** Evaluates whether an outbound HTTP request to [url] is allowed under [instance] and [policy]. */
    fun check(
        url: String,
        category: EgressCategory,
        instance: ServerInstance,
        policy: EffectiveInstancePolicy,
        signedIn: Boolean = true,
    ): EgressDecision {
        val uri = runCatching { URI(url.trim()) }.getOrNull()
            ?: return EgressDecision.Blocked(EgressBlockReason.INVALID_URL)
        val origin = InstanceOrigin.extractOrigin(uri, allowLoopbackHttp = true)
            ?: return EgressDecision.Blocked(EgressBlockReason.INVALID_URL)
        val host = InstanceOrigin.hostAndPort(origin)?.first
            ?: return EgressDecision.Blocked(EgressBlockReason.INVALID_URL)

        if (policy.isLockedDown) {
            return EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
        }

        if (!policy.allowOfficialDomains && isOfficialOrPublicFallbackHost(host)) {
            return EgressDecision.Blocked(EgressBlockReason.OFFICIAL_DOMAIN_FORBIDDEN)
        }

        return when (category) {
            EgressCategory.ACCOUNT -> {
                if (origin == instance.origin) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.CROSS_ORIGIN_FORBIDDEN)
            }

            EgressCategory.AVATAR -> {
                if (origin == instance.origin) {
                    EgressDecision.Allowed
                } else if (policy.allowExternalAvatars) {
                    EgressDecision.Allowed
                } else {
                    EgressDecision.Blocked(EgressBlockReason.CROSS_ORIGIN_FORBIDDEN)
                }
            }

            EgressCategory.SITE_ICON -> {
                if (policy.allowExternalSiteIcons) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.UPDATE -> {
                if (policy.allowUpdateChecks) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.MARKETPLACE -> {
                if (policy.allowPublicMarketplace) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.PUSH -> {
                if (policy.allowPushGateway) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.SHORT_PAIRING -> {
                if (policy.allowShortPairingCodes && origin == instance.origin) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.REPORT -> {
                if (policy.allowProblemReportUpload && origin == instance.origin) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.EXTERNAL_LINK -> {
                if (origin == instance.origin || policy.allowOfficialWebLinks) EgressDecision.Allowed
                else EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
            }

            EgressCategory.RELAY -> {
                val allowList = policy.allowedRelayOrigins
                when {
                    !policy.allowOfficialRelay && InstanceOrigin.isOfficialHost(host) ->
                        EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
                    instance.isSelfHosted && (!policy.hasServerRelayList || allowList == null) ->
                        EgressDecision.Blocked(EgressBlockReason.RELAY_NOT_ALLOWED)
                    allowList != null && origin !in allowList ->
                        EgressDecision.Blocked(EgressBlockReason.RELAY_NOT_ALLOWED)
                    else -> EgressDecision.Allowed
                }
            }
        }
    }

    /**
     * Whether the user may open [url] outside the app. Where public links are allowed that is any
     * address the system takes, plain http and mailto included, which [check] refuses for the app's
     * own requests.
     */
    fun canOpenLink(url: String, instance: ServerInstance, policy: EffectiveInstancePolicy): Boolean =
        policy.allowOfficialWebLinks ||
            check(url, EgressCategory.EXTERNAL_LINK, instance, policy) is EgressDecision.Allowed

    /** Wraps [delegate] so blocked requests fail immediately before touching the network. */
    fun wrapFetcher(
        delegate: AccountHttpFetcher,
        category: EgressCategory,
        instanceProvider: () -> ServerInstance,
        policyProvider: () -> EffectiveInstancePolicy,
        signedIn: () -> Boolean = { true },
    ): AccountHttpFetcher = AccountHttpFetcher { request ->
        val instance = instanceProvider()
        val decision = check(
            url = request.url,
            category = category,
            instance = instance,
            policy = policyProvider(),
            signedIn = signedIn(),
        )
        // Handing a company server its own token back only ends the session, so no policy stops that.
        val endsSession = category == EgressCategory.ACCOUNT && instance.isSelfHosted &&
            request.url == instance.origin + instance.endpoints.revoke
        if (decision is EgressDecision.Blocked && !endsSession) {
            throw InstanceEgressBlockedException(request.url, category, decision.reason)
        }
        delegate.fetch(request)
    }

    /**
     * Wraps [open], the dialer for relays of paired computers. A computer names its own relay, so each
     * socket is checked here, and one the policy leaves out fails before anything is sent.
     */
    fun guardRelaySockets(
        instanceProvider: () -> ServerInstance,
        policyProvider: () -> EffectiveInstancePolicy,
        signedIn: () -> Boolean = { true },
        open: (url: String, pin: String?) -> RelaySocket = { url, pin -> OkHttpRelaySocket(url, pin) },
    ): (url: String, pin: String?) -> RelaySocket = { url, pin ->
        val decision = check(
            // Policies name a relay by its http(s) origin, which `Relay.socketUrl` turned into ws(s).
            url = if (url.startsWith("ws")) "http" + url.drop(2) else url,
            category = EgressCategory.RELAY,
            instance = instanceProvider(),
            policy = policyProvider(),
            signedIn = signedIn(),
        )
        if (decision is EgressDecision.Blocked) {
            throw InstanceEgressBlockedException(url, EgressCategory.RELAY, decision.reason)
        }
        open(url, pin)
    }
}
