package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI
import java.util.Base64
import java.util.Locale

/** Numeric 3-part client version (`major.minor.patch`) for floor comparisons. */
@Serializable
data class ClientVersion(
    val major: Int,
    val minor: Int,
    val patch: Int,
) : Comparable<ClientVersion> {
    init {
        require(major >= 0 && minor >= 0 && patch >= 0) { "Version components must be non-negative" }
    }

    override fun compareTo(other: ClientVersion): Int {
        if (major != other.major) return major.compareTo(other.major)
        if (minor != other.minor) return minor.compareTo(other.minor)
        return patch.compareTo(other.patch)
    }

    override fun toString(): String = "$major.$minor.$patch"

    companion object {
        private val PATTERN = Regex("^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$")

        /** Parses a strict numeric `major.minor.patch` version, or returns null when malformed. */
        fun parse(raw: String?): ClientVersion? {
            val trimmed = raw?.trim() ?: return null
            val match = PATTERN.matchEntire(trimmed) ?: return null
            val major = match.groupValues[1].toIntOrNull() ?: return null
            val minor = match.groupValues[2].toIntOrNull() ?: return null
            val patch = match.groupValues[3].toIntOrNull() ?: return null
            return ClientVersion(major, minor, patch)
        }

        /** Returns true when [current] is numerically below [minimum], or when either fails parsing. */
        fun isBelow(current: String?, minimum: String?): Boolean {
            val cur = parse(current) ?: return true
            val min = parse(minimum) ?: return true
            return cur < min
        }
    }
}

/** Deployment mode reported by `GET /api/v1/instance`. */
@Serializable
enum class InstanceMode(val rawValue: String) {
    HOSTED("hosted"),
    SELF_HOSTED("self-hosted");

    companion object {
        fun fromRawValue(value: String?): InstanceMode? =
            entries.firstOrNull { it.rawValue == value }
    }
}

/** Network egress posture reported by `GET /api/v1/instance`. */
@Serializable
enum class InstanceEgress(val rawValue: String) {
    HOSTED("hosted"),
    INTERNAL("internal");

    companion object {
        fun fromRawValue(value: String?): InstanceEgress? =
            entries.firstOrNull { it.rawValue == value }
    }
}

/** Team content recovery policy reported by `GET /api/v1/instance`. */
@Serializable
enum class InstanceRecoveryPolicy(val rawValue: String) {
    MEMBERS_ONLY("members-only"),
    COMPANY_OPTIONAL("company-optional");

    companion object {
        fun fromRawValue(value: String?): InstanceRecoveryPolicy? =
            entries.firstOrNull { it.rawValue == value }
    }
}

/** Identity provider advertised by `GET /api/v1/instance`. */
@Serializable
data class InstanceIdentityProvider(
    val type: String,
    val issuer: String? = null,
    val start: String? = null,
)

/** Same-origin account endpoints advertised by `GET /api/v1/instance`. */
@Serializable
data class InstanceEndpoints(
    val account: String,
    val token: String = "/api/oauth/token",
    val revoke: String = "/api/oauth/revoke",
    val me: String = "/api/v1/me",
)

