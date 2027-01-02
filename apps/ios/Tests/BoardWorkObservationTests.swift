import Foundation
import Observation
import Synchronization
import Testing
import YuyuKit

@main struct BoardWorkObservationTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

enum HostSignal: Hashable { case online, offline }
struct HomeNode: Equatable {}
struct HomeGroups: Equatable {
  var needsYou: [HomeNode] = []
  init(_ nodes: [HomeNode] = []) {}
}
struct HomeTotals { init(_ nodes: [HomeNode] = []) {} }
final class ReadAheadStub {
  func changed(from: SessionSummary, to: SessionSummary) {}
  func update() {}
}
final class AppStub {
  func retryDeferredBotShares() {}
}
final class FakeScreens {
  var watched: Set<String> = ["p"]
  func isWatched(_ id: String) -> Bool { watched.contains(id) }
}

@Observable
final class HostModel {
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
  private(set) var gaps: [HostList: HostListGap] = [:]
  private(set) var cachedAt: Date?
  private(set) var signal: HostSignal = .online
  private(set) var boardConnecting = false
  @ObservationIgnored let screens = FakeScreens()
  @ObservationIgnored var sessionModels: [String: SessionModel] = [:]
  @ObservationIgnored var readAhead: ReadAheadStub?
  @ObservationIgnored weak var app: AppStub?

  private static func publish(
    _ next: [String: BotRequest], before: [String: BotRequest], into slots: ObservedByKey<String, BotRequest>
  ) {
    for id in Set(before.keys).union(next.keys) where before[id] != next[id] { slots[id] = next[id] }
  }

  private func syncBotAvatarCache(botId: String, before: BotView?, after: BotView?) {}
  private func countPermissions(_ ids: Set<String>, before: [String: SessionSummary], whole: Bool) {}
  private func readClock() {}
  private func buildHomeTree() -> (nodes: [HomeNode], index: HomeTreeIndex) {
    let built = HomeTreeBuilder.build(summaries: summaries, tasks: tasks, projects: projects)
    return (built.nodes.map { _ in HomeNode() }, built.index)
  }
  private func buildHomeParents(of ids: Set<String>) {}
  private func setHomeTotals(_ totals: HomeTotals) {}
}

@Observable
final class SessionModel {
  unowned let host: HostModel
  let id: String
  private(set) var session: SessionView?
  private(set) var hasSwarm = false
  private var swarmMembers: [SwarmMember] = []
  private(set) var cachedAt: Date?
  private(set) var retryingSnapshot = false
  private var needsRead = false
  private var awaitingSnapshot = false

  init(host: HostModel, id: String) {
    self.host = host
    self.id = id
  }

  func summaryChanged(_ next: SessionSummary?) {}
  func resolveDeliverableRevealIfReady() {}
}

@Observable
final class SuggestionCards {
  let host: HostModel
  let sessionId: String

  init(host: HostModel, sessionId: String) {
    self.host = host
    self.sessionId = sessionId
  }
}

