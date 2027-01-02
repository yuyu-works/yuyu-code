import Foundation
import Testing

struct HomeFoldRevealTests {
  @Test func projectFoldCountsTheWorkflowNoticeAtTapTime() throws {
    let ios = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    func source(_ file: String) throws -> String {
      try String(contentsOf: ios.appendingPathComponent("YuyuCode/Home/\(file).swift"), encoding: .utf8)
    }

    let tail = try source("HomeMoreTail")
    #expect(tail.contains("rows: leading() + visibleCells"))
    let home = try source("HomeView")
    #expect(home.contains("visibleCells: shown.reduce(0) { $0 + $1.homeCellCount }"))
    #expect(home.contains("leading: { WorkflowMovedNotice.rowCount(for: item) }"))
    let notice = try source("WorkflowRecord")
    #expect(notice.contains("moved(in: item, since: since).isEmpty ? 0 : 1"))
  }

  @Test func dropCatcherNoDirectBotsObservationAndStableMoveAccessibility() throws {
    let ios = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    func source(_ rel: String) throws -> String {
      try String(contentsOf: ios.appendingPathComponent("YuyuCode/\(rel).swift"), encoding: .utf8)
    }

    let drag = try source("Common/DragReorder")
    #expect(drag.contains("ListDropCatcher.ensureInstalled(on: list)"))
    #expect(drag.contains("UIDropProposal(operation: .move)"))
    #expect(drag.contains("layoutAttributesForItem(at:"))
    #expect(!drag.contains("DragAnchorRegistry"))

    let home = try source("Home/HomeView")
    #expect(!home.contains("host.bots"))
    #expect(!home.contains("liveBotIdsByHost"))

    let state = try source("Home/HomeDragState")
    #expect(state.contains("content.accessibilityActions {"))

    let content = try source("Home/HomeContent")
    #expect(content.contains("project.workflowMovedNoticeRows = WorkflowMovedNotice.rowCount(for: project)"))
    #expect(home.contains("item.workflowMovedNoticeRows"))

    let botChats = try source("Home/HomeBotChats")
    #expect(botChats.contains("visibleCells: shown.count * 2"))
    #expect(botChats.contains(".homeCardInsets(bottom: 0)"))
    let listRows = try source("Home/HomeListRows")
    #expect(!listRows.contains(".homeCardInsets(bottom: open || joinedBelow ? 0 : 8)"))
  }
}
