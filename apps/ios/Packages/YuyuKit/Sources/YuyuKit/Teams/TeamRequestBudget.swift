import Foundation
import Synchronization

/// Shared by all teams on the same server and account, even across a new sign-in.
final class TeamRequestWindow: Sendable {
  private struct State {
    var sent: [ContinuousClock.Instant] = []
    var reserved: [UUID: Int] = [:]
    var retryAt: [String: ContinuousClock.Instant] = [:]
    // Nil covers the account's list. Never persist a requirement across an app update.
    var needsUpdate: Set<String?> = []
    weak var updateOwner: PairingAccount?
  }

  private let state = Mutex(State())

  /// A new sign-in may reach a newer server. Keep request counts and Retry-After for the account.
  func follow(_ owner: PairingAccount) {
    state.withLock { state in
      guard state.updateOwner !== owner else { return }
      state.updateOwner = owner
      state.needsUpdate.removeAll()
    }
  }

  func requiresUpdate(_ scope: String? = nil) -> Bool {
    state.withLock { $0.needsUpdate.contains(nil) || $0.needsUpdate.contains(scope) }
  }

  func requireUpdate(for scope: String?, invitation: String? = nil) {
    state.withLock { state in
      state.needsUpdate.insert(scope)
      if let invitation { state.needsUpdate.insert(invitation) }
    }
  }

  func allows(_ operation: String, at now: ContinuousClock.Instant) -> Bool {
    state.withLock { $0.retryAt[operation].map { now >= $0 } ?? true }
  }

  func deferRequests(for operation: String, until date: ContinuousClock.Instant, now: ContinuousClock.Instant) {
    state.withLock { state in
      state.retryAt = state.retryAt.filter { $0.value > now }
      // Responses may arrive out of order. A shorter wait cannot cancel a longer one.
      state.retryAt[operation] = max(state.retryAt[operation] ?? date, date)
    }
  }

  /// Never split the final checks of a project leave across waits.
  static let maximum = 120

  func reserve(_ id: UUID, count: Int, limit: Int, time: SessionTime) -> ContinuousClock.Instant? {
    state.withLock { state in
      let now = time.now()
      state.sent.removeAll { now - $0 >= .seconds(60) }
      let excess = state.sent.count + state.reserved.values.reduce(0, +) + count - limit
      if excess > 0 {
        // Another operation may still be obtaining access for its reserved requests.
        guard excess <= state.sent.count else { return now + .seconds(60) }
        return state.sent[excess - 1] + .seconds(60)
      }
      state.reserved[id] = count
      return nil
    }
  }

  func send(_ batch: TeamRequestBudget.Batch, time: SessionTime, operation: String?) -> Bool {
    state.withLock { state in
      let now = time.now()
      if let operation, let retry = state.retryAt[operation], now < retry { return false }
      guard now < batch.until, let left = state.reserved[batch.id], left > 0 else { return false }
      state.reserved[batch.id] = left - 1
      state.sent.append(now)
      return true
    }
  }

  func finished(_ id: UUID) -> Bool { state.withLock { $0.reserved[id] == 0 } }

  func release(_ id: UUID) { state.withLock { $0.reserved[id] = nil } }
}

/// A sign-in owns its waits and permission to send, but not the account's request history.
final class TeamRequestBudget: Sendable {
  struct Batch: Sendable {
    let id: UUID
    let until: ContinuousClock.Instant
  }

  let window: TeamRequestWindow
  let leaveScope = TeamLeaveScope()
  private let time: SessionTime
  private let owner: PairingAccount?
  private let observer = UUID()
  private let waits = Mutex<[UUID: Task<Void, any Error>]?>([:])

  init(window: TeamRequestWindow, time: SessionTime, owner: PairingAccount?) {
    self.window = window
    self.time = time
    self.owner = owner
    if let owner, owner.id == nil || !owner.observeEnd(observer, { [weak self] in self?.stop() }) {
      stop()
    }
  }

  deinit { owner?.removeObserver(observer) }

  var isCurrent: Bool { owner?.isCurrent != false && waits.withLock { $0 != nil } }

  /// Order the local receipt write with both a server switch and the start of sign-out.
  func commit(_ save: () -> Void) -> Bool {
    waits.withLock { waits in
      guard waits != nil, !Task.isCancelled else { return false }
      if let owner { return owner.commit(save) }
      save()
      return true
    }
  }

  func stop() {
    let pending = waits.withLock { waits in
      defer { waits = nil }
      return waits
    }
    leaveScope.discard()
    pending?.values.forEach { $0.cancel() }
  }

  func allows(_ operation: String) -> Bool { window.allows(operation, at: time.now()) }

  func canLeave(_ team: String) -> Bool { allows(TeamServer.leaveOperation(team)) }

  /// A rate limit can outlast the sign-in. Keep it with the account's rolling request window.
  func deferRequests(for operation: String, retryAfter header: String?, seconds: Int? = nil) {
    // The team service also includes the wait in its response body. Without either, wait one minute.
    let delay = header.flatMap(retryDelay) ?? seconds.flatMap { $0 >= 0 ? Double($0) : nil } ?? 60
    guard delay > 0 else { return }
    let now = time.now()
    window.deferRequests(for: operation, until: now + .seconds(min(delay, Double(Int32.max))), now: now)
  }

  private func retryDelay(_ value: String) -> TimeInterval? {
    if let seconds = TimeInterval(value), seconds.isFinite, seconds >= 0 { return seconds }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(secondsFromGMT: 0)
    format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
    return format.date(from: value)?.timeIntervalSince(time.date())
  }

  func reserve(
    _ count: Int, forSync: Bool = false, before deadline: ContinuousClock.Instant? = nil, wait: Bool = true
  ) async -> Batch? {
    guard count <= TeamRequestWindow.maximum else { return nil }
    let limit = count == 1 && !forSync ? TeamServer.requestsPerSync - 1 : max(TeamServer.requestsPerSync, count)
    let id = UUID()
    while isCurrent && !Task.isCancelled {
      if let deadline, time.now() >= deadline { return nil }
      guard let until = window.reserve(id, count: count, limit: limit, time: time) else {
        let end = time.now() + .seconds(60)
        return Batch(id: id, until: min(end, deadline ?? end))
      }
      guard wait else { return nil }
      if let deadline, until >= deadline { return nil }
      let wait = Task { [time] in try await time.sleep(until) }
      let started = waits.withLock { waits in
        guard waits != nil else { return false }
        waits?[id] = wait
        return true
      }
      guard started else {
        wait.cancel()
        return nil
      }
      defer { waits.withLock { $0?[id] = nil } }
      let result = await withTaskCancellationHandler {
        await wait.result
      } onCancel: {
        wait.cancel()
      }
      guard case .success = result, time.now() >= until else { return nil }
    }
    return nil
  }

  func send(_ batch: Batch, operation: String? = nil) -> Bool {
    var sent = false
    return commit { sent = window.send(batch, time: time, operation: operation) } && sent
  }
}
