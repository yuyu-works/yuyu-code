package com.anzhiyu.yuyucode.kit.model

import kotlin.math.floor
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable

@Serializable
data class UsageMoney(
    val kind: String, val amount: Double? = null, val currency: String? = null,
    val old: Double? = null, val at: Double? = null, val left: Double? = null,
    val limit: Double? = null, val percent: Int? = null, val tone: String? = null,
) {
    val out get() = kind == "out" || ((kind == "quota" || kind == "keyQuota") && tone == "bad")
    val blind get() = kind == "unsupported" || kind == "unknown"
    val priority get() = when {
        out -> 0
        kind == "key" -> 1
        kind == "failed" -> 2
        kind == "quota" && tone == "warn" -> 3
        else -> 4
    }
}

enum class BalanceScope { ACCOUNT, KEY }

internal val HostProviderBalance.knownScope: BalanceScope?
    get() = when {
        scope == "account" -> BalanceScope.ACCOUNT
        scope == "key" || unlimited == true || (limit != null && limit.isFinite() && limit > 0) -> BalanceScope.KEY
        else -> null
    }

fun balanceScope(
    reader: String?, balance: HostProviderBalance?, known: Set<BalanceScope> = emptySet(),
): BalanceScope = balance?.knownScope ?: known.singleOrNull()
    ?: if (reader == "new-api" || reader == "sub2api") BalanceScope.KEY else BalanceScope.ACCOUNT

fun usageMoney(
    local: Boolean, reader: String?, balance: HostProviderBalance?,
    scope: BalanceScope = balanceScope(reader, balance),
): UsageMoney {
    if (local) return UsageMoney("local")
    if (reader.isNullOrEmpty()) return UsageMoney("unsupported")
    if (balance == null) return UsageMoney("unread")
    val amount = balance.total?.takeIf { it.isFinite() }
    val error = balance.error
    if (!error.isNullOrEmpty()) {
        if (reader == "auto" && error == "No supported balance endpoint was detected.") return UsageMoney("unsupported")
        if (reader != "auto" && reader != "custom" && "(HTTP 401)" in error) return UsageMoney("key")
        return UsageMoney("failed", old = amount, currency = balance.currency, at = balance.fetchedAt)
    }
    if (scope == BalanceScope.KEY && balance.unlimited == true) return UsageMoney("unlimited")
    if (amount == null) return UsageMoney("unknown")
    val limit = balance.limit
    if (scope == BalanceScope.KEY && limit != null && limit.isFinite() && limit > 0) {
        val percent = ((limit - amount).coerceIn(0.0, limit) / limit * 100).roundToInt()
        val tone = if (amount <= 0) "bad" else if (percent >= 80) "warn" else "ok"
        return UsageMoney("quota", left = amount, limit = limit, currency = balance.currency, percent = percent, tone = tone)
    }
    if (scope == BalanceScope.KEY) {
        return UsageMoney("keyQuota", left = amount, currency = balance.currency, tone = if (amount <= 0) "bad" else "ok")
    }
    return UsageMoney(if (amount <= 0) "out" else "amount", amount, balance.currency)
}

// Keep the amount and timestamp of the last successful read together.
fun refreshedBalance(answer: HostProviderBalance?, previous: HostProviderBalance?): HostProviderBalance {
    if (answer != null && answer.error.isNullOrEmpty() && (answer.total?.isFinite() == true || answer.unlimited == true)) {
        return answer
    }
    val failed = if (answer?.total != null) answer else previous ?: answer ?: HostProviderBalance(currency = "")
    return failed.copy(error = answer?.error?.takeIf { it.isNotEmpty() } ?: "unavailable")
}

@Serializable
data class CurrencySum(val currency: String, val amount: Double)

@Serializable
data class BalanceTitle(
    val kind: String, val failed: Int, val count: Int = 0, val out: Int = 0, val key: Int = 0,
    val sums: List<CurrencySum> = emptyList(),
)

@Serializable
data class BalanceOrder(val cards: List<String>, val none: List<String>)

@Serializable
data class BalancePage(
    val title: BalanceTitle, val needs: Int, val order: BalanceOrder,
)

fun currencyRank(code: String) = when (code) {
    "CNY" -> 0
    "USD" -> 1
    else -> 2
}

internal fun balancePage(
    providers: Map<String, UsageMoney>, wallets: Set<String>, readings: Collection<UsageMoney> = providers.values,
): BalancePage {
    val entries = providers.entries
    val order = BalanceOrder(
        entries.filterNot { it.value.blind }.sortedBy { it.value.priority }.map { it.key },
        entries.filter { it.value.blind }.map { it.key },
    )
    fun count(kind: String) = providers.values.count { it.kind == kind }
    val out = providers.values.count { it.out }
    val key = count("key")
    val failed = count("failed")
    fun sums(keys: Boolean): List<CurrencySum> {
        val amounts = linkedMapOf<String, Double>()
        for (m in readings) {
            val currency = m.currency ?: continue
            val amount = if (keys) m.left.takeIf { m.kind == "quota" } else m.amount
            if (amount != null && amount >= 0) amounts[currency] = (amounts[currency] ?: 0.0) + amount
        }
        return amounts.map { CurrencySum(it.key, floor(it.value * 100 + .5) / 100) }
            .sortedBy { currencyRank(it.currency) }
    }
    val cash = sums(false)
    val quotas = if (wallets.isEmpty()) sums(true) else emptyList()
    val kinds = entries.filter { wallets.isEmpty() || it.key in wallets }.map { it.value.kind }
    val title = when {
        out + key > 0 -> BalanceTitle("need", failed, out + key, out, key, cash.ifEmpty { quotas })
        cash.isNotEmpty() -> BalanceTitle("sum", failed, sums = cash)
        quotas.isNotEmpty() -> BalanceTitle("keys", failed, sums = quotas)
        wallets.isEmpty() && "keyQuota" in kinds -> BalanceTitle("keys", failed)
        "unlimited" in kinds -> BalanceTitle("unlimited", failed)
        failed > 0 -> BalanceTitle("failed", failed)
        "unread" in kinds -> BalanceTitle("reading", failed)
        else -> BalanceTitle(if (entries.isEmpty()) "none" else "metered", failed)
    }
    return BalancePage(title, out + key, order)
}

fun secondUsageTab(plans: Int?, providers: Int, last: String = "quota") = when {
    plans == null -> last
    plans > 0 || providers == 0 -> "quota"
    else -> "balance"
}

@Serializable
data class UsageSeries(val key: String, val color: Int, val agents: List<String>)

fun usageSeries(seen: List<String>): List<UsageSeries> {
    val fixed = mapOf("codex" to ("codex" to 1), "claude-code" to ("claude" to 2),
        "gemini" to ("google" to 3), "antigravity" to ("google" to 3))
    val free = listOf(3, 4).filterNot { color -> seen.any { fixed[it]?.second == color } }.iterator()
    return seen.groupBy { id -> fixed[id] ?: if (free.hasNext()) id to free.next() else "other" to 0 }
        .map { (key, agents) -> UsageSeries(key.first, key.second, agents) }
        .sortedBy { it.color == 0 }
}
