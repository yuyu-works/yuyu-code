package com.anzhiyu.yuyucode.kit.account

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.instance.InstanceCertificateChangedException
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayGroup
import com.anzhiyu.yuyucode.kit.remote.RelayRegions
import java.net.URI
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 本应用当前登录的 Kettu 账号状态（登录是可选的，未登录时仍可纯直连主机）。
 */
sealed class AccountStatus {
    /**
     * 未登录状态。
     * - [reason]：非用户主动退出时服务端结束登录态的原因；
     * - [failure]：最近一次登录流程未能完成的原因。
     */
    data class SignedOut(
        val reason: SignedOutReason? = null,
        val failure: SignInFailure? = null,
    ) : AccountStatus()

    /** 已打开网页授权页，等待回调返回授权码。 */
    data object SigningIn : AccountStatus()

    /** 已登录并持有账号档案信息。 */
    data class SignedIn(val account: SignedInAccount) : AccountStatus()

    /** 已登录时返回账号对象，否则返回 null。 */
    val accountOrNull: SignedInAccount?
        get() = (this as? SignedIn)?.account

    companion object {
        /** 无错误与原因的普通未登录状态。 */
        val PlainSignedOut: AccountStatus = SignedOut(reason = null, failure = null)
    }
}

/** 服务端最近返回的已登录账号完整信息。 */
@Serializable
data class SignedInAccount(
    val profile: AccountProfile,
    /** 订阅状态（无订阅时通常为 `"none"`）。 */
    val subscription: String,
    val plan: AccountPlan? = null,
    val usage: AccountUsage? = null,
    /** Relay node groups entitled for this account (`official` and/or `community`); null defaults to `[COMMUNITY]`. */
    val relayGroups: List<RelayGroup>? = null,
    /** Owning server installation ID for self-hosted instances; null for hosted accounts. */
    val instanceId: String? = null,
    /** Whether the account is an instance administrator on a self-hosted installation. */
    val instanceAdmin: Boolean = false,
    /** Access-token expiry timestamp for refreshless self-hosted sessions. */
    val accessExpiresAtMs: Long? = null,
) {
    /** Effective relay groups entitled for this account (defaults to community-only when omitted). */
    val effectiveRelayGroups: List<RelayGroup>
        get() = relayGroups?.takeIf { it.isNotEmpty() } ?: listOf(RelayGroup.COMMUNITY)

    /** True when this account is entitled to use paid Official Relay nodes (Pro tier). */
    val hasOfficialRelayEntitlement: Boolean
        get() = RelayGroup.OFFICIAL in effectiveRelayGroups
}

/** 账号基本资料。 */
@Serializable
data class AccountProfile(
    val id: String,
    val email: String,
    /** 昵称，清空后为 null，此时以邮箱作为展示名。 */
    val name: String? = null,
    /** 拼接站点源地址后的绝对头像 URL，无头像时为 null。 */
    val avatarUrl: String? = null,
) {
    /** 优先展示昵称，否则回退为邮箱，自管无邮箱时回退为账号标识。 */
    val displayName: String
        get() = name ?: email.ifBlank { id }
}

/** 账号所属套餐与配额上限。 */
@Serializable
data class AccountPlan(
    val id: String,
    val name: String,
    /** Null when an active quota grant lifts the device limit. */
    val maxDevices: Int?,
    val storageBytes: Long,
    /** Why the account has a paid plan, `node` for a relay node it shares or `manual`; shown only. */
    val source: String? = null,
    /** When the plan ends, where an end is set. */
    val untilMs: Long? = null,
)

/** 账号当前套餐已使用量。 */
@Serializable
data class AccountUsage(
    val devices: Int,
    val storageBytes: Long,
)

/** 非本机主动登出时，登录态失效的原因分类。 */
enum class SignedOutReason(val rawValue: String) {
    /** 在账号网页端手动下线了本设备。 */
    ACCOUNT_PAGE("account-page"),

    /** 管理员结束了本设备登录态。 */
    ADMIN("admin"),

