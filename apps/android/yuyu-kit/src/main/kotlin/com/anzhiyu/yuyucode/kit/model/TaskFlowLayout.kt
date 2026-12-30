package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.TaskFlowLayout.Point
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

/** Shared layering for compact summaries and detail. Back edges do not change a step's depth. */
private class FlowTopology(ids: List<String>, edges: List<TaskSummaryEdge>) {
    data class Link(val edge: TaskSummaryEdge, val to: String, val back: Boolean) {
        val from: String get() = edge.from
    }

    private val index = ids.withIndex().associate { it.value to it.index }
    val links: List<Link> = edges.filter { it.from in index }.groupBy { it.from }.values.flatMap { group ->
        group.take(8).flatMap { edge ->
            edge.to.filter { it in index }.distinct().take(12).map { to ->
                Link(edge, to, edge.isBack || index.getValue(to) <= index.getValue(edge.from))
            }
        }
    }
    private val parents = links.filterNot { it.back }.groupBy({ it.to }, { it.from })
    val depth = mutableMapOf<String, Int>()
    val lane = mutableMapOf<String, Float>()
    val layers: List<List<String>>
    val breadth: Int

    init {
        for ((i, id) in ids.withIndex()) {
            val previous = if (i == 0) -1 else depth.getValue(ids[i - 1])
            depth[id] = 1 + (parents[id]?.maxOfOrNull { depth.getValue(it) } ?: previous)
        }
        layers = ids.groupBy { depth.getValue(it) }.toSortedMap().values.toList()
        breadth = layers.maxOfOrNull { it.size } ?: 0
        for (layer in layers) {
            for ((i, id) in layer.withIndex()) {
                val continuation = if (layer.size == 1) parents[id]?.distinct()?.singleOrNull() else null
                lane[id] = continuation?.let { lane[it] } ?: ((breadth - layer.size) / 2f + i)
            }
        }
    }

    /** Only jump to a side rail when the direct path would cut through an intervening step. */
    fun blocked(link: Link): Boolean {
        val from = depth.getValue(link.from)
        val to = depth.getValue(link.to)
        val source = lane.getValue(link.from)
        return (from + 1 until to).any { mid ->
            layers[mid].any { abs(lane.getValue(it) - source) < 0.5f }
        }
    }
}

