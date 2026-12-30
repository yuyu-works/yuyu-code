import Foundation
import Testing

@testable import YuyuKit

// Home tree grouping, scratch workflow task visibility, pinned preservation, search,
// archival recovery, and incremental rebuilds.

private func makeSession(
  id: String,
  projectPath: String,
  scratch: Bool,
  title: String? = nil,
  status: SessionStatus = .ready,
  attention: SessionAttention = .none,
  permissionCount: Int = 0,
  createdAt: Double = 1_000,
  updatedAt: Double = 2_000,
  parentId: String? = nil,
  origin: SessionOrigin = .user,
  branch: String? = nil,
  pinnedAt: Double? = nil,
  archivedAt: Double? = nil
) throws -> SessionSummary {
  let json: JSONObject = [
    "id": .string(id),
    "agentId": "claude-code",
    "projectPath": .string(projectPath),
    "scratch": .bool(scratch),
    "title": title.map(JSONValue.string) ?? .null,
    "status": .string(status.rawValue),
    "attention": .string(attention.rawValue),
    "permissionCount": .int(permissionCount),
    "createdAt": .double(createdAt),
    "updatedAt": .double(updatedAt),
    "parentId": parentId.map(JSONValue.string) ?? .null,
    "origin": .string(origin.rawValue),
    "description": .null,
    "missing": .bool(false),
    "branch": branch.map(JSONValue.string) ?? .null,
    "pr": .null,
    "model": .null,
    "pinnedAt": pinnedAt.map(JSONValue.double) ?? .null,
    "archivedAt": archivedAt.map(JSONValue.double) ?? .null,
  ]
  return try JSONValue.object(json).decode()
}

private func makeTask(
  id: String,
  projectPath: String,
  title: String,
  status: TaskStatus = .done,
  running: Bool = false,
  needsYou: Bool = false,
  branch: String? = nil,
  pinnedAt: Double? = nil,
  archivedAt: Double? = nil,
  unread: Bool = false,
  createdAt: Double = 3_000,
  updatedAt: Double = 4_000,
  fromSessionId: String? = nil,
  stepSessionId: String? = nil,
  stepState: StepState = .done,
  roundSessionIds: [String]? = nil
) throws -> TaskSummary {
  var steps: [JSONValue] = []
  if let stepSessionId {
    var step: JSONObject = [
      "id": "step-1",
      "name": "Run",
      "state": .string(stepState.rawValue),
      "rounds": .int(max(1, roundSessionIds?.count ?? 1)),
      "agentId": "claude-code",
      "sessionId": .string(stepSessionId),
      "startedAt": .double(createdAt + 100),
      "endedAt": status == .running ? .null : .double(updatedAt),
    ]
    step["roundSessions"] = roundSessionIds.map { ids in
      .array(
        ids.enumerated().map { place, id in
          .object([
            "roundId": .string("r\(place + 1)"), "n": .int(place + 1), "sessionId": .string(id),
            "agentId": "claude-code",
          ])
        })
    }
    steps.append(.object(step))
  }
  var json: JSONObject = [
    "id": .string(id),
    "projectPath": .string(projectPath),
    "title": .string(title),
    "workflowId": "wf-research",
    "workflowName": "Research",
    "status": .string(status.rawValue),
    "end": status == .done ? .string("done") : .null,
    "steps": .array(steps),
    "at": stepSessionId != nil ? .int(1) : .null,
    "needsYou": .bool(needsYou),
    "error": .bool(false),
    "running": .bool(running),
    "branch": branch.map(JSONValue.string) ?? .null,
    "worktreePath": .null,
    "agents": .array([.string("claude-code")]),
    "pinnedAt": pinnedAt.map(JSONValue.double) ?? .null,
    "archivedAt": archivedAt.map(JSONValue.double) ?? .null,
    "unread": .bool(unread),
    "createdAt": .double(createdAt),
    "updatedAt": .double(updatedAt),
  ]
  if let fromSessionId {
    json["from"] = .object(["sessionId": .string(fromSessionId)])
  }
  return try JSONValue.object(json).decode()
}

private func makeProject(
  path: String,
  name: String,
  folders: [String]? = nil,
  pinnedAt: Double? = nil,
  archivedAt: Double? = nil
) -> Project {
  Project(
    path: path,
    name: name,
    folders: folders,
    missing: false,
    lastOpenedAt: 1_000,
    pinnedAt: pinnedAt,
    archivedAt: archivedAt
  )
}

@Suite struct HomeTreeScratchTaskTests {
  @Test func nestedSubagentRequestsReachTheTopLevelSession() throws {
    let root = try makeSession(id: "root", projectPath: "/p", scratch: false)
    let middle = try makeSession(
      id: "middle", projectPath: "/p", scratch: false, status: .closed, parentId: "root", origin: .subagent)
    let leaf = try makeSession(
      id: "leaf", projectPath: "/p", scratch: false, status: .awaitingPermission,
      attention: .permission, permissionCount: 1, parentId: "middle", origin: .subagent)
    let tree = HomeTreeBuilder.build(
      summaries: [root.id: root, middle.id: middle, leaf.id: leaf], tasks: [:],
      projects: [makeProject(path: "/p", name: "Project")])
    let parent = try #require(tree.nodes.first { $0.id == root.id })
    #expect(parent.needsYou && parent.askingSubagent?.id == leaf.id)
    #expect(parent.requests == 1)
    #expect(parent.requestAgents == [leaf.agentId])
    #expect(parent.runningAgents.contains(leaf.agentId) == leaf.working)
  }

