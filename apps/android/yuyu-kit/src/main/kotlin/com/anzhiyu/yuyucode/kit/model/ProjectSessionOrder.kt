package com.anzhiyu.yuyucode.kit.model

import java.text.Collator
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.WeekFields
import java.util.Locale

/** Common contract for a top-level session or workflow task ordered inside a project page. */
interface ProjectOrderItem {
    /** Stable session or task id used for tie-breaking and custom order lookup. */
    val itemId: String
    /** Display title used for alphabetical sorting. */
    val sortTitle: String
    val createdAt: Double
    val updatedAt: Double
    val pinnedAt: Double?
}

/** One section of a project page: pinned rows, a date bucket, or all unpinned rows. */
data class ProjectSessionGroup<T>(
    val kind: Kind,
    val items: List<T>,
) {
    sealed class Kind {
        data object Pinned : Kind()
        data object Today : Kind()
        data object Yesterday : Kind()
        data object ThisWeek : Kind()
        data class Month(val yearMonth: YearMonth) : Kind()
        data object All : Kind()
    }
}

/**
 * Orders a project's (or No project's) sessions and workflow tasks exactly as the desktop sidebar
 * does: pinned rows first in the Pinned group's order, followed by the rest ordered by [SessionSort].
 */
object ProjectSessionOrder {
    /**
     * Placement for items absent from a custom order list:
     * new project items lead the list ([TOP]), newly pinned items trail ([BOTTOM]).
     */
    enum class Unlisted { TOP, BOTTOM }

    fun <T : ProjectOrderItem> groups(
        items: List<T>,
        sort: SessionSort,
        order: List<String>?,
        pinnedSort: SessionSort,
        pinnedOrder: List<String>?,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): List<ProjectSessionGroup<T>> {
        val pinned = items.filter { it.pinnedAt != null }
        val rest = items.filter { it.pinnedAt == null }
        val result = mutableListOf<ProjectSessionGroup<T>>()

        if (pinned.isNotEmpty()) {
            result.add(
                ProjectSessionGroup(
                    kind = ProjectSessionGroup.Kind.Pinned,
                    items = sorted(pinned, by = pinnedSort, order = pinnedOrder, unlisted = Unlisted.BOTTOM, locale = locale),
                ),
            )
        }

        val ordered = sorted(rest, by = sort, order = order, unlisted = Unlisted.TOP, locale = locale)
        when (sort) {
            SessionSort.ACTIVITY, SessionSort.CREATED -> {
                var currentKind: ProjectSessionGroup.Kind? = null
                var currentItems = mutableListOf<T>()
                for (item in ordered) {
                    val at = if (sort == SessionSort.CREATED) item.createdAt else item.updatedAt
                    val kind = day(at, nowMillis = nowMillis, zoneId = zoneId, locale = locale)
                    if (kind == currentKind) {
                        currentItems.add(item)
                    } else {
                        if (currentKind != null) {
                            result.add(ProjectSessionGroup(currentKind, currentItems))
                        }
                        currentKind = kind
                        currentItems = mutableListOf(item)
                    }
                }
                if (currentKind != null) {
                    result.add(ProjectSessionGroup(currentKind, currentItems))
                }
            }
            SessionSort.NAME, SessionSort.CUSTOM, SessionSort.PIN -> {
                if (ordered.isNotEmpty()) {
                    result.add(ProjectSessionGroup(ProjectSessionGroup.Kind.All, ordered))
                }
            }
        }
        return result
    }

    /** Buckets a millisecond timestamp into Today, Yesterday, Earlier this week, or Month. */
    fun day(
        ms: Double,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): ProjectSessionGroup.Kind {
        val instant = Instant.ofEpochMilli(ms.toLong())
        val nowInstant = Instant.ofEpochMilli(nowMillis)
        val date = instant.atZone(zoneId).toLocalDate()
        val nowDate = nowInstant.atZone(zoneId).toLocalDate()
        if (date == nowDate || instant.isAfter(nowInstant)) {
            return ProjectSessionGroup.Kind.Today
        }
        if (date == nowDate.minusDays(1)) {
            return ProjectSessionGroup.Kind.Yesterday
        }
        val weekStart = startOfWeek(nowDate, locale)
        if (!date.isBefore(weekStart)) {
            return ProjectSessionGroup.Kind.ThisWeek
        }
        return ProjectSessionGroup.Kind.Month(YearMonth.from(date))
    }

