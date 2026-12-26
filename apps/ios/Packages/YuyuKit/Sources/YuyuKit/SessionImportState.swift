import Observation

/// One instance per computer. The page drops its list on exit, but an unanswered
/// request to make a copy cannot be reconciled by hiding imported originals.
@MainActor
@Observable
public final class SessionImportState {
  private let client: HostClient
  private let currentConnection: @MainActor () -> Int?
  private var connection: Int?
  @ObservationIgnored private var epoch = 0
  @ObservationIgnored private var attempt = 0
  @ObservationIgnored private var inFlight: [FoundSession] = []
  @ObservationIgnored private var completed: Set<String> = []
  private var uncertain: [String: Set<Int>] = [:]

  public private(set) var rows: [FoundSession] = []
  public private(set) var selected: Set<String> = []
  public private(set) var unavailable: Set<String> = []
  public private(set) var errors: [String: String] = [:]
  public private(set) var loading = false
  public private(set) var loadFailed = false
  public private(set) var incomplete = false
  public private(set) var interrupted = false
  public private(set) var sending = false
  public private(set) var stopping = false
  public private(set) var imported = 0
  public private(set) var total = 0

  public init(client: HostClient, currentConnection: @escaping @MainActor () -> Int?) {
    self.client = client
    self.currentConnection = currentConnection
  }

  public var ready: Bool {
    connection != nil && connection == currentConnection() && !loading && !loadFailed && !sending
  }

  public func possibleCopy(_ key: String) -> Bool { uncertain[key] != nil }

  public var sendableCount: Int { selected.subtracting(unavailable).count }

  public var canRetry: Bool { errors.keys.contains { !unavailable.contains($0) && !possibleCopy($0) } }

  public func toggle(_ key: String) {
    guard ready, !unavailable.contains(key), rows.contains(where: { $0.id == key && $0.tooLarge != true }) else {
      return
    }
    if !selected.insert(key).inserted { selected.remove(key) }
  }

  public func selectableKeys(in group: [FoundSession]) -> Set<String> {
    Set(
      group.lazy.filter { $0.tooLarge != true && !self.unavailable.contains($0.id) && !self.possibleCopy($0.id) }.map(
        \.id))
  }

  public func toggleAll(in group: [FoundSession]) {
    guard ready else { return }
    let keys = selectableKeys(in: group)
    if keys.isSubset(of: selected) { selected.subtract(keys) } else { selected.formUnion(keys) }
  }

  public func stop() {
    if sending { stopping = true }
  }

  public func sync() async {
    let generation = currentConnection()
    guard connection != generation else { return }
    invalidate()
    connection = generation
    if generation != nil { await refresh() }
  }

  public func leave() {
    invalidate()
    connection = nil
    rows = []
    selected = []
    unavailable = []
    errors = [:]
    completed = []
    interrupted = false
    incomplete = false
    loadFailed = false
    imported = 0
    total = 0
  }

  private func invalidate() {
    epoch += 1
    if !inFlight.isEmpty { lostReply() }
    loading = false
    sending = false
    stopping = false
  }

  /// The host sorts again on each page. Offset pagination can skip a session
  /// even when all requests succeed and the reported total stays the same.
  public func refresh() async {
    guard let connection, connection == currentConnection(), !loading, !sending else { return }
    let visit = epoch
    loading = true
    loadFailed = false
    defer { if visit == epoch { loading = false } }
    var order: [String] = []
    var found: [String: FoundSession] = [:]
    var missing: Set<String> = []
    var totals: Set<Int> = []
    var cursors: Set<String> = []
    var cursor: String?
    do {
      repeat {
        let page = try await client.findSessions(cursor: cursor)
        guard visit == epoch, connection == currentConnection() else { return }
        totals.insert(page.total)
        for warning in page.warnings ?? [] { missing.insert(warning.harnessId) }
        for unreadable in page.unreadable ?? [] { missing.insert(unreadable.harnessId) }
        for row in page.sessions {
          if found.updateValue(row, forKey: row.id) == nil { order.append(row.id) }
        }
        cursor = page.nextCursor
        if let cursor, !cursors.insert(cursor).inserted { throw ImportReplyError.invalidPage }
      } while cursor != nil
    } catch {
      guard visit == epoch else { return }
      loadFailed = true
      if !missing.isEmpty { incomplete = true }
      return
    }

    let inconsistent = totals != [found.count]
    incomplete = inconsistent || !missing.isEmpty
    unavailable = []
    for old in rows {
      if let row = found[old.id] {
        if !row.imported && row.tooLarge != true && (row.held != true || old.held == true) { continue }
      } else if inconsistent || missing.contains(old.harnessId) {
        // hideImported can also explain the absence. Never send the old path.
        unavailable.insert(old.id)
        order.append(old.id)
        found[old.id] = old
        continue
      }
      selected.remove(old.id)
      errors[old.id] = nil
    }
    rows = order.compactMap { found[$0] }.filter { !$0.imported && !completed.contains($0.id) }
  }