  @Test func sourceIdentityAndReturnStateDependOnlyOnHostRecords() throws {
    var source = try makeSession(id: "source", projectPath: "/sample", scratch: false, title: "Notes")
    var run = try makeTask(
      id: "first", projectPath: "/sample", title: "Notes", status: .running, fromSessionId: source.id)
    var next = run
    next.id = "next"
    next.createdAt += 100
    #expect(WorkflowPlacement.latest([run.id: run, next.id: next], source: source.id)?.id == next.id)
    run.status = .dropped
    #expect(run.inWorkflowHistory([:]))
    run.status = .done
    #expect(!run.inWorkflowHistory([source.id: source]))
    run.endedAt = 4200
    #expect(run.inWorkflowHistory([source.id: source]))
    #expect(!run.inWorkflowHistory([:]))
    // It ended while the source was in the archive, so its result still waits for the source.
    source.archivedAt = 4100
    #expect(!run.inWorkflowHistory([source.id: source]))
    let atWork = next
    next.archivedAt = 4500
    let runs = [run.id: run, next.id: next]
    #expect(WorkflowPlacement.latest(runs, source: source.id, archivedAt: source.archivedAt)?.id == run.id)
    // One at work comes before a result that waits.
    let both = [run.id: run, atWork.id: atWork]
    #expect(WorkflowPlacement.latest(both, source: source.id, archivedAt: source.archivedAt)?.id == atWork.id)
    // The result went back before the source was archived: the record keeps it.
    source.archivedAt = 4300
    #expect(run.inWorkflowHistory([source.id: source]))
    #expect(WorkflowPlacement.latest(runs, source: source.id, archivedAt: source.archivedAt) == nil)
    run.from = nil
    #expect(!run.inWorkflowHistory([source.id: source]))
  }

  @Test func twoCancelledRunsDoNotConsumeMatchingConversations() throws {
    let source = try makeSession(id: "source", projectPath: "/sample", scratch: false, title: "Planning")
    let other = try makeSession(id: "other", projectPath: "/sample", scratch: false, title: "Take over export")
    let runs = try ["one", "two"].map {
      try makeTask(
        id: $0, projectPath: "/sample", title: "Take over export", status: .cancelled, fromSessionId: source.id)
    }
    let tree = HomeTreeBuilder.build(
      summaries: [source.id: source, other.id: other],
      tasks: Dictionary(uniqueKeysWithValues: runs.map { ($0.id, $0) }), projects: [])
    #expect(Set(tree.nodes.map(\.id)) == [source.id, other.id])
    #expect(runs.allSatisfy { $0.inWorkflowHistory([source.id: source]) })
    let tasks = Dictionary(uniqueKeysWithValues: runs.map { ($0.id, $0) })
    #expect(WorkflowPlacement.latest(tasks, source: source.id) == nil)
  }

  @Test func whatAStepStartedStaysInHomeAfterItsWorkflowLeftTheList() throws {
    let source = try makeSession(id: "source", projectPath: "/sample", scratch: false)
    let step = try makeSession(id: "step", projectPath: "/sample", scratch: false, origin: .task)
    let helper = try makeSession(
      id: "helper", projectPath: "/sample", scratch: false, parentId: step.id, origin: .subagent)
    let own = try makeSession(id: "own", projectPath: "/sample", scratch: false, parentId: step.id)
    let deeper = try makeSession(id: "deeper", projectPath: "/sample", scratch: false, parentId: helper.id)
    let below = try makeSession(id: "below", projectPath: "/sample", scratch: false, parentId: own.id)
    var run = try makeTask(
      id: "run", projectPath: "/sample", title: "Import", status: .running, running: true, fromSessionId: source.id,
      stepSessionId: step.id, stepState: .running)
    // The step's own session is read only once its page was open.
    for read in [[step, helper], []] {
      let sessions = Dictionary(uniqueKeysWithValues: ([source, own, deeper, below] + read).map { ($0.id, $0) })
      func rows() -> Set<String> {
        Set(HomeTreeBuilder.build(summaries: sessions, tasks: [run.id: run], projects: []).nodes.map(\.id))
      }
      run.status = .running
      #expect(rows() == (read.isEmpty ? [source.id, run.id, deeper.id] : [source.id, run.id]))
      run.status = .cancelled
      #expect(rows() == [source.id, own.id, deeper.id])
    }
  }

