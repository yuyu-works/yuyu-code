package com.anzhiyu.yuyucode.kit.remote

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// 设备与主机运行的 Noise 握手协议实现：
// - Noise_IK_25519_AESGCM_SHA256（已配对设备连接）
// - Noise_IKpsk1_25519_AESGCM_SHA256（扫码配对握手）
// 严格遵循 Noise Protocol Framework Revision 34，使用 BouncyCastle X25519/Ed25519 与 JCA AES-256-GCM。

/** 单条 Noise 消息（握手或传输）的最大字节长度。 */
const val MAX_NOISE_MESSAGE: Int = 65535

private const val DH_LENGTH: Int = 32
private const val TAG_LENGTH: Int = 16
private const val NONCE_LENGTH: Int = 12
private const val GCM_TAG_BITS: Int = 128

/** 支持的 Noise 握手模式。 */
enum class NoisePattern(val rawValue: String) {
    /** 已配对设备使用的 IK 模式（预消息 `<- s`）。 */
    IK("IK"),

    /** 配对阶段使用的 IKpsk1 模式（预消息 `<- s`，首条消息末尾混入 PSK）。 */
    IKpsk1("IKpsk1");

    /** 完整 Noise 协议名称。 */
    val protocolName: String
        get() = "Noise_${rawValue}_25519_AESGCM_SHA256"

    internal val messages: List<List<NoiseToken>>
        get() = when (this) {
            IK -> listOf(
                listOf(NoiseToken.E, NoiseToken.ES, NoiseToken.S, NoiseToken.SS),
                listOf(NoiseToken.E, NoiseToken.EE, NoiseToken.SE),
            )
            IKpsk1 -> listOf(
                listOf(NoiseToken.E, NoiseToken.ES, NoiseToken.S, NoiseToken.SS, NoiseToken.PSK),
                listOf(NoiseToken.E, NoiseToken.EE, NoiseToken.SE),
            )
        }
}

internal enum class NoiseToken { E, S, EE, ES, SE, SS, PSK }

/** Noise 协议执行过程中的错误异常。 */
class NoiseException(
    val reason: Reason,
    message: String = reason.name,
    cause: Throwable? = null,
) : Exception(message, cause) {
    enum class Reason {
        /** AES-GCM 解密或认证标签校验失败。 */
        DECRYPT_FAILED,
        /** 消息长度超过 65535 字节上限。 */
        TOO_LONG,
        /** 握手消息长度不足。 */
        TOO_SHORT,
        /** 响应方拒绝了发起方的静态公钥。 */
        REFUSED,
        /** DH 密钥协商失败或对端传入全零共享密钥的低阶点。 */
        KEY_EXCHANGE_FAILED,
        /** 读写顺序错误（未轮到当前方）。 */
        OUT_OF_TURN,
        /** 握手已进入永久失败状态。 */
        FAILED,
        /** 握手已经结束，不能继续读写握手消息。 */
        FINISHED,
        /** 握手尚未完成，无法读取握手哈希或 split。 */
        NOT_FINISHED,
        /** 已经调用过 split()，禁止重复拆分以防 nonce 复用。 */
        ALREADY_SPLIT,
        /** Nonce 计数器达到 2^64 - 1（保留给 Rekey）。 */
        NONCE_EXHAUSTED,
        /** 密钥字节长度不合法或未设置密钥。 */
        INVALID_KEY,
        /** PSK 配置与模式不匹配或长度非 32 字节。 */
        INVALID_PSK,
    }
}

/** 通用底层密码学原语与编码工具（供 remote / account / push 包共享）。 */
object CryptoPrimitives {
    private val secureRandom = SecureRandom()

    /** 生成指定长度的密码学安全随机字节。 */
    fun randomBytes(length: Int): ByteArray {
        val out = ByteArray(length)
        secureRandom.nextBytes(out)
        return out
    }

    /** 计算 SHA-256 摘要。 */
    fun sha256(data: ByteArray): ByteArray =
        MessageDigest.getInstance("SHA-256").digest(data)

