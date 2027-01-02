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

/**
 * Computes the next visible order when moving [moved] one step up (`delta = -1`) or down
 * (`delta = 1`) via accessibility actions, treating each conversation together with any active
 * workflow rows trailing it (per [follows]) as one block so moving a conversation or skipping past
 * a neighbor with trailing workflows never turns into a no-op.
 *
 * Returns null when [moved] cannot move further in [delta]'s direction.
 */
fun stepHomeRowOrder(
    visible: List<String>,
    follows: Map<String, String>,
    moved: String,
    delta: Int,
): List<String>? {
    if (delta != -1 && delta != 1) return null
    val from = visible.indexOf(moved)
    if (from < 0) return null
    fun lead(id: String): String = follows[id] ?: id

    // A trailing workflow row itself moves individually, jumping past whole neighbor blocks so
    // reorderHome does not snap it back to its original position.
    if (moved in follows) {
        val to = from + delta
        if (to !in visible.indices) return null
        val targetLead = lead(visible[to])
        return if (delta == 1) {
            var end = to
            while (end + 1 < visible.size && lead(visible[end + 1]) == targetLead) end++
            val next = visible.toMutableList()
            next.removeAt(from)
            next.add(end, moved)
            if (next == visible) null else next
        } else {
            val dest = if (targetLead == follows[moved]) {
                visible.indexOf(targetLead).takeIf { it >= 0 } ?: to
            } else {
                var start = to
                while (start - 1 >= 0 && lead(visible[start - 1]) == targetLead) start--
                start
            }
            val next = visible.toMutableList()
            next.removeAt(from)
            next.add(dest, moved)
            if (next == visible) null else next
        }
    }

    val blocks = ArrayList<List<String>>()
    val handled = HashSet<String>(visible.size * 2)
    for (id in visible) {
        if (id in handled) continue
        val blockLead = lead(id)
        if (blockLead == id) {
            val members = visible.filter { it == id || lead(it) == id }
            blocks.add(members)
            handled.addAll(members)
        } else {
            blocks.add(listOf(id))
            handled.add(id)
        }
    }
    val blockIdx = blocks.indexOfFirst { it.first() == moved }
    val targetBlockIdx = blockIdx + delta
    if (blockIdx < 0 || targetBlockIdx !in blocks.indices) return null
    val movedBlock = blocks.removeAt(blockIdx)
    blocks.add(targetBlockIdx, movedBlock)
    val next = blocks.flatten()
    return if (next == visible) null else next
}
