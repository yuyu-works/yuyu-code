import Foundation
import Testing

/// A computer can answer after the user has left the page that asked. Such a page closes itself by its
/// own route and leaves the page in front alone.
@Suite struct PageCloseGuardTests {
  private static func source(_ relative: String) throws -> String {
    let iosRoot = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    return try String(contentsOf: iosRoot.appendingPathComponent(relative), encoding: .utf8)
  }

  @Test func aProjectPageClosesOnlyItself() throws {
    let page = try Self.source("YuyuCode/Projects/ProjectPage.swift")
    let start = try #require(page.range(of: "private func archive(_ target: Project)"))
    let end = try #require(page.range(of: "private func readStatus()"))
    let requests = page[start.lowerBound..<end.lowerBound]
    #expect(requests.components(separatedBy: "app.closePage(route)").count == 3)
    #expect(!requests.contains("app.goBack()"))
    #expect(page.contains("EditProjectSheet(host: host, project: project) { app.closePage(route) }"))
  }

  @Test func whatAFormMadeOpensOnlyInItsPlace() throws {
    let routine = try Self.source("YuyuCode/Routines/NewRoutinePage.swift")
    #expect(routine.contains("app.finishPage(page) { app.replaceTop(.routine("))
    let subSession = try Self.source("YuyuCode/Session/NewSubSessionPage.swift")
    #expect(subSession.contains("app.finishPage(.newSubSession("))
  }
}
