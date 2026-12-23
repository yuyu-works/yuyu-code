package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborMap
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Base64
import kotlin.math.abs

/**
 * A company server at [origin] that renews sign-ins, with the checks of the real one in the same order.
 * [seconds] is the time as it is, since 1970. It is for one thread.
 */
internal class FakeCompanyServer(
    var renews: Boolean = true,
    val origin: String = ORIGIN,
    private val seconds: () -> Long,
) {
    class Call(
        val name: String,
        val at: Long,
        val form: Map<String, String>,
        val bearer: String?,
        val proof: String?,
        val json: JsonElement?,
    )

    sealed interface Fault {
        /** The server does its part, and the answer gets lost. */
        data object Lost : Fault

        /** The server does its part and fails right after, as when its database went away. */
        data object Broken : Fault

        /** The request never arrives. */
        data object Unreachable : Fault

        /** The app does not let the request out. */
        class Kept(val why: Exception) : Fault

        class Reply(val status: Int, val body: String, val headers: Map<String, String> = emptyMap()) : Fault
    }

    private class Refresh(val signIn: Int, var usedAt: Long? = null, var next: Int? = null)

    private class SignIn(val account: String, val key: ByteArray?, val endsAt: Long) {
        /** Why it is over, in the server's words. */
        var over: String? = null
    }

    private class Access(val signIn: Int, val until: Long)

    private class Code(val challenge: String, val fingerprint: String?)

    var account = "emp_42"

    /** Whether the company's own sign-in service has a way to renew. */
    var canRenew = true

    /** For how many seconds it gives access, and how long it says that a sign-in lasts. */
    var accessLasts = 900L
    var signInLasts: String? = null

    /** What the next renewals run into, one each, and what every renewal does after those. */
    val faults = ArrayDeque<Fault>()
    var outage: Fault? = null

    /** What all requests run into, whatever they are for. */
    var blackout: Fault? = null

    /** How long each answer takes. */
    var latencyMs = 0L
    val calls = ArrayList<Call>()

    private val startedAt = seconds()
    private val codes = HashMap<String, Code>()
    private val signIns = HashMap<Int, SignIn>()

    /** By their numbers, which the access given with them has, too. */
    private val refreshes = HashMap<Int, Refresh>()
    private val accesses = HashMap<String, Access>()
    private val nonces = HashSet<String>()
    private var made = 0
    private var heldKind: String? = null
    private var gate = CompletableDeferred<Unit>()

    val renewals: List<Call> get() = calls.filter { it.form["grant_type"] == "refresh_token" }
    val revoked: List<String?> get() = calls.filter { it.name == "POST /api/oauth/revoke" }.map { it.form["token"] }

    /** The refresh tokens it would take without a second thought. */
    val good: List<String>
        get() = refreshes.filter { it.value.usedAt == null && signIns.getValue(it.value.signIn).over == null }
            .map { refreshToken(it.key) }

    /** Holds back the answers to requests of a kind until [release]. */
    fun hold(kind: String) {
        heldKind = kind
        gate = CompletableDeferred()
    }

    /** Goes on holding back what it does, and nothing that comes from now on. */
    fun holdNoMore() {
        heldKind = null
    }

    fun release() {
        heldKind = null
        gate.complete(Unit)
    }

    /** No access it gave counts any more, as when the server lost them. */
    fun dropAccess() = accesses.clear()

    /**
     * The browser's part of a sign-in: where it goes back to, with a code or the [error]. The answer says that it is
     * from the servers in [named].
     */
    fun approve(url: String, named: List<String> = listOf(origin), error: String? = null): String {
        val query = parse(URI(url).rawQuery)
        val known = listOf("client_id", "client_version", "redirect_uri", "code_challenge_method", "code_challenge", "state")
        check(query.keys.toList() == known + listOfNotNull("bind_pk_sha256".takeIf { renews && it in query })) {
            "The server refuses ${query.keys}"
        }
        val outcome = if (error != null) {
            "error" to error
        } else {
            "code" to "code ${++made}".also { codes[it] = Code(query.getValue("code_challenge"), query["bind_pk_sha256"]) }
        }
        val fields = listOf(outcome) + named.map { "iss" to it } + ("state" to query.getValue("state"))
        return "${query["redirect_uri"]}?" + fields.joinToString("&") { (name, value) ->
            "$name=${URLEncoder.encode(value, "UTF-8").replace("+", "%20")}"
        }
    }

    suspend fun fetch(request: AccountHttpRequest): AccountHttpResponse {
        val answer = runCatching { take(request) }
        if (latencyMs > 0L) delay(latencyMs)
        if (heldKind == "${request.method} ${URI(request.url).path}") gate.await()
        return answer.getOrThrow()
    }

    private fun take(request: AccountHttpRequest): AccountHttpResponse {
        val name = "${request.method} ${URI(request.url).path}"
        val body = request.body ?: ByteArray(0)
        val isForm = request.headers["Content-Type"] == "application/x-www-form-urlencoded"
        val form = if (isForm) parse(body.decodeToString()) else emptyMap()
        val bearer = request.headers["Authorization"]?.removePrefix("Bearer ")
        // One that hangs has to end while the token can still be sent again.
        if (SessionKey.HEADER in request.headers) check(request.timeoutMs == 15_000L)
        calls += Call(
            name = name,
            at = seconds() - startedAt,
            form = form,
            bearer = bearer,
            proof = request.headers[SessionKey.HEADER],
            json = if (isForm || body.isEmpty()) null else YuyuJson.parseToJsonElement(body.decodeToString()),
        )
        val fault = blackout ?: if (form["grant_type"] == "refresh_token") faults.removeFirstOrNull() ?: outage else null
        return when (fault) {
            is Fault.Unreachable -> throw IOException("connect refused")
            is Fault.Kept -> throw fault.why
            is Fault.Reply -> reply(fault.status, fault.body, fault.headers)
            is Fault.Lost -> {
                answer(name, form, body, bearer, request)
                throw IOException("connection reset")
            }
            is Fault.Broken -> {
                answer(name, form, body, bearer, request)
                refusal(503, "server_error")
            }
            null -> answer(name, form, body, bearer, request)
        }
    }

    private fun answer(
        name: String,
        form: Map<String, String>,
        body: ByteArray,
        bearer: String?,
        request: AccountHttpRequest,
    ): AccountHttpResponse {
        when (name) {
            "GET /api/v1/instance" -> return discovery(renews, origin = origin).let { reply(it.status, it.body) }
            "POST /api/oauth/token" ->
                return if (form["grant_type"] == "refresh_token") renew(form, body, request) else exchange(form, body, request)
            "POST /api/oauth/revoke" -> {
                val token = form["token"].orEmpty()
                val signIn = number(token)?.let { refreshes[it]?.signIn } ?: accesses[token]?.signIn
                signIns[signIn]?.let { it.over = it.over ?: "signed_out" }
                return reply(200, "")
            }
        }
        val access = accesses[bearer.orEmpty()]?.takeIf { it.until > seconds() }
        val signIn = access?.let { signIns.getValue(it.signIn) }?.takeIf { it.over == null }
            ?: return refusal(401, "invalid_token")
        return when (name) {
            "GET /api/v1/me" ->
                reply(200, """{"instanceId":"$ID","account":{"id":"${signIn.account}","instanceAdmin":false}}""")
            "GET /api/v1/me/clients" -> reply(200, """{"clients":[]}""")
            "PATCH /api/v1/me/clients/current" -> reply(200, "{}")
            else -> refusal(404, "not_found")
        }
    }

    private fun exchange(form: Map<String, String>, body: ByteArray, request: AccountHttpRequest): AccountHttpResponse {
        val code = codes[form["code"].orEmpty()]
        val challenge = Base64Url.encode(CryptoPrimitives.sha256(form["code_verifier"].orEmpty().toByteArray()))
        if (code == null || code.challenge != challenge) return refusal(400, "invalid_grant", "expired")
        val key = code.fingerprint?.let { fingerprint ->
            val key = Base64.getDecoder().decode(form["bind_pk"].orEmpty())
            if (Base64Url.encode(CryptoPrimitives.sha256(key)) != fingerprint) return proofRefusal("signature")
            refuse(request, body, key)?.let { return it }
            key
        }
        check(key != null || "bind_pk" !in form)
        codes.remove(form["code"])
        val number = ++made
        signIns[number] = SignIn(account, key, endsAt = seconds() + MAX_AGE_SECONDS)
        return reply(200, tokens(number, renewable = key != null && canRenew))
    }

    private fun renew(form: Map<String, String>, body: ByteArray, request: AccountHttpRequest): AccountHttpResponse {
        val sent = number(form["refresh_token"].orEmpty())
        val token = refreshes[sent] ?: return refusal(400, "invalid_grant", "expired")
        val signIn = signIns.getValue(token.signIn)
        signIn.over?.let { return refusal(400, "invalid_grant", it) }
        val usedAt = token.usedAt
        if (usedAt != null && (refreshes[token.next]?.usedAt != null || seconds() - usedAt >= RESEND_SECONDS)) {
            signIn.over = "refresh_token_reused"
            return refusal(400, "invalid_grant", "refresh_token_reused")
        }
        if (seconds() >= signIn.endsAt) return refusal(400, "invalid_grant", "expired")
        refuse(request, body, checkNotNull(signIn.key))?.let { return it }
        if (!Regex("\\d+\\.\\d+\\.\\d+").matches(form["client_version"].orEmpty())) return refusal(400, "invalid_request")
        // What a lost answer carried counts no more next to what replaces it.
        token.next?.let {
            refreshes.remove(it)
            accesses.remove("yca_$it")
        }
        val given = tokens(token.signIn, renewable = true)
        token.usedAt = usedAt ?: seconds()
        token.next = made
        return reply(200, given)
    }

    private fun tokens(signIn: Int, renewable: Boolean): String {
        val number = ++made
        val left = signIns.getValue(signIn).endsAt - seconds()
        val lifetime = minOf(accessLasts, left)
        accesses["yca_$number"] = Access(signIn, until = seconds() + lifetime)
        val access = """"access_token":"yca_$number","token_type":"Bearer","expires_in":$lifetime"""
        if (!renewable) return "{$access}"
        refreshes[number] = Refresh(signIn)
        return """{$access,"refresh_token":"${refreshToken(number)}","session_expires_in":${signInLasts ?: left}}"""
    }

    /** Why a request is not proven to come from the holder of [key] just now. */
    private fun refuse(request: AccountHttpRequest, body: ByteArray, key: ByteArray): AccountHttpResponse? {
        val parts = request.headers[SessionKey.HEADER].orEmpty().split('.').map { Base64.getDecoder().decode(it) }
        if (parts.size != 2) return proofRefusal("signature")
        val (payload, signature) = parts
        if (!TeamSuite.verify(key, "yuyu-instance/v1/session-proof\u0000".toByteArray() + payload, signature)) {
            return proofRefusal("signature")
        }
        val fields = (TeamCbor.decode(payload, allowText = true) as CborMap).entries
        val expected = mapOf(
            0 to CborBytes(ID.replace("-", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()),
            1 to CborText(request.method),
            2 to CborText(URI(request.url).path),
            3 to CborBytes(CryptoPrimitives.sha256(body)),
        )
        if (fields.size != 6 || expected.any { fields[it.key] != it.value }) return proofRefusal("signature")
        if (abs((fields.getValue(4) as CborUint).value - seconds()) > 120) return proofRefusal("clock_skew")
        val nonce = (fields.getValue(5) as CborBytes).value
        check(nonce.size == 16)
        return if (nonces.add(Base64Url.encode(nonce))) null else proofRefusal("replayed")
    }

    private fun proofRefusal(reason: String): AccountHttpResponse {
        val time = if (reason == "clock_skew") ""","serverTime":${seconds()}""" else ""
        return reply(400, """{"error":"invalid_session_proof","reason":"$reason"$time}""")
    }

    companion object {
        const val ID = "7f3a21c9-4e82-4b10-9c3d-0123456789ab"
        const val ORIGIN = "https://yuyu.shanque.example"
        const val MAX_AGE_SECONDS = 604_800L

        /** How long the server takes a used refresh token again, for an app that missed the answer. */
        const val RESEND_SECONDS = 30L

        fun refusal(status: Int, error: String, reason: String? = null, retryAfter: Int? = null): AccountHttpResponse =
            fault(status, error, reason, retryAfter).let { reply(it.status, it.body, it.headers) }

        fun fault(status: Int, error: String, reason: String? = null, retryAfter: Int? = null): Fault.Reply = Fault.Reply(
            status,
            """{"error":"$error"${reason?.let { ""","reason":"$it"""" }.orEmpty()}}""",
            retryAfter?.let { mapOf("retry-after" to "$it") }.orEmpty(),
        )

        /** What a server says of itself to anyone who asks. */
        fun discovery(renews: Boolean, id: String = ID, origin: String = ORIGIN): Fault.Reply = Fault.Reply(
            200,
            """
                {
                  "schemaVersion": 1,
                  "instanceId": "$id",
                  "mode": "self-hosted",
                  "name": "Shanque",
                  "identityProviders": [{"type":"oidc","issuer":"https://sso.shanque.example","start":"/api/auth/oidc/start"}],
                  "endpoints": {"account":"$origin","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
                  "minimumClientVersion": "0.1.0",
                  "modules": ["account"],
                  "egress": "internal",
                  "recovery": "members-only"
                  ${if (renews) ""","session":{"renewal":"idp","accessTtlSeconds":900}""" else ""}
                }
            """.trimIndent(),
        )

        private fun reply(status: Int, body: String, headers: Map<String, String> = emptyMap()) =
            AccountHttpResponse(status, body.toByteArray(), headers + ("x-request-id" to "0190f3a4-0000-7000-8000-000000000001"))

        /** With everything in it that a form has to escape. */
        private fun refreshToken(number: Int) = "ycr_$number+/%=&"

        /** Null for anything that is not a refresh token to the letter. */
        private fun number(token: String): Int? =
            token.removePrefix("ycr_").takeWhile { it.isDigit() }.toIntOrNull()?.takeIf { refreshToken(it) == token }

        private fun parse(form: String): Map<String, String> = form.split('&').associate { field ->
            val (name, value) = field.split('=', limit = 2).map { URLDecoder.decode(it, "UTF-8") }
            name to value
        }
    }
}