  @Test func whatAnEarlierRoundStartedStaysInHomeOnce() throws {
    let source = try makeSession(id: "source", projectPath: "/sample", scratch: false)
    let before = try makeSession(id: "round-1", projectPath: "/sample", scratch: false, origin: .task)
    let now = try makeSession(id: "round-2", projectPath: "/sample", scratch: false, origin: .task)
    let own = try makeSession(id: "own", projectPath: "/sample", scratch: false, parentId: before.id)
    let helper = try makeSession(
      id: "helper", projectPath: "/sample", scratch: false, parentId: before.id, origin: .subagent)
    let deeper = try makeSession(id: "deeper", projectPath: "/sample", scratch: false, parentId: helper.id)
    let late = try makeSession(
      id: "late", projectPath: "/sample", scratch: false, createdAt: 1_500, parentId: now.id)
    // What was started from an earlier round has a workflow of its own by now.
    let next = try makeTask(
      id: "next", projectPath: "/sample", title: "Export", status: .running, running: true, fromSessionId: own.id)
    let sessions = Dictionary(
      uniqueKeysWithValues: [source, before, now, own, helper, deeper, late].map { ($0.id, $0) })
    // An older host names only the session of the last round, which draws nothing of the first.
    for rounds in [[before.id, now.id], nil] {
      var run = try makeTask(
        id: "run", projectPath: "/sample", title: "Import", status: .running, running: true, fromSessionId: source.id,
        stepSessionId: now.id, stepState: .running, roundSessionIds: rounds)
      func shown() -> (top: Set<String>, below: [String]) {
        let nodes = HomeTreeBuilder.build(summaries: sessions, tasks: [run.id: run, next.id: next], projects: []).nodes
        return (Set(nodes.map(\.id)), nodes.first { $0.id == run.id }?.children.map(\.id) ?? [])
      }
      let list = shown()
      if rounds == nil {
        #expect(list.top == [source.id, run.id, next.id, own.id, deeper.id])
        #expect(list.below == ["step/step-1", late.id])
      } else {
        #expect(list.top == [source.id, run.id, next.id])
        #expect(list.below == ["step/step-1", own.id, deeper.id, late.id])
      }
      run.status = .cancelled
      #expect(shown().top == [source.id, next.id, own.id, deeper.id, late.id])
    }
  }

