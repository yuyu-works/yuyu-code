package com.anzhiyu.yuyucode.android.ui.tasks

import androidx.compose.ui.geometry.Offset
import com.anzhiyu.yuyucode.kit.model.TaskEnd
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.stepRows
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal const val FLOW_BACK_LABEL_WIDTH: Float = 140f
internal const val FLOW_BACK_LABEL_HEIGHT: Float = 18f
internal const val FLOW_BACK_LABEL_SPACING: Float = 4f
internal const val FLOW_BACK_LABEL_BASELINE_OFFSET: Float = 4f

private const val FLOW_LANE_LABEL_WIDTH: Float = 62f
private const val FLOW_LANE_LABEL_HEIGHT: Float = 40f

/** A chart that leads back to a conversation starts under the pill that names it. */
internal const val FLOW_START_Y: Float = 38f
internal const val FLOW_PILL_HEIGHT: Float = 36f

internal data class FlowLabelRect(
    val left: Float,
    val top: Float,
    val right: Float,
    val bottom: Float,
) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top

    fun intersects(other: FlowLabelRect): Boolean =
        left < other.right && right > other.left && top < other.bottom && bottom > other.top
}

internal data class FlowLayoutNode(
    val stepId: String,
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
    val row: Int,
) {
    fun rect(): FlowLabelRect = FlowLabelRect(x, y, x + width, y + height)
}

internal data class FlowLayoutEnd(
    val end: TaskEnd,
    val cx: Float,
    val cy: Float,
    val radius: Float,
)

internal data class FlowLayoutEdge(
    val points: List<Offset>,
    val label: String,
    val labelPos: Offset,
    val back: Boolean,
    val taken: Int,
    val labelCompact: Boolean = false,
    val compactLabel: String = label,
    /** How often a way back may be taken. */
    val limit: Int = 0,
    /** The only way back: its words stand on its line, in the middle, rather than beside it. */
    val onLane: Boolean = false,
) {
    fun labelRect(): FlowLabelRect {
        if (!back || onLane) {
            val width = if (onLane) FLOW_LANE_LABEL_WIDTH else FLOW_BACK_LABEL_WIDTH
            val height = if (onLane) FLOW_LANE_LABEL_HEIGHT else FLOW_BACK_LABEL_HEIGHT
            return FlowLabelRect(
                left = labelPos.x - width / 2f,
                top = labelPos.y - height / 2f,
                right = labelPos.x + width / 2f,
                bottom = labelPos.y + height / 2f,
            )
        }
        val centerY = labelPos.y - FLOW_BACK_LABEL_BASELINE_OFFSET
        return FlowLabelRect(
            left = labelPos.x,
            top = centerY - FLOW_BACK_LABEL_HEIGHT / 2f,
            right = labelPos.x + FLOW_BACK_LABEL_WIDTH,
            bottom = centerY + FLOW_BACK_LABEL_HEIGHT / 2f,
        )
    }
}

internal data class FlowGraphLayout(
    val width: Float,
    val height: Float,
    val nodes: List<FlowLayoutNode>,
    val ends: List<FlowLayoutEnd>,
    val edges: List<FlowLayoutEdge>,
)

private data class BackLabelSpan(
    val edgeIndex: Int,
    val minY: Float,
    val maxY: Float,
    val idealY: Float,
    val xMin: Float,
    val xMax: Float,
)

private data class YInterval(
    val lo: Float,
    var hi: Float,
)

private fun findNonOverlappingCenter(
    minY: Float,
    maxY: Float,
    idealY: Float,
    height: Float,
    xMin: Float,
    xMax: Float,
    placed: List<FlowLabelRect>,
    spacing: Float,
): Float? {
    val halfH = height / 2f
    val lo = minY + halfH
    val hi = maxY - halfH

    val forbidden = ArrayList<YInterval>()
    for (r in placed) {
        if (xMin < r.right && xMax > r.left) {
            forbidden.add(YInterval(r.top - spacing - halfH, r.bottom + spacing + halfH))
        }
    }
    forbidden.sortBy { it.lo }

    val merged = ArrayList<YInterval>()
    for (iv in forbidden) {
        if (merged.isNotEmpty() && iv.lo < merged.last().hi) {
            if (iv.hi > merged.last().hi) merged.last().hi = iv.hi
        } else {
            merged.add(iv)
        }
    }

    if (lo > hi) {
        for (iv in merged) {
            if (iv.lo < idealY && idealY < iv.hi) return null
        }
        return idealY
    }

    val clamped = idealY.coerceIn(lo, hi)
    for (iv in merged) {
        if (iv.lo < clamped && clamped < iv.hi) {
            if (iv.hi <= hi) return iv.hi
            if (iv.lo >= lo) return iv.lo
            return null
        }
    }
    return clamped
}

