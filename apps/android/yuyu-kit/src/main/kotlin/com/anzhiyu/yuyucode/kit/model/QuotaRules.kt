package com.anzhiyu.yuyucode.kit.model

import java.text.Collator
import kotlin.math.roundToInt

enum class QuotaTone { IDLE, OK, WARN, BAD }
enum class QuotaStatus { IDLE, COVERED, AMOUNT, RECOVER, PACE_OUT, RESET, NONE }
enum class QuotaCover { CREDITS, RESOURCE_PACK, EXTRA_USAGE }
enum class QuotaSort { RISK, RESET, EXPIRY, NAME, CUSTOM }

data class WindowPace(val passed: Double, val projected: Double?, val outAt: Double?)

data class QuotaWindow(
    val limit: PlanLimit,
    val percent: Int,
    val reached: Boolean,
    val cover: QuotaCover?,
    val tone: QuotaTone,
    val status: QuotaStatus,
    val at: Double?,
    val pace: WindowPace?,
    val passed: Double?,
    val timeMark: Boolean,
) {
    val covered get() = cover != null
    val isOverage get() = limit.window.substringAfter(':') == "overage"
}

private val timedSuffix = Regex("""_(five_hour|seven_day|daily|monthly|annual|\d+_(?:minute|hour|day))$""")

val PlanLimit.quotaLength: Double?
    get() {
        val id = window.substringAfter(':')
        val own = if (id == window) this else copy(window = id)
        return own.lengthMs ?: timedSuffix.find(id)?.let { copy(window = it.groupValues[1]).lengthMs }
    }

fun windowPace(limit: PlanLimit, now: Double): WindowPace? {
    val used = limit.usedPercent?.coerceAtMost(100.0) ?: return null
    val reset = limit.resetsAt ?: return null
    if (limit.amount != null || reset <= now) return null
    val length = limit.quotaLength ?: return null
    val elapsed = length - minOf(reset - now, length)
    val passed = elapsed / length
    if (passed < 0.05) return WindowPace(passed, null, null)
    val projected = used / passed
    val at = if (used > 0 && used < 100 && projected > 100) now + ((100 - used) / used) * elapsed else null
    return WindowPace(passed, projected, at?.takeIf { it < reset })
}

// Keep quota rounding local: the existing compact surfaces have their own thresholds.
fun analyzeQuotaWindow(
    limit: PlanLimit,
    now: Double,
    credits: Boolean = false,
    pack: Boolean = false,
): QuotaWindow {
    val id = limit.window.substringAfter(':')
    val resource = id == "resource_pack" || id == "org_resource_pack" ||
        (id.endsWith("_resource_pack") && " · " in limit.label)
    val reset = limit.resetsAt?.takeIf { it > now }
    val stale = limit.isStale(now)
    val percent = if (stale) 0 else (limit.usedPercent ?: 0.0).roundToInt().coerceIn(0, 100)
    val reached = !stale && (limit.state == PlanLimit.State.REACHED || percent >= 100)
    val idle = !reached && limit.amount == null && !resource && percent == 0 && reset == null
    val cover = when {
        !reached || limit.extraUsage != true -> null
        pack -> QuotaCover.RESOURCE_PACK
        credits -> QuotaCover.CREDITS
        else -> QuotaCover.EXTRA_USAGE
    }
    val pace = if (idle || reached) null else windowPace(limit, now)
    val length = limit.quotaLength ?: if (id == "overage") 30 * 86_400_000.0 else null
    val passed = pace?.passed ?: if (!idle && reset != null && length != null && length > 0) {
        (length - minOf(reset - now, length)) / length
    } else null
    val tone = when {
        idle -> QuotaTone.IDLE
        cover == QuotaCover.RESOURCE_PACK -> QuotaTone.BAD
        cover != null -> QuotaTone.WARN
        reached || percent >= 90 -> QuotaTone.BAD
        pace?.outAt != null || percent >= 70 -> QuotaTone.WARN
        else -> QuotaTone.OK
    }
    val status = when {
        idle -> QuotaStatus.IDLE
        cover != null -> QuotaStatus.COVERED
        limit.amount != null -> QuotaStatus.AMOUNT
        reached -> QuotaStatus.RECOVER
        pace?.outAt != null -> QuotaStatus.PACE_OUT
        reset != null -> QuotaStatus.RESET
        else -> QuotaStatus.NONE
    }
    val at = when (status) {
        QuotaStatus.RECOVER, QuotaStatus.RESET -> reset
        QuotaStatus.PACE_OUT -> pace?.outAt
        else -> null
    }
    return QuotaWindow(limit, percent, reached, cover, tone, status, at, pace, passed,
        !idle && !reached && passed != null && passed >= 0.03)
}

