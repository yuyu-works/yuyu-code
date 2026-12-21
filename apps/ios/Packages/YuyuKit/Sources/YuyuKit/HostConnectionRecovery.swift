import Foundation

/// Coordinates a host's displayed `ConnectionState`, monotonic reload generations, and manual retry
/// recovery when a current-generation base-list reload fails while the underlying transport still
/// holds a live session.
public struct HostConnectionRecovery: Equatable, Sendable {
  /// The recovery action `HostModel.retry()` should take for the current connection and reload state.
  public enum RetryAction: Equatable, Sendable {
    /// No recovery needed (for example, the host is already connected and healthy).
    case none
    /// Wake an offline or backing-off `RemoteChannel` (`remote.retry()`) without disturbing any live session.
    case retryTransport
    /// Tear down an active or half-open `RemoteChannel` session and dial fresh (`remote.reconnect()`).
    case reconnectTransport
    /// Re-run the base-list reload directly on a connected non-remote channel (`remote == nil`).
    case reloadInPlace(generation: Int)
  }

  /// State shown to the UI (`HostModel.state`).
  public private(set) var displayedState: ConnectionState = .connecting
  /// Latest state reported by the underlying `HostChannel`.
  public private(set) var channelState: ConnectionState = .connecting
  /// Monotonic counter invalidating stale reload tasks across disconnects, reconnects, and retries.
  public private(set) var reloadGeneration = 0
  /// True while the current connection still needs a successful base-list reload (for example after
  /// a non-resumed connect or a reload failure, so a subsequent resumed reconnect still syncs).
  public private(set) var needsReload = false

  public init() {}

  /// Applies a `.state(...)` message from the underlying channel.
  /// Returns the new reload generation when the caller must start a full reload, or `nil` when no
  /// reload is needed (either disconnected or a clean resume whose initial reload already succeeded).
  @discardableResult
  public mutating func channelStateChanged(_ next: ConnectionState, resuming: Bool) -> Int? {
    channelState = next
    displayedState = next
    guard next == .connected else {
      reloadGeneration += 1
      return nil
    }
    if !resuming || needsReload {
      needsReload = true
      reloadGeneration += 1
      return reloadGeneration
    }
    return nil
  }

  /// Whether `generation` is still the active reload for a currently connected host.
  public func isCurrentReload(_ generation: Int) -> Bool {
    reloadGeneration == generation && displayedState == .connected
  }

  /// Marks `generation`'s reload complete if it is still current.
  /// Returns `false` when the reload was superseded or the host is no longer connected.
  @discardableResult
  public mutating func reloadSucceeded(generation: Int) -> Bool {
    guard isCurrentReload(generation) else { return false }
    needsReload = false
    return true
  }

  /// Handles an error thrown while fetching `generation`'s base lists.
  /// Ignores stale generations; for the active generation while connected, transitions
  /// `displayedState` to `.unreachable` while keeping `needsReload = true` and `channelState`
  /// intact so `retry(...)` can recover the live transport session instead of no-oping.
  @discardableResult
  public mutating func reloadFailed(generation: Int) -> Bool {
    guard isCurrentReload(generation) else { return false }
    displayedState = .unreachable
    needsReload = true
    return true
  }

  /// Resolves what `HostModel.retry()` should execute.
  /// - Parameters:
  ///   - hasRemote: Whether the host is backed by a `RemoteChannel`.
  ///   - forceReconnect: True when the user explicitly requests reconnect after an update restart timeout.
  public mutating func retry(hasRemote: Bool, forceReconnect: Bool = false) -> RetryAction {
    if hasRemote {
      guard displayedState != .connected || forceReconnect else { return .none }
      if channelState == .connected {
        return .reconnectTransport
      }
      return .retryTransport
    }
    guard channelState == .connected, displayedState != .connected else { return .none }
    displayedState = .connected
    needsReload = true
    reloadGeneration += 1
    return .reloadInPlace(generation: reloadGeneration)
  }

  /// Invalidates any in-flight reload when the host model stops.
  public mutating func stop() {
    reloadGeneration += 1
  }
}
