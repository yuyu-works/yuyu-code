package com.anzhiyu.yuyucode.kit.teamcrypto

import org.bouncycastle.crypto.hpke.HPKE

data class EnvelopeContext(
    val scope: Scope,
    val epoch: Long,
    val recipient: ByteArray,
    val check: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is EnvelopeContext &&
                scope == other.scope &&
                epoch == other.epoch &&
                recipient.contentEquals(other.recipient) &&
                check.contentEquals(other.check)
            )

    override fun hashCode(): Int {
        var result = scope.hashCode()
        result = 31 * result + epoch.hashCode()
        result = 31 * result + recipient.contentHashCode()
        result = 31 * result + check.contentHashCode()
        return result
    }
}

object TeamEnvelope {
    private val emptyAad = ByteArray(0)

    // Allocate a fresh HPKE instance per operation because BouncyCastle's DHKEM and HKDF hold mutable state.
    private fun createHpke(): HPKE = HPKE(
        HPKE.mode_base,
        HPKE.kem_X25519_SHA256,
        HPKE.kdf_HKDF_SHA256,
        HPKE.aead_AES_GCM256,
    )

    fun envelopeInfo(ctx: EnvelopeContext): ByteArray {
        protocolCheck(ctx.epoch in 1L..MAX_SAFE_UINT)
        val sv = TeamSuite.scopeValues(ctx.scope)
        return TeamSuite.message(
            "envelope",
            TeamCbor.encode(
                TeamCbor.fields(
                    sv[0],
                    sv[1],
                    sv[2],
                    CborUint(ctx.epoch),
                    CborBytes(TeamSuite.requireSize(ctx.recipient, 16)),
                    CborBytes(TeamSuite.requireSize(ctx.check, 32)),
                ),
            ),
        )
    }

    fun sealEnvelope(ctx: EnvelopeContext, recipientKemPk: ByteArray, key: ByteArray): ByteArray {
        val data = key.copyOf()
        val pk = recipientKemPk.copyOf()
        try {
            protocolCheck(
                TeamSuite.validKemKey(pk) &&
                    TeamSuite.equalConstantTime(TeamSuite.keyCheck(ctx.scope, ctx.epoch, data), ctx.check),
                ProtocolReason.INVALID_ENVELOPE,
            )
            val info = envelopeInfo(ctx)
            val hpke = createHpke()
            val recipientPublic = hpke.deserializePublicKey(pk)
            val sender = hpke.setupBaseS(recipientPublic, info)
            val enc = sender.encapsulation
            val ct = sender.seal(emptyAad, data)
            val sealed = TeamSuite.concat(enc, ct)
            protocolCheck(sealed.size == 80, ProtocolReason.INVALID_ENVELOPE)
            return sealed
        } catch (_: Exception) {
            throw TeamCryptoException(ProtocolReason.INVALID_ENVELOPE)
        } finally {
            data.fill(0)
        }
    }

    fun openEnvelope(ctx: EnvelopeContext, recipientKemSecret: ByteArray, input: ByteArray): ByteArray {
        val sk = recipientKemSecret.copyOf()
        var opened: ByteArray? = null
        var verified = false
        try {
            val sealed = input.copyOf()
            protocolCheck(sealed.size == 80 && sk.size == 32, ProtocolReason.INVALID_ENVELOPE)
            val snapshotScope = Scope(
                instance = ctx.scope.instance.copyOf(),
                team = ctx.scope.team.copyOf(),
                project = ctx.scope.project?.copyOf(),
            )
            val snapshotEpoch = ctx.epoch
            val snapshotCheck = ctx.check.copyOf()
            val snapshotCtx = EnvelopeContext(snapshotScope, snapshotEpoch, ctx.recipient.copyOf(), snapshotCheck)
            val info = envelopeInfo(snapshotCtx)
            val hpke = createHpke()
            val recipientKeyPair = hpke.deserializePrivateKey(sk, null)
            val enc = sealed.copyOfRange(0, 32)
            val ct = sealed.copyOfRange(32, 80)
            val receiver = hpke.setupBaseR(enc, recipientKeyPair, info)
            val key = receiver.open(emptyAad, ct)
            opened = key
            if (key.size != 32 || !TeamSuite.equalConstantTime(TeamSuite.keyCheck(snapshotScope, snapshotEpoch, key), snapshotCheck)) {
                throw TeamCryptoException(ProtocolReason.INVALID_ENVELOPE)
            }
            verified = true
            return key
        } catch (_: Exception) {
            throw TeamCryptoException(ProtocolReason.INVALID_ENVELOPE)
        } finally {
            if (!verified) opened?.fill(0)
            sk.fill(0)
        }
    }
}
