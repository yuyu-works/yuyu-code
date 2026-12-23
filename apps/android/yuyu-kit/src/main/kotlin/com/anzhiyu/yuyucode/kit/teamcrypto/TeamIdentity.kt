package com.anzhiyu.yuyucode.kit.teamcrypto

import java.util.Locale

data class Applicant(
    val instance: ByteArray,
    val team: ByteArray,
    val account: ByteArray,
    val sign: ByteArray,
    val kem: ByteArray,
    val kind: Int,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is Applicant &&
                instance.contentEquals(other.instance) &&
                team.contentEquals(other.team) &&
                account.contentEquals(other.account) &&
                sign.contentEquals(other.sign) &&
                kem.contentEquals(other.kem) &&
                kind == other.kind
            )

    override fun hashCode(): Int {
        var result = instance.contentHashCode()
        result = 31 * result + team.contentHashCode()
        result = 31 * result + account.contentHashCode()
        result = 31 * result + sign.contentHashCode()
        result = 31 * result + kem.contentHashCode()
        result = 31 * result + kind
        return result
    }
}

data class Enrollment(
    val instance: ByteArray,
    val team: ByteArray,
    val account: ByteArray,
    val sign: ByteArray,
    val kem: ByteArray,
    val kind: Int,
    val commitment: ByteArray,
    val request: ByteArray,
    val invite: ByteArray? = null,
    val mac: ByteArray? = null,
) {
    fun applicant(): Applicant = Applicant(instance, team, account, sign, kem, kind)

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is Enrollment &&
                instance.contentEquals(other.instance) &&
                team.contentEquals(other.team) &&
                account.contentEquals(other.account) &&
                sign.contentEquals(other.sign) &&
                kem.contentEquals(other.kem) &&
                kind == other.kind &&
                commitment.contentEquals(other.commitment) &&
                request.contentEquals(other.request) &&
                ((invite == null && other.invite == null) ||
                    (invite != null && other.invite != null && invite.contentEquals(other.invite))) &&
                ((mac == null && other.mac == null) ||
                    (mac != null && other.mac != null && mac.contentEquals(other.mac)))
            )

    override fun hashCode(): Int {
        var result = instance.contentHashCode()
        result = 31 * result + team.contentHashCode()
        result = 31 * result + account.contentHashCode()
        result = 31 * result + sign.contentHashCode()
        result = 31 * result + kem.contentHashCode()
        result = 31 * result + kind
        result = 31 * result + commitment.contentHashCode()
        result = 31 * result + request.contentHashCode()
        result = 31 * result + (invite?.contentHashCode() ?: 0)
        result = 31 * result + (mac?.contentHashCode() ?: 0)
        return result
    }
}

data class ParsedInvite(
    val token: ByteArray,
    val method: Int,
    val secret: ByteArray? = null,
    val anchor: ChainHead? = null,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is ParsedInvite &&
                token.contentEquals(other.token) &&
                method == other.method &&
                ((secret == null && other.secret == null) ||
                    (secret != null && other.secret != null && secret.contentEquals(other.secret))) &&
                anchor == other.anchor
            )

    override fun hashCode(): Int {
        var result = token.contentHashCode()
        result = 31 * result + method
        result = 31 * result + (secret?.contentHashCode() ?: 0)
        result = 31 * result + (anchor?.hashCode() ?: 0)
        return result
    }

    override fun toString(): String =
        "ParsedInvite(method=$method, hasSecret=${secret != null}, anchorSeq=${anchor?.seq})"
}

data class RecoveryKeys(
    val signSeed: ByteArray,
    val secret: ByteArray,
    val sign: ByteArray,
    val kem: ByteArray,
) {
    fun keys(): DeviceKeys = DeviceKeys(sign.copyOf(), kem.copyOf())

    fun clearSecrets() {
        signSeed.fill(0)
        secret.fill(0)
    }

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is RecoveryKeys &&
                signSeed.contentEquals(other.signSeed) &&
                secret.contentEquals(other.secret) &&
                sign.contentEquals(other.sign) &&
                kem.contentEquals(other.kem)
            )

    override fun hashCode(): Int {
        var result = signSeed.contentHashCode()
        result = 31 * result + secret.contentHashCode()
        result = 31 * result + sign.contentHashCode()
        result = 31 * result + kem.contentHashCode()
        return result
    }

    override fun toString(): String = "RecoveryKeys(signLen=${sign.size}, kemLen=${kem.size})"
}

