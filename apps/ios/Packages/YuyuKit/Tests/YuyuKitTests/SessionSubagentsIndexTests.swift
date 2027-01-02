import Foundation
import Observation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct SessionSubagentsIndexTests {
  private struct LCG {
    var state: UInt64
    mutating func next() -> UInt64 {
      state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      return state >> 16
    }
    mutating func int(_ upper: Int) -> Int { Int(next() % UInt64(upper)) }
    mutating func bool() -> Bool { (next() & 1) == 1 }
  }

  private func makeSummary(
    id: String,
    parentId: String? = nil,
    origin: SessionOrigin = .user,
    createdAt: Double = 100,
    updatedAt: Double = 100,
    archivedAt: Double? = nil,
    acpSessionId: String? = nil,
    title: String? = nil
  ) throws -> SessionSummary {
    try JSONValue.object([
      "id": .string(id),
      "agentId": "claude-code",
      "projectPath": "/p",
      "scratch": false,
      "title": title.map(JSONValue.string) ?? .null,
      "status": "ready",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": .double(createdAt),
      "updatedAt": .double(updatedAt),
      "parentId": parentId.map(JSONValue.string) ?? .null,
      "origin": .string(origin.rawValue),
      "description": nil,
      "missing": false,
      "archivedAt": archivedAt.map(JSONValue.double) ?? .null,
      "acpSessionId": acpSessionId.map(JSONValue.string) ?? .null,
    ]).decode()
  }

  /// Exact reference copy of the legacy full-dictionary `HostModel.subSessionList(of:)`.
  private func referenceSubSessionList(
    of sessionId: String,
    in summaries: [String: SessionSummary]
  ) -> [SessionSummary] {
    let children = Dictionary(grouping: summaries.values.filter { $0.parentId != nil && $0.archivedAt == nil }) {
      $0.parentId ?? ""
    }
    var seen: Set<String> = [sessionId]
    func below(_ id: String) -> [SessionSummary] {
      (children[id] ?? []).flatMap { child -> [SessionSummary] in
        guard seen.insert(child.id).inserted else { return [] }
        return child.origin == .subagent ? below(child.id) : [child] + below(child.id)
      }
    }
    let own = (children[sessionId] ?? []).filter { $0.origin == .subagent }
    return (below(sessionId) + own).sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
  }

  @Test func indexedSubsessionLookupsMatchFullTableAcross100RandomTrees() throws {
    let origins: [SessionOrigin] = [.user, .subagent, .botWork, .task, .routine]
    for seed in UInt64(1)...100 {
      var rng = LCG(state: seed &* 0x9E37_79B9_7F4A_7C15)
      let ids = (0..<18).map { String(format: "s-%02d", $0) }
      var summaries: [String: SessionSummary] = [:]
      for (idx, id) in ids.enumerated() {
        let parentId: String? =
          if idx == 0 || rng.int(4) == 0 {
            nil
          } else if rng.int(16) == 0 {
            id  // Self-parent edge case.
          } else {
            ids[rng.int(idx)]
          }
        let origin = origins[rng.int(origins.count)]
        let archived: Double? = rng.int(5) == 0 ? 500 : nil
        // Deliberately repeat createdAt timestamps to verify deterministic (createdAt, id) tie-breaking.
        let createdAt = Double(rng.int(5) * 100)
        summaries[id] = try makeSummary(
          id: id, parentId: parentId, origin: origin, createdAt: createdAt, archivedAt: archived)
      }

      let snapshot = summaries
      let built = HomeTreeBuilder.build(summaries: snapshot, tasks: [:], projects: [])
      let index = built.index

      for id in ids {
        #expect(
          SessionSubagents.directSubagents(of: id, index: index, summary: { snapshot[$0] })
            == SessionSubagents.directSubagents(of: id, in: snapshot),
          "directSubagents mismatch on seed \(seed) for \(id)"
        )
        #expect(
          SessionSubagents.allSubagents(of: id, index: index, summary: { snapshot[$0] })
            == SessionSubagents.allSubagents(of: id, in: snapshot),
          "allSubagents mismatch on seed \(seed) for \(id)"
        )
        #expect(
          SessionSubagents.childSessions(of: id, index: index, summary: { snapshot[$0] })
            == SessionSubagents.childSessions(of: id, in: snapshot),
          "childSessions mismatch on seed \(seed) for \(id)"
        )
        #expect(
          SessionSubagents.subSessionList(of: id, index: index, summary: { snapshot[$0] })
            == referenceSubSessionList(of: id, in: snapshot),
          "subSessionList mismatch on seed \(seed) for \(id)"
        )
      }
    }
  }

  @Test func indexedLookupsIgnoreUnrelatedSessionUpdatesAndReactToStructuralOrChildChanges() throws {
    let store = IndexedSubSessionsStore()
    let root = try makeSummary(id: "root", origin: .user, createdAt: 10)
    let sub = try makeSummary(id: "sub-1", parentId: "root", origin: .subagent, createdAt: 20)
    let child = try makeSummary(id: "child-1", parentId: "sub-1", origin: .user, createdAt: 30)
    let unrelated = try makeSummary(id: "other", origin: .user, createdAt: 40)
    store.load([root, sub, child, unrelated])

    func observe(_ mutate: () -> Void) -> Int {
      let fires = Mutex(0)
      withObservationTracking {
        _ = store.subSessionList(of: "root")
      } onChange: {
        fires.withLock { $0 += 1 }
      }
      mutate()
      return fires.withLock { $0 }
    }

    // 100 updates to an unrelated session must not notify observers of root's sub-sessions.
    let unrelatedFires = observe {
      for step in 1...100 {
        var next = unrelated
        next.updatedAt = Double(100 + step)
        store.apply(.sessionSummary(next))
      }
    }
    #expect(unrelatedFires == 0)

    // Updating a direct child or sub-agent under root notifies.
    let childUpdateFires = observe {
      var next = child
      next.updatedAt = 900
      store.apply(.sessionSummary(next))
    }
    #expect(childUpdateFires == 1)

    // Reparenting a session under root updates homeIndex and notifies.
    let reparentFires = observe {
      var moved = unrelated
      moved.parentId = "root"
      store.apply(.sessionSummary(moved))
    }
    #expect(reparentFires == 1)
    #expect(store.subSessionList(of: "root").map(\.id) == ["sub-1", "child-1", "other"])
  }

  @Test func swarmConversationResolutionCacheRescansOnlyWhenRosterOrAcpIdsChange() {
    var cache = SwarmConversationResolutionCache()
    var scanCount = 0
    var table: [String: String] = ["conv-a": "sess-a", "conv-b": "sess-b"]

    let roster1 = [
      SwarmMember(name: "coordinator", conversationId: "conv-coord", role: .coordinator),
      SwarmMember(name: "worker-a", conversationId: "conv-a", role: .worker),
      SwarmMember(name: "worker-b", conversationId: "conv-b", role: .worker),
    ]

    func lookup(_ convId: String, members: [SwarmMember], gen: Int) -> String? {
      cache.resolve(conversationId: convId, members: members, acpGeneration: gen) { wanted in
        scanCount += 1
        var out: [String: String] = [:]
        for id in wanted {
          if let sid = table[id] { out[id] = sid }
        }
        return out
      }
    }

    // First lookup triggers one scan covering the whole roster.
    let firstA = lookup("conv-a", members: roster1, gen: 1)
    #expect(firstA == "sess-a")
    #expect(scanCount == 1)

    // Repeated lookups for any member in the same roster + generation perform 0 scans.
    for _ in 0..<100 {
      let hitA = lookup("conv-a", members: roster1, gen: 1)
      let hitB = lookup("conv-b", members: roster1, gen: 1)
      let hitMissing = lookup("conv-missing", members: roster1, gen: 1)
      #expect(hitA == "sess-a")
      #expect(hitB == "sess-b")
      #expect(hitMissing == nil)
    }
    #expect(scanCount == 1)

    // Bumping acpGeneration (e.g. a session's acpSessionId changed) invalidates and rescans once.
    table["conv-b"] = "sess-b-v2"
    let gen2B = lookup("conv-b", members: roster1, gen: 2)
    #expect(gen2B == "sess-b-v2")
    #expect(scanCount == 2)
    let gen2A = lookup("conv-a", members: roster1, gen: 2)
    #expect(gen2A == "sess-a")
    #expect(scanCount == 2)

    // Changing the member roster invalidates and rescans once.
    table["conv-c"] = "sess-c"
    let roster2 = roster1 + [SwarmMember(name: "worker-c", conversationId: "conv-c", role: .worker)]
    let roster2C = lookup("conv-c", members: roster2, gen: 2)
    #expect(roster2C == "sess-c")
    #expect(scanCount == 3)
    let roster2A = lookup("conv-a", members: roster2, gen: 2)
    #expect(roster2A == "sess-a")
    #expect(scanCount == 3)

    // Reset forces a fresh scan on next call.
    cache.reset()
    let afterResetA = lookup("conv-a", members: roster2, gen: 2)
    #expect(afterResetA == "sess-a")
    #expect(scanCount == 4)
  }
}

