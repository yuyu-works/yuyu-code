package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.HostProviderBalance
import com.anzhiyu.yuyucode.kit.model.refreshedBalance
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

internal suspend fun MutableStateFlow<HostUiState>.refreshUsageBalance(
    provider: HostModelProvider, active: () -> Boolean = { true }, read: suspend () -> HostProviderBalance?,
): HostProviderBalance? {
    val epoch = value.onlineEpoch ?: return null
    val answer = try {
        read()
    } catch (_: Exception) {
        null
    }
    // A request timeout is a failed reading. Cancelling the whole page is not.
    currentCoroutineContext().ensureActive()
    if (!active() || value.onlineEpoch != epoch) return null
    val reading = refreshedBalance(answer, provider.balance)
    update { state ->
        val index = state.providers.indexOf(provider)
        if (state.onlineEpoch != epoch || index < 0) state
        else state.copy(providers = state.providers.toMutableList().apply { this[index] = provider.copy(balance = reading) })
    }
    return reading
}

// A list read after a timeout can repeat the last successful value. A status check alone
// does not change the provider, but a new reading or an edit must supersede the failure.
internal fun HostModelProvider.retainingBalanceFailure(previous: HostModelProvider?): HostModelProvider {
    val old = previous?.balance ?: return this
    if (old.error.isNullOrEmpty() || !balance?.error.isNullOrEmpty() || (balance?.fetchedAt ?: 0.0) != old.fetchedAt ||
        previous.copy(status = status, balance = balance) != this
    ) return this
    return copy(balance = (balance ?: old).copy(error = old.error))
}

internal fun List<HostModelProvider>.retainingBalanceFailures(previous: List<HostModelProvider>): List<HostModelProvider> {
    val failed = previous.filterNot { it.balance?.error.isNullOrEmpty() }.associateBy { it.id }
    return if (failed.isEmpty()) this else map { it.retainingBalanceFailure(failed[it.id]) }
}
