package com.anzhiyu.yuyucode.kit.model

data class BalanceSource(
    val hostId: String,
    val hostName: String,
    val provider: HostModelProvider,
    val users: List<String>,
    val online: Boolean,
) {
    val key = "$hostId/${provider.id}"
    internal fun reading(scope: BalanceScope) =
        usageMoney(provider.isLocal, provider.balanceSpec?.reader, provider.balance, scope)
}

data class ProviderRow(
    val source: BalanceSource,
    val target: BalanceSource,
    val users: List<String>,
    val computer: String?,
    val scope: BalanceScope,
) {
    val provider get() = source.provider
    val reading = source.reading(scope)
    val online get() = target.online
}

data class UsageBalances(
    val rows: Map<String, ProviderRow>,
    val page: BalancePage,
    val contributingAccounts: Int,
    val walletCount: Int,
    val keyTile: UsageMoney?,
    val hasSeparateBalances: Boolean,
)

private data class Service(val id: String, val currency: String)

private sealed interface Identity {
    data class Wallet(val service: Service, val id: String) : Identity
    data class Copy(val service: Service, val suffix: String) : Identity
    data class Separate(val key: String) : Identity
}

private data class Account(val identity: Identity, val scope: BalanceScope)

private val BalanceSource.service: Service?
    get() {
        val id = provider.presetId?.takeIf { it.isNotEmpty() }?.let { "preset:$it" }
            ?: provider.endpoints.primaryHost?.takeIf { it.isNotEmpty() }?.let { "host:${it.lowercase()}" }
            ?: return null
        return Service(id, (provider.balance?.currency ?: provider.currency.orEmpty()).trim().uppercase())
    }

private val BalanceSource.walletId get() = provider.balance?.accountId?.trim()?.takeIf { it.isNotEmpty() }

private fun BalanceSource.copyIdentity(): Identity {
    val service = service ?: return Identity.Separate(key)
    val suffix = provider.key.last4?.trim()?.takeIf { it.isNotEmpty() } ?: return Identity.Separate(key)
    return Identity.Copy(service, suffix)
}

private class Copies(sources: List<BalanceSource>) {
    private val scopes = sources.mapNotNull { it.provider.balance?.knownScope }.toSet()
    private val walletId = sources.filter { it.provider.balance?.knownScope != BalanceScope.KEY }
        .mapNotNull { it.walletId }.toSet().singleOrNull()

    fun account(source: BalanceSource): Account {
        val provider = source.provider
        val scope = balanceScope(provider.balanceSpec?.reader, provider.balance, scopes)
        val service = source.service
        val id = source.walletId ?: walletId
        val identity = if (scope == BalanceScope.ACCOUNT && service != null && id != null)
            Identity.Wallet(service, id) else source.copyIdentity()
        return Account(identity, scope)
    }
}

private val readingOrder = compareBy<BalanceSource> { it.provider.balance != null }
    .thenBy { it.provider.balance?.error.isNullOrEmpty() }
    .thenBy { it.provider.balance?.fetchedAt ?: Double.NEGATIVE_INFINITY }

fun usageBalances(sources: List<BalanceSource>): UsageBalances {
    val remote = sources.filterNot { it.provider.isLocal }
    val copies = remote.groupBy { it.copyIdentity() }.mapValues { Copies(it.value) }
    val resolved = remote.map { copies.getValue(it.copyIdentity()).account(it) to it }

    // A name is a card label, not part of the billing identity.
    val cards = resolved.groupBy({ (account, source) -> account to source.provider.name }, { it.second })
    val names = cards.keys.groupingBy { it.second }.eachCount()
    val rows = cards.entries.associate { (key, group) ->
        val source = group.maxWith(readingOrder)
        val target = if (source.online) source else group.firstOrNull { it.online } ?: source
        group.first().key to ProviderRow(
            source, target, group.flatMap { it.users }.distinct(),
            target.hostName.takeIf { names.getValue(source.provider.name) > 1 }, key.first.scope,
        )
    }

    data class Reading(val service: Service?, val identity: Identity, val value: UsageMoney)
    val readings = resolved.groupBy({ it.first }, { it.second }).map { (account, group) ->
        val source = group.maxWith(readingOrder)
        Reading(source.service, account.identity, source.reading(account.scope))
    }
    // Only current wallet amounts can make a service's total ambiguous.
    val separate = readings.filter { it.service != null && it.value.amount != null }
        .groupBy { it.service }
        .filterValues { group -> group.size > 1 && group.any { it.identity !is Identity.Wallet } }.keys
    val totals = readings.mapNotNull {
        if (it.value.amount != null && it.service in separate) null else it.value
    }
    val wallets = rows.filterValues { it.scope == BalanceScope.ACCOUNT }.keys
    val page = balancePage(rows.mapValues { it.value.reading }, wallets, totals)
    val count = totals.count {
        val amount = if (page.title.kind == "keys") it.left else it.amount
        amount != null && amount > 0
    }
    val keyTile = if (wallets.isEmpty()) totals.singleOrNull() else null
    return UsageBalances(rows, page, count, wallets.size, keyTile, separate.isNotEmpty())
}
