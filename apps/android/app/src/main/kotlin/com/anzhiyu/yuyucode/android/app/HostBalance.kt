package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.HostProviderBalance
import com.anzhiyu.yuyucode.kit.model.refreshedBalance
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.withTimeoutOrNull

internal suspend fun MutableStateFlow<HostUiState>.refreshUsageBalance(
    provider: HostModelProvider, epoch: Long? = value.onlineEpoch, active: () -> Boolean = { true },
    read: suspend () -> HostProviderBalance?,
): HostProviderBalance? {
    if (epoch == null || value.onlineEpoch != epoch) return null
    val answer = try {
        withTimeoutOrNull(30_000L) { read() }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
    currentCoroutineContext().ensureActive()
    if (!active() || value.onlineEpoch != epoch) return null
    val reading = refreshedBalance(answer, provider.balance)
    // A push, another read or an edit may already have replaced the original provider.
    val latest = updateAndGet { state ->
        val index = state.providers.indexOf(provider)
        if (index < 0 || state.onlineEpoch != epoch) return@updateAndGet state
        val providers = state.providers.toMutableList()
        providers[index] = provider.copy(balance = reading.copy(phoneRefreshFailed = !reading.error.isNullOrEmpty()))
        state.copy(providers = providers)
    }
    return reading.takeIf { latest.onlineEpoch == epoch }
}

private fun HostModelProvider.sameConfiguration(other: HostModelProvider) =
    copy(balance = other.balance, status = other.status) == other

// A list fetched alongside a refresh can arrive after the more recent balance.
internal fun HostModelProvider.mergingBalance(previous: HostModelProvider?): HostModelProvider {
    val old = previous?.balance ?: return this
    val next = balance ?: return this
    if (!sameConfiguration(previous)) return this
    if (old.fetchedAt > next.fetchedAt && next.copy(fetchedAt = old.fetchedAt) == old) return copy(balance = old)
    if (old.fetchedAt != next.fetchedAt || !old.phoneRefreshFailed) return this
    return copy(balance = next.copy(error = next.error?.takeIf { it.isNotEmpty() } ?: old.error, phoneRefreshFailed = true))
}

internal fun List<HostModelProvider>.mergingBalances(previous: List<HostModelProvider>): List<HostModelProvider> {
    val byId = previous.associateBy { it.id }
    return map { it.mergingBalance(byId[it.id]) }
}
