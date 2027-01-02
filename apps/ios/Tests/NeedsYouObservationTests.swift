import Foundation
import Observation
import Synchronization
import Testing
import YuyuKit

@main struct NeedsYouObservationTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

enum OverviewRow {
  enum State { case ready, you, other }
  static func state(_ node: HomeNode) -> State { node.needsYou ? .you : .other }
}

nonisolated struct SessionRef: Hashable {
  var hostId: String
  var sessionId: String
}

struct AskSource: Equatable {
  let host: HostModel
  let sessionId: String
  let changedAt: Double

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.host === rhs.host && lhs.sessionId == rhs.sessionId && lhs.changedAt == rhs.changedAt
  }
}

enum RoutineNeeds {
  struct Waiting {}
  static func sources(_ waiting: [Waiting]) -> [AskSource] { [] }
}

final class ReadAheadStub {
  func changed(from: SessionSummary, to: SessionSummary) {}
  func update() {}
}

final class AppModel {
  var hosts: [HostModel] = []
  func retryDeferredBotShares() {}
}

final class SessionModel {
  let id: String
  init(id: String) { self.id = id }
  func summaryChanged(_ next: SessionSummary?) {}
  func resolveDeliverableRevealIfReady() {}
}

@Observable
final class HostModel {
  let id = "h1"
  @ObservationIgnored var cache = HostCache() {
    didSet { publish() }
  }
  private(set) var summaries: [String: SessionSummary] = [:]
  @ObservationIgnored private let summaryById = ObservedByKey<String, SessionSummary>()
  private(set) var tasks: [String: TaskSummary] = [:]
  private(set) var bots: [BotView] = []
  @ObservationIgnored private let botById = ObservedByKey<String, BotView>()
  @ObservationIgnored private var publishedBotsById: [String: BotView] = [:]
  private(set) var botRequests: [BotRequest] = []
  @ObservationIgnored private let botRequestById = ObservedByKey<String, BotRequest>()
  @ObservationIgnored private let botRequestBySession = ObservedByKey<String, BotRequest>()
  private(set) var botChannels: [BotChannelView] = []
  private(set) var personalBotId: String?
  private(set) var botRoutingMode: BotRoutingMode = .auto
  private(set) var botOrder: [String]?
  @ObservationIgnored var botOrderUnsent = false
  private(set) var botPins: [String: BotPin] = [:]
  private(set) var botMemoryProposals: [String: [BotMemoryProposal]] = [:]
  private(set) var cachedHomeTree: [HomeNode] = []
  private(set) var homeGroups = HomeGroups()
  private(set) var cachedNeedsYou: [HomeNode] = []
  private(set) var acpSessionIdGeneration = 0
  private(set) var homeIndex = HomeTreeIndex()
  private(set) var waitingBotMainSessions: [SessionSummary] = []
  @ObservationIgnored var workflowSnapshots: [String: TaskView] = [:]
  @ObservationIgnored private var homeTotals = HomeTotals()
  @ObservationIgnored private var summaryRevision = 0
  @ObservationIgnored private var summaryMutationSeq = 0
  @ObservationIgnored private var summaryBaselineSeq = 0
  @ObservationIgnored private var summaryMutationById: [String: Int] = [:]
  private(set) var requestRounds = RequestRounds()
  private(set) var projects: [Project] = []
  private(set) var noProject: NoProject?
  private(set) var agents: [AgentStatus] = []
  private(set) var agentOptions: [AgentOptions] = []
  private(set) var prepared: SessionSummary?
  private(set) var known: Set<HostList> = []
  private(set) var boardListReady = true
  @ObservationIgnored var sessionModels: [String: SessionModel] = [:]
  @ObservationIgnored var readAhead: ReadAheadStub?
  @ObservationIgnored weak var app: AppModel?

  private static func publish(
    _ next: [String: BotRequest], before: [String: BotRequest], into slots: ObservedByKey<String, BotRequest>
  ) {
    for id in Set(before.keys).union(next.keys) where before[id] != next[id] { slots[id] = next[id] }
  }

  private func syncBotAvatarCache(botId: String, before: BotView?, after: BotView?) {}
  private func countPermissions(_ ids: Set<String>, before: [String: SessionSummary], whole: Bool) {}
  private func readClock() {}
  private func setHomeTotals(_ totals: HomeTotals) { homeTotals = totals }
  func isArchived(_ id: String) -> Bool { HomeTreeBuilder.isArchived(id, summaries: summaries) }
}

final class RequestStore {
  private func waitingRuns(on hosts: [HostModel]) -> [RoutineNeeds.Waiting] { [] }
}

@Suite struct NeedsYouObservationSuite {
  private func makeSummary(
    id: String,
    parentId: String? = nil,
    origin: SessionOrigin = .user,
    status: String = "ready",
    waiting: Bool = false,
    updatedAt: Double = 1_000
  ) throws -> SessionSummary {
    try JSONValue.object([
      "id": .string(id),
      "agentId": "claude-code",
      "projectPath": "/p",
      "scratch": false,
      "title": .string(id),
      "status": .string(waiting ? "awaiting_permission" : status),
      "attention": .string(waiting ? "permission" : "none"),
      "permissionCount": .int(waiting ? 1 : 0),
      "createdAt": 1_000,
      "updatedAt": .double(updatedAt),
      "parentId": parentId.map(JSONValue.string) ?? .null,
      "origin": .string(origin.rawValue),
      "description": nil,
      "missing": false,
    ]).decode()
  }

