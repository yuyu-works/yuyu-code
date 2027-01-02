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

// The services its money may sit with: the preset, then the host of every address.
private val BalanceSource.serviceIds: List<String>
    get() {
        val preset = provider.presetId?.takeIf { it.isNotEmpty() }?.let { "preset:$it" }
        return listOfNotNull(preset) + provider.endpoints.hosts.map { "host:${it.lowercase().removeSuffix(".")}" }
    }

private val BalanceSource.currency
    get() = provider.balance?.currency.orEmpty().ifBlank { provider.currency.orEmpty() }.trim().uppercase()

private val BalanceSource.suffix get() = provider.key.last4?.trim()?.takeIf { it.isNotEmpty() }

private val BalanceSource.walletId get() = provider.balance?.accountId?.trim()?.takeIf { it.isNotEmpty() }

private class Billed(val source: BalanceSource, currency: String) {
    val services = source.serviceIds.map { Service(it, currency) }
    val service = services.firstOrNull()
    val copy: Identity = source.suffix?.let { suffix -> service?.let { Identity.Copy(it, suffix) } }
        ?: Identity.Separate(source.key)
}

// A copy that names no currency takes the one its key is known by, never one of two.
private fun billed(sources: List<BalanceSource>): List<Billed> {
    val key = { source: BalanceSource -> source.serviceIds.firstOrNull() to source.suffix }
    val known = sources.filter { it.currency.isNotEmpty() }
        .groupBy(key) { it.currency }.mapValues { it.value.distinct().singleOrNull() }
    return sources.map { source ->
        val (service, suffix) = key(source)
        val shared = if (service == null || suffix == null) null else known[key(source)]
        Billed(source, source.currency.ifEmpty { shared.orEmpty() })
    }
}

private class Copies(sources: List<BalanceSource>) {
    private val scopes = sources.mapNotNull { it.provider.balance?.knownScope }.toSet()
    private val walletId = sources.filter { it.provider.balance?.knownScope != BalanceScope.KEY }
        .mapNotNull { it.walletId }.toSet().singleOrNull()

    fun account(billed: Billed): Account {
        val provider = billed.source.provider
        val scope = balanceScope(provider.balanceSpec?.reader, provider.balance, scopes)
        val id = billed.source.walletId ?: walletId
        val identity = if (scope == BalanceScope.ACCOUNT && billed.service != null && id != null)
            Identity.Wallet(billed.service, id) else billed.copy
        return Account(identity, scope)
    }
}

// A failed refresh keeps the last amount and its time; without one nothing was ever read.
private val HostProviderBalance.everRead
    get() = error.isNullOrEmpty() || total != null || unlimited == true

private val readingOrder = compareBy<BalanceSource> { it.provider.balance?.everRead == true }
    .thenBy { it.provider.balance?.fetchedAt ?: Double.NEGATIVE_INFINITY }
    .thenBy { it.provider.balance?.error.isNullOrEmpty() }

fun usageBalances(sources: List<BalanceSource>): UsageBalances {
    val remote = billed(sources.filterNot { it.provider.isLocal || it.provider.disabled })
    val copies = remote.groupBy({ it.copy }, { it.source }).mapValues { Copies(it.value) }
    val resolved = remote.map { copies.getValue(it.copy).account(it) to it }

    // A name is a card label, not part of the billing identity.
    val cards = resolved.groupBy({ (account, billed) -> account to billed.source.provider.name }, { it.second.source })
    val names = cards.keys.groupingBy { it.second }.eachCount()
    val rows = cards.entries.associate { (key, group) ->
        val source = group.maxWith(readingOrder)
        val target = if (source.online) source else group.firstOrNull { it.online } ?: source
        group.first().key to ProviderRow(
            source, target, group.flatMap { it.users }.distinct(),
            target.hostName.takeIf { names.getValue(source.provider.name) > 1 }, key.first.scope,
        )
    }

    data class Reading(val services: Set<Service>, val identity: Identity, val value: UsageMoney)
    val readings = resolved.groupBy({ it.first }, { it.second }).map { (account, group) ->
        val source = group.map { it.source }.maxWith(readingOrder)
        Reading(group.flatMap { it.services }.toSet(), account.identity, source.reading(account.scope))
    }
    // Only current wallet amounts can make a service's total ambiguous.
    val separate = readings.filter { it.value.amount != null }
        .flatMap { reading -> reading.services.map { it to reading } }
        .groupBy({ it.first }, { it.second })
        .filterValues { group -> group.size > 1 && group.any { it.identity !is Identity.Wallet } }.keys
    val totals = readings.mapNotNull {
        if (it.value.amount != null && it.services.any { service -> service in separate }) null else it.value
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