    fun <T : ProjectOrderItem> sorted(
        items: List<T>,
        by: SessionSort,
        order: List<String>?,
        unlisted: Unlisted,
        locale: Locale = Locale.getDefault(),
    ): List<T> = when (by) {
        SessionSort.ACTIVITY -> items.sortedWith(::compareLatest)
        SessionSort.CREATED -> items.sortedWith(::compareNewest)
        SessionSort.PIN -> items.sortedWith(::comparePinOrder)
        SessionSort.NAME -> {
            val collator = Collator.getInstance(locale).apply { strength = Collator.PRIMARY }
            items.sortedWith { a, b ->
                val cmp = compareNatural(a.sortTitle, b.sortTitle, collator)
                if (cmp != 0) cmp
                else if (a.updatedAt != b.updatedAt) b.updatedAt.compareTo(a.updatedAt)
                else a.itemId.compareTo(b.itemId)
            }
        }
        SessionSort.CUSTOM -> {
            val rank = HashMap<String, Int>()
            order?.forEachIndexed { index, id -> rank.putIfAbsent(id, index) }
            items.sortedWith { a, b ->
                val x = rank[a.itemId]
                val y = rank[b.itemId]
                when {
                    x != null && y != null -> x.compareTo(y)
                    x != null && y == null -> if (unlisted == Unlisted.BOTTOM) -1 else 1
                    x == null && y != null -> if (unlisted == Unlisted.TOP) -1 else 1
                    else -> if (unlisted == Unlisted.TOP) compareNewest(a, b) else comparePinOrder(a, b)
                }
            }
        }
    }

    internal fun startOfWeek(date: LocalDate, locale: Locale): LocalDate {
        val weekFields = WeekFields.of(locale)
        return date.with(weekFields.dayOfWeek(), 1L)
    }

    private fun compareLatest(a: ProjectOrderItem, b: ProjectOrderItem): Int {
        if (a.updatedAt != b.updatedAt) return b.updatedAt.compareTo(a.updatedAt)
        if (a.createdAt != b.createdAt) return b.createdAt.compareTo(a.createdAt)
        return a.itemId.compareTo(b.itemId)
    }

    private fun compareNewest(a: ProjectOrderItem, b: ProjectOrderItem): Int {
        if (a.createdAt != b.createdAt) return b.createdAt.compareTo(a.createdAt)
        if (a.updatedAt != b.updatedAt) return b.updatedAt.compareTo(a.updatedAt)
        return a.itemId.compareTo(b.itemId)
    }

    private fun comparePinOrder(a: ProjectOrderItem, b: ProjectOrderItem): Int {
        val x = a.pinnedAt ?: 0.0
        val y = b.pinnedAt ?: 0.0
        return if (x != y) x.compareTo(y) else a.itemId.compareTo(b.itemId)
    }

    /** Case- and diacritic-insensitive natural numeric string comparison. */
    private fun compareNatural(a: String, b: String, collator: Collator): Int {
        var ia = 0
        var ib = 0
        val la = a.length
        val lb = b.length
        while (ia < la && ib < lb) {
            val aDigit = a[ia].isDigit()
            val bDigit = b[ib].isDigit()
            if (aDigit && bDigit) {
                val startA = ia
                while (ia < la && a[ia].isDigit()) ia++
                val startB = ib
                while (ib < lb && b[ib].isDigit()) ib++
                val numA = a.substring(startA, ia).trimStart('0')
                val numB = b.substring(startB, ib).trimStart('0')
                if (numA.length != numB.length) return numA.length.compareTo(numB.length)
                val numCmp = numA.compareTo(numB)
                if (numCmp != 0) return numCmp
            } else {
                val startA = ia
                while (ia < la && !a[ia].isDigit()) ia++
                val startB = ib
                while (ib < lb && !b[ib].isDigit()) ib++
                val cmp = collator.compare(a.substring(startA, ia), b.substring(startB, ib))
                if (cmp != 0) return cmp
            }
        }
        return (la - ia).compareTo(lb - ib)
    }
}
