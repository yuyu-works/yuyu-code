package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.Base64ByteArraySerializer
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * 端到端加密推送信封的加密/解密与验签原语（对照 iOS `Push/PushEnvelope.swift` 与桌面端 `src/shared/remote/push.ts`）。
 *
 * 密文信封字节格式：
 * ```
 * envelope   = 0x01 || E || C
 * E          = 主机每次生成的临时 X25519 公钥（32 字节）
 * shared     = X25519(device_private, E)
 * okm        = HKDF-SHA256(ikm = shared, salt = E || D, info = "kettu-push-seal/1", 44 字节)
 * key        = okm[0..32), nonce = okm[32..44)
 * C          = AES-256-GCM(key, nonce, aad = 0x01 || E, S || B)
 * S          = Ed25519(host_signing_key, "kettu-push-content/1\n" || D || E || B)（64 字节）
 * B          = UTF-8 JSON 推送内容
 * ```
 */
object PushCrypto {
    /** welcome 中表示主机支持端到端推送的特性名称。 */
    const val FEATURE: String = "push"

    /** 支持通知配置的起始协议版本。 */
    const val VERSION: Int = 4

    /** 默认推送网关地址。 */
    const val GATEWAY_URL: String = YuyuBrand.PUSH

    const val PUSH_PATH: String = "/v1/push"
    const val HOST_KEY_HEADER: String = "Kettu-Host-Key"
    const val SIGNATURE_HEADER: String = "Kettu-Signature"

    const val SEAL_VERSION: Int = 1
    const val SEAL_CONTEXT: String = "kettu-push-seal/1"
    const val CONTENT_CONTEXT: String = "kettu-push-content/1"
    const val TAG_CONTEXT: String = "kettu-push-tag/1"
    const val REQUEST_CONTEXT: String = "kettu-push-request/1"

    const val KEY_BYTES: Int = 32
    const val SIGNATURE_BYTES: Int = 64
    const val TAG_BYTES: Int = 16
    const val NONCE_BYTES: Int = 12
    const val MAX_SEALED: Int = 3000
    const val MAX_PUSH_BODY: Int = 8192

