import Foundation
import Synchronization

/// Shared by all teams on the same server and account, even across a new sign-in.
final class TeamRequestWindow: Sendable {
  private struct State {
    var sent: [ContinuousClock.Instant] = []
    var reserved: [UUID: Int] = [:]
    var leaveAfter: ContinuousClock.Instant?
  }

  private let state = Mutex(State())

  func canLeave(at now: ContinuousClock.Instant) -> Bool {
    state.withLock { $0.leaveAfter.map { now >= $0 } ?? true }
  }

  func deferLeave(until date: ContinuousClock.Instant) {
    state.withLock { $0.leaveAfter = max($0.leaveAfter ?? date, date) }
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

  func send(_ batch: TeamRequestBudget.Batch, time: SessionTime) -> Bool {
    state.withLock { state in
      let now = time.now()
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

  var canLeave: Bool { window.canLeave(at: time.now()) }

  /// A rate limit can outlast the sign-in. Keep it with the account's rolling request window.
  func deferLeave(retryAfter value: String?) {
    guard let value else { return }
    let delay: TimeInterval
    if let seconds = TimeInterval(value) {
      delay = seconds
    } else {
      let format = DateFormatter()
      format.locale = Locale(identifier: "en_US_POSIX")
      format.timeZone = TimeZone(secondsFromGMT: 0)
      format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
      guard let date = format.date(from: value) else { return }
      delay = date.timeIntervalSince(time.date())
    }
    guard delay.isFinite, delay > 0 else { return }
    window.deferLeave(until: time.now() + .seconds(min(delay, Double(Int32.max))))
  }

  func reserve(_ count: Int, forSync: Bool = false, before deadline: ContinuousClock.Instant? = nil) async -> Batch? {
    guard count <= TeamRequestWindow.maximum else { return nil }
    let limit = count == 1 && !forSync ? TeamServer.requestsPerSync - 1 : max(TeamServer.requestsPerSync, count)
    let id = UUID()
    while isCurrent && !Task.isCancelled {
      if let deadline, time.now() >= deadline { return nil }
      guard let until = window.reserve(id, count: count, limit: limit, time: time) else {
        let end = time.now() + .seconds(60)
        return Batch(id: id, until: min(end, deadline ?? end))
      }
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

  func send(_ batch: Batch) -> Bool {
    var sent = false
    return commit { sent = window.send(batch, time: time) } && sent
  }
}