/** Validated discovery payload from `GET /api/v1/instance`. */
@Serializable
data class InstanceDiscovery(
    val schemaVersion: Int,
    val instanceId: String,
    val mode: InstanceMode,
    val name: String,
    val identityProviders: List<InstanceIdentityProvider>,
    val endpoints: InstanceEndpoints,
    val minimumClientVersion: String,
    val modules: List<String>,
    val egress: InstanceEgress,
    val recovery: InstanceRecoveryPolicy,
    val policy: InstancePolicyDocument? = null,
    /** Whether a company server renews sign-ins, for which the app brings a key to each. */
    val renewsSignIns: Boolean = false,
    /** The key this server signs the receipts of team records with, in base64. Null where it has no teams. */
    val receiptPk: String? = null,
    /** The keys it used before, which its older receipts still answer to. */
    val receiptVerifyKeys: List<String> = emptyList(),
) {
    /** Every key a receipt of this server may be signed with. */
    val receiptKeys: List<ByteArray>
        get() = (listOfNotNull(receiptPk) + receiptVerifyKeys).mapNotNull(::receiptKeyOf)

    val oidcProvider: InstanceIdentityProvider?
        get() = identityProviders.firstOrNull { it.type == "oidc" }

    val oidcIssuerHost: String?
        get() = oidcProvider?.issuer?.let { raw ->
            runCatching { URI(raw).host?.lowercase(Locale.ROOT)?.removeSuffix(".") }.getOrNull()
        }

    companion object {
        const val SUPPORTED_SCHEMA_VERSION: Int = 1
        private const val MAX_RECEIPT_KEYS: Int = 64
        private val INSTANCE_ID_REGEX = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$")

        /**
         * Validates and parses a discovery JSON document against [expectedOrigin].
         * Rejects unknown schema versions, cross-origin endpoints, malformed versions,
         * hosted `company-optional` recovery, or missing self-hosted OIDC metadata.
         */
        fun parse(json: JsonElement?, expectedOrigin: String): DiscoveryParseResult {
            val canonicalExpected = InstanceOrigin.canonicalize(expectedOrigin, allowLoopbackHttp = true)
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            val root = json as? JsonObject ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            val schemaVersion = root["schemaVersion"]?.primOrNull()
                ?.takeIf { !it.isString }?.intOrNull
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            if (schemaVersion != SUPPORTED_SCHEMA_VERSION) {
                return DiscoveryParseResult.Failure(DiscoveryError.UNSUPPORTED_SCHEMA)
            }

            val instanceId = root.str("instanceId")?.trim()
                ?.takeIf { INSTANCE_ID_REGEX.matches(it) }
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            val mode = InstanceMode.fromRawValue(root.str("mode"))
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            val name = sanitizeDisplayName(root.str("name"))
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            val egress = InstanceEgress.fromRawValue(root.str("egress"))
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            val recovery = InstanceRecoveryPolicy.fromRawValue(root.str("recovery"))
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            if (mode == InstanceMode.HOSTED && recovery == InstanceRecoveryPolicy.COMPANY_OPTIONAL) {
                return DiscoveryParseResult.Failure(DiscoveryError.UNSUPPORTED_RECOVERY)
            }

            val minimumClientVersion = root.str("minimumClientVersion")?.trim()
                ?.takeIf { ClientVersion.parse(it) != null }
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)

            val modulesArr = root["modules"] as? JsonArray
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            val modules = modulesArr.mapNotNull { elem ->
                elem.primOrNull()?.takeIf { it.isString }?.content?.trim()?.takeIf { it.isNotEmpty() }
            }
            if (modules.size != modulesArr.size || "account" !in modules) {
                return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            }

            val endpointsObj = root.obj("endpoints")
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            val advertisedAccount = endpointsObj.str("account")
                ?.let { InstanceOrigin.canonicalize(it, allowLoopbackHttp = true) }
                ?: return DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH)
            if (advertisedAccount != canonicalExpected) {
                return DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH)
            }
            val tokenPath = resolveSameOriginPath(endpointsObj.str("token"), canonicalExpected)
                ?: return DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH)
            val revokePath = resolveSameOriginPath(endpointsObj.str("revoke"), canonicalExpected)
                ?: return DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH)
            val mePath = resolveSameOriginPath(endpointsObj.str("me"), canonicalExpected)
                ?: return DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH)

            val providersArr = root["identityProviders"] as? JsonArray
                ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            val providers = ArrayList<InstanceIdentityProvider>(providersArr.size)
            for (item in providersArr) {
                val obj = item as? JsonObject ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
                val type = obj.str("type")?.trim()?.takeIf { it.isNotEmpty() }
                    ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
                val issuer = obj.str("issuer")?.trim()?.takeIf { it.isNotEmpty() }
                val startRaw = obj.str("start")?.trim()?.takeIf { it.isNotEmpty() }
                val startPath = if (startRaw != null) {
                    resolveSameOriginPath(startRaw, canonicalExpected)
                        ?: return DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH)
                } else {
                    null
                }
                if (type == "oidc") {
                    if (issuer == null || !isValidHttpsIssuer(issuer, allowLoopbackHttp = canonicalExpected.startsWith("http://"))) {
                        return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
                    }
                    if (startPath == null) {
                        return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
                    }
                }
                providers.add(InstanceIdentityProvider(type = type, issuer = issuer, start = startPath))
            }
            if (mode == InstanceMode.SELF_HOSTED && providers.none { it.type == "oidc" }) {
                return DiscoveryParseResult.Failure(DiscoveryError.MISSING_OIDC_PROVIDER)
            }

            val policyElem = root["policy"]
            val parsedPolicy = if (policyElem != null) {
                InstancePolicyDocument.fromJson(policyElem)
                    ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_POLICY)
            } else {
                null
            }

            val receiptElem = root["receiptPk"]
            val receiptPk = receiptElem?.let {
                receiptKeyText(it) ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
            }
            val olderReceiptsElem = root["receiptVerifyKeys"]
            val receiptVerifyKeys = if (olderReceiptsElem == null) {
                emptyList()
            } else {
                val older = olderReceiptsElem as? JsonArray
                if (older == null || older.size > MAX_RECEIPT_KEYS) {
                    return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
                }
                older.map {
                    receiptKeyText(it) ?: return DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE)
                }
            }

            return DiscoveryParseResult.Success(
                InstanceDiscovery(
                    schemaVersion = schemaVersion,
                    instanceId = instanceId,
                    mode = mode,
                    name = name,
                    identityProviders = providers,
                    endpoints = InstanceEndpoints(
                        account = advertisedAccount,
                        token = tokenPath,
                        revoke = revokePath,
                        me = mePath,
                    ),
                    minimumClientVersion = minimumClientVersion,
                    modules = modules,
                    egress = egress,
                    recovery = recovery,
                    policy = parsedPolicy,
                    renewsSignIns = mode == InstanceMode.SELF_HOSTED && root.obj("session")?.str("renewal") == "idp",
                    receiptPk = receiptPk,
                    receiptVerifyKeys = receiptVerifyKeys,
                ),
            )
        }

        private fun receiptKeyText(elem: JsonElement): String? =
            elem.primOrNull()?.takeIf { it.isString }?.content?.takeIf { receiptKeyOf(it) != null }

        /** The 32 bytes of a key written the one way base64 allows, when it can sign at all. */
        private fun receiptKeyOf(text: String): ByteArray? {
            val key = runCatching { Base64.getDecoder().decode(text) }.getOrNull() ?: return null
            if (Base64.getEncoder().encodeToString(key) != text) return null
            return key.takeIf(TeamSuite::validSigningKey)
        }

        /** Re-validates a persisted [InstanceDiscovery] loaded from disk against [expectedOrigin]. */
        fun isValidPersisted(discovery: InstanceDiscovery, expectedOrigin: String): Boolean {
            val canonicalExpected = InstanceOrigin.canonicalize(expectedOrigin, allowLoopbackHttp = true) ?: return false
            if (discovery.schemaVersion != SUPPORTED_SCHEMA_VERSION) return false
            if (!INSTANCE_ID_REGEX.matches(discovery.instanceId.trim())) return false
            if (sanitizeDisplayName(discovery.name) == null) return false
            if (discovery.mode == InstanceMode.HOSTED && discovery.recovery == InstanceRecoveryPolicy.COMPANY_OPTIONAL) {
                return false
            }
            if (ClientVersion.parse(discovery.minimumClientVersion) == null) return false
            if ("account" !in discovery.modules) return false
            if (InstanceOrigin.canonicalize(discovery.endpoints.account, allowLoopbackHttp = true) != canonicalExpected) {
                return false
            }
            if (resolveSameOriginPath(discovery.endpoints.token, canonicalExpected) == null ||
                resolveSameOriginPath(discovery.endpoints.revoke, canonicalExpected) == null ||
                resolveSameOriginPath(discovery.endpoints.me, canonicalExpected) == null
            ) {
                return false
            }
            val allowLoopback = canonicalExpected.startsWith("http://")
            var hasOidc = false
            for (provider in discovery.identityProviders) {
                if (provider.type.isBlank()) return false
                if (provider.start != null && resolveSameOriginPath(provider.start, canonicalExpected) == null) {
                    return false
                }
                if (provider.type == "oidc") {
                    val issuer = provider.issuer ?: return false
                    if (!isValidHttpsIssuer(issuer, allowLoopbackHttp = allowLoopback)) return false
                    if (provider.start == null) return false
                    hasOidc = true
                }
            }
            if (discovery.mode == InstanceMode.SELF_HOSTED && !hasOidc) return false
            val receiptKeys = listOfNotNull(discovery.receiptPk) + discovery.receiptVerifyKeys
            return receiptKeys.all { receiptKeyOf(it) != null }
        }

        internal fun sanitizeDisplayName(raw: String?): String? {
            val trimmed = raw?.trim() ?: return null
            if (trimmed.isEmpty()) return null
            val sb = StringBuilder(minOf(trimmed.length, 100))
            var i = 0
            while (i < trimmed.length) {
                val cp = trimmed.codePointAt(i)
                val count = Character.charCount(cp)
                i += count
                if (Character.getType(cp) == Character.CONTROL.toInt() ||
                    cp in 0x202A..0x202E ||
                    cp in 0x2066..0x2069
                ) {
                    continue
                }
                if (sb.length + count > 100) break
                sb.appendCodePoint(cp)
            }
            return sb.toString().trim().takeIf { it.isNotEmpty() }
        }

        private fun resolveSameOriginPath(raw: String?, expectedOrigin: String): String? {
            val value = raw?.trim() ?: return null
            if (value.isEmpty()) return null
            if (value.any { it.code < 0x20 || it.code == 0x7f || it == '\\' || it == '?' || it == '#' }) {
                return null
            }
            if (value.startsWith("//")) return null
            val path = if (value.startsWith("/")) {
                value
            } else {
                val uri = runCatching { URI(value) }.getOrNull() ?: return null
                if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
                val origin = InstanceOrigin.extractOrigin(uri, allowLoopbackHttp = expectedOrigin.startsWith("http://"))
                    ?: return null
                if (origin != expectedOrigin) return null
                uri.rawPath?.takeIf { it.startsWith("/") } ?: return null
            }
            if (path.contains("//") || path.split('/').any { it == ".." || it == "." }) return null
            return path
        }

        private fun isValidHttpsIssuer(issuer: String, allowLoopbackHttp: Boolean): Boolean {
            val uri = runCatching { URI(issuer) }.getOrNull() ?: return false
            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
            if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return false
            val host = uri.host?.lowercase(Locale.ROOT)?.removeSuffix(".")?.takeIf { it.isNotEmpty() } ?: return false
            if (scheme == "https") return true
            return allowLoopbackHttp && scheme == "http" && OwnRelay.isLoopback(host)
        }
    }
}

