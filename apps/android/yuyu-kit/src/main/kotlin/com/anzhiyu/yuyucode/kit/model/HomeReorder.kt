package com.anzhiyu.yuyucode.kit.model

/** The stable custom-order key of a folded Bot work batch row, matching `botWorkGroupKey` on desktop. */
fun botWorkGroupKey(botId: String, projectKey: String): String = "bot-work:$botId:$projectKey"

/**
 * Computes the full custom order to send via `projects.setSessionSort` after dragging [moved]
 * within a project's Home list. Returns null when the row did not move or an anchor disappeared.
 *
 * [shown] lists every row of the group in full display order; [follows] maps a workflow row
 * to the conversation it trails (empty when already in custom order); [saved] holds the host's
 * prior custom order (or null when switching from another sort); [prev] and [next] are the
 * visible neighbors immediately above and below the drop slot.
 */
fun reorderHome(
    shown: List<String>,
    moved: String,
    prev: String?,
    next: String?,
    follows: Map<String, String> = emptyMap(),
    saved: List<String>? = null,
): List<String>? {
    if (moved !in shown) return null
    fun lead(id: String): String = follows[id] ?: id
    val block = shown.filter { lead(it) == moved || it == moved }
    val blockSet = block.toHashSet()
    val rest = shown.filterNot { it in blockSet }
    val at = if (prev != null) {
        val anchor = lead(prev)
        var last = -1
        for (i in rest.indices) {
            val id = rest[i]
            if (id == prev || lead(id) == anchor) last = i
        }
        if (last < 0) return null
        last + 1
    } else {
        val idx = if (next != null) rest.indexOf(next) else -1
        if (idx < 0) return null
        idx
    }
    val order = ArrayList<String>(rest.size + block.size + (saved?.size ?: 0)).apply {
        addAll(rest.subList(0, at))
        addAll(block)
        addAll(rest.subList(at, rest.size))
    }
    if (order.size == shown.size && order.indices.all { order[it] == shown[it] }) return null
    if (saved != null) {
        val here = order.toHashSet()
        saved.forEachIndexed { index, id ->
            if (id in here) return@forEachIndexed
            val before = saved.getOrNull(index - 1)
            val insertAt = if (before == null) 0 else order.indexOf(before) + 1
            order.add(insertAt, id)
            here.add(id)
        }
    }
    return order
}
