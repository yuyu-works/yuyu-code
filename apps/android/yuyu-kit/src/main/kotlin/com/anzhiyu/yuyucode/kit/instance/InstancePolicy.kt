package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.longOrNull
import java.net.URI
import java.time.Instant
import java.util.Locale

/** Optional policy document delivered by an instance in discovery or policy refresh. */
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
    val allowProblemReports: Boolean? = null,
    val allowShortPairingCodes: Boolean? = null,
    val allowedRelayOrigins: List<String>? = null,
    val allowedModelHosts: List<String> = emptyList(),
    val allowedCodeHosts: List<String> = emptyList(),
) {
    companion object {
        /** Policy capabilities understood by this client build; unknown entries fail closed. */
        val SUPPORTED_FEATURES: Set<String> = setOf(
            "egress-lock",
            "egress-internal",
            "disallow-personal-space",
            "cert-pinning",
            "client-min-version",
            "min-client-version",
            "account-isolation",
            "internal-only",
            "company-recovery-notice",
            "disable-public-updates",
            "disable-official-marketplace",
            "disable-official-relay",
            "disable-cloud-sync",
            "disable-public-sharing",
            "disable-external-avatars",
            "disable-site-icons",
            "disable-native-plugin-downloads",
        )

        fun fromJson(json: JsonElement?): InstancePolicyDocument? {
            val obj = json as? JsonObject ?: return null
            val versionElem = obj["policyVersion"] ?: obj["version"]
            val version = versionElem?.primOrNull()?.takeIf { !it.isString }?.longOrNull
                ?.takeIf { it >= 1L } ?: return null
            val expiresAtMs = when (val exp = obj["expiresAt"]) {
                null -> null
                else -> {
                    val prim = exp.primOrNull() ?: return null
                    if (prim.isString) {
                        runCatching { Instant.parse(prim.content).toEpochMilli() }.getOrNull() ?: return null
                    } else {
                        prim.longOrNull?.takeIf { it > 0L } ?: return null
                    }
                }
            }
            val requiredFeatures = parseStringList(obj["requiredCapabilities"] ?: obj["requiredFeatures"]) ?: return null
            val allowedRelayOrigins = if ("allowedRelayOrigins" in obj) {
                val rawOrigins = parseStringList(obj["allowedRelayOrigins"]) ?: return null
                val canonical = ArrayList<String>(rawOrigins.size)
                for (item in rawOrigins) {
                    val norm = InstanceOrigin.canonicalize(item, allowLoopbackHttp = true) ?: return null
                    canonical.add(norm)
                }
                canonical
            } else {
                null
            }
            val allowedModelHosts = parseStringList(obj["allowedModelEndpoints"] ?: obj["allowedModelHosts"]) ?: return null
            val allowedCodeHosts = parseStringList(obj["allowedGitHosts"] ?: obj["allowedCodeHosts"]) ?: return null
            val minVersionRaw = obj["minimumClientVersion"]
            val minimumClientVersion = if (minVersionRaw == null) {
                null
            } else {
                val parsedVer = minVersionRaw.primOrNull()?.takeIf { it.isString }?.content?.trim()
                    ?.takeIf { ClientVersion.parse(it) != null } ?: return null
                parsedVer
            }

            fun readOptBool(vararg keys: String): Pair<Boolean, Boolean?> {
                for (key in keys) {
                    if (key !in obj) continue
                    val prim = obj[key]?.primOrNull() ?: return false to null
                    if (prim.isString) return false to null
                    val value = obj.bool(key) ?: return false to null
                    return true to value
                }
                return true to null
            }

            val (okDisallowPersonal, disallowPersonalSpace) = readOptBool("disallowPersonalSpace")
            val (okPublicEgress, allowPublicEgress) = readOptBool("allowPublicEgress")
            val (okOfficialRelay, allowOfficialRelay) = readOptBool("allowOfficialRelay")
            val (okPublicMarket, allowPublicMarketplace) = readOptBool("allowOfficialMarketplace", "allowPublicMarketplace")
            val (okUpdateChecks, allowUpdateChecks) = readOptBool("allowPublicUpdates", "allowUpdateChecks")
            val (okPushGateway, allowPushGateway) = readOptBool("allowPushGateway")
            val (okExternalAvatars, allowExternalAvatars) = readOptBool("allowExternalAvatars")
            val (okExternalSiteIcons, allowExternalSiteIcons) = readOptBool("allowSiteIcons", "allowExternalSiteIcons")
            val (okCloudSync, allowCloudSync) = readOptBool("allowCloudSync")
            val (okProblemReports, allowProblemReports) = readOptBool("allowProblemReports")
            val (okShortPairingCodes, allowShortPairingCodes) = readOptBool("allowShortPairingCodes")
            if (!okDisallowPersonal || !okPublicEgress || !okOfficialRelay || !okPublicMarket ||
                !okUpdateChecks || !okPushGateway || !okExternalAvatars || !okExternalSiteIcons ||
                !okCloudSync || !okProblemReports || !okShortPairingCodes
            ) {
                return null
            }

            return InstancePolicyDocument(
                version = version,
                expiresAtMs = expiresAtMs,
                requiredFeatures = requiredFeatures,
                disallowPersonalSpace = disallowPersonalSpace,
                minimumClientVersion = minimumClientVersion,
                allowPublicEgress = allowPublicEgress,
                allowOfficialRelay = allowOfficialRelay,
                allowPublicMarketplace = allowPublicMarketplace,
                allowUpdateChecks = allowUpdateChecks,
                allowPushGateway = allowPushGateway,
                allowExternalAvatars = allowExternalAvatars,
                allowExternalSiteIcons = allowExternalSiteIcons,
                allowCloudSync = allowCloudSync,
                allowProblemReports = allowProblemReports,
                allowShortPairingCodes = allowShortPairingCodes,
                allowedRelayOrigins = allowedRelayOrigins,
                allowedModelHosts = allowedModelHosts,
                allowedCodeHosts = allowedCodeHosts,
            )
        }

        private fun parseStringList(elem: JsonElement?): List<String>? {
            if (elem == null) return emptyList()
            val arr = elem as? JsonArray ?: return null
            val out = ArrayList<String>(arr.size)
            for (item in arr) {
                val value = item.primOrNull()?.takeIf { it.isString }?.content?.trim()
                    ?.takeIf { it.isNotEmpty() } ?: return null
                out.add(value)
            }
            return out
        }
    }
}