    /** 依次拼接多段字节并计算 SHA-256 摘要。 */
    fun sha256(vararg parts: ByteArray): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        for (part in parts) {
            md.update(part)
        }
        return md.digest()
    }

    /** 计算 HMAC-SHA256。 */
    fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        val actualKey = if (key.isEmpty()) ByteArray(1) else key
        mac.init(SecretKeySpec(actualKey, "HmacSHA256"))
        return mac.doFinal(data)
    }

    /** 标准 RFC 5869 HKDF-SHA256 密钥派生。 */
    fun hkdfSha256(
        ikm: ByteArray,
        salt: ByteArray,
        info: ByteArray = ByteArray(0),
        outputLength: Int,
    ): ByteArray {
        val actualSalt = if (salt.isEmpty()) ByteArray(32) else salt
        val prk = hmacSha256(actualSalt, ikm)
        val out = ByteArray(outputLength)
        var previous = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < outputLength) {
            val input = ByteArray(previous.size + info.size + 1)
            previous.copyInto(input, 0)
            info.copyInto(input, previous.size)
            input[previous.size + info.size] = counter.toByte()
            previous = hmacSha256(prk, input)
            val toCopy = minOf(previous.size, outputLength - offset)
            previous.copyInto(out, offset, 0, toCopy)
            offset += toCopy
            counter++
        }
        return out
    }

    /** Noise 专用 HKDF：以 chainingKey 作为 salt，无 info，派生 outputs 组各 32 字节密钥。 */
    fun noiseHkdf(chainingKey: ByteArray, input: ByteArray, outputs: Int): List<ByteArray> {
        val raw = hkdfSha256(ikm = input, salt = chainingKey, info = ByteArray(0), outputLength = 32 * outputs)
        return List(outputs) { index -> raw.copyOfRange(index * 32, (index + 1) * 32) }
    }

    /** X25519 密钥协商，拒绝低阶点（共享密钥全零）及非 32 字节公钥。 */
    fun x25519Dh(privateKey: ByteArray, remotePublicKey: ByteArray): ByteArray {
        if (privateKey.size != DH_LENGTH || remotePublicKey.size != DH_LENGTH) {
            throw NoiseException(NoiseException.Reason.KEY_EXCHANGE_FAILED, "X25519 密钥必须为 32 字节")
        }
        val secret = ByteArray(DH_LENGTH)
        try {
            val privParams = X25519PrivateKeyParameters(privateKey, 0)
            val pubParams = X25519PublicKeyParameters(remotePublicKey, 0)
            privParams.generateSecret(pubParams, secret, 0)
        } catch (e: Exception) {
            throw NoiseException(NoiseException.Reason.KEY_EXCHANGE_FAILED, "X25519 DH 计算失败", e)
        }
        // 与主机端 WebCrypto 和 iOS 保持一致：拒绝共享密钥全零的低阶点。
        var nonZero = 0
        for (b in secret) {
            nonZero = nonZero or (b.toInt() and 0xff)
        }
        if (nonZero == 0) {
            throw NoiseException(NoiseException.Reason.KEY_EXCHANGE_FAILED, "检测到低阶点：共享密钥为全零")
        }
        return secret
    }

    /** Ed25519 验签（32 字节原始公钥，64 字节签名）。 */
    fun ed25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        if (publicKey.size != 32 || signature.size != 64) return false
        return try {
            val verifier = Ed25519Signer()
            verifier.init(false, Ed25519PublicKeyParameters(publicKey, 0))
            verifier.update(message, 0, message.size)
            verifier.verifySignature(signature)
        } catch (_: Exception) {
            false
        }
    }

    /** Ed25519 签名（32 字节原始种子私钥）。 */
    fun ed25519Sign(privateSeed: ByteArray, message: ByteArray): ByteArray {
        require(privateSeed.size == 32) { "Ed25519 私钥种子必须为 32 字节" }
        val signer = Ed25519Signer()
        signer.init(true, Ed25519PrivateKeyParameters(privateSeed, 0))
        signer.update(message, 0, message.size)
        return signer.generateSignature()
    }

    /** 从 32 字节 Ed25519 种子推导 32 字节公钥。 */
    fun ed25519PublicKey(privateSeed: ByteArray): ByteArray {
        require(privateSeed.size == 32) { "Ed25519 私钥种子必须为 32 字节" }
        return Ed25519PrivateKeyParameters(privateSeed, 0).generatePublicKey().encoded
    }

    /** AES-256-GCM 加密，返回 `密文 || 16 字节认证标签`。 */
    fun aesGcmEncrypt(key: ByteArray, nonce: ByteArray, plaintext: ByteArray, aad: ByteArray = ByteArray(0)): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, nonce))
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(plaintext)
    }

    /** AES-256-GCM 解密，输入为 `密文 || 16 字节认证标签`。 */
    fun aesGcmDecrypt(key: ByteArray, nonce: ByteArray, ciphertextWithTag: ByteArray, aad: ByteArray = ByteArray(0)): ByteArray {
        if (ciphertextWithTag.size < TAG_LENGTH) {
            throw GeneralSecurityException("密文长度不足 16 字节标签")
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, nonce))
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(ciphertextWithTag)
    }

    /** 字节数组拼接。 */
    fun concat(vararg parts: ByteArray): ByteArray {
        val total = parts.sumOf { it.size }
        val out = ByteArray(total)
        var offset = 0
        for (part in parts) {
            part.copyInto(out, offset)
            offset += part.size
        }
        return out
    }
}

