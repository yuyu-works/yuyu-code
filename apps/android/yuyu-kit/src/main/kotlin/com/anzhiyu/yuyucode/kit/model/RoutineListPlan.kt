package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId

data class RoutineListHost(val id: String, val online: Boolean)

/** Timestamps are epoch milliseconds. A quick ask has already passed the client's permission checks. */
data class RoutineListItem(
    val host: String,
    val id: String,
    val name: String,
    val state: State,
    val active: RunStatus?,
    val last: RunStatus?,
    val next: Long?,
    val since: Long?,
    val resumes: Long?,
    val unseen: Int,
    val asks: List<Ask>,
) {
    enum class State { ON, OFF, DONE, PAUSED, OWED }
    enum class Ask { QUICK, LOOK }

    internal val off get() = state == State.OFF || state == State.DONE
    internal val at get() = if (state == State.PAUSED) resumes else next
    internal val waiting get() = active == RunStatus.Waiting
    internal val needs get() = waiting || (!off && active == null && last?.isFailed == true)
}

data class RoutineListPlan(val on: Int, val next: Long?, val sections: List<Section>) {
    enum class Group { NEEDS, TODAY, TOMORROW, LATER, OFF, OFFLINE }
    enum class Card { ANSWER, OPEN, FAILED }
    enum class Line { DOING, QUEUED, STARTING, WAITING, OWED, PAUSED, LAST_RAN, SAID, NEVER_RAN }
    enum class Side { NONE, WORKING, ONCE, DONE, SWITCH, RESUMES, TIME }

    data class Section(val group: Group, val rows: List<Row>, val offlineHost: String? = null)
    data class Row(
        val host: String,
        val id: String,
        val card: Card? = null,
        val line: Line? = null,
        val side: Side? = null,
        val fresh: Int = 0,
    )
}

private fun RoutineListItem.row(online: Boolean): RoutineListPlan.Row {
    if (online && needs) {
        val card = when {
            !waiting -> RoutineListPlan.Card.FAILED
            asks.singleOrNull() == RoutineListItem.Ask.QUICK -> RoutineListPlan.Card.ANSWER
            else -> RoutineListPlan.Card.OPEN
        }
        return RoutineListPlan.Row(host, id, card = card)
    }
    val line = when {
        active == RunStatus.Running -> RoutineListPlan.Line.DOING
        active == RunStatus.Queued -> RoutineListPlan.Line.QUEUED
        active == RunStatus.Starting -> RoutineListPlan.Line.STARTING
        waiting -> RoutineListPlan.Line.WAITING
        state == RoutineListItem.State.OWED -> RoutineListPlan.Line.OWED
        state == RoutineListItem.State.PAUSED -> RoutineListPlan.Line.PAUSED
        last == null -> RoutineListPlan.Line.NEVER_RAN
        state == RoutineListItem.State.OFF -> RoutineListPlan.Line.LAST_RAN
        else -> RoutineListPlan.Line.SAID
    }
    val side = when {
        !online -> RoutineListPlan.Side.NONE
        active != null -> RoutineListPlan.Side.WORKING
        state == RoutineListItem.State.OWED -> RoutineListPlan.Side.ONCE
        state == RoutineListItem.State.DONE -> RoutineListPlan.Side.DONE
        state == RoutineListItem.State.OFF -> RoutineListPlan.Side.SWITCH
        state == RoutineListItem.State.PAUSED ->
            if (resumes != null) RoutineListPlan.Side.RESUMES else RoutineListPlan.Side.NONE
        next != null -> RoutineListPlan.Side.TIME
        else -> RoutineListPlan.Side.NONE
    }
    val fresh = if (line == RoutineListPlan.Line.SAID || line == RoutineListPlan.Line.LAST_RAN) unseen else 0
    return RoutineListPlan.Row(host, id, line = line, side = side, fresh = fresh)
}

fun routineListPlan(
    now: Long,
    zone: ZoneId,
    hosts: List<RoutineListHost>,
    routines: List<RoutineListItem>,
): RoutineListPlan {
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val tomorrow = today.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    val later = today.plusDays(2).atStartOfDay(zone).toInstant().toEpochMilli()
    val online = hosts.filter { it.online }.mapTo(hashSetOf()) { it.id }
    val (live, cached) = routines.partition { it.host in online }
    val groups = live.groupBy { item ->
        val at = item.at
        when {
            item.needs -> RoutineListPlan.Group.NEEDS
            item.off -> RoutineListPlan.Group.OFF
            item.active != null || item.state == RoutineListItem.State.OWED -> RoutineListPlan.Group.TODAY
            at == null && item.state == RoutineListItem.State.PAUSED -> RoutineListPlan.Group.TODAY
            at == null || at >= later -> RoutineListPlan.Group.LATER
            at >= tomorrow -> RoutineListPlan.Group.TOMORROW
            else -> RoutineListPlan.Group.TODAY
        }
    }
    val time = compareBy<RoutineListItem> { it.at ?: Long.MAX_VALUE }.thenBy { it.name }
    val bySchedule = compareBy<RoutineListItem> {
        when {
            it.active != null -> 0
            it.state == RoutineListItem.State.OWED -> 1
            else -> 2
        }
    }.then(time)
    val sections = buildList {
        for (group in RoutineListPlan.Group.entries) {
            val items = groups[group] ?: continue
            val ordered = when (group) {
                RoutineListPlan.Group.NEEDS -> items.sortedWith(
                    compareByDescending<RoutineListItem> { it.waiting }.thenByDescending { it.since },
                )
                RoutineListPlan.Group.OFF -> items.sortedBy { it.name }
                else -> items.sortedWith(bySchedule)
            }
            add(RoutineListPlan.Section(group, ordered.map { it.row(online = true) }))
        }
        val byHost = cached.groupBy { it.host }
        for (host in hosts) {
            val items = byHost[host.id] ?: continue
            val ordered = items.sortedWith(compareBy<RoutineListItem> { it.off }.then(time))
            add(RoutineListPlan.Section(RoutineListPlan.Group.OFFLINE, ordered.map { it.row(online = false) }, host.id))
        }
    }
    return RoutineListPlan(
        on = routines.count { !it.off },
        next = live.asSequence().filter { it.state == RoutineListItem.State.ON }.mapNotNull { it.next }.minOrNull(),
        sections = sections,
    )
}