    /** 账号已被停用。 */
    DISABLED("disabled"),

    /** 刷新令牌被重复使用，服务端为保护安全吊销了整个令牌家族。 */
    REUSED("reused"),

    /** 登录已过期。 */
    EXPIRED("expired"),

    /** 服务端不再认识该登录态（如账号已注销）。 */
    INVALID("invalid"),

    /** The company lets this account use its server no more (`group_not_allowed`). */
    NO_ACCESS("no-access");

    companion object {
        fun fromServiceReason(serviceReason: String?): SignedOutReason = when (serviceReason) {
            "signed_out_from_account_page" -> ACCOUNT_PAGE
            "signed_out_by_admin" -> ADMIN
            "account_disabled" -> DISABLED
            "refresh_token_reused", "authorization_code_reused" -> REUSED
            "expired" -> EXPIRED
            else -> INVALID
        }
    }
}

/** Why a company sign-in that is still good gives no access for now. */
sealed interface RenewalTrouble {
    /** The company server does not answer. */
    data object Unreachable : RenewalTrouble

    data object ServerError : RenewalTrouble

    /** The company server cannot reach the company's own sign-in service. */
    data object Unconfirmed : RenewalTrouble

    /** The company server serves only newer versions of the app; [minimum] is the oldest, where it says so. */
    data class UpdateRequired(val minimum: String?) : RenewalTrouble
}

/** What there is to say of a company sign-in that is renewed. Nothing at all, most of the time. */
data class SignInRenewal(
    /** Set only while it keeps the user from something: access that still lasts hides it. */
    val trouble: RenewalTrouble? = null,
    /** When the browser is needed again whatever happens, once that is less than an hour away. */
    val endsSoonAtMs: Long? = null,
)

/** 登录流程失败原因分类。 */
enum class SignInFailure(val rawValue: String) {
    /** 无法连通账号服务。 */
    NETWORK("network"),

    /** 账号服务返回业务错误或不可识别响应。 */
    SERVICE("service"),

    /** 账号已停用。 */
    DISABLED("disabled"),

    /** 已登录设备数达到套餐上限，需在网页端下线旧设备。 */
    DEVICE_LIMIT("device-limit"),

    /** 本地无法打开网页授权流程。 */
    LOCAL("local"),

    /** Client version is below the instance's minimumClientVersion (HTTP 426). */
    UPGRADE_REQUIRED("upgrade-required"),

    /** Server TLS certificate changed unexpectedly during sign-in. */
    CERTIFICATE_CHANGED("certificate-changed"),

    /** Blocked by active instance policy or egress guard. */
    POLICY_BLOCKED("policy-blocked"),

    /** Company account is not in an allowed sign-in group (`group_not_allowed`). */
    NOT_ALLOWED("not-allowed"),

    /** The company's own sign-in service did not vouch for the user (`provider_failed`). */
    PROVIDER_FAILED("provider-failed"),

    /** Something is wrong at the company server, so no sign-in was begun there. */
    SERVER_ERROR("server-error"),

    /** The answer did not come from the server the sign-in began at. */
    WRONG_SERVER("wrong-server");

    companion object {
        fun fromError(error: Throwable): SignInFailure = when (error) {
            is InstanceEgressBlockedException -> POLICY_BLOCKED
            is InstanceCertificateChangedException -> CERTIFICATE_CHANGED
            is AccountNetworkException -> {
                if (InstanceDiscoveryClient.findCertificateChangedCause(error) != null) {
                    CERTIFICATE_CHANGED
                } else {
                    NETWORK
                }
            }
            is AccountServiceException -> when {
                error.status == 426 || error.code == "client_upgrade_required" -> UPGRADE_REQUIRED
                error.code == "device_limit" -> DEVICE_LIMIT
                error.code == "group_not_allowed" -> NOT_ALLOWED
                error.code == "provider_failed" -> PROVIDER_FAILED
                error.code == "account_disabled" || error.reason == "account_disabled" -> DISABLED
                else -> SERVICE
            }
            else -> LOCAL
        }
    }
}

