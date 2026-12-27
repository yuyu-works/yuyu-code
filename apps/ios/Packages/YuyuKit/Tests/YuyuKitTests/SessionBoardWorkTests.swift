import Foundation
import Testing

@testable import YuyuKit

@Suite struct SessionBoardWorkTests {
  private func child(_ id: String, parent: String = "p", status: String = "running") throws -> SessionSummary {
    try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"\(id)","agentId":"a","projectPath":"/p","scratch":false,"status":"\(status)","attention":"none",
         "permissionCount":0,"createdAt":1,"updatedAt":2,"origin":"subagent","missing":false,"parentId":"\(parent)"}
        """.utf8))
  }

  private let task = BackgroundTask(id: "t", kind: "shell", title: "Build", status: .running, startedAt: 1)

  @Test func currentThreadAndReconnect() throws {
    let a = try child("a")
    let p = try child("p", parent: "other", status: "ready")
    let summaries = ["p": p, "a": a]
    let index = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: []).index
    func work(_ id: String, _ tasks: [BackgroundTask], live: Bool = true) -> SessionBoardWork {
      SessionBoardWork(id: id, summaries: summaries, index: index, tasks: tasks, live: live)
    }
    #expect(work("p", []).runningCount == 1)
    #expect(work("p", [task, task]).runningCount == 2)
    #expect(work("next", []).runningCount == 0)
    #expect(work("next", [task]).runningCount == 1)
    let cached = work("p", [task], live: false)
    #expect(cached.runningCount == 0)
    #expect(cached.lastCount == 2)
    #expect(work("p", [task]).runningCount == 2)
    let updated = ["p": p, "a": try child("a", status: "closed")]
    #expect(SessionBoardWork(id: "p", summaries: updated, index: index, tasks: [], live: true).lastCount == 0)
    for status in [BackgroundTask.Status.completed, .failed, .stopped] {
      var end = task
      end.status = status
      #expect(work("p", [task, end]).runningCount == 1)
      #expect(work("next", [end]).runningCount == 0)
    }
  }

  @Test func traversesOnlyUnarchivedAgents() throws {
    var rows = try [
      child("a", status: "closed"), child("b", parent: "a", status: "starting"),
      child("p", parent: "b"), child("wait", status: "awaiting_permission"), child("ask"),
      child("old"), child("hidden", parent: "old"), child("user"), child("other", parent: "user"),
      child("failed", status: "failed"),
    ]
    rows[4].permissionCount = 1
    rows[5].archivedAt = 1
    rows[7].origin = .user
    let summaries = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
    let index = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: []).index
    let work = SessionBoardWork(id: "p", summaries: summaries, index: index, tasks: [], live: true)
    #expect(work.runningAgents.map(\.id) == ["b"])
  }

  @Test func ignoresIdleServersButKeepsSchedulesAndMonitors() throws {
    let tasks = try JSONDecoder().decode(
      [BackgroundTask].self,
      from: Data(
        """
        [{"id":"d","kind":"shell","daemon":true,"title":"","status":"running","startedAt":1},
         {"id":"m","kind":"monitor","daemon":true,"title":"","status":"running","startedAt":1},
         {"id":"s","kind":"shell","schedule":{"mode":"timer"},"title":"","status":"running","startedAt":1}]
        """.utf8))
    let work = SessionBoardWork(
      id: "p", summaries: [:], index: HomeTreeIndex(), tasks: tasks + [task], live: true, hasSwarm: true)
    #expect(Set(work.runningTasks.map(\.id)) == ["m", "s"])
    #expect(
      SessionBoardWork(id: "p", summaries: [:], index: HomeTreeIndex(), tasks: tasks, live: true).runningCount == 2)
  }
}
