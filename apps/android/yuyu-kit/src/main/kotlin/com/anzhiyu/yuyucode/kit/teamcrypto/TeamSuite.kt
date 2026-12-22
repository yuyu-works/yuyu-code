package com.anzhiyu.yuyucode.kit.teamcrypto

import org.bouncycastle.math.ec.rfc7748.X25519
import org.bouncycastle.math.ec.rfc8032.Ed25519
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

data class Scope(
    val instance: ByteArray,
    val team: ByteArray,
    val project: ByteArray? = null,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is Scope &&
                instance.contentEquals(other.instance) &&
                team.contentEquals(other.team) &&
                ((project == null && other.project == null) ||
                    (project != null && other.project != null && project.contentEquals(other.project)))
            )

    override fun hashCode(): Int {
        var result = instance.contentHashCode()
        result = 31 * result + team.contentHashCode()
        result = 31 * result + (project?.contentHashCode() ?: 0)
        return result
    }
}

data class ChainHead(
    val seq: Long,
    val hash: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (other is ChainHead && seq == other.seq && hash.contentEquals(other.hash))

    override fun hashCode(): Int = 31 * seq.hashCode() + hash.contentHashCode()
}

data class DeviceKeys(
    val sign: ByteArray,
    val kem: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (other is DeviceKeys && sign.contentEquals(other.sign) && kem.contentEquals(other.kem))

    override fun hashCode(): Int = 31 * sign.contentHashCode() + kem.contentHashCode()
}

data class GeneratedDevice(
    val seed: ByteArray,
    val secret: ByteArray,
    val sign: ByteArray,
    val kem: ByteArray,
) {
    fun keys(): DeviceKeys = DeviceKeys(sign.copyOf(), kem.copyOf())

    fun clearSecrets() {
        seed.fill(0)
        secret.fill(0)
    }

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is GeneratedDevice &&
                seed.contentEquals(other.seed) &&
                secret.contentEquals(other.secret) &&
                sign.contentEquals(other.sign) &&
                kem.contentEquals(other.kem)
            )

    override fun hashCode(): Int {
        var result = seed.contentHashCode()
        result = 31 * result + secret.contentHashCode()
        result = 31 * result + sign.contentHashCode()
        result = 31 * result + kem.contentHashCode()
        return result
    }

    override fun toString(): String = "GeneratedDevice(signLen=${sign.size}, kemLen=${kem.size})"
}

data class SignedRecord(
    val body: ByteArray,
    val signature: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (other is SignedRecord && body.contentEquals(other.body) && signature.contentEquals(other.signature))

    override fun hashCode(): Int = 31 * body.contentHashCode() + signature.contentHashCode()
}

object TeamSuite {
    private val secureRandom = SecureRandom()

    // Field prime p = 2^255 - 19 in 32-byte little-endian.
    private val prime: ByteArray = hexDecode("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f")

    // Subgroup order L = 2^252 + 27742317777372353535851937790883648493 in 32-byte little-endian.
    private val order: ByteArray = hexDecode("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010")

    // Five canonical low-order X25519 u-coordinates (curve + quadratic twist).
    private val excludedKem: List<ByteArray> = listOf(
        ByteArray(32),
        ByteArray(32).also { it[0] = 1 },
        hexDecode("ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"),
        hexDecode("e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800"),
        hexDecode("5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157"),
    )

    // Five small-order Ed25519 y-coordinates (after clearing sign bit).
    private val excludedEdY: List<ByteArray> = listOf(
        ByteArray(32),
        ByteArray(32).also { it[0] = 1 },
        hexDecode("ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"),
        hexDecode("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"),
        hexDecode("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05"),
    )

    internal fun randomBytes(length: Int): ByteArray = ByteArray(length).also { secureRandom.nextBytes(it) }

