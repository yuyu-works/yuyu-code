package com.anzhiyu.yuyucode.kit.model

import java.text.Collator
import java.text.Normalizer
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId
import java.util.Locale

/** Project filter criterion for the archived sessions list. */
sealed class ArchivedProjectFilter {
    /** Show all projects including scratch sessions. */
    data object All : ArchivedProjectFilter()
    /** Show archived sessions belonging to one project path. */
    data class Project(val path: String) : ArchivedProjectFilter()
    /** Show archived scratch sessions not bound to any project. */
    data object NoProject : ArchivedProjectFilter()

    internal val sortKey: String
        get() = when (this) {
            All -> ""
            is Project -> path
            NoProject -> "\uFFFF"
        }
}

/** Date bucket for grouping archived sessions. */
sealed class ArchivedDateBucket {
    data object Today : ArchivedDateBucket()
    data object Yesterday : ArchivedDateBucket()
    data object ThisWeek : ArchivedDateBucket()
    data class Month(val yearMonth: YearMonth) : ArchivedDateBucket()
}

/** One date-grouped section of archived sessions. */
data class ArchivedDateGroup(
    val bucket: ArchivedDateBucket,
    val sessions: List<SessionSummary>,
)

/** Project facet count entry for the archived filter menu. */
data class ArchivedProjectFacet(
    val filter: ArchivedProjectFilter,
    val name: String,
    val count: Int,
)

/** Agent facet count entry for the archived filter menu. */
data class ArchivedAgentFacet(
    val agentId: String,
    val name: String,
    val count: Int,
)

/**
 * Pure filtering, multi-word search, facet counting, and date bucketing for archived sessions.
 */
object ArchivedSessionsModel {
    private val diacriticRegex = Regex("\\p{InCombiningDiacriticalMarks}+")

