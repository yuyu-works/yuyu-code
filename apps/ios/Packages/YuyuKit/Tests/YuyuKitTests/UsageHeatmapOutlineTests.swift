import Testing
import YuyuKit

@Suite struct UsageHeatmapOutlineTests {
  private let dayMs = 86_400_000.0

  private func makeDays(_ count: Int, from start: Double = 0) -> [Double] {
    (0..<count).map { start + Double($0) * dayMs }
  }

  @Test func omitsOutlineForWholeGridTodayOnlyAndNoOverlap() {
    let days = makeDays(35)
    let today = days[34]
    #expect(UsageHeatmapOutline.rings(days: days, lead: 0, inside: nil, today: today).isEmpty)
    #expect(UsageHeatmapOutline.rings(days: days, lead: 0, inside: days[0]...today, today: today).isEmpty)
    #expect(UsageHeatmapOutline.rings(days: days, lead: 0, inside: today...today, today: today).isEmpty)
    #expect(
      UsageHeatmapOutline.rings(days: days, lead: 0, inside: (-10 * dayMs)...(-dayMs), today: today).isEmpty)
  }

  @Test func outlinesThirtyDaySpanAsOneOuterLoop() {
    // 53 weeks ending mid-week (day 367 -> col 52, row 3).
    let days = makeDays(368)
    let today = days[367]
    let from = days[338]  // 30 days: col 48 row 2 through col 52 row 3
    let loops = UsageHeatmapOutline.rings(days: days, lead: 0, inside: from...today, today: today)
    #expect(loops.count == 1)
    #expect(
      loops[0] == [
        UsageHeatmapOutline.Point(col: 48, row: 2),
        UsageHeatmapOutline.Point(col: 49, row: 2),
        UsageHeatmapOutline.Point(col: 49, row: 0),
        UsageHeatmapOutline.Point(col: 53, row: 0),
        UsageHeatmapOutline.Point(col: 53, row: 4),
        UsageHeatmapOutline.Point(col: 52, row: 4),
        UsageHeatmapOutline.Point(col: 52, row: 7),
        UsageHeatmapOutline.Point(col: 48, row: 7),
      ])
  }

  @Test func splitsSevenDayPinchAcrossWeeksIntoTwoLoops() {
    // Col 0 row 3..6 and col 1 row 0..2 meet only diagonally at (1, 3).
    let days = makeDays(10)
    let loops = UsageHeatmapOutline.rings(days: days, lead: 0, inside: days[3]...days[9], today: days[9])
    #expect(loops.count == 2)
    #expect(
      loops[0] == [
        UsageHeatmapOutline.Point(col: 0, row: 3),
        UsageHeatmapOutline.Point(col: 1, row: 3),
        UsageHeatmapOutline.Point(col: 1, row: 7),
        UsageHeatmapOutline.Point(col: 0, row: 7),
      ])
    #expect(
      loops[1] == [
        UsageHeatmapOutline.Point(col: 1, row: 0),
        UsageHeatmapOutline.Point(col: 2, row: 0),
        UsageHeatmapOutline.Point(col: 2, row: 3),
        UsageHeatmapOutline.Point(col: 1, row: 3),
      ])
  }

  @Test func outlinesSinglePastDayWithLeadOffset() {
    let days = makeDays(14)
    let yesterday = days[12]
    let loops = UsageHeatmapOutline.rings(days: days, lead: 2, inside: yesterday...yesterday, today: days[13])
    // place = 2 + 12 = 14 -> col 2, row 0
    #expect(
      loops == [
        [
          UsageHeatmapOutline.Point(col: 2, row: 0),
          UsageHeatmapOutline.Point(col: 3, row: 0),
          UsageHeatmapOutline.Point(col: 3, row: 1),
          UsageHeatmapOutline.Point(col: 2, row: 1),
        ]
      ])
  }
}
