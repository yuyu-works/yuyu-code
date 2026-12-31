package com.anzhiyu.yuyucode.kit.model

data class BalanceSource(
    val hostId: String,
    val hostName: String,
    val provider: HostModelProvider,
    val users: List<String>,
    val online: Boolean,
) {
    val key = "$hostId/${provider.id}"
    val reading = usageMoney(provider.isLocal, provider.balanceSpec?.reader, provider.balance)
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
)

private data class BalanceAccount(
    val service: String,
    val suffix: String = "",
    val currency: String? = null,
)

private fun BalanceSource.account(): BalanceAccount {
    val suffix = provider.key.last4?.takeIf { it.isNotBlank() }
    val service = provider.presetId?.takeIf { it.isNotBlank() }?.let { "preset:$it" }
        ?: provider.endpoints.primaryHost?.lowercase()?.let { "host:$it" }
    if (suffix == null || service == null) return BalanceAccount("single:$key")
    return BalanceAccount(service, suffix, provider.balance?.currency ?: provider.currency)
}

private val readingOrder = compareBy<BalanceSource> {
    val balance = it.provider.balance
    balance != null && balance.error.isNullOrEmpty()
}.thenBy { it.provider.balance?.fetchedAt ?: Double.NEGATIVE_INFINITY }.thenBy { it.online }

fun usageBalances(sources: List<BalanceSource>): UsageBalances {
    val remote = sources.filterNot { it.provider.isLocal }.map { it.account() to it }
    val accounts = remote.groupBy({ it.first }, { it.second })
    val totals = accounts.values.map { it.maxWith(readingOrder).reading }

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
        val amount = if (page.title.kind == "keys") it.left else it.amount ?: it.old
        amount != null && amount > 0
    }
    return UsageBalances(rows, page, count)
}
