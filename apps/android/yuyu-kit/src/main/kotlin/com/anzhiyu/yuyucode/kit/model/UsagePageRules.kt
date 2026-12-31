package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

fun PlanLimit.isEnterpriseBudget(harness: String, tier: String?): Boolean =
    harness == "codex" && (tier == "Enterprise" || tier == "Enterprise (Automation)") &&
        (window == "monthly" || window == "budget") && amount != null

@Serializable
data class PageWindow(
    val name: String, val minutes: Int?, val percent: Int, val reached: Boolean, val covered: Boolean,
    val money: Boolean, val resetsAt: Double?, val runsOutAt: Double?,
    @Transient val analysis: QuotaWindow? = null,
    @Transient val enterpriseBudget: Boolean = false,
) {
    // Reaching the limit takes precedence over both display modes, including a covered window.
    fun displayPercent(left: Boolean): Int? = when {
        reached || percent >= 100 -> null
        left -> 100 - percent
        else -> percent
    }
}

@Serializable
data class PageGroup(val kind: String, val name: String?, val windows: List<PageWindow>)

@Serializable
data class PageLine(val kind: String, val window: String?, val at: Double?)

@Serializable
data class PageRing(
    val window: String, val label: String, val percent: Int,
    @Transient val source: PageWindow? = null,
)

@Serializable
data class PageRings(val show: List<PageRing>, val more: Int)

private val tightestFirst = compareByDescending<PageWindow> { it.percent }
    .thenBy { it.resetsAt ?: Double.POSITIVE_INFINITY }

@Serializable
data class PageAccount(
    val id: String, val agent: String, val attention: String?, val state: String,
    val days: Int?, val groups: List<PageGroup>,
) {
    @Transient private val plain = groups.filter { g -> g.kind != "extra" && g.windows.any { !it.money } }
    @Transient val lead = plain.firstOrNull()?.windows.orEmpty().filterNot { it.money }
    @Transient val fullest = lead.minWithOrNull(tightestFirst)
    @Transient val blockedBudget = groups.firstOrNull { it.kind == "main" }?.windows
        ?.filter { it.enterpriseBudget && it.reached && !it.covered }
        ?.maxByOrNull { it.resetsAt ?: Double.POSITIVE_INFINITY }
    @Transient private val used = (lead.filter { it.reached && !it.covered } + listOfNotNull(blockedBudget))
        .maxByOrNull { it.resetsAt ?: Double.POSITIVE_INFINITY }
    @Transient private val extra = lead.firstOrNull { it.reached && it.covered }
    @Transient private val early = lead.filter { it.runsOutAt != null }.minByOrNull { it.runsOutAt!! }
    // Keep the number and reset date beside the status tied to the window that produced it.
    val statusWindow get() = blockedBudget ?: used ?: extra ?: early ?: fullest
    val backAt get() = used?.resetsAt
    val outAt get() = early?.runsOutAt
    val covered get() = extra != null

    @Transient val kind = when {
        attention != null -> "need"
        used != null -> "used"
        covered || early != null || (fullest?.percent ?: 0) >= 90 -> "early"
        state in listOf("reading", "failed") && groups.all { it.windows.isEmpty() } -> "blank"
        else -> "ok"
    }
    val shade get() = if (kind == "ok") usageStep(fullest?.percent) else null
    val line get() = when {
        used != null -> PageLine("back", used.name, backAt)
        extra != null -> PageLine("covered", extra.name, extra.resetsAt)
        early != null -> PageLine("early", early.name, outAt)
        fullest != null -> PageLine("reset", fullest.name, fullest.resetsAt)
        else -> PageLine("none", null, null)
    }

    fun rings(max: Int = 3): PageRings {
        val rings = plain.flatMapIndexed { index, group ->
            group.windows.filterNot { it.money }.sortedByDescending { it.minutes ?: 0 }.mapIndexed { n, w ->
                val label = when {
                    index == 0 || group.name.isNullOrEmpty() -> w.name
                    n == 0 -> group.name
                    else -> "${group.name} ${w.name}"
                }
                PageRing(w.name, label, w.percent, w)
            }
        }
        return PageRings(rings.take(max), (rings.size - max).coerceAtLeast(0))
    }
}

fun usageStep(percent: Int?) = when {
    percent == null || percent < 12 -> 0
    percent < 30 -> 1
    percent < 50 -> 2
    percent < 70 -> 3
    else -> 4
}

val pageKinds = listOf("need", "used", "early", "ok", "blank")

fun pageCounts(list: List<PageAccount>): Map<String, Int> {
    val counts = list.groupingBy { it.kind }.eachCount()
    return pageKinds.associateWith { counts[it] ?: 0 }
}

private fun PageAccount.orderValue(): Double = when (kind) {
    "need" -> when (attention) { "stopped" -> 0.0; "login" -> 1.0; else -> 2.0 }
    "used" -> backAt ?: Double.POSITIVE_INFINITY
    "early" -> if (covered) Double.NEGATIVE_INFINITY else outAt ?: Double.POSITIVE_INFINITY
    "ok" -> -(fullest?.percent ?: -1).toDouble()
    else -> if (state == "failed") 0.0 else 1.0
}

fun pageOrder(list: List<PageAccount>) = list.sortedWith(
    compareBy<PageAccount> { pageKinds.indexOf(it.kind) }.thenBy { it.orderValue() }.thenBy {
        when {
            it.attention == "soon" -> it.days ?: Int.MAX_VALUE
            it.kind == "early" -> -(it.fullest?.percent ?: -1)
            else -> 0
        }
    },
)

@Serializable
data class PageAgent(
    val agent: String?, val count: Int, val average: Int?, val ids: List<String>, val kinds: Int? = null,
)

