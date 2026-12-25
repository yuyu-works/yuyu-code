import Foundation
import Synchronization

@testable import YuyuKit

/// Time that passes when a test says so, for what a desktop goes by.
final class DesktopClock: Sendable {
  private struct Sleeper {
    let id: Int
    let until: Duration
    let wake: CheckedContinuation<Void, any Error>
  }

  private struct State {
    var now: Duration = .zero
    /// When the clock was last read by what goes by it, which counts its sleep from then, though
    /// time may pass before it gets to that.
    var read: Duration = .zero
    var lastId = 0
    var sleepers: [Sleeper] = []
  }

  private let state = Mutex(State())

  var now: Duration { state.withLock { $0.now } }
  var isSlept: Bool { state.withLock { !$0.sleepers.isEmpty } }
  var clock: RemoteDesktopWatchdogClock {
    RemoteDesktopWatchdogClock(now: { [self] in read() }, sleep: { [self] in try await sleep($0) })
  }

  /// Goes to when the next sleeper wakes, or to `end` when that comes first. Says whether it woke one.
  func pass(to end: Duration) -> Bool {
    let due = state.withLock { state -> Sleeper? in
      let next = state.sleepers.indices.min { state.sleepers[$0].until < state.sleepers[$1].until }
      guard let next, state.sleepers[next].until <= end else {
        state.now = max(state.now, end)
        return nil
      }
      let sleeper = state.sleepers.remove(at: next)
      state.now = max(state.now, sleeper.until)
      return sleeper
    }
    due?.wake.resume()
    return due != nil
  }

  /// Has `duration` pass, with a moment in between for what woke to go on until it waits again.
  /// There is none at the end, as whatever waits from then on wakes later.
  func pass(_ duration: Duration) async throws {
    let end = now + duration
    repeat {
      for _ in 0..<100 where now < end && !isSlept { try await Task.sleep(for: .milliseconds(5)) }
    } while pass(to: end)
  }

  /// The same without those moments, for when nothing is about to wait.
  func skip(_ duration: Duration) {
    let end = now + duration
    while pass(to: end) {}
  }

  private func read() -> Duration {
    state.withLock { state in
      state.read = state.now
      return state.now
    }
  }

  private func sleep(_ delay: Duration) async throws {
    guard delay > .zero else { return }
    let id = state.withLock { state in
      state.lastId += 1
      return state.lastId
    }
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { wake in
        let isDue = state.withLock { state in
          let until = state.read + delay
          guard until > state.now else { return true }
          state.sleepers.append(Sleeper(id: id, until: until, wake: wake))
          return false
        }
        if isDue { wake.resume() }
        if Task.isCancelled { cancel(id) }
      }
    } onCancel: {
      cancel(id)
    }
  }

  private func cancel(_ id: Int) {
    let sleeper = state.withLock { state in
      state.sleepers.firstIndex { $0.id == id }.map { state.sleepers.remove(at: $0) }
    }
    sleeper?.wake.resume(throwing: CancellationError())
  }
}