data class OverviewFlowSummaryLayout(
    val hasTopology: Boolean,
    val width: Float,
    val height: Float,
    val nodes: List<Node>,
    val edges: List<Edge>,
) {
    enum class Mode { COMPACT, EXPANDED }

    data class Node(
        val id: String, val step: TaskStepSummary, val x: Float, val y: Float,
        val width: Float, val height: Float, val column: Int, val lane: Int, val compactDot: Boolean,
    )

    data class Edge(
        val id: String, val from: String, val to: String, val back: Boolean, val went: Boolean, val join: Boolean,
        val points: List<Point>, val label: String?, val labelCenter: Point?,
    )

    companion object {
        fun estimatedTextWidth(text: String, fontSize: Float): Float = text.fold(0f) { width, ch ->
            width + fontSize * when {
                ch.code in 0x2E80..0xFFEF -> 1.05f
                ch.isUpperCase() -> 0.72f
                ch in " .,ilItfrj/" -> 0.42f
                else -> 0.64f
            }
        }

        fun of(
            task: TaskSummary,
            mode: Mode = Mode.COMPACT,
            maxCompactWidth: Float? = null,
            roundLabel: (Int) -> String = { "R$it" },
            waitingLabel: String = "Needs review",
            expandedWidth: Float? = null,
            secondaryLabel: ((TaskStepSummary) -> String)? = null,
        ): OverviewFlowSummaryLayout {
            val steps = task.steps.take(30).distinctBy { it.id }
            val hasTopology = task.edges != null
            if (steps.isEmpty()) return OverviewFlowSummaryLayout(hasTopology, 0f, 0f, emptyList(), emptyList())
            val graph = FlowTopology(steps.map { it.id }, task.edges.orEmpty())
            val compact = mode == Mode.COMPACT
            val h = if (compact) 24f else 44f
            val dx = if (hasTopology) (if (compact) 16f else 24f) else if (compact) 6f else 8f
            val dy = h + if (compact) 6f else 8f
            val pad = 2f
            // Keep short diagrams inside the detail pane. Long flows and larger type
            // can scroll horizontally without reducing the touch target or text size.
            val columnLimit = if (!compact && expandedWidth != null) {
                val count = graph.layers.size
                floor((expandedWidth - (count - 1) * dx - pad * 2) / count).coerceAtLeast(100f)
            } else Float.MAX_VALUE
            val widths = steps.associate { step ->
                val icon = when (step.state) {
                    StepState.RUNNING -> 16f
                    StepState.DONE, StepState.ERROR -> 15f
                    else -> 0f
                }
                val name = estimatedTextWidth(step.shownName, if (compact) 12f else 12.5f)
                val round = if (step.rounds > 1) 5f + estimatedTextWidth(roundLabel(step.rounds), 10.5f) else 0f
                val waiting = step.state == StepState.NEEDS_YOU
                val width = if (compact) {
                    val extra = if (waiting) 5f + estimatedTextWidth(waitingLabel, 10.5f) else round
                    maxOf(48f, 24f + icon + name + extra)
                } else {
                    val second = secondaryLabel?.invoke(step) ?: if (waiting) waitingLabel else ""
                    maxOf(112f, 26f + maxOf(icon + name + round, 15f + estimatedTextWidth(second, 11f)))
                }
                step.id to ceil(width).coerceAtMost(columnLimit)
            }.toMutableMap()
            fun columnWidths() = graph.layers.map { ids -> ids.maxOf { widths.getValue(it) } }
            if (compact && hasTopology && maxCompactWidth != null) {
                val smaller = steps.filter { it.state == StepState.DONE } +
                    steps.asReversed().filter { it.state == StepState.NOT_REACHED }
                for (step in smaller) {
                    if (columnWidths().sum() + (graph.layers.size - 1) * dx + pad * 2 <= maxCompactWidth) break
                    widths[step.id] = h
                }
            }

            val links = graph.links.filterNot { it.back && compact && it.edge.takenCount == 0 }
            val incoming = links.filterNot { it.back }.groupingBy { it.to }.eachCount()
            val rail = mutableMapOf<FlowTopology.Link, Int>()
            var above = 0
            var below = 0
            for (link in links) {
                if (link.back) {
                    val top = graph.breadth > 1 && graph.lane[link.from] == 0f && graph.lane[link.to] == 0f
                    rail[link] = if (top) -(++above) else ++below
                } else if (graph.blocked(link)) {
                    rail[link] = -(++above)
                }
            }
            val gap = if (compact) 12f else 20f
            val top = pad + gap * above
            val bottom = top + (graph.breadth - 1) * dy + h
            val stepsById = steps.associateBy { it.id }
            var x = pad
            val columns = columnWidths()
            val nodes = graph.layers.flatMapIndexed { c, ids ->
                val columnX = x
                x += columns[c] + dx
                ids.mapIndexed { index, id ->
                    val dot = widths[id] == h
                    val width = if (dot) h else columns[c]
                    Node(id, stepsById.getValue(id), columnX + (columns[c] - width) / 2f,
                        top + graph.lane.getValue(id) * dy, width, h, c, index, dot)
                }
            }
            val byId = nodes.associateBy { it.id }
            val edges = links.mapIndexed { i, link ->
                val a = byId.getValue(link.from)
                val b = byId.getValue(link.to)
                val lane = rail[link] ?: 0
                val y = if (lane < 0) top + gap * (lane + 0.4f) else bottom + gap * (lane - 0.4f)
                val went = link.edge.takenCount > 0
                val label = when {
                    compact || lane == 0 -> null
                    link.back && went -> "${link.edge.shownLabel} ${link.edge.takenCount}/${link.edge.limit ?: task.sendBackLimit ?: 3}"
                    else -> link.edge.shownLabel
                }
                val points = when {
                    link.back -> {
                        val start = Point(a.x + a.width / 2f, if (lane < 0) a.y else a.y + h)
                        val end = Point(b.x + b.width / 2f, if (lane < 0) b.y else b.y + h)
                        listOf(start, start.copy(y = y), end.copy(y = y), end)
                    }
                    lane < 0 -> {
                        val start = Point(a.x + a.width, a.y + h * 0.32f)
                        val end = Point(b.x, b.y + h * 0.32f)
                        val out = start.copy(x = start.x + dx * 0.35f)
                        val into = end.copy(x = end.x - dx * 0.35f)
                        listOf(start, out, out.copy(y = y), into.copy(y = y), into, end)
                    }
                    else -> {
                        val start = Point(a.x + a.width, a.y + h / 2f)
                        val end = Point(b.x, b.y + h / 2f)
                        val mid = end.x - dx / 2f
                        if (start.y == end.y) listOf(start, end)
                        else listOf(start, start.copy(x = mid), end.copy(x = mid), end)
                    }
                }
                val center = if (label != null) Point((points.first().x + points.last().x) / 2f, y) else null
                val passed = went || (!link.back && lane == 0 && a.step.state == StepState.DONE && b.step.state != StepState.NOT_REACHED)
                Edge("$i:${a.id}->${b.id}", a.id, b.id, link.back, passed,
                    !link.back && (incoming[b.id] ?: 0) > 1, points, label, center)
            }
            return OverviewFlowSummaryLayout(hasTopology, x - dx + pad, bottom + below * gap + pad, nodes, edges)
        }
    }
}

/** Vertical detail uses the same graph as the horizontal row, with room reserved for return labels. */
data class TaskFlowLayout(val width: Float, val height: Float, val nodes: List<Node>, val edges: List<Edge>) {
    data class Point(val x: Float, val y: Float)
    data class Rect(val minX: Float, val minY: Float, val maxX: Float, val maxY: Float) {
        fun intersects(other: Rect) = minX < other.maxX && maxX > other.minX && minY < other.maxY && maxY > other.minY
    }
    data class Node(val id: String, val x: Float, val y: Float, val width: Float, val height: Float, val row: Int) {
        val rect get() = Rect(x, y, x + width, y + height)
    }
    data class Edge(
        val from: String, val to: String, val back: Boolean, val outcomes: List<String>, val points: List<Point>,
        val label: Point, val labelFrame: Rect,
    )