@Suite struct BoardWorkObservationSuite {
  private func makeSummary(
    _ id: String, origin: String = "user", parent: String? = nil, status: String = "running",
    updatedAt: Double = 10, createdAt: Double = 1
  ) throws -> SessionSummary {
    let parentField = parent.map { "\"\($0)\"" } ?? "null"
    return try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"\(id)","agentId":"a","projectPath":"/p","scratch":false,"status":"\(status)","attention":"none",
         "permissionCount":0,"createdAt":\(createdAt),"updatedAt":\(updatedAt),"origin":"\(origin)",
         "missing":false,"parentId":\(parentField)}
        """.utf8))
  }

  @Test func boardWorkTracksOnlyOwnTreeAndStructureChanges() throws {
    let host = HostModel()
    let model = SessionModel(host: host, id: "p")
    host.sessionModels["p"] = model

    let root = try makeSummary("p", origin: "user", status: "running", updatedAt: 10)
    let other = try makeSummary("other", origin: "user", status: "running", updatedAt: 10)
    let child = try makeSummary("c1", origin: "subagent", parent: "p", status: "running", updatedAt: 10)
    let grand = try makeSummary("g1", origin: "subagent", parent: "c1", status: "running", updatedAt: 10)

    host.cache.load(sessions: [root, other, child, grand], projects: [], agents: [], agentOptions: [])

    func observe(_ mutate: () -> Void) -> Int {
      let fires = Mutex(0)
      withObservationTracking {
        _ = model.boardWork
      } onChange: {
        fires.withLock { $0 += 1 }
      }
      mutate()
      return fires.withLock { $0 }
    }

    // 100 updates to unrelated sessions must fire 0 times.
    let unrelated = observe {
      for i in 1...100 {
        var u = other
        u.updatedAt = Double(100 + i)
        u.status = i.isMultiple(of: 2) ? .ready : .running
        host.cache.apply(.sessionSummary(u))
      }
    }
    #expect(unrelated == 0)

    // Own, child, and grandchild updates each fire.
    #expect(observe {
      var u = root
      u.updatedAt = 500
      host.cache.apply(.sessionSummary(u))
    } == 1)

    #expect(observe {
      var u = child
      u.updatedAt = 501
      host.cache.apply(.sessionSummary(u))
    } == 1)

    #expect(observe {
      var u = grand
      u.updatedAt = 502
      host.cache.apply(.sessionSummary(u))
    } == 1)

    // Adding a new subagent and a new grandchild both fire.
    let child2 = try makeSummary("c2", origin: "subagent", parent: "p", status: "running", updatedAt: 600, createdAt: 2)
    #expect(observe {
      host.cache.apply(.sessionSummary(child2))
    } == 1)
    #expect(model.boardWork.runningAgents.map(\.id).contains("c2"))

    let grand2 = try makeSummary("g2", origin: "subagent", parent: "c2", status: "running", updatedAt: 601, createdAt: 3)
    #expect(observe {
      host.cache.apply(.sessionSummary(grand2))
    } == 1)
    #expect(model.boardWork.runningAgents.map(\.id).contains("g2"))

    // Removing a subagent fires and clears summaryById to nil.
    #expect(observe {
      host.cache.apply(.sessionRemoved(sessionId: "g2"))
    } == 1)
    #expect(host.summary("g2") == nil)
    #expect(!model.boardWork.runningAgents.map(\.id).contains("g2"))

    // Full list replacement removing c2 also fires and clears summaryById to nil.
    #expect(observe {
      host.cache.load(sessions: [root, other, child, grand], projects: [], agents: [], agentOptions: [])
    } == 1)
    #expect(host.summary("c2") == nil)
    #expect(!model.boardWork.runningAgents.map(\.id).contains("c2"))

    // Archiving a child subagent fires and drops it from boardWork.
    #expect(observe {
      host.cache.archiveNow("c1", subSessions: false, at: 700)
    } == 1)
    #expect(!model.boardWork.runningAgents.map(\.id).contains("c1"))

    // Forgetting device on close clears summaryById to nil and fires.
    #expect(observe {
      host.cache.closed(.removed)
    } == 1)
    #expect(host.summary("p") == nil)
    #expect(host.summary("c1") == nil)
    #expect(host.summary("other") == nil)
  }

  private func makeDoneTask(id: String, source: String, endedAt: Double) throws -> TaskSummary {
    try JSONDecoder().decode(
      TaskSummary.self,
      from: Data(
        """
        {"id":"\(id)","projectPath":"/p","title":"Done task","workflowId":"wf","workflowName":"WF",
         "status":"done","steps":[],"needsYou":false,"error":false,"running":false,"agents":[],
         "unread":false,"createdAt":1,"updatedAt":\(endedAt),"endedAt":\(endedAt),
         "from":{"sessionId":"\(source)"}}
        """.utf8))
  }

  @Test func runningTaskIgnoresUnrelatedAndTracksAncestryArchiveChanges() throws {
    let host = HostModel()
    let root = try makeSummary("p", origin: "user", status: "ready", updatedAt: 10)
    let child = try makeSummary("c1", origin: "subagent", parent: "p", status: "ready", updatedAt: 10)
    let grand = try makeSummary("g1", origin: "subagent", parent: "c1", status: "ready", updatedAt: 10)
    let other = try makeSummary("other", origin: "user", status: "running", updatedAt: 10)
    let doneTask = try makeDoneTask(id: "t-done", source: "g1", endedAt: 1000)

    host.cache.load(sessions: [root, child, grand, other], projects: [], agents: [], agentOptions: [])
    host.cache.load(tasks: [doneTask])

    let suggestions = SuggestionCards(host: host, sessionId: "g1")
    #expect(suggestions.runningTask == nil)
    #expect(host.archivedAt("g1") == nil)

    func observe(_ mutate: () -> Void) -> Int {
      let fires = Mutex(0)
      withObservationTracking {
        _ = suggestions.runningTask
      } onChange: {
        fires.withLock { $0 += 1 }
      }
      mutate()
      return fires.withLock { $0 }
    }

    // 100 updates to an unrelated session must never wake runningTask.
    let unrelated = observe {
      for i in 1...100 {
        var u = other
        u.updatedAt = Double(100 + i)
        u.status = i.isMultiple(of: 2) ? .ready : .running
        host.cache.apply(.sessionSummary(u))
      }
    }
    #expect(unrelated == 0)

    // Archiving and unarchiving self wakes runningTask and matches HomeTreeBuilder.archivedAt.
    #expect(observe {
      var archived = grand
      archived.archivedAt = 500
      host.cache.apply(.sessionSummary(archived))
    } == 1)
    #expect(host.archivedAt("g1") == 500)
    #expect(host.archivedAt("g1") == HomeTreeBuilder.archivedAt("g1", summaries: host.summaries))
    #expect(suggestions.runningTask?.id == "t-done")

    #expect(observe {
      host.cache.apply(.sessionSummary(grand))
    } == 1)
    #expect(host.archivedAt("g1") == nil)
    #expect(suggestions.runningTask == nil)

    // Archiving and unarchiving parent wakes runningTask.
    #expect(observe {
      var archived = child
      archived.archivedAt = 600
      host.cache.apply(.sessionSummary(archived))
    } == 1)
    #expect(host.archivedAt("g1") == 600)
    #expect(host.archivedAt("g1") == HomeTreeBuilder.archivedAt("g1", summaries: host.summaries))
    #expect(suggestions.runningTask?.id == "t-done")

    #expect(observe {
      host.cache.apply(.sessionSummary(child))
    } == 1)
    #expect(host.archivedAt("g1") == nil)
    #expect(suggestions.runningTask == nil)

    // Archiving and unarchiving grandparent wakes runningTask.
    #expect(observe {
      var archived = root
      archived.archivedAt = 700
      host.cache.apply(.sessionSummary(archived))
    } == 1)
    #expect(host.archivedAt("g1") == 700)
    #expect(host.archivedAt("g1") == HomeTreeBuilder.archivedAt("g1", summaries: host.summaries))
    #expect(suggestions.runningTask?.id == "t-done")

    #expect(observe {
      host.cache.apply(.sessionSummary(root))
    } == 1)
    #expect(host.archivedAt("g1") == nil)
    #expect(suggestions.runningTask == nil)

    // Parent cycles must terminate and match HomeTreeBuilder.archivedAt.
    let cycA = try makeSummary("cyc-a", origin: "subagent", parent: "cyc-b", status: "ready", updatedAt: 10)
    let cycB = try makeSummary("cyc-b", origin: "subagent", parent: "cyc-a", status: "ready", updatedAt: 10)
    host.cache.apply(.sessionSummary(cycA))
    host.cache.apply(.sessionSummary(cycB))
    #expect(host.archivedAt("cyc-a") == nil)
    #expect(host.archivedAt("cyc-a") == HomeTreeBuilder.archivedAt("cyc-a", summaries: host.summaries))
  }
}