/**
 * What the code on a new device says: its request to be let in, and a secret that is nowhere else. Who
 * answers with the secret has seen the code.
 */
class ScannedRequest(val body: ByteArray, val enrollment: Enrollment, val secret: ByteArray) {
    override fun toString(): String = "ScannedRequest(bodyLen=${body.size})"
}

object TeamIdentity {
    private const val SCAN_PREFIX = "yuyu-team-enroll:"
    private const val SCAN_ANSWER_BYTES = 16
    private const val CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    private const val BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    private val UUIDV4_LOWER_REGEX =
        Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
    private val FIVE_DIGITS_REGEX = Regex("^[0-9]{5}$")
    private val CANONICAL_SEQ_REGEX = Regex("^(0|[1-9][0-9]*)$")

    private fun digits(digest: ByteArray, count: Int): String {
        val parts = ArrayList<String>(count)
        for (i in 0 until count) {
            var n = 0L
            for (j in 0 until 5) {
                n = (n shl 8) or (digest[i * 5 + j].toLong() and 0xFFL)
            }
            parts.add(String.format(Locale.ROOT, "%05d", n % 100000L))
        }
        return parts.joinToString(" ")
    }

    fun fingerprint(keys: DeviceKeys): String =
        digits(TeamSuite.digest("fingerprint", keys.sign, keys.kem), 6)

    fun nonceCommit(nonce: ByteArray): ByteArray =
        TeamSuite.digest("sas-commit", TeamSuite.requireSize(nonce, 16))

    fun signEnrollment(e: Enrollment, seed: ByteArray): SignedRecord {
        val record = TeamSuite.signBody(
            "enroll-request",
            TeamCbor.fields(
                CborBytes(e.instance),
                CborBytes(e.team),
                CborBytes(e.account),
                CborBytes(e.sign),
                CborBytes(e.kem),
                CborUint(e.kind.toLong()),
                CborBytes(e.commitment),
                CborBytes(e.request),
                e.invite?.let { CborBytes(it) },
                e.mac?.let { CborBytes(it) },
            ),
            seed,
        )
        verifyEnrollment(record)
        return record
    }

    fun verifyEnrollment(record: SignedRecord): Enrollment {
        val enrollment = readEnrollment(record.body)
        protocolCheck(
            TeamSuite.verify(enrollment.sign, TeamSuite.message("enroll-request", record.body), record.signature),
            ProtocolReason.INVALID_SIGNATURE,
        )
        return enrollment
    }

    /** What a request says, before anything proves whose it is. */
    private fun readEnrollment(body: ByteArray): Enrollment {
        val m = TeamCbor.map(
            TeamCbor.decode(body),
            intArrayOf(0, 1, 2, 3, 4, 5, 6, 7),
            intArrayOf(8, 9),
        )
        protocolCheck(!m.containsKey(9) || m.containsKey(8))
        val k = TeamSuite.keys(m[3], m[4])
        return Enrollment(
            instance = TeamCbor.bytes(m[0], 16),
            team = TeamCbor.bytes(m[1], 16),
            account = TeamCbor.bytes(m[2], 16),
            sign = k.sign,
            kem = k.kem,
            kind = TeamCbor.uint(m[5], 1, 2).toInt(),
            commitment = TeamCbor.bytes(m[6], 32),
            request = TeamSuite.uuid(m[7]),
            invite = if (m.containsKey(8)) TeamCbor.bytes(m[8], 16) else null,
            mac = if (m.containsKey(9)) TeamCbor.bytes(m[9], 32) else null,
        )
    }

    /** The code a new device shows. It is only for the eyes of an approved device. */
    fun scanCode(body: ByteArray, secret: ByteArray): String =
        SCAN_PREFIX + encodeBase64UrlUnpadded(body) + "." + encodeBase64UrlUnpadded(TeamSuite.requireSize(secret, 16))

