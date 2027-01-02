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
 * O(1) lookup of whether each row in a visible group can move up or down via accessibility actions.
 * Computed once per group in O(N) time rather than recomputing full reorder lists for every row.
 */
class HomeRowStepAvailability internal constructor(
    private val indexByKey: Map<String, Int>,
    private val lastIndex: Int,
    private val canUp: Set<String>?,
    private val canDown: Set<String>?,
) {
    fun canMoveUp(key: String): Boolean = when {
        lastIndex <= 0 -> false
        canUp != null -> key in canUp
        else -> (indexByKey[key] ?: -1) > 0
    }

    fun canMoveDown(key: String): Boolean = when {
        lastIndex <= 0 -> false
        canDown != null -> key in canDown
        else -> (indexByKey[key] ?: lastIndex) in 0 until lastIndex
    }
}

/**
 * Computes move-up / move-down availability for every row in [visible] in a single O(N) pass,
 * matching `stepHomeRowOrder(visible, follows, key, -1 / +1) != null` exactly.
 */
fun computeHomeRowStepAvailability(
    visible: List<String>,
    follows: Map<String, String>,
): HomeRowStepAvailability {
    val n = visible.size
    if (n <= 1) return HomeRowStepAvailability(emptyMap(), n - 1, emptySet(), emptySet())
    val indexByKey = HashMap<String, Int>(n * 2)
    for (i in 0 until n) indexByKey[visible[i]] = i
    if (follows.isEmpty()) {
        return HomeRowStepAvailability(indexByKey, n - 1, canUp = null, canDown = null)
    }

    val followersByLead = HashMap<String, MutableList<String>>()
    for (id in visible) {
        val lead = follows[id] ?: continue
        followersByLead.getOrPut(lead) { ArrayList(2) }.add(id)
    }

    val blocks = ArrayList<List<String>>(n)
    val handled = HashSet<String>(n * 2)
    for (id in visible) {
        if (id in handled) continue
        val lead = follows[id] ?: id
        if (lead == id) {
            val followers = followersByLead[id]
            if (followers == null) {
                blocks.add(listOf(id))
                handled.add(id)
            } else {
                val members = ArrayList<String>(1 + followers.size)
                members.add(id)
                members.addAll(followers)
                blocks.add(members)
                handled.addAll(members)
            }
        } else {
            blocks.add(listOf(id))
            handled.add(id)
        }
    }

    val canUp = HashSet<String>(n * 2)
    val canDown = HashSet<String>(n * 2)
    val lastBlock = blocks.lastIndex
    for (blockIdx in blocks.indices) {
        val first = blocks[blockIdx][0]
        if (first in follows) continue
        if (blockIdx > 0) canUp.add(first)
        if (blockIdx < lastBlock) canDown.add(first)
    }

    val leadAt = Array(n) { i -> follows[visible[i]] ?: visible[i] }
    val runStart = IntArray(n)
    runStart[0] = 0
    for (i in 1 until n) {
        runStart[i] = if (leadAt[i] == leadAt[i - 1]) runStart[i - 1] else i
    }
    val runEnd = IntArray(n)
    runEnd[n - 1] = n - 1
    for (i in n - 2 downTo 0) {
        runEnd[i] = if (leadAt[i] == leadAt[i + 1]) runEnd[i + 1] else i
    }

    for (from in 0 until n) {
        val moved = visible[from]
        val ownLead = follows[moved] ?: continue
        if (from + 1 < n) {
            val end = runEnd[from + 1]
            if (end != from) canDown.add(moved)
        }
        if (from - 1 >= 0) {
            val to = from - 1
            val targetLead = leadAt[to]
            val dest = if (targetLead == ownLead) {
                indexByKey[targetLead] ?: to
            } else {
                runStart[to]
            }
            if (dest != from) canUp.add(moved)
        }
    }

    return HomeRowStepAvailability(indexByKey, n - 1, canUp = canUp, canDown = canDown)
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

    val followersByLead = HashMap<String, MutableList<String>>()
    for (id in visible) {
        val l = follows[id] ?: continue
        followersByLead.getOrPut(l) { ArrayList(2) }.add(id)
    }
    val blocks = ArrayList<List<String>>(visible.size)
    val handled = HashSet<String>(visible.size * 2)
    for (id in visible) {
        if (id in handled) continue
        val blockLead = lead(id)
        if (blockLead == id) {
            val followers = followersByLead[id]
            if (followers == null) {
                blocks.add(listOf(id))
                handled.add(id)
            } else {
                val members = ArrayList<String>(1 + followers.size)
                members.add(id)
                members.addAll(followers)
                blocks.add(members)
                handled.addAll(members)
            }
        } else {
            blocks.add(listOf(id))
            handled.add(id)
        }
    }
    val blockIdx = blocks.indexOfFirst { it[0] == moved }
    val targetBlockIdx = blockIdx + delta
    if (blockIdx < 0 || targetBlockIdx !in blocks.indices) return null
    val movedBlock = blocks.removeAt(blockIdx)
    blocks.add(targetBlockIdx, movedBlock)
    val next = blocks.flatten()
    return if (next == visible) null else next
}
