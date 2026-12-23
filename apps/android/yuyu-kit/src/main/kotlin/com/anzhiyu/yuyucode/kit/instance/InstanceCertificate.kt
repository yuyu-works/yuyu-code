package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import kotlinx.serialization.Serializable
import java.security.MessageDigest
import java.util.Date
import java.util.Locale

/** How the client trusts a server's TLS certificate. */
@Serializable
enum class CertificateTrustKind {
    /** Validated by the OS / company managed CA store and baseline-pinned to detect replacement. */
    SYSTEM_CA,

    /** Self-signed or private-CA leaf explicitly verified out-of-band and pinned to this instance/host only. */
    PINNED_SELF_SIGNED,
}

/** Observed leaf TLS certificate details from a server handshake. */
@Serializable
data class CertificateInfo(
    val host: String,
    val port: Int,
    /** Lowercase 64-char hex SHA-256 of the leaf X.509 DER certificate. */
    val fingerprintSha256: String,
    /** Base64url SHA-256 of the leaf X.509 SubjectPublicKeyInfo. */
    val spkiPinSha256: String,
    val subject: String,
    val issuer: String,
    val sanDnsNames: List<String> = emptyList(),
    val notBeforeMs: Long,
    val notAfterMs: Long,
    val systemTrusted: Boolean,
    val hostnameMatches: Boolean,
) {
    /** Two formatted 8-group lines of 4 hex chars matching the team edition review design. */
    val fingerprintLines: List<String>
        get() = FingerprintFormat.formatLines(fingerprintSha256)

    /** Readable single-line issuer common name when present, else the full DN. */
    val issuerDisplayName: String
        get() = FingerprintFormat.extractCommonName(issuer) ?: issuer

    /** Readable single-line subject common name or first SAN. */
    val subjectDisplayName: String
        get() = sanDnsNames.firstOrNull()
            ?: FingerprintFormat.extractCommonName(subject)
            ?: subject

    /**
     * What "Copy details" on the certificate page puts on the clipboard, for a message to IT. It
     * carries [FingerprintFormat.COPIED_FROM_PAGE_MARK], or pasting it back would pass the check.
     */
    fun copyText(): String = buildString {
        appendLine(FingerprintFormat.COPIED_FROM_PAGE_MARK)
        appendLine("Host: $host")
        appendLine("Subject: $subject")
        appendLine("Issuer: $issuer")
        appendLine("SHA-256: $fingerprintSha256")
        append("Valid: ${Date(notBeforeMs)} - ${Date(notAfterMs)}")
    }
}

/** Persisted user-confirmed trust record bound strictly to one instance and host authority. */
@Serializable
data class CertificateTrustRecord(
    val trustKind: CertificateTrustKind,
    val host: String,
    val fingerprintSha256: String,
    val spkiPinSha256: String,
    val subject: String,
    val issuer: String,
    val sanDnsNames: List<String> = emptyList(),
    val notBeforeMs: Long,
    val notAfterMs: Long,
    val confirmedAtMs: Long,
) {
    val fingerprintLines: List<String>
        get() = FingerprintFormat.formatLines(fingerprintSha256)

    val issuerDisplayName: String
        get() = FingerprintFormat.extractCommonName(issuer) ?: issuer

    /** True when [observed] has the exact same DER fingerprint and SPKI pin. */
    fun matchesObserved(observed: CertificateInfo): Boolean =
        FingerprintFormat.compareConstantTime(fingerprintSha256, observed.fingerprintSha256) &&
            FingerprintFormat.compareConstantTime(spkiPinSha256, observed.spkiPinSha256)

    companion object {
        fun fromObserved(
            observed: CertificateInfo,
            hostAuthority: String,
            confirmedAtMs: Long,
        ): CertificateTrustRecord = CertificateTrustRecord(
            trustKind = if (observed.systemTrusted) {
                CertificateTrustKind.SYSTEM_CA
            } else {
                CertificateTrustKind.PINNED_SELF_SIGNED
            },
            host = hostAuthority,
            fingerprintSha256 = observed.fingerprintSha256.lowercase(Locale.ROOT),
            spkiPinSha256 = observed.spkiPinSha256,
            subject = observed.subject,
            issuer = observed.issuer,
            sanDnsNames = observed.sanDnsNames,
            notBeforeMs = observed.notBeforeMs,
            notAfterMs = observed.notAfterMs,
            confirmedAtMs = confirmedAtMs,
        )
    }
}

