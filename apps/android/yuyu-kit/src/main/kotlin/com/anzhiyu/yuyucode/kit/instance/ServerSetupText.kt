package com.anzhiyu.yuyucode.kit.instance

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI
import java.net.URLDecoder

/**
 * What a company's IT hands out to add its server, as a message or in a QR code: the address, the
 * certificate's fingerprint, or both. The JSON and `yuyu://server` forms are those of
 * `parseServerConfigImport` in the desktop's `src/shared/instances/protocol.ts`.
 */
data class ServerSetupText(
    val origin: String?,
    /** 64 lowercase hex digits. */
    val fingerprintSha256: String?,
) {
    companion object {
        private const val MAX_LENGTH = 8192
        private val ORIGIN_KEYS = listOf("origin", "url", "server")
        private val FINGERPRINT_KEYS = listOf("fingerprint", "sha256", "certificateSha256", "certFingerprint")
        private val SETUP_LINK = Regex("^yuyu://server(?:/add)?/?\\?", RegexOption.IGNORE_CASE)
        private val WEB_ADDRESS = Regex("https://[^\\s,;\"'<>()\uFF0C\u3002\uFF1B\uFF08\uFF09]+", RegexOption.IGNORE_CASE)
        private val FINGERPRINT = Regex("(?<![0-9a-fA-F])(?:[0-9a-fA-F][\\s:-]*){64}(?![0-9a-fA-F])")

        /**
         * Reads [raw], which the user pasted or scanned themselves, or returns null when it holds
         * neither an address nor a fingerprint. A field that is there but broken voids the whole text.
         * Text copied from this app's own certificate page never yields a fingerprint.
         */
        fun parse(raw: String): ServerSetupText? {
            val text = raw.trim()
            if (text.isEmpty() || text.length > MAX_LENGTH) return null
            val read = when {
                text.startsWith("{") -> readFields(jsonFields(text) ?: return null)
                SETUP_LINK.containsMatchIn(text) -> readFields(linkFields(text) ?: return null)
                else -> readMessage(text)
            } ?: return null
            val trusted = if (FingerprintFormat.isCopiedFromPage(text)) read.copy(fingerprintSha256 = null) else read
            return trusted.takeIf { it.origin != null || it.fingerprintSha256 != null }
        }

        private fun readFields(fields: Map<String, String>): ServerSetupText? {
            val address = ORIGIN_KEYS.firstNotNullOfOrNull { fields[it] }
            val fingerprint = FINGERPRINT_KEYS.firstNotNullOfOrNull { fields[it] }
            return ServerSetupText(
                origin = address?.let { companyOrigin(it) ?: return null },
                fingerprintSha256 = fingerprint?.let { FingerprintFormat.normalizeInput(it) ?: return null },
            )
        }

        private fun readMessage(text: String): ServerSetupText = ServerSetupText(
            origin = WEB_ADDRESS.findAll(text).firstNotNullOfOrNull { companyOrigin(it.value.trimEnd('.', ':')) },
            // Two different ones leave open which is the server's, so neither is taken.
            fingerprintSha256 = FINGERPRINT.findAll(text)
                .mapNotNull { FingerprintFormat.normalizeInput(it.value) }
                .distinct()
                .toList()
                .singleOrNull(),
        )

        private fun jsonFields(text: String): Map<String, String>? =
            (runCatching { Json.parseToJsonElement(text) }.getOrNull() as? JsonObject)
                ?.mapNotNull { (key, value) -> (value as? JsonPrimitive)?.takeIf { it.isString }?.let { key to it.content } }
                ?.toMap()

        private fun linkFields(text: String): Map<String, String>? =
            runCatching { URI(text).rawQuery }.getOrNull()?.split('&')?.mapNotNull { pair ->
                val value = runCatching { URLDecoder.decode(pair.substringAfter('=', ""), "UTF-8") }.getOrNull()
                value?.takeIf(String::isNotBlank)?.let { pair.substringBefore('=') to it }
            }?.toMap()

        private fun companyOrigin(address: String): String? =
            (InstanceOrigin.normalizeCompanyInput(address) as? CompanyOriginResult.Valid)?.origin
    }
}
