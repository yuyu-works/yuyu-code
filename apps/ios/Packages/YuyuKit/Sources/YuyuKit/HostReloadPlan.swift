import Foundation

/// Separates per-connection host reload RPCs into Home-critical lists (which block clearing
/// `cachedAt` and rendering fresh Home rows) versus secondary background RPCs (which populate
/// Inbox, Settings, Providers, Remote status, and Remote Desktop without delaying Home).
public enum HostReloadPhase: Equatable, Sendable {
  case homeCritical
  case backgroundSecondary
}

/// RPC methods issued when a host connects and performs a full reload.
public enum HostReloadMethod: String, CaseIterable, Hashable, Sendable {
  case sessionsList = "sessions.list"
  case projectsList = "projects.list"
  case agentsList = "agents.list"
  case agentsOptions = "agents.options"
  case tasksList = "tasks.list"
  case botsList = "bots.list"
  case noProject = "projects.noProject"
  case botGroups = "bots.groups"
  case agentInboxList = "agentInbox.list"
  case settingsGet = "settings.get"
  case botTargets = "bots.listTargets"
  case providersList = "providers.list"
  case agentProvidersListAll = "agentProviders.listAll"
  case remoteStatus = "remote.status"
  case remoteDesktopStatus = "remoteDesktop.status"

  /// Which reload phase owns this RPC.
  public var phase: HostReloadPhase {
    switch self {
    case .sessionsList, .projectsList, .agentsList, .agentsOptions, .tasksList, .botsList, .noProject, .botGroups:
      .homeCritical
    case .agentInboxList, .settingsGet, .botTargets, .providersList, .agentProvidersListAll, .remoteStatus,
      .remoteDesktopStatus:
      .backgroundSecondary
    }
  }
}

/// Pure reload-plan helpers shared between `HostModel` and unit tests.
public enum HostReloadPlan {
  /// All RPCs required before Home can transition from cached lists to fresh lists.
  public static let homeCriticalMethods: Set<HostReloadMethod> = Set(
    HostReloadMethod.allCases.filter { $0.phase == .homeCritical }
  )

  /// All RPCs deferred to the background secondary phase after Home becomes fresh.
  public static let backgroundSecondaryMethods: Set<HostReloadMethod> = Set(
    HostReloadMethod.allCases.filter { $0.phase == .backgroundSecondary }
  )

  /// Returns whether `method` must complete before Home clears `cachedAt`.
  public static func blocksHomeFreshness(_ method: HostReloadMethod) -> Bool {
    method.phase == .homeCritical
  }
}

/// Coalesces nested mutations to `HostCache` during a reload into a single `publish()` pass so
/// `HomeTreeBuilder.build` and `HomeGroups` sorting run once instead of once per sub-list.
public struct HostCachePublishBatcher: Equatable, Sendable {
  private var depth = 0
  private var dirty = false

  public var isBatching: Bool { depth > 0 }

  public init() {}

  /// Begins a mutation batch (may be nested).
  public mutating func begin() {
    depth += 1
  }

  /// Marks the cache dirty. Returns `true` when the caller should publish immediately (not inside
  /// a batch), or `false` when publishing is deferred until the outermost batch ends.
  public mutating func markDirty() -> Bool {
    if depth > 0 {
      dirty = true
      return false
    }
    return true
  }

  /// Ends one batch level. Returns `true` when the outermost batch finishes and at least one
  /// mutation occurred while batching.
  public mutating func end() -> Bool {
    guard depth > 0 else { return false }
    depth -= 1
    guard depth == 0, dirty else { return false }
    dirty = false
    return true
  }
}

/// Tracks active reload generations so secondary background RPC responses from a disconnected or
/// superseded reload are discarded cleanly.
public struct HostReloadGenerationGate: Equatable, Sendable {
  public private(set) var currentGeneration: Int?
  public private(set) var isConnected = false

  public init() {}

  public mutating func begin(generation: Int) {
    currentGeneration = generation
    isConnected = true
  }

  public mutating func disconnected() {
    currentGeneration = nil
    isConnected = false
  }

  public func accepts(generation: Int) -> Bool {
    isConnected && currentGeneration == generation
  }
}
