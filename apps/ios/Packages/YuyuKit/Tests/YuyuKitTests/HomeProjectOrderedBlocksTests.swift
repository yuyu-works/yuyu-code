import Foundation
import Testing

@testable import YuyuKit

@Suite("HomeProjectOrderedBlocks")
struct HomeProjectOrderedBlocksTests {
  private func makeSessionNode(
    id: String,
    title: String,
    createdAt: Double,
    updatedAt: Double,
    pinnedAt: Double? = nil,
    origin: String = "user",
    botId: String? = nil,
    projectPath: String = "/tmp/app"
  ) throws -> HomeTreeNode {
    let json: JSONValue = [
      "id": .string(id),
      "agentId": "claude-code",
      "projectPath": .string(projectPath),
      "scratch": false,
      "title": .string(title),
      "status": "ready",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": .double(createdAt),
      "updatedAt": .double(updatedAt),
      "parentId": nil,
      "origin": .string(origin),
      "description": nil,
      "missing": false,
      "branch": nil,
      "pr": nil,
      "model": nil,
      "pinnedAt": pinnedAt.map(JSONValue.double) ?? nil,
      "archivedAt": nil,
      "bot": botId.map { ["botId": .string($0), "role": "work"] } ?? nil,
    ]
    let summary: SessionSummary = try json.decode()
    return HomeTreeNode(kind: .session(summary), children: [])
  }

  private func makeTaskNode(
    id: String,
    title: String,
    createdAt: Double,
    updatedAt: Double,
    originSessionId: String? = nil,
    pinnedAt: Double? = nil,
    projectPath: String = "/tmp/app"
  ) throws -> HomeTreeNode {
    let json: JSONValue = [
      "id": .string(id),
      "projectPath": .string(projectPath),
      "title": .string(title),
      "workflowId": "wf-1",
      "workflowName": "Review",
      "status": "running",
      "end": nil,
      "steps": [],
      "at": 1,
      "needsYou": false,
      "needKinds": nil,
      "error": false,
      "running": true,
      "branch": nil,
      "worktreePath": nil,
      "agents": ["claude-code"],
      "pinnedAt": pinnedAt.map(JSONValue.double) ?? nil,
      "archivedAt": nil,
      "unread": false,
      "createdAt": .double(createdAt),
      "updatedAt": .double(updatedAt),
      "endedAt": nil,
      "from": originSessionId.map { ["sessionId": .string($0)] } ?? nil,
    ]
    let task: TaskSummary = try json.decode()
    return HomeTreeNode(kind: .task(task), children: [])
  }

  @Test func matchesCalendarGroupedRowsAndBlocksAcrossAllSortModes() throws {
    let now = Date(timeIntervalSince1970: 1_795_362_000)
    let nowMs = now.timeIntervalSince1970 * 1000
    let dayMs = 86_400_000.0

    let nodes: [HomeTreeNode] = [
      try makeSessionNode(id: "p1", title: "Pinned Alpha", createdAt: nowMs - 10 * dayMs, updatedAt: nowMs - 4 * dayMs, pinnedAt: nowMs - 5_000),
      try makeSessionNode(id: "p2", title: "Pinned Beta", createdAt: nowMs - 9 * dayMs, updatedAt: nowMs - 2 * dayMs, pinnedAt: nowMs - 2_000),
      try makeSessionNode(id: "s1", title: "Beta task", createdAt: nowMs - 8 * dayMs, updatedAt: nowMs - 1_000),
      try makeSessionNode(id: "s2", title: "Alpha task", createdAt: nowMs - 1 * dayMs, updatedAt: nowMs - 1.5 * dayMs),
      try makeSessionNode(id: "s3", title: "Gamma task", createdAt: nowMs - 40 * dayMs, updatedAt: nowMs - 3 * dayMs),
      try makeSessionNode(id: "bw1", title: "Bot job 1", createdAt: nowMs - 2 * dayMs, updatedAt: nowMs - 2_000, origin: "bot_work", botId: "bot-1"),
      try makeSessionNode(id: "bw2", title: "Bot job 2", createdAt: nowMs - 5 * dayMs, updatedAt: nowMs - 4_000, origin: "bot_work", botId: "bot-1"),
      try makeTaskNode(id: "t1", title: "Running workflow on s2", createdAt: nowMs - 500, updatedAt: nowMs - 500, originSessionId: "s2"),
      try makeTaskNode(id: "t2", title: "Running workflow on p1", createdAt: nowMs - 600, updatedAt: nowMs - 600, originSessionId: "p1"),
    ]

    let customOrder = ["s3", "bot-work:bot-1:/tmp/app", "s1", "t1"]
    let pinnedOrder = ["p2", "p1"]

    for sort in [SessionSort.activity, .created, .name, .custom, .pin] {
      for pinnedSort in [SessionSort.pin, .activity, .custom] {
        let legacyRows = HomeProjectSessionOrder.groups(
          nodes,
          foldingIn: "/tmp/app",
          sort: sort,
          order: customOrder,
          pinnedSort: pinnedSort,
          pinnedOrder: pinnedOrder,
          untitledSessionTitle: "New session",
          now: now,
          calendar: Calendar(identifier: .gregorian)
        )
        .flatMap(\.rows)
        let legacyBlocks: [[HomeTreeRow]] =
          sort == .custom
          ? legacyRows.map { [$0] }
          : WorkflowPlacement.blocks(legacyRows, id: { $0.id }, task: { $0.nodes.first?.task })

        let fastRows = HomeProjectSessionOrder.orderedRows(
          nodes,
          foldingIn: "/tmp/app",
          sort: sort,
          order: customOrder,
          pinnedSort: pinnedSort,
          pinnedOrder: pinnedOrder,
          untitledSessionTitle: "New session"
        )
        let fastBlocks = HomeProjectSessionOrder.orderedBlocks(
          nodes,
          foldingIn: "/tmp/app",
          sort: sort,
          order: customOrder,
          pinnedSort: pinnedSort,
          pinnedOrder: pinnedOrder,
          untitledSessionTitle: "New session"
        )

        #expect(fastRows == legacyRows, "Row order mismatch for sort=\(sort), pinnedSort=\(pinnedSort)")
        #expect(fastBlocks == legacyBlocks, "Block placement mismatch for sort=\(sort), pinnedSort=\(pinnedSort)")
      }
    }
  }

  @Test func preservesExactOrderFor350SessionsWithoutCalendarBucketing() throws {
    let now = Date(timeIntervalSince1970: 1_795_362_000)
    let nowMs = now.timeIntervalSince1970 * 1000
    let nodes = try (0..<350).map { index in
      try makeSessionNode(
        id: "s-\(index)",
        title: "Session \(index)",
        createdAt: nowMs - Double(index) * 3_600_000,
        updatedAt: nowMs - Double((index * 37) % 350) * 1_800_000
      )
    }

    let legacyRows = HomeProjectSessionOrder.groups(
      nodes,
      foldingIn: "/tmp/app",
      sort: .activity,
      order: nil,
      pinnedSort: .pin,
      pinnedOrder: nil,
      now: now,
      calendar: Calendar(identifier: .gregorian)
    )
    .flatMap(\.rows)
    let fastBlocks = HomeProjectSessionOrder.orderedBlocks(
      nodes,
      foldingIn: "/tmp/app",
      sort: .activity,
      order: nil,
      pinnedSort: .pin,
      pinnedOrder: nil
    )

    #expect(fastBlocks.flatMap(\.self) == legacyRows)
    #expect(fastBlocks.count == 350)
  }
}