/** Hard certificate errors that cannot be bypassed (no "ignore certificate error" option). */
enum class CertificateProblem {
    HOSTNAME_MISMATCH,
    EXPIRED,
    NOT_YET_VALID,
    INVALID_FINGERPRINT,
}

/** Result of comparing an observed server certificate against any previously confirmed trust record. */
sealed class CertificateComparison {
    data object FirstTrust : CertificateComparison()
    data object MatchesPrevious : CertificateComparison()
    data class Changed(val previous: CertificateTrustRecord) : CertificateComparison()
}

/** Result of comparing an IT-provided fingerprint input against the observed leaf certificate. */
enum class FingerprintMatchResult {
    EMPTY,
    INVALID_FORMAT,

    /** The text is what this app copied from its own page, so it says nothing about the server. */
    COPIED_FROM_PAGE,
    MATCH,
    MISMATCH,
}

/** Full pure decision from evaluating a server's certificate against validity rules and prior trust. */
data class CertificateEvaluation(
    val certificate: CertificateInfo,
    val problems: List<CertificateProblem>,
    val comparison: CertificateComparison,
    /**
     * True when the user must paste/enter the independent IT fingerprint and match it exactly
     * before trusting: always required for self-signed / untrusted-CA certificates or when a
     * previously trusted certificate changed unexpectedly.
     */
    val requiresFingerprintConfirmation: Boolean,
) {
    /** True when no hard TLS defect (hostname mismatch, expired, not yet valid) blocks trust. */
    val isTechnicallyValid: Boolean
        get() = problems.isEmpty()

    /** True when the certificate differs from what was previously trusted for this server. */
    val isChangedFromPrevious: Boolean
        get() = comparison is CertificateComparison.Changed

    /** True when the user is allowed to confirm trust given [userFingerprintInput]. */
    fun canConfirmTrust(userFingerprintInput: String?): Boolean {
        if (!isTechnicallyValid) return false
        if (!requiresFingerprintConfirmation) return true
        return FingerprintFormat.compareUserInput(userFingerprintInput, certificate.fingerprintSha256) ==
            FingerprintMatchResult.MATCH
    }

    /** True when a valid certificate can be used immediately without prompting again. */
    val canProceedSilently: Boolean
        get() = isTechnicallyValid && comparison == CertificateComparison.MatchesPrevious
}

