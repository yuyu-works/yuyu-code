import Foundation
import Testing

@testable import YuyuKit

private let testSession: JSONObject = [
  "id": "s1", "agentId": "claude-code", "projectPath": "/tmp/project", "acpSessionId": "acp-1", "status": "running",
  "title": nil, "config": [], "commands": [], "usage": nil, "error": nil, "turnStartedAt": nil, "turnStartUsed": nil,
  "createdAt": 1, "updatedAt": 1, "parentId": nil, "origin": "user", "subagent": nil, "routine": nil, "queue": [],
  "queuePaused": false,
]

private func startsTurn(_ entry: ThreadEntry) -> Bool {
  if case .user(let user) = entry { user.approval != true } else { false }
}

private func makeTurns() -> ThreadTurns<String, TurnEntrySummary> {
  ThreadTurns(
    starts: startsTurn,
    make: { entries, _ in
      (entries.map(\.id), TurnEntrySummary(entries))
    },
    facts: { TurnEntrySummary($0) }
  )
}

/// Exact copy of the pre-optimization full-table scans from `SessionModel.entriesChanged(edit:)`,
/// used as the ground-truth oracle for every test step.
private func fullTableReference(
  entries: [ThreadEntry],
  turnRanges: [Range<Int>]
) -> ThreadEntrySummary {
  let decision = entries.lazy.compactMap { entry -> DecisionEntry? in
    if case .decision(let decision) = entry, decision.isBlockingWaiting { decision } else { nil }
  }.first
  let plan = TurnPlan(entries)
  let editable = Rewind.editableOwnPromptIds(in: entries)
  let lastUser = Rewind.lastUserEntryId(in: entries)
  let lastEnd = Rewind.lastTurnEndId(in: entries)
  var overtaken: Set<String> = []
  for (before, turn) in zip(turnRanges, turnRanges.dropFirst()) {
    guard case .user(let user) = entries[turn.lowerBound], user.steered == true else { continue }
    let end = entries[before].last { if case .turnEnd = $0 { true } else { false } }
    if let end { overtaken.insert(end.id) }
  }
  let hasActiveSshLease = entries.contains {
    if case .sshAccess(let ask) = $0 { return ask.activeLeaseId != nil }
    return false
  }
  return ThreadEntrySummary(
    waitingDecision: decision,
    latestPlan: plan,
    editableOwnPromptIds: editable,
    lastTurnUserId: lastUser,
    lastTurnEndId: lastEnd,
    overtakenEndIds: overtaken,
    hasActiveSshLease: hasActiveSshLease
  )
}

private func userJSON(
  _ id: String,
  steered: Bool? = nil,
  approval: Bool? = nil,
  kettu: Bool? = nil,
  fromSession: String? = nil
) -> JSONObject {
  var obj: JSONObject = [
    "kind": "user",
    "id": .string(id),
    "content": .array([.object(["type": "text", "text": .string("Prompt \(id)")])]),
  ]
  if let steered { obj["steered"] = .bool(steered) }
  if let approval { obj["approval"] = .bool(approval) }
  if let kettu { obj["kettu"] = .bool(kettu) }
  if let fromSession {
    obj["from"] = .object(["sessionId": .string(fromSession), "title": "Peer"])
  }
  return obj
}

private func agentJSON(_ id: String, text: String = "Hello", streaming: Bool = true) -> JSONObject {
  [
    "kind": "agent",
    "id": .string(id),
    "markdown": .string(text),
    "attachments": [],
    "streaming": .bool(streaming),
  ]
}

private func toolJSON(_ id: String, step: Int = 0) -> JSONObject {
  [
    "kind": "tool",
    "id": .string(id),
    "title": .string("Read file-\(step).swift"),
    "toolKind": "read",
    "status": "completed",
    "content": [],
    "locations": [],
    "permission": nil,
    "permissionResult": nil,
    "rawInput": nil,
  ]
}

