package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import java.nio.ByteBuffer
import java.util.Base64
import java.util.UUID

/**
 * The key of one sign-in to a company server. The server knows its public half and renews the sign-in only for
 * requests signed with it, so a copied refresh token is of no use alone. Each sign-in in the browser makes its own,
 * and it goes with that sign-in. It is not this device's key in teams.
 */
internal class SessionKey private constructor(private val seed: ByteArray) {
    private val publicKey: ByteArray = TeamSuite.ed25519PublicKey(seed)

    /** `bind_pk_sha256`, by which the sign-in in the browser names the key. */
    val fingerprint: String = Base64Url.encode(CryptoPrimitives.sha256(publicKey))

    /** `bind_pk`, with which the code is exchanged. */
    val boundKey: String = Base64.getEncoder().encodeToString(publicKey)

    /** The private key, for the encrypted store and nothing else. */
    fun forStore(): String = Base64.getEncoder().encodeToString(seed)

    /**
     * Proves that the holder of the key sends [body] now. A server takes each proof once.
     * [body] is the very bytes that are sent, and [time] seconds since 1970 by the server's clock.
     */
    fun proof(
        instanceId: UUID,
        path: String,
        body: ByteArray,
        time: Long,
        nonce: ByteArray = CryptoPrimitives.randomBytes(16),
    ): String {
        val instance = ByteBuffer.allocate(16)
            .putLong(instanceId.mostSignificantBits)
            .putLong(instanceId.leastSignificantBits)
            .array()
        val payload = TeamCbor.encode(
            TeamCbor.fields(
                CborBytes(instance),
                CborText("POST"),
                CborText(path),
                CborBytes(CryptoPrimitives.sha256(body)),
                CborUint(maxOf(0L, time)),
                CborBytes(nonce),
            ),
            allowText = true,
        )
        val signature = TeamSuite.signEd25519(seed, DOMAIN + payload)
        val base64 = Base64.getEncoder()
        return "${base64.encodeToString(payload)}.${base64.encodeToString(signature)}"
    }

    override fun toString(): String = "SessionKey($fingerprint)"

    companion object {
        /** The request header a proof goes in. */
        const val HEADER: String = "Yuyu-Session-Proof"
        private const val SEED_SIZE = 32
        private val DOMAIN: ByteArray = "yuyu-instance/v1/session-proof\u0000".toByteArray(Charsets.US_ASCII)

        fun generate(): SessionKey = SessionKey(CryptoPrimitives.randomBytes(SEED_SIZE))

        /** Null for anything [forStore] does not write. */
        fun fromStore(text: String): SessionKey? {
            val seed = try {
                Base64.getDecoder().decode(text)
            } catch (_: IllegalArgumentException) {
                return null
            }
            return if (seed.size == SEED_SIZE) SessionKey(seed) else null
        }
    }
}
