package com.anzhiyu.yuyucode.kit.model

/** Bot roots are excluded from the normal project tree. Index their children once per host snapshot. */
class BotSessionChildren(sessions: List<SessionSummary>) {
    data class Child(val session: SessionSummary, val level: Int, val agents: List<SessionSummary>)

    private val children = sessions.asSequence()
        .filter { it.parentId != null && it.prepared == null && it.archivedAt == null }
        .filter { it.origin == SessionOrigin.USER || it.origin == SessionOrigin.SUBAGENT }
        .distinctBy { it.id }
        .sortedWith(compareBy<SessionSummary> { it.createdAt }.thenBy { it.id })
        .groupBy { it.parentId }

    fun agents(id: String): List<SessionSummary> =
        children[id].orEmpty().filter { it.origin == SessionOrigin.SUBAGENT }

    /** A sub-agent is a badge, but a user session under it still gets a row. */
    fun rows(id: String): List<Child> = buildList {
        val seen = mutableSetOf(id)
        val pending = ArrayDeque<Pair<SessionSummary, Int>>()
        fun enqueue(parent: String, level: Int) {
            for (item in children[parent].orEmpty().asReversed()) pending.add(item to level)
        }
        enqueue(id, 1)
        while (pending.isNotEmpty()) {
            val (item, level) = pending.removeLast()
            if (!seen.add(item.id)) continue
            if (item.origin == SessionOrigin.USER) {
                add(Child(item, level, agents(item.id)))
                enqueue(item.id, 2)
            } else {
                enqueue(item.id, level)
            }
        }
    }
}
