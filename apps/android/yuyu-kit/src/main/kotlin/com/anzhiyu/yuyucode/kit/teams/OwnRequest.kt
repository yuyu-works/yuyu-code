package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.CborValue
import com.anzhiyu.yuyucode.kit.teamcrypto.DeviceKeys
import com.anzhiyu.yuyucode.kit.teamcrypto.Enrollment
import com.anzhiyu.yuyucode.kit.teamcrypto.GeneratedDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import java.util.UUID

/** A device to compare digits with, by the team's records, and what it put in for them. */
internal class OfferedCheck(
    val keys: DeviceKeys,
    val kind: Int,
    val account: String,
    val name: String?,
    val nonce: ByteArray,
    val expiresAtMs: Long,
) {
    val id: ByteArray get() = TeamSuite.deviceId(keys)

    /** [owner] is the account that the team belongs to. */
    fun shown(me: String, owner: String?) = DeviceCheck(
        device = TeamIds.text(id),
        account = account,
        name = name,
        kind = deviceKindOf(kind),
        fingerprint = TeamIdentity.fingerprint(keys),
        expiresAtMs = expiresAtMs,
        isMine = account == me,
        isOwner = account == owner,
    )

    fun encoded(): CborValue = TeamCbor.fields(
        CborBytes(keys.sign),
        CborBytes(keys.kem),
        CborUint(kind.toLong()),
        CborBytes(TeamIds.bytes(account)),
        CborBytes(nonce),
        CborUint(expiresAtMs),
        name?.let(::CborText),
    )

    companion object {
        fun decode(value: CborValue): OfferedCheck {
            val kept = TeamCbor.map(value, intArrayOf(0, 1, 2, 3, 4, 5), intArrayOf(6))
            return OfferedCheck(
                keys = TeamSuite.keys(kept[0], kept[1]),
                kind = TeamCbor.uint(kept[2], 1, 2).toInt(),
                account = TeamIds.text(TeamCbor.bytes(kept[3], 16)),
                name = (kept[6] as? CborText)?.value,
                nonce = TeamCbor.bytes(kept[4], 16),
                expiresAtMs = TeamCbor.uint(kept[5]),
            )
        }
    }
}

/** The invitation that a request follows, with what it says that no server knows. Only one for a single person has that. */
internal class InviteProof(val id: ByteArray, val secret: ByteArray?)

/**
 * This phone's request to be let in to a team, with what only this phone may know of it. The keys in it
 * become the phone's own once it is in. Printing it shows none of that.
 */
