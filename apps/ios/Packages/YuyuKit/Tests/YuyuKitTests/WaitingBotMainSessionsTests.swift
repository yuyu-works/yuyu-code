import Foundation
import Observation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct WaitingBotMainSessionsTests {
  private struct LCG {
    var state: UInt64 = 0x5DEECE66D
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

  @Test func randomizedUpdatesMatchReferenceAndKeepStableTieBreaking() throws {
    let store = WaitingBotMainTestStore()
    var rng = LCG()
    let ids = (0..<24).map { String(format: "s-%02d", $0) }
    let origins: [SessionOrigin] = [.user, .subagent, .botMain, .botWork]

    for step in 1...400 {
      let action = rng.int(10)
      switch action {
      case 0...5:
        // Single summary upsert
        let id = ids[rng.int(ids.count)]
        let origin = origins[rng.int(origins.count)]
        let perms = rng.int(3) == 0 ? rng.int(3) : 0
        let attn: SessionAttention = rng.int(4) == 0 ? .permission : .none
        let archived: Double? = rng.int(5) == 0 ? Double(step) : nil
        // Deliberately repeat timestamps to stress tie-breaking by id.
        let updatedAt = Double(rng.int(6) * 100)
        let s = try makeSummary(
          id: id, origin: origin, permissionCount: perms, attention: attn,
          updatedAt: updatedAt, archivedAt: archived, title: "t-\(step)")
        store.apply(.sessionSummary(s))
      case 6:
        // Remove session
        let id = ids[rng.int(ids.count)]
        store.apply(.sessionRemoved(sessionId: id))
      case 7:
        // Optimistic archive
        let id = ids[rng.int(ids.count)]
        store.archiveNow(id, at: Double(step))
      case 8:
        // Incremental delta or full reload / account switch replacement
        if rng.bool() {
          let changed = try (0..<3).map { _ in
            try makeSummary(
              id: ids[rng.int(ids.count)], origin: origins[rng.int(origins.count)],
              permissionCount: rng.int(3) == 0 ? 1 : 0,
              attention: rng.int(4) == 0 ? .permission : .none,
              updatedAt: Double(rng.int(4) * 100),
              archivedAt: rng.int(5) == 0 ? Double(step) : nil,
              title: "delta-\(step)")
          }
          let removed = [ids[rng.int(ids.count)]]
          store.applyDelta(SessionListDelta(revision: step, full: false, changed: changed, removed: removed))
          break
        }
        var batch: [SessionSummary] = []
        for id in ids where rng.bool() {
          let s = try makeSummary(
            id: id, origin: origins[rng.int(origins.count)],
            permissionCount: rng.int(3) == 0 ? 1 : 0,
            attention: rng.int(4) == 0 ? .permission : .none,
            updatedAt: Double(rng.int(4) * 100),
            archivedAt: rng.int(5) == 0 ? Double(step) : nil,
            title: "reload-\(step)")
          batch.append(s)
        }
        store.replaceAll(batch)
      default:
        // Connection closed forgetting device (reset)
        store.closeRemoved()
      }
      #expect(store.waitingBotMainSessions == reference(store.summaries))
    }
  }

  @Test func observationIgnoresUnrelatedUpdates() throws {
    let store = WaitingBotMainTestStore()
    let waitingBot = try makeSummary(
      id: "bot-w", origin: .botMain, permissionCount: 1, attention: .permission, updatedAt: 50)
    let idleBot = try makeSummary(
      id: "bot-idle", origin: .botMain, permissionCount: 0, attention: .none, updatedAt: 40)
    let userSession = try makeSummary(
      id: "user-1", origin: .user, permissionCount: 1, attention: .permission, updatedAt: 60)
    store.replaceAll([waitingBot, idleBot, userSession])
    #expect(store.waitingBotMainSessions.map(\.id) == ["bot-w"])

    let fires = Mutex(0)
    withObservationTracking {
      _ = store.waitingBotMainSessions
    } onChange: {
      fires.withLock { $0 += 1 }
    }

    for i in 1...100 {
      var u = i.isMultiple(of: 2) ? userSession : idleBot
      u.updatedAt = Double(100 + i)
      store.apply(.sessionSummary(u))
    }
    #expect(fires.withLock { $0 } == 0)
  }
}

@Observable private final class WaitingBotMainTestStore {
  @ObservationIgnored private var cache = HostCache()
  @ObservationIgnored private var summaryRevision = 0
  private(set) var summaries: [String: SessionSummary] = [:]
  private(set) var waitingBotMainSessions: [SessionSummary] = []

  func apply(_ event: HostEvent) {
    cache.apply(event)
    publish()
  }

  func archiveNow(_ id: String, at: Double) {
    cache.archiveNow(id, subSessions: false, at: at)
    publish()
  }

  func applyDelta(_ delta: SessionListDelta) {
    cache.apply(delta: delta)
    publish()
  }

  func replaceAll(_ sessions: [SessionSummary]) {
    cache.load(sessions: sessions, projects: [], agents: [], agentOptions: [])
    publish()
  }

  func closeRemoved() {
    cache.closed(.removed)
    publish()
  }

  private func publish() {
    guard cache.summaryRevision != summaryRevision else { return }
    let changed = cache.changedSessions(since: summaryRevision)
    summaryRevision = cache.summaryRevision
    let before = summaries
    summaries = cache.summaries
    var touched = false
    for id in changed ?? Set(before.keys).union(summaries.keys) where before[id] != summaries[id] {
      if WaitingBotMainSessions.matches(before[id]) || WaitingBotMainSessions.matches(summaries[id]) {
        touched = true
      }
    }
    if touched {
      let next = WaitingBotMainSessions.list(in: summaries)
      if waitingBotMainSessions != next { waitingBotMainSessions = next }
    }
  }
}
