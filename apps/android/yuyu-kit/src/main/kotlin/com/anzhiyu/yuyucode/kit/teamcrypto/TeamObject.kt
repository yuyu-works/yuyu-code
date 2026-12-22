package com.anzhiyu.yuyucode.kit.teamcrypto

import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class ObjectContext(
    val scope: Scope,
    val type: Int,
    val id: ByteArray,
    val version: Long,
    val epoch: Long,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is ObjectContext &&
                scope == other.scope &&
                type == other.type &&
                id.contentEquals(other.id) &&
                version == other.version &&
                epoch == other.epoch
            )

    override fun hashCode(): Int {
        var result = scope.hashCode()
        result = 31 * result + type
        result = 31 * result + id.contentHashCode()
        result = 31 * result + version.hashCode()
        result = 31 * result + epoch.hashCode()
        return result
    }
}

data class VerifiedObjectHeader(
    val ctx: ObjectContext,
    val signer: ByteArray,
    val pk: ByteArray,
    val teamHead: ChainHead,
    val projectHead: ChainHead?,
    val nonce: ByteArray,
    val wrapNonce: ByteArray,
    val wrapped: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is VerifiedObjectHeader &&
                ctx == other.ctx &&
                signer.contentEquals(other.signer) &&
                pk.contentEquals(other.pk) &&
                teamHead == other.teamHead &&
                projectHead == other.projectHead &&
                nonce.contentEquals(other.nonce) &&
                wrapNonce.contentEquals(other.wrapNonce) &&
                wrapped.contentEquals(other.wrapped)
            )

    override fun hashCode(): Int {
        var result = ctx.hashCode()
        result = 31 * result + signer.contentHashCode()
        result = 31 * result + pk.contentHashCode()
        result = 31 * result + teamHead.hashCode()
        result = 31 * result + (projectHead?.hashCode() ?: 0)
        result = 31 * result + nonce.contentHashCode()
        result = 31 * result + wrapNonce.contentHashCode()
        result = 31 * result + wrapped.contentHashCode()
        return result
    }
}

data class SealedObject(
    val body: ByteArray,
    val ciphertext: ByteArray,
    val signature: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is SealedObject &&
                body.contentEquals(other.body) &&
                ciphertext.contentEquals(other.ciphertext) &&
                signature.contentEquals(other.signature)
            )

    override fun hashCode(): Int {
        var result = body.contentHashCode()
        result = 31 * result + ciphertext.contentHashCode()
        result = 31 * result + signature.contentHashCode()
        return result
    }
}

object TeamObject {
    private const val GCM_TAG_BITS = 128
    private const val GCM_TAG_BYTES = 16
    private const val MAX_RESOURCE_PLAIN = 256 shl 10
    private const val MAX_OTHER_PLAIN = 32 shl 10
    private val FORBIDDEN_URL_CHARS = Regex("[?#@]")

