package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountService

/**
 * Helper for 8-character short pairing codes (such as `K7M9-P4X2`) backed by the Kettu account
 * service. Short codes resolve to a standard `https://kettu.sh/pair#...` link and still require
 * the Noise IKpsk1 handshake and explicit 6-digit verification code confirmation on the host.
 */
object ShortPairingCode {
    /** Unambiguous uppercase alphabet matching the account service (excludes 0, O, 1, I, L). */
    const val ALPHABET: String = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

    /** Raw character count excluding the display hyphen. */
    const val LENGTH: Int = 8

    private const val TIMEOUT_MS: Long = 8_000L
    private val allowedChars: Set<Char> = ALPHABET.toSet()
    private val json = Json { ignoreUnknownKeys = true }

    enum class RedeemFailure {
        INVALID,
        NOT_FOUND,
        RATE_LIMITED,
        UNREACHABLE,
    }

    sealed class RedeemResult {
        data class Ok(val code: PairingCode, val link: String) : RedeemResult()
        data class Failed(val reason: RedeemFailure) : RedeemResult()
    }

    /**
     * Normalizes a user-entered 8-character short pairing code into `XXXX-XXXX` format, ignoring
     * case, whitespace, and hyphens, or returns null when invalid.
     */
    fun normalize(raw: String): String? {
        val upper = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFKC).trim().uppercase()
        val sb = StringBuilder(LENGTH)
        for (ch in upper) {
            if (ch.isWhitespace() || ch == '-' || ch in '\u2010'..'\u2015' || ch == '\u2212' || ch == '\u30FC') continue
            if (ch !in allowedChars) return null
            sb.append(ch)
        }
        if (sb.length != LENGTH) return null
        return "${sb.substring(0, 4)}-${sb.substring(4)}"
    }

    /** Exchanges an 8-character short pairing code for its underlying [PairingCode]. */
    suspend fun redeem(
        rawCode: String,
        baseUrl: String = AccountService.PRODUCTION_URL,
        fetcher: AccountHttpFetcher = AccountService.defaultFetcher,
    ): RedeemResult {
        val normalized = normalize(rawCode) ?: return RedeemResult.Failed(RedeemFailure.INVALID)
        val url = "${baseUrl.trimEnd('/')}/api/v1/pairing-codes/redeem"
        val body = buildJsonObject { put("code", normalized) }.toString().toByteArray(Charsets.UTF_8)
        val response = try {
            fetcher.fetch(
                AccountHttpRequest(
                    method = "POST",
                    url = url,
                    body = body,
                    contentType = "application/json",
                    timeoutMs = TIMEOUT_MS,
                ),
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            return RedeemResult.Failed(RedeemFailure.UNREACHABLE)
        }

        return when (response.statusCode) {
            200 -> {
                val link = runCatching {
                    val obj = json.parseToJsonElement(response.body.toString(Charsets.UTF_8)) as? JsonObject
                    obj?.get("link")?.jsonPrimitive?.contentOrNull
                }.getOrNull()
                val parsed = link?.let { PairingCode.parseLink(it) }
                if (link != null && parsed != null) {
                    RedeemResult.Ok(code = parsed, link = link)
                } else {
                    RedeemResult.Failed(RedeemFailure.UNREACHABLE)
                }
            }
            400 -> RedeemResult.Failed(RedeemFailure.INVALID)
            404 -> RedeemResult.Failed(RedeemFailure.NOT_FOUND)
            429 -> RedeemResult.Failed(RedeemFailure.RATE_LIMITED)
            else -> RedeemResult.Failed(RedeemFailure.UNREACHABLE)
        }
    }
}
