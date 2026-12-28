import CoreGraphics

/// Where the flowchart draws a workflow on a phone: the steps top to bottom in a column at the
/// left, steps that run side by side in one row, arrows back on lanes at the right with their words
/// beside them, and an outcome that ends the task early as a short stub out of its step's side.
/// Laid out from the workflow's own order.
public struct TaskFlowLayout: Sendable {
  /// The sizes that differ between charts; as they stand, those of one that fills its page.
  public struct Metrics: Sendable {
    /// A step alone in its row, one of several side by side, and an end beside another.
    public var wide: CGFloat = 232
    public var narrow: CGFloat = 180
    public var endWidth: CGFloat = 232
    /// Between rows one arrow joins, between the last one and the end, and where arrows branch or
    /// meet.
    public var rowGap: CGFloat = 22
    public var endGap: CGFloat = 22
    public var busGap: CGFloat = 44
    /// An end's height, and the room under it for its word.
    public var endSize: CGFloat = 28
    public var endFoot: CGFloat = 20
    /// From the rows to the first lane.
    public var laneStart: CGFloat = 18
    /// How far above its step's bottom an arrow back leaves, and under the other's top it arrives.
    public var backOut: CGFloat = 32
    public var backIn: CGFloat = 32
    /// How wide the words of an arrow back are that has its side to itself, which then stand on its
    /// lane; nil keeps them beside it, as those of several are.
    public var laneLabel: CGFloat?
    /// Beside a step an outcome ends the task from: the stub, the circle and the words.
    public var outRoom: CGFloat = stub + TaskFlowLayout.endSize + 90
    /// The rows' left edge and top, and the room at the right and under the chart.
    public var left: CGFloat = 28
    public var top: CGFloat = 10
    public var pad: CGFloat = 12

    public init() {}
  }

  public static let endSize: CGFloat = 28
  private static let colGap: CGFloat = 16
  /// Between lanes.
  private static let laneGap: CGFloat = 14
  /// Beside the outermost lane: its two short lines of words.
  private static let labelRoom: CGFloat = backLabelGap + backLabelWidth
  /// Between arrows back that leave or enter one side of a step.
  private static let slot: CGFloat = 14
  /// An early end's stub out of a step's side, before its circle.
  public static let stub: CGFloat = 30
  /// Bounds of a back-arrow label placed beside its lane.
  public static let backLabelWidth: CGFloat = 140
  public static let backLabelGap: CGFloat = 7
  public static let backLabelSpacing: CGFloat = 4

  public static func backLabelHeight(lines: Int) -> CGFloat {
    lines <= 1 ? 22 : 40
  }

  public struct Node: Sendable {
    public let id: String
    public let x: CGFloat
    public let y: CGFloat
    public let width: CGFloat
    public let height: CGFloat
    public let row: Int

    public var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
  }

  /// An outcome that ends the task from a step above the last row: a dashed stub out of the step's
  /// right side to a small end circle, its outcome's name over the stub.
  public struct Out: Identifiable, Sendable {
    public let from: String
    public let outcomes: [String]
    public let end: TaskEnd
    /// Where the stub leaves the step, and the circle's center.
    public let start: CGPoint
    public let center: CGPoint
    public var id: String { "\(from)/out/\(end.rawValue)" }
  }

  /// Where the task ends, by its center.
  public struct End: Sendable {
    public let end: TaskEnd
    public let x: CGFloat
    public let y: CGFloat
  }

  public struct Edge: Identifiable, Sendable {
    public let id: String
    public let from: String
    /// The outcomes it stands for; empty for a review the person sends back.
    public let outcomes: [String]
    /// A step's id, or `end:done` / `end:dropped`.
    public let to: String
    public let back: Bool
    public let points: [CGPoint]
    /// Where its label sits: under the step or by where it arrives; for an arrow back, along its
    /// lane, the words starting just past it.
    public var label: CGPoint
    /// An arrow back's lane is at the right of the rows, so its words follow it to the right.
    public let rightLane: Bool
    /// Several arrows end at this step, which a dot marks where they meet.
    public var join: Bool
    /// How many lines a back-arrow label uses: 2 normally (outcome + limit), 1 when shortened.
    public var labelLines: Int
    /// Whether this back-arrow label was shortened to fit alongside neighboring labels.
    public var labelCompact: Bool
    /// How wide the words are that stand on the arrow's own lane; nil when they are beside it.
    public var laneLabel: CGFloat?