/** 严格无填充 Base64URL 编解码工具（完全对齐主机端与 iOS 端校验规则）。 */
object Base64Url {
    private const val ENCODE_TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

    /** 编码为无填充 Base64URL 字符串。 */
    fun encode(data: ByteArray): String {
        if (data.isEmpty()) return ""
        val sb = StringBuilder((data.size * 4 + 2) / 3)
        var i = 0
        while (i < data.size) {
            val b0 = data[i++].toInt() and 0xff
            val hasB1 = i < data.size
            val b1 = if (hasB1) data[i++].toInt() and 0xff else 0
            val hasB2 = i < data.size
            val b2 = if (hasB2) data[i++].toInt() and 0xff else 0

            sb.append(ENCODE_TABLE[b0 ushr 2])
            sb.append(ENCODE_TABLE[((b0 and 0x03) shl 4) or (b1 ushr 4)])
            if (hasB1) {
                sb.append(ENCODE_TABLE[((b1 and 0x0f) shl 2) or (b2 ushr 6)])
            }
            if (hasB2) {
                sb.append(ENCODE_TABLE[b2 and 0x3f])
            }
        }
        return sb.toString()
    }

    /**
     * 解码无填充 Base64URL 字符串。
     * 仅接受 `[A-Za-z0-9_-]` 且 `length % 4 != 1`，其余输入（含 `=`、`+`、`/` 或空格）均返回 null。
     */
    fun decode(text: String): ByteArray? {
        val len = text.length
        if (len % 4 == 1) return null
        val out = ByteArray(len * 3 / 4)
        var outIndex = 0
        var buffer = 0
        var bits = 0
        for (i in 0 until len) {
            val ch = text[i].code
            val value = when (ch) {
                in 'A'.code..'Z'.code -> ch - 'A'.code
                in 'a'.code..'z'.code -> ch - 'a'.code + 26
                in '0'.code..'9'.code -> ch - '0'.code + 52
                '-'.code -> 62
                '_'.code -> 63
                else -> return null
            }
            buffer = (buffer shl 6) or value
            bits += 6
            if (bits >= 8) {
                bits -= 8
                out[outIndex++] = ((buffer ushr bits) and 0xff).toByte()
                buffer = buffer and ((1 shl bits) - 1)
            }
        }
        return out
    }

    /** 校验字符串是否为非空无填充 Base64URL 字符集。 */
    fun isValidChars(text: String): Boolean {
        if (text.isEmpty()) return false
        for (ch in text) {
            val ok = (ch in 'A'..'Z') || (ch in 'a'..'z') || (ch in '0'..'9') || ch == '-' || ch == '_'
            if (!ok) return false
        }
        return true
    }
}

/** 十六进制编解码工具。 */
object HexCodec {
    private val HEX_CHARS = "0123456789abcdef".toCharArray()

    /** 字节数组转小写十六进制字符串。 */
    fun encode(data: ByteArray): String {
        val chars = CharArray(data.size * 2)
        for (i in data.indices) {
            val v = data[i].toInt() and 0xff
            chars[i * 2] = HEX_CHARS[v ushr 4]
            chars[i * 2 + 1] = HEX_CHARS[v and 0x0f]
        }
        return String(chars)
    }