/** Pure certificate evaluation and SHA-256 fingerprint formatting/comparison helpers. */
object CertificateVerifier {
    /**
     * Evaluates [observed] at [nowMs] against [previousTrust]:
     * - Rejects hostname mismatches, expired certificates, not-yet-valid certificates, and malformed hashes.
     * - Flags any fingerprint or SPKI change relative to [previousTrust] as [CertificateComparison.Changed].
     * - Requires explicit out-of-band fingerprint matching whenever the cert is not system-trusted
     *   or changed from a previously confirmed record.
     */
    fun evaluate(
        observed: CertificateInfo,
        previousTrust: CertificateTrustRecord?,
        nowMs: Long,
    ): CertificateEvaluation {
        val problems = ArrayList<CertificateProblem>(3)
        if (!FingerprintFormat.isValidSha256Hex(observed.fingerprintSha256) || observed.spkiPinSha256.isBlank()) {
            problems.add(CertificateProblem.INVALID_FINGERPRINT)
        }
        if (!observed.hostnameMatches) {
            problems.add(CertificateProblem.HOSTNAME_MISMATCH)
        }
        if (nowMs < observed.notBeforeMs) {
            problems.add(CertificateProblem.NOT_YET_VALID)
        } else if (nowMs > observed.notAfterMs) {
            problems.add(CertificateProblem.EXPIRED)
        }

        val comparison = when {
            previousTrust == null -> CertificateComparison.FirstTrust
            previousTrust.matchesObserved(observed) -> CertificateComparison.MatchesPrevious
            else -> CertificateComparison.Changed(previousTrust)
        }

        val requiresFingerprint = when (comparison) {
            CertificateComparison.MatchesPrevious -> false
            is CertificateComparison.Changed -> true
            CertificateComparison.FirstTrust -> !observed.systemTrusted
        }
        return CertificateEvaluation(
            certificate = observed,
            problems = problems,
            comparison = comparison,
            requiresFingerprintConfirmation = requiresFingerprint,
        )
    }
}

/** Formatting and constant-time comparison utilities for X.509 SHA-256 fingerprints. */
object FingerprintFormat {
    /** Marks text copied together with the fingerprint a server sent. Every client writes and refuses the same mark. */
    const val COPIED_FROM_PAGE_MARK: String = "yuyu-code:fingerprint-from-server"

    private val HEX_64 = Regex("^[0-9a-f]{64}$")
    private val CN_REGEX = Regex("(?:^|,\\s*)CN=([^,]+)")

    /** Computes lowercase 64-char hex SHA-256 fingerprint of raw X.509 DER bytes. */
    fun sha256Hex(derBytes: ByteArray): String =
        HexCodec.encode(CryptoPrimitives.sha256(derBytes))

    fun isValidSha256Hex(hex: String?): Boolean =
        hex != null && HEX_64.matches(hex.lowercase(Locale.ROOT))

    /**
     * Formats a 64-character SHA-256 hex digest into two lines of eight 4-character hex groups:
     * `b1d4 0e97 6c2f 83a5 1c7a 08f2 5db3 e6c1`
     * `4a90 72ee 3f18 c5d7 b06a 29e4 81fd 570c`
     */
    fun formatLines(hex: String): List<String> {
        val clean = normalizeInput(hex) ?: return listOf(hex)
        val groups = clean.chunked(4)
        return listOf(
            groups.subList(0, 8).joinToString(" "),
            groups.subList(8, 16).joinToString(" "),
        )
    }

    /** Formats a 64-character SHA-256 hex digest into a single spaced string for clipboard / speech. */
    fun formatSpaced(hex: String): String = formatLines(hex).joinToString(" ")

    /** Formats a valid 64-character hex digest into 4-character lowercase groups for display after paste. */
    fun formatGrouped(raw: String): String {
        val clean = normalizeInput(raw) ?: return raw
        return clean.chunked(4).joinToString(" ")
    }

    /**
     * What a fingerprint field keeps of what was typed or pasted into it: only the digits, once a
     * fingerprint or a part of one can be made out, and otherwise the text as it is.
     */
    fun cleanTyped(raw: String): String {
        if (isCopiedFromPage(raw)) return raw
        normalizeInput(raw)?.let { return it }
        val digits = raw.filterNot { it.isWhitespace() || it == ':' || it == '-' }.lowercase(Locale.ROOT)
        return if (digits.all { it in '0'..'9' || it in 'a'..'f' }) digits else raw
    }

