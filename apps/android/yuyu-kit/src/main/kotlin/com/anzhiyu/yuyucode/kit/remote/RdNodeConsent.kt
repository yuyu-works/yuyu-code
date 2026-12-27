package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.flow.StateFlow

/** The picture can stay live across a control reconnect, including a quiet handoff. */
class RdNodeSwitch(private val sessions: StateFlow<Int?>) {
    private val connection = sessions.value
    fun isCurrent(): Boolean = connection != null && sessions.value == connection
}

/** One local approval shared by desktop and window viewers. Never persist a grant or a token. */
class RdNodeConsent(
    private val service: String,
    private val read: () -> String?,
    private val write: (String?) -> Unit,
) {
    // The signed node family also separates a fresh login to the same account across process death.
    private fun key(account: String, node: RdRelayGrant): String {
        val binding = listOf(service, account, node.id, node.generation.toString(), node.pin, node.family)
        return HexCodec.encode(CryptoPrimitives.sha256(binding.joinToString("\u0000").toByteArray()))
    }

    @Synchronized internal fun approved(account: String, node: RdRelayGrant) = read() == key(account, node)

    @Synchronized internal fun remember(account: String, node: RdRelayGrant, current: () -> Boolean) {
        if (current()) write(key(account, node))
    }

    @Synchronized internal fun clear() = write(null)
}