    /// Bounding box occupied by this edge's label in layout coordinates.
    public var labelRect: CGRect {
      if let laneLabel {
        let height = TaskFlowLayout.backLabelHeight(lines: labelLines)
        return CGRect(x: label.x - laneLabel / 2, y: label.y - height / 2, width: laneLabel, height: height)
      }
      guard back else {
        return CGRect(
          x: label.x - TaskFlowLayout.backLabelWidth / 2,
          y: label.y - 8.5,
          width: TaskFlowLayout.backLabelWidth,
          height: 17)
      }
      let height = TaskFlowLayout.backLabelHeight(lines: labelLines)
      let x =
        rightLane
        ? label.x + TaskFlowLayout.backLabelGap
        : label.x - TaskFlowLayout.backLabelGap - TaskFlowLayout.backLabelWidth
      return CGRect(x: x, y: label.y - height / 2, width: TaskFlowLayout.backLabelWidth, height: height)
    }
  }

  public var width: CGFloat
  public var height: CGFloat
  public var nodes: [Node]
  public var ends: [End]
  public var edges: [Edge]
  public var outs: [Out]

  public static func endKey(_ end: TaskEnd) -> String { "end:\(end.rawValue)" }

  /// The row of each step: one below the lowest step an arrow forward comes from.
  public static func rows(_ workflow: Workflow) -> [String: Int] {
    var rows: [String: Int] = [:]
    for (index, step) in workflow.steps.enumerated() {
      let from = workflow.steps.prefix(index).filter { other in
        other.outcomes.contains { !workflow.isBack(from: other.id, $0) && $0.to.contains(step.id) }
      }
      let previous = index == 0 ? -1 : rows[workflow.steps[index - 1].id] ?? 0
      rows[step.id] = from.isEmpty ? previous + 1 : (from.compactMap { rows[$0.id] }.max() ?? 0) + 1
    }
    return rows
  }

  private struct BackLabelSpan {
    let edgeIndex: Int
    let minY: CGFloat
    let maxY: CGFloat
    let idealY: CGFloat
    let xMin: CGFloat
    let xMax: CGFloat
    let defaultLines: Int
  }

  private struct YInterval {
    var lo: CGFloat
    var hi: CGFloat
  }

  private static func findNonOverlappingCenter(
    minY: CGFloat,
    maxY: CGFloat,
    idealY: CGFloat,
    height: CGFloat,
    xMin: CGFloat,
    xMax: CGFloat,
    placed: [CGRect],
    spacing: CGFloat
  ) -> CGFloat? {
    let halfH = height / 2
    let lo = minY + halfH
    let hi = maxY - halfH

    var forbidden: [YInterval] = []
    for rect in placed where xMin < rect.maxX && xMax > rect.minX {
      forbidden.append(YInterval(lo: rect.minY - spacing - halfH, hi: rect.maxY + spacing + halfH))
    }
    forbidden.sort { $0.lo < $1.lo }

    var merged: [YInterval] = []
    for interval in forbidden {
      if let last = merged.last, interval.lo < last.hi {
        if interval.hi > last.hi { merged[merged.count - 1].hi = interval.hi }
      } else {
        merged.append(interval)
      }
    }

    if lo > hi {
      for interval in merged where interval.lo < idealY && idealY < interval.hi { return nil }
      return idealY
    }

    let clamped = min(max(idealY, lo), hi)
    for interval in merged where interval.lo < clamped && clamped < interval.hi {
      if interval.hi <= hi { return interval.hi }
      if interval.lo >= lo { return interval.lo }
      return nil
    }
    return clamped
  }

