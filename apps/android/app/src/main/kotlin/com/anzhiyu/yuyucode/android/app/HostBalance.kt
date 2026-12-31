package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.HostProviderBalance
import com.anzhiyu.yuyucode.kit.model.refreshedBalance
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.withTimeoutOrNull

private fun HostModelProvider.sameConfiguration(other: HostModelProvider) =
    copy(status = other.status, balance = other.balance) == other

// Each computer owns its requests. Card retries and page refreshes await the same reply.
internal class BalanceRequests(
    private val state: MutableStateFlow<HostUiState>, private val active: () -> Boolean = { true },
) {
    private val pending = MutableStateFlow<Map<String, CompletableDeferred<HostProviderBalance?>>>(emptyMap())
    val inFlight = pending.asStateFlow()

    suspend fun refresh(
        provider: HostModelProvider, epoch: Long? = state.value.onlineEpoch, read: suspend () -> HostProviderBalance?,
    ): HostProviderBalance? {
        if (epoch == null || state.value.onlineEpoch != epoch) return null
        val current = state.value.providers.firstOrNull { it.id == provider.id } ?: return null
        if (!provider.sameConfiguration(current)) return null
        val id = provider.id
        val own = CompletableDeferred<HostProviderBalance?>()
        val request = pending.updateAndGet { if (id in it) it else it + (id to own) }.getValue(id)
        if (request !== own) {
            val result = request.await() ?: return null
            val latest = state.value
            return result.takeIf {
                latest.onlineEpoch == epoch && latest.providers.any { it.balance == result && current.sameConfiguration(it) }
            }
        }
        var result: HostProviderBalance? = null
        try {
            result = readAndApply(current, epoch, read)
            return result
        } finally {
            pending.update { it - id }
            own.complete(result)
        }
    }

    private suspend fun readAndApply(
        current: HostModelProvider, epoch: Long, read: suspend () -> HostProviderBalance?,
    ): HostProviderBalance? {
        val answer = try {
            withTimeoutOrNull(30_000L) { read() }
        } catch (_: Exception) {
            null
        }
        currentCoroutineContext().ensureActive()
        val result = refreshedBalance(answer, current.balance)
        val reading = result.copy(phoneRefreshFailed = !result.error.isNullOrEmpty())
        while (active()) {
            val snapshot = state.value
            if (snapshot.onlineEpoch != epoch) return null
            val index = snapshot.providers.indexOfFirst { it.id == current.id }
            val latest = snapshot.providers.getOrNull(index) ?: return null
            if (!current.sameConfiguration(latest)) return null
            // The host can broadcast this exact result before the refresh reply arrives.
            if (latest.balance != current.balance && latest.balance != result) return null
            val updated = snapshot.providers.toMutableList()
            updated[index] = latest.copy(balance = reading)
            if (state.compareAndSet(snapshot, snapshot.copy(providers = updated))) return reading
        }
        return null
    }
}

// A list read after a timeout can repeat the last successful value. A status check alone
// does not change the provider, but a new reading or an edit must supersede the failure.
internal fun HostModelProvider.retainingBalanceFailure(previous: HostModelProvider?): HostModelProvider {
    val old = previous?.balance ?: return this
    val next = balance ?: return this
    if (!old.phoneRefreshFailed || next.fetchedAt != old.fetchedAt || !previous.sameConfiguration(this)) return this
    return copy(balance = next.copy(error = next.error?.takeIf { it.isNotEmpty() } ?: old.error, phoneRefreshFailed = true))
}

internal fun List<HostModelProvider>.retainingBalanceFailures(previous: List<HostModelProvider>): List<HostModelProvider> {
    val failed = previous.filter { it.balance?.phoneRefreshFailed == true }.associateBy { it.id }
    return if (failed.isEmpty()) this else map { it.retainingBalanceFailure(failed[it.id]) }
}