/** `GET /api/v1/me` 解析结果。 */
data class AccountReading(
    val account: SignedInAccount,
    /**
     * True when the response explicitly provided `avatarUrl` and either cleared it (`null` / blank)
     * or resolved it to a valid HTTP(S) URL. False when `avatarUrl` was omitted or contained an
     * unparseable/non-HTTP string so profile refresh does not clobber a previously stored avatar.
     */
    val avatarUrlAuthoritative: Boolean = true,
    /** True when the response explicitly included `name` (`null`, empty, or string). */
    val nameAuthoritative: Boolean = true,
) {
    companion object {
        /**
         * Parses `GET /api/v1/me`.
         * In hosted mode, requires `account.id`, `account.email`, and `subscription.status`.
         * In self-hosted mode, requires `instanceId` matching [expectedInstanceId] and `account.id`,
         * reads `account.instanceAdmin`, and treats email/subscription as optional without ever
         * exposing undisclosed `.invalid` placeholders.
         */
        fun fromJson(
            json: JsonElement?,
            baseUrl: String,
            expectedInstanceId: String? = null,
            selfHosted: Boolean = false,
        ): AccountReading? {
            val accountObj = json.obj("account") ?: return null
            val id = accountObj.str("id")?.takeIf { it.isNotEmpty() } ?: return null

            if (selfHosted) {
                val reportedInstanceId = json.str("instanceId")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
                if (expectedInstanceId != null && reportedInstanceId != expectedInstanceId) return null
                val rawEmail = accountObj.str("email")?.trim()?.takeIf {
                    it.isNotEmpty() && !it.endsWith(".invalid", ignoreCase = true)
                }.orEmpty()
                val hasNameField = "name" in accountObj
                val hasAvatarField = "avatarUrl" in accountObj
                val nameElem = accountObj["name"]
                val avatarElem = accountObj["avatarUrl"]
                val nameValid = nameElem == null || nameElem is JsonNull || (nameElem.primOrNull()?.isString == true)
                val avatarValid = avatarElem == null || avatarElem is JsonNull || (avatarElem.primOrNull()?.isString == true)
                if (!nameValid || !avatarValid) return null
                val name = sanitizeSelfHostedDisplayName(accountObj.str("name"))
                val avatarRaw = accountObj.str("avatarUrl")?.trim()?.takeIf { it.isNotEmpty() }
                val avatarUrl = avatarRaw?.let { resolveSameOriginUrl(baseUrl, it) }
                val avatarUrlAuthoritative = hasAvatarField && (avatarRaw == null || avatarUrl != null)
                val instanceAdmin = accountObj.bool("instanceAdmin") == true
                return AccountReading(
                    account = SignedInAccount(
                        profile = AccountProfile(id = id, email = rawEmail, name = name, avatarUrl = avatarUrl),
                        subscription = "none",
                        plan = null,
                        usage = null,
                        relayGroups = null,
                        instanceId = reportedInstanceId,
                        instanceAdmin = instanceAdmin,
                    ),
                    avatarUrlAuthoritative = avatarUrlAuthoritative,
                    nameAuthoritative = hasNameField,
                )
            }

            val email = accountObj.str("email")?.takeIf { it.isNotEmpty() } ?: return null
            val subscription = json.obj("subscription")?.str("status")?.takeIf { it.isNotEmpty() } ?: return null

            val hasNameField = "name" in accountObj
            val hasAvatarField = "avatarUrl" in accountObj
            val nameElem = accountObj["name"]
            val avatarElem = accountObj["avatarUrl"]
            val nameValid = nameElem == null || nameElem is JsonNull || (nameElem.primOrNull()?.isString == true)
            val avatarValid = avatarElem == null || avatarElem is JsonNull || (avatarElem.primOrNull()?.isString == true)
            if (!nameValid || !avatarValid) return null

            val name = accountObj.str("name")?.takeIf { it.isNotEmpty() }
            val avatarRaw = accountObj.str("avatarUrl")?.trim()?.takeIf { it.isNotEmpty() }
            val avatarUrl = avatarRaw?.let { resolveUrl(baseUrl, it) }
            val avatarUrlAuthoritative = hasAvatarField && (avatarRaw == null || avatarUrl != null)
            val relayGroups = parseRelayGroups(json)

            return AccountReading(
                account = SignedInAccount(
                    profile = AccountProfile(id = id, email = email, name = name, avatarUrl = avatarUrl),
                    subscription = subscription,
                    plan = parsePlan(json.obj("plan")),
                    usage = parseUsage(json.obj("usage")),
                    relayGroups = relayGroups,
                ),
                avatarUrlAuthoritative = avatarUrlAuthoritative,
                nameAuthoritative = hasNameField,
            )
        }

        private fun sanitizeSelfHostedDisplayName(raw: String?): String? {
            val trimmed = raw?.trim() ?: return null
            if (trimmed.isEmpty() || '@' in trimmed) return null
            val sb = StringBuilder(minOf(trimmed.length, 100))
            var i = 0
            while (i < trimmed.length) {
                val cp = trimmed.codePointAt(i)
                val count = Character.charCount(cp)
                i += count
                val type = Character.getType(cp)
                if (type == Character.CONTROL.toInt() ||
                    type == Character.FORMAT.toInt() ||
                    type == Character.LINE_SEPARATOR.toInt() ||
                    type == Character.PARAGRAPH_SEPARATOR.toInt()
                ) {
                    continue
                }
                if (sb.length + count > 100) break
                sb.appendCodePoint(cp)
            }
            return sb.toString().trim().takeIf { it.isNotEmpty() && '@' !in it }
        }

        private fun resolveSameOriginUrl(baseUrl: String, relative: String): String? {
            val resolved = resolveUrl(baseUrl, relative) ?: return null
            val baseOrigin = runCatching {
                val u = URI(baseUrl)
                val p = if (u.port > 0) u.port else if (u.scheme.equals("http", true)) 80 else 443
                "${u.scheme?.lowercase()}://${u.host?.lowercase()}:$p"
            }.getOrNull() ?: return null
            val targetOrigin = runCatching {
                val u = URI(resolved)
                val p = if (u.port > 0) u.port else if (u.scheme.equals("http", true)) 80 else 443
                "${u.scheme?.lowercase()}://${u.host?.lowercase()}:$p"
            }.getOrNull() ?: return null
            return if (baseOrigin == targetOrigin) resolved else null
        }

        internal fun parseRelayGroups(json: JsonElement?): List<RelayGroup>? {
            val obj = json as? JsonObject ?: return null
            val raw = obj["relayGroups"]
                ?: obj["relay_groups"]
                ?: obj.obj("account")?.get("relayGroups")
                ?: obj.obj("account")?.get("relay_groups")
                ?: obj.obj("subscription")?.get("relayGroups")
                ?: obj.obj("subscription")?.get("relay_groups")
            return Relay.parseRelayGroups(raw)?.takeIf { it.isNotEmpty() }
        }

        private fun resolveUrl(baseUrl: String, relative: String): String? = try {
            val resolved = URI(baseUrl.trimEnd('/') + "/").resolve(relative)
            val scheme = resolved.scheme?.lowercase()
            if ((scheme == "https" || scheme == "http") && !resolved.host.isNullOrEmpty() && resolved.rawUserInfo == null) {
                resolved.toString()
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }

        private fun nonNegativeCount(elem: JsonElement?): Long? {
            val prim = elem.primOrNull() ?: return null
            if (prim.isString) return null
            val value = prim.longOrNull ?: return null
            return if (value >= 0L) value else null
        }

        private fun parsePlan(obj: JsonObject?): AccountPlan? {
            if (obj == null) return null
            val id = obj.str("id")?.takeIf { it.isNotEmpty() } ?: return null
            val name = obj.str("name")?.takeIf { it.isNotEmpty() } ?: return null
            val rawDevices = obj["maxDevices"] ?: return null
            val devices: Int? = if (rawDevices is JsonNull) {
                null
            } else {
                nonNegativeCount(rawDevices)?.toInt() ?: return null
            }
            val storage = nonNegativeCount(obj["storageBytes"]) ?: return null
            return AccountPlan(
                id = id,
                name = name,
                maxDevices = devices,
                storageBytes = storage,
                source = obj.str("source")?.takeIf { it == "node" || it == "manual" },
                untilMs = obj.str("until")?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() },
            )
        }

        private fun parseUsage(obj: JsonObject?): AccountUsage? {
            if (obj == null) return null
            val devices = nonNegativeCount(obj["devices"]) ?: return null
            val storage = nonNegativeCount(obj["storageBytes"]) ?: return null
            return AccountUsage(devices = devices.toInt(), storageBytes = storage)
        }
    }
}

