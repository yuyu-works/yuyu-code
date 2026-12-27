import Synchronization

/// Carries the app's current sharing decision across the hop to the channel and subsequent reconnects.
public final class ShareRequestGate: Sendable, Hashable {
  @TaskLocal public static var current: ShareRequestGate?

  // Two sign-ins with the same account id still have different lifetimes.
  public static func == (lhs: ShareRequestGate, rhs: ShareRequestGate) -> Bool { lhs === rhs }
  public func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }

  enum Decision { case ready, paused, invalidated }

  private struct State {
    var decision = Decision.paused
    var waiting: [ObjectIdentifier: @Sendable () -> Void] = [:]
  }

  private let state = Mutex(State())

  public let owner: PairingAccount?

  public init(owner: PairingAccount? = nil) {
    self.owner = owner
  }

  /// Relocking pauses writes, but a receipt still belongs to this sign-in until it ends.
  public var isValid: Bool {
    owner?.isCurrent != false && state.withLock { $0.decision != .invalidated }
  }

  public func matches(_ accountId: String?) -> Bool {
    owner?.id == accountId && isValid
  }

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
    guard owner?.isCurrent != false else { return .invalidated }
    return state.withLock { state in
      if state.decision == .paused { state.waiting[channel] = onChange }
      return state.decision
    }
  }
}