    /** Reads a scanned code. What it says is still to be compared with the request the server has. */
    fun parseScanCode(input: String): ScannedRequest {
        protocolCheck(input.startsWith(SCAN_PREFIX))
        val parts = input.substring(SCAN_PREFIX.length).split('.')
        protocolCheck(parts.size == 2)
        val body = decodeCanonicalBase64Url(parts[0], parts[0].length * 6 / 8)
        return ScannedRequest(body, readEnrollment(body), decodeCanonicalBase64Url(parts[1], 16))
    }

    /** Shows the device that made the code that [approver] has seen it. The same every time. */
    fun scanAnswer(enrollment: Enrollment, secret: ByteArray, approver: DeviceKeys): ByteArray {
        val key = TeamSuite.derive(TeamSuite.requireSize(secret, 16), "scan-key")
        try {
            val payload = TeamCbor.encode(
                TeamCbor.fields(
                    CborBytes(TeamSuite.requireSize(enrollment.instance, 16)),
                    CborBytes(TeamSuite.requireSize(enrollment.team, 16)),
                    CborBytes(TeamSuite.uuid(CborBytes(enrollment.request))),
                    CborBytes(TeamSuite.requireSize(enrollment.account, 16)),
                    CborArray(listOf(CborBytes(enrollment.sign), CborBytes(enrollment.kem))),
                    CborArray(listOf(CborBytes(approver.sign), CborBytes(approver.kem))),
                ),
            )
            return TeamSuite.hmacSha256(key, TeamSuite.message("scan-mac", payload)).copyOfRange(0, SCAN_ANSWER_BYTES)
        } finally {
            key.fill(0)
        }
    }

    fun safetyCode(
        enrollment: Enrollment,
        reveal: ByteArray,
        approver: DeviceKeys,
        locked: ByteArray,
        challenge: ByteArray,
    ): String {
        val commit = nonceCommit(reveal)
        TeamSuite.requireSize(locked, 16)
        protocolCheck(
            TeamSuite.equalConstantTime(commit, enrollment.commitment) &&
                TeamSuite.equalConstantTime(locked, challenge),
            ProtocolReason.INVALID_SIGNATURE,
        )
        TeamSuite.keys(CborBytes(approver.sign), CborBytes(approver.kem))
        val context = TeamCbor.encode(
            TeamCbor.fields(
                CborBytes(enrollment.instance),
                CborBytes(enrollment.team),
                CborBytes(enrollment.account),
                CborArray(listOf(CborBytes(enrollment.sign), CborBytes(enrollment.kem), CborBytes(reveal))),
                CborArray(listOf(CborBytes(approver.sign), CborBytes(approver.kem), CborBytes(locked))),
            ),
        )
        return digits(TeamSuite.digest("sas", context), 3)
    }

    fun confirmCode(code: String, groups: List<String>) {
        protocolCheck(
            groups.size == 3 &&
                groups.all { FIVE_DIGITS_REGEX.matches(it) } &&
                TeamSuite.equalConstantTime(
                    groups.joinToString(" ").toByteArray(Charsets.UTF_8),
                    code.toByteArray(Charsets.UTF_8),
                ),
            ProtocolReason.INVALID_SIGNATURE,
        )
    }

    fun enrollMac(applicant: Applicant, invite: ByteArray, secret: ByteArray): ByteArray {
        val key = TeamSuite.derive(TeamSuite.requireSize(secret, 16), "enroll-key")
        try {
            val payload = TeamCbor.encode(
                TeamCbor.fields(
                    CborBytes(TeamSuite.requireSize(applicant.instance, 16)),
                    CborBytes(TeamSuite.requireSize(applicant.team, 16)),
                    CborBytes(TeamSuite.requireSize(invite, 16)),
                    CborBytes(TeamSuite.requireSize(applicant.account, 16)),
                    CborBytes(TeamSuite.requireSize(applicant.sign, 32)),
                    CborBytes(TeamSuite.requireSize(applicant.kem, 32)),
                    CborUint(applicant.kind.toLong().also { protocolCheck(it in 1L..2L) }),
                ),
            )
            return TeamSuite.hmacSha256(key, TeamSuite.message("enroll-mac", payload))
        } finally {
            key.fill(0)
        }
    }