  private static func overlapAmountY(
    centerY: CGFloat,
    height: CGFloat,
    xMin: CGFloat,
    xMax: CGFloat,
    placed: [CGRect]
  ) -> CGFloat {
    let top = centerY - height / 2
    let bottom = centerY + height / 2
    var total: CGFloat = 0
    for rect in placed where xMin < rect.maxX && xMax > rect.minX {
      let overlap = min(bottom, rect.maxY) - max(top, rect.minY)
      if overlap > 0 { total += overlap }
    }
    return total
  }

  private static func separateBackLabels(_ edges: inout [Edge], spans: [BackLabelSpan]) {
    guard spans.count > 1 else { return }
    let order = spans.sorted { lhs, rhs in
      let dl = lhs.maxY - lhs.minY
      let dr = rhs.maxY - rhs.minY
      if dl != dr { return dl < dr }
      return lhs.edgeIndex < rhs.edgeIndex
    }

    func runPass(forceSingleLine: Bool) -> (
      placements: [(index: Int, y: CGFloat, lines: Int, compact: Bool)], clear: Bool
    ) {
      var placed: [CGRect] = []
      var placements: [(index: Int, y: CGFloat, lines: Int, compact: Bool)] = []
      var clear = true

      for sp in order {
        var lines = forceSingleLine ? 1 : sp.defaultLines
        var compact = forceSingleLine && sp.defaultLines > 1
        var height = backLabelHeight(lines: lines)
        var chosen = findNonOverlappingCenter(
          minY: sp.minY, maxY: sp.maxY, idealY: sp.idealY, height: height,
          xMin: sp.xMin, xMax: sp.xMax, placed: placed, spacing: backLabelSpacing)
        if chosen == nil, lines > 1 {
          lines = 1
          compact = true
          height = backLabelHeight(lines: 1)
          chosen = findNonOverlappingCenter(
            minY: sp.minY, maxY: sp.maxY, idealY: sp.idealY, height: height,
            xMin: sp.xMin, xMax: sp.xMax, placed: placed, spacing: backLabelSpacing)
        }
        let y: CGFloat
        if let chosen {
          y = chosen
        } else {
          clear = false
          lines = 1
          compact = true
          height = backLabelHeight(lines: 1)
          let halfH = height / 2
          let lo = sp.minY + halfH
          let hi = sp.maxY - halfH
          if lo <= hi {
            let candidates = [min(max(sp.idealY, lo), hi), lo, hi]
            var bestY = candidates[0]
            var bestOverlap = overlapAmountY(
              centerY: bestY, height: height, xMin: sp.xMin, xMax: sp.xMax, placed: placed)
            for candidate in candidates.dropFirst() {
              let overlap = overlapAmountY(
                centerY: candidate, height: height, xMin: sp.xMin, xMax: sp.xMax, placed: placed)
              if overlap < bestOverlap {
                bestOverlap = overlap
                bestY = candidate
              }
            }
            y = bestY
          } else {
            y = sp.idealY
          }
        }
        placements.append((sp.edgeIndex, y, lines, compact))
        placed.append(CGRect(x: sp.xMin, y: y - height / 2, width: sp.xMax - sp.xMin, height: height))
      }
      return (placements, clear)
    }

    let first = runPass(forceSingleLine: false)
    let chosen: [(index: Int, y: CGFloat, lines: Int, compact: Bool)]
    if first.clear {
      chosen = first.placements
    } else {
      let condensed = runPass(forceSingleLine: true)
      chosen = condensed.clear ? condensed.placements : first.placements
    }
    for item in chosen {
      edges[item.index].label.y = item.y
      edges[item.index].labelLines = item.lines
      edges[item.index].labelCompact = item.compact
    }
  }

