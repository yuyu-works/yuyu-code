import Foundation
import Testing

struct HomeFoldRevealTests {
  @Test func projectFoldCountsTheWorkflowNoticeAtTapTime() throws {
    let ios = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    func source(_ file: String) throws -> String {
      try String(contentsOf: ios.appendingPathComponent("YuyuCode/Home/\(file).swift"), encoding: .utf8)
    }

    let stacks = try source("HomeStacks")
    #expect(stacks.contains("rows: leading() + visibleCells"))
    let home = try source("HomeView")
    #expect(home.contains("visibleCells: shown.reduce(0) { $0 + $1.homeCellCount }"))
    #expect(home.contains("leading: { WorkflowMovedNotice.rowCount(for: item) }"))
    let notice = try source("WorkflowRecord")
    #expect(notice.contains("moved(in: item, since: since).isEmpty ? 0 : 1"))
  }
}
