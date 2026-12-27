import Synchronization

/// Carries the app's current sharing decision across the hop to the channel and subsequent reconnects.
public final class ShareRequestGate: Sendable {
  @TaskLocal public static var current: ShareRequestGate?

  enum Decision { case ready, paused, invalidated }

  private struct State {
    var decision = Decision.paused
    var waiting: [ObjectIdentifier: @Sendable () -> Void] = [:]
  }

  private let state = Mutex(State())

  public init() {}

  /// A connection probe started by a share can inherit the same task local.
  static func forRequest(_ method: String) -> ShareRequestGate? {
    switch method {
    case "bots.sendChat", "bots.sendMain", "attachments.add": current
    default: nil
    }
  }

  public func setReady(_ ready: Bool) {
    update(ready ? .ready : .paused)
  }

  /// An unlock after the inbox was cleared must never release the previous account's requests.
  public func invalidate() {
    update(.invalidated)
  }

  private func update(_ decision: Decision) {
    let wake = state.withLock { state -> [@Sendable () -> Void] in
      guard state.decision != .invalidated else { return [] }
      state.decision = decision
      guard decision != .paused else { return [] }
      defer { state.waiting.removeAll() }
      return Array(state.waiting.values)
    }
    for resume in wake { resume() }
  }

  /// Register once per channel under the same lock as the check, so an unlock cannot be missed.
  func decision(for channel: ObjectIdentifier, onChange: @escaping @Sendable () -> Void) -> Decision {
    state.withLock { state in
      if state.decision == .paused { state.waiting[channel] = onChange }
      return state.decision
    }
  }
}