private func planJSON(_ id: String, statuses: [String] = ["completed", "in_progress", "pending"]) -> JSONObject {
  let items = statuses.enumerated().map { idx, status in
    JSONValue.object([
      "content": .string("Step \(idx + 1)"),
      "priority": "medium",
      "status": .string(status),
    ])
  }
  return ["kind": "plan", "id": .string(id), "items": .array(items)]
}

private func decisionJSON(
  _ id: String,
  blocking: Bool,
  status: String
) -> JSONObject {
  [
    "kind": "decision",
    "id": .string(id),
    "title": .string("Choose \(id)"),
    "blocking": .bool(blocking),
    "status": .string(status),
    "options": .array([
      .object(["id": "a", "label": "Option A", "summary": "Summary A"]),
      .object(["id": "b", "label": "Option B", "summary": "Summary B"]),
    ]),
  ]
}

private func takeoverJSON(_ id: String, turns: Int = 1) -> JSONObject {
  [
    "kind": "takeover",
    "id": .string(id),
    "agentId": "codex",
    "turns": .int(turns),
  ]
}

private func turnEndJSON(_ id: String, stopReason: String = "end_turn") -> JSONObject {
  [
    "kind": "turn_end",
    "id": .string(id),
    "stopReason": .string(stopReason),
    "durationMs": 1200,
  ]
}

private func sshAccessJSON(_ id: String, outcome: JSONValue?) -> JSONObject {
  [
    "kind": "ssh_access",
    "id": .string(id),
    "targets": [],
    "requestedLevel": "read",
    "reason": "Inspect logs",
    "defaultDurationMinutes": 15,
    "expiresAt": 0,
    "outcome": outcome ?? .null,
  ]
}

private func sshGrantedOutcome(leaseId: String, revoked: Bool? = nil) -> JSONValue {
  var obj: JSONObject = [
    "kind": "granted",
    "leaseId": .string(leaseId),
    "level": "read",
    "durationMinutes": 15,
  ]
  if let revoked { obj["revoked"] = .bool(revoked) }
  return .object(obj)
}

private struct SplitMix64 {
  var state: UInt64

  init(seed: UInt64) {
    self.state = seed &+ 0x9E37_79B9_7F4A_7C15
  }

  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }

  mutating func int(_ upperBound: Int) -> Int {
    precondition(upperBound > 0)
    return Int(next() % UInt64(upperBound))
  }

  mutating func bool() -> Bool {
    (next() & 1) == 1
  }
}