    /** 解密后尚未验签的原始推送载荷、主机签名与签名原文。 */
    class OpenedPush(
        val body: ByteArray,
        val signature: ByteArray,
        val signed: ByteArray,
    ) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is OpenedPush &&
                body.contentEquals(other.body) &&
                signature.contentEquals(other.signature) &&
                signed.contentEquals(other.signed))

        override fun hashCode(): Int {
            var r = body.contentHashCode()
            r = 31 * r + signature.contentHashCode()
            r = 31 * r + signed.contentHashCode()
            return r
        }
    }

    /** 从共享密钥派生 32 字节 AES-256 密钥与 12 字节 GCM Nonce。 */
    fun keys(shared: ByteArray, ephemeral: ByteArray, devicePublicKey: ByteArray): Pair<ByteArray, ByteArray> {
        val okm = CryptoPrimitives.hkdfSha256(
            ikm = shared,
            salt = CryptoPrimitives.concat(ephemeral, devicePublicKey),
            info = SEAL_CONTEXT.toByteArray(Charsets.UTF_8),
            outputLength = KEY_BYTES + NONCE_BYTES,
        )
        return okm.copyOfRange(0, KEY_BYTES) to okm.copyOfRange(KEY_BYTES, KEY_BYTES + NONCE_BYTES)
    }

    /** 构造 Ed25519 签名覆盖的完整明文：`"kettu-push-content/1\n" || D || E || B`。 */
    fun signedText(devicePublicKey: ByteArray, ephemeral: ByteArray, body: ByteArray): ByteArray =
        CryptoPrimitives.concat(
            "$CONTENT_CONTEXT\n".toByteArray(Charsets.UTF_8),
            devicePublicKey,
            ephemeral,
            body,
        )

    /** 计算某主体在某主机下的推送合并标签（`pushTag`）：SHA-256 前 16 字节 base64url。 */
    fun pushTag(devicePublicKey: ByteArray, hostId: String, subject: String): String {
        val data = CryptoPrimitives.concat(
            "$TAG_CONTEXT\n".toByteArray(Charsets.UTF_8),
            devicePublicKey,
            "$hostId\n$subject".toByteArray(Charsets.UTF_8),
        )
        return Base64Url.encode(CryptoPrimitives.sha256(data).copyOfRange(0, TAG_BYTES))
    }

    /** 构造主机向推送网关发送请求时的签名原文。 */
    fun pushRequestText(origin: String, hostId: String, body: String): ByteArray =
        listOf(REQUEST_CONTEXT, origin, hostId, body).joinToString("\n").toByteArray(Charsets.UTF_8)

    /** 校验主机向推送网关发起请求的 Ed25519 签名。 */
    fun verifyPushRequest(
        origin: String,
        hostId: String,
        body: String,
        hostPublicKey: ByteArray,
        signature: ByteArray,
    ): Boolean = CryptoPrimitives.ed25519Verify(hostPublicKey, pushRequestText(origin, hostId, body), signature)

    /**
     * 使用主机 Ed25519 种子私钥与设备 X25519 公钥封包推送负载（主要用于测试与端到端往返校验）。
     */
    fun seal(
        body: ByteArray,
        devicePublicKey: ByteArray,
        hostPrivateSeed: ByteArray,
        ephemeral: NoiseKeyPair = NoiseKeyPair.generate(),
    ): ByteArray {
        require(devicePublicKey.size == KEY_BYTES) { "设备 X25519 公钥必须为 32 字节" }
        val ephPub = ephemeral.publicKey
        val signature = CryptoPrimitives.ed25519Sign(hostPrivateSeed, signedText(devicePublicKey, ephPub, body))
        val shared = CryptoPrimitives.x25519Dh(ephemeral.rawPrivateKey, devicePublicKey)
        val (key, nonce) = keys(shared, ephPub, devicePublicKey)
        val header = CryptoPrimitives.concat(byteArrayOf(SEAL_VERSION.toByte()), ephPub)
        val ciphertext = CryptoPrimitives.aesGcmEncrypt(key, nonce, CryptoPrimitives.concat(signature, body), header)
        return CryptoPrimitives.concat(header, ciphertext)
    }

    /**
     * 使用设备 X25519 密钥对打开加密信封；版本号不匹配、长度不足、低阶点或 GCM 认证失败均返回 null。
     */
    fun open(envelope: ByteArray, device: NoiseKeyPair): OpenedPush? {
        val headerLen = 1 + KEY_BYTES
        if (envelope.size < headerLen + TAG_BYTES + SIGNATURE_BYTES) return null
        if ((envelope[0].toInt() and 0xff) != SEAL_VERSION) return null
        val header = envelope.copyOfRange(0, headerLen)
        val ephemeral = envelope.copyOfRange(1, headerLen)
        return try {
            val shared = CryptoPrimitives.x25519Dh(device.rawPrivateKey, ephemeral)
            val (key, nonce) = keys(shared, ephemeral, device.publicKey)
            val sealed = envelope.copyOfRange(headerLen, envelope.size)
            val plain = CryptoPrimitives.aesGcmDecrypt(key, nonce, sealed, header)
            if (plain.size < SIGNATURE_BYTES) return null
            val signature = plain.copyOfRange(0, SIGNATURE_BYTES)
            val body = plain.copyOfRange(SIGNATURE_BYTES, plain.size)
            OpenedPush(
                body = body,
                signature = signature,
                signed = signedText(device.publicKey, ephemeral, body),
            )
        } catch (_: Throwable) {
            null
        }
    }

    /** 使用主机的 Ed25519 公钥验证解密后推送的签名。 */
    fun verify(opened: OpenedPush, hostPublicKey: ByteArray): Boolean =
        CryptoPrimitives.ed25519Verify(hostPublicKey, opened.signed, opened.signature)
}

/**
 * 面向应用层和后台推送服务的解密器：
 * 将 base64url 信封解密、解析结构化 [PushContent]，并严格校验来源主机 ID 与已知主机 Ed25519 公钥签名。
 */