internal data class OwnRequest(
    val device: GeneratedDevice,
    /** What was signed. It is sent again as it is when no answer came. */
    val record: SignedRecord,
    /** What the digits depend on. The request is bound to it, and it is given away once. */
    val nonce: ByteArray,
    /** Only in the code that this phone shows. Null when it shows none. */
    val secret: ByteArray?,
    /** How long the server keeps the request. Null until it said that it has it. */
    val expiresAtMs: Long? = null,
    /** The one device to compare digits with, chosen before anything was given away. */
    val check: OfferedCheck? = null,
    /** The server has the nonce, so there are digits to compare. */
    val isRevealed: Boolean = false,
    /** The user said that the digits are the same on both sides. */
    val isMatched: Boolean = false,
) {
    val enrollment: Enrollment by lazy { TeamIdentity.verifyEnrollment(record) }
    val id: String get() = TeamIds.text(enrollment.request)
    val deviceId: ByteArray get() = TeamSuite.deviceId(device.keys())

    /** How far it is by what is kept here alone. */
    val stage: RequestStage
        get() = when {
            expiresAtMs == null -> RequestStage.SENDING
            check == null -> RequestStage.WAITING
            !isRevealed -> RequestStage.CHOSEN
            !isMatched -> RequestStage.COMPARING
            else -> RequestStage.MATCHED
        }

    /** What this phone shows for another device of the user to scan. */
    val code: String? by lazy { secret?.let { TeamIdentity.scanCode(record.body, it) } }

    /** The digits to compare. They come from what is kept here alone, so they are always the same. */
    val digits: String? by lazy {
        check?.takeIf { isRevealed }?.let { TeamIdentity.safetyCode(enrollment, nonce, it.keys, it.nonce, it.nonce) }
    }

    /** Whether [answer] shows that the device with [keys] has read this phone's code. */
    fun isAnsweredBy(keys: DeviceKeys, answer: ByteArray): Boolean =
        secret != null && TeamSuite.equalConstantTime(TeamIdentity.scanAnswer(enrollment, secret, keys), answer)

    fun shown(
        me: String,
        owner: String?,
        stage: RequestStage = this.stage,
        offers: List<OfferedCheck> = emptyList(),
    ) = RequestView(
        id = id,
        stage = stage,
        fingerprint = TeamIdentity.fingerprint(device.keys()),
        canBeScanned = secret != null,
        isByLink = enrollment.mac != null,
        expiresAtMs = expiresAtMs,
        checks = (check?.let(::listOf) ?: offers).map { it.shown(me, owner) },
    )

    override fun toString(): String = "OwnRequest(isSent=${expiresAtMs != null}, isRevealed=$isRevealed, isMatched=$isMatched)"

    fun encoded(): ByteArray = TeamCbor.encode(
        TeamCbor.fields(
            CborUint(FORMAT),
            CborBytes(device.seed),
            CborBytes(device.secret),
            CborBytes(record.body),
            CborBytes(record.signature),
            CborBytes(nonce),
            secret?.let(::CborBytes),
            expiresAtMs?.let(::CborUint),
            check?.encoded(),
            flag(isRevealed),
            flag(isMatched),
        ),
        allowText = true,
    )

    companion object {
        private const val FORMAT = 1L
        private const val PHONE = 2

        private fun flag(value: Boolean) = CborUint(if (value) 1 else 0)

        /**
         * A request with new keys, for a phone of [account]. Without [hasCode] it shows no code. When it follows an
         * invitation it names that, and shows whoever sent it that this phone has [InviteProof.secret] too.
         */
        fun of(scope: Scope, account: String, hasCode: Boolean, invite: InviteProof? = null): OwnRequest {
            val device = TeamSuite.generateDevice()
            val nonce = TeamSuite.randomBytes(16)
            val enrollment = Enrollment(
                instance = scope.instance,
                team = scope.team,
                account = TeamIds.bytes(account),
                sign = device.sign,
                kem = device.kem,
                kind = PHONE,
                commitment = TeamIdentity.nonceCommit(nonce),
                request = TeamIds.bytes(UUID.randomUUID().toString()),
                invite = invite?.id,
            )
            val mac = invite?.secret?.let { TeamIdentity.enrollMac(enrollment.applicant(), invite.id, it) }
            return OwnRequest(
                device = device,
                record = TeamIdentity.signEnrollment(enrollment.copy(mac = mac), device.seed),
                nonce = nonce,
                secret = if (hasCode) TeamSuite.randomBytes(16) else null,
            )
        }

        /** Reads what [encoded] wrote. */
        @Throws(TeamCryptoException::class)
        fun decode(raw: ByteArray): OwnRequest {
            val kept = TeamCbor.map(TeamCbor.decode(raw, allowText = true), intArrayOf(0, 1, 2, 3, 4, 5, 9, 10), intArrayOf(6, 7, 8))
            TeamCbor.uint(kept[0], FORMAT, FORMAT)
            return OwnRequest(
                device = TeamKeys.device(TeamCbor.bytes(kept[1], 32), TeamCbor.bytes(kept[2], 32)),
                record = SignedRecord(TeamCbor.bytes(kept[3]), TeamCbor.bytes(kept[4], 64)),
                nonce = TeamCbor.bytes(kept[5], 16),
                secret = kept[6]?.let { TeamCbor.bytes(it, 16) },
                expiresAtMs = kept[7]?.let { TeamCbor.uint(it) },
                check = kept[8]?.let(OfferedCheck::decode),
                isRevealed = TeamCbor.uint(kept[9], 0, 1) == 1L,
                isMatched = TeamCbor.uint(kept[10], 0, 1) == 1L,
            )
        }
    }
}
