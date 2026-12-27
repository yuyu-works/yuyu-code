package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

data class RoutineHistory(
    val days: Map<LocalDate?, List<RoutineRun>>,
    val latestSuccess: String?,
    val latestFailure: String?,
    val failureStreak: Int,
    val total: Int,
    val succeeded: Int,
    val failed: Int,
    val skipped: Int,
)

fun RoutineRun.isUnseenResult(): Boolean = !seen && (
    status == RunStatus.Succeeded || status.isFailed ||
        status == RunStatus.Cancelled || status == RunStatus.Interrupted
    )

/** A skipped row can represent multiple missed ticks. An overlap between pages counts once. */
fun routineHistory(runs: List<RoutineRun>, zone: ZoneId): RoutineHistory {
    val ordered = runs.distinctBy { it.id }.sortedByDescending { it.time ?: it.endedAt }
    val ended = ordered.filterNot { it.status.isActive }
    val skippedRows = ended.filter { it.status == RunStatus.Skipped }
    val skipped = skippedRows.sumOf { it.count.coerceAtLeast(1) }
    val attempts = ended.filterNot { it.status == RunStatus.Skipped }
    return RoutineHistory(
        days = ordered.groupBy { run ->
            (run.time ?: run.endedAt)?.let { Instant.ofEpochMilli(it.toLong()).atZone(zone).toLocalDate() }
        },
        latestSuccess = attempts.firstOrNull { it.status == RunStatus.Succeeded }?.id,
        latestFailure = attempts.firstOrNull()?.takeIf { it.status.isFailed }?.id,
        failureStreak = attempts.takeWhile { it.status.isFailed }.size,
        total = attempts.size + skipped,
        succeeded = attempts.count { it.status == RunStatus.Succeeded },
        failed = attempts.count { it.status.isFailed },
        skipped = skipped,
    )
}

/** Floor to whole hours or minutes. Zero means less than a minute. */
fun routineTimeLeft(next: Long, now: Long): Pair<Long, Boolean> {
    val minutes = (next - now).coerceAtLeast(0L) / 60_000L
    return if (minutes >= 60) minutes / 60 to true else minutes to false
}