@Suite struct TurnEntrySummaryTests {
  @Test func edgeCasesMatchFullTableOnEagerAndLazyTurns() throws {
    // Covers: multiple decisions in one turn, plan followed by approval user vs steered user,
    // takeover clearing earlier own prompts, steered turn overtaking previous turn's last turn_end,
    // granted vs revoked SSH leases, and facts-only waiting turns.
    let entries: [JSONObject] = [
      userJSON("u1"),
      decisionJSON("d-nonblock", blocking: false, status: "waiting"),
      decisionJSON("d-answered", blocking: true, status: "answered"),
      decisionJSON("d-first", blocking: true, status: "waiting"),
      decisionJSON("d-second", blocking: true, status: "waiting"),
      planJSON("p1"),
      turnEndJSON("e1a"),
      turnEndJSON("e1b"),
      userJSON("u-steer", steered: true),
      sshAccessJSON("ssh-revoked", outcome: sshGrantedOutcome(leaseId: "lease-0", revoked: true)),
      takeoverJSON("tk1", turns: 1),
      userJSON("u2"),
      planJSON("p2"),
      userJSON("u-approval", approval: true),
      turnEndJSON("e2"),
      userJSON("u-optimistic", steered: nil, approval: nil),
      sshAccessJSON("ssh-active", outcome: sshGrantedOutcome(leaseId: "lease-1", revoked: false)),
    ]
    var thread = try ThreadState(snapshot: SessionSnapshot(session: testSession, entries: entries, seq: 0))

    var eager = makeTurns()
    eager.read(thread)
    var lazy = makeTurns()
    lazy.read(thread, rowsForLast: 4)
    #expect(lazy.waiting > 0)

    let oracle = fullTableReference(entries: eager.entries, turnRanges: eager.turns.map(\.entries))
    let eagerMerged = ThreadEntrySummary.merge(eager.turns, summary: \.facts)
    let lazyMerged = ThreadEntrySummary.merge(lazy.turns, summary: \.facts)

    #expect(eagerMerged == oracle)
    #expect(lazyMerged == oracle)
    #expect(eager.entries.contains { if case .decision = $0 { true } else { false } })
    #expect(eager.entries.contains { if case .sshAccess = $0 { true } else { false } })
    #expect(eagerMerged.waitingDecision?.id == "d-first")
    #expect(eagerMerged.latestPlan?.plan.id == "p2")
    #expect(eagerMerged.latestPlan?.isLatestTurns == false)
    #expect(eagerMerged.editableOwnPromptIds == ["u2", "u-optimistic"])
    #expect(eagerMerged.lastTurnUserId == "u-optimistic")
    #expect(eagerMerged.lastTurnEndId == "e2")
    #expect(eagerMerged.overtakenEndIds == ["e1b"])
    #expect(eagerMerged.hasActiveSshLease == true)

    // Update a decision inside a waiting turn (facts-only path): resolving d-first exposes d-second.
    try thread.apply([.entryUpdate(id: "d-first", changes: ["status": "answered"])])
    eager.update(thread, changed: ["d-first"])
    lazy.update(thread, changed: ["d-first"])
    #expect(lazy.waiting > 0)

    let oracleAfter = fullTableReference(entries: eager.entries, turnRanges: eager.turns.map(\.entries))
    #expect(ThreadEntrySummary.merge(eager.turns, summary: \.facts) == oracleAfter)
    #expect(ThreadEntrySummary.merge(lazy.turns, summary: \.facts) == oracleAfter)
    #expect(oracleAfter.waitingDecision?.id == "d-second")

    // Clearing the thread resets all seven outputs to empty/nil/false.
    eager.read(nil)
    lazy.read(nil)
    let emptyOracle = fullTableReference(entries: [], turnRanges: [])
    #expect(ThreadEntrySummary.merge(eager.turns, summary: \.facts) == emptyOracle)
    #expect(ThreadEntrySummary.merge(lazy.turns, summary: \.facts) == emptyOracle)
  }

  @Test func randomized300SeedsMatchFullTableOnEveryStep() throws {
    for seed in UInt64(1)...300 {
      var rng = SplitMix64(seed: seed)
      var nextId = 0
      var usedStartedOptimistic = false
      func makeId(_ prefix: String) -> String {
        nextId += 1
        return "\(prefix)-\(seed)-\(nextId)"
      }

      func randomEntry() -> JSONObject {
        switch rng.int(16) {
        case 0...2:
          return userJSON(makeId("u"))
        case 3:
          return userJSON(makeId("us"), steered: true)
        case 4:
          return userJSON(makeId("ua"), steered: rng.int(4) == 0 ? true : nil, approval: true)
        case 5:
          return userJSON(makeId("uf"), fromSession: "peer-1")
        case 6:
          return userJSON(makeId("uk"), kettu: true)
        case 7:
          let id: String
          if !usedStartedOptimistic && rng.bool() {
            usedStartedOptimistic = true
            id = Rewind.startedOptimisticEntryId
          } else {
            nextId += 1
            id = "\(PendingOptimisticSend.idPrefix)\(seed)-\(nextId)"
          }
          return userJSON(id)
        case 8...9:
          return agentJSON(makeId("a"), text: "Hi", streaming: rng.bool())
        case 10:
          return planJSON(makeId("p"), statuses: rng.bool() ? ["completed", "in_progress"] : ["pending"])
        case 11:
          let statuses = ["waiting", "answered", "withdrawn"]
          return decisionJSON(makeId("d"), blocking: rng.int(3) != 0, status: statuses[rng.int(statuses.count)])
        case 12:
          return takeoverJSON(makeId("tk"), turns: rng.int(5))
        case 13:
          return turnEndJSON(makeId("e"), stopReason: rng.bool() ? "end_turn" : "cancelled")
        case 14:
          let outcome: JSONValue? =
            switch rng.int(4) {
            case 0: nil
            case 1: sshGrantedOutcome(leaseId: makeId("lease"), revoked: false)
            case 2: sshGrantedOutcome(leaseId: makeId("lease"), revoked: true)
            default: .object(["kind": "denied"])
            }
          return sshAccessJSON(makeId("ssh"), outcome: outcome)
        default:
          return toolJSON(makeId("t"), step: nextId)
        }
      }

      var initialEntries: [JSONObject] = []
      let initialCount = rng.int(8)
      for _ in 0..<initialCount { initialEntries.append(randomEntry()) }

      var thread: ThreadState? = try ThreadState(
        snapshot: SessionSnapshot(session: testSession, entries: initialEntries, seq: 0))
      var eager = makeTurns()
      var lazy = makeTurns()
      eager.read(thread)
      lazy.read(thread, rowsForLast: 6)

      func verify(step: Int) {
        let eagerOracle = fullTableReference(entries: eager.entries, turnRanges: eager.turns.map(\.entries))
        let eagerSummary = ThreadEntrySummary.merge(eager.turns, summary: \.facts)
        #expect(
          eagerSummary == eagerOracle,
          "Eager mismatch on seed \(seed) step \(step)"
        )
        let lazyOracle = fullTableReference(entries: lazy.entries, turnRanges: lazy.turns.map(\.entries))
        let lazySummary = ThreadEntrySummary.merge(lazy.turns, summary: \.facts)
        #expect(
          lazySummary == lazyOracle,
          "Lazy (facts-only) mismatch on seed \(seed) step \(step)"
        )
        #expect(eagerSummary == lazySummary, "Eager vs lazy mismatch on seed \(seed) step \(step)")
      }