/** Structured parse failures for `GET /api/v1/instance`. */
enum class DiscoveryError {
    INVALID_RESPONSE,
    UNSUPPORTED_SCHEMA,
    ORIGIN_MISMATCH,
    MISSING_OIDC_PROVIDER,
    UNSUPPORTED_RECOVERY,
    INVALID_POLICY,
}

sealed class DiscoveryParseResult {
    data class Success(val discovery: InstanceDiscovery) : DiscoveryParseResult()
    data class Failure(val error: DiscoveryError) : DiscoveryParseResult()
}

/** Canonicalization and validation utilities for server instance origins. */
object InstanceOrigin {
    private val OFFICIAL_HOSTS: Set<String> =
        YuyuBrand.SERVICE_DOMAINS.map { it.lowercase(Locale.ROOT) }.toSet()

    /**
     * Normalizes user-typed server input (adding `https://` when scheme is omitted) and validates
     * it as a canonical company server origin. Rejects non-HTTPS non-loopback inputs, credentials,
     * paths, queries, fragments, and official hosted domains.
     */
    fun normalizeCompanyInput(raw: String, allowLoopbackHttp: Boolean = false): CompanyOriginResult {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return CompanyOriginResult.Invalid(OriginProblem.EMPTY)
        if (trimmed.any { it.isWhitespace() || it.code < 0x20 || it.code == 0x7f }) {
            return CompanyOriginResult.Invalid(OriginProblem.MALFORMED)
        }
        val withScheme = if ("://" in trimmed) trimmed else "https://$trimmed"
        val uri = runCatching { URI(withScheme) }.getOrNull()
            ?: return CompanyOriginResult.Invalid(OriginProblem.MALFORMED)
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
            ?: return CompanyOriginResult.Invalid(OriginProblem.MALFORMED)
        if (scheme != "https" && scheme != "http") {
            return CompanyOriginResult.Invalid(OriginProblem.HTTPS_REQUIRED)
        }
        if (uri.rawUserInfo != null) {
            return CompanyOriginResult.Invalid(OriginProblem.CREDENTIALS_FORBIDDEN)
        }
        if (uri.rawQuery != null || uri.rawFragment != null) {
            return CompanyOriginResult.Invalid(OriginProblem.PATH_OR_QUERY_FORBIDDEN)
        }
        val path = uri.rawPath.orEmpty()
        if (path.isNotEmpty() && path != "/") {
            return CompanyOriginResult.Invalid(OriginProblem.PATH_OR_QUERY_FORBIDDEN)
        }
        val rawHost = uri.host?.takeIf { it.isNotEmpty() }
            ?: return CompanyOriginResult.Invalid(OriginProblem.MALFORMED)
        val host = canonicalHost(rawHost)
            ?: return CompanyOriginResult.Invalid(OriginProblem.MALFORMED)
        if (scheme == "http" && (!allowLoopbackHttp || !OwnRelay.isLoopback(host))) {
            return CompanyOriginResult.Invalid(OriginProblem.HTTPS_REQUIRED)
        }
        if (isOfficialHost(host)) {
            return CompanyOriginResult.Invalid(OriginProblem.OFFICIAL_DOMAIN)
        }
        val port = uri.port
        if (port == 0 || port > 65535) {
            return CompanyOriginResult.Invalid(OriginProblem.MALFORMED)
        }
        val origin = buildCanonicalOrigin(scheme, host, port)
        return CompanyOriginResult.Valid(origin = origin, host = host, port = effectivePort(scheme, port))
    }