data class QuotaCard(
    val key: String,
    val name: String,
    val tier: String?,
    val state: String,
    val attention: PlanAttention?,
    val expiresOn: String?,
    val windows: List<QuotaWindow>,
    val main: List<QuotaWindow> = windows,
)

private fun List<QuotaWindow>.soonest(now: Double) =
    mapNotNull { it.limit.resetsAt?.takeIf { time -> time > now } }.minOrNull() ?: Double.POSITIVE_INFINITY

private class Risk(val card: QuotaCard, now: Double) {
    private val pool = card.main.filterNot { it.isOverage }.ifEmpty { card.main }
    val reached = pool.count { it.reached && !it.covered }
    val covered = pool.count { it.covered }
    val out = pool.mapNotNull { it.pace?.outAt }.minOrNull() ?: Double.POSITIVE_INFINITY
    val percent = pool.maxOfOrNull { it.percent } ?: -1
    val mainReset = pool.soonest(now)
    val reset = card.windows.soonest(now)
    val tier = when {
        reached > 0 -> 0
        covered > 0 -> 1
        out.isFinite() -> 2
        pool.isNotEmpty() -> 3
        else -> 4
    }
    val emptyRank = when (card.state) {
        "failed" -> 0
        "notYet" -> 1
        else -> 2
    }
}

fun sortQuotaCards(
    cards: List<QuotaCard>, mode: QuotaSort, now: Double, customOrder: List<String> = emptyList(),
): List<QuotaCard> {
    val names = Collator.getInstance().apply { strength = Collator.PRIMARY }
    val risk = compareBy<Risk> { it.tier }
        .thenByDescending { it.reached }
        .thenByDescending { it.covered }
        .thenBy { if (it.tier == 1 || it.tier == 2) it.out else 0.0 }
        .thenByDescending { it.percent }
        .thenBy { if (it.tier == 3) it.mainReset else 0.0 }
        .thenBy { if (it.tier == 4) it.emptyRank else 0 }
        .thenComparator { a, b -> names.compare(a.card.name, b.card.name) }
    val comparator = when (mode) {
        QuotaSort.RISK -> compareBy<Risk> { it.card.attention?.ordinal ?: 3 }.then(risk)
        QuotaSort.RESET -> compareBy<Risk> { it.reset }.then(risk)
        QuotaSort.EXPIRY -> compareBy<Risk> { it.card.expiresOn.isNullOrEmpty() }
            .thenBy { it.card.expiresOn.orEmpty() }.then(risk)
        QuotaSort.NAME -> compareBy<Risk, String>(names) { it.card.name }
            .thenComparator { a, b -> names.compare(a.card.tier.orEmpty(), b.card.tier.orEmpty()) }
            .thenBy { it.card.key }
        QuotaSort.CUSTOM -> {
            val positions = customOrder.withIndex().associate { it.value to it.index }
            compareBy<Risk> { positions[it.card.key] ?: Int.MAX_VALUE }.then(risk)
        }
    }
    return cards.map { Risk(it, now) }.sortedWith(comparator).map { it.card }
}

fun reorderCardKeys(visible: List<String>, saved: List<String>, from: Int, to: Int): List<String> {
    if (from == to || from !in visible.indices || to !in visible.indices) return saved.toList()
    val reordered = visible.toMutableList().apply { add(to, removeAt(from)) }.iterator()
    val keys = visible.toSet()
    return (saved + visible).distinct().map { if (it in keys) reordered.next() else it }
}