      verify(step: 0)

      for step in 1...64 {
        let op = rng.int(12)
        if thread == nil || op == 10 {
          if op == 10 && rng.bool() {
            // Clear the thread completely.
            thread = nil
            eager.read(nil)
            lazy.read(nil)
          } else {
            // Whole replacement (new snapshot).
            usedStartedOptimistic = false
            var fresh: [JSONObject] = []
            let count = rng.int(14)
            for _ in 0..<count { fresh.append(randomEntry()) }
            let next = try ThreadState(snapshot: SessionSnapshot(session: testSession, entries: fresh, seq: step))
            thread = next
            eager.read(next)
            lazy.read(next, rowsForLast: rng.bool() ? 5 : nil)
          }
          verify(step: step)
          continue
        }

        var current = thread!
        switch op {
        case 0...1:
          // Stream text onto an existing agent entry, or add one if none exists.
          if let agentEntry = current.entries.last(where: { if case .agent = $0 { true } else { false } }) {
            let patch: Patch = .entryAppendText(id: agentEntry.id, text: " chunk-\(step)")
            try current.apply([patch])
            eager.update(current, changed: [agentEntry.id])
            lazy.update(current, changed: [agentEntry.id])
          } else {
            let added = agentJSON(makeId("a"), text: "Start", streaming: true)
            let id = added["id"]!.stringValue!
            try current.apply([.entryAdd(added)])
            eager.update(current, changed: [id])
            lazy.update(current, changed: [id])
          }
        case 2...3:
          // Add 1 to 3 entries (often creating multiple decisions in one turn, takeovers, or steered turns).
          var patches: [Patch] = []
          var changed: [String] = []
          if rng.int(4) == 0 {
            // Explicitly exercise multiple decisions in a single turn.
            for idx in 0..<3 {
              let dec = decisionJSON(makeId("dm\(idx)"), blocking: idx > 0 || rng.bool(), status: "waiting")
              patches.append(.entryAdd(dec))
              changed.append(dec["id"]!.stringValue!)
            }
          } else if rng.int(4) == 0 {
            // Explicitly exercise turn_end followed by a steered interruption.
            let end = turnEndJSON(makeId("eo"))
            let steer = userJSON(makeId("us"), steered: true)
            patches.append(.entryAdd(end))
            patches.append(.entryAdd(steer))
            changed.append(end["id"]!.stringValue!)
            changed.append(steer["id"]!.stringValue!)
          } else {
            let addCount = 1 + rng.int(3)
            for _ in 0..<addCount {
              let entry = randomEntry()
              patches.append(.entryAdd(entry))
              changed.append(entry["id"]!.stringValue!)
            }
          }
          try current.apply(patches)
          eager.update(current, changed: changed)
          lazy.update(current, changed: changed)
        case 4...6:
          // Mutate an existing entry in place (decision status/blocking, user approval/steered, SSH outcome, agent).
          guard !current.entries.isEmpty else { break }
          let target = current.entries[rng.int(current.entries.count)]
          var changes: JSONObject = [:]
          switch target {
          case .decision:
            let statuses = ["waiting", "answered", "withdrawn", "expired"]
            changes["status"] = .string(statuses[rng.int(statuses.count)])
            changes["blocking"] = .bool(rng.bool())
          case .user:
            changes["approval"] = rng.bool() ? .bool(true) : .null
            changes["steered"] = rng.bool() ? .bool(true) : .null
          case .sshAccess:
            let choice = rng.int(4)
            changes["outcome"] =
              switch choice {
              case 0: .null
              case 1: sshGrantedOutcome(leaseId: makeId("lease"), revoked: false)
              case 2: sshGrantedOutcome(leaseId: makeId("lease"), revoked: true)
              default: .object(["kind": "denied"])
              }
          case .agent:
            changes["streaming"] = .bool(rng.bool())
            changes["markdown"] = .string("Updated \(step)")
          case .plan:
            changes["items"] = .array([
              .object(["content": "Updated step", "priority": "high", "status": "in_progress"])
            ])
          default:
            break
          }
          if !changes.isEmpty {
            try current.apply([.entryUpdate(id: target.id, changes: changes)])
            eager.update(current, changed: [target.id])
            lazy.update(current, changed: [target.id])
          }
        case 7:
          // Prepend earlier history page and re-read.
          var older: [JSONObject] = []
          let count = 1 + rng.int(5)
          for _ in 0..<count { older.append(randomEntry()) }
          current.prepend(older)
          eager.read(current)
          lazy.read(current, rowsForLast: rng.bool() ? 6 : nil)
        case 8:
          // Truncate from a random entry (rewind).
          guard !current.entries.isEmpty else { break }
          let cut = current.entries[rng.int(current.entries.count)].id
          try current.apply([.threadTruncate(id: cut)])
          eager.read(current)
          lazy.read(current, rowsForLast: rng.bool() ? 6 : nil)
        case 9:
          // Materialize some waiting turns on the lazy instance.
          if lazy.waiting > 0 {
            lazy.makeRows(turns: 1 + rng.int(lazy.waiting))
          }
        default:
          // Agent switch followed by an own prompt.
          let tk = takeoverJSON(makeId("tk"), turns: 1)
          let prompt = userJSON(makeId("u"))
          try current.apply([.entryAdd(tk), .entryAdd(prompt)])
          let changed = [tk["id"]!.stringValue!, prompt["id"]!.stringValue!]
          eager.update(current, changed: changed)
          lazy.update(current, changed: changed)
        }

        thread = current
        verify(step: step)
      }
    }
  }
}