    /**
     * Extracts ONLY a canonical company server origin from an external deep link (such as
     * `yuyu://server?origin=https://...&sha256=...`), intentionally discarding any embedded
     * certificate fingerprint so out-of-band fingerprint verification cannot be pre-filled or bypassed.
     */
    fun stripDeepLinkToOriginOnly(rawDeepLink: String): String? {
        val trimmed = rawDeepLink.trim()
        if (trimmed.isEmpty()) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val rawQuery = uri.rawQuery ?: return null
        val originParam = rawQuery.split('&')
            .asSequence()
            .mapNotNull { pair ->
                val idx = pair.indexOf('=')
                if (idx <= 0) return@mapNotNull null
                val k = pair.substring(0, idx)
                if (k != "origin" && k != "server") return@mapNotNull null
                runCatching { java.net.URLDecoder.decode(pair.substring(idx + 1), "UTF-8") }.getOrNull()
            }
            .firstOrNull()
            ?: return null
        return when (val normalized = normalizeCompanyInput(originParam)) {
            is CompanyOriginResult.Valid -> normalized.origin
            is CompanyOriginResult.Invalid -> null
        }
    }

    /** Canonicalizes an explicit HTTP(S) origin string without adding a scheme. */
    fun canonicalize(raw: String?, allowLoopbackHttp: Boolean = false): String? {
        val trimmed = raw?.trim() ?: return null
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() || it.code < 0x20 || it.code == 0x7f }) {
            return null
        }
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
        val path = uri.rawPath.orEmpty()
        if (path.isNotEmpty() && path != "/") return null
        return extractOrigin(uri, allowLoopbackHttp = allowLoopbackHttp)
    }

    /** Extracts canonical `scheme://host[:port]` from a parsed [URI], or returns null when invalid. */
    fun extractOrigin(uri: URI, allowLoopbackHttp: Boolean = false): String? {
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
        if (scheme != "https" && scheme != "http") return null
        if (uri.rawUserInfo != null) return null
        val rawHost = uri.host?.takeIf { it.isNotEmpty() } ?: return null
        val host = canonicalHost(rawHost) ?: return null
        if (scheme == "http" && (!allowLoopbackHttp || !OwnRelay.isLoopback(host))) return null
        val port = uri.port
        if (port == 0 || port > 65535) return null
        return buildCanonicalOrigin(scheme, host, port)
    }

    /** Parses the canonical host and effective TCP port from a canonical origin string. */
    fun hostAndPort(origin: String): Pair<String, Int>? {
        val uri = runCatching { URI(origin) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
        val host = uri.host?.let(::canonicalHost) ?: return null
        return host to effectivePort(scheme, uri.port)
    }

    /** Formats host[:non-default-port] for display and certificate host binding. */
    fun hostAuthority(origin: String): String? {
        val (host, port) = hostAndPort(origin) ?: return null
        val scheme = runCatching { URI(origin).scheme?.lowercase(Locale.ROOT) }.getOrNull() ?: "https"
        val defaultPort = if (scheme == "http") 80 else 443
        val formattedHost = if (':' in host && !host.startsWith('[')) "[$host]" else host
        return if (port == defaultPort) formattedHost else "$formattedHost:$port"
    }

    /** True when [host] belongs to Yuyu Code or Kettu official hosted services. */
    fun isOfficialHost(host: String): Boolean {
        val normalized = host.lowercase(Locale.ROOT).trim('[', ']').removeSuffix(".")
        return OFFICIAL_HOSTS.any { normalized == it || normalized.endsWith(".$it") }
    }

    private fun canonicalHost(rawHost: String): String? {
        val trimmed = rawHost.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            val inner = trimmed.substring(1, trimmed.length - 1)
            val addr = runCatching { InetAddress.getByName(inner) as? Inet6Address }.getOrNull() ?: return null
            return addr.hostAddress.lowercase(Locale.ROOT)
        }
        val lower = trimmed.lowercase(Locale.ROOT).removeSuffix(".")
        if (lower.isEmpty() || lower.any { it.isWhitespace() || it == '/' || it == '@' || it == '\\' }) {
            return null
        }
        if (':' in lower) {
            val addr = runCatching { InetAddress.getByName(lower) as? Inet6Address }.getOrNull() ?: return null
            return addr.hostAddress.lowercase(Locale.ROOT)
        }
        return lower
    }

    private fun effectivePort(scheme: String, port: Int): Int = when {
        port > 0 -> port
        scheme == "http" -> 80
        else -> 443
    }

    private fun buildCanonicalOrigin(scheme: String, host: String, port: Int): String {
        val defaultPort = if (scheme == "http") 80 else 443
        val effective = effectivePort(scheme, port)
        val formattedHost = if (':' in host && !host.startsWith('[')) "[$host]" else host
        return if (effective == defaultPort) {
            "$scheme://$formattedHost"
        } else {
            "$scheme://$formattedHost:$effective"
        }
    }
}