    data class Metrics(
        val wide: Float = 232f,
        val narrow: Float = 180f,
        val colGap: Float = 16f,
        val rowGap: Float = 24f,
        val pad: Float = 12f,
    ) {
        companion object {
            val standard = Metrics()
            val compact = Metrics(152f, 104f, 8f, 18f, 8f)
            fun adaptive(availableWidth: Float, workflow: Workflow): Metrics {
                val topology = topology(workflow)
                val count = maxOf(1, topology.breadth)
                val tablet = availableWidth >= 460
                val reserve = if (topology.links.any { it.back }) (if (tablet) 150f else 140f) else 28f
                val gap = if (tablet) 12f else 8f
                val fit = floor((availableWidth - reserve - (count - 1) * gap) / count)
                val narrow = fit.coerceIn(compact.narrow, standard.narrow)
                return Metrics((narrow + 44f).coerceIn(compact.wide, standard.wide), narrow, gap, if (tablet) 20f else 18f, if (tablet) 10f else 8f)
            }
        }
    }

    companion object {
        private fun topology(workflow: Workflow) = FlowTopology(
            workflow.steps.map { it.id }.distinct(),
            workflow.steps.flatMap { step -> step.outcomes.map { TaskSummaryEdge(step.id, it.name, it.to) } },
        )

        fun of(workflow: Workflow, metrics: Metrics = Metrics.standard, nodeHeight: Float = 44f): TaskFlowLayout {
            val graph = topology(workflow)
            val center = (graph.breadth - 1) / 2f
            val column = metrics.narrow + metrics.colGap
            val side = graph.links.map { link ->
                when {
                    link.back -> if (graph.lane.getValue(link.from) < center && graph.lane.getValue(link.to) < center) -1 else 1
                    graph.blocked(link) -> -1
                    else -> 0
                }
            }
            fun reserve(sign: Int): Float = graph.links.mapIndexedNotNull { i, link ->
                if (side[i] == sign) OverviewFlowSummaryLayout.estimatedTextWidth(link.edge.shownLabel, 12f) + 56f else null
            }.maxOrNull() ?: 0f
            val left = reserve(-1)
            val right = reserve(1)
            val bodyWidth = maxOf(metrics.wide, graph.breadth * column - metrics.colGap)
            val bodyX = metrics.pad + left
            val nodes = graph.layers.flatMapIndexed { row, ids ->
                ids.map { id ->
                    val lane = graph.lane.getValue(id)
                    val width = if (ids.size == 1 && lane == center) metrics.wide else metrics.narrow
                    val x = bodyX + bodyWidth / 2 + (lane - center) * column - width / 2
                    Node(id, x, metrics.pad + row * (nodeHeight + metrics.rowGap), width, nodeHeight, row)
                }
            }
            val byId = nodes.associateBy { it.id }
            val edges = graph.links.mapIndexed { index, link ->
                val a = byId.getValue(link.from)
                val b = byId.getValue(link.to)
                val sign = side[index]
                val source = Point(a.x + a.width / 2, a.y + a.height)
                val end = Point(b.x + b.width / 2, b.y)
                val y = end.y - metrics.rowGap / 2
                val label: Point
                val frame: Rect
                val points: List<Point>
                if (sign == 0) {
                    points = listOf(source, source.copy(y = y), end.copy(y = y), end)
                    label = Point((source.x + end.x) / 2, y)
                    frame = Rect(label.x, label.y, label.x, label.y)
                } else {
                    val railX = if (sign < 0) bodyX - 10f else bodyX + bodyWidth + 10f
                    if (link.back) {
                        val start = Point(if (sign < 0) a.x else a.x + a.width, a.y + a.height / 2)
                        val target = Point(if (sign < 0) b.x else b.x + b.width, b.y + b.height / 2)
                        points = listOf(start, start.copy(x = railX), target.copy(x = railX), target)
                    } else {
                        val startY = source.y + metrics.rowGap / 2
                        points = listOf(source, source.copy(y = startY), Point(railX, startY), Point(railX, y), end.copy(y = y), end)
                    }
                    label = Point(railX, (points[1].y + points[points.size - 2].y) / 2)
                    val minX = if (sign < 0) metrics.pad else railX + 6f
                    val maxX = if (sign < 0) railX - 6f else bodyX + bodyWidth + right
                    frame = Rect(minX, label.y - 8, maxX, label.y + 8)
                }
                Edge(a.id, b.id, link.back, listOf(link.edge.shownLabel), points, label, frame)
            }
            return TaskFlowLayout(bodyWidth + metrics.pad * 2 + left + right, (nodes.lastOrNull()?.rect?.maxY ?: 0f) + metrics.pad, nodes, edges)
        }
    }
}
