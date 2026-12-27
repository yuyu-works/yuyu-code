import Synchronization

/// Carries the app's current sharing decision across the hop to the channel and subsequent reconnects.
public final class ShareRequestGate: Sendable {
  @TaskLocal public static var current: ShareRequestGate?

  private struct State {
    var ready = false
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
    let wake = state.withLock { state -> [@Sendable () -> Void] in
      state.ready = ready
      guard ready else { return [] }
      defer { state.waiting.removeAll() }
      return Array(state.waiting.values)
    }
    for resume in wake { resume() }
  }

  /// Register once per channel under the same lock as the check, so an unlock cannot be missed.
  func allowsSend(for channel: ObjectIdentifier, onReady: @escaping @Sendable () -> Void) -> Bool {
    state.withLock { state in
      if state.ready { return true }
      state.waiting[channel] = onReady
      return false
    }
  }
}