  @Test func runningWorkflowStaysWithItsConversationInEveryGroup() throws {
    let day = 86_400_000.0
    let noon = 1_798_200_000_000.0
    var source = try makeSession(
      id: "source", projectPath: "/sample", scratch: false, title: "Notes", updatedAt: noon - day)
    let recent = try makeSession(
      id: "recent", projectPath: "/sample", scratch: false, title: "Search", updatedAt: noon - 1_000)
    let older = try makeSession(
      id: "older", projectPath: "/sample", scratch: false, title: "Export", updatedAt: noon - day - 1_000)
    var run = try makeTask(
      id: "run", projectPath: "/sample", title: "Import", status: .running, running: true, createdAt: noon - day,
      updatedAt: noon, fromSessionId: source.id)
    func tree() -> [HomeTreeNode] {
      HomeTreeBuilder.build(
        summaries: [source.id: source, recent.id: recent, older.id: older], tasks: [run.id: run], projects: []
      ).nodes
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let groups = HomeProjectSessionOrder.groups(
      tree(), sort: .activity, order: nil, pinnedSort: .pin, pinnedOrder: nil,
      now: Date(timeIntervalSince1970: noon / 1000), calendar: calendar)
    // The workflow worked a moment ago, but its row follows the conversation's and opens no second "today".
    #expect(groups.map(\.kind) == [.today, .yesterday])
    #expect(groups.map { $0.nodes.map(\.id) } == [[recent.id], [source.id, run.id, older.id]])

    // An explicitly project-pinned workflow retains its place even when its source is older.
    run.pinnedAt = noon
    run.pinScope = .project
    let project = makeProject(path: "/sample", name: "Sample")
    let pinned = HomeProjectGrouping.rows(homeTree: tree(), projects: [project], noProject: nil)
    #expect(pinned.first?.nodes.map(\.id) == [run.id, recent.id, source.id, older.id])
    let blocks = WorkflowPlacement.blocks(tree(), id: { $0.id }, task: { $0.task })
    #expect(blocks.allSatisfy { $0.count == 1 })
    run.pinnedAt = nil
    run.pinScope = nil

    // Once it ended, the conversation says so until something else happens in it.
    run.status = .cancelled
    run.endedAt = noon
    source.updatedAt = noon + 2_000
    #expect(tree().first { $0.id == source.id }?.endedWorkflow?.id == run.id)
    source.updatedAt = noon + 60_000
    #expect(tree().first { $0.id == source.id }?.endedWorkflow == nil)
  }

  @Test func newSessionProjectsPutHostPinsBeforeRecents() {
    let first = makeProject(path: "/first", name: "First", pinnedAt: 2)
    let second = makeProject(path: "/second", name: "Second", pinnedAt: 1)
    let older = makeProject(path: "/older", name: "Older")
    var recent = makeProject(path: "/recent", name: "Recent")
    recent.lastOpenedAt = 2_000
    let rows = HomeProjectGrouping.newSessionProjects(
      [second, older, first, recent], noProject: NoProject(pinnedProjectOrder: [first.path, second.path]))
    #expect(rows.map(\.path) == [first.path, second.path, recent.path, older.path])
  }

  @Test func legacyCompletionWithoutEndTimeLeavesSourcePinnedAndTaskSearchable() throws {
    let scratchDir = "/Users/me/Library/Application Support/Kettu/scratch/scratch-2026-12-14-a1b2c3"
    let registered = makeProject(path: "/Users/me/habit-tracker", name: "Habit Tracker")

    let origin = try makeSession(
      id: "s-scratch-origin",
      projectPath: scratchDir,
      scratch: true,
      title: "Brainstorm architecture notes",
      attention: .unread,
      createdAt: 1_000,
      updatedAt: 2_500,
      pinnedAt: 1_500
    )
    let stepSession = try makeSession(
      id: "s-step-1",
      projectPath: scratchDir,
      scratch: false,
      title: "Draft synthesis",
      createdAt: 3_100,
      updatedAt: 4_000,
      origin: .task
    )
    let completedTask = try makeTask(
      id: "t-scratch-done",
      projectPath: scratchDir,
      title: "Architecture summary workflow",
      status: .done,
      running: false,
      unread: true,
      createdAt: 3_000,
      updatedAt: 4_000,
      fromSessionId: origin.id,
      stepSessionId: stepSession.id
    )
    let otherScratch = try makeSession(
      id: "s-scratch-other",
      projectPath: "/Users/me/Library/Application Support/Kettu/scratch/scratch-2026-12-14-deadbe",
      scratch: true,
      title: "Quick calculation",
      createdAt: 5_000,
      updatedAt: 6_000
    )

    let summaries = Dictionary(uniqueKeysWithValues: [origin, stepSession, otherScratch].map { ($0.id, $0) })
    let tasks = [completedTask.id: completedTask]
    let built = HomeTreeBuilder.build(summaries: summaries, tasks: tasks, projects: [registered])

    // An older host gave no end time, so both rows stay visible.
    #expect(built.nodes.count == 3)
    let taskNode = try #require(built.nodes.first { $0.id == completedTask.id })
    #expect(taskNode.scratch == true)
    #expect(taskNode.pinnedAt == nil)
    #expect(taskNode.children.allSatisfy { $0.session?.id != origin.id })
    #expect(built.nodes.contains { $0.id == origin.id && $0.pinnedAt == 1_500 })

    // Routed into "No project" (nil) and excluded from registered projects.
    let rows = HomeProjectGrouping.rows(
      homeTree: built.nodes,
      projects: [registered],
      noProject: NoProject(pinnedSessionSort: .custom, pinnedSessionOrder: [origin.id])
    )
    let noProject = try #require(rows.first { $0.project == nil })
    let projectRow = try #require(rows.first { $0.project?.path == registered.path })
    #expect(noProject.nodes.map(\.id).contains(completedTask.id))
    #expect(noProject.nodes.count == 3)
    #expect(projectRow.nodes.isEmpty)

    // Unread counts include both the unread task and its unread originating scratch session.
    #expect(noProject.hasUnread == true)
    #expect(noProject.unreadTasks.map(\.id) == [completedTask.id])
    #expect(noProject.unreadSessions.map(\.id) == [origin.id])

    // Only the conversation is pinned.
    let groups = HomeProjectSessionOrder.groups(
      noProject.nodes,
      sort: .activity,
      order: nil,
      pinnedSort: .custom,
      pinnedOrder: [origin.id],
      now: Date(timeIntervalSince1970: 7)
    )
    #expect(groups.first?.kind == .pinned)
    #expect(groups.first?.nodes.map(\.id) == [origin.id])

    // Search results match each row independently.
    #expect(taskNode.matches("Architecture summary"))
    #expect(!taskNode.matches("Brainstorm architecture"))
    #expect(taskNode.matches("Draft synthesis"))
    #expect(!taskNode.matches("Unrelated query"))
  }

  @Test func runningUnarchivedTaskFromScratchSessionStaysVisibleUnderNoProject() throws {
    let scratchDir = "/tmp/custom-scratch-folder"
    let registered = makeProject(path: "/Users/me/habit-tracker", name: "Habit Tracker")

    let origin = try makeSession(
      id: "s-origin-running",
      projectPath: scratchDir,
      scratch: true,
      title: "Investigate flaky test",
      createdAt: 1_000,
      updatedAt: 1_500
    )
    let runningTask = try makeTask(
      id: "t-scratch-running",
      projectPath: scratchDir,
      title: "Flaky test triage",
      status: .running,
      running: true,
      createdAt: 2_000,
      updatedAt: 2_500,
      fromSessionId: origin.id
    )

    let built = HomeTreeBuilder.build(
      summaries: [origin.id: origin],
      tasks: [runningTask.id: runningTask],
      projects: [registered]
    )
    let taskNode = try #require(built.nodes.first { $0.id == runningTask.id })
    #expect(taskNode.scratch == true)
    #expect(taskNode.running == true)
    #expect(taskNode.pinnedAt == nil)

    let rows = HomeProjectGrouping.rows(homeTree: built.nodes, projects: [registered], noProject: nil)
    let noProject = try #require(rows.first { $0.project == nil })
    #expect(noProject.nodes.map(\.id) == [origin.id, runningTask.id])
    #expect(!taskNode.matches("Investigate flaky"))
    #expect(taskNode.matches("Flaky test triage"))
  }

  @Test func archivingScratchTaskKeepsSourceAtTopLevel() throws {
    let scratchDir = "/Users/me/Library/Application Support/Kettu/scratch/scratch-2026-12-14-123456"
    let origin = try makeSession(
      id: "s-scratch-origin",
      projectPath: scratchDir,
      scratch: true,
      title: "Pinned scratch chat",
      createdAt: 1_000,
      updatedAt: 2_000,
      pinnedAt: 1_200
    )
    var task = try makeTask(
      id: "t-scratch-task",
      projectPath: scratchDir,
      title: "Scratch workflow",
      status: .done,
      createdAt: 3_000,
      updatedAt: 4_000,
      fromSessionId: origin.id
    )

    // The source stays visible before and after archiving.
    let before = HomeTreeBuilder.build(summaries: [origin.id: origin], tasks: [task.id: task], projects: [])
    let beforeRows = HomeProjectGrouping.rows(homeTree: before.nodes, projects: [], noProject: nil)
    #expect(beforeRows.first?.project == nil)
    #expect(Set(beforeRows.first?.nodes.map(\.id) ?? []) == [task.id, origin.id])

    // After archiving the task: originating scratch session returns as a top-level No project row.
    task.archivedAt = 5_000
    let after = HomeTreeBuilder.build(summaries: [origin.id: origin], tasks: [task.id: task], projects: [])
    let afterRows = HomeProjectGrouping.rows(homeTree: after.nodes, projects: [], noProject: nil)
    let noProject = try #require(afterRows.first { $0.project == nil })
    #expect(noProject.nodes.count == 1)
    let restored = try #require(noProject.nodes.first)
    #expect(restored.id == origin.id)
    #expect(restored.isTask == false)
    #expect(restored.scratch == true)
    #expect(restored.pinnedAt == 1_200)
    #expect(restored.matches("Pinned scratch chat"))
  }

  @Test func normalRegisteredProjectTasksStayUnderTheirProjectWithoutLeakingToNoProject() throws {
    let project = makeProject(
      path: "/Users/me/habit-tracker",
      name: "Habit Tracker",
      folders: ["/Users/me/habit-tracker", "/Users/me/habit-tracker-docs"]
    )
    let archivedProject = makeProject(
      path: "/Users/me/archived-repo",
      name: "Archived Repo",
      archivedAt: 9_000
    )

    let origin = try makeSession(
      id: "s-proj-origin",
      projectPath: project.path,
      scratch: false,
      title: "Export feature",
      createdAt: 1_000,
      updatedAt: 2_000,
      pinnedAt: 1_100
    )
    let projectTask = try makeTask(
      id: "t-proj",
      projectPath: project.path,
      title: "Export workflow",
      status: .done,
      createdAt: 3_000,
      updatedAt: 4_000,
      fromSessionId: origin.id
    )
    let secondaryFolderTask = try makeTask(
      id: "t-proj-docs",
      projectPath: "/Users/me/habit-tracker-docs",
      title: "Docs workflow",
      status: .done,
      createdAt: 3_500,
      updatedAt: 4_500
    )
    let archivedProjectTask = try makeTask(
      id: "t-archived-proj",
      projectPath: archivedProject.path,
      title: "Old archived project task",
      status: .done,
      createdAt: 2_000,
      updatedAt: 2_500
    )
    let removedProjectTask = try makeTask(
      id: "t-removed-proj",
      projectPath: "/Users/me/removed-repo",
      title: "Removed project task",
      status: .done,
      createdAt: 2_000,
      updatedAt: 2_200
    )

    let built = HomeTreeBuilder.build(
      summaries: [origin.id: origin],
      tasks: [
        projectTask.id: projectTask,
        secondaryFolderTask.id: secondaryFolderTask,
        archivedProjectTask.id: archivedProjectTask,
        removedProjectTask.id: removedProjectTask,
      ],
      projects: [project, archivedProject]
    )

    for node in built.nodes {
      #expect(node.scratch == false)
    }

    let rows = HomeProjectGrouping.rows(
      homeTree: built.nodes,
      projects: [project, archivedProject],
      noProject: nil
    )

    // No "No project" bucket is emitted at all.
    #expect(rows.contains { $0.project == nil } == false)
    #expect(rows.count == 1)

    let projectRow = try #require(rows.first)
    #expect(projectRow.project?.path == project.path)
    // Both primary and secondary folder tasks land under the registered project, with zero duplication of `origin`.
    #expect(Set(projectRow.nodes.map(\.id)) == [secondaryFolderTask.id, projectTask.id, origin.id])
    #expect(projectRow.nodes.contains { $0.id == origin.id && $0.pinnedAt == 1_100 })

    // The workflow has no pin of its own.
    let projTaskNode = try #require(projectRow.nodes.first { $0.id == projectTask.id })
    #expect(projTaskNode.pinnedAt == nil)
  }

  @Test func multipleTasksFromSameScratchSessionAndArchivedOrDeletedOriginStayClassifiedAsScratch() throws {
    let scratchDir = "/tmp/arbitrary-scratch-dir"
    let generatedScratchDir = "/Users/me/custom-scratch/scratch-2026-12-14-abcdef"

    let origin = try makeSession(
      id: "s-scratch-shared",
      projectPath: scratchDir,
      scratch: true,
      title: "Shared scratch chat",
      createdAt: 1_000,
      updatedAt: 2_000
    )
    let olderTask = try makeTask(
      id: "t-scratch-older",
      projectPath: scratchDir,
      title: "First workflow",
      status: .done,
      createdAt: 3_000,
      updatedAt: 3_500,
      fromSessionId: origin.id
    )
    let newerTask = try makeTask(
      id: "t-scratch-newer",
      projectPath: scratchDir,
      title: "Second workflow",
      status: .done,
      createdAt: 4_000,
      updatedAt: 4_500,
      fromSessionId: origin.id
    )
    let archivedOrigin = try makeSession(
      id: "s-scratch-archived-origin",
      projectPath: "/tmp/archived-origin-scratch",
      scratch: true,
      title: "Archived origin",
      createdAt: 1_000,
      updatedAt: 1_500,
      archivedAt: 2_000
    )
    let taskWithArchivedOrigin = try makeTask(
      id: "t-archived-origin",
      projectPath: "/tmp/archived-origin-scratch",
      title: "Task with archived scratch origin",
      status: .done,
      createdAt: 3_000,
      updatedAt: 3_200,
      fromSessionId: archivedOrigin.id
    )
    let taskWithDeletedOrigin = try makeTask(
      id: "t-deleted-origin",
      projectPath: generatedScratchDir,
      title: "Task with deleted scratch origin",
      status: .done,
      createdAt: 3_000,
      updatedAt: 3_100,
      fromSessionId: "s-gone"
    )

    let built = HomeTreeBuilder.build(
      summaries: [origin.id: origin, archivedOrigin.id: archivedOrigin],
      tasks: [
        olderTask.id: olderTask,
        newerTask.id: newerTask,
        taskWithArchivedOrigin.id: taskWithArchivedOrigin,
        taskWithDeletedOrigin.id: taskWithDeletedOrigin,
      ],
      projects: []
    )

    let ids = Set(built.nodes.map(\.id))
    #expect(ids == Set([origin.id, olderTask.id, newerTask.id, taskWithArchivedOrigin.id, taskWithDeletedOrigin.id]))
    for node in built.nodes {
      #expect(node.scratch == true)
    }

    let newerNode = try #require(built.nodes.first { $0.id == newerTask.id })
    let olderNode = try #require(built.nodes.first { $0.id == olderTask.id })
    #expect(newerNode.children.allSatisfy { $0.session?.id != origin.id })
    #expect(olderNode.children.allSatisfy { $0.session?.id != origin.id })

    let rows = HomeProjectGrouping.rows(homeTree: built.nodes, projects: [], noProject: nil)
    let noProject = try #require(rows.first { $0.project == nil })
    #expect(noProject.nodes.count == 5)
  }

  @Test func incrementalHomeTreeUpdatesPreserveScratchAndReflectOriginPinAndTitleChanges() throws {
    let scratchDir = "/Users/me/Library/Application Support/Kettu/scratch/scratch-2026-12-14-010203"
    var origin = try makeSession(
      id: "s-inc-origin",
      projectPath: scratchDir,
      scratch: true,
      title: "Initial scratch title",
      createdAt: 1_000,
      updatedAt: 2_000,
      pinnedAt: nil
    )
    var task = try makeTask(
      id: "t-inc-task",
      projectPath: scratchDir,
      title: "Incremental workflow",
      status: .running,
      running: true,
      createdAt: 3_000,
      updatedAt: 4_000,
      fromSessionId: origin.id
    )

    var summaries = [origin.id: origin]
    var tasks = [task.id: task]
    let built = HomeTreeBuilder.build(summaries: summaries, tasks: tasks, projects: [])
    var nodes = built.nodes
    let index = built.index

    let initialParentId = try #require(index.parents[origin.id])
    #expect(initialParentId == origin.id)
    let place = try #require(index.places[origin.id])
    #expect(nodes[place].scratch == true)
    #expect(nodes[place].pinnedAt == nil)

    // 1. Pinning and renaming the originating scratch session triggers an incremental rebuild (not full move).
    let prevOrigin = origin
    origin.pinnedAt = 4_500
    origin.title = "Renamed pinned scratch"
    origin.updatedAt = 4_600
    summaries[origin.id] = origin

    #expect(HomeTreeIndex.moves(prevOrigin, origin) == false)
    let pinnedNode = try #require(
      HomeTreeBuilder.rebuild(nodes[place], summaries: summaries, tasks: tasks, index: index)
    )
    nodes[place] = pinnedNode
    #expect(pinnedNode.scratch == true)
    #expect(pinnedNode.pinnedAt == 4_500)
    #expect(pinnedNode.updatedAt == 4_600)
    #expect(pinnedNode.matches("Renamed pinned scratch"))

    let pinnedGroups = HomeProjectSessionOrder.groups(
      nodes,
      sort: .activity,
      order: nil,
      pinnedSort: .pin,
      pinnedOrder: nil,
      now: Date(timeIntervalSince1970: 10)
    )
    #expect(pinnedGroups.first?.kind == .pinned)
    #expect(pinnedGroups.first?.nodes.map(\.id) == [origin.id])

    // 2. Unpinning the originating scratch session incrementally removes it from Pinned while keeping scratch == true.
    let pinnedOrigin = origin
    origin.pinnedAt = nil
    summaries[origin.id] = origin

    #expect(HomeTreeIndex.moves(pinnedOrigin, origin) == false)
    let unpinnedNode = try #require(
      HomeTreeBuilder.rebuild(nodes[place], summaries: summaries, tasks: tasks, index: index)
    )
    nodes[place] = unpinnedNode
    #expect(unpinnedNode.scratch == true)
    #expect(unpinnedNode.pinnedAt == nil)