fun pageAgents(list: List<PageAccount>, max: Int = 4): List<PageAgent> {
    fun row(agent: String?, items: List<PageAccount>, kinds: Int? = null): PageAgent {
        val percentages = items.filterNot { it.attention == "stopped" || it.attention == "login" }
            .mapNotNull { it.fullest?.percent }
        return PageAgent(agent, items.size, percentages.takeIf { it.isNotEmpty() }?.average()?.roundToInt(),
            pageOrder(items).map { it.id }, kinds)
    }
    val groups = list.groupBy { it.agent }.entries.sortedByDescending { it.value.size }
    val keep = if (groups.size > max) groups.take(max - 1) else groups
    val result = keep.map { row(it.key, it.value) }
    if (groups.size == keep.size) return result
    val other = groups.drop(keep.size).mapTo(hashSetOf()) { it.key }
    return result + row(null, list.filter { it.agent in other }, other.size)
}

@Serializable
data class PageFit(val size: Int, val gap: Int, val columns: Int) {
    fun height(n: Int) = (n + columns - 1) / columns * (size + gap) - gap
}

fun fitCells(
    counts: List<Int>, width: Int, height: Int = 212, from: Int = 18, min: Int = 0, between: Int = 0,
): PageFit? {
    for (size in from downTo 5) {
        val gap = if (size >= 14) 4 else if (size >= 10) 3 else 2
        val fit = PageFit(size, gap, maxOf(1, (width + gap) / (size + gap)))
        if (counts.sumOf { maxOf(min, fit.height(it)) } + between * (counts.size - 1) <= height) return fit
    }
    return null
}

@Serializable
data class TitlePart(
    val kind: String, val count: Int? = null, val at: Double? = null, val percent: Int? = null,
    val stopped: Int = 0, val login: Int = 0, val soon: Int = 0, val failed: Int = 0, val reading: Int = 0,
)

@Serializable
data class PageTitle(val big: TitlePart, val small: TitlePart?)

fun pageTitle(list: List<PageAccount>, left: Boolean = false): PageTitle {
    if (list.isEmpty()) return PageTitle(TitlePart("none"), null)
    val counts = pageCounts(list)
    val usable = TitlePart("usable", counts.getValue("ok") + counts.getValue("early"))
    val failed = list.count { it.attention == null && it.state == "failed" }
    val reading = list.count { it.state == "reading" && it.kind == "blank" }
    val unread = TitlePart("unread", failed = failed, reading = reading)
    if (counts["blank"] == list.size) return PageTitle(TitlePart(if (reading > 0) "reading" else "failed"),
        if (failed > 0 && reading > 0) unread else TitlePart("accounts", list.size))
    if (counts.getValue("need") > 0) {
        val need = list.groupingBy { it.attention }.eachCount()
        return PageTitle(TitlePart("need", counts["need"]), TitlePart("need", stopped = need["stopped"] ?: 0,
            login = need["login"] ?: 0, soon = need["soon"] ?: 0))
    }
    val used = list.filter { it.kind == "used" }
    if (used.isNotEmpty()) {
        val at = used.mapNotNull { it.backAt }.minOrNull()
        return if (used.size == list.size) PageTitle(TitlePart("allUsed"), at?.let { TitlePart("back", at = it) })
        else PageTitle(usable, TitlePart("used", used.size, at))
    }
    val early = list.mapNotNull { it.outAt }
    if (early.isNotEmpty()) return PageTitle(usable, TitlePart("early", early.size, early.minOrNull()))
    if (failed + reading > 0) return PageTitle(usable, unread)
    val tight = list.mapNotNull { it.fullest }.minWithOrNull(tightestFirst)
    return PageTitle(if (counts.getValue("early") > 0) usable else TitlePart("fine"), tight?.let {
        TitlePart("tightest", at = it.resetsAt, percent = if (left) 100 - it.percent else it.percent)
    })
}

fun resetSlot(at: Double?, now: Double, zone: ZoneId = ZoneId.systemDefault()): Int {
    if (at == null || !at.isFinite()) return 5
    if (at - now <= 3_600_000) return 0
    if (at - now <= 10_800_000) return 1
    fun day(ms: Double) = Instant.ofEpochMilli(ms.toLong()).atZone(zone).toLocalDate().toEpochDay()
    return (day(at) - day(now)).coerceIn(0L, 3L).toInt() + 2
}

@Serializable
data class ResetRow(val total: Int, val by: Map<String, Int>)

fun <T> resetGroups(
    list: List<T>, now: Double, zone: ZoneId = ZoneId.systemDefault(), account: (T) -> PageAccount,
): Map<Int, List<T>> = list.filter { account(it).kind == "used" }
    .groupByTo(sortedMapOf<Int, MutableList<T>>()) { resetSlot(account(it).backAt, now, zone) }

fun resetRows(list: List<PageAccount>, now: Double, zone: ZoneId = ZoneId.systemDefault()): List<ResetRow> {
    val slots = resetGroups(list, now, zone) { it }
    return List(6) { slot ->
        val accounts = slots[slot].orEmpty()
        ResetRow(accounts.size, accounts.groupingBy { it.agent }.eachCount())
    }
}

fun dueSlot(attention: String?, days: Int?) = when {
    attention == "stopped" || (days != null && days < 0) -> 0
    days == null -> 5
    days <= 3 -> 1
    days <= 7 -> 2
    days <= 30 -> 3
    else -> 4
}

fun dueRows(list: List<PageAccount>): List<Int> {
    val slots = list.groupingBy { dueSlot(it.attention, it.days) }.eachCount()
    return List(6) { slots[it] ?: 0 }
}