@Observable fileprivate final class IndexedSubSessionsStore {
  @ObservationIgnored private var cache = HostCache()
  @ObservationIgnored private var summaryRevision = 0
  private(set) var summaries: [String: SessionSummary] = [:]
  @ObservationIgnored private var byId: [String: Slot] = [:]
  private(set) var homeIndex = HomeTreeIndex()

  @Observable fileprivate final class Slot {
    var value: SessionSummary?
    init(_ value: SessionSummary?) { self.value = value }
  }

  func load(_ sessions: [SessionSummary]) {
    cache.load(sessions: sessions, projects: [], agents: [], agentOptions: [])
    publish()
  }

  func apply(_ event: HostEvent) {
    cache.apply(event)
    publish()
  }

  func summary(_ id: String) -> SessionSummary? {
    if let slot = byId[id] { return slot.value }
    let slot = Slot(cache.summaries[id])
    byId[id] = slot
    return slot.value
  }

  func subSessionList(of sessionId: String) -> [SessionSummary] {
    SessionSubagents.subSessionList(of: sessionId, index: homeIndex, summary: { summary($0) })
  }

  private func publish() {
    guard cache.summaryRevision != summaryRevision else { return }
    let changed = cache.changedSessions(since: summaryRevision)
    summaryRevision = cache.summaryRevision
    let before = summaries
    summaries = cache.summaries
    var moved = false
    for id in changed ?? Set(before.keys).union(summaries.keys) where before[id] != summaries[id] {
      if let slot = byId[id] { slot.value = summaries[id] }
      if HomeTreeIndex.moves(before[id], summaries[id]) { moved = true }
    }
    if moved {
      let next = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: []).index
      if homeIndex != next { homeIndex = next }
    }
  }
}