    /** 十六进制字符串转字节数组，格式不合法时返回 null。 */
    fun decodeOrNull(text: String): ByteArray? {
        if (text.length % 2 != 0) return null
        val out = ByteArray(text.length / 2)
        for (i in out.indices) {
            val hi = hexDigit(text[i * 2])
            val lo = hexDigit(text[i * 2 + 1])
            if (hi < 0 || lo < 0) return null
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    /** 十六进制字符串转字节数组，格式不合法时抛出异常。 */
    fun decode(text: String): ByteArray =
        decodeOrNull(text) ?: throw IllegalArgumentException("非法十六进制字符串")

    private fun hexDigit(ch: Char): Int = when (ch) {
        in '0'..'9' -> ch - '0'
        in 'a'..'f' -> ch - 'a' + 10
        in 'A'..'F' -> ch - 'A' + 10
        else -> -1
    }
}

/** X25519 静态或临时密钥对。 */
class NoiseKeyPair private constructor(
    private val privKeyBytes: ByteArray,
    private val pubKeyBytes: ByteArray,
) {
    /** 32 字节 X25519 公钥副本。 */
    val publicKey: ByteArray
        get() = pubKeyBytes.copyOf()

    /** 32 字节 X25519 原始私钥副本。 */
    val rawPrivateKey: ByteArray
        get() = privKeyBytes.copyOf()

    override fun equals(other: Any?): Boolean =
        this === other || (other is NoiseKeyPair && privKeyBytes.contentEquals(other.privKeyBytes))

    override fun hashCode(): Int = privKeyBytes.contentHashCode()

    companion object {
        /** 随机生成一组新的 X25519 密钥对。 */
        fun generate(): NoiseKeyPair {
            val params = X25519PrivateKeyParameters(SecureRandom())
            return NoiseKeyPair(params.encoded, params.generatePublicKey().encoded)
        }

        /** 从 32 字节原始私钥构建密钥对。 */
        fun fromRawPrivateKey(rawPrivateKey: ByteArray): NoiseKeyPair {
            if (rawPrivateKey.size != DH_LENGTH) {
                throw NoiseException(NoiseException.Reason.INVALID_KEY, "X25519 私钥必须为 32 字节")
            }
            val copy = rawPrivateKey.copyOf()
            val params = X25519PrivateKeyParameters(copy, 0)
            return NoiseKeyPair(copy, params.generatePublicKey().encoded)
        }
    }
}

/**
 * Noise 传输加密状态（AES-256-GCM + 64 位大端递增 Nonce）。
 * Nonce 结构为 4 字节零 + 8 字节无符号大端计数。解密失败时同样会消耗掉当前 nonce，遵循 fail-closed 原则。
 */
class NoiseCipherState(key: ByteArray?) {
    private var keyBytes: ByteArray? = key?.also {
        if (it.size != DH_LENGTH) throw NoiseException(NoiseException.Reason.INVALID_KEY, "AES-256 密钥必须为 32 字节")
    }?.copyOf()

    private var nonce: ULong = 0UL

    /** 当前是否已绑定密钥。 */
    val hasKey: Boolean
        get() = keyBytes != null

    /** 使用当前密钥和下一个 nonce 加密明文；未绑定密钥时原样返回。 */
    fun encrypt(plaintext: ByteArray, ad: ByteArray = ByteArray(0)): ByteArray {
        val k = keyBytes ?: return plaintext.copyOf()
        if (plaintext.size + TAG_LENGTH > MAX_NOISE_MESSAGE) {
            throw NoiseException(NoiseException.Reason.TOO_LONG, "明文加标签超过 Noise 消息长度上限")
        }
        val iv = nextNonce()
        return CryptoPrimitives.aesGcmEncrypt(k, iv, plaintext, ad)
    }

    /** 使用当前密钥和下一个 nonce 解密密文；未绑定密钥时原样返回。 */
    fun decrypt(ciphertext: ByteArray, ad: ByteArray = ByteArray(0)): ByteArray {
        val k = keyBytes ?: return ciphertext.copyOf()
        if (ciphertext.size > MAX_NOISE_MESSAGE) {
            throw NoiseException(NoiseException.Reason.TOO_LONG, "密文超过 Noise 消息长度上限")
        }
        val iv = nextNonce()
        if (ciphertext.size < TAG_LENGTH) {
            throw NoiseException(NoiseException.Reason.DECRYPT_FAILED, "密文短于认证标签长度")
        }
        return try {
            CryptoPrimitives.aesGcmDecrypt(k, iv, ciphertext, ad)
        } catch (e: GeneralSecurityException) {
            throw NoiseException(NoiseException.Reason.DECRYPT_FAILED, "AES-GCM 解密校验失败", e)
        }
    }

    /**
     * Noise `Rekey()`：使用保留 nonce `2^64 - 1` 加密 32 字节全零，取密文前 32 字节作为新密钥，
     * 当前 nonce 计数保持不变并继续递增。
     */
    fun rekey() {
        val k = keyBytes ?: throw NoiseException(NoiseException.Reason.INVALID_KEY, "未设置密钥无法执行 Rekey")
        val rekeyNonce = ByteArray(NONCE_LENGTH)
        for (i in 4 until NONCE_LENGTH) {
            rekeyNonce[i] = 0xff.toByte()
        }
        val sealed = CryptoPrimitives.aesGcmEncrypt(k, rekeyNonce, ByteArray(32), ByteArray(0))
        keyBytes = sealed.copyOfRange(0, 32)
    }

    private fun nextNonce(): ByteArray {
        // 2^64 - 1 保留给 Rekey() 使用。
        if (nonce == ULong.MAX_VALUE) {
            throw NoiseException(NoiseException.Reason.NONCE_EXHAUSTED, "Noise nonce 已耗尽")
        }
        val current = nonce
        nonce += 1UL
        val iv = ByteArray(NONCE_LENGTH)
        for (i in 0 until 8) {
            iv[4 + i] = ((current shr ((7 - i) * 8)) and 0xffUL).toByte()
        }
        return iv
    }
}

/** 握手完成后通过 `split()` 派生的双向传输加密状态。 */
class NoiseTransportCiphers(
    val send: NoiseCipherState,
    val receive: NoiseCipherState,
)

private class NoiseSymmetricState(protocolName: String) {
    var chainingKey: ByteArray
    var hash: ByteArray
    var cipher: NoiseCipherState = NoiseCipherState(null)

    init {
        val nameBytes = protocolName.toByteArray(Charsets.UTF_8)
        hash = if (nameBytes.size <= 32) {
            ByteArray(32).also { nameBytes.copyInto(it) }
        } else {
            CryptoPrimitives.sha256(nameBytes)
        }
        chainingKey = hash.copyOf()
    }

    fun mixKey(input: ByteArray) {
        val out = CryptoPrimitives.noiseHkdf(chainingKey, input, 2)
        chainingKey = out[0]
        cipher = NoiseCipherState(out[1])
    }

    fun mixHash(data: ByteArray) {
        hash = CryptoPrimitives.sha256(hash, data)
    }

    fun mixKeyAndHash(input: ByteArray) {
        val out = CryptoPrimitives.noiseHkdf(chainingKey, input, 3)
        chainingKey = out[0]
        mixHash(out[1])
        cipher = NoiseCipherState(out[2])
    }

    fun encryptAndHash(plaintext: ByteArray): ByteArray {
        val ciphertext = cipher.encrypt(plaintext, ad = hash)
        mixHash(ciphertext)
        return ciphertext
    }

    fun decryptAndHash(ciphertext: ByteArray): ByteArray {
        val plaintext = cipher.decrypt(ciphertext, ad = hash)
        mixHash(ciphertext)
        return plaintext
    }

    fun split(): Pair<NoiseCipherState, NoiseCipherState> {
        val out = CryptoPrimitives.noiseHkdf(chainingKey, ByteArray(0), 2)
        return NoiseCipherState(out[0]) to NoiseCipherState(out[1])
    }
}

/**
 * Noise 握手状态机：发起方先写后读，响应方先读后写；任意步骤失败即永久终止。
 */
class NoiseHandshake(
    pattern: NoisePattern,
    role: Role,
    private val staticKey: NoiseKeyPair,
    psk: ByteArray? = null,
    prologue: ByteArray = PROLOGUE,
    private val fixedEphemeral: NoiseKeyPair? = null,
) {
    /** 握手角色定义。 */
    sealed interface Role {
        /** 发起方：IK/IKpsk1 握手前必须已知响应方 32 字节静态公钥。 */
        class Initiator(remoteStaticKey: ByteArray) : Role {
            val remoteStaticKey: ByteArray = remoteStaticKey.copyOf()
        }

        /** 响应方：解析出发起方静态公钥后立即回调 [accept]，返回 false 则拒绝并终止握手。 */
        class Responder(val accept: (ByteArray) -> Boolean) : Role
    }

    private val messages: List<List<NoiseToken>>
    private val isInitiator: Boolean
    private val accept: ((ByteArray) -> Boolean)?
    private val psk: ByteArray?
    private val symmetric: NoiseSymmetricState
    private var ephemeral: NoiseKeyPair? = null
    private var remoteEphemeral: ByteArray? = null
    private var _remoteStaticKey: ByteArray? = null
    private var index: Int = 0
    private var failed: Boolean = false
    private var didSplit: Boolean = false

    /** 对端静态公钥：发起方在构造时即已知，响应方在读取第一条消息后获得。 */
    val remoteStaticKey: ByteArray?
        get() = _remoteStaticKey?.copyOf()

    /** 握手消息交互是否已全部完成。 */
    val isFinished: Boolean
        get() = index == messages.size

    init {
        if ((pattern == NoisePattern.IKpsk1) != (psk != null)) {
            throw NoiseException(NoiseException.Reason.INVALID_PSK, "PSK 与握手模式不匹配")
        }
        if (psk != null && psk.size != 32) {
            throw NoiseException(NoiseException.Reason.INVALID_PSK, "PSK 长度必须为 32 字节")
        }
        this.messages = pattern.messages
        this.psk = psk?.copyOf()
        this.symmetric = NoiseSymmetricState(pattern.protocolName)
        this.symmetric.mixHash(prologue)
        when (role) {
            is Role.Initiator -> {
                if (role.remoteStaticKey.size != DH_LENGTH) {
                    throw NoiseException(NoiseException.Reason.INVALID_KEY, "对端静态公钥必须为 32 字节")
                }
                this.isInitiator = true
                this.accept = null
                this._remoteStaticKey = role.remoteStaticKey.copyOf()
                this.symmetric.mixHash(role.remoteStaticKey)
            }
            is Role.Responder -> {
                this.isInitiator = false
                this.accept = role.accept
                this.symmetric.mixHash(staticKey.publicKey)
            }
        }
    }

    /** 获取 Noise `GetHandshakeHash()`，仅在握手完成后可用。 */
    fun handshakeHash(): ByteArray {
        if (!isFinished) {
            throw NoiseException(NoiseException.Reason.NOT_FINISHED, "握手尚未完成")
        }
        return symmetric.hash.copyOf()
    }

    /** 构造并输出下一条握手消息。 */
    fun writeMessage(payload: ByteArray = ByteArray(0)): ByteArray = step(writing = true) {
        val parts = ArrayList<ByteArray>(messages[index].size + 1)
        for (token in messages[index]) {
            when (token) {
                NoiseToken.E -> {
                    val e = fixedEphemeral ?: NoiseKeyPair.generate()
                    ephemeral = e
                    val pub = e.publicKey
                    parts.add(pub)
                    mixEphemeral(pub)
                }
                NoiseToken.S -> {
                    parts.add(symmetric.encryptAndHash(staticKey.publicKey))
                }
                else -> mix(token)
            }
        }
        parts.add(symmetric.encryptAndHash(payload))
        val out = CryptoPrimitives.concat(*parts.toTypedArray())
        if (out.size > MAX_NOISE_MESSAGE) {
            throw NoiseException(NoiseException.Reason.TOO_LONG, "握手消息超出 65535 字节上限")
        }
        out
    }

    /** 读取并验证对端发来的下一条握手消息，返回解密后的负载。 */
    fun readMessage(message: ByteArray): ByteArray = step(writing = false) {
        if (message.size > MAX_NOISE_MESSAGE) {
            throw NoiseException(NoiseException.Reason.TOO_LONG, "收到的握手消息超出 65535 字节上限")
        }
        var offset = 0
        fun take(length: Int): ByteArray {
            if (offset + length > message.size) {
                throw NoiseException(NoiseException.Reason.TOO_SHORT, "握手消息被截断")
            }
            val slice = message.copyOfRange(offset, offset + length)
            offset += length
            return slice
        }
        for (token in messages[index]) {
            when (token) {
                NoiseToken.E -> {
                    val remote = take(DH_LENGTH)
                    remoteEphemeral = remote
                    mixEphemeral(remote)
                }
                NoiseToken.S -> {
                    val length = if (symmetric.cipher.hasKey) DH_LENGTH + TAG_LENGTH else DH_LENGTH
                    val remoteStatic = symmetric.decryptAndHash(take(length))
                    val checker = accept
                    if (checker != null && !checker(remoteStatic)) {
                        throw NoiseException(NoiseException.Reason.REFUSED, "响应方拒绝了发起方静态公钥")
                    }
                    _remoteStaticKey = remoteStatic
                }
                else -> mix(token)
            }
        }
        symmetric.decryptAndHash(message.copyOfRange(offset, message.size))
    }

    /** Noise `Split()`：仅允许在握手完成后调用一次，生成收发双向传输密钥。 */
    fun split(): NoiseTransportCiphers {
        if (!isFinished || failed) {
            throw NoiseException(NoiseException.Reason.NOT_FINISHED, "握手未完成或已失败")
        }
        if (didSplit) {
            throw NoiseException(NoiseException.Reason.ALREADY_SPLIT, "禁止重复调用 split()")
        }
        didSplit = true
        val (i2r, r2i) = symmetric.split()
        return if (isInitiator) {
            NoiseTransportCiphers(send = i2r, receive = r2i)
        } else {
            NoiseTransportCiphers(send = r2i, receive = i2r)
        }
    }

    private fun step(writing: Boolean, run: () -> ByteArray): ByteArray {
        if (failed) throw NoiseException(NoiseException.Reason.FAILED, "握手状态机已失败")
        if (isFinished) throw NoiseException(NoiseException.Reason.FINISHED, "握手已完成")
        val initiatorTurn = index % 2 == 0
        if (writing != (initiatorTurn == isInitiator)) {
            throw NoiseException(NoiseException.Reason.OUT_OF_TURN, "当前未轮到本方执行该操作")
        }
        // 在步骤成功完成前先标记为失败，确保任何异常都会永久中止该次握手。
        failed = true
        val out = run()
        failed = false
        index += 1
        return out
    }

    private fun mixEphemeral(publicKey: ByteArray) {
        symmetric.mixHash(publicKey)
        if (psk != null) {
            symmetric.mixKey(publicKey)
        }
    }

    private fun mix(token: NoiseToken) {
        val (initToken, respToken) = when (token) {
            NoiseToken.PSK -> {
                symmetric.mixKeyAndHash(psk ?: ByteArray(0))
                return
            }
            NoiseToken.EE -> NoiseToken.E to NoiseToken.E
            NoiseToken.ES -> NoiseToken.E to NoiseToken.S
            NoiseToken.SE -> NoiseToken.S to NoiseToken.E
            NoiseToken.SS -> NoiseToken.S to NoiseToken.S
            NoiseToken.E, NoiseToken.S -> return
        }
        val (mine, theirs) = if (isInitiator) initToken to respToken else respToken to initToken
        val local = if (mine == NoiseToken.E) ephemeral else staticKey
        val remote = if (theirs == NoiseToken.E) remoteEphemeral else _remoteStaticKey
        if (local == null || remote == null) {
            throw NoiseException(NoiseException.Reason.FAILED, "缺少 DH 所需密钥")
        }
        symmetric.mixKey(CryptoPrimitives.x25519Dh(local.rawPrivateKey, remote))
    }

    companion object {
        /** 常规通道握手绑定的 prologue，防止与其他通道格式混淆。 */
        val PROLOGUE: ByteArray = "kettu-channel/1".toByteArray(Charsets.UTF_8)
    }
}
