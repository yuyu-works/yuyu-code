import Foundation

/// Tracks loaded `WorkflowSettings` scoped to the active host and a monotonic generation token so
/// cancelled, out-of-order, or cross-host loads/saves never overwrite another computer's settings.
public struct WorkflowSettingsState: Equatable, Sendable {
  public struct RequestToken: Equatable, Sendable {
    public let hostId: String
    public let generation: UInt64

    public init(hostId: String, generation: UInt64) {
      self.hostId = hostId
      self.generation = generation
    }
  }

  public private(set) var activeHostId: String?
  public private(set) var settingsHostId: String?
  public private(set) var settings: WorkflowSettings?
  private var generation: UInt64 = 0
  private var agentChanges: Set<UInt64> = []

  public var savingAgents: Bool { !agentChanges.isEmpty }

  /// Returning from the agent picker can restart the parent page's load task before its
  /// writes settle. Those replies already carry the full settings for this computer.
  public mutating func beginPageLoad(for hostId: String) -> RequestToken? {
    guard activeHostId != hostId || !savingAgents else { return nil }
    return beginRequest(for: hostId, clearExisting: true)
  }

  /// Separate switches may be changed before the first response arrives.
  public mutating func beginAgentChange(for hostId: String) -> RequestToken? {
    guard activeHostId == hostId else { return nil }
    generation &+= 1
    agentChanges.insert(generation)
    return RequestToken(hostId: hostId, generation: generation)
  }

  /// Only a successful, newer snapshot can supersede earlier writes.
  @discardableResult
  public mutating func finishAgentChange(_ token: RequestToken, updated: WorkflowSettings?) -> Bool {
    guard activeHostId == token.hostId, agentChanges.remove(token.generation) != nil else { return false }
    if let updated {
      agentChanges = agentChanges.filter { $0 > token.generation }
      settingsHostId = token.hostId
      settings = updated
    }
    return true
  }

  public init() {}

  /// Returns settings only when they belong to `hostId`.
  public func settings(for hostId: String) -> WorkflowSettings? {
    settingsHostId == hostId ? settings : nil
  }

  /// Selects `hostId` as the active computer, advancing the generation token and dropping settings
  /// belonging to a different computer.
  @discardableResult
  public mutating func selectHost(_ hostId: String?) -> UInt64 {
    guard activeHostId != hostId else { return generation }
    agentChanges.removeAll()
    activeHostId = hostId
    generation &+= 1
    if settingsHostId != hostId {
      settingsHostId = nil
      settings = nil
    }
    return generation
  }

  /// Begins a load or save request for `hostId`, advancing the generation token so older in-flight
  /// responses for this or any other computer are discarded.
  public mutating func beginRequest(for hostId: String, clearExisting: Bool = false) -> RequestToken {
    if clearExisting || activeHostId != hostId { agentChanges.removeAll() }
    activeHostId = hostId
    generation &+= 1
    if clearExisting || settingsHostId != hostId {
      settingsHostId = nil
      settings = nil
    }
    return RequestToken(hostId: hostId, generation: generation)
  }

  /// Clears loaded settings for `hostId` (e.g., when it disconnects) and invalidates older
  /// in-flight requests.
  public mutating func clear(for hostId: String) {
    guard activeHostId == hostId || settingsHostId == hostId else { return }
    agentChanges.removeAll()
    generation &+= 1
    if settingsHostId == hostId {
      settingsHostId = nil
      settings = nil
    }
  }

  /// Applies a completed load/save result only when not cancelled, the captured host is still
  /// active, and the generation token is still current.
  @discardableResult
  public mutating func apply(
    _ value: WorkflowSettings,
    for token: RequestToken,
    isCancelled: Bool = false
  ) -> Bool {
    guard !isCancelled, activeHostId == token.hostId, generation == token.generation else {
      return false
    }
    agentChanges.removeAll()
    settingsHostId = token.hostId
    settings = value
    return true
  }

  /// Applies an update initiated from a child page (e.g. `StepAgentsPage`) for `hostId` only if
  /// `hostId` is still the active computer, advancing the generation so earlier loads cannot clobber it.
  @discardableResult
  public mutating func applyExternalUpdate(
    _ value: WorkflowSettings,
    forHostId hostId: String,
    isCancelled: Bool = false
  ) -> Bool {
    guard !isCancelled, activeHostId == hostId else { return false }
    agentChanges.removeAll()
    generation &+= 1
    settingsHostId = hostId
    settings = value
    return true
  }

  /// Whether a failure for `token` still belongs to the active computer and latest request.
  public func shouldReportFailure(for token: RequestToken, isCancelled: Bool = false) -> Bool {
    !isCancelled && activeHostId == token.hostId && generation == token.generation
  }
}

/// Pure policy determining when receiving a workflow suggestion card requires loading or refreshing
/// Marketplace and MCP connection state.
public enum SuggestionToolLoadPolicy {
  public static func needsToolLoad(
    previous: WorkflowSuggestion?,
    incoming: WorkflowSuggestion,
    hasMarketplace: Bool,
    hasConnections: Bool
  ) -> Bool {
    guard incoming.answer == .waiting, !incoming.tools.isEmpty else { return false }
    guard let previous else { return true }
    if previous.answer != .waiting { return true }
    if previous.tools != incoming.tools { return true }
    if !hasMarketplace { return true }
    if incoming.tools.contains(where: { $0.setup == "sign-in" }) && !hasConnections { return true }
    return false
  }

  public static func needsSignInConnections(in cards: some Sequence<WorkflowSuggestion>) -> Bool {
    cards.contains { card in
      card.answer == .waiting && card.tools.contains { $0.setup == "sign-in" }
    }
  }
}
