package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.HostProviderBalance
import com.anzhiyu.yuyucode.kit.model.refreshedBalance
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withTimeoutOrNull

internal suspend fun MutableStateFlow<HostUiState>.refreshUsageBalance(
    provider: HostModelProvider, epoch: Long? = value.onlineEpoch, active: () -> Boolean = { true },
    read: suspend () -> HostProviderBalance?,
): HostProviderBalance? {
    if (epoch == null || value.onlineEpoch != epoch) return null
    val current = value.providers.firstOrNull { it.id == provider.id } ?: return null
    if (provider.copy(status = current.status, balance = current.balance) != current) return null
    val answer = try {
        withTimeoutOrNull(30_000L) { read() }
    } catch (_: Exception) {
        null
    }
    // A request timeout is a failed reading. Cancelling the whole page is not.
    currentCoroutineContext().ensureActive()
    val result = refreshedBalance(answer, current.balance)
    val reading = result.copy(phoneRefreshFailed = !result.error.isNullOrEmpty())
    while (active()) {
        val state = value
        if (state.onlineEpoch != epoch) return null
        val index = state.providers.indexOf(current)
        if (index < 0) return null
        val updated = state.providers.toMutableList()
        updated[index] = current.copy(balance = reading)
        if (compareAndSet(state, state.copy(providers = updated))) return reading
    }
    return null
}

// A list read after a timeout can repeat the last successful value. A status check alone
// does not change the provider, but a new reading or an edit must supersede the failure.
internal fun HostModelProvider.retainingBalanceFailure(previous: HostModelProvider?): HostModelProvider {
    val old = previous?.balance ?: return this
    val next = balance ?: return this
    if (!old.phoneRefreshFailed || next.fetchedAt != old.fetchedAt ||
        previous.copy(status = status, balance = next) != this
    ) return this
    return copy(balance = next.copy(error = next.error?.takeIf { it.isNotEmpty() } ?: old.error, phoneRefreshFailed = true))
}

internal fun List<HostModelProvider>.retainingBalanceFailures(previous: List<HostModelProvider>): List<HostModelProvider> {
    val failed = previous.filter { it.balance?.phoneRefreshFailed == true }.associateBy { it.id }
    return if (failed.isEmpty()) this else map { it.retainingBalanceFailure(failed[it.id]) }
}
