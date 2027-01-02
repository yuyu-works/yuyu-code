import Foundation

/// One retry budget per visible host, shared by its session screens.
public struct BoardListRecovery: Sendable {
  private var visible = false
  private var retries = 0

  public init() {}

  public mutating func nextRead(visible: Bool, missing: Bool, busy: Bool) -> Duration? {
    let entered = visible && !self.visible
    self.visible = visible
    guard visible && missing else {
      retries = 0
      return nil
    }
    guard !busy else { return nil }
    if entered { return .zero }
    guard retries < 3 else { return nil }
    defer { retries += 1 }
    return .milliseconds(500 << retries)
  }
}

/// Coordinates a host's displayed `ConnectionState`, monotonic reload generations, and manual retry.
/// Lists that cannot be read never change what is shown of the connection: only the channel says
/// whether the host is reached.
public struct HostConnectionRecovery: Equatable, Sendable {
  /// The recovery action `HostModel.retry()` should take for the current connection and reload state.
  public enum RetryAction: Equatable, Sendable {
    /// No recovery needed (for example, the host is already connected and healthy).
    case none
    /// Wake an offline or backing-off `RemoteChannel` (`remote.retry()`) without disturbing any live session.
    case retryTransport
    /// Tear down an active `RemoteChannel` session and dial fresh (`remote.reconnect()`).
    case reconnectTransport
    /// Read the base lists again on the connection there is, which everything on screen goes on using.
    case reloadInPlace(generation: Int)
  }

  /// State shown to the UI (`HostModel.state`), as the underlying `HostChannel` last reported it.
  public private(set) var displayedState: ConnectionState = .connecting
  /// Monotonic counter invalidating stale reload tasks across disconnects, reconnects, and retries.
  public private(set) var reloadGeneration = 0
  /// True while the current connection still needs a successful base-list reload (for example after
  /// a non-resumed connect or a reload failure, so a subsequent resumed reconnect still syncs).
  public private(set) var needsReload = false
  /// The last reload of this connection ended without all of the lists, so Retry has something to do.
  public private(set) var lacksLists = false
  /// True while Phase 2 secondary host metadata (providers, agent providers, bot targets, settings,
  /// inbox, remote status, remote desktop status) has not yet completed for the current connection,
  /// so a resumed reconnect re-runs Phase 2 instead of leaving secondary state stale or empty.
  public private(set) var needsSecondaryReload = false

  /// Only a live NoProject reply or event can enable scoped pins. A welcome can replace
  /// the transport without changing the displayed state.
  public private(set) var supportsSidebarPins = false
  public private(set) var pinRevision = 0

  public mutating func resetSidebarPins() {
    pinRevision += 1
    supportsSidebarPins = false
  }

  @discardableResult
  public mutating func recordSidebarPins(_ supported: Bool, revision: Int) -> Bool {
    guard displayedState == .connected, revision == pinRevision else { return false }
    pinRevision += 1
    supportsSidebarPins = supported
    return true
  }

  public init() {}

  // A dial can outlast the reconnecting timer. Only a round result settles the board,
  // even when the channel keeps the same failure state across a foreground return.
  private var awaitingRound: Bool?

  public mutating func returnedToForeground() {
    if displayedState != .connected { awaitingRound = true }
  }

  public mutating func roundMissed() { awaitingRound = false }

  public func boardConnecting(signalBusy: Bool, restarting: Bool = false, closing: ClosingReason? = nil) -> Bool {
    if let closing { return restarting && closing.reconnects }
    return restarting || (awaitingRound ?? signalBusy)
  }