/** 账号下已登录的一台客户端设备（来自 `GET /api/v1/me/clients`）。 */
data class AccountClient(
    val id: String,
    val kind: Kind?,
    val name: String,
    val os: String,
    val version: String?,
    val lastUsedAtMs: Long?,
    val current: Boolean,
    val arch: String? = null,
) {
    enum class Kind(val rawValue: String) {
        DESKTOP("desktop"),
        DAEMON("daemon"),
        IOS("ios"),
        ANDROID("android"),
        HARMONYOS("harmonyos"),
        WEB("web");

        companion object {
            fun fromRawValue(value: String?): Kind? =
                entries.firstOrNull { it.rawValue == value }
        }
    }

    /** 是否为可配对的电脑端主机（桌面客户端或守护进程）。 */
    val isComputer: Boolean
        get() = kind == Kind.DESKTOP || kind == Kind.DAEMON

    companion object {
        fun fromJson(json: JsonElement?): AccountClient? {
            val id = json.str("id")?.takeIf { it.isNotEmpty() } ?: return null
            val name = json.str("name") ?: return null
            return AccountClient(
                id = id,
                kind = Kind.fromRawValue(json.str("kind")),
                name = name,
                os = json.str("os") ?: "",
                version = json.str("version")?.takeIf { it.isNotEmpty() },
                lastUsedAtMs = json.str("lastUsedAt")?.let { parseIso8601Ms(it) },
                current = json.bool("current") == true,
                arch = json.str("arch")?.takeIf { it.isNotEmpty() },
            )
        }

        private fun parseIso8601Ms(text: String): Long? = try {
            Instant.parse(text).toEpochMilli()
        } catch (_: Exception) {
            null
        }
    }
}

