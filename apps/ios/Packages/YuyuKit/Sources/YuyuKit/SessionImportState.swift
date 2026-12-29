import CryptoKit
import Foundation
import Observation

struct SessionImportCopy: Codable, Equatable, Sendable {
  var pending: Set<UUID> = []
  var confirmed = false

  // The host key can contain the agent's full configuration path.
  static func source(_ key: String) -> String {
    Data(SHA256.hash(data: Data(key.utf8))).base64EncodedString()
  }
}

/// One instance per computer. The page drops its list on exit, but an unanswered
/// request to make a copy cannot be reconciled by hiding imported originals.
@MainActor
@Observable
public final class SessionImportState {
  private let client: HostClient
  private let hostId: String
  private let cache: DeviceCache?
  private let currentConnection: @MainActor () -> Int?
  private var connection: Int?
  @ObservationIgnored private var epoch = 0
  @ObservationIgnored private var inFlight: [FoundSession] = []
  private enum Success { case current, late }
  @ObservationIgnored private var completed: [String: Success] = [:]
  private var copies: [String: SessionImportCopy] = [:]

  public private(set) var rows: [FoundSession] = []
  public private(set) var selected: Set<String> = []
  public private(set) var unavailable: Set<String> = []
  public private(set) var errors: [String: String] = [:]
  public private(set) var loading = false
  public private(set) var loadFailed = false
  public private(set) var copyStorageFailed = false
  public private(set) var incomplete = false
  public private(set) var interrupted = false
  public private(set) var sending = false
  public private(set) var stopping = false
  public private(set) var imported = 0
  public private(set) var total = 0

  public init(
    client: HostClient, hostId: String, cache: DeviceCache? = nil, currentConnection: @escaping @MainActor () -> Int?
  ) {
    self.client = client
    self.hostId = hostId
    self.cache = cache
    self.currentConnection = currentConnection
  }

  public var ready: Bool {
    connection != nil && connection == currentConnection() && !loading && !loadFailed && !copyStorageFailed && !sending
  }

  public func possibleCopy(_ key: String) -> Bool {
    !copies.isEmpty && copies[SessionImportCopy.source(key)]?.pending.isEmpty == false
  }

  public func confirmedCopy(_ key: String) -> Bool {
    !copies.isEmpty && copies[SessionImportCopy.source(key)]?.confirmed == true
  }

  private func allowsBulkImport(_ key: String) -> Bool {
    !unavailable.contains(key) && (copies.isEmpty || copies[SessionImportCopy.source(key)] == nil)
  }

  public var sendableCount: Int { selected.subtracting(unavailable).count }

  public var canRetry: Bool { errors.keys.contains { allowsBulkImport($0) } }

  public func toggle(_ key: String) {
    guard ready, !unavailable.contains(key), rows.contains(where: { $0.id == key && $0.tooLarge != true }) else {
      return
    }
    if selected.insert(key).inserted {
      completed[key] = nil
    } else {
      selected.remove(key)
    }
  }

  public func selectableKeys(in group: [FoundSession]) -> Set<String> {
    Set(group.lazy.filter { $0.tooLarge != true && self.allowsBulkImport($0.id) }.map(\.id))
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
    completed = [:]
    interrupted = false
    incomplete = false
    loadFailed = false
    copyStorageFailed = false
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
    guard updateCopies({ _ in }) else { return }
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
    rows = order.compactMap { found[$0] }.filter { !$0.imported && !finished($0.id) }
  }

  private func lostReply() {
    interrupted = true
    for row in inFlight {
      errors[row.id] = nil
      if row.held == true || completed[row.id] != nil {
        selected.remove(row.id)
      } else {
        selected.insert(row.id)
      }
    }
    inFlight = []
  }

  private func updateCopies(_ change: @Sendable (inout [String: SessionImportCopy]) -> Void) -> Bool {
    do {
      if let cache {
        copies = try cache.importCopies(on: hostId, updating: change)
      } else {
        change(&copies)
      }
      copyStorageFailed = false
      return true
    } catch {
      copyStorageFailed = true
      return false
    }
  }