  /// Applies a `.state(...)` message from the underlying channel.
  /// Returns the new reload generation when the caller must start a full reload, or `nil` when no
  /// reload is needed (either disconnected or a clean resume whose initial reload already succeeded).
  @discardableResult
  public mutating func channelStateChanged(_ next: ConnectionState, resuming: Bool) -> Int? {
    resetSidebarPins()
    displayedState = next
    switch next {
    case .reconnecting: awaitingRound = true
    case .connected, .connecting: awaitingRound = nil
    case .unreachable, .hostOffline: break
    }
    lacksLists = false
    guard next == .connected else {
      reloadGeneration += 1
      return nil
    }
    if !resuming || needsReload {
      needsReload = true
      needsSecondaryReload = true
      reloadGeneration += 1
      return reloadGeneration
    }
    return nil
  }

  /// Whether `generation` is still the active reload for a currently connected host.
  public func isCurrentReload(_ generation: Int) -> Bool {
    reloadGeneration == generation && displayedState == .connected
  }

  /// Invalidates any in-flight reload when in-memory lists are cleared (for example during an
  /// account change). Keeps `needsReload` and `needsSecondaryReload` armed when connected so any
  /// disconnect-and-resume before the replacement reload finishes still performs a full reload.
  public mutating func invalidateInFlightReload() {
    reloadGeneration += 1
    lacksLists = false
    if displayedState == .connected {
      resetSidebarPins()
      needsReload = true
      needsSecondaryReload = true
    }
  }

  /// Requests a full in-place reload on a still-connected host (for example after an account
  /// change clears in-memory lists while a direct or self-hosted relay connection stays up).
  /// Invalidates any in-flight reload, sets `needsReload = true`, and returns the new generation;
  /// returns `nil` if the host is not currently connected.
  @discardableResult
  public mutating func requestReload() -> Int? {
    guard displayedState == .connected else { return nil }
    needsReload = true
    needsSecondaryReload = true
    lacksLists = false
    reloadGeneration += 1
    return reloadGeneration
  }

  /// Marks `generation`'s reload complete if it is still current.
  /// Returns `false` when the reload was superseded or the host is no longer connected.
  @discardableResult
  public mutating func reloadSucceeded(generation: Int) -> Bool {
    guard isCurrentReload(generation) else { return false }
    needsReload = false
    return true
  }

  /// Marks Phase 2 secondary list sync complete if `generation` is still current on a connected
  /// host. Returns `false` when superseded or disconnected so the owed flag stays armed.
  @discardableResult
  public mutating func secondaryReloadSucceeded(generation: Int) -> Bool {
    guard isCurrentReload(generation) else { return false }
    needsSecondaryReload = false
    return true
  }

  /// Returns the active generation when a clean resumed connection still owes Phase 2 secondary
  /// host metadata because a disconnect cancelled Phase 2 before it completed.
  public func resumedSecondaryReloadGeneration() -> Int? {
    guard displayedState == .connected, !needsReload, needsSecondaryReload else { return nil }
    return reloadGeneration
  }

  /// Marks `generation`'s reload as ended without all of the lists, if it is still current. The host
  /// stays connected, and the lists are read again on Retry or the next connection.
  @discardableResult
  public mutating func reloadFailed(generation: Int) -> Bool {
    guard isCurrentReload(generation) else { return false }
    needsReload = true
    lacksLists = true
    return true
  }

  /// Resolves what `HostModel.retry()` should execute.
  /// - Parameters:
  ///   - hasRemote: Whether the host is backed by a `RemoteChannel`.
  ///   - forceReconnect: True when the user explicitly requests reconnect after an update restart timeout.
  public mutating func retry(hasRemote: Bool, forceReconnect: Bool = false) -> RetryAction {
    guard displayedState == .connected else { return hasRemote ? .retryTransport : .none }
    if hasRemote && forceReconnect { return .reconnectTransport }
    guard lacksLists else { return .none }
    lacksLists = false
    needsSecondaryReload = true
    reloadGeneration += 1
    return .reloadInPlace(generation: reloadGeneration)
  }

  /// Invalidates any in-flight reload when the host model stops.
  public mutating func stop() {
    resetSidebarPins()
    reloadGeneration += 1
  }
}
