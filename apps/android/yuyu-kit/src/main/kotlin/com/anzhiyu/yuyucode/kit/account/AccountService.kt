package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.instance.ClientVersion
import com.anzhiyu.yuyucode.kit.instance.InstanceCertificateChangedException
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import com.anzhiyu.yuyucode.kit.instance.InstanceEndpoints
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.executeCancellable
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.io.ByteArrayOutputStream
import java.net.URI
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.TimeUnit

/** HTTP request descriptor used by account and relay services so tests can inject fakes. */
data class AccountHttpRequest(
    val url: String,
    val method: String = "GET",
    val headers: Map<String, String> = emptyMap(),
    val body: ByteArray? = null,
    val contentType: String? = null,
    val timeoutMs: Long? = null,
    /** Optional leaf certificate SPKI SHA-256 base64url pin for bare-IP regional relays. */
    val pin: String? = null,
    val oneShot: Boolean = false,
    /** Ordinary main-relay requests resolve the live credential after the network handshake. */
    val beforeRelayWrite: (suspend () -> String?)? = null,
)

// An upload can have been accepted even if OkHttp receives a retryable response.
private class OneShotBody(private val body: RequestBody) : RequestBody() {
    override fun isOneShot() = true
    override fun contentType() = body.contentType()
    override fun contentLength() = body.contentLength()
    override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
}

/** 账号服务 HTTP 响应抽象。 */
data class AccountHttpResponse(
    val statusCode: Int,
    val body: ByteArray,
    val headers: Map<String, String> = emptyMap(),
)

/** 执行单次 HTTP 请求的函数接口。 */
fun interface AccountHttpFetcher {
    suspend fun fetch(request: AccountHttpRequest): AccountHttpResponse
}

/**
 * Kettu 账号服务 HTTP 客户端（对照 iOS `Account/AccountService.swift` 与主机端 `account-api.ts`）。
 * 完整支持 OAuth 2.0 PKCE 授权 URL 构建、authorization_code 换 token、refresh 轮换、revoke 吊销、
 * `/api/v1/me`、`/api/v1/me/clients`、下线设备、`/api/v1/relay/token` 以及 `/api/v1/reports` multipart 问题报告上传。
 */