private fun overlapAmountY(
    centerY: Float,
    height: Float,
    xMin: Float,
    xMax: Float,
    placed: List<FlowLabelRect>,
): Float {
    val top = centerY - height / 2f
    val bottom = centerY + height / 2f
    var total = 0f
    for (r in placed) {
        if (xMin < r.right && xMax > r.left) {
            val ov = min(bottom, r.bottom) - max(top, r.top)
            if (ov > 0f) total += ov
        }
    }
    return total
}

private fun separateBackLabels(edges: MutableList<FlowLayoutEdge>) {
    val spans = ArrayList<BackLabelSpan>()
    for (i in edges.indices) {
        val e = edges[i]
        if (!e.back || e.label.isBlank() || e.points.size < 2) continue
        val minY = e.points.minOf { it.y }
        val maxY = e.points.maxOf { it.y }
        spans.add(
            BackLabelSpan(
                edgeIndex = i,
                minY = minY,
                maxY = maxY,
                idealY = (minY + maxY) / 2f,
                xMin = e.labelPos.x,
                xMax = e.labelPos.x + FLOW_BACK_LABEL_WIDTH,
            ),
        )
    }
    if (spans.size <= 1) return

    spans.sortWith(compareBy<BackLabelSpan> { it.maxY - it.minY }.thenBy { it.edgeIndex })
    val placed = ArrayList<FlowLabelRect>()
    for (sp in spans) {
        val edge = edges[sp.edgeIndex]
        val chosen = findNonOverlappingCenter(
            minY = sp.minY,
            maxY = sp.maxY,
            idealY = sp.idealY,
            height = FLOW_BACK_LABEL_HEIGHT,
            xMin = sp.xMin,
            xMax = sp.xMax,
            placed = placed,
            spacing = FLOW_BACK_LABEL_SPACING,
        )
        val updated = if (chosen != null) {
            edge.copy(
                labelPos = Offset(edge.labelPos.x, chosen + FLOW_BACK_LABEL_BASELINE_OFFSET),
                labelCompact = false,
            )
        } else {
            val halfH = FLOW_BACK_LABEL_HEIGHT / 2f
            val lo = sp.minY + halfH
            val hi = sp.maxY - halfH
            val bestY = if (lo <= hi) {
                val candidates = listOf(sp.idealY.coerceIn(lo, hi), lo, hi)
                candidates.minBy { overlapAmountY(it, FLOW_BACK_LABEL_HEIGHT, sp.xMin, sp.xMax, placed) }
            } else {
                sp.idealY
            }
            edge.copy(
                label = edge.compactLabel,
                labelPos = Offset(edge.labelPos.x, bestY + FLOW_BACK_LABEL_BASELINE_OFFSET),
                labelCompact = true,
            )
        }
        edges[sp.edgeIndex] = updated
        placed.add(updated.labelRect())
    }
}

/**
 * Where a workflow's steps go in its chart, in dp from its corner, and the arrows between them. A
 * step has a row to itself, and those that run at the same time share one; rows with a single way
 * on stand close, others leave room for the arrows that part and meet. Ways back run up at the
 * right, each on a line of its own. With [returns] there is room for the conversation it came from
 * above the first step, and an end is as wide as the words of what happens there.
 */