  /// Only a preflight refusal can rule out a copy. Project registration, for
  /// example, can return invalid_params after the agent has already forked.
  private func settleCopies(_ keys: [String], attempt: UUID, outcome: SessionImportOutcome?) {
    guard !keys.isEmpty else { return }
    _ = updateCopies { copies in
      for key in keys {
        let source = SessionImportCopy.source(key)
        guard var copy = copies[source], copy.pending.remove(attempt) != nil else { continue }
        if let outcome {
          guard let receipt = outcome.results.first(where: { $0.dedupeKey == key }) else { continue }
          if receipt.ok {
            copy.confirmed = true
          } else if !["cwd_missing", "held_outside", "unregistered_config_dir"].contains(receipt.errorCode ?? "") {
            continue
          }
        }
        copies[source] = copy.pending.isEmpty && !copy.confirmed ? nil : copy
      }
    }
  }

  // A late success skips queued work but must not conceal another unanswered attempt.
  private func finished(_ key: String) -> Bool {
    switch completed[key] {
    case .current: true
    case .late: !possibleCopy(key)
    case nil: false
    }
  }

  private func apply(_ receipts: [SessionImportOutcome.Receipt], success: Success = .current) {
    for receipt in receipts {
      let key = receipt.dedupeKey
      selected.remove(key)
      if receipt.ok {
        if completed[key] != .current { completed[key] = success }
        errors[key] = nil
      } else if completed[key] == nil {
        errors[key] = receipt.errorCode ?? "internal"
      }
    }
    rows.removeAll { finished($0.id) }
  }

  public func run(onlyFailures: Bool = false) async {
    guard ready else { return }
    let chosen = rows.filter { row in
      guard row.tooLarge != true, !unavailable.contains(row.id) else { return false }
      return onlyFailures ? errors[row.id] != nil && allowsBulkImport(row.id) : selected.contains(row.id)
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
    while start < chosen.count && !stopping && !copyStorageFailed {
      guard connection == currentConnection() else {
        await sync()
        return
      }
      let end = min(start + (start < splitUntil ? 1 : 20), chosen.count)
      let batch = chosen[start..<end].filter { completed[$0.id] == nil }
      if !batch.isEmpty {
        let attempt = UUID()
        let forks = batch.filter { $0.held == true }.map(\.id)
        if !forks.isEmpty {
          guard
            updateCopies({ copies in
              for key in forks {
                copies[SessionImportCopy.source(key), default: SessionImportCopy()].pending.insert(attempt)
              }
            })
          else { break }
        }
        inFlight = batch
        let outcome: SessionImportOutcome?
        do {
          outcome = try await client.importSessions(batch)
        } catch let error as HostRequestError where error.code == "invalid_params" {
          // Only a whole-request refusal proves that nothing was written.
          outcome = nil
        } catch {
          if let hostError = error as? HostRequestError, hostError.unsentLocally {
            settleCopies(forks, attempt: attempt, outcome: nil)
          }
          guard visit == epoch else { return }
          lostReply()
          sending = false
          stopping = false
          if connection == currentConnection() { await refresh() } else { await sync() }
          return
        }
        settleCopies(forks, attempt: attempt, outcome: outcome)
        guard visit == epoch else {
          // Never apply an old failure to a new selection, or resume the old run.
          apply(outcome?.results.filter(\.ok) ?? [], success: .late)
          return
        }
        inFlight = []
        if let outcome {
          apply(outcome.results)
        } else if batch.count > 1 {
          rows.removeAll { finished($0.id) }
          splitUntil = end
          continue
        } else {
          apply([.init(dedupeKey: batch[0].id, ok: false, errorCode: "invalid_params")])
        }
      }
      start = end
      imported = chosen[..<end].count { completed[$0.id] != nil }
    }
    sending = false
    stopping = false
  }
}