    /** Splits a search input into non-empty whitespace-delimited query words. */
    fun queryWords(query: String): List<String> =
        query.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }

    /**
     * Filters archived sessions by project, agent, and multi-word query while preserving order.
     * Each query word must match at least one of title, branch, project name, or agent name
     * (case- and diacritic-insensitive).
     */
    fun filter(
        sessions: List<SessionSummary>,
        project: ArchivedProjectFilter,
        agentId: String?,
        query: String,
        projectName: (String) -> String,
        agentName: (String?) -> String,
    ): List<SessionSummary> {
        val words = queryWords(query).map(::normalizeForSearch)
        return sessions.filter { summary ->
            when (project) {
                ArchivedProjectFilter.All -> Unit
                ArchivedProjectFilter.NoProject -> if (!summary.scratch) return@filter false
                is ArchivedProjectFilter.Project -> {
                    if (summary.scratch || summary.projectPath != project.path) return@filter false
                }
            }
            if (agentId != null && summary.agentId != agentId) return@filter false
            if (words.isEmpty()) return@filter true

            val fields = listOf(
                normalizeForSearch(summary.title.orEmpty()),
                normalizeForSearch(summary.branch.orEmpty()),
                if (summary.scratch) "" else normalizeForSearch(projectName(summary.projectPath)),
                normalizeForSearch(agentName(summary.agentId)),
            )
            words.all { word -> fields.any { field -> field.contains(word) } }
        }
    }

    /** Groups ordered archived sessions into Today / Yesterday / Earlier this week / Month buckets. */
    fun groupByDate(
        sessions: List<SessionSummary>,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): List<ArchivedDateGroup> {
        val groups = mutableListOf<ArchivedDateGroup>()
        var currentBucket: ArchivedDateBucket? = null
        var currentSessions = mutableListOf<SessionSummary>()
        for (summary in sessions) {
            val timestamp = summary.archivedAt ?: summary.updatedAt
            val bucket = dateBucket(timestamp, nowMillis = nowMillis, zoneId = zoneId, locale = locale)
            if (bucket == currentBucket) {
                currentSessions.add(summary)
            } else {
                if (currentBucket != null) {
                    groups.add(ArchivedDateGroup(currentBucket, currentSessions))
                }
                currentBucket = bucket
                currentSessions = mutableListOf(summary)
            }
        }
        if (currentBucket != null) {
            groups.add(ArchivedDateGroup(currentBucket, currentSessions))
        }
        return groups
    }

    /** Computes the date bucket for a single millisecond timestamp. */
    fun dateBucket(
        ms: Double,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): ArchivedDateBucket {
        val instant = Instant.ofEpochMilli(ms.toLong())
        val nowInstant = Instant.ofEpochMilli(nowMillis)
        val date = instant.atZone(zoneId).toLocalDate()
        val nowDate = nowInstant.atZone(zoneId).toLocalDate()
        if (date == nowDate || instant.isAfter(nowInstant)) {
            return ArchivedDateBucket.Today
        }
        if (date == nowDate.minusDays(1)) {
            return ArchivedDateBucket.Yesterday
        }
        val weekStart = ProjectSessionOrder.startOfWeek(nowDate, locale)
        if (!date.isBefore(weekStart)) {
            return ArchivedDateBucket.ThisWeek
        }
        return ArchivedDateBucket.Month(YearMonth.from(date))
    }

    /**
     * Counts archived sessions per project and for No project, sorted by count descending then
     * localized name ascending, with No project pinned last.
     */
    fun projectFacets(
        sessions: List<SessionSummary>,
        projectName: (String) -> String,
        noProjectLabel: String = "No project",
        locale: Locale = Locale.getDefault(),
    ): List<ArchivedProjectFacet> {
        val countsByPath = HashMap<String, Int>()
        var scratchCount = 0
        for (summary in sessions) {
            if (summary.scratch) {
                scratchCount++
            } else {
                countsByPath[summary.projectPath] = (countsByPath[summary.projectPath] ?: 0) + 1
            }
        }
        val collator = Collator.getInstance(locale).apply { strength = Collator.SECONDARY }
        val facets = countsByPath.map { (path, count) ->
            ArchivedProjectFacet(
                filter = ArchivedProjectFilter.Project(path),
                name = projectName(path),
                count = count,
            )
        }.sortedWith { lhs, rhs ->
            if (lhs.count != rhs.count) return@sortedWith rhs.count.compareTo(lhs.count)
            val cmp = collator.compare(lhs.name, rhs.name)
            if (cmp != 0) cmp else lhs.filter.sortKey.compareTo(rhs.filter.sortKey)
        }.toMutableList()
        if (scratchCount > 0) {
            facets.add(
                ArchivedProjectFacet(
                    filter = ArchivedProjectFilter.NoProject,
                    name = noProjectLabel,
                    count = scratchCount,
                ),
            )
        }
        return facets
    }

    /** Counts archived sessions per agent, sorted by count descending then localized name ascending. */
    fun agentFacets(
        sessions: List<SessionSummary>,
        agentName: (String?) -> String,
        locale: Locale = Locale.getDefault(),
    ): List<ArchivedAgentFacet> {
        val countsByAgent = HashMap<String, Int>()
        for (summary in sessions) {
            countsByAgent[summary.agentId] = (countsByAgent[summary.agentId] ?: 0) + 1
        }
        val collator = Collator.getInstance(locale).apply { strength = Collator.SECONDARY }
        return countsByAgent.map { (agentId, count) ->
            ArchivedAgentFacet(
                agentId = agentId,
                name = agentName(agentId),
                count = count,
            )
        }.sortedWith { lhs, rhs ->
            if (lhs.count != rhs.count) return@sortedWith rhs.count.compareTo(lhs.count)
            val cmp = collator.compare(lhs.name, rhs.name)
            if (cmp != 0) cmp else lhs.agentId.compareTo(rhs.agentId)
        }
    }

    /** Finds case- and diacritic-insensitive match ranges of [words] in [text] for highlighting. */
    fun matchRanges(text: String, words: List<String>): List<IntRange> {
        if (text.isEmpty() || words.isEmpty()) return emptyList()
        val normalizedChars = StringBuilder(text.length)
        val indexMap = IntArray(text.length * 2)
        var outLen = 0
        for (i in text.indices) {
            val decomposed = Normalizer.normalize(text[i].toString(), Normalizer.Form.NFD)
            for (ch in decomposed) {
                if (Character.getType(ch) == Character.NON_SPACING_MARK.toInt()) continue
                val lower = ch.lowercaseChar()
                if (outLen < indexMap.size) {
                    indexMap[outLen] = i
                }
                normalizedChars.append(lower)
                outLen++
            }
        }
        val normalized = normalizedChars.toString()
        val raw = mutableListOf<IntRange>()
        for (word in words) {
            val needle = normalizeForSearch(word)
            if (needle.isEmpty()) continue
            var start = 0
            while (start < normalized.length) {
                val found = normalized.indexOf(needle, startIndex = start)
                if (found < 0) break
                val endIdx = found + needle.length - 1
                if (found < outLen && endIdx < outLen) {
                    raw.add(indexMap[found]..indexMap[endIdx])
                }
                start = found + 1
            }
        }
        if (raw.isEmpty()) return emptyList()
        raw.sortWith(compareBy<IntRange> { it.first }.thenBy { it.last })
        val merged = mutableListOf<IntRange>()
        for (range in raw) {
            val last = merged.lastOrNull()
            if (last != null && range.first <= last.last + 1) {
                merged[merged.lastIndex] = last.first..maxOf(last.last, range.last)
            } else {
                merged.add(range)
            }
        }
        return merged
    }

    private fun normalizeForSearch(value: String): String {
        val decomposed = Normalizer.normalize(value, Normalizer.Form.NFD)
        return diacriticRegex.replace(decomposed, "").lowercase(Locale.ROOT)
    }
}