/** Local device-management policy that always takes precedence over server-delivered policies. */
@Serializable
data class ManagedInstancePolicy(
    val lockToCompanyInstances: Boolean = false,
    val lockedInstanceOrigin: String? = null,
    /** Optional managed SHA-256 leaf fingerprint pin enforced at startup and on every TLS handshake. */
    val lockedCertificateSha256: String? = null,
    val allowOfficialRelay: Boolean = true,
    val allowPublicMarketplace: Boolean = true,
    val allowUpdateChecks: Boolean = true,
    val allowPushGateway: Boolean = true,
    val allowExternalSiteIcons: Boolean = true,
    val allowExternalAvatars: Boolean = true,
) {
    /** Canonical lowercase 64-char hex pin when [lockedCertificateSha256] is set and valid, else null. */
    val normalizedLockedCertificateSha256: String?
        get() = lockedCertificateSha256?.let { FingerprintFormat.normalizeInput(it) }

    /** True when [lockedCertificateSha256] was provided in managed config but is malformed. */
    val hasInvalidLockedCertificate: Boolean
        get() = lockedCertificateSha256 != null && normalizedLockedCertificateSha256 == null

    companion object {
        /** The policy to apply for the settings [read] returns, or null when the device has none. */
        fun load(read: () -> Map<String, Any?>?): ManagedInstancePolicy? {
            val values = runCatching(read).getOrNull() ?: return null
            return when (val parsed = fromRestrictionMap(values)) {
                ManagedPolicyLoadResult.None -> null
                is ManagedPolicyLoadResult.Loaded -> parsed.policy
                is ManagedPolicyLoadResult.Invalid -> ManagedInstancePolicy(
                    lockToCompanyInstances = true,
                    lockedCertificateSha256 = "invalid-managed-policy",
                    allowOfficialRelay = false,
                    allowPublicMarketplace = false,
                    allowUpdateChecks = false,
                    allowPushGateway = false,
                    allowExternalSiteIcons = false,
                    allowExternalAvatars = false,
                )
            }
        }

        /**
         * Parses OS-enforced MDM managed restrictions (never environment variables or user-writable
         * local files). Returns [ManagedPolicyLoadResult.Invalid] on malformed managed entries so
         * the client fails closed instead of silently unlocking a managed device.
         */
        fun fromRestrictionMap(values: Map<String, Any?>): ManagedPolicyLoadResult {
            if (values.isEmpty()) return ManagedPolicyLoadResult.None
            val managedKeys = setOf(
                "lockToCompanyInstances",
                "disallowPersonalSpace",
                "lockedInstanceOrigin",
                "lockedCertificateSha256",
                "allowOfficialRelay",
                "allowOfficialMarketplace",
                "allowPublicMarketplace",
                "allowPublicUpdates",
                "allowUpdateChecks",
                "allowPushGateway",
                "allowSiteIcons",
                "allowExternalSiteIcons",
                "allowExternalAvatars",
            )
            if (values.keys.none { it in managedKeys }) return ManagedPolicyLoadResult.None

            fun optBool(vararg keys: String, default: Boolean): Pair<Boolean, Boolean> {
                for (key in keys) {
                    if (key !in values || values[key] == null) continue
                    val raw = values[key]
                    return when (raw) {
                        is Boolean -> true to raw
                        else -> false to default
                    }
                }
                return true to default
            }

            fun optStr(key: String): Pair<Boolean, String?> {
                if (key !in values || values[key] == null) return true to null
                val raw = values[key] as? String ?: return false to null
                val trimmed = raw.trim()
                return true to trimmed.takeIf { it.isNotEmpty() }
            }

            val (okLock, lockCompany) = optBool("disallowPersonalSpace", "lockToCompanyInstances", default = false)
            val (okOrigin, rawOrigin) = optStr("lockedInstanceOrigin")
            val (okCert, rawCert) = optStr("lockedCertificateSha256")
            val (okRelay, allowRelay) = optBool("allowOfficialRelay", default = true)
            val (okMarket, allowMarket) = optBool("allowOfficialMarketplace", "allowPublicMarketplace", default = true)
            val (okUpdates, allowUpdates) = optBool("allowPublicUpdates", "allowUpdateChecks", default = true)
            val (okPush, allowPush) = optBool("allowPushGateway", default = true)
            val (okIcons, allowIcons) = optBool("allowSiteIcons", "allowExternalSiteIcons", default = true)
            val (okAvatars, allowAvatars) = optBool("allowExternalAvatars", default = true)

            if (!okLock || !okOrigin || !okCert || !okRelay || !okMarket ||
                !okUpdates || !okPush || !okIcons || !okAvatars
            ) {
                return ManagedPolicyLoadResult.Invalid("Malformed managed restriction types")
            }

            val canonicalOrigin = if (rawOrigin != null) {
                when (val norm = InstanceOrigin.normalizeCompanyInput(rawOrigin)) {
                    is CompanyOriginResult.Valid -> norm.origin
                    is CompanyOriginResult.Invalid -> return ManagedPolicyLoadResult.Invalid("Invalid lockedInstanceOrigin")
                }
            } else {
                null
            }

            val normalizedCert = if (rawCert != null) {
                FingerprintFormat.normalizeInput(rawCert)
                    ?: return ManagedPolicyLoadResult.Invalid("Invalid lockedCertificateSha256")
            } else {
                null
            }

            return ManagedPolicyLoadResult.Loaded(
                ManagedInstancePolicy(
                    lockToCompanyInstances = lockCompany || canonicalOrigin != null,
                    lockedInstanceOrigin = canonicalOrigin,
                    lockedCertificateSha256 = normalizedCert,
                    allowOfficialRelay = allowRelay,
                    allowPublicMarketplace = allowMarket,
                    allowUpdateChecks = allowUpdates,
                    allowPushGateway = allowPush,
                    allowExternalSiteIcons = allowIcons,
                    allowExternalAvatars = allowAvatars,
                ),
            )
        }
    }
}

