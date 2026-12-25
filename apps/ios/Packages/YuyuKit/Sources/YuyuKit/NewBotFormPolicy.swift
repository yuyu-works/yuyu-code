import Foundation

/// Minimal snapshot of a paired computer used by `NewBotPage` home-selection reconciliation.
public struct NewBotHostChoice: Hashable, Sendable {
  public var id: String
  public var name: String
  public var online: Bool

  public init(id: String, name: String, online: Bool) {
    self.id = id
    self.name = name
    self.online = online
  }
}

/// Notice displayed when the selected home computer goes offline or disappears and another is picked.
public struct NewBotHomeSwitchNotice: Hashable, Sendable {
  public var fromName: String
  public var toName: String

  public init(fromName: String, toName: String) {
    self.fromName = fromName
    self.toName = toName
  }
}

/// Pure rules for `NewBotPage`: stable home-computer and agent selection, local full-access
/// re-confirmation on home switch, and origin-host confirmation routing.
public enum NewBotFormPolicy {
  public struct HomeReconciliation: Hashable, Sendable {
    public var homeId: String
    public var homeName: String
    public var switched: Bool
    public var notice: NewBotHomeSwitchNotice?

    public init(homeId: String, homeName: String, switched: Bool, notice: NewBotHomeSwitchNotice?) {
      self.homeId = homeId
      self.homeName = homeName
      self.switched = switched
      self.notice = notice
    }
  }

  public struct AgentReconciliation: Hashable, Sendable {
    public var agentId: String
    public var changed: Bool

    public init(agentId: String, changed: Bool) {
      self.agentId = agentId
      self.changed = changed
    }
  }

  /// Reconciles the chosen home computer against the latest host list.
  /// Keeps `currentHomeId` whenever it is still online, regardless of other computers joining or
  /// leaving. Switches only when the chosen computer is genuinely unavailable/offline and another
  /// online computer exists, surfacing an explicit notice whenever a chosen computer is replaced.
  public static func reconcileHome(
    currentHomeId: String,
    lastKnownHomeName: String,
    initialHostId: String?,
    hosts: [NewBotHostChoice]
  ) -> HomeReconciliation {
    let online = hosts.filter(\.online)
    let current = currentHomeId.isEmpty ? nil : hosts.first(where: { $0.id == currentHomeId })

    if let current, current.online {
      let label = current.name.isEmpty ? current.id : current.name
      return HomeReconciliation(homeId: current.id, homeName: label, switched: false, notice: nil)
    }

    if currentHomeId.isEmpty {
      if let initialHostId, !initialHostId.isEmpty {
        let initialHost = hosts.first(where: { $0.id == initialHostId })
        if let initialHost, initialHost.online {
          let label = initialHost.name.isEmpty ? initialHost.id : initialHost.name
          return HomeReconciliation(homeId: initialHost.id, homeName: label, switched: false, notice: nil)
        }
        if let next = online.first {
          let fromName = (initialHost?.name.isEmpty == false ? initialHost!.name : initialHostId)
          let toName = next.name.isEmpty ? next.id : next.name
          return HomeReconciliation(
            homeId: next.id,
            homeName: toName,
            switched: true,
            notice: NewBotHomeSwitchNotice(
              fromName: VisibleText.singleLine(fromName),
              toName: VisibleText.singleLine(toName)
            )
          )
        }
        let fallbackName = (initialHost?.name.isEmpty == false ? initialHost!.name : initialHostId)
        return HomeReconciliation(homeId: initialHostId, homeName: fallbackName, switched: false, notice: nil)
      }
      if let next = online.first {
        let label = next.name.isEmpty ? next.id : next.name
        return HomeReconciliation(homeId: next.id, homeName: label, switched: false, notice: nil)
      }
      if let first = hosts.first {
        let label = first.name.isEmpty ? first.id : first.name
        return HomeReconciliation(homeId: first.id, homeName: label, switched: false, notice: nil)
      }
      return HomeReconciliation(homeId: "", homeName: "", switched: false, notice: nil)
    }

    if let next = online.first {
      let fromName: String
      if let current, !current.name.isEmpty {
        fromName = current.name
      } else if !lastKnownHomeName.isEmpty {
        fromName = lastKnownHomeName
      } else {
        fromName = currentHomeId
      }
      let toName = next.name.isEmpty ? next.id : next.name
      return HomeReconciliation(
        homeId: next.id,
        homeName: toName,
        switched: true,
        notice: NewBotHomeSwitchNotice(
          fromName: VisibleText.singleLine(fromName),
          toName: VisibleText.singleLine(toName)
        )
      )
    }

    let keptName: String
    if let current, !current.name.isEmpty {
      keptName = current.name
    } else if !lastKnownHomeName.isEmpty {
      keptName = lastKnownHomeName
    } else {
      keptName = currentHomeId
    }
    return HomeReconciliation(homeId: currentHomeId, homeName: keptName, switched: false, notice: nil)
  }