    internal fun sha256(vararg parts: ByteArray): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        for (part in parts) md.update(part)
        return md.digest()
    }

    internal fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        val actualKey = if (key.isEmpty()) ByteArray(1) else key
        mac.init(SecretKeySpec(actualKey, "HmacSHA256"))
        return mac.doFinal(data)
    }

    internal fun hkdfSha256EmptySalt(ikm: ByteArray, info: ByteArray, length: Int = 32): ByteArray {
        protocolCheck(length in 1..(32 * 255))
        // RFC 5869 section 2.2: empty salt is HashLen (32) zero bytes.
        val prk = hmacSha256(ByteArray(32), ikm)
        val out = ByteArray(length)
        var prev = ByteArray(0)
        try {
            var offset = 0
            var counter = 1
            while (offset < length) {
                val input = ByteArray(prev.size + info.size + 1)
                val next = try {
                    prev.copyInto(input, 0)
                    info.copyInto(input, prev.size)
                    input[prev.size + info.size] = counter.toByte()
                    hmacSha256(prk, input)
                } finally {
                    input.fill(0)
                }
                prev.fill(0)
                prev = next
                val take = minOf(prev.size, length - offset)
                prev.copyInto(out, offset, 0, take)
                offset += take
                counter++
            }
            return out
        } finally {
            prk.fill(0)
            prev.fill(0)
        }
    }

    internal fun equalConstantTime(a: ByteArray, b: ByteArray): Boolean = MessageDigest.isEqual(a, b)

    internal fun concat(vararg parts: ByteArray): ByteArray {
        var total = 0
        for (p in parts) total += p.size
        val out = ByteArray(total)
        var pos = 0
        for (p in parts) {
            p.copyInto(out, pos)
            pos += p.size
        }
        return out
    }

    internal fun hexEncode(data: ByteArray): String {
        val chars = CharArray(data.size * 2)
        val table = "0123456789abcdef"
        for (i in data.indices) {
            val v = data[i].toInt() and 0xFF
            chars[i * 2] = table[v ushr 4]
            chars[i * 2 + 1] = table[v and 0x0F]
        }
        return String(chars)
    }

    internal fun hexDecode(hex: String): ByteArray {
        protocolCheck(hex.length % 2 == 0)
        val out = ByteArray(hex.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(hex[i * 2], 16)
            val lo = Character.digit(hex[i * 2 + 1], 16)
            protocolCheck(hi >= 0 && lo >= 0)
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    internal fun requireSize(b: ByteArray, size: Int, reason: ProtocolReason = ProtocolReason.INVALID_FORMAT): ByteArray {
        protocolCheck(b.size == size, reason)
        return b
    }

    fun scopeValues(scope: Scope): Array<CborValue?> = arrayOf(
        CborBytes(requireSize(scope.instance, 16)),
        CborBytes(requireSize(scope.team, 16)),
        scope.project?.let { CborBytes(requireSize(it, 16)) },
    )

    fun head(value: CborValue?): ChainHead {
        val pair = TeamCbor.list(value, 2, 2)
        return ChainHead(TeamCbor.uint(pair[0]), TeamCbor.bytes(pair[1], 32))
    }

    fun headToCbor(head: ChainHead): CborArray =
        CborArray(listOf(CborUint(head.seq), CborBytes(requireSize(head.hash, 32))))

    fun matches(left: ChainHead, right: ChainHead?): Boolean =
        right != null && left.seq == right.seq && equalConstantTime(left.hash, right.hash)

    fun sameScope(a: Scope, b: Scope): Boolean =
        equalConstantTime(a.instance, b.instance) &&
            equalConstantTime(a.team, b.team) &&
            if (a.project == null) {
                b.project == null
            } else {
                b.project != null && equalConstantTime(a.project, b.project)
            }

    fun message(domain: String, vararg payload: ByteArray): ByteArray {
        val prefix = ("yuyu-team/v1/$domain\u0000").toByteArray(Charsets.US_ASCII)
        var total = prefix.size
        for (p in payload) total += p.size
        val out = ByteArray(total)
        prefix.copyInto(out, 0)
        var pos = prefix.size
        for (p in payload) {
            p.copyInto(out, pos)
            pos += p.size
        }
        return out
    }

    fun digest(domain: String, vararg payload: ByteArray): ByteArray = sha256(message(domain, *payload))

    internal fun digestSlice(domain: String, data: ByteArray, offset: Int, length: Int): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        md.update(("yuyu-team/v1/$domain\u0000").toByteArray(Charsets.US_ASCII))
        md.update(data, offset, length)
        return md.digest()
    }

    fun derive(secret: ByteArray, domain: String, vararg payload: ByteArray): ByteArray =
        hkdfSha256EmptySalt(secret, message(domain, *payload), 32)

    fun keyCheck(scope: Scope, epoch: Long, key: ByteArray): ByteArray {
        requireSize(key, 32)
        protocolCheck(epoch in 1L..MAX_SAFE_UINT)
        val sv = scopeValues(scope)
        val infoPayload = TeamCbor.encode(TeamCbor.fields(sv[0], sv[1], sv[2], CborUint(epoch)))
        return derive(key, "key-check", infoPayload)
    }

    fun compareUnsigned(a: ByteArray, b: ByteArray): Int {
        val n = minOf(a.size, b.size)
        for (i in 0 until n) {
            val av = a[i].toInt() and 0xFF
            val bv = b[i].toInt() and 0xFF
            if (av != bv) return av - bv
        }
        return a.size - b.size
    }

    private fun belowLittleEndian(b: ByteArray, limit: ByteArray): Boolean {
        if (b.size != 32) return false
        for (i in 31 downTo 0) {
            val bv = b[i].toInt() and 0xFF
            val lv = limit[i].toInt() and 0xFF
            if (bv != lv) return bv < lv
        }
        return false
    }

    fun validKemKey(key: ByteArray): Boolean {
        if (key.size != 32) return false
        if ((key[31].toInt() and 0x80) != 0) return false
        if (!belowLittleEndian(key, prime)) return false
        return excludedKem.none { equalConstantTime(key, it) }
    }

    fun validSigningKey(key: ByteArray): Boolean {
        if (key.size != 32) return false
        val y = key.copyOf()
        y[31] = (y[31].toInt() and 0x7F).toByte()
        if (!belowLittleEndian(y, prime)) return false
        if (excludedEdY.any { equalConstantTime(y, it) }) return false
        return try {
            // Performs canonical curve decoding (rejecting x == 0, sign == 1) and checks [L]P == O.
            Ed25519.validatePublicKeyFull(key, 0)
        } catch (_: Exception) {
            false
        }
    }

    fun keys(sign: CborValue?, kem: CborValue?): DeviceKeys {
        val k = DeviceKeys(TeamCbor.bytes(sign, 32), TeamCbor.bytes(kem, 32))
        protocolCheck(validSigningKey(k.sign) && validKemKey(k.kem))
        return k
    }

    fun deviceId(keys: DeviceKeys): ByteArray = digest("device-id", keys.sign, keys.kem).copyOfRange(0, 16)

    fun ed25519PublicKey(seed: ByteArray): ByteArray {
        requireSize(seed, 32)
        val pk = ByteArray(Ed25519.PUBLIC_KEY_SIZE)
        Ed25519.generatePublicKey(seed, 0, pk, 0)
        return pk
    }

    fun x25519PublicKey(secret: ByteArray): ByteArray {
        requireSize(secret, 32)
        val pk = ByteArray(X25519.POINT_SIZE)
        X25519.generatePublicKey(secret, 0, pk, 0)
        return pk
    }

    fun generateDevice(): GeneratedDevice {
        val seed = randomBytes(32)
        val secret = randomBytes(32)
        return GeneratedDevice(
            seed = seed,
            secret = secret,
            sign = ed25519PublicKey(seed),
            kem = x25519PublicKey(secret),
        )
    }

    fun recipientsHash(ids: List<ByteArray>): ByteArray {
        for (i in ids.indices) {
            protocolCheck(ids[i].size == 16 && (i == 0 || compareUnsigned(ids[i - 1], ids[i]) < 0))
        }
        return digest("recipients", TeamCbor.encode(CborArray(ids.map { CborBytes(it) })))
    }

    fun verify(publicKey: ByteArray, input: ByteArray, signature: ByteArray): Boolean {
        if (publicKey.size != 32 || signature.size != 64) return false
        val r = signature.copyOfRange(0, 32)
        val s = signature.copyOfRange(32, 64)
        // BouncyCastle Ed25519.verify uses cofactored verification, so both A and R must be prime-order.
        if (!belowLittleEndian(s, order) || !validSigningKey(publicKey) || !validSigningKey(r)) {
            return false
        }
        return try {
            Ed25519.verify(signature, 0, publicKey, 0, input, 0, input.size)
        } catch (_: Exception) {
            false
        }
    }

    fun signEd25519(seed: ByteArray, input: ByteArray): ByteArray {
        requireSize(seed, 32)
        val sig = ByteArray(Ed25519.SIGNATURE_SIZE)
        Ed25519.sign(seed, 0, input, 0, input.size, sig, 0)
        return sig
    }

    fun signBody(domain: String, value: CborValue, seed: ByteArray): SignedRecord {
        protocolCheck(domain == "commit" || domain == "enroll-request" || domain == "transfer-accept" || domain == "rewrap-sig")
        val body = TeamCbor.encode(value)
        return SignedRecord(body, signEd25519(requireSize(seed, 32), message(domain, body)))
    }

    fun parseSigned(raw: ByteArray): SignedRecord {
        val m = TeamCbor.map(TeamCbor.decode(raw), intArrayOf(0, 1))
        return SignedRecord(TeamCbor.bytes(m[0]), TeamCbor.bytes(m[1], 64))
    }

    fun encodeSigned(record: SignedRecord): ByteArray =
        TeamCbor.encode(TeamCbor.fields(CborBytes(record.body), CborBytes(requireSize(record.signature, 64))))

    fun verifyReceipt(scope: Scope, head: ChainHead, sig: ByteArray, publicKeys: List<ByteArray>) {
        protocolCheck(head.seq in 0L..MAX_SAFE_UINT)
        requireSize(head.hash, 32)
        val sv = scopeValues(scope)
        val input = message(
            "receipt",
            TeamCbor.encode(TeamCbor.fields(sv[0], sv[1], sv[2], CborUint(head.seq), CborBytes(head.hash))),
        )
        protocolCheck(publicKeys.any { verify(it, input, sig) }, ProtocolReason.INVALID_RECEIPT)
    }

    fun uuid(value: CborValue?): ByteArray {
        val id = TeamCbor.bytes(value, 16)
        protocolCheck(((id[6].toInt() and 0xFF) ushr 4) == 4 && ((id[8].toInt() and 0xFF) ushr 6) == 2)
        return id
    }
}