  private func lostReply() {
    interrupted = true
    for row in inFlight {
      errors[row.id] = nil
      if row.held == true {
        uncertain[row.id, default: []].insert(attempt)
        selected.remove(row.id)
      } else {
        selected.insert(row.id)
      }
    }
    inFlight = []
  }

  /// A later attempt may also have lost its reply. Only the matching attempt
  /// can be settled, even when the source is no longer held by the terminal.
  private func settleLate(_ batch: [FoundSession], attempt: Int, outcome: SessionImportOutcome?) {
    let successes = Set(outcome?.results.filter(\.ok).map(\.dedupeKey) ?? [])
    for row in batch where row.held == true {
      guard uncertain[row.id]?.remove(attempt) != nil, uncertain[row.id]?.isEmpty == true else { continue }
      uncertain[row.id] = nil
      if successes.contains(row.id), !inFlight.contains(where: { $0.id == row.id }) {
        completed.insert(row.id)
        selected.remove(row.id)
        errors[row.id] = nil
      }
    }
    rows.removeAll { completed.contains($0.id) }
  }

  private func apply(_ receipts: [SessionImportOutcome.Receipt]) {
    for receipt in receipts {
      let key = receipt.dedupeKey
      selected.remove(key)
      if receipt.ok {
        completed.insert(key)
        errors[key] = nil
      } else if !completed.contains(key) {
        errors[key] = receipt.errorCode ?? "internal"
      }
    }
    rows.removeAll { completed.contains($0.id) }
  }

  public func run(onlyFailures: Bool = false) async {
    guard ready else { return }
    let chosen = rows.filter { row in
      guard row.tooLarge != true, !unavailable.contains(row.id) else { return false }
      return onlyFailures ? errors[row.id] != nil && !possibleCopy(row.id) : selected.contains(row.id)
    }
    guard !chosen.isEmpty else { return }
    let visit = epoch
    sending = true
    stopping = false
    interrupted = false
    imported = 0
    total = chosen.count
    var start = 0
    var splitUntil = 0
    while start < chosen.count && !stopping {
      guard connection == currentConnection() else {
        await sync()
        return
      }
      let end = min(start + (start < splitUntil ? 1 : 20), chosen.count)
      let batch = chosen[start..<end].filter { !completed.contains($0.id) }
      if !batch.isEmpty {
        attempt += 1
        let number = attempt
        inFlight = batch
        let outcome: SessionImportOutcome?
        do {
          outcome = try await client.importSessions(batch)
        } catch let error as HostRequestError where error.code == "invalid_params" {
          // Only a whole-request refusal proves that nothing was written.
          outcome = nil
        } catch {
          guard visit == epoch else { return }
          lostReply()
          sending = false
          stopping = false
          if connection == currentConnection() { await refresh() } else { await sync() }
          return
        }
        guard visit == epoch else {
          settleLate(batch, attempt: number, outcome: outcome)
          return
        }
        inFlight = []
        if let outcome {
          apply(outcome.results)
        } else if batch.count > 1 {
          splitUntil = end
          continue
        } else {
          apply([.init(dedupeKey: batch[0].id, ok: false, errorCode: "invalid_params")])
        }
      }
      start = end
      imported = chosen[..<end].count { completed.contains($0.id) }
    }
    sending = false
    stopping = false
  }
}