/** OAuth 2.0 PKCE 校验码对（RFC 7636 S256：43 字符随机 verifier 与 SHA-256 base64url challenge）。 */
data class PKCE(
    val verifier: String,
    val challenge: String,
) {
    companion object {
        /** 随机生成新的 PKCE 校验码对。 */
        fun generate(): PKCE = fromVerifier(randomToken(32))

        /** 根据指定 verifier 派生 S256 challenge。 */
        fun fromVerifier(verifier: String): PKCE {
            val challenge = Base64Url.encode(CryptoPrimitives.sha256(verifier.toByteArray(Charsets.UTF_8)))
            return PKCE(verifier = verifier, challenge = challenge)
        }
    }
}

/** 生成指定随机字节数的无填充 base64url 令牌（用于 state、PKCE verifier 等）。 */
fun randomToken(bytes: Int): String = Base64Url.encode(CryptoPrimitives.randomBytes(bytes))

/** expiresAt schedules renewal. Only the ordinary relay may use a later explicit deadline. */
@Serializable
data class RelayToken(
    val token: String,
    val expiresAtMs: Long,
    /** Relay node groups entitled by this token (`official` and/or `community`); null defaults to `[COMMUNITY]`. */
    val relayGroups: List<RelayGroup>? = null,
    /** The tokens one listed node alone takes each, by region id; [token] never goes to a node. */
    val nodeTokens: Map<String, NodeToken> = emptyMap(),
    val validUntilMs: Long? = null,
    /** Account response time for ordinary extended credentials. Legacy and desktop use wall time. */
    val serverTimeMs: Long? = null,
    /** A nonempty reply that failed validation must never recover omitted nodes. */
    @kotlinx.serialization.Transient internal val emptyNodeTable: Boolean = nodeTokens.isEmpty(),
) {
    val deadlineMs: Long get() = validUntilMs ?: expiresAtMs
    override fun toString(): String = "RelayToken(expiresAtMs=$expiresAtMs, nodes=${nodeTokens.size})"

    @Serializable
    data class NodeToken(val token: String, val expiresAtMs: Long, val validUntilMs: Long? = null) {
        val deadlineMs: Long get() = validUntilMs ?: expiresAtMs
        override fun toString(): String = "NodeToken(expiresAtMs=$expiresAtMs)"
    }

    companion object {
        internal const val MAX_LIFETIME_MS = 24 * 60 * 60_000L

        internal fun validUntil(json: JsonElement, expires: Long, now: Long): Long? =
            (json as? JsonObject)?.get("validUntil")?.primOrNull()?.takeUnless { it.isString }
                ?.longOrNull?.takeIf { it >= expires && it <= now + MAX_LIFETIME_MS }

        /** The node tokens of an answer; one that is not its node's own is left out. */
        fun parseNodeTokens(json: JsonElement?, now: Long? = System.currentTimeMillis()): Map<String, NodeToken> {
            val entries = json as? JsonObject ?: return emptyMap()
            val kept = LinkedHashMap<String, NodeToken>()
            for ((id, entry) in entries) {
                if (kept.size >= RelayRegions.MAX_LISTED) break
                val token = entry.str("token") ?: continue
                val expiresAt = (entry as? JsonObject)?.get("expiresAt")?.primOrNull()
                    ?.takeIf { !it.isString }?.longOrNull ?: continue
                if (!RelayRegions.isRegionId(id) || token.length > Relay.MAX_ACCESS_TOKEN ||
                    Relay.nodeOfToken(token, ordinary = now != null) != id
                ) continue
                if (id == "main" || expiresAt < 0) continue
                kept[id] = NodeToken(token, expiresAt, now?.let { validUntil(entry, expiresAt, it) })
            }
            return kept
        }
    }

    /** Effective relay groups entitled by this token (defaults to community-only when omitted). */
    val effectiveRelayGroups: List<RelayGroup>
        get() = relayGroups?.takeIf { it.isNotEmpty() }
            ?: Relay.relayTokenGroups(token)
            ?: listOf(RelayGroup.COMMUNITY)
}