    private val OPENSSL_PREFIX_REGEX = Regex("""^(?:sha-?256\s+)?fingerprint\s*[:=]\s*""", RegexOption.IGNORE_CASE)
    private val CONFIG_FINGERPRINT_FIELD_REGEX = Regex(
        """(?:"(?:sha256|fingerprint|certfingerprint|certificate_sha256|certificatesha256)"|(?:sha-?256(?:\s+fingerprint)?|fingerprint|certfingerprint))\s*[:=]\s*"?([0-9a-fA-F:\-\s]{64,120})"?""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Normalizes an IT-provided fingerprint string: extracts SHA-256 fingerprints from plain hex,
     * `sha256:` / `SHA256 Fingerprint=...` (OpenSSL), or JSON/key-value setup text from IT,
     * strips whitespace/colons/hyphens, lowercases, and validates exact 64 hex characters.
     */
    fun normalizeInput(raw: String?): String? {
        if (raw == null) return null
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        extractHex64(trimmed)?.let { return it }
        // Try OpenSSL / JSON / key-value setup text formats from IT (e.g. QR payload or setup message).
        for (match in CONFIG_FINGERPRINT_FIELD_REGEX.findAll(trimmed)) {
            val candidate = match.groupValues.getOrNull(1)?.trim() ?: continue
            extractHex64(candidate)?.let { return it }
        }
        return null
    }

    private fun extractHex64(raw: String): String? {
        var text = raw.trim()
        if (text.isEmpty()) return null
        text = OPENSSL_PREFIX_REGEX.replaceFirst(text, "").trim()
        val lower = text.lowercase(Locale.ROOT)
        text = when {
            lower.startsWith("sha-256:") -> lower.removePrefix("sha-256:")
            lower.startsWith("sha256:") -> lower.removePrefix("sha256:")
            lower.startsWith("sha-256=") -> lower.removePrefix("sha-256=")
            lower.startsWith("sha256=") -> lower.removePrefix("sha256=")
            else -> lower
        }
        val sb = StringBuilder(64)
        for (ch in text) {
            when {
                ch.isWhitespace() || ch == ':' || ch == '-' -> continue
                ch in '0'..'9' || ch in 'a'..'f' -> sb.append(ch)
                else -> return null
            }
        }
        val candidate = sb.toString()
        return candidate.takeIf { HEX_64.matches(it) }
    }

    fun isCopiedFromPage(raw: String): Boolean = raw.contains(COPIED_FROM_PAGE_MARK, ignoreCase = true)

    /** Constant-time equality over UTF-8 strings (case-normalized by caller for hex). */
    fun compareConstantTime(left: String, right: String): Boolean =
        MessageDigest.isEqual(
            left.toByteArray(Charsets.UTF_8),
            right.toByteArray(Charsets.UTF_8),
        )

    /** Compares user-entered IT fingerprint text against the observed certificate's hex SHA-256. */
    fun compareUserInput(rawInput: String?, expectedHex: String): FingerprintMatchResult {
        if (rawInput.isNullOrBlank()) return FingerprintMatchResult.EMPTY
        if (isCopiedFromPage(rawInput)) return FingerprintMatchResult.COPIED_FROM_PAGE
        val normalizedExpected = normalizeInput(expectedHex) ?: return FingerprintMatchResult.INVALID_FORMAT
        val normalizedInput = normalizeInput(rawInput) ?: return FingerprintMatchResult.INVALID_FORMAT
        return if (compareConstantTime(normalizedInput, normalizedExpected)) {
            FingerprintMatchResult.MATCH
        } else {
            FingerprintMatchResult.MISMATCH
        }
    }

    /** Extracts a readable CN value from an RFC 2253 X.500 principal string when available. */
    fun extractCommonName(principal: String): String? =
        CN_REGEX.find(principal)?.groupValues?.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }

    /** Builds a short display label for an instance UUID (e.g. `7F3A-21C9`). */
    fun shortInstanceCode(instanceId: String): String {
        val hex = instanceId.filter { it.isLetterOrDigit() }.uppercase(Locale.ROOT)
        return when {
            hex.length >= 8 -> "${hex.substring(0, 4)}-${hex.substring(4, 8)}"
            hex.isNotEmpty() -> hex
            else -> instanceId
        }
    }
}
