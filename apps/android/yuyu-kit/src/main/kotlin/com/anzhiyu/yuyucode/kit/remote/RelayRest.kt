package com.anzhiyu.yuyucode.kit.remote

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Device-local outcomes across hosts and launches. Deadlines are Unix milliseconds. */
@Serializable
internal data class RelayHistory(val version: Int, val nodes: Map<String, Node>) {
    @Serializable
    data class Node(
        val failures: List<Long>,
        val joins: List<Long>,
        val rests: Int,
        val until: Long,
        val lastFailure: Long?,
    )

    private fun recent(now: Long): RelayHistory {
        val kept = buildMap {
            for ((origin, node) in nodes) {
                val failures = node.failures.filter { it > now - DAY }
                val joins = node.joins.filter { it > now - DAY }
                val last = node.lastFailure?.takeIf { it >= now - OUTAGE }
                if (failures.isNotEmpty() || joins.isNotEmpty() || node.rests > 0 || last != null) {
                    put(origin, node.copy(failures = failures, joins = joins, lastFailure = last))
                }
            }
        }
        return copy(nodes = kept)
    }

    fun joined(origin: String, now: Long): RelayHistory {
        val kept = recent(now).nodes
        val node = kept[origin] ?: fresh
        val joined = node.copy(joins = node.joins + now, until = if (node.until <= now) 0L else node.until)
        return copy(nodes = kept + (origin to joined))
    }

    fun failed(origin: String, main: String, now: Long): RelayHistory {
        val kept = recent(now).nodes
        val node = (kept[origin] ?: fresh).copy(lastFailure = now)
        if (kept.any { (other, entry) -> other != origin && entry.lastFailure != null }) {
            // A shared outage also undoes a rest just started. Keep the observations so a
            // third relay dropping in the same outage is discounted too.
            val cutoff = now - OUTAGE
            return copy(nodes = (kept + (origin to node)).mapValues { (_, entry) ->
                val undo = entry.until > now && entry.until - duration(entry.rests) >= cutoff
                entry.copy(
                    failures = entry.failures.filter { it < cutoff },
                    rests = if (undo) entry.rests - 1 else entry.rests,
                    until = if (undo) 0L else entry.until,
                )
            })
        }
        if (origin == main) return copy(nodes = kept + (origin to node))
        val failures = node.failures + now
        val count = failures.size
        val frequent = count >= 3 && count * 10L >= (count + node.joins.size) * 3L
        val failed = if (node.until <= now && (node.rests > 0 || frequent)) {
            val rests = node.rests + 1
            node.copy(failures = failures, rests = rests, until = now + duration(rests))
        } else {
            node.copy(failures = failures)
        }
        return copy(nodes = kept + (origin to failed))
    }

    fun stable(origin: String, elapsedMs: Long): RelayHistory =
        if (elapsedMs >= STABLE_MS) copy(nodes = nodes - origin) else this

    /** Bring each pending deadline forward. Only the retry or a real join consumes it. */
    fun networkChanged(now: Long): RelayHistory = copy(nodes = recent(now).nodes.mapValues { (_, node) ->
        node.copy(lastFailure = null, until = minOf(now, node.until))
    })

    fun retried(origin: String): RelayHistory {
        val node = nodes[origin] ?: return this
        return copy(nodes = nodes + (origin to node.copy(until = 0L)))
    }

    fun <T> available(
        candidates: List<T>,
        main: String,
        manual: String?,
        now: Long,
        comparing: String? = null,
        pending: (String) -> Boolean = { false },
        origin: (T) -> String,
    ): List<T> {
        fun resting(url: String) = (nodes[url]?.until ?: 0L) > now || pending(url)
        fun usable(url: String) = url != main && !resting(url)
        // The current relay still counts even though a comparison excludes it from the dial.
        if ((comparing == null || !usable(comparing)) && candidates.none { usable(origin(it)) }) return candidates
        return candidates.filter {
            val url = origin(it)
            url == main || url == manual || !resting(url)
        }
    }

    fun encode(): String = Json.encodeToString(serializer(), this)

    companion object {
        const val STABLE_MS = 600_000L
        private const val HOUR = 3_600_000L
        private const val DAY = 24 * HOUR
        private const val OUTAGE = 30_000L
        private val fresh = Node(emptyList(), emptyList(), 0, 0L, null)
        val empty = RelayHistory(1, emptyMap())

        private fun duration(rests: Int): Long = when (rests) {
            1 -> HOUR
            2 -> 4 * HOUR
            else -> DAY
        }

        /** Missing is writable. An unrecognized record stays untouched. */
        fun restore(raw: String?, now: Long): RelayHistory? {
            if (raw == null) return empty
            val history = try {
                Json.decodeFromString(serializer(), raw)
            } catch (_: IllegalArgumentException) {
                return null
            }
            if (history.version != 1) return null
            for ((origin, node) in history.nodes) {
                if (!origin.startsWith("https://") || Relay.origin(origin) != origin ||
                    node.rests !in 0 until Int.MAX_VALUE || node.until !in 0L..(now + duration(node.rests)) ||
                    (node.until > 0 && node.rests == 0) || (node.lastFailure ?: 0L) !in 0L..now ||
                    node.failures.any { it !in 0L..now } || node.joins.any { it !in 0L..now }
                ) return null
            }
            return history.recent(now)
        }
    }
}