/** OAuth token response holding the access token and optional rotating refresh token. */
data class TokenSet(
    val accessToken: String,
    val refreshToken: String?,
    val accessExpiresAtMs: Long,
) {
    val hasRefreshToken: Boolean
        get() = !refreshToken.isNullOrEmpty()
}

/** What a company server that renews sign-ins gives for a code or a refresh token. */
internal class SessionTokens(
    val accessToken: String,
    /** Null when the server does not renew this sign-in. */
    val refreshToken: String?,
    /** How long the access lasts. */
    val lifetimeMs: Long,
    /** How long until the user has to sign in with the browser again, whatever happens. */
    val endsInMs: Long?,
)

/** 账号服务返回的结构化业务错误（携带稳定错误码、HTTP 状态码与可选 reason / 设备限额详情）。 */
class AccountServiceException(
    val code: String,
    override val message: String,
    val status: Int,
    val reason: String? = null,
    val devices: Int? = null,
    val maxDevices: Int? = null,
    /** How long the service asks to wait before another try. */
    val retryAfterMs: Long? = null,
    /** The service's clock in seconds since 1970, with a proof it refused for its time. */
    val serverTime: Long? = null,
    /** The oldest version of the app the server takes, with `client_upgrade_required`. */
    val minimumClientVersion: String? = null,
    /** How the server's own log calls the request. */
    val requestId: String? = null,
    /**
     * Nothing in the answer was the service's own, as from a proxy on the way, so what became of the
     * request is unknown.
     */
    val isUnread: Boolean = false,
) : Exception(message) {
    /**
     * What a log may say of it: codes and the id of the request, which no token looks like. Anything
     * else a server says can hold secrets.
     */
    internal val forLog: String
        get() {
            fun code(text: String) = if (CODE.matches(text)) text else "?"
            val why = reason?.let { " (${code(it)})" }.orEmpty()
            val id = requestId?.let { ", request ${if (REQUEST_ID.matches(it)) it else "?"}" }.orEmpty()
            return "$status ${code(code)}$why$id"
        }

    private companion object {
        val CODE = Regex("[a-z0-9_]{1,40}")
        val REQUEST_ID = Regex("[A-Za-z0-9-]{1,64}")
    }
}