    fun verifyInvite(enrollment: Enrollment, invite: ByteArray, target: ByteArray, secret: ByteArray) {
        val enrollInvite = enrollment.invite
        val enrollMacValue = enrollment.mac
        protocolCheck(
            enrollInvite != null &&
                enrollMacValue != null &&
                TeamSuite.equalConstantTime(enrollInvite, invite) &&
                TeamSuite.equalConstantTime(target, enrollment.account) &&
                TeamSuite.equalConstantTime(enrollMacValue, enrollMac(enrollment.applicant(), invite, secret)),
            ProtocolReason.INVALID_SIGNATURE,
        )
    }

    private fun encodeBase64UrlUnpadded(data: ByteArray): String {
        val out = StringBuilder((data.size * 4 + 2) / 3)
        var i = 0
        while (i < data.size) {
            val b0 = data[i++].toInt() and 0xFF
            val has1 = i < data.size
            val b1 = if (has1) data[i++].toInt() and 0xFF else 0
            val has2 = i < data.size
            val b2 = if (has2) data[i++].toInt() and 0xFF else 0
            out.append(BASE64URL_ALPHABET[b0 ushr 2])
            out.append(BASE64URL_ALPHABET[((b0 and 0x03) shl 4) or (b1 ushr 4)])
            if (has1) out.append(BASE64URL_ALPHABET[((b1 and 0x0F) shl 2) or (b2 ushr 6)])
            if (has2) out.append(BASE64URL_ALPHABET[b2 and 0x3F])
        }
        return out.toString()
    }

    private fun decodeCanonicalBase64Url(s: String, expectedByteLen: Int): ByteArray {
        val expectedCharLen = (expectedByteLen * 8 + 5) / 6
        protocolCheck(s.length == expectedCharLen)
        val out = ByteArray(expectedByteLen)
        var outPos = 0
        var buffer = 0
        var bits = 0
        for (ch in s) {
            val value = when (ch) {
                in 'A'..'Z' -> ch.code - 'A'.code
                in 'a'..'z' -> ch.code - 'a'.code + 26
                in '0'..'9' -> ch.code - '0'.code + 52
                '-' -> 62
                '_' -> 63
                else -> throw TeamCryptoException(ProtocolReason.INVALID_FORMAT)
            }
            buffer = (buffer shl 6) or value
            bits += 6
            if (bits >= 8) {
                bits -= 8
                out[outPos++] = ((buffer ushr bits) and 0xFF).toByte()
                buffer = buffer and ((1 shl bits) - 1)
            }
        }
        protocolCheck(outPos == expectedByteLen && encodeBase64UrlUnpadded(out) == s)
        return out
    }

    // Call only in the native client, with an explicitly selected instance.
    fun parseInvite(input: String, instance: String, directed: Boolean): ParsedInvite {
        protocolCheck(UUIDV4_LOWER_REGEX.matches(instance))
        val prefix = "yuyu://team/invite/$instance#"
        return parseInviteCode(if (input.startsWith(prefix)) input.substring(prefix.length) else input, directed)
    }

    /** Reads an invite without what says where it is from. */
    fun parseInviteCode(code: String, directed: Boolean): ParsedInvite {
        val parts = code.split('.')
        val token = decodeCanonicalBase64Url(parts[0], 32)
        if (parts.size == 1) return ParsedInvite(token = token, method = 4)
        protocolCheck(directed && parts.size == 4 && CANONICAL_SEQ_REGEX.matches(parts[2]))
        val seq = parts[2].toLongOrNull()
        protocolCheck(seq != null && seq in 0L..MAX_SAFE_UINT)
        val anchor = ChainHead(seq!!, decodeCanonicalBase64Url(parts[3], 32))
        val secret = decodeCanonicalBase64Url(parts[1], 16)
        return ParsedInvite(token = token, method = 3, secret = secret, anchor = anchor)
    }

