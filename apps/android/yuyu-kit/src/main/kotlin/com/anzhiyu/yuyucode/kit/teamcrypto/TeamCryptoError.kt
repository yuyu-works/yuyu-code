package com.anzhiyu.yuyucode.kit.teamcrypto

enum class ProtocolReason(val code: String) {
    INVALID_FORMAT("invalid_format"),
    INVALID_SIGNATURE("invalid_signature"),
    INVALID_COMMIT("invalid_commit"),
    CHAIN_CONFLICT("chain_conflict"),
    SYNC_REQUIRED("sync_required"),
    COMMIT_FORBIDDEN("commit_forbidden"),
    INVALID_RECIPIENTS("invalid_recipients"),
    STALE_EPOCH("stale_epoch"),
    INVALID_OBJECT("invalid_object"),
    INVALID_RECEIPT("invalid_receipt"),
    INVALID_ENVELOPE("invalid_envelope"),
    OFFLINE_ONLY("offline_only"),
}

class TeamCryptoException(
    val reason: ProtocolReason,
    cause: Throwable? = null,
) : Exception(reason.code, cause)

internal fun protocolCheck(condition: Boolean, reason: ProtocolReason = ProtocolReason.INVALID_FORMAT) {
    if (!condition) throw TeamCryptoException(reason)
}

internal fun <T> protocolRequireNotNull(
    value: T?,
    reason: ProtocolReason = ProtocolReason.INVALID_FORMAT,
): T = value ?: throw TeamCryptoException(reason)
