import Foundation

/// Traces the outer boundary rings of a selected day range on the 7-row activity heatmap grid.
public enum UsageHeatmapOutline {
  public struct Point: Hashable, Sendable {
    public let col: Int
    public let row: Int

    public init(col: Int, row: Int) {
      self.col = col
      self.row = row
    }
  }

  /// Returns simplified closed corner loops in grid coordinates (one unit per cell + gap), or
  /// empty when the range covers the whole grid, has no overlap, or is only today.
  public static func rings(
    days: [Double],
    lead: Int,
    inside: ClosedRange<Double>?,
    today: Double
  ) -> [[Point]] {
    guard let inside, !days.isEmpty else { return [] }
    var cells = Set<Point>()
    var singleDay: Double?
    var inCount = 0
    for (index, day) in days.enumerated() where inside.contains(day) {
      let place = lead + index
      cells.insert(Point(col: place / 7, row: place % 7))
      inCount += 1
      singleDay = inCount == 1 ? day : nil
    }
    guard inCount > 0, inCount < days.count else { return [] }
    if inCount == 1, singleDay == today { return [] }

    struct Edge: Hashable {
      let from: Point
      let to: Point
    }

    var outgoing: [Point: [Edge]] = [:]
    for cell in cells.sorted(by: { $0.col == $1.col ? $0.row < $1.row : $0.col < $1.col }) {
      let (c, r) = (cell.col, cell.row)
      if !cells.contains(Point(col: c, row: r - 1)) {
        let from = Point(col: c, row: r)
        outgoing[from, default: []].append(Edge(from: from, to: Point(col: c + 1, row: r)))
      }
      if !cells.contains(Point(col: c + 1, row: r)) {
        let from = Point(col: c + 1, row: r)
        outgoing[from, default: []].append(Edge(from: from, to: Point(col: c + 1, row: r + 1)))
      }
      if !cells.contains(Point(col: c, row: r + 1)) {
        let from = Point(col: c + 1, row: r + 1)
        outgoing[from, default: []].append(Edge(from: from, to: Point(col: c, row: r + 1)))
      }
      if !cells.contains(Point(col: c - 1, row: r)) {
        let from = Point(col: c, row: r + 1)
        outgoing[from, default: []].append(Edge(from: from, to: Point(col: c, row: r)))
      }
    }

    var used = Set<Edge>()
    var loops: [[Point]] = []
    let sortedStarts = outgoing.keys.sorted { $0.col == $1.col ? $0.row < $1.row : $0.col < $1.col }
    for start in sortedStarts {
      guard let edges = outgoing[start] else { continue }
      for first in edges where !used.contains(first) {
        var ring: [Point] = [first.from]
        var current = first
        used.insert(current)
        while current.to != first.from {
          ring.append(current.to)
          let candidates = (outgoing[current.to] ?? []).filter { !used.contains($0) }
          guard !candidates.isEmpty else { break }
          let dx = current.to.col - current.from.col
          let dy = current.to.row - current.from.row
          // At a diagonal pinch vertex, turning clockwise (-dy, dx) keeps disjoint blocks separate.
          let next = candidates.first {
            $0.to.col - $0.from.col == -dy && $0.to.row - $0.from.row == dx
          } ?? candidates[0]
          used.insert(next)
          current = next
        }
        let simplified = simplify(ring)
        if simplified.count >= 3 { loops.append(simplified) }
      }
    }
    return loops
  }

  private static func simplify(_ ring: [Point]) -> [Point] {
    guard ring.count >= 3 else { return ring }
    var out: [Point] = []
    let n = ring.count
    for i in 0..<n {
      let prev = ring[(i + n - 1) % n]
      let curr = ring[i]
      let next = ring[(i + 1) % n]
      let sameCol = prev.col == curr.col && curr.col == next.col
      let sameRow = prev.row == curr.row && curr.row == next.row
      if !sameCol && !sameRow { out.append(curr) }
    }
    return out
  }
}