    fun recovery(seed: ByteArray, kind: Int): RecoveryKeys {
        protocolCheck(kind in 3..5)
        TeamSuite.requireSize(seed, 32)
        val payload = byteArrayOf(kind.toByte())
        var signSeed: ByteArray? = null
        var secret: ByteArray? = null
        var succeeded = false
        try {
            signSeed = TeamSuite.derive(seed, "recovery/sign", payload)
            secret = TeamSuite.derive(seed, "recovery/kem", payload)
            val result = RecoveryKeys(
                signSeed = signSeed,
                secret = secret,
                sign = TeamSuite.ed25519PublicKey(signSeed),
                kem = TeamSuite.x25519PublicKey(secret),
            )
            succeeded = true
            return result
        } finally {
            if (!succeeded) {
                signSeed?.fill(0)
                secret?.fill(0)
            }
        }
    }

    fun recoveryCode(seed: ByteArray, kind: Int): String {
        protocolCheck(kind == 3 || kind == 4)
        TeamSuite.requireSize(seed, 32)
        val prefix = if (kind == 3) "YTRK" else "YPRK"
        val data = ByteArray(35)
        // 4 prefix chars + 56 Crockford Base32 chars + 14 hyphens = 74 chars.
        val chars = CharArray(74)
        try {
            data[0] = (16 + kind).toByte()
            seed.copyInto(data, 1)
            val checksum = TeamSuite.digestSlice("recovery-code", data, 0, 33)
            data[33] = checksum[0]
            data[34] = checksum[1]

            var pos = 0
            for (ch in prefix) chars[pos++] = ch
            var bits = 0
            var acc = 0
            for (b in data) {
                acc = (acc shl 8) or (b.toInt() and 0xFF)
                bits += 8
                while (bits >= 5) {
                    bits -= 5
                    if (pos % 5 == 4) chars[pos++] = '-'
                    chars[pos++] = CROCKFORD_ALPHABET[(acc ushr bits) and 0x1F]
                    acc = acc and ((1 shl bits) - 1)
                }
            }
            return String(chars, 0, pos)
        } finally {
            data.fill(0)
            chars.fill('\u0000')
        }
    }

    fun decodeCode(input: String, kind: Int): ByteArray {
        protocolCheck(kind == 3 || kind == 4)
        val normalized = CharArray(input.length)
        val data = ByteArray(35)
        try {
            var normLen = 0
            for (ch in input) {
                if (ch == '-' || ch.isWhitespace()) continue
                normalized[normLen++] = if (ch in 'a'..'z') (ch.code - 32).toChar() else ch
            }
            // Online clients must never accept company recovery shares.
            val isCompanyShare = normLen >= 4 &&
                normalized[0] == 'Y' &&
                normalized[1] == 'C' &&
                normalized[2] == 'R' &&
                normalized[3] == 'S'
            protocolCheck(!isCompanyShare, ProtocolReason.OFFLINE_ONLY)
            val expectedPrefix = if (kind == 3) "YTRK" else "YPRK"
            val hasExpectedPrefix = normLen == 60 &&
                normalized[0] == expectedPrefix[0] &&
                normalized[1] == expectedPrefix[1] &&
                normalized[2] == expectedPrefix[2] &&
                normalized[3] == expectedPrefix[3]
            protocolCheck(hasExpectedPrefix)

            var bits = 0
            var acc = 0
            var pos = 0
            for (idx in 4 until normLen) {
                val value = CROCKFORD_ALPHABET.indexOf(normalized[idx])
                protocolCheck(value >= 0)
                acc = (acc shl 5) or value
                bits += 5
                if (bits >= 8) {
                    bits -= 8
                    data[pos++] = ((acc ushr bits) and 0xFF).toByte()
                    acc = acc and ((1 shl bits) - 1)
                }
            }
            val expectedChecksum = TeamSuite.digestSlice("recovery-code", data, 0, 33)
            protocolCheck(
                (data[0].toInt() and 0xFF) == 16 + kind &&
                    TeamSuite.equalConstantTime(data.copyOfRange(33, 35), expectedChecksum.copyOfRange(0, 2)),
            )
            return data.copyOfRange(1, 33)
        } finally {
            normalized.fill('\u0000')
            data.fill(0)
        }
    }
}
