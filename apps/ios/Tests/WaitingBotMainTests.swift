import Foundation
import Observation
import Synchronization
import Testing
import YuyuKit

@main struct WaitingBotMainTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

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
final class SessionModel {
  let id: String
  init(id: String) { self.id = id }
  func summaryChanged(_ next: SessionSummary?) {}
  func resolveDeliverableRevealIfReady() {}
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

@Suite struct WaitingBotMainHostSuite {
  private struct LCG {
    var state: UInt64 = 0x123456789ABCDEF
    mutating func next() -> UInt64 {
      state = state &* 6364136223846793005 &+ 1442695040888963407
      return state >> 16
    }
    mutating func int(_ upper: Int) -> Int { Int(next() % UInt64(upper)) }
    mutating func bool() -> Bool { (next() & 1) == 1 }
  }

  private func makeSummary(
    id: String, origin: SessionOrigin, permissionCount: Int, attention: SessionAttention,
    updatedAt: Double, archivedAt: Double? = nil, title: String? = nil
  ) throws -> SessionSummary {
    let archivedField = archivedAt.map { "\($0)" } ?? "null"
    let titleField = title.map { "\"\($0)\"" } ?? "null"
    return try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {"id":"\(id)","agentId":"a","projectPath":"/p","scratch":false,"status":"ready",
         "attention":"\(attention.rawValue)","permissionCount":\(permissionCount),
         "createdAt":1,"updatedAt":\(updatedAt),"origin":"\(origin.rawValue)",
         "missing":false,"archivedAt":\(archivedField),"title":\(titleField)}
        """.utf8))
  }

  private func reference(_ summaries: [String: SessionSummary]) -> [SessionSummary] {
    summaries.values
      .filter { $0.archivedAt == nil && $0.origin == .botMain && $0.waits }
      .sorted { $0.updatedAt != $1.updatedAt ? $0.updatedAt > $1.updatedAt : $0.id < $1.id }
  }

  @Test func hostPublishMaintainsWaitingBotMainAcrossRandomAndLifecycleEvents() throws {
    let host = HostModel()
    var rng = LCG()
    let ids = (0..<30).map { String(format: "s-%02d", $0) }
    let origins: [SessionOrigin] = [.user, .subagent, .botMain, .botWork]

    for step in 1...400 {
      switch rng.int(10) {
      case 0...5:
        let s = try makeSummary(
          id: ids[rng.int(ids.count)], origin: origins[rng.int(origins.count)],
          permissionCount: rng.int(3) == 0 ? rng.int(3) : 0,
          attention: rng.int(4) == 0 ? .permission : .none,
          updatedAt: Double(rng.int(5) * 100),
          archivedAt: rng.int(5) == 0 ? Double(step) : nil,
          title: "s-\(step)")
        host.cache.apply(.sessionSummary(s))
      case 6:
        host.cache.apply(.sessionRemoved(sessionId: ids[rng.int(ids.count)]))
      case 7:
        host.cache.archiveNow(ids[rng.int(ids.count)], subSessions: false, at: Double(step))
      case 8:
        if rng.bool() {
          let changed = try (0..<3).map { _ in
            try makeSummary(
              id: ids[rng.int(ids.count)], origin: origins[rng.int(origins.count)],
              permissionCount: rng.int(3) == 0 ? 1 : 0,
              attention: rng.int(4) == 0 ? .permission : .none,
              updatedAt: Double(rng.int(4) * 100),
              archivedAt: rng.int(5) == 0 ? Double(step) : nil,
              title: "d-\(step)")
          }
          let removed = [ids[rng.int(ids.count)]]
          host.cache.apply(delta: SessionListDelta(revision: step, full: false, changed: changed, removed: removed))
          break
        }
        let batch = try ids.compactMap { id -> SessionSummary? in
          guard rng.bool() else { return nil }
          return try makeSummary(
            id: id, origin: origins[rng.int(origins.count)],
            permissionCount: rng.int(3) == 0 ? 1 : 0,
            attention: rng.int(4) == 0 ? .permission : .none,
            updatedAt: Double(rng.int(4) * 100),
            archivedAt: rng.int(5) == 0 ? Double(step) : nil,
            title: "r-\(step)")
        }
        host.cache.load(sessions: batch, projects: [], agents: [], agentOptions: [])
      default:
        host.cache.closed(.removed)
      }
      #expect(host.waitingBotMainSessions == reference(host.summaries))
    }
  }

  @Test func hostPublishDoesNotNotifyWaitingBotMainOn100UnrelatedUpdates() throws {
    let host = HostModel()
    let botA = try makeSummary(
      id: "bot-a", origin: .botMain, permissionCount: 1, attention: .permission, updatedAt: 100)
    let botB = try makeSummary(
      id: "bot-b", origin: .botMain, permissionCount: 1, attention: .permission, updatedAt: 100)
    let user = try makeSummary(
      id: "user-1", origin: .user, permissionCount: 1, attention: .permission, updatedAt: 200)
    let idleBot = try makeSummary(
      id: "bot-idle", origin: .botMain, permissionCount: 0, attention: .none, updatedAt: 200)
    let archivedBot = try makeSummary(
      id: "bot-arch", origin: .botMain, permissionCount: 1, attention: .permission, updatedAt: 200, archivedAt: 10)
    host.cache.load(sessions: [botB, botA, user, idleBot, archivedBot], projects: [], agents: [], agentOptions: [])
    #expect(host.waitingBotMainSessions.map(\.id) == ["bot-a", "bot-b"])

    func observe(_ mutate: () -> Void) -> Int {
      let fires = Mutex(0)
      withObservationTracking {
        _ = host.waitingBotMainSessions
      } onChange: {
        fires.withLock { $0 += 1 }
      }
      mutate()
      return fires.withLock { $0 }
    }

    let unrelatedFires = observe {
      for i in 1...100 {
        var next = i % 3 == 0 ? user : (i % 3 == 1 ? idleBot : archivedBot)
        next.updatedAt = Double(300 + i)
        host.cache.apply(.sessionSummary(next))
      }
    }
    #expect(unrelatedFires == 0)

    // Identical duplicate update to a waiting bot must not notify.
    #expect(observe {
      host.cache.apply(.sessionSummary(botA))
    } == 0)

    // Non-predicate field change (title) on a waiting bot must notify.
    #expect(observe {
      var renamed = botA
      renamed.title = "Renamed"
      host.cache.apply(.sessionSummary(renamed))
    } == 1)
    #expect(host.waitingBotMainSessions.first?.title == "Renamed")

    // Resolving bot-a notifies once and leaves only bot-b.
    #expect(observe {
      var done = botA
      done.permissionCount = 0
      done.attention = .none
      host.cache.apply(.sessionSummary(done))
    } == 1)
    #expect(host.waitingBotMainSessions.map(\.id) == ["bot-b"])

    // Archiving bot-b notifies once and empties the list.
    #expect(observe {
      host.cache.archiveNow("bot-b", subSessions: false, at: 999)
    } == 1)
    #expect(host.waitingBotMainSessions.isEmpty)
  }
}