/// Micro-benchmark mirroring the 2,250-entry / 190-chunk streaming workload from `BenchThread`.
/// Opt-in via `YUYU_RUN_TURN_BENCH=1` so regular CI runs skip the 5-run benchmark loop.
@Suite struct TurnEntrySummaryBenchmark {
  @Test func compareFullTableVsIncrementalMergeOver2250Entries190Chunks() throws {
    guard ProcessInfo.processInfo.environment["YUYU_RUN_TURN_BENCH"] == "1" else { return }
    // Build 99 completed turns (22 entries each = 2,178) + 72 entries in the 100th running turn
    // = 2,250 initial entries, then stream 190 text chunks into the final agent reply.
    var initial: [JSONObject] = []
    initial.reserveCapacity(2250)
    for turn in 0..<99 {
      initial.append(userJSON("u-\(turn)"))
      for step in 0..<18 {
        initial.append(toolJSON("t-\(turn)-\(step)", step: step))
      }
      if turn % 10 == 0 {
        initial.append(planJSON("p-\(turn)", statuses: ["completed", "completed"]))
      } else {
        initial.append(toolJSON("t-\(turn)-18", step: 18))
      }
      initial.append(agentJSON("m-\(turn)", text: "Turn \(turn) reply.", streaming: false))
      initial.append(turnEndJSON("e-\(turn)"))
    }
    // Running 100th turn: 1 user + 1 plan + 69 tools + 1 streaming agent = 72 entries (total 2,250).
    initial.append(userJSON("u-99"))
    initial.append(planJSON("p-99", statuses: ["completed", "in_progress", "pending"]))
    for step in 0..<69 {
      initial.append(toolJSON("t-99-\(step)", step: step))
    }
    initial.append(agentJSON("m-99", text: "", streaming: true))
    #expect(initial.count == 2250)

    let chunks = (0..<190).map { "chunk-\($0)-12345678 " }
    let baseThread = try ThreadState(snapshot: SessionSnapshot(session: testSession, entries: initial, seq: 0))

    func runOldFullScan() throws -> Double {
      var thread = baseThread
      var turns = makeTurns()
      turns.read(thread)
      let clock = ContinuousClock()
      let start = clock.now
      var lastResult = ThreadEntrySummary()
      for chunk in chunks {
        try thread.apply([.entryAppendText(id: "m-99", text: chunk)])
        turns.update(thread, changed: ["m-99"])
        lastResult = fullTableReference(entries: turns.entries, turnRanges: turns.turns.map(\.entries))
      }
      let elapsed = start.duration(to: clock.now)
      #expect(lastResult.latestPlan?.plan.id == "p-99")
      #expect(lastResult.latestPlan?.isLatestTurns == true)
      #expect(lastResult.lastTurnUserId == "u-99")
      #expect(lastResult.lastTurnEndId == "e-98")
      return Double(elapsed.components.seconds) * 1_000 + Double(elapsed.components.attoseconds) / 1e15
    }

    func runNewIncrementalMerge() throws -> Double {
      var thread = baseThread
      var turns = makeTurns()
      turns.read(thread)
      let clock = ContinuousClock()
      let start = clock.now
      var lastResult = ThreadEntrySummary()
      for chunk in chunks {
        try thread.apply([.entryAppendText(id: "m-99", text: chunk)])
        turns.update(thread, changed: ["m-99"])
        lastResult = ThreadEntrySummary.merge(turns.turns, summary: \.facts)
      }
      let elapsed = start.duration(to: clock.now)
      #expect(lastResult.latestPlan?.plan.id == "p-99")
      #expect(lastResult.latestPlan?.isLatestTurns == true)
      #expect(lastResult.lastTurnUserId == "u-99")
      #expect(lastResult.lastTurnEndId == "e-98")
      return Double(elapsed.components.seconds) * 1_000 + Double(elapsed.components.attoseconds) / 1e15
    }

    // Verify exact parity across all 190 streaming steps before timing.
    do {
      var thread = baseThread
      var turns = makeTurns()
      turns.read(thread)
      for chunk in chunks {
        try thread.apply([.entryAppendText(id: "m-99", text: chunk)])
        turns.update(thread, changed: ["m-99"])
        let expected = fullTableReference(entries: turns.entries, turnRanges: turns.turns.map(\.entries))
        let actual = ThreadEntrySummary.merge(turns.turns, summary: \.facts)
        #expect(actual == expected)
      }
    }

    var oldRuns: [Double] = []
    var newRuns: [Double] = []
    for _ in 0..<5 {
      oldRuns.append(try runOldFullScan())
      newRuns.append(try runNewIncrementalMerge())
    }
    let oldMedian = oldRuns.sorted()[2]
    let newMedian = newRuns.sorted()[2]
    print(
      String(
        format: "[TurnEntrySummaryBenchmark] 2250 entries x 190 chunks (5-run median): old=%.2fms new=%.2fms",
        oldMedian, newMedian
      )
    )
  }
}