enum class OriginProblem {
    EMPTY,
    MALFORMED,
    HTTPS_REQUIRED,
    CREDENTIALS_FORBIDDEN,
    PATH_OR_QUERY_FORBIDDEN,
    OFFICIAL_DOMAIN,
}

sealed class CompanyOriginResult {
    data class Valid(val origin: String, val host: String, val port: Int) : CompanyOriginResult()
    data class Invalid(val problem: OriginProblem) : CompanyOriginResult()
}

/** A configured server instance (either the built-in official hosted service or a company server). */
@Serializable
data class ServerInstance(
    val key: String,
    val instanceId: String,
    val origin: String,
    val mode: InstanceMode,
    val name: String,
    val discovery: InstanceDiscovery? = null,
    val certificateTrust: CertificateTrustRecord? = null,
    val addedAtMs: Long = 0L,
    val lastVerifiedAtMs: Long = 0L,
    val lastPolicyVersion: Long = 0L,
) {
    val isOfficial: Boolean
        get() = key == OFFICIAL_KEY && mode == InstanceMode.HOSTED

    val isSelfHosted: Boolean
        get() = mode == InstanceMode.SELF_HOSTED

    val isRecoveryBlocked: Boolean
        get() = key == RECOVERY_BLOCKED_KEY

    val isInternalOnly: Boolean
        get() = isSelfHosted || isRecoveryBlocked || discovery?.egress == InstanceEgress.INTERNAL

    val recoveryPolicy: InstanceRecoveryPolicy
        get() = discovery?.recovery ?: InstanceRecoveryPolicy.MEMBERS_ONLY

    val minimumClientVersion: String
        get() = discovery?.minimumClientVersion ?: "0.0.0"

    val endpoints: InstanceEndpoints
        get() = discovery?.endpoints ?: InstanceEndpoints(account = origin)

    val hostLabel: String
        get() = InstanceOrigin.hostAuthority(origin) ?: origin

    companion object {
        const val OFFICIAL_KEY: String = "official"
        const val OFFICIAL_INSTANCE_ID: String = "official-hosted"
        const val RECOVERY_BLOCKED_KEY: String = "recovery_blocked"
        private val COMPANY_KEY_REGEX = Regex("^inst_[0-9a-f]{16}$")

        /** Built-in official hosted server instance. */
        fun official(): ServerInstance = ServerInstance(
            key = OFFICIAL_KEY,
            instanceId = OFFICIAL_INSTANCE_ID,
            origin = YuyuBrand.SITE,
            mode = InstanceMode.HOSTED,
            name = YuyuBrand.NAME,
            discovery = null,
            certificateTrust = null,
        )

        /**
         * Fail-closed placeholder instance used when the persisted server registry cannot be
         * recovered cleanly, preventing silent fallback to public internet endpoints.
         */
        fun recoveryBlocked(): ServerInstance = ServerInstance(
            key = RECOVERY_BLOCKED_KEY,
            instanceId = RECOVERY_BLOCKED_KEY,
            origin = "https://recovery.invalid",
            mode = InstanceMode.SELF_HOSTED,
            name = "Company server",
            discovery = null,
            certificateTrust = null,
        )

        /** Derives a filesystem-safe, collision-resistant storage key for a company server. */
        fun deriveCompanyKey(origin: String, instanceId: String): String {
            val digest = CryptoPrimitives.sha256("$origin\u0000$instanceId".toByteArray(Charsets.UTF_8))
            return "inst_" + HexCodec.encode(digest.copyOfRange(0, 8))
        }

        /** True when [key] is either the built-in official key or a valid derived company key. */
        fun isValidStorageKey(key: String): Boolean =
            key == OFFICIAL_KEY || COMPANY_KEY_REGEX.matches(key)
    }
}

/** Persisted state of all configured server instances and the currently active selection. */
@Serializable
data class InstanceRegistryState(
    val activeKey: String = ServerInstance.OFFICIAL_KEY,
    val instances: List<ServerInstance> = listOf(ServerInstance.official()),
    val recoveryBlocked: Boolean = false,
    /** Servers the user removed that may still have something left on this device. */
    val removedKeys: List<String> = emptyList(),
) {
    val activeInstance: ServerInstance
        get() = if (recoveryBlocked) {
            ServerInstance.recoveryBlocked()
        } else {
            instances.firstOrNull { it.key == activeKey }
                ?: instances.firstOrNull()
                ?: ServerInstance.official()
        }

    val companyInstances: List<ServerInstance>
        get() = instances.filterNot { it.isOfficial }
}
