package com.anzhiyu.yuyucode.kit.model

import java.net.URI

data class BalanceSource(
    val hostId: String,
    val hostName: String,
    val provider: HostModelProvider,
    val users: List<String>,
    val online: Boolean,
    val failedAt: Double? = null,
) {
    val key = "$hostId/${provider.id}"
    // A failed RPC dates the displayed amount without demoting it behind older copies.
    val reading = provider.balance.let { balance ->
        if (failedAt == (balance?.fetchedAt ?: 0.0) && balance?.error.isNullOrEmpty()) {
            UsageMoney("failed", old = balance?.total?.takeIf { it.isFinite() },
                currency = balance?.currency, at = balance?.fetchedAt)
        } else usageMoney(provider.isLocal, provider.balanceSpec?.reader, balance)
    }
}

data class ProviderRow(
    val source: BalanceSource,
    val target: BalanceSource,
    val users: List<String>,
    val computer: String?,
) {
    val provider get() = source.provider
    val reading get() = source.reading
    val online get() = target.online
}

data class UsageBalances(
    val rows: Map<String, ProviderRow>,
    val page: BalancePage,
    val contributingAccounts: Int,
    val hasSeparateBalances: Boolean,
)

private data class BalanceAccount(
    val service: String,
    val currency: String?,
    val identity: String,
    val knownWallet: Boolean,
)

private fun BalanceSource.account(scope: String? = provider.balance?.scope): BalanceAccount {
    val suffix = provider.key.last4?.takeIf { it.isNotBlank() }
    val service = provider.presetId?.takeIf { it.isNotBlank() }?.let { "preset:$it" }
        ?: provider.endpoints.primaryHost?.lowercase()?.let { "host:$it" }
    val wallet = provider.balance?.accountId?.trim()?.takeIf { it.isNotEmpty() && scope != "key" }
    val currency = (provider.balance?.currency ?: provider.currency)?.trim()?.uppercase()
    val identity = when {
        wallet != null -> "wallet:$wallet"
        suffix != null -> "copy:$suffix:${scope.orEmpty()}"
        else -> "single:$key"
    }
    return BalanceAccount(service ?: "single:$key", currency, identity, wallet != null)
}

// A preset and a custom provider may reach the same service through any of their endpoints.
private fun BalanceSource.endpointHosts(): List<String> = ProviderProtocol.entries.mapNotNull { protocol ->
    val url = provider.endpoints.url(protocol) ?: return@mapNotNull null
    runCatching { URI(url).host }.getOrNull()?.lowercase()?.trimEnd('.')?.let { "host:$it" }
}

private val readingOrder = compareBy<BalanceSource> {
    val balance = it.provider.balance
    balance != null && balance.error.isNullOrEmpty()
}.thenBy { it.provider.balance?.fetchedAt ?: Double.NEGATIVE_INFINITY }.thenBy { it.online }

// Older computers omit scope. Only borrow it from an unambiguous copy of the same key.
private fun resolveScopes(sources: List<BalanceSource>): List<Pair<BalanceAccount, BalanceSource>> {
    fun copyKey(source: BalanceSource): Triple<String, String?, String>? {
        val suffix = source.provider.key.last4?.takeIf { it.isNotBlank() } ?: return null
        val account = source.account()
        return Triple(account.service, account.currency, suffix)
    }
    val scopes = sources.groupBy(::copyKey).mapValues { (_, copies) ->
        copies.mapNotNull { it.provider.balance?.scope }.distinct().singleOrNull()
    }
    return sources.map { source ->
        val balance = source.provider.balance
        val scope = balance?.scope ?: copyKey(source)?.let { scopes[it] }
        val resolved = if (scope == null || balance == null || balance.scope != null) source
            else source.copy(provider = source.provider.copy(balance = balance.copy(scope = scope)))
        resolved.account(scope) to resolved
    }
}

fun usageBalances(sources: List<BalanceSource>): UsageBalances {
    val remote = resolveScopes(sources.filterNot { it.provider.isLocal })
    val accounts = remote.groupBy({ it.first }, { it.second })
    val unique = accounts.mapValues { (_, copies) -> copies.maxWith(readingOrder).reading }
    val wallets = mutableMapOf<Pair<String, String?>, MutableSet<BalanceAccount>>()
    for ((account, reading) in unique) {
        if (reading.amount == null) continue
        val origins = accounts.getValue(account).flatMap { it.endpointHosts() } + account.service
        for (origin in origins) wallets.getOrPut(origin to account.currency) { mutableSetOf() }.add(account)
    }
    val separate = wallets.values.filter { group ->
        group.size > 1 && (group.any { !it.knownWallet } || group.distinctBy { it.identity }.size < group.size)
    }.flatten().toSet()
    // Keep alerts for empty wallets even when the amounts cannot be added safely.
    val totals = unique.map { (account, reading) ->
        if (account in separate) reading.copy(amount = null) else reading
    }

    // A name is a card label, not part of the billing identity.
    val cards = remote.groupBy({ (account, source) -> account to source.provider.name }, { it.second })
    val names = cards.keys.groupingBy { it.second }.eachCount()
    val rows = cards.values.associate { copies ->
        val source = copies.maxWith(readingOrder)
        val target = if (source.online) source else copies.filter { it.online }.maxWithOrNull(readingOrder) ?: source
        copies.first().key to ProviderRow(
            source, target, copies.flatMap { it.users }.distinct(),
            target.hostName.takeIf { names.getValue(source.provider.name) > 1 },
        )
    }
    val page = balancePage(rows.mapValues { it.value.reading }, totals)
    val count = totals.count {
        val amount = if (page.keyTotals) it.left else it.amount
        amount != null && amount > 0
    }
    return UsageBalances(rows, page, count, separate.isNotEmpty())
}