/** 代签发 daemon 凭证的请求模式：`NEW` 严格校验设备额度，`EXISTING` 用于存量已配对设备平滑补登。 */
enum class DaemonDelegationMode(val rawValue: String) {
    NEW("new"),
    EXISTING("existing"),
}

/** daemon 随 Welcome 上报的客户端元数据，用于云端代签发独立设备凭证。 */
data class DaemonClientInfo(
    val name: String,
    val os: String,
    val arch: String,
    val version: String?,
    val user: String? = null,
) {
    // Only the channel knows which host completed Noise. Never decode this from welcome.
    internal var verifiedHostId: String? = null
    internal var pendingDeviceId: String? = null
    internal val issuing = AtomicBoolean()

    /** 转为代签发接口所需的 `client_info` JSON 对象。 */
    fun toJson(): JsonObject {
        val entries = LinkedHashMap<String, JsonElement>()
        entries["kind"] = JsonPrimitive("daemon")
        entries["name"] = JsonPrimitive(name.trim().take(100).ifEmpty { "unknown" })
        entries["os"] = JsonPrimitive(os.trim().take(40).ifEmpty { "unknown" })
        entries["arch"] = JsonPrimitive(arch.trim().take(40).ifEmpty { "unknown" })
        entries["version"] = version?.take(40)?.let { JsonPrimitive(it) } ?: JsonNull
        val trimmedUser = user?.trim()?.take(40)
        if (!trimmedUser.isNullOrEmpty()) {
            entries["user"] = JsonPrimitive(trimmedUser)
        }
        pendingDeviceId?.let { entries["device_id"] = JsonPrimitive(it) }
        return JsonObject(entries)
    }
}

/** Held only in memory by the issuer. Never serialize the ticket into account.attach. */
internal class DaemonReservation(
    val familyId: String,
    val ticket: String,
    val account: AccountProfile,
    val subscription: String,
) {
    fun action(action: String) = JsonObject(mapOf(
        "familyId" to JsonPrimitive(familyId),
        "ticket" to JsonPrimitive(ticket),
        "action" to JsonPrimitive(action),
    ))
}

/** Only the computer receives the refresh token. No access token is minted for this response. */
class DelegatedDaemon(
    val familyId: String,
    val refreshToken: String,
    val account: AccountProfile,
    val subscription: String,
)

/** The opted-in upload may already have created a report and granted permission. */
class ReportUnconfirmedException : Exception("Missing report receipt")

/** Raised when the account service is unreachable or times out. */
class AccountNetworkException(
    override val message: String,
    cause: Throwable? = null,
    val code: String = "network_error",
) : Exception(message, cause)

/** Raised when an authenticated account API is called while signed out. */
class AccountNotSignedInException : Exception("Not signed in to Yuyu Code account") {
    val code: String = "not_signed_in"
}

/** Raised when the user cancels the browser sign-in flow. */
class SignInCancelledException : Exception("Sign-in cancelled") {
    val code: String = "sign_in_cancelled"
}

/**
 * 发送给 `PATCH /api/v1/me/clients/current` 的客户端元数据更新补丁（所有字段均为可选，仅发送规范化后非空的字段）。
 */