  /// Keeps the chosen agent while it remains in `availableAgentIds` (or while choices are still
  /// loading). Switches to the first available choice only when empty or genuinely absent.
  public static func reconcileAgent(
    currentAgentId: String,
    availableAgentIds: [String]
  ) -> AgentReconciliation {
    guard !availableAgentIds.isEmpty else {
      return AgentReconciliation(agentId: currentAgentId, changed: false)
    }
    if !currentAgentId.isEmpty, availableAgentIds.contains(currentAgentId) {
      return AgentReconciliation(agentId: currentAgentId, changed: false)
    }
    let next = availableAgentIds[0]
    return AgentReconciliation(agentId: next, changed: !currentAgentId.isEmpty && currentAgentId != next)
  }

  public struct HomeSwitchGrantsResult: Hashable, Sendable {
    public var grants: [BotGrant]
    public var pendingFullGrants: [BotGrant]
    public var verifiedFullGrantIds: Set<String>

    public init(
      grants: [BotGrant],
      pendingFullGrants: [BotGrant],
      verifiedFullGrantIds: Set<String>
    ) {
      self.grants = grants
      self.pendingFullGrants = pendingFullGrants
      self.verifiedFullGrantIds = verifiedFullGrantIds
    }
  }

  /// True when `grant` targets the Bot's home computer (`hostId == nil` or empty).
  public static func isLocalHostGrant(_ grant: BotGrant) -> Bool {
    switch grant {
    case .project(let hostId, _, _, _, _),
      .folder(let hostId, _, _, _, _),
      .computer(let hostId, _, _):
      return hostId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true
    case .ssh, .mcpTool:
      return false
    }
  }

  /// Reconciles grants and full-access verification when the home computer changes.
  /// Clears all prior full-access verification marks, pulls local (`hostId == nil`) full-access
  /// grants out for re-confirmation against the new computer, and keeps non-full local grants as
  /// well as explicit remote/SSH/MCP grants intact.
  public static func switchHomeGrants(
    grants: [BotGrant],
    pendingFullGrants: [BotGrant],
    verifiedFullGrantIds _: Set<String>
  ) -> HomeSwitchGrantsResult {
    var kept: [BotGrant] = []
    var reconfirm: [BotGrant] = []
    var seenIds: Set<String> = []

    for pending in pendingFullGrants where isLocalHostGrant(pending) && pending.isFullAccess {
      if seenIds.insert(pending.id).inserted {
        reconfirm.append(pending)
      }
    }
    for grant in grants {
      if isLocalHostGrant(grant) && grant.isFullAccess {
        if seenIds.insert(grant.id).inserted {
          reconfirm.append(grant)
        }
      } else {
        kept.append(grant)
      }
    }
    return HomeSwitchGrantsResult(
      grants: kept,
      pendingFullGrants: reconfirm,
      verifiedFullGrantIds: []
    )
  }

  /// Returns the computer ID that owns the originating `bot_change` card, never the switched home
  /// computer. Returns nil when the form did not start from a `bot_change` card.
  public static func originAnswerHostId(
    sourceHostId: String?,
    initialHostId: String?,
    sourceSessionId: String?,
    sourceEntryId: String?
  ) -> String? {
    guard let session = sourceSessionId, !session.isEmpty,
      let entry = sourceEntryId, !entry.isEmpty
    else { return nil }
    if let sourceHostId, !sourceHostId.isEmpty { return sourceHostId }
    if let initialHostId, !initialHostId.isEmpty { return initialHostId }
    return nil
  }
}