class AccountService(
    val baseUrl: String = PRODUCTION_URL,
    val clientId: String = DEFAULT_CLIENT_ID,
    val redirectUri: String = DEFAULT_REDIRECT_URI,
    private val fetcher: AccountHttpFetcher = defaultFetcher,
    private val nowMs: () -> Long = System::currentTimeMillis,
    val instanceMode: InstanceMode = InstanceMode.HOSTED,
    val expectedInstanceId: String? = null,
    private val endpoints: InstanceEndpoints? = null,
    private val oidcStartPath: String? = null,
) {
    /** The address of the server, which every request goes to. */
    internal val normalizedBase: String = baseUrl.trimEnd('/')
    val isSelfHosted: Boolean get() = instanceMode == InstanceMode.SELF_HOSTED
    private val tokenPath: String get() = endpoints?.token ?: "/api/oauth/token"
    private val revokePath: String get() = endpoints?.revoke ?: "/api/oauth/revoke"
    private val mePath: String get() = endpoints?.me ?: "/api/v1/me"

    /** The id a proof names its server by; null where it has none, and then no sign-in there is renewed. */
    internal val proofInstanceId: UUID? =
        expectedInstanceId?.takeIf { UUID_REGEX.matches(it) }?.let(UUID::fromString)

    /** 构建官网页面 URL（支持 `zh-CN` 与 `en` 路径前缀）。 */
    fun page(path: String, language: String): String {
        if (isSelfHosted) return normalizedBase + path
        // Yuyu Code's site has Chinese at the root and English under /en, the other way round from Kettu's.
        val prefix = if (language == "zh-CN") "" else "/en"
        return normalizedBase + prefix + path
    }

    /**
     * 构建带 PKCE S256 参数的网页登录授权 URL（托管走官网页，自管走同源 OIDC 入口）。
     *
     * [keyFingerprint] is of the sign-in's own key, only for a company server that renews sign-ins.
     * Others refuse it.
     */
    fun signInUrl(
        challenge: String,
        state: String,
        client: AccountClientInfo,
        language: String,
        keyFingerprint: String? = null,
    ): String {
        if (isSelfHosted) {
            val startPath = oidcStartPath ?: DEFAULT_OIDC_START_PATH
            val params = listOfNotNull(
                "client_id" to clientId,
                "client_version" to client.versionForServer,
                "redirect_uri" to redirectUri,
                "code_challenge_method" to "S256",
                "code_challenge" to challenge,
                "state" to state,
                keyFingerprint?.let { "bind_pk_sha256" to it },
            )
            val query = params.joinToString("&") { (k, v) -> "${percentEncodeQuery(k)}=${percentEncodeQuery(v)}" }
            return "$normalizedBase$startPath?$query"
        }
        val basePage = page("/signin/app/", language)
        val params = listOf(
            "client_id" to clientId,
            "redirect_uri" to redirectUri,
            "code_challenge" to challenge,
            "code_challenge_method" to "S256",
            "state" to state,
            "client_info" to client.json,
        )
        val query = params.joinToString("&") { (k, v) -> "${percentEncodeQuery(k)}=${percentEncodeQuery(v)}" }
        return "$basePage?$query"
    }

    /** 用网页回调的授权码与 PKCE verifier 换取访问令牌与刷新令牌。 */
    suspend fun exchangeCode(code: String, verifier: String): TokenSet = tokenRequest(
        mapOf(
            "grant_type" to "authorization_code",
            "client_id" to clientId,
            "code" to code,
            "redirect_uri" to redirectUri,
            "code_verifier" to verifier,
        ),
    )

    /** 用刷新令牌轮换获取新的访问令牌与刷新令牌。 */
    suspend fun refresh(refreshToken: String): TokenSet = tokenRequest(
        mapOf(
            "grant_type" to "refresh_token",
            "client_id" to clientId,
            "refresh_token" to refreshToken,
        ),
    )

    /**
     * Exchanges the code of a sign-in to a company server that was started with [key]. The server may
     * still give no refresh token, where the company's own sign-in service has no way to renew.
     */
    internal suspend fun exchangeCode(
        code: String,
        verifier: String,
        key: SessionKey,
        clock: ServerClock,
    ): SessionTokens = signedTokenRequest(
        mapOf(
            "grant_type" to "authorization_code",
            "client_id" to clientId,
            "code" to code,
            "redirect_uri" to redirectUri,
            "code_verifier" to verifier,
            "bind_pk" to key.boundKey,
        ),
        key,
        clock,
    )

    /** Renews a sign-in to a company server. The refresh token works once: what comes back takes its place. */
    internal suspend fun renew(
        refreshToken: String,
        clientVersion: String,
        key: SessionKey,
        clock: ServerClock,
    ): SessionTokens = signedTokenRequest(
        mapOf(
            "grant_type" to "refresh_token",
            "client_id" to clientId,
            "refresh_token" to refreshToken,
            "client_version" to clientVersion,
        ),
        key,
        clock,
    )

    /**
     * Sends a token request with its proof. One the server refuses uses up neither a code nor a refresh
     * token, so a proof refused for its time or as seen before is made again, once for each.
     */
    private suspend fun signedTokenRequest(
        fields: Map<String, String>,
        key: SessionKey,
        clock: ServerClock,
    ): SessionTokens {
        val path = tokenPath
        val instanceId = proofInstanceId ?: throw unexpected(path)
        // The proof is for these very bytes, so the form is written out once.
        val body = formBody(fields)
        val refused = HashSet<String>()
        while (true) {
            try {
                val proof = key.proof(instanceId = instanceId, path = path, body = body, time = clock.seconds)
                val answer = postForm(path, body, proof)
                val endsInSec = answer.seconds("session_expires_in")?.let { minOf(it, LONGEST_SESSION_SECONDS) }
                // In its last second a sign-in is still renewed, but for no time at all.
                if (endsInSec == 0.0) {
                    throw AccountServiceException("invalid_grant", "The sign-in ends now", status = 200, reason = "expired")
                }
                val access = answer.str("access_token")?.takeIf { it.isNotEmpty() }
                val lifetimeSec = answer.seconds("expires_in")
                if (access == null || lifetimeSec == null) throw unexpected(path)
                return SessionTokens(
                    accessToken = access,
                    refreshToken = answer.str("refresh_token")?.takeIf { it.isNotEmpty() },
                    lifetimeMs = (minOf(lifetimeSec, MAX_SELF_HOSTED_TOKEN_LIFETIME_SECONDS) * 1000.0).toLong(),
                    endsInMs = endsInSec?.let { (it * 1000.0).toLong() },
                )
            } catch (e: AccountServiceException) {
                val reason = e.reason
                if (e.code != "invalid_session_proof" || reason == null || !refused.add(reason)) throw e
                when (reason) {
                    "clock_skew" -> clock.follow(e.serverTime ?: throw e)
                    "replayed" -> Unit
                    else -> throw e
                }
            }
        }
    }

    /** A sign-in to a company server that is not renewed: short access and nothing else. */
    internal fun accessOnly(tokens: SessionTokens): TokenSet =
        TokenSet(
            accessToken = tokens.accessToken,
            refreshToken = null,
            accessExpiresAtMs = selfHostedExpiry(tokens.lifetimeMs / 1000.0),
        )

    /** 吊销刷新令牌及其整个家族（RFC 7009）。 */
    suspend fun revoke(refreshToken: String, targetClientId: String = clientId) {
        postForm(
            revokePath,
            mapOf(
                "token" to refreshToken,
                "token_type_hint" to "refresh_token",
                "client_id" to targetClientId,
            ),
        )
    }

    /** Revokes a self-hosted short-lived access token on sign-out. */
    suspend fun revokeAccessToken(accessToken: String, targetClientId: String = clientId) {
        postForm(
            revokePath,
            mapOf(
                "token" to accessToken,
                "client_id" to targetClientId,
            ),
        )
    }

    /** Explicit sign-out only. Revocation affects the entire daemon family. */
    suspend fun revokeDaemon(refreshToken: String) {
        revoke(refreshToken = refreshToken, targetClientId = DAEMON_CLIENT_ID)
    }

    /** The reservation and the delivered refresh token have distinct wire formats. */
    internal suspend fun prepareDaemon(
        accessToken: String,
        info: DaemonClientInfo,
        mode: DaemonDelegationMode,
        language: String,
    ): DaemonReservation {
        require(info.pendingDeviceId?.matches(Regex("d1_[A-Za-z0-9_-]{43}")) == true)
        val body = daemonPost(accessToken, PREPARE, JsonObject(mapOf(
            "client_info" to info.toJson(),
            "mode" to JsonPrimitive(mode.rawValue),
        )), language) ?: throw unexpected(PREPARE)
        val family = body.str("familyId") ?: throw unexpected(PREPARE)
        val ticket = body.str("ticket") ?: throw unexpected(PREPARE)
        if (runCatching { UUID.fromString(family).toString() }.getOrNull() != family ||
            !ticket.matches(Regex("[A-Za-z0-9_-]{43}")) ||
            "refresh_token" in body || "access_token" in body
        ) throw unexpected(PREPARE)
        val profile = body.obj("account") ?: throw unexpected(PREPARE)
        fun required(obj: JsonObject?, name: String) =
            obj.str(name)?.takeIf { it.isNotBlank() } ?: throw unexpected(PREPARE)
        fun optional(name: String): String? = when (profile[name]) {
            null, JsonNull -> null
            else -> (profile.str(name) ?: throw unexpected(PREPARE)).ifEmpty { null }
        }
        return DaemonReservation(
            family, ticket,
            AccountProfile(required(profile, "id"), required(profile, "email"), optional("name"), optional("avatarUrl")),
            required(body.obj("subscription"), "status"),
        )
    }

    internal suspend fun deliverDaemon(
        accessToken: String,
        reservation: DaemonReservation,
        language: String,
    ): DelegatedDaemon {
        val body = daemonPost(accessToken, HANDOFF, reservation.action("deliver"), language)
        val refresh = body.str("refresh_token")?.takeIf { it.isNotBlank() && it == it.trim() }
        if (refresh == null || refresh == reservation.ticket || body?.size != 1) throw unexpected(HANDOFF)
        return DelegatedDaemon(reservation.familyId, refresh, reservation.account, reservation.subscription)
    }

    /** A 204 also covers mismatched or already delivered tickets. It proves no quota change. */
    internal suspend fun discardDaemon(accessToken: String, reservation: DaemonReservation, language: String) {
        daemonPost(accessToken, HANDOFF, reservation.action("discard"), language, expectedStatus = 204)
    }

    private suspend fun daemonPost(
        accessToken: String,
        path: String,
        payload: JsonObject,
        language: String,
        expectedStatus: Int = 200,
    ): JsonObject? = send(
        AccountHttpRequest(
            url = normalizedBase + path,
            method = "POST",
            headers = mapOf(
                "Authorization" to "Bearer $accessToken",
                "Content-Type" to "application/json",
                "Accept-Language" to language,
            ),
            body = YuyuJson.encodeToString(JsonObject.serializer(), payload).toByteArray(Charsets.UTF_8),
            contentType = "application/json",
        ),
        path = path,
        expectedStatus = expectedStatus,
    ) as? JsonObject

    /** 获取当前登录账号档案、套餐与用量（`GET /api/v1/me`）。 */
    suspend fun me(accessToken: String, language: String): AccountReading {
        val path = mePath
        val body = send(
            AccountHttpRequest(
                url = "$normalizedBase$path",
                method = "GET",
                headers = mapOf(
                    "Authorization" to "Bearer $accessToken",
                    "Accept-Language" to language,
                ),
            ),
            path = path,
        ) ?: throw unexpected(path)
        return AccountReading.fromJson(
            json = body,
            baseUrl = normalizedBase,
            expectedInstanceId = expectedInstanceId,
            selfHosted = isSelfHosted,
        ) ?: throw unexpected(path)
    }

    /** Alias reading `/api/v1/account` for deployments that serve account metadata at that endpoint. */
    suspend fun account(accessToken: String, language: String): AccountReading {
        val body = send(
            AccountHttpRequest(
                url = "$normalizedBase/api/v1/account",
                method = "GET",
                headers = mapOf(
                    "Authorization" to "Bearer $accessToken",
                    "Accept-Language" to language,
                ),
            ),
            path = "/api/v1/account",
        ) ?: throw unexpected("/api/v1/account")
        return AccountReading.fromJson(body, normalizedBase) ?: throw unexpected("/api/v1/account")
    }

    /** 获取当前账号已登录的所有客户端列表（`GET /api/v1/me/clients`）。 */
    suspend fun clients(accessToken: String): List<AccountClient> {
        val body = send(
            AccountHttpRequest(
                url = "$normalizedBase/api/v1/me/clients",
                method = "GET",
                headers = mapOf("Authorization" to "Bearer $accessToken"),
            ),
            path = "/api/v1/me/clients",
        )
        val list = (body as? JsonObject)?.get("clients") as? JsonArray ?: throw unexpected("/api/v1/me/clients")
        return list.mapNotNull { AccountClient.fromJson(it) }
    }

    /**
     * 更新当前已登录客户端在账号服务端的元数据（`PATCH /api/v1/me/clients/current`）。
     * 仅发送规范化后非空的字段；若没有任何有效字段则直接返回 null 不发起网络请求。
     */
    suspend fun updateCurrentClient(
        accessToken: String,
        patch: CurrentClientPatch,
    ): AccountClient? {
        val entries = LinkedHashMap<String, JsonElement>()
        AccountClientMetadata.normalizeClientName(patch.name)?.let { entries["name"] = JsonPrimitive(it) }
        AccountClientMetadata.normalizeClientField(patch.version)?.let { entries["version"] = JsonPrimitive(it) }
        AccountClientMetadata.normalizeClientField(patch.os)?.let { entries["os"] = JsonPrimitive(it) }
        AccountClientMetadata.normalizeClientField(patch.arch)?.let { entries["arch"] = JsonPrimitive(it) }
        AccountClientMetadata.normalizeDeviceId(patch.deviceId)?.let { entries["deviceId"] = JsonPrimitive(it) }
        if (entries.isEmpty()) return null

        val rawBody = YuyuJson.encodeToString(JsonObject.serializer(), JsonObject(entries))
            .toByteArray(Charsets.UTF_8)
        val body = send(
            AccountHttpRequest(
                url = "$normalizedBase/api/v1/me/clients/current",
                method = "PATCH",
                headers = mapOf(
                    "Authorization" to "Bearer $accessToken",
                    "Content-Type" to "application/json",
                ),
                body = rawBody,
                contentType = "application/json",
            ),
            path = "/api/v1/me/clients/current",
        )
        return body?.obj("client")?.let { AccountClient.fromJson(it) }
    }

    /** 在账号服务端强制下线指定客户端（`DELETE /api/v1/me/clients/{id}`）。 */
    suspend fun signOutClient(id: String, accessToken: String) {
        val encodedId = percentEncodeQuery(id)
        send(
            AccountHttpRequest(
                url = "$normalizedBase/api/v1/me/clients/$encodedId",
                method = "DELETE",
                headers = mapOf("Authorization" to "Bearer $accessToken"),
            ),
            path = "/api/v1/me/clients",
        )
    }

    /** 换取仅用于连接 Kettu 中继的短期令牌（`POST /api/v1/relay/token`）。 */
    suspend fun relayToken(accessToken: String, rd: Boolean = false): RelayToken {
        val path = "/api/v1/relay/token"
        var date: String? = null
        val body = send(
            AccountHttpRequest(
                url = normalizedBase + path + if (rd) "?rd=1" else "",
                method = "POST",
                headers = mapOf("Authorization" to "Bearer $accessToken"),
                body = ByteArray(0),
            ),
            path = path,
            onSuccess = { date = it.header("Date") },
        )
        val response = body as? JsonObject ?: throw unexpected(path)
        val token = response.str("token")
        val expiresAt = response["expiresAt"]?.primOrNull()?.takeIf { !it.isString }?.longOrNull
        if (token == null || (!rd && token.startsWith("kr2.")) ||
            token.toByteArray(Charsets.UTF_8).size !in 1..Relay.MAX_ACCESS_TOKEN || expiresAt == null || expiresAt < 0L
        ) {
            throw unexpected("/api/v1/relay/token")
        }
        val now = if (rd) null else httpDateMs(date) ?: nowMs()
        val until = now?.let { RelayToken.validUntil(response, expiresAt, it) }
        val table = response["nodeTokens"]
        val nodes = RelayToken.parseNodeTokens(table, now)
        val bodyGroups = AccountReading.parseRelayGroups(response) ?: Relay.relayTokenGroups(token)
        return RelayToken(
            token = token,
            expiresAtMs = expiresAt,
            relayGroups = bodyGroups,
            nodeTokens = nodes,
            validUntilMs = until,
            serverTimeMs = now?.takeIf { until != null || nodes.values.any { node -> node.validUntilMs != null } },
            emptyNodeTable = !rd && (table == null || table is JsonObject && table.isEmpty()),
        )
    }

    internal val canAskReportAssistant: Boolean
        get() = !isSelfHosted && normalizedBase == PRODUCTION_URL

    suspend fun supportsReportAssistant(accessToken: String): Boolean {
        if (!canAskReportAssistant) return false
        val path = "/api/v1/reports/capabilities"
        return try {
            val response = send(
                AccountHttpRequest(
                    url = "$normalizedBase$path",
                    headers = mapOf("Authorization" to "Bearer $accessToken", "Cache-Control" to "no-store"),
                    timeoutMs = 5_000L,
                ),
                path = path,
                expectedStatus = 200,
            )
            response.str("assistantConsent") == "v1"
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }

    /**
     * 提交本设备问题诊断报告（`POST /api/v1/reports`，RFC 7578 `multipart/form-data`）。
     * 返回格式为 `KR-XXXXXX` 的报告编号。
     */
    suspend fun submitReport(
        accessToken: String,
        bundle: ByteArray,
        description: String,
        version: String,
        platform: String,
        language: String? = null,
        assistantConsent: Boolean = false,
        submissionId: UUID? = null,
    ): String {
        val boundary = "kettu-${UUID.randomUUID()}"
        val optedIn = assistantConsent && canAskReportAssistant
        val multipartBody = buildMultipart(
            boundary = boundary,
            fields = buildList {
                add("description" to description)
                add("version" to version)
                add("platform" to platform)
                if (canAskReportAssistant && (submissionId != null || optedIn)) {
                    add("submissionId" to (submissionId ?: UUID.randomUUID()).toString())
                }
                if (optedIn) add("assistantConsent" to "v1")
            },
            fileFieldName = "bundle",
            fileName = "report.zip",
            fileContentType = "application/zip",
            fileData = bundle,
        )
        val reportHeaders = buildMap {
            put("Authorization", "Bearer $accessToken")
            put("Content-Type", "multipart/form-data; boundary=$boundary")
            language?.trim()?.takeIf { it.isNotEmpty() }?.let { put("Accept-Language", it) }
        }
        val request = AccountHttpRequest(
            url = "$normalizedBase/api/v1/reports",
            method = "POST",
            headers = reportHeaders,
            body = multipartBody,
            contentType = "multipart/form-data; boundary=$boundary",
            timeoutMs = REPORT_UPLOAD_TIMEOUT_MS,
            oneShot = true,
        )
        try {
            val id = send(request, path = "/api/v1/reports").str("id")
            if (id == null || !REPORT_ID_REGEX.matches(id)) throw unexpected("/api/v1/reports")
            return id
        } catch (e: AccountNetworkException) {
            if (optedIn) throw ReportUnconfirmedException()
            throw e
        } catch (e: AccountServiceException) {
            if (optedIn && (e.status !in 400..499 || e.status == 408)) throw ReportUnconfirmedException()
            throw e
        }
    }

    private suspend fun tokenRequest(fields: Map<String, String>): TokenSet {
        val path = tokenPath
        val body = postForm(path, fields)
        val access = body.str("access_token")?.takeIf { it.isNotEmpty() }
        val refresh = body.str("refresh_token")?.takeIf { it.isNotEmpty() }
        val expiresInSec = (body as? JsonObject)?.get("expires_in")?.primOrNull()?.takeIf { !it.isString }?.doubleOrNull
        if (access == null || expiresInSec == null || expiresInSec <= 0.0) {
            throw unexpected(path)
        }
        if (!isSelfHosted && refresh == null) {
            throw unexpected(path)
        }
        return TokenSet(
            accessToken = access,
            refreshToken = if (isSelfHosted) null else refresh,
            accessExpiresAtMs = if (isSelfHosted) {
                selfHostedExpiry(expiresInSec)
            } else {
                nowMs() + (maxOf(0.0, expiresInSec - EXPIRY_MARGIN_SECONDS) * 1000.0).toLong()
            },
        )
    }

    private fun selfHostedExpiry(expiresInSec: Double): Long {
        val capped = minOf(expiresInSec, MAX_SELF_HOSTED_TOKEN_LIFETIME_SECONDS)
        val marginSec = minOf(SELF_HOSTED_EXPIRY_MARGIN_SECONDS, capped * 0.1)
        return nowMs() + (maxOf(0.0, capped - marginSec) * 1000.0).toLong()
    }

    private fun httpDateMs(value: String?): Long? = value?.let {
        runCatching { ZonedDateTime.parse(it.trim(), DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() }
            .getOrNull()?.takeIf { time -> time in 1..(Long.MAX_VALUE - RelayToken.MAX_LIFETIME_MS) }
    }

    private suspend fun postForm(path: String, fields: Map<String, String>): JsonElement? =
        postForm(path, formBody(fields))

    /** With a [proof], the request is one of a sign-in that is renewed, which does not wait long. */
    private suspend fun postForm(path: String, body: ByteArray, proof: String? = null): JsonElement? = send(
        AccountHttpRequest(
            url = normalizedBase + path,
            method = "POST",
            headers = buildMap {
                put("Content-Type", "application/x-www-form-urlencoded")
                if (proof != null) put(SessionKey.HEADER, proof)
            },
            body = body,
            contentType = "application/x-www-form-urlencoded",
            timeoutMs = if (proof != null) SIGNED_REQUEST_TIMEOUT_MS else null,
        ),
        path = path,
    )

    private suspend fun send(
        request: AccountHttpRequest,
        path: String,
        expectedStatus: Int? = null,
        onSuccess: ((AccountHttpResponse) -> Unit)? = null,
    ): JsonElement? {
        val headers = LinkedHashMap<String, String>(request.headers.size + 1)
        headers.putAll(request.headers)
        headers["Accept"] = "application/json"
        val response = try {
            fetcher.fetch(request.copy(headers = headers))
        } catch (e: CancellationException) {
            throw e
        } catch (e: InstanceEgressBlockedException) {
            throw e
        } catch (e: InstanceCertificateChangedException) {
            throw e
        } catch (e: Throwable) {
            InstanceDiscoveryClient.findCertificateChangedCause(e)?.let { throw it }
            throw AccountNetworkException(
                "Could not reach account service $normalizedBase: ${e.message ?: e.javaClass.simpleName}",
                e,
            )
        }

        val parsed: JsonElement? = if (response.body.isEmpty()) {
            null
        } else {
            try {
                strictJson.parseToJsonElement(response.body.toString(Charsets.UTF_8))
            } catch (_: Exception) {
                null
            }
        }
        if (response.statusCode in 200..299) {
            if (expectedStatus != null && response.statusCode != expectedStatus) throw unexpected(path)
            if (response.body.isNotEmpty() && parsed !is JsonObject) {
                throw unexpected(path)
            }
            onSuccess?.invoke(response)
            return parsed
        }
        val retryAfter = response.header("Retry-After")
        val retryAfterMs = if (response.statusCode == 429 && !isSelfHosted && request.url == "$normalizedBase/api/v1/relay/token") {
            // An HTTP date is relative to this same response, regardless of the phone's clock.
            AccountAvatarStore.parseRetryAfterMs(retryAfter, httpDateMs(response.header("Date")) ?: nowMs())
        } else {
            retryAfter?.trim()?.toLongOrNull()?.takeIf { it > 0L }?.let { minOf(it, MAX_RETRY_AFTER_SECONDS) * 1000L }
        }
        val requestId = response.header("X-Request-ID")
        val code = parsed.str("error")?.takeIf { it.isNotEmpty() }
            ?: throw AccountServiceException(
                code = "server_error",
                message = "$path returned HTTP ${response.statusCode}",
                status = response.statusCode,
                reason = "http_status",
                retryAfterMs = retryAfterMs,
                requestId = requestId,
                isUnread = true,
            )
        // For report quotas, error_description just spells out the code. Only message is localized.
        val description = if (code == "report_quota_exceeded") null else parsed.str("error_description")
        val message = description ?: parsed.str("message") ?: code
        val reason = parsed.str("reason")?.takeIf { it.isNotEmpty() }
        val devices = (parsed as? JsonObject)?.get("devices")?.primOrNull()?.takeIf { !it.isString }?.intOrNull?.takeIf { it >= 0 }
        val maxDevices = (parsed as? JsonObject)?.get("maxDevices")?.primOrNull()?.takeIf { !it.isString }?.intOrNull?.takeIf { it >= 0 }
        throw AccountServiceException(
            code = code,
            message = message,
            status = response.statusCode,
            reason = reason,
            devices = devices,
            maxDevices = maxDevices,
            retryAfterMs = retryAfterMs,
            serverTime = (parsed as? JsonObject)?.get("serverTime")?.primOrNull()?.takeIf { !it.isString }?.longOrNull
                ?.takeIf { it in ServerClock.PLAUSIBLE_SECONDS },
            minimumClientVersion = parsed.str("minimumClientVersion")?.trim()
                ?.takeIf { ClientVersion.parse(it) != null },
            requestId = requestId,
        )
    }

    /** Null unless the field is a number from zero up. */
    private fun JsonElement?.seconds(name: String): Double? =
        (this as? JsonObject)?.get(name)?.primOrNull()?.takeIf { !it.isString }?.doubleOrNull
            ?.takeIf { it.isFinite() && it >= 0.0 }

    /** HTTP/2 writes the names of headers in lower case. */
    private fun AccountHttpResponse.header(name: String): String? =
        headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

    private fun unexpected(path: String): AccountServiceException =
        AccountServiceException(
            code = "server_error",
            message = "$path returned unreadable data",
            status = 200,
            reason = "invalid_response",
            isUnread = true,
        )

    companion object {
        /** 生产环境官网及账号 API 源地址。 */
        const val PRODUCTION_URL: String = YuyuBrand.SITE

        /** 默认 Android 公开客户端 ID（构造时可覆盖以兼容其他客户端 ID）。 */
        const val DEFAULT_CLIENT_ID: String = YuyuBrand.ACCOUNT_CLIENT_ID

        /** daemon 客户端 ID，用于撤销代签发的 daemon 凭证。 */
        const val DAEMON_CLIENT_ID: String = YuyuBrand.DAEMON_CLIENT_ID

        /** 默认回调自定义 URI Scheme（RFC 8252 私有反向域名 Scheme）。 */
        const val DEFAULT_CALLBACK_SCHEME: String = YuyuBrand.APPLICATION_ID

        /** 默认 OAuth 回调地址。 */
        const val DEFAULT_REDIRECT_URI: String = "${YuyuBrand.APPLICATION_ID}:/signin/callback"

        /** 提前 60 秒视为访问令牌过期，容忍时钟偏移。 */
        const val EXPIRY_MARGIN_SECONDS: Double = 60.0

        /** Self-hosted OIDC access tokens last at most 15 minutes with no refresh grant. */
        const val MAX_SELF_HOSTED_TOKEN_LIFETIME_SECONDS: Double = 15.0 * 60.0
        private const val SELF_HOSTED_EXPIRY_MARGIN_SECONDS: Double = 15.0

        /**
         * A request whose answer got lost can be sent again for 30 seconds after the server took it, so
         * one that hangs has to end while there is time for another.
         */
        private const val SIGNED_REQUEST_TIMEOUT_MS: Long = 15_000L
        private const val MAX_RETRY_AFTER_SECONDS: Long = 300L

        /** No company sign-in goes on for longer without the browser, whatever its server says. */
        private const val LONGEST_SESSION_SECONDS: Double = 366 * 86_400.0
        private val UUID_REGEX = Regex("^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$")
        const val DEFAULT_OIDC_START_PATH: String = "/api/auth/oidc/start"

        private const val PREPARE = "/api/v1/me/clients/daemon/prepare"
        private const val HANDOFF = "/api/v1/me/clients/daemon/handoff"
        private const val TIMEOUT_SECONDS: Long = 15L

        /** Upload timeout for multipart problem report bundles on slow mobile networks. */
        internal const val REPORT_UPLOAD_TIMEOUT_MS: Long = 120_000L
        private val REPORT_ID_REGEX = Regex("^KR-[0-9A-HJKMNP-TV-Z]{6}$")
        private val strictJson = Json { ignoreUnknownKeys = true; isLenient = false }

        /** 解析开发环境自定义的账号服务基地址（仅允许 http/https，拒绝 query 与 fragment，去除尾斜杠）。 */
        fun parseBase(text: String): String? {
            val trimmed = text.trim()
            val uri = try {
                URI(trimmed)
            } catch (_: Exception) {
                return null
            }
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme != "https" && scheme != "http") return null
            if (uri.host.isNullOrEmpty()) return null
            if (uri.rawQuery != null || uri.rawFragment != null) return null
            var result = uri.toString()
            while (result.endsWith("/")) {
                result = result.dropLast(1)
            }
            return result
        }

        /** 按 `application/x-www-form-urlencoded` 格式编码表单字段（与 URLSearchParams 一致）。 */
        fun formBody(fields: Map<String, String>): ByteArray {
            val encoded = fields.entries.sortedBy { it.key }.joinToString("&") { (k, v) ->
                "${formEncode(k)}=${formEncode(v)}"
            }
            return encoded.toByteArray(Charsets.UTF_8)
        }

        /** 构造 RFC 7578 `multipart/form-data` 请求体（文本字段 + 单文件附件）。 */
        fun buildMultipart(
            boundary: String,
            fields: List<Pair<String, String>>,
            fileFieldName: String,
            fileName: String,
            fileContentType: String,
            fileData: ByteArray,
        ): ByteArray {
            val out = ByteArrayOutputStream(fileData.size + 512)
            for ((name, value) in fields) {
                out.write("--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n".toByteArray(Charsets.UTF_8))
                out.write(value.toByteArray(Charsets.UTF_8))
                out.write("\r\n".toByteArray(Charsets.UTF_8))
            }
            out.write(
                ("--$boundary\r\nContent-Disposition: form-data; name=\"$fileFieldName\"; filename=\"$fileName\"\r\n" +
                    "Content-Type: $fileContentType\r\n\r\n").toByteArray(Charsets.UTF_8),
            )
            out.write(fileData)
            out.write("\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8))
            return out.toByteArray()
        }

        /** RFC 3986 查询参数百分号编码（确保 `+` 编码为 `%2B`，空格编码为 `%20`）。 */
        internal fun percentEncodeQuery(text: String): String {
            val bytes = text.toByteArray(Charsets.UTF_8)
            val sb = StringBuilder(bytes.size)
            for (b in bytes) {
                val c = b.toInt() and 0xff
                val unreserved = (c in 'A'.code..'Z'.code) ||
                    (c in 'a'.code..'z'.code) ||
                    (c in '0'.code..'9'.code) ||
                    c == '-'.code || c == '.'.code || c == '_'.code || c == '~'.code
                if (unreserved) {
                    sb.append(c.toChar())
                } else {
                    sb.append('%')
                    sb.append(HEX_UPPER[c ushr 4])
                    sb.append(HEX_UPPER[c and 0x0f])
                }
            }
            return sb.toString()
        }

        private fun formEncode(text: String): String {
            val bytes = text.toByteArray(Charsets.UTF_8)
            val sb = StringBuilder(bytes.size)
            for (b in bytes) {
                val c = b.toInt() and 0xff
                when {
                    c == ' '.code -> sb.append('+')
                    (c in 'A'.code..'Z'.code) ||
                        (c in 'a'.code..'z'.code) ||
                        (c in '0'.code..'9'.code) ||
                        c == '*'.code || c == '-'.code || c == '.'.code || c == '_'.code -> sb.append(c.toChar())
                    else -> {
                        sb.append('%')
                        sb.append(HEX_UPPER[c ushr 4])
                        sb.append(HEX_UPPER[c and 0x0f])
                    }
                }
            }
            return sb.toString()
        }

        private const val HEX_UPPER = "0123456789ABCDEF"

        @Volatile
        private var okHttpClientInitialized: Boolean = false

        // Default OkHttp client: redirects disabled so auth endpoints never follow unexpected redirects.
        private val okHttpClient: OkHttpClient by lazy {
            okHttpClientInitialized = true
            OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .readTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .writeTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .build()
        }

        /** Evicts idle pooled connections after a network transition. */
        fun evictConnections() {
            if (okHttpClientInitialized) {
                okHttpClient.connectionPool.evictAll()
            }
        }

        val defaultFetcher: AccountHttpFetcher = AccountHttpFetcher { req ->
            val builder = Request.Builder().url(req.url)
            for ((k, v) in req.headers) {
                builder.header(k, v)
            }
            val body = req.body?.toRequestBody(req.contentType?.toMediaTypeOrNull())
                ?.let { if (req.oneShot) OneShotBody(it) else it }
            when (req.method.uppercase()) {
                "GET" -> builder.get()
                "DELETE" -> if (body != null) builder.delete(body) else builder.delete()
                "POST" -> builder.post(body ?: ByteArray(0).toRequestBody(null))
                else -> builder.method(req.method, body)
            }
            val client = req.timeoutMs?.let { ms ->
                okHttpClient.newBuilder()
                    .connectTimeout(ms, TimeUnit.MILLISECONDS)
                    .readTimeout(ms, TimeUnit.MILLISECONDS)
                    .writeTimeout(ms, TimeUnit.MILLISECONDS)
                    .callTimeout(ms, TimeUnit.MILLISECONDS)
                    .build()
            } ?: okHttpClient
            client.executeCancellable(builder.build()) { resp ->
                val respHeaders = LinkedHashMap<String, String>()
                for (name in resp.headers.names()) {
                    resp.headers[name]?.let { respHeaders[name] = it }
                }
                AccountHttpResponse(
                    statusCode = resp.code,
                    body = resp.body?.bytes() ?: ByteArray(0),
                    headers = respHeaders,
                )
            }
        }
    }
}