  private func makeTask(id: String, needsYou: Bool, updatedAt: Double) throws -> TaskSummary {
    try JSONValue.object([
      "id": .string(id),
      "projectPath": "/p",
      "title": .string("Task \(id)"),
      "workflowId": "wf",
      "workflowName": "Workflow",
      "status": "running",
      "end": nil,
      "steps": [],
      "at": 1,
      "needsYou": .bool(needsYou),
      "needKinds": ["review"],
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
    ]).decode()
  }

  @Test func sourcesAndTasksIgnore100UnrelatedUpdatesAndTrackEveryWaitingChange() throws {
    let host = HostModel()
    let app = AppModel()
    app.hosts = [host]
    let store = RequestStore()

    let waitMain = try makeSummary(id: "wait-1", waiting: true, updatedAt: 100)
    let running = try makeSummary(id: "run-1", status: "running", updatedAt: 200)
    let idle = try makeSummary(id: "idle-1", status: "ready", updatedAt: 150)
    let subParent = try makeSummary(id: "p-sub", status: "ready", updatedAt: 90)
    let subWaiting = try makeSummary(
      id: "sub-wait", parentId: "p-sub", origin: .subagent, waiting: true, updatedAt: 95)
    let childParent = try makeSummary(id: "p-child", status: "ready", updatedAt: 80)
    let childWaiting = try makeSummary(
      id: "child-wait", parentId: "p-child", origin: .user, waiting: true, updatedAt: 85)
    let task = try makeTask(id: "t-1", needsYou: true, updatedAt: 75)

    host.cache.load(
      sessions: [waitMain, running, idle, subParent, subWaiting, childParent, childWaiting],
      projects: [], agents: [], agentOptions: []
    )
    host.cache.load(tasks: [task])

    #expect(Set(store.sources(in: app).map(\.sessionId)) == ["wait-1", "sub-wait", "child-wait"])
    #expect(store.tasks(on: [host]).map(\.parentId) == ["t-1"])

    func observeRequests(_ mutate: () -> Void) -> Int {
      let fires = Mutex(0)
      withObservationTracking {
        _ = store.sources(in: app)
        _ = store.tasks(on: [host])
      } onChange: {
        fires.withLock { $0 += 1 }
      }
      mutate()
      return fires.withLock { $0 }
    }

    // 100 unrelated session updates must not notify sources(in:) or tasks(on:).
    let unrelated = observeRequests {
      for step in 1...100 {
        var s = step.isMultiple(of: 2) ? running : idle
        s.updatedAt = Double(500 + step)
        host.cache.apply(.sessionSummary(s))
      }
    }
    #expect(unrelated == 0)

    // Changing updatedAt on a waiting session notifies.
    let waitingBump = observeRequests {
      var s = waitMain
      s.updatedAt = 900
      host.cache.apply(.sessionSummary(s))
    }
    #expect(waitingBump == 1)
    #expect(store.sources(in: app).first { $0.sessionId == "wait-1" }?.changedAt == 900)

    // Adding a new waiting session notifies.
    let newWaiting = observeRequests {
      var s = running
      s.permissionCount = 1
      s.attention = .permission
      s.status = .awaitingPermission
      s.updatedAt = 910
      host.cache.apply(.sessionSummary(s))
    }
    #expect(newWaiting == 1)
    #expect(store.sources(in: app).contains { $0.sessionId == "run-1" })

    // Resolving a waiting session notifies.
    let resolvedWaiting = observeRequests {
      var s = waitMain
      s.permissionCount = 0
      s.attention = .none
      s.status = .ready
      s.updatedAt = 920
      host.cache.apply(.sessionSummary(s))
    }
    #expect(resolvedWaiting == 1)
    #expect(!store.sources(in: app).contains { $0.sessionId == "wait-1" })

    // Waiting subagent timestamp update notifies.
    let subUpdate = observeRequests {
      var s = subWaiting
      s.updatedAt = 930
      host.cache.apply(.sessionSummary(s))
    }
    #expect(subUpdate == 1)

    // Waiting child.asking timestamp update notifies.
    let childUpdate = observeRequests {
      var s = childWaiting
      s.updatedAt = 940
      host.cache.apply(.sessionSummary(s))
    }
    #expect(childUpdate == 1)

    // Waiting task update notifies.
    let taskUpdate = observeRequests {
      var nextTask = task
      nextTask.updatedAt = 950
      host.cache.apply(.taskChanged(nextTask))
    }
    #expect(taskUpdate == 1)
    let taskResolved = observeRequests {
      var calmTask = task
      calmTask.needsYou = false
      calmTask.running = true
      calmTask.updatedAt = 951
      host.cache.apply(.taskChanged(calmTask))
    }
    #expect(taskResolved == 1)
    #expect(store.tasks(on: [host]).isEmpty)
  }
}