data class CurrentClientPatch(
    val name: String? = null,
    val version: String? = null,
    val os: String? = null,
    val arch: String? = null,
    val deviceId: String? = null,
)

/**
 * 客户端元数据字段规范化工具，严格对齐账号服务端 `PATCH /api/v1/me/clients/current` 校验约束：
 * - 去除首尾空白、控制字符与双向覆盖字符（BiDi override / isolate）；
 * - 按 UTF-16 代码单元截断且不拆分代理对（`name` 上限 64，`version`/`os`/`arch` 上限 40）；
 * - `deviceId` 需满足 16..64 位 ASCII 字母/数字/连字符/下划线。
 */
object AccountClientMetadata {
    const val MAX_PATCH_NAME: Int = 64
    const val MAX_FIELD: Int = 40

    private val DEVICE_ID_REGEX = Regex("^[A-Za-z0-9_-]{16,64}$")

    /** 规范化客户端展示名；剔除非法字符后若为空则返回 null。 */
    fun normalizeClientName(name: String?): String? = normalizeText(name, MAX_PATCH_NAME)

    /** 规范化短元数据字段（`version` / `os` / `arch`）；剔除非法字符后若为空则返回 null。 */
    fun normalizeClientField(value: String?): String? = normalizeText(value, MAX_FIELD)

    /** 校验并规范化安装级 `deviceId`；缺失或格式不合法时返回 null。 */
    fun normalizeDeviceId(value: String?): String? {
        val trimmed = value?.trim() ?: return null
        return trimmed.takeIf { DEVICE_ID_REGEX.matches(it) }
    }

    private fun isDisallowedCodePoint(cp: Int): Boolean =
        Character.getType(cp) == Character.CONTROL.toInt() ||
            cp in 0x202A..0x202E ||
            cp in 0x2066..0x2069

    private fun normalizeText(raw: String?, maxUtf16Length: Int): String? {
        val trimmed = raw?.trim() ?: return null
        if (trimmed.isEmpty()) return null
        val sb = StringBuilder(minOf(trimmed.length, maxUtf16Length))
        var i = 0
        while (i < trimmed.length) {
            val cp = trimmed.codePointAt(i)
            val charCount = Character.charCount(cp)
            i += charCount
            if (isDisallowedCodePoint(cp)) continue
            if (sb.length + charCount > maxUtf16Length) break
            sb.appendCodePoint(cp)
        }
        return sb.toString().trim().takeIf { it.isNotEmpty() }
    }
}

/**
 * 账号设备管理页面展示的本机客户端信息，按服务端字段长度限制自动裁剪。
 */
data class AccountClientInfo(
    val name: String,
    val os: String,
    val arch: String,
    val version: String?,
    val kind: String = "android",
    val deviceId: String? = null,
) {
    val normalizedName: String = cut(name, 100)
    val normalizedOs: String = cut(os, 40)
    val normalizedArch: String = cut(arch, 40)
    val normalizedVersion: String? = version?.take(40)

    /** What a company server gets to hear, which refuses versions below the oldest it takes. */
    internal val versionForServer: String
        get() = normalizedVersion?.takeIf { it.isNotBlank() } ?: "0.0.0"

    /** 序列化为网页授权参数 `client_info` 的 JSON 字符串。 */
    val json: String
        get() {
            val obj = buildJsonObject {
                put("kind", JsonPrimitive(kind))
                put("name", JsonPrimitive(normalizedName))
                put("os", JsonPrimitive(normalizedOs))
                put("arch", JsonPrimitive(normalizedArch))
                put("version", JsonPrimitive(normalizedVersion))
                AccountClientMetadata.normalizeDeviceId(deviceId)?.let { put("device_id", JsonPrimitive(it)) }
            }
            return YuyuJson.encodeToString(JsonObject.serializer(), obj)
        }

    companion object {
        private fun cut(text: String, max: Int): String {
            val trimmed = text.trim().take(max)
            return trimmed.ifEmpty { "unknown" }
        }
    }
}