/** Result of reading OS-enforced MDM managed restrictions. */
sealed class ManagedPolicyLoadResult {
    data object None : ManagedPolicyLoadResult()
    data class Loaded(val policy: ManagedInstancePolicy) : ManagedPolicyLoadResult()
    data class Invalid(val reason: String) : ManagedPolicyLoadResult()
}

/** Blocking reason preventing normal operation under the active instance policy. */
sealed class InstancePolicyBlock {
    data class ClientUpgradeRequired(val currentVersion: String, val minimumVersion: String) : InstancePolicyBlock()
    data class PolicyExpired(val expiresAtMs: Long) : InstancePolicyBlock()
    data class PolicyVersionRollback(val previousVersion: Long, val receivedVersion: Long) : InstancePolicyBlock()
    data class UnsupportedPolicyFeature(val features: List<String>) : InstancePolicyBlock()
    data class ManagedLockViolation(val lockedOrigin: String?) : InstancePolicyBlock()
    data class ManagedCertificateMismatch(val expectedSha256: String, val actualSha256: String?) : InstancePolicyBlock()
    data object RegistryRecoveryFailed : InstancePolicyBlock()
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
    val allowOfficialWebLinks: Boolean,
    val allowPersonalOfficialInstance: Boolean,
    val allowedRelayOrigins: Set<String>?,
    val allowedModelHosts: List<String>,
    val allowedCodeHosts: List<String>,
    val blocks: List<InstancePolicyBlock>,
) {
    val canOperate: Boolean
        get() = blocks.isEmpty()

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
        val discovery = instance.discovery
        val policyDoc = discovery?.policy
        val isRecoveryBlocked = instance.key == ServerInstance.RECOVERY_BLOCKED_KEY
        val isPrivate = instance.isInternalOnly || isRecoveryBlocked

        val blocks = ArrayList<InstancePolicyBlock>()

        if (isRecoveryBlocked) {
            blocks.add(InstancePolicyBlock.RegistryRecoveryFailed)
        }

        if (managed != null) {
            val canonicalLocked = managed.lockedInstanceOrigin?.let {
                InstanceOrigin.canonicalize(it, allowLoopbackHttp = true)
            }
            if (managed.lockToCompanyInstances && instance.isOfficial) {
                blocks.add(InstancePolicyBlock.ManagedLockViolation(canonicalLocked))
            } else if (canonicalLocked != null && instance.origin != canonicalLocked) {
                blocks.add(InstancePolicyBlock.ManagedLockViolation(canonicalLocked))
            }
            if (managed.hasInvalidLockedCertificate) {
                blocks.add(InstancePolicyBlock.ManagedLockViolation(canonicalLocked))
            } else {
                val lockedCert = managed.normalizedLockedCertificateSha256
                if (lockedCert != null && !instance.isOfficial) {
                    val savedFp = instance.certificateTrust?.fingerprintSha256?.let { FingerprintFormat.normalizeInput(it) }
                    if (savedFp == null || !FingerprintFormat.compareConstantTime(savedFp, lockedCert)) {
                        blocks.add(
                            InstancePolicyBlock.ManagedCertificateMismatch(
                                expectedSha256 = lockedCert,
                                actualSha256 = savedFp,
                            ),
                        )
                    }
                }
            }
        }

        if (instance.mode == InstanceMode.HOSTED &&
            instance.recoveryPolicy == InstanceRecoveryPolicy.COMPANY_OPTIONAL
        ) {
            blocks.add(InstancePolicyBlock.HostedCompanyRecoveryForbidden)
        }

        val baseMinVersion = instance.minimumClientVersion
        val policyMinVersion = policyDoc?.minimumClientVersion
        val effectiveMinVersion = if (policyMinVersion != null && ClientVersion.isBelow(baseMinVersion, policyMinVersion)) {
            policyMinVersion
        } else {
            baseMinVersion
        }
        if (ClientVersion.isBelow(clientVersion, effectiveMinVersion)) {
            blocks.add(
                InstancePolicyBlock.ClientUpgradeRequired(
                    currentVersion = clientVersion,
                    minimumVersion = effectiveMinVersion,
                ),
            )
        }

        if (policyDoc != null) {
            if (instance.lastPolicyVersion > 0L && policyDoc.version < instance.lastPolicyVersion) {
                blocks.add(
                    InstancePolicyBlock.PolicyVersionRollback(
                        previousVersion = instance.lastPolicyVersion,
                        receivedVersion = policyDoc.version,
                    ),
                )
            }
            if (policyDoc.expiresAtMs != null && nowMs >= policyDoc.expiresAtMs) {
                blocks.add(InstancePolicyBlock.PolicyExpired(policyDoc.expiresAtMs))
            }
            val unknown = policyDoc.requiredFeatures.filterNot { it in supportedFeatures }
            if (unknown.isNotEmpty()) {
                blocks.add(InstancePolicyBlock.UnsupportedPolicyFeature(unknown))
            }
        }

        val failClosedEgress = blocks.any {
            it is InstancePolicyBlock.ManagedLockViolation ||
                it is InstancePolicyBlock.ManagedCertificateMismatch ||
                it is InstancePolicyBlock.RegistryRecoveryFailed
        }

        // Narrow-only intersection: private instances and fail-closed managed/recovery states
        // never allow official domains or public fallbacks.
        val allowOfficialDomains = !isPrivate && !failClosedEgress && (policyDoc?.allowPublicEgress != false)
        fun narrow(base: Boolean, serverFlag: Boolean?, managedFlag: Boolean = true): Boolean =
            base && !failClosedEgress && (policyDoc?.allowPublicEgress != false) && (serverFlag != false) && managedFlag

        val allowOfficialRelay = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowOfficialRelay,
            managedFlag = managed?.allowOfficialRelay ?: true,
        )
        val allowSponsorRelays = allowOfficialRelay && YuyuBrand.SPONSOR_NODES
        val allowPublicStun = allowOfficialRelay
        val allowUpdateChecks = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowUpdateChecks,
            managedFlag = managed?.allowUpdateChecks ?: true,
        )
        val allowPublicMarketplace = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowPublicMarketplace,
            managedFlag = managed?.allowPublicMarketplace ?: true,
        )
        val allowPushGateway = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowPushGateway,
            managedFlag = managed?.allowPushGateway ?: true,
        )
        val allowExternalSiteIcons = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowExternalSiteIcons,
            managedFlag = managed?.allowExternalSiteIcons ?: true,
        )
        val allowExternalAvatars = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowExternalAvatars,
            managedFlag = managed?.allowExternalAvatars ?: true,
        )
        val allowShortPairingCodes = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowShortPairingCodes,
        )
        val allowProblemReportUpload = narrow(
            base = !isPrivate,
            serverFlag = policyDoc?.allowProblemReports,
        )
        val allowCloudSync = narrow(
            base = !isPrivate && YuyuBrand.CLOUD_SYNC,
            serverFlag = policyDoc?.allowCloudSync,
        )
        val allowOfficialWebLinks = !isPrivate && !failClosedEgress
        val allowPersonalOfficialInstance = managed?.lockToCompanyInstances != true &&
            managed?.lockedInstanceOrigin == null &&
            managed?.hasInvalidLockedCertificate != true

        val allowedRelayOrigins = policyDoc?.allowedRelayOrigins
            ?.filterNot { origin ->
                val host = InstanceOrigin.hostAndPort(origin)?.first
                isPrivate && host != null && InstanceEgressGuard.isOfficialOrPublicFallbackHost(host)
            }
            ?.toSet()

        return EffectiveInstancePolicy(
            isPrivateInstance = isPrivate,
            allowOfficialDomains = allowOfficialDomains,
            allowUpdateChecks = allowUpdateChecks,
            allowOfficialRelay = allowOfficialRelay,
            allowSponsorRelays = allowSponsorRelays,
            allowPublicStun = allowPublicStun,
            allowPublicMarketplace = allowPublicMarketplace,
            allowPushGateway = allowPushGateway,
            allowExternalSiteIcons = allowExternalSiteIcons,
            allowExternalAvatars = allowExternalAvatars,
            allowShortPairingCodes = allowShortPairingCodes,
            allowProblemReportUpload = allowProblemReportUpload,
            allowCloudSync = allowCloudSync,
            allowOfficialWebLinks = allowOfficialWebLinks,
            allowPersonalOfficialInstance = allowPersonalOfficialInstance,
            allowedRelayOrigins = allowedRelayOrigins,
            allowedModelHosts = policyDoc?.allowedModelHosts.orEmpty(),
            allowedCodeHosts = policyDoc?.allowedCodeHosts.orEmpty(),
            blocks = blocks,
        )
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
    ): EgressDecision {
        val uri = runCatching { URI(url.trim()) }.getOrNull()
            ?: return EgressDecision.Blocked(EgressBlockReason.INVALID_URL)
        val origin = InstanceOrigin.extractOrigin(uri, allowLoopbackHttp = true)
            ?: return EgressDecision.Blocked(EgressBlockReason.INVALID_URL)
        val host = InstanceOrigin.hostAndPort(origin)?.first
            ?: return EgressDecision.Blocked(EgressBlockReason.INVALID_URL)

        if (policy.blocks.any {
                it is InstancePolicyBlock.ManagedLockViolation ||
                    it is InstancePolicyBlock.ManagedCertificateMismatch ||
                    it is InstancePolicyBlock.RegistryRecoveryFailed
            }
        ) {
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
                if (policy.isPrivateInstance) {
                    if (isOfficialOrPublicFallbackHost(host)) {
                        return EgressDecision.Blocked(EgressBlockReason.OFFICIAL_DOMAIN_FORBIDDEN)
                    }
                    val allowList = policy.allowedRelayOrigins
                    if (allowList != null && origin !in allowList) {
                        return EgressDecision.Blocked(EgressBlockReason.RELAY_NOT_ALLOWED)
                    }
                    EgressDecision.Allowed
                } else {
                    val allowList = policy.allowedRelayOrigins
                    if (!policy.allowOfficialRelay && InstanceOrigin.isOfficialHost(host)) {
                        EgressDecision.Blocked(EgressBlockReason.POLICY_DISABLED)
                    } else if (allowList != null && origin !in allowList) {
                        EgressDecision.Blocked(EgressBlockReason.RELAY_NOT_ALLOWED)
                    } else {
                        EgressDecision.Allowed
                    }
                }
            }
        }
    }

    /** Wraps [delegate] so blocked requests fail immediately before touching the network. */
    fun wrapFetcher(
        delegate: AccountHttpFetcher,
        category: EgressCategory,
        instanceProvider: () -> ServerInstance,
        policyProvider: () -> EffectiveInstancePolicy,
    ): AccountHttpFetcher = AccountHttpFetcher { request ->
        val decision = check(
            url = request.url,
            category = category,
            instance = instanceProvider(),
            policy = policyProvider(),
        )
        if (decision is EgressDecision.Blocked) {
            throw InstanceEgressBlockedException(request.url, category, decision.reason)
        }
        delegate.fetch(request)
    }
}
