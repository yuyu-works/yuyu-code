import Foundation
import Observation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct HomeNeedsYouTests {
  private let project = "/Users/me/project"

  private func makeSummary(
    id: String,
    parentId: String? = nil,
    origin: SessionOrigin = .user,
    status: String = "ready",
    waiting: Bool = false,
    updatedAt: Double = 1_000,
    createdAt: Double = 1_000,
    archivedAt: Double? = nil
  ) throws -> SessionSummary {
    try JSONValue.object([
      "id": .string(id),
      "agentId": "claude-code",
      "projectPath": .string(project),
      "scratch": false,
      "title": .string(id),
      "status": .string(waiting ? "awaiting_permission" : status),
      "attention": .string(waiting ? "permission" : "none"),
      "permissionCount": .int(waiting ? 1 : 0),
      "createdAt": .double(createdAt),
      "updatedAt": .double(updatedAt),
      "parentId": parentId.map(JSONValue.string) ?? .null,
      "origin": .string(origin.rawValue),
      "description": nil,
      "missing": false,
      "archivedAt": archivedAt.map(JSONValue.double) ?? .null,
    ]).decode()
  }

  private func makeTask(
    id: String = "task-1",
    needsYou: Bool = true,
    needKinds: [String]? = ["review"],
    updatedAt: Double = 2_000,
    steps: [JSONValue] = []
  ) throws -> TaskSummary {
    var obj: JSONObject = [
      "id": .string(id),
      "projectPath": .string(project),
      "title": .string("Task \(id)"),
      "workflowId": "wf",
      "workflowName": "Workflow",
      "status": "running",
      "end": nil,
      "steps": .array(steps),
      "at": 1,
      "needsYou": .bool(needsYou),
      "error": false,
      "running": .bool(!needsYou),
      "branch": nil,
      "worktreePath": nil,
      "agents": ["claude-code"],
      "pinnedAt": nil,
      "archivedAt": nil,
      "unread": false,
      "createdAt": 1_000,
      "updatedAt": .double(updatedAt),
    ]
    if let needKinds {
      obj["needKinds"] = .array(needKinds.map(JSONValue.string))
    }
    return try JSONValue.object(obj).decode()
  }

  @Test func stableNeedsYouIgnores100UnrelatedUpdatesAndNotifiesOnEveryRelevantChange() throws {
    let store = NeedsYouTestStore()
    let waiting = try makeSummary(id: "s-wait", waiting: true, updatedAt: 100)
    let running = try makeSummary(id: "s-run", status: "running", updatedAt: 200)
    let idle = try makeSummary(id: "s-idle", status: "ready", updatedAt: 150)
    let parentWithSub = try makeSummary(id: "p-sub", status: "ready", updatedAt: 90)
    let waitingSub = try makeSummary(
      id: "sub-1", parentId: "p-sub", origin: .subagent, waiting: true, updatedAt: 95)
    let parentWithChild = try makeSummary(id: "p-child", status: "ready", updatedAt: 80)
    let child = try makeSummary(
      id: "child-1", parentId: "p-child", origin: .user, waiting: true, updatedAt: 85)
    let task = try makeTask(id: "task-1", needsYou: true, needKinds: ["review"], updatedAt: 70)

    store.load(
      sessions: [waiting, running, idle, parentWithSub, waitingSub, parentWithChild, child],
      tasks: [task]
    )
    #expect(store.cachedNeedsYou.map(\.id) == ["s-wait", "p-sub", "p-child", "task-1"])

    func observe(_ mutate: () -> Void) -> Int {
      let fires = Mutex(0)
      withObservationTracking {
        _ = store.cachedNeedsYou
      } onChange: {
        fires.withLock { $0 += 1 }
      }
      mutate()
      return fires.withLock { $0 }
    }

    // 100 updates to unrelated sessions must fire 0 times.
    let unrelatedFires = observe {
      for step in 1...100 {
        var next = step.isMultiple(of: 2) ? running : idle
        next.updatedAt = Double(300 + step)
        store.apply(.sessionSummary(next))
      }
    }
    #expect(unrelatedFires == 0)

    // Waiting session updatedAt changes -> fires.
    let waitingBumpFires = observe {
      var bumped = waiting
      bumped.updatedAt = 500
      store.apply(.sessionSummary(bumped))
    }
    #expect(waitingBumpFires == 1)

    // Waiting session stops waiting -> fires (removed from cachedNeedsYou).
    let resolvedWaitingFires = observe {
      var resolved = waiting
      resolved.permissionCount = 0
      resolved.attention = .none
      resolved.status = .ready
      resolved.updatedAt = 501
      store.apply(.sessionSummary(resolved))
    }
    #expect(resolvedWaitingFires == 1)
    #expect(!store.cachedNeedsYou.contains { $0.id == "s-wait" })

    // Another session begins waiting -> fires (added to cachedNeedsYou).
    let newWaitingFires = observe {
      var nowWaiting = running
      nowWaiting.permissionCount = 1
      nowWaiting.attention = .permission
      nowWaiting.status = .awaitingPermission
      nowWaiting.updatedAt = 600
      store.apply(.sessionSummary(nowWaiting))
    }
    #expect(newWaitingFires == 1)
    #expect(store.cachedNeedsYou.contains { $0.id == "s-run" })

    // Waiting subagent timestamp changes -> fires.
    let waitingSubFires = observe {
      var nextSub = waitingSub
      nextSub.updatedAt = 650
      store.apply(.sessionSummary(nextSub))
    }
    #expect(waitingSubFires == 1)

    // Child asking session changes timestamp -> fires.
    let childBumpFires = observe {
      var nextChild = child
      nextChild.updatedAt = 660
      store.apply(.sessionSummary(nextChild))
    }
    #expect(childBumpFires == 1)

    // Child asking stops waiting -> fires.
    let childResolvedFires = observe {
      var calmChild = child
      calmChild.permissionCount = 0
      calmChild.attention = .none
      calmChild.status = .ready
      calmChild.updatedAt = 661
      store.apply(.sessionSummary(calmChild))
    }
    #expect(childResolvedFires == 1)
    #expect(!store.cachedNeedsYou.contains { $0.id == "p-child" })

    // Task ownWaits / updatedAt changes -> fires.
    let taskBumpFires = observe {
      var nextTask = task
      nextTask.updatedAt = 700
      store.updateTask(nextTask)
    }
    #expect(taskBumpFires == 1)
    let taskResolvedFires = observe {
      var calmTask = task
      calmTask.needsYou = false
      calmTask.running = true
      calmTask.updatedAt = 701
      store.updateTask(calmTask)
    }
    #expect(taskResolvedFires == 1)
    #expect(!store.cachedNeedsYou.contains { $0.id == "task-1" })
  }
}