class PushOpener(
    val deviceKey: NoiseKeyPair,
    val hostKeys: Map<String, ByteArray>,
    private val subscriptions: Boolean = com.anzhiyu.yuyucode.kit.model.subscriptionPlansEnabled,
) {
    private val seenSubscriptions = linkedSetOf<String>()
    private val strictJson = Json { ignoreUnknownKeys = true; isLenient = false }

    /**
     * 打开并验签一条 base64url 编码的加密推送信封。
     * 若并非发往本设备、来源主机不在 [hostKeys] 中、主机公钥与 `content.host` 不匹配或验签失败，均返回 null。
     */
    fun open(sealedBase64Url: String): PushContent? {
        val envelope = Base64Url.decode(sealedBase64Url) ?: return null
        val opened = PushCrypto.open(envelope, deviceKey) ?: return null
        val json = try {
            strictJson.parseToJsonElement(opened.body.toString(Charsets.UTF_8))
        } catch (_: Exception) {
            return null
        }
        val content = PushContent.fromJson(json) ?: return null
        val hostKey = hostKeys[content.host] ?: return null
        if (Relay.hostId(hostKey) != content.host) return null
        if (!PushCrypto.verify(opened, hostKey)) return null
        val expiry = content.kind as? PushContent.Kind.SubscriptionExpiry ?: return content
        if (!subscriptions) return null
        // Only a verified sender may consume a cross-computer event key.
        synchronized(seenSubscriptions) {
            val keys = expiry.keys.ifEmpty { listOf(expiry.key) }
            if (expiry.key in seenSubscriptions || keys.all { it in seenSubscriptions }) return null
            seenSubscriptions.addAll(keys)
            seenSubscriptions.add(expiry.key)
            while (seenSubscriptions.size > 512) seenSubscriptions.remove(seenSubscriptions.first())
        }
        return content
    }
}

/**
 * 供后台推送服务读取的已知主机签名公钥缓存（对照 iOS `AppGroup/PushHosts.swift`）。
 */
@Serializable
data class PushHosts(
    val hosts: List<Host> = emptyList(),
) {
    @Serializable
    data class Host(
        /** 通知负载中标识该主机的 ID（Ed25519 公钥的 Relay hostId）。 */
        val id: String,
        /** 主机 32 字节 Ed25519 签名公钥。 */
        @Serializable(with = Base64ByteArraySerializer::class)
        val key: ByteArray,
        /** 应用内主机 ID（X25519 公钥派生的 KnownHost.id）。 */
        val appId: String,
        val name: String,
        val platform: String? = null,
    ) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is Host &&
                id == other.id &&
                key.contentEquals(other.key) &&
                appId == other.appId &&
                name == other.name &&
                platform == other.platform)

        override fun hashCode(): Int {
            var r = id.hashCode()
            r = 31 * r + key.contentHashCode()
            r = 31 * r + appId.hashCode()
            r = 31 * r + name.hashCode()
            r = 31 * r + (platform?.hashCode() ?: 0)
            return r
        }
    }

    /** 按通知主机 ID 查找主机。 */
    fun host(id: String): Host? = hosts.firstOrNull { it.id == id }

    /** 构建用于打开本列表内所有主机通知的 [PushOpener]。 */
    fun opener(deviceKey: NoiseKeyPair): PushOpener =
        PushOpener(
            deviceKey = deviceKey,
            hostKeys = hosts.associate { it.id to it.key },
        )

    /** 原子落盘到指定 JSON 文件。 */
    fun saveTo(file: File) {
        file.parentFile?.mkdirs()
        val encoded = YuyuJson.encodeToString(serializer(), this)
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(encoded, Charsets.UTF_8)
        try {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Exception) {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }

    companion object {
        /** 从已知主机列表提取未移除且已同步 `signingKey` 的主机。 */
        fun fromKnownHosts(known: List<KnownHost>): PushHosts = PushHosts(
            hosts = known.mapNotNull { host ->
                val key = host.signingKey
                if (key == null || host.wasRemoved) return@mapNotNull null
                Host(
                    id = Relay.hostId(key),
                    key = key,
                    appId = host.id,
                    name = host.name,
                    platform = host.platform,
                )
            },
        )

        /** 从文件加载缓存，不存在或损坏返回 null。 */
        fun readFrom(file: File): PushHosts? {
            if (!file.exists()) return null
            return try {
                YuyuJson.decodeFromString(serializer(), file.readText(Charsets.UTF_8))
            } catch (_: Exception) {
                null
            }
        }
    }
}
