import Foundation
import Testing

@testable import YuyuKit

struct SessionListDefaultsTests {
  private enum Key: Hashable, Sendable {
    case main, waiting, running, pinned, today, yesterday, thisWeek, dec, nov, all, projectA, projectB
  }

  private func slot(_ key: Key, _ kind: SessionListGroupKind) -> SessionListGroupSlot<Key> {
    SessionListGroupSlot(key: key, kind: kind)
  }

  @Test func initialOpenFollowsTheTableAcrossAllGroupCombinations() {
    // Earlier this week alone -> open earlier this week.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.thisWeek, .closedDate)]) == .thisWeek)
    // Earlier this week + December -> open earlier this week.
    #expect(
      SessionListDefaultExpansion.initialOpen([slot(.thisWeek, .closedDate), slot(.dec, .closedDate)]) == .thisWeek
    )
    // December + November -> open December.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.dec, .closedDate), slot(.nov, .closedDate)]) == .dec)
    // Today + Earlier this week -> nothing extra.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.today, .open), slot(.thisWeek, .closedDate)]) == nil)
    // Yesterday + December -> nothing extra.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.yesterday, .open), slot(.dec, .closedDate)]) == nil)
    // Pinned + Earlier this week -> nothing extra.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.pinned, .open), slot(.thisWeek, .closedDate)]) == nil)
    // Running or Waiting + collapsed -> nothing extra.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.running, .open), slot(.thisWeek, .closedDate)]) == nil)
    #expect(SessionListDefaultExpansion.initialOpen([slot(.waiting, .open), slot(.projectA, .closedProject)]) == nil)
    // Main chat + Earlier this week -> nothing extra.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.main, .open), slot(.thisWeek, .closedDate)]) == nil)
    // Single project -> open that project.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.projectA, .closedProject)]) == .projectA)
    // Two or more projects -> nothing extra.
    #expect(
      SessionListDefaultExpansion.initialOpen([slot(.projectA, .closedProject), slot(.projectB, .closedProject)])
        == nil
    )
    // Today + single project -> nothing extra (Today is already open).
    #expect(SessionListDefaultExpansion.initialOpen([slot(.today, .open), slot(.projectA, .closedProject)]) == nil)
    // Unsorted all -> nothing extra.
    #expect(SessionListDefaultExpansion.initialOpen([slot(.all, .open)]) == nil)
    // Empty -> nil.
    #expect(SessionListDefaultExpansion.initialOpen([SessionListGroupSlot<Key>]()) == nil)
  }

  @Test func decidesOnceOnFirstContentAndNeverOverridesUserOrLiveUpdates() {
    var state = SessionListExpansionState<String, Key>()
    let empty: [SessionListGroupSlot<Key>] = []
    let older = [slot(.thisWeek, .closedDate), slot(.dec, .closedDate)]
    let withRunning = [slot(.running, .open), slot(.thisWeek, .closedDate), slot(.dec, .closedDate)]

    // Empty while loading records the scope but does not mark it as decided.
    #expect(state.visibleExpanded(for: empty, scope: "proj-a", searching: false).isEmpty)
    #expect(state.sync(scope: "proj-a", groups: empty, searching: false) == true)
    #expect(state.sync(scope: "proj-a", groups: empty, searching: false) == false)
    #expect(!state.decided)

    // First non-empty content previews and commits .thisWeek.
    #expect(state.visibleExpanded(for: older, scope: "proj-a", searching: false) == [.thisWeek])
    #expect(state.sync(scope: "proj-a", groups: older, searching: false) == true)
    #expect(state.decided)
    #expect(state.expanded == [.thisWeek])

    // A new running session arrives later -> does NOT collapse what the user is reading.
    #expect(state.sync(scope: "proj-a", groups: withRunning, searching: false) == false)
    #expect(state.visibleExpanded(for: withRunning, scope: "proj-a", searching: false) == [.thisWeek])

    // User collapses .thisWeek; even when running disappears, it does NOT re-expand automatically.
    state.toggle(.thisWeek, scope: "proj-a", groups: withRunning)
    #expect(state.expanded.isEmpty)
    #expect(state.sync(scope: "proj-a", groups: older, searching: false) == false)
    #expect(state.visibleExpanded(for: older, scope: "proj-a", searching: false).isEmpty)

    // Searching does not alter decided state; clearing search returns to pre-search state.
    state.toggle(.dec, scope: "proj-a", groups: older)
    #expect(state.expanded == [.dec])
    #expect(state.sync(scope: "proj-a", groups: older, searching: true) == false)
    #expect(state.visibleExpanded(for: older, scope: "proj-a", searching: false) == [.dec])

    // Switching scope resets immediately (including frame-1 preview before sync) and decides once for the new scope.
    let projBGroups = [slot(.dec, .closedDate), slot(.nov, .closedDate)]
    #expect(state.visibleExpanded(for: projBGroups, scope: "proj-b", searching: false) == [.dec])
    #expect(state.sync(scope: "proj-b", groups: projBGroups, searching: false) == true)
    #expect(state.scope == "proj-b")
    #expect(state.expanded == [.dec])

    // Opening a scope while searching does not decide until search clears.
    #expect(state.sync(scope: "proj-c", groups: older, searching: true) == true)
    #expect(!state.decided)
    #expect(state.expanded.isEmpty)
    #expect(state.visibleExpanded(for: older, scope: "proj-c", searching: false) == [.thisWeek])
    #expect(state.sync(scope: "proj-c", groups: older, searching: false) == true)
    #expect(state.decided)
    #expect(state.expanded == [.thisWeek])

    // If first content already had Today open, archiving Today later does not suddenly open Earlier this week.
    let withToday = [slot(.today, .open), slot(.thisWeek, .closedDate)]
    #expect(state.sync(scope: "proj-d", groups: withToday, searching: false) == true)
    #expect(state.decided)
    #expect(state.expanded.isEmpty)
    #expect(state.sync(scope: "proj-d", groups: older, searching: false) == false)
    #expect(state.visibleExpanded(for: older, scope: "proj-d", searching: false).isEmpty)
  }

  private func archivedSummary(
    id: String,
    project: String = "/Users/me/app",
    scratch: Bool = false,
    origin: String = "user",
    botId: String? = nil,
    botRole: String = "work",
    agentId: String = "claude-code"
  ) throws -> SessionSummary {
    let botValue: JSONValue = botId.map {
      .object(["botId": .string($0), "role": .string(botRole), "botName": .string($0)])
    } ?? .null
    return try JSONValue.object([
      "id": .string(id),
      "agentId": .string(agentId),
      "projectPath": .string(project),
      "scratch": .bool(scratch),
      "title": .string(id),
      "status": "closed",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": 1000,
      "updatedAt": 1000,
      "archivedAt": 2000,
      "parentId": nil,
      "origin": .string(origin),
      "bot": botValue,
      "description": nil,
      "missing": false,
    ]).decode()
  }

  @Test func archivedFilterCountsOnlyThatBotsWorkSessionsInTheProject() throws {
    let project = "/Users/me/app"
    let otherProject = "/Users/me/other"
    let sessions = [
      try archivedSummary(id: "bot-a-1", project: project, origin: "bot_work", botId: "bot-a"),
      try archivedSummary(id: "bot-a-2", project: project, origin: "bot_work", botId: "bot-a", agentId: "codex"),
      try archivedSummary(id: "bot-b-1", project: project, origin: "bot_work", botId: "bot-b"),
      try archivedSummary(id: "user-own", project: project, origin: "user", botId: nil),
      try archivedSummary(id: "user-with-bot", project: project, origin: "user", botId: "bot-a"),
      try archivedSummary(id: "bot-main", project: project, origin: "bot_main", botId: "bot-a", botRole: "main"),
      try archivedSummary(id: "work-no-bot", project: project, origin: "bot_work", botId: nil),
      try archivedSummary(id: "work-empty-bot", project: project, origin: "bot_work", botId: ""),
      try archivedSummary(id: "bot-a-other-proj", project: otherProject, origin: "bot_work", botId: "bot-a"),
      try archivedSummary(id: "bot-a-scratch", project: project, scratch: true, origin: "bot_work", botId: "bot-a"),
    ]

    // Matches HomeTreeRow.workBotId: only origin == .botWork with matching non-empty bot.botId.
    let botAInProject = ArchivedSessionsModel.filter(sessions, project: .project(project), botId: "bot-a")
    #expect(botAInProject.map(\.id) == ["bot-a-1", "bot-a-2"])
    #expect(botAInProject.allSatisfy { $0.workBotId == "bot-a" })

    // Removing the Bot filter returns the whole project's archived sessions (same as ProjectPage).
    let wholeProject = ArchivedSessionsModel.filter(sessions, project: .project(project), botId: nil)
    #expect(wholeProject.map(\.id) == [
      "bot-a-1", "bot-a-2", "bot-b-1", "user-own", "user-with-bot", "bot-main", "work-no-bot", "work-empty-bot",
    ])

    // Removing the Project filter while keeping Bot A spans projects + scratch for Bot A only.
    let botAAllProjects = ArchivedSessionsModel.filter(sessions, project: .all, botId: "bot-a")
    #expect(botAAllProjects.map(\.id) == ["bot-a-1", "bot-a-2", "bot-a-other-proj", "bot-a-scratch"])

    // Empty botId never matches anything.
    #expect(ArchivedSessionsModel.filter(sessions, project: .project(project), botId: "").isEmpty)

    // Combining Bot + Agent narrows further.
    let botACodex = ArchivedSessionsModel.filter(
      sessions, project: .project(project), botId: "bot-a", agentId: "codex")
    #expect(botACodex.map(\.id) == ["bot-a-2"])
  }
}