@Observable fileprivate final class NeedsYouTestStore {
  @ObservationIgnored private var cache = HostCache()
  @ObservationIgnored private var summaryRevision = 0
  private(set) var summaries: [String: SessionSummary] = [:]
  private(set) var tasks: [String: TaskSummary] = [:]
  private(set) var homeIndex = HomeTreeIndex()
  private(set) var cachedHomeTree: [HomeTreeNode] = []
  private(set) var cachedNeedsYou: [HomeTreeNode] = []

  func load(sessions: [SessionSummary], tasks: [TaskSummary]) {
    cache.load(sessions: sessions, projects: [], agents: [], agentOptions: [])
    self.tasks = Dictionary(uniqueKeysWithValues: tasks.map { ($0.id, $0) })
    publish(forceWhole: true)
  }

  func apply(_ event: HostEvent) {
    cache.apply(event)
    publish(forceWhole: false)
  }

  func updateTask(_ task: TaskSummary) {
    tasks[task.id] = task
    publish(forceWhole: true)
  }

  private func publish(forceWhole: Bool) {
    var moved = forceWhole
    var touched: Set<String> = []
    if cache.summaryRevision != summaryRevision {
      let changed = cache.changedSessions(since: summaryRevision)
      summaryRevision = cache.summaryRevision
      let before = summaries
      summaries = cache.summaries
      for id in changed ?? Set(before.keys).union(summaries.keys) where before[id] != summaries[id] {
        touched.insert(id)
        if HomeTreeIndex.moves(before[id], summaries[id]) { moved = true }
      }
    }
    if moved {
      let built = HomeTreeBuilder.build(summaries: summaries, tasks: tasks, projects: [])
      if homeIndex != built.index { homeIndex = built.index }
      cachedHomeTree = built.nodes
      let nextNeeds = built.nodes
        .filter(\.needsAttention)
        .sorted { $0.updatedAt != $1.updatedAt ? $0.updatedAt > $1.updatedAt : $0.id < $1.id }
      if cachedNeedsYou != nextNeeds { cachedNeedsYou = nextNeeds }
    } else if !touched.isEmpty {
      let parents = Set(touched.compactMap { homeIndex.parents[$0] })
      var nodes = cachedHomeTree
      var changed = false
      for parentId in parents {
        guard let place = homeIndex.places[parentId], place < nodes.count else { continue }
        guard let rebuilt = HomeTreeBuilder.rebuild(nodes[place], summaries: summaries, tasks: tasks, index: homeIndex)
        else { return publish(forceWhole: true) }
        if rebuilt != nodes[place] {
          nodes[place] = rebuilt
          changed = true
        }
      }
      if changed {
        cachedHomeTree = nodes
        let nextNeeds =
          nodes
          .filter(\.needsAttention)
          .sorted { $0.updatedAt != $1.updatedAt ? $0.updatedAt > $1.updatedAt : $0.id < $1.id }
        if cachedNeedsYou != nextNeeds { cachedNeedsYou = nextNeeds }
      }
    }
  }
}