internal fun computeFlowGraphLayout(view: TaskView, localeKey: String, returns: Boolean = true): FlowGraphLayout {
    val workflow = view.workflow
    val arrowMap = view.arrows.associateBy { "${it.from}\u0000${it.outcome}" }
    val rowOf = workflow.stepRows()
    val rowCount = (rowOf.values.maxOrNull() ?: 0) + 1
    val byRow = Array(rowCount) { mutableListOf<WorkflowStep>() }
    workflow.steps.forEach { step -> byRow[rowOf[step.id] ?: 0].add(step) }

    val wideW = 242f
    val narrowW = 180f
    val nodeH = 96f
    val colGap = 16f
    val rowGap = 26f
    val endGap = if (returns) 18f else 26f
    val busGap = 48f
    val padX = 24f
    val padTop = if (returns) 74f else 20f
    val laneStart = 34f
    val laneGap = 14f
    val margin = 16f

    val usedEnds = listOf(TaskEnd.DONE, TaskEnd.DROPPED).filter { end ->
        workflow.steps.any { s -> s.outcomes.any { it.end == end } }
    }

    fun waysOf(step: WorkflowStep): Int = step.outcomes
        .filter { !workflow.isBack(step.id, it) }
        .map { o -> o.end?.let { listOf("end:${it.rawValue}") } ?: o.to }
        .toSet()
        .size

    fun gapAfterRow(r: Int): Float {
        val here = byRow[r]
        val nextCount = if (r + 1 < rowCount) byRow[r + 1].size else max(1, usedEnds.size)
        val straight = here.size == 1 && nextCount == 1 && waysOf(here[0]) <= 1
        return if (!straight) busGap else if (r + 1 < rowCount) rowGap else endGap
    }

    fun widthForRow(count: Int) = if (count > 1) narrowW else wideW
    fun rowTotalWidth(count: Int, w: Float) = count * w + max(0, count - 1) * colGap
    val maxRowW = byRow.maxOfOrNull { rowTotalWidth(it.size, widthForRow(it.size)) } ?: wideW

    val rowTops = FloatArray(rowCount + 1)
    rowTops[0] = padTop
    for (r in 0 until rowCount) {
        rowTops[r + 1] = rowTops[r] + nodeH + gapAfterRow(r)
    }

    val nodes = mutableListOf<FlowLayoutNode>()
    val nodeById = LinkedHashMap<String, FlowLayoutNode>()

    for (r in 0 until rowCount) {
        val list = byRow[r]
        val w = widthForRow(list.size)
        val startX = padX + (maxRowW - rowTotalWidth(list.size, w)) / 2f
        val y = rowTops[r]
        list.forEachIndexed { c, step ->
            val node = FlowLayoutNode(
                stepId = step.id,
                x = startX + c * (w + colGap),
                y = y,
                width = w,
                height = nodeH,
                row = r,
            )
            nodes.add(node)
            nodeById[step.id] = node
        }
    }

    val endRadius = if (returns) FLOW_PILL_HEIGHT / 2f else 14f
    val endY = rowTops[rowCount] + endRadius
    val ends = usedEnds.mapIndexed { idx, end ->
        val spacing = if (returns) 176f else 120f
        val totalEndW = (usedEnds.size - 1) * spacing
        val cx = padX + maxRowW / 2f - totalEndW / 2f + idx * spacing
        FlowLayoutEnd(end = end, cx = cx, cy = endY, radius = endRadius)
    }
    val endByType = ends.associateBy { it.end }

    val edges = ArrayList<FlowLayoutEdge>()
    var backLaneIdx = 0
    val rightBaseX = padX + maxRowW

    for (step in workflow.steps) {
        val fromNode = nodeById[step.id] ?: continue
        val forwardOutcomes = step.outcomes.filter { !workflow.isBack(step.id, it) }
        val backOutcomes = step.outcomes.filter { workflow.isBack(step.id, it) }
        val belowGap = gapAfterRow(fromNode.row)

        forwardOutcomes.forEachIndexed { idx, outcome ->
            val taken = arrowMap["${step.id}\u0000${outcome.name}"]?.taken ?: 0
            val exitX = fromNode.x + fromNode.width * (idx + 1f) / (forwardOutcomes.size + 1f)
            val startY = fromNode.y + fromNode.height
            val busY = startY + belowGap / 2f + (idx - (forwardOutcomes.size - 1) / 2f) * 5f

            val outcomeEnd = outcome.end
            if (outcomeEnd != null) {
                val endNode = endByType[outcomeEnd]
                if (endNode != null) {
                    val ty = endNode.cy - endNode.radius
                    val pts = if (abs(exitX - endNode.cx) < 1.5f) {
                        listOf(Offset(exitX, startY), Offset(endNode.cx, ty))
                    } else {
                        listOf(
                            Offset(exitX, startY),
                            Offset(exitX, busY),
                            Offset(endNode.cx, busY),
                            Offset(endNode.cx, ty),
                        )
                    }
                    edges.add(
                        FlowLayoutEdge(
                            points = pts,
                            label = if (forwardOutcomes.size > 1) workflow.outcomeName(step.id, outcome.name, localeKey) else "",
                            labelPos = Offset(endNode.cx, ty - 15f),
                            back = false,
                            taken = taken,
                        ),
                    )
                }
            } else {
                outcome.to.forEach { targetId ->
                    val target = nodeById[targetId] ?: return@forEach
                    val tx = target.x + target.width / 2f
                    val ty = target.y
                    val pts = if (target.row > fromNode.row + 1) {
                        val bypassX = padX - 14f - idx * 6f
                        val beforeY = ty - gapAfterRow(target.row - 1) / 2f
                        listOf(
                            Offset(exitX, startY),
                            Offset(exitX, busY),
                            Offset(bypassX, busY),
                            Offset(bypassX, beforeY),
                            Offset(tx, beforeY),
                            Offset(tx, ty),
                        )
                    } else if (abs(exitX - tx) < 1.5f) {
                        listOf(Offset(exitX, startY), Offset(tx, ty))
                    } else {
                        listOf(
                            Offset(exitX, startY),
                            Offset(exitX, busY),
                            Offset(tx, busY),
                            Offset(tx, ty),
                        )
                    }
                    edges.add(
                        FlowLayoutEdge(
                            points = pts,
                            label = if (forwardOutcomes.size > 1) workflow.outcomeName(step.id, outcome.name, localeKey) else "",
                            labelPos = Offset(tx, ty - 15f),
                            back = false,
                            taken = taken,
                        ),
                    )
                }
            }
        }

        backOutcomes.forEach { outcome ->
            val taken = arrowMap["${step.id}\u0000${outcome.name}"]?.taken ?: 0
            outcome.to.forEach { targetId ->
                val target = nodeById[targetId] ?: return@forEach
                val laneX = rightBaseX + laneStart + backLaneIdx * laneGap
                backLaneIdx++
                val startPt = Offset(fromNode.x + fromNode.width, fromNode.y + fromNode.height - 30f)
                val endPt = Offset(target.x + target.width, target.y + 20f)
                val pts = listOf(
                    startPt,
                    Offset(laneX, startPt.y),
                    Offset(laneX, endPt.y),
                    endPt,
                )
                val limitText = outcome.limit ?: workflow.sendBackLimit
                val shownOutcome = workflow.outcomeName(step.id, outcome.name, localeKey)
                val label = if (taken > 0) "$shownOutcome ($taken/$limitText)" else shownOutcome
                val centerY = (startPt.y + endPt.y) / 2f
                edges.add(
                    FlowLayoutEdge(
                        points = pts,
                        label = label,
                        labelPos = Offset(laneX + 6f, centerY + FLOW_BACK_LABEL_BASELINE_OFFSET),
                        back = true,
                        taken = taken,
                        compactLabel = shownOutcome,
                        limit = limitText,
                    ),
                )
            }
        }
    }

    val onlyBack = edges.indices.singleOrNull { edges[it].back }
    if (onlyBack != null) {
        val edge = edges[onlyBack]
        edges[onlyBack] = edge.copy(
            onLane = true, labelPos = Offset(edge.points[1].x, (edge.points[1].y + edge.points[2].y) / 2f),
        )
    }
    separateBackLabels(edges)

    val right = edges.filter { it.back }.maxOfOrNull { it.labelRect().right } ?: rightBaseX
    return FlowGraphLayout(
        width = right + margin,
        height = when {
            ends.isEmpty() -> rowTops[rowCount] + margin
            returns -> endY + endRadius + margin
            else -> endY + endRadius + 36f
        },
        nodes = nodes, ends = ends, edges = edges,
    )
}