    private fun aesGcmEncrypt(key: ByteArray, nonce: ByteArray, plaintext: ByteArray, aad: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, nonce))
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(plaintext)
    }

    private fun aesGcmDecrypt(key: ByteArray, nonce: ByteArray, ciphertext: ByteArray, aad: ByteArray): ByteArray {
        if (ciphertext.size < GCM_TAG_BYTES) throw GeneralSecurityException("ciphertext shorter than GCM tag")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, nonce))
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(ciphertext)
    }

    fun wrapAad(ctx: ObjectContext): ByteArray {
        val sv = TeamSuite.scopeValues(ctx.scope)
        return TeamSuite.message(
            "wrap",
            TeamCbor.encode(
                TeamCbor.fields(
                    CborUint(1L),
                    sv[0],
                    sv[1],
                    sv[2],
                    CborUint(ctx.type.toLong()),
                    CborBytes(TeamSuite.requireSize(ctx.id, 16)),
                    CborUint(ctx.version),
                    CborUint(ctx.epoch),
                ),
            ),
        )
    }

    fun objectAad(header: ByteArray): ByteArray = TeamSuite.message("object", header)

    fun objectDigest(header: ByteArray, ciphertext: ByteArray): ByteArray =
        TeamSuite.sha256(header, ciphertext)

    private fun bucket(size: Int): Int {
        protocolCheck(size > 0)
        return when {
            size <= 4096 -> ((size + 255) / 256) * 256
            size <= 65536 -> ((size + 1023) / 1024) * 1024
            else -> ((size + 16383) / 16384) * 16384
        }
    }

    fun pad7816(plain: ByteArray, type: Int): ByteArray {
        val maxLen = if (type == 3) MAX_RESOURCE_PLAIN else MAX_OTHER_PLAIN
        protocolCheck(plain.size < maxLen, ProtocolReason.INVALID_OBJECT)
        val length = bucket(plain.size + 1)
        protocolCheck(length <= maxLen, ProtocolReason.INVALID_OBJECT)
        val out = ByteArray(length)
        plain.copyInto(out, 0)
        out[plain.size] = 0x80.toByte()
        return out
    }

    fun unpad7816(padded: ByteArray, type: Int): ByteArray {
        val maxLen = if (type == 3) MAX_RESOURCE_PLAIN else MAX_OTHER_PLAIN
        protocolCheck(padded.isNotEmpty() && padded.size <= maxLen && padded.size % 256 == 0)
        var i = padded.size - 1
        while (i >= 0 && padded[i] == 0.toByte()) i--
        protocolCheck(i >= 0 && (padded[i].toInt() and 0xFF) == 0x80, ProtocolReason.INVALID_OBJECT)
        val plain = padded.copyOfRange(0, i)
        protocolCheck(bucket(plain.size + 1) == padded.size, ProtocolReason.INVALID_OBJECT)
        return plain
    }

    fun wrapDek(key: ByteArray, nonce: ByteArray, dek: ByteArray, aad: ByteArray): ByteArray =
        aesGcmEncrypt(
            TeamSuite.requireSize(key, 32),
            TeamSuite.requireSize(nonce, 12),
            TeamSuite.requireSize(dek, 32),
            aad,
        )

    fun unwrapDek(key: ByteArray, nonce: ByteArray, wrapped: ByteArray, aad: ByteArray): ByteArray =
        try {
            aesGcmDecrypt(
                TeamSuite.requireSize(key, 32),
                TeamSuite.requireSize(nonce, 12),
                TeamSuite.requireSize(wrapped, 48),
                aad,
            )
        } catch (_: Exception) {
            throw TeamCryptoException(ProtocolReason.INVALID_OBJECT)
        }

    fun encryptObject(
        dek: ByteArray,
        nonce: ByteArray,
        header: ByteArray,
        plain: ByteArray,
        type: Int,
    ): ByteArray {
        val padded = pad7816(plain, type)
        try {
            return aesGcmEncrypt(
                TeamSuite.requireSize(dek, 32),
                TeamSuite.requireSize(nonce, 12),
                padded,
                objectAad(header),
            )
        } finally {
            padded.fill(0)
        }
    }

    fun decryptObject(
        dek: ByteArray,
        nonce: ByteArray,
        header: ByteArray,
        ciphertext: ByteArray,
        type: Int,
    ): ByteArray {
        var padded: ByteArray? = null
        return try {
            padded = aesGcmDecrypt(
                TeamSuite.requireSize(dek, 32),
                TeamSuite.requireSize(nonce, 12),
                ciphertext,
                objectAad(header),
            )
            unpad7816(padded, type)
        } catch (_: Exception) {
            throw TeamCryptoException(ProtocolReason.INVALID_OBJECT)
        } finally {
            padded?.fill(0)
        }
    }

    fun payload(type: Int, raw: ByteArray): CborValue {
        val v = TeamCbor.decode(raw, allowText = true)

        fun text(item: CborValue?, minBytes: Int, maxBytes: Int): String {
            protocolCheck(item is CborText)
            val s = (item as CborText).value
            val size = TeamCbor.encodeUtf8Strict(s).size
            protocolCheck(size in minBytes..maxBytes)
            return s
        }

        when (type) {
            1 -> {
                val m = TeamCbor.map(v, intArrayOf(0), intArrayOf(1))
                text(m[0], 1, 128)
                if (m.containsKey(1)) text(m[1], 0, 2048)
            }
            2 -> {
                val m = TeamCbor.map(v, intArrayOf(0, 1), intArrayOf(2, 3, 4))
                TeamCbor.uint(m[0], 1, 4)
                val url = text(m[1], 1, 1024)
                protocolCheck(!FORBIDDEN_URL_CHARS.containsMatchIn(url))
                for (k in intArrayOf(2, 3, 4)) {
                    if (m.containsKey(k)) text(m[k], 1, if (k == 4) 128 else 256)
                }
            }
            3 -> {
                val m = TeamCbor.map(v, intArrayOf(0, 1, 2), intArrayOf(3))
                TeamCbor.uint(m[0], 1, 2)
                text(m[1], 1, 128)
                text(m[2], 0, MAX_RESOURCE_PLAIN)
                if (m.containsKey(3)) text(m[3], 0, 512)
            }
            4, 5 -> {
                val m = TeamCbor.map(v, intArrayOf(0))
                for (entry in TeamCbor.list(m[0])) {
                    val row = TeamCbor.list(entry, type, type)
                    TeamCbor.bytes(row[0], 16)
                    TeamCbor.uint(row[1], 1, 2)
                    TeamCbor.uint(row[2], 1)
                    if (type == 4) {
                        TeamCbor.bytes(row[3], 32)
                    } else {
                        TeamCbor.uint(row[3], 1, 4)
                        TeamCbor.uint(row[4], 1, 2)
                    }
                }
            }
            else -> throw TeamCryptoException(ProtocolReason.INVALID_FORMAT)
        }
        return v
    }

    private fun verifyAuthor(
        state: ChainState,
        team: ChainState?,
        record: SignedRecord,
        rewrap: Boolean,
    ): VerifiedObjectHeader {
        protocolCheck(!state.recovering, ProtocolReason.COMMIT_FORBIDDEN)
        val required = if (rewrap) {
            intArrayOf(0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12)
        } else {
            intArrayOf(0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13)
        }
        val m = TeamCbor.map(TeamCbor.decode(record.body), required, intArrayOf(3, 10))
        val ctx = ObjectContext(
            scope = Scope(
                instance = TeamCbor.bytes(m[1], 16),
                team = TeamCbor.bytes(m[2], 16),
                project = if (m.containsKey(3)) TeamCbor.bytes(m[3], 16) else null,
            ),
            type = TeamCbor.uint(m[4], 1, 5).toInt(),
            id = TeamCbor.bytes(m[5], 16),
            version = TeamCbor.uint(m[6], 1),
            epoch = TeamCbor.uint(m[7], 1),
        )
        protocolCheck(
            TeamCbor.uint(m[0]) == 1L &&
                TeamSuite.sameScope(ctx.scope, state.scope) &&
                TeamChain.validObjectId(state, ctx.type, ctx.id) &&
                (ctx.scope.project != null) == m.containsKey(10),
        )
        val th = TeamSuite.head(m[9])
        val ph = if (m.containsKey(10)) TeamSuite.head(m[10]) else null
        val t = if (state.project != null) team else state
        protocolCheck(
            t != null &&
                t.project == null &&
                TeamSuite.equalConstantTime(t.instance, state.instance) &&
                TeamSuite.equalConstantTime(t.team, state.team) &&
                TeamSuite.matches(th, t.head) &&
                (state.project == null ||
                    (ph != null &&
                        TeamSuite.matches(ph, state.head) &&
                        state.teamHead != null &&
                        th.seq >= state.teamHead.seq)),
            ProtocolReason.CHAIN_CONFLICT,
        )
        protocolCheck(state.epoch == ctx.epoch, ProtocolReason.STALE_EPOCH)
        val signer = TeamCbor.bytes(m[8], 16)
        val d = t!!.devices[TeamSuite.hexEncode(signer)]
        protocolCheck(
            d != null &&
                !d.revoked &&
                d.kind <= 2 &&
                if (state.project != null) TeamChain.lead(state, t, d.account) else TeamChain.manager(t, d.account),
            ProtocolReason.COMMIT_FORBIDDEN,
        )
        return VerifiedObjectHeader(
            ctx = ctx,
            signer = signer,
            pk = d!!.sign,
            teamHead = th,
            projectHead = ph,
            nonce = TeamCbor.bytes(m[11], 12),
            wrapNonce = TeamCbor.bytes(m[if (rewrap) 11 else 12], 12),
            wrapped = TeamCbor.bytes(m[if (rewrap) 12 else 13], 48),
        )
    }

    fun verifyObject(
        state: ChainState,
        team: ChainState?,
        record: SignedRecord,
        ciphertext: ByteArray,
        publication: ChainPublication? = null,
    ): VerifiedObjectHeader {
        val h = verifyAuthor(state, team, record, rewrap = false)
        val plainLen = ciphertext.size - GCM_TAG_BYTES
        val maxLen = if (h.ctx.type == 3) MAX_RESOURCE_PLAIN else MAX_OTHER_PLAIN
        protocolCheck(
            plainLen > 0 && plainLen <= maxLen && plainLen == bucket(plainLen),
            ProtocolReason.INVALID_OBJECT,
        )
        if (h.ctx.type != 3) {
            protocolCheck(
                publication != null &&
                    publication.version == h.ctx.version &&
                    publication.type == h.ctx.type &&
                    TeamSuite.equalConstantTime(publication.id, h.ctx.id) &&
                    TeamSuite.equalConstantTime(publication.signer, h.signer) &&
                    TeamSuite.matches(publication.previous, state.head) &&
                    TeamSuite.matches(publication.team, h.teamHead) &&
                    TeamSuite.equalConstantTime(publication.digest, objectDigest(record.body, ciphertext)),
                ProtocolReason.INVALID_OBJECT,
            )
        }
        protocolCheck(
            TeamSuite.verify(
                h.pk,
                TeamSuite.message("object-sig", record.body, TeamSuite.sha256(ciphertext)),
                record.signature,
            ),
            ProtocolReason.INVALID_SIGNATURE,
        )
        return h
    }

    fun verifyRewrap(
        state: ChainState,
        team: ChainState?,
        record: SignedRecord,
        original: ObjectContext,
    ): VerifiedObjectHeader {
        val h = verifyAuthor(state, team, record, rewrap = true)
        protocolCheck(
            TeamSuite.sameScope(h.ctx.scope, original.scope) &&
                h.ctx.type == original.type &&
                TeamSuite.equalConstantTime(h.ctx.id, original.id) &&
                h.ctx.version == original.version,
        )
        protocolCheck(h.ctx.epoch > original.epoch, ProtocolReason.STALE_EPOCH)
        protocolCheck(
            TeamSuite.verify(h.pk, TeamSuite.message("rewrap-sig", record.body), record.signature),
            ProtocolReason.INVALID_SIGNATURE,
        )
        return h
    }

    fun sealObject(
        ctx: ObjectContext,
        state: ChainState,
        team: ChainState?,
        signer: ByteArray,
        seed: ByteArray,
        key: ByteArray,
        plain: ByteArray,
    ): SealedObject {
        payload(ctx.type, plain)
        val nonce = TeamSuite.randomBytes(12)
        val wrapNonce = TeamSuite.randomBytes(12)
        val dek = TeamSuite.randomBytes(32)
        try {
            val teamState = team ?: state
            val tHead = protocolRequireNotNull(teamState.head, ProtocolReason.CHAIN_CONFLICT)
            val pHead = if (ctx.scope.project != null) {
                protocolRequireNotNull(state.head, ProtocolReason.CHAIN_CONFLICT)
            } else {
                null
            }
            val sv = TeamSuite.scopeValues(ctx.scope)
            val body = TeamCbor.encode(
                TeamCbor.fields(
                    CborUint(1L),
                    sv[0],
                    sv[1],
                    sv[2],
                    CborUint(ctx.type.toLong()),
                    CborBytes(ctx.id),
                    CborUint(ctx.version),
                    CborUint(ctx.epoch),
                    CborBytes(signer),
                    TeamSuite.headToCbor(tHead),
                    pHead?.let(TeamSuite::headToCbor),
                    CborBytes(nonce),
                    CborBytes(wrapNonce),
                    CborBytes(wrapDek(key, wrapNonce, dek, wrapAad(ctx))),
                ),
            )
            val ciphertext = encryptObject(dek, nonce, body, plain, ctx.type)
            val signature = TeamSuite.signEd25519(
                seed,
                TeamSuite.message("object-sig", body, TeamSuite.sha256(ciphertext)),
            )
            val h = verifyAuthor(state, team, SignedRecord(body, signature), rewrap = false)
            protocolCheck(
                TeamSuite.equalConstantTime(h.pk, TeamSuite.ed25519PublicKey(seed)),
                ProtocolReason.COMMIT_FORBIDDEN,
            )
            return SealedObject(body = body, ciphertext = ciphertext, signature = signature)
        } finally {
            dek.fill(0)
        }
    }

    fun rewrap(
        ctx: ObjectContext,
        state: ChainState,
        team: ChainState?,
        signer: ByteArray,
        seed: ByteArray,
        key: ByteArray,
        dek: ByteArray,
    ): SignedRecord {
        val nonce = TeamSuite.randomBytes(12)
        val wrapped = wrapDek(key, nonce, dek, wrapAad(ctx.copy(epoch = state.epoch)))
        val teamState = team ?: state
        val tHead = protocolRequireNotNull(teamState.head, ProtocolReason.CHAIN_CONFLICT)
        val pHead = if (ctx.scope.project != null) {
            protocolRequireNotNull(state.head, ProtocolReason.CHAIN_CONFLICT)
        } else {
            null
        }
        val sv = TeamSuite.scopeValues(ctx.scope)
        val result = TeamSuite.signBody(
            "rewrap-sig",
            TeamCbor.fields(
                CborUint(1L),
                sv[0],
                sv[1],
                sv[2],
                CborUint(ctx.type.toLong()),
                CborBytes(ctx.id),
                CborUint(ctx.version),
                CborUint(state.epoch),
                CborBytes(signer),
                TeamSuite.headToCbor(tHead),
                pHead?.let(TeamSuite::headToCbor),
                CborBytes(nonce),
                CborBytes(wrapped),
            ),
            seed,
        )
        verifyRewrap(state, team, result, ctx)
        return result
    }
}