  // A port of the desktop's layout, kept in its shape so the two read alike.
  // swift-format-ignore: FunctionBodyLength
  public static func of(
    _ workflow: Workflow, metrics: Metrics = Metrics(), height: (String) -> CGFloat
  ) -> TaskFlowLayout {
    let rows = rows(workflow)
    let rowCount = (rows.values.max() ?? 0) + 1
    var byRow = Array(repeating: [String](), count: rowCount)
    for step in workflow.steps { byRow[rows[step.id] ?? 0].append(step.id) }
    // An end reached from above the last row is a stub at its step's side; the circles at the
    // bottom are for the rest.
    func early(_ stepId: String, _ outcome: WorkflowOutcome) -> Bool {
      outcome.end != nil && (rows[stepId] ?? 0) < rowCount - 1
    }
    let ends: [TaskEnd] = [.done, .dropped].filter { end in
      workflow.steps.contains { step in step.outcomes.contains { $0.end == end && !early(step.id, $0) } }
    }
    func ways(_ step: WorkflowStep) -> Int {
      Set(
        step.outcomes.filter { !workflow.isBack(from: step.id, $0) && !early(step.id, $0) }.map {
          $0.end.map { [endKey($0)] } ?? $0.to
        }
      ).count
    }
    func nodeWidth(_ count: Int) -> CGFloat { count > 1 ? metrics.narrow : metrics.wide }
    func rowWidth(_ count: Int, _ width: CGFloat) -> CGFloat {
      CGFloat(count) * width + CGFloat(max(0, count - 1)) * colGap
    }
    let rowsWidth = max(
      byRow.map { rowWidth($0.count, nodeWidth($0.count)) }.max() ?? metrics.wide,
      rowWidth(ends.count, metrics.endWidth))
    let rowHeights = byRow.map { ids in ids.map(height).max() ?? 64 }
    /// Under a row: a short gap where one arrow goes straight down, room for a bus where they
    /// branch or meet.
    func gap(_ row: Int) -> CGFloat {
      let here = byRow[row]
      let next = row + 1 < rowCount ? byRow[row + 1].count : max(1, ends.count)
      let straight =
        here.count == 1 && next == 1
        && workflow.steps.first { $0.id == here[0] }.map { ways($0) <= 1 } ?? true
      return straight ? (row + 1 < rowCount ? metrics.rowGap : metrics.endGap) : metrics.busGap
    }

    // Arrows back, the shortest nearest the rows, each on its own lane at its side.
    struct Back {
      let from: String
      let outcome: String
      let to: String
    }
    let backs = workflow.steps.flatMap { step in
      step.outcomes.filter { workflow.isBack(from: step.id, $0) }.flatMap { outcome in
        outcome.to.map { Back(from: step.id, outcome: outcome.name, to: $0) }
      }
    }
    func row(of id: String) -> [String] { byRow[rows[id] ?? 0] }
    func leftmost(_ id: String) -> Bool { row(of: id).count > 1 && row(of: id).first == id }
    func rightmost(_ id: String) -> Bool { row(of: id).last == id }
    func span(_ back: Back) -> Int { (rows[back.from] ?? 0) - (rows[back.to] ?? 0) }
    var left: [Back] = []
    var right: [Back] = []
    for back in backs.sorted(by: { span($0) < span($1) }) {
      if leftmost(back.to) { left.append(back) } else { right.append(back) }
    }
    /// The width of the words on a lane that has its side to itself and is long enough for them.
    func onLane(_ lanes: [Back]) -> CGFloat? { lanes.count == 1 && span(lanes[0]) > 0 ? metrics.laneLabel : nil }
    func room(_ lanes: [Back]) -> CGFloat {
      if lanes.isEmpty { return 0 }
      return metrics.laneStart + (onLane(lanes).map { $0 / 2 } ?? CGFloat(lanes.count - 1) * laneGap + labelRoom)
    }
    let originX = max(metrics.left, metrics.pad + room(left))
    var rowTops: [CGFloat] = [metrics.top]
    for row in 0..<rowCount { rowTops.append(rowTops[row] + rowHeights[row] + gap(row)) }
    func rowY(_ row: Int) -> CGFloat { rowTops[row] }
    func centred(_ count: Int, _ index: Int, _ width: CGFloat) -> CGFloat {
      originX + (rowsWidth - rowWidth(count, width)) / 2 + CGFloat(index) * (width + colGap)
    }
    let nodes = byRow.enumerated().flatMap { row, ids in
      ids.enumerated().map { index, id in
        let width = nodeWidth(ids.count)
        return Node(
          id: id, x: centred(ids.count, index, width), y: rowY(row), width: width, height: rowHeights[row], row: row)
      }
    }
    let endTop = rowY(rowCount)
    let endBoxes = ends.enumerated().map { index, end in
      End(
        end: end, x: centred(ends.count, index, metrics.endWidth) + metrics.endWidth / 2,
        y: endTop + metrics.endSize / 2)
    }
    let box = Dictionary(nodes.map { ($0.id, $0) }) { first, _ in first }
    let rightEdge = originX + rowsWidth
    func laneX(_ onRight: Bool, _ index: Int) -> CGFloat {
      let away = metrics.laneStart + CGFloat(index) * laneGap
      return onRight ? rightEdge + away : originX - away
    }

    var edges: [Edge] = []
    var outs: [Out] = []
    var incoming: [String: Int] = [:]
    // Forward arrows: the outcomes of a step that lead to the same steps share one arrow, and each
    // arrow leaves the step's bottom at its own point.
    for step in workflow.steps {
      guard let from = box[step.id] else { continue }
      struct Way {
        let key: String
        var names: [String]
        let targets: [String]
        let end: TaskEnd?
      }
      var ways: [Way] = []
      var stubs: [TaskEnd: [String]] = [:]
      for outcome in step.outcomes where !workflow.isBack(from: step.id, outcome) {
        if let end = outcome.end, (rows[step.id] ?? 0) < rowCount - 1 {
          stubs[end, default: []].append(outcome.name)
          continue
        }
        let targets = outcome.end.map { [endKey($0)] } ?? outcome.to
        let key = targets.joined(separator: "|")
        if let index = ways.firstIndex(where: { $0.key == key }) {
          ways[index].names.append(outcome.name)
        } else {
          ways.append(Way(key: key, names: [outcome.name], targets: targets, end: outcome.end))
        }
      }
      for (index, end) in [TaskEnd.done, .dropped].filter({ stubs[$0] != nil }).enumerated() {
        let y = from.y + from.height / 2 + CGFloat(index) * (endSize + 24)
        let start = CGPoint(x: from.x + from.width, y: y)
        outs.append(
          Out(
            from: step.id, outcomes: stubs[end] ?? [], end: end, start: start,
            center: CGPoint(x: start.x + stub + endSize / 2, y: y)))
      }
      let bottom = from.y + from.height
      let below = gap(from.row)
      for (j, way) in ways.enumerated() {
        let exitX = from.x + from.width * CGFloat(j + 1) / CGFloat(ways.count + 1)
        let bus = bottom + below / 2 + (CGFloat(j) - CGFloat(ways.count - 1) / 2) * 6
        for to in way.targets {
          let endBox = way.end.flatMap { end in endBoxes.first { $0.end == end } }
          let target = box[to]
          guard endBox != nil || target != nil else { continue }
          let tx = endBox?.x ?? (target.map { $0.x + $0.width / 2 } ?? 0)
          let ty = endBox.map { $0.y - metrics.endSize / 2 } ?? target?.y ?? 0
          let targetRow = endBox != nil ? rowCount : target?.row ?? 0
          let points: [CGPoint]
          if targetRow > from.row + 1 {
            // Down the side, clear of the rows it passes.
            let lane = originX - 12 - CGFloat(j) * 5
            let before = ty - gap(targetRow - 1) / 2
            points = [
              CGPoint(x: exitX, y: bottom), CGPoint(x: exitX, y: bus), CGPoint(x: lane, y: bus),
              CGPoint(x: lane, y: before), CGPoint(x: tx, y: before), CGPoint(x: tx, y: ty),
            ]
          } else if abs(exitX - tx) < 0.5 {
            points = [CGPoint(x: exitX, y: bottom), CGPoint(x: tx, y: ty)]
          } else {
            points = [
              CGPoint(x: exitX, y: bottom), CGPoint(x: exitX, y: bus), CGPoint(x: tx, y: bus), CGPoint(x: tx, y: ty),
            ]
          }
          incoming[to, default: 0] += 1
          edges.append(
            Edge(
              id: "\(step.id)/\(way.key)/\(to)", from: step.id, outcomes: way.names, to: to, back: false,
              points: points,
              label: ways.count > 1 ? CGPoint(x: tx, y: ty - 12) : CGPoint(x: exitX, y: bottom + 12),
              rightLane: false, join: false, labelLines: 1, labelCompact: false))
        }
      }
    }
    for index in edges.indices { edges[index].join = (incoming[edges[index].to] ?? 0) > 1 }

    // Arrows back: out of the step's side, along its lane, into the target's side, each leaving and
    // entering at a height of its own; the words stand beside the lane between the two.
    for (onRight, lane) in [(false, left), (true, right)] {
      var exits: [String: Int] = [:]
      var entries: [String: Int] = [:]
      var spans: [BackLabelSpan] = []
      for (index, back) in lane.enumerated() {
        guard let from = box[back.from], let to = box[back.to] else { continue }
        let x = laneX(onRight, index)
        let dir: CGFloat = onRight ? 1 : -1
        func open(_ id: String) -> Bool { onRight ? rightmost(id) : leftmost(id) || row(of: id).count == 1 }
        func sideX(_ node: Node) -> CGFloat { onRight ? node.x + node.width : node.x }
        let exit = CGFloat(exits[back.from, default: 0])
        let entry = CGFloat(entries[back.to, default: 0])
        exits[back.from, default: 0] += 1
        entries[back.to, default: 0] += 1
        let outY = from.y + from.height - metrics.backOut - exit * slot
        let inY = to.y + metrics.backIn + entry * slot
        let out: [CGPoint] =
          open(back.from)
          ? [CGPoint(x: sideX(from), y: outY), CGPoint(x: x, y: outY)]
          : [
            CGPoint(x: sideX(from) - dir * (24 + exit * 12), y: from.y + from.height),
            CGPoint(x: sideX(from) - dir * (24 + exit * 12), y: from.y + from.height + 12 + exit * 6),
            CGPoint(x: x, y: from.y + from.height + 12 + exit * 6),
          ]
        let into: [CGPoint] =
          open(back.to)
          ? [CGPoint(x: x, y: inY), CGPoint(x: sideX(to), y: inY)]
          : [
            CGPoint(x: x, y: to.y - 12 - entry * 6),
            CGPoint(x: sideX(to) - dir * (24 + entry * 12), y: to.y - 12 - entry * 6),
            CGPoint(x: sideX(to) - dir * (24 + entry * 12), y: to.y),
          ]
        let low = out.last?.y ?? outY
        let high = into.first?.y ?? inY
        let defaultLines = back.outcome.isEmpty ? 1 : 2
        let edgeIndex = edges.count
        edges.append(
          Edge(
            id: "\(back.from)/\(back.outcome)/\(back.to)/back", from: back.from,
            outcomes: back.outcome.isEmpty ? [] : [back.outcome], to: back.to, back: true, points: out + into,
            label: CGPoint(x: x, y: (low + high) / 2), rightLane: onRight, join: false,
            labelLines: defaultLines, labelCompact: false, laneLabel: onLane(lane)))
        let xMin = onRight ? x + backLabelGap : x - backLabelGap - backLabelWidth
        spans.append(
          BackLabelSpan(
            edgeIndex: edgeIndex,
            minY: min(high, low),
            maxY: max(high, low),
            idealY: (low + high) / 2,
            xMin: xMin,
            xMax: xMin + backLabelWidth,
            defaultLines: defaultLines))
      }
      separateBackLabels(&edges, spans: spans)
    }

    let height =
      ends.isEmpty ? rowY(rowCount) - gap(rowCount - 1) : endTop + metrics.endSize + metrics.endFoot
    let outRoom = outs.isEmpty ? 0 : metrics.outRoom
    let rightLabelExtent =
      edges.filter { $0.back && $0.rightLane }.map { $0.labelRect.maxX }.max() ?? rightEdge
    return TaskFlowLayout(
      width: max(rightEdge + max(room(right), outRoom), rightLabelExtent) + metrics.pad,
      height: height + metrics.pad, nodes: nodes, ends: endBoxes, edges: edges, outs: outs)
  }
}