    let unpinnedGroups = HomeProjectSessionOrder.groups(
      nodes,
      sort: .activity,
      order: nil,
      pinnedSort: .pin,
      pinnedOrder: nil,
      now: Date(timeIntervalSince1970: 10)
    )
    #expect(unpinnedGroups.contains { $0.kind == .pinned } == false)

    // 3. Completing the task preserves scratch == true, and changing session.scratch requests a full rebuild.
    task.status = .done
    task.running = false
    task.updatedAt = 5_000
    tasks[task.id] = task
    let afterComplete = HomeTreeBuilder.build(summaries: summaries, tasks: tasks, projects: [])
    let completedNode = try #require(afterComplete.nodes.first { $0.id == task.id })
    #expect(completedNode.scratch == true)

    var flipped = origin
    flipped.scratch = false
    #expect(HomeTreeIndex.moves(origin, flipped) == true)
  }

  @Test func scratchDirectoryPathHeuristicDistinguishesScratchFoldersFromNormalProjects() {
    #expect(
      HomeTreeBuilder.isScratchDirectoryPath(
        "/Users/me/Library/Application Support/Kettu/scratch/scratch-2026-12-14-a1b2c3"))
    #expect(HomeTreeBuilder.isScratchDirectoryPath("/Users/me/Library/Application Support/Kettu/scratch/legacy-id"))
    #expect(HomeTreeBuilder.isScratchDirectoryPath("/custom/root/scratch-2026-12-14-ABCDEF"))
    #expect(
      HomeTreeBuilder.isScratchDirectoryPath(
        "C:\\Users\\me\\AppData\\Roaming\\Kettu\\scratch\\scratch-2026-12-14-00ffaa"))
    #expect(HomeTreeBuilder.isScratchDirectoryPath("/home/me/.kettu/scratch/old-session"))

    #expect(!HomeTreeBuilder.isScratchDirectoryPath("/Users/me/habit-tracker"))
    #expect(!HomeTreeBuilder.isScratchDirectoryPath("/Users/me/projects/scratch"))
    #expect(!HomeTreeBuilder.isScratchDirectoryPath("/Users/me/projects/scratch/app"))
    #expect(!HomeTreeBuilder.isScratchDirectoryPath("/Users/me/Library/Application Support/Kettu/worktrees/my-repo"))
    #expect(!HomeTreeBuilder.isScratchDirectoryPath("/Users/me/Library/Application Support/Kettu/scratch"))
    #expect(!HomeTreeBuilder.isScratchDirectoryPath(""))
  }

  @Test func descendantErrorsSurfaceTheirParentWithoutAddingAnApproval() throws {
    let root = try makeSession(id: "root", projectPath: "/work", scratch: false)
    let child = try makeSession(id: "child", projectPath: "/work", scratch: false, parentId: root.id)
    let leaf = try makeSession(
      id: "leaf", projectPath: "/work", scratch: false, status: .failed,
      attention: .error, parentId: child.id)
    func tree(_ item: SessionSummary) throws -> HomeTreeNode {
      let built = HomeTreeBuilder.build(
        summaries: [root.id: root, child.id: child, item.id: item], tasks: [:], projects: [])
      return try #require(built.nodes.first { $0.id == root.id })
    }
    let failed = try tree(leaf)
    #expect(failed.needsAttention)
    #expect(failed.opensByItself)
    #expect(failed.requests == 0)
    #expect(failed.askingChild == nil)
    var changed = leaf
    changed.attention = .none
    let cleared = try tree(changed)
    #expect(!cleared.needsAttention)
    changed.attention = .permission
    let waiting = try tree(changed)
    #expect(waiting.needsAttention)
    #expect(waiting.requests == 1)
    changed.attention = .error
    changed.archivedAt = 5_000
    let archived = try tree(changed)
    #expect(!archived.needsAttention)
  }

  @Test func matchingChildrenCanBeFoldedIndependentlyOfTheSavedProjectTree() throws {
    func tree(_ id: String, title: String, branch: String) throws -> HomeTreeNode {
      let root = try makeSession(id: id, projectPath: "/work", scratch: false)
      let child = try makeSession(
        id: id + "-child", projectPath: "/work", scratch: false, title: title, parentId: id, branch: branch)
      let built = HomeTreeBuilder.build(summaries: [id: root, child.id: child], tasks: [:], projects: [])
      return try #require(built.nodes.first)
    }
    let first = try tree("a", title: "Fix sync", branch: "main")
    let second = try tree("b", title: "Check changes", branch: "fix/sync")
    let folded: Set<String> = [first.id]
    #expect(first.searchExpansion("sync", collapsed: []) == true)
    #expect(first.searchExpansion("sync", collapsed: folded) == false)
    #expect(second.searchExpansion("sync", collapsed: folded) == true)
    #expect(first.searchExpansion(" ", collapsed: folded) == nil)
    #expect(second.searchExpansion("other", collapsed: folded) == nil)
  }

  @Test func childSessionsBuildTwoLevelTreePropagateNestedSubagentsAndUnreadState() throws {
    let projectPath = "/Users/me/habit-tracker"
    let parent = try makeSession(
      id: "parent", projectPath: projectPath, scratch: false, title: "Refactor sync engine",
      status: .ready, attention: .none, createdAt: 1_000, updatedAt: 5_000)
    let child1 = try makeSession(
      id: "child-1", projectPath: projectPath, scratch: false, title: "Audit retry queue",
      status: .ready, attention: .none, createdAt: 2_000, updatedAt: 4_000, parentId: "parent")
    let grandchild = try makeSession(
      id: "grandchild-1", projectPath: projectPath, scratch: false, title: "Check backoff cap",
      status: .ready, attention: .unread, createdAt: 2_500, updatedAt: 4_200, parentId: "child-1")
    let greatGrandchild = try makeSession(
      id: "great-grandchild-1", projectPath: projectPath, scratch: false, title: "Deep leaf",
      status: .ready, attention: .none, createdAt: 2_600, updatedAt: 4_300, parentId: "grandchild-1")
    let child2 = try makeSession(
      id: "child-2", projectPath: projectPath, scratch: false, title: "Update protocol tests",
      status: .ready, attention: .none, createdAt: 3_000, updatedAt: 4_500, parentId: "parent")
    let directSubagent = try makeSession(
      id: "sa-1", projectPath: projectPath, scratch: false, title: "Explore",
      status: .closed, attention: .none, createdAt: 3_100, updatedAt: 3_200,
      parentId: "child-2", origin: .subagent)
    let nestedSubagent = try makeSession(
      id: "sa-2", projectPath: projectPath, scratch: false, title: "Run tests",
      status: .running, attention: .none, createdAt: 3_150, updatedAt: 3_300,
      parentId: "sa-1", origin: .subagent)
    let promotedUnderSubagent = try makeSession(
      id: "child-via-sa", projectPath: projectPath, scratch: false, title: "Spawned via subagent",
      status: .ready, attention: .none, createdAt: 3_200, updatedAt: 3_400,
      parentId: "sa-1", origin: .user)

    var summaries: [String: SessionSummary] = Dictionary(
      uniqueKeysWithValues: [
        parent, child1, grandchild, greatGrandchild, child2, directSubagent, nestedSubagent, promotedUnderSubagent,
      ].map { ($0.id, $0) }
    )

    let built = HomeTreeBuilder.build(
      summaries: summaries, tasks: [:], projects: [makeProject(path: projectPath, name: "habit-tracker")])
    #expect(built.nodes.count == 1)
    let root = try #require(built.nodes.first)
    #expect(root.id == "parent")
    #expect(root.children.map(\.id) == ["child-1", "grandchild-1", "great-grandchild-1", "child-2", "child-via-sa"])
    #expect(root.children.map(\.level) == [1, 2, 2, 1, 2])
    #expect(root.hasUnread == true)

    let secondChild = try #require(root.children.first { $0.id == "child-2" })
    #expect(secondChild.subagents.map(\.id) == ["sa-1"])
    #expect(secondChild.allSubagents.map(\.id) == ["sa-1", "sa-2"])
    #expect(secondChild.running == true)
    #expect(root.running == true)
    #expect(root.opensByItself == true)
    #expect(built.index.parents["sa-2"] == "parent")

    // Once the nested sub-agent finishes, incremental rebuild stops reporting child-2 and parent as running.
    summaries["sa-2"] = try makeSession(
      id: "sa-2", projectPath: projectPath, scratch: false, title: "Run tests",
      status: .closed, attention: .none, createdAt: 3_150, updatedAt: 3_600,
      parentId: "sa-1", origin: .subagent)
    let rebuilt = try #require(
      HomeTreeBuilder.rebuild(root, summaries: summaries, tasks: [:], index: built.index))
    #expect(rebuilt.children.first { $0.id == "child-2" }?.running == false)
    #expect(rebuilt.running == false)
    #expect(rebuilt.opensByItself == false)
    #expect(rebuilt.hasUnread == true)
  }
}
