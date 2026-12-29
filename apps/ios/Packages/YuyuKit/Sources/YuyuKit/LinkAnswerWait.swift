import Foundation
import Observation

/// A user tap owns the right to open a page only until its deadline or a disconnect.
/// The RPC may outlive the wait. Its receipt still proves approval, even during another tap.
@MainActor
@Observable
public final class LinkAnswerWait {
  public private(set) var allowed = false
  public var busy: Bool { attempt != nil }
  private var attempt: UUID?
  @ObservationIgnored private var deadline: ContinuousClock.Instant?
  @ObservationIgnored private var connected: (@MainActor () -> Bool)?
  @ObservationIgnored private var expired: (@MainActor () -> Void)?
  @ObservationIgnored private var monitor: Task<Void, Never>?

  public init() {}

  public func begin(connected: @escaping @MainActor () -> Bool, expired: @escaping @MainActor () -> Void) -> UUID? {
    guard !busy else { return nil }
    let id = UUID()
    attempt = id
    self.connected = connected
    self.expired = expired
    monitor = Task { [weak self] in
      while self?.current(id) == true {
        do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
      }
    }
    return id
  }

  /// Authentication does not use up the time allotted to the computer.
  public func startDeadline(_ id: UUID, timeout: Duration = .seconds(15)) {
    guard attempt == id else { return }
    deadline = .now + timeout
  }

  public func current(_ id: UUID) -> Bool {
    guard attempt == id else { return false }
    guard connected?() == true, deadline.map({ .now < $0 }) ?? true else {
      let notify = expired
      clear()
      notify?()
      return false
    }
    return true
  }

  @discardableResult
  public func finish(_ id: UUID, allowed: Bool = false) -> Bool {
    if allowed { self.allowed = true }
    guard current(id) else { return false }
    clear()
    return true
  }

  private func clear() {
    attempt = nil
    deadline = nil
    connected = nil
    expired = nil
    monitor?.cancel()
    monitor = nil
  }
}
