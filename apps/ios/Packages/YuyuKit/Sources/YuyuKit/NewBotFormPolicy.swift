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

/// Notice displayed when the selected home computer is removed from the list and another is picked.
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
  /// Keeps `currentHomeId` whenever it remains in `hosts` (regardless of whether it is online or
  /// offline). Switches only when the chosen computer is removed from `hosts`, surfacing an
  /// explicit notice naming both computers.
  public static func reconcileHome(
    currentHomeId: String,
    lastKnownHomeName: String,
    initialHostId: String?,
    hosts: [NewBotHostChoice]
  ) -> HomeReconciliation {
    let online = hosts.filter(\.online)
    let current = currentHomeId.isEmpty ? nil : hosts.first(where: { $0.id == currentHomeId })

    if let current {
      let label = current.name.isEmpty ? current.id : current.name
      return HomeReconciliation(homeId: current.id, homeName: label, switched: false, notice: nil)
    }

    if currentHomeId.isEmpty {
      if let initialHostId, !initialHostId.isEmpty {
        if let initialHost = hosts.first(where: { $0.id == initialHostId }) {
          let label = initialHost.name.isEmpty ? initialHost.id : initialHost.name
          return HomeReconciliation(homeId: initialHost.id, homeName: label, switched: false, notice: nil)
        }
        if let next = online.first ?? hosts.first {
          let toName = next.name.isEmpty ? next.id : next.name
          return HomeReconciliation(
            homeId: next.id,
            homeName: toName,
            switched: true,
            notice: NewBotHomeSwitchNotice(
              fromName: VisibleText.singleLine(initialHostId),
              toName: VisibleText.singleLine(toName)
            )
          )
        }
        return HomeReconciliation(homeId: initialHostId, homeName: initialHostId, switched: false, notice: nil)
      }
      if let next = online.first ?? hosts.first {
        let label = next.name.isEmpty ? next.id : next.name
        return HomeReconciliation(homeId: next.id, homeName: label, switched: false, notice: nil)
      }
      return HomeReconciliation(homeId: "", homeName: "", switched: false, notice: nil)
    }

    if let next = online.first ?? hosts.first {
      let fromName = lastKnownHomeName.isEmpty ? currentHomeId : lastKnownHomeName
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

    let keptName = lastKnownHomeName.isEmpty ? currentHomeId : lastKnownHomeName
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
    case .ssh, .mcpTool, .unsupported:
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

  /// Returns false only for a proposal that has already been handled.
  @discardableResult
  @MainActor public static func createAndOpen(
    action: OriginAction = .createAndAnswer,
    create: () async throws -> String,
    open: (String) -> Void,
    answerOrigin: @escaping @MainActor (String) async -> Void
  ) async rethrows -> Bool {
    guard action != .block else { return false }
    let id = try await create()
    open(id)
    // The proposal host may be asleep. Its reply must outlive the form.
    if action == .createAndAnswer { Task { await answerOrigin(id) } }
    return true
  }

  public struct OriginCardAnswer: Hashable, Sendable {
    public var hostId: String
    public var sessionId: String
    public var entryId: String
    public var decision: BotChangeEntry.Decision
    public var createdBotId: String?

    public init(
      hostId: String,
      sessionId: String,
      entryId: String,
      decision: BotChangeEntry.Decision,
      createdBotId: String?
    ) {
      self.hostId = hostId
      self.sessionId = sessionId
      self.entryId = entryId
      self.decision = decision
      self.createdBotId = createdBotId
    }
  }

  /// Computes how to answer the originating `bot_change` card after Bot creation succeeds:
  /// confirms with `createdBotId` when created on the same computer, or declines without a bot ID
  /// when created on another computer so the origin host does not fail looking up an unknown ID.
  public static func originCardAnswer(
    sourceHostId: String?,
    initialHostId: String?,
    sourceSessionId: String?,
    sourceEntryId: String?,
    createdOnHostId: String,
    createdBotId: String
  ) -> OriginCardAnswer? {
    guard
      let originHostId = originAnswerHostId(
        sourceHostId: sourceHostId,
        initialHostId: initialHostId,
        sourceSessionId: sourceSessionId,
        sourceEntryId: sourceEntryId
      ), let sessionId = sourceSessionId, let entryId = sourceEntryId
    else { return nil }
    let sameHost = originHostId == createdOnHostId
    return OriginCardAnswer(
      hostId: originHostId,
      sessionId: sessionId,
      entryId: entryId,
      decision: sameHost ? .confirm : .decline,
      createdBotId: sameHost ? createdBotId : nil
    )
  }

  /// Captures both the grant and the active home computer ID at the moment a full-access
  /// confirmation alert opens, so the displayed target and the confirmed computer always match.
  public struct PendingFullGrantConfirmation: Hashable, Sendable {
    public var grant: BotGrant
    public var hostId: String

    public init(grant: BotGrant, hostId: String) {
      self.grant = grant
      self.hostId = hostId
    }
  }

  public struct FullGrantConfirmationResult: Hashable, Sendable {
    public var grants: [BotGrant]
    public var verifiedFullGrantIds: Set<String>
    public var applied: Bool

    public init(
      grants: [BotGrant],
      verifiedFullGrantIds: Set<String>,
      applied: Bool
    ) {
      self.grants = grants
      self.verifiedFullGrantIds = verifiedFullGrantIds
      self.applied = applied
    }
  }

  /// Applies a full-access confirmation only when `currentHomeId` still matches `pending.hostId`.
  public static func applyFullGrantConfirmation(
    pending: PendingFullGrantConfirmation,
    currentHomeId: String,
    grants: [BotGrant],
    verifiedFullGrantIds: Set<String>
  ) -> FullGrantConfirmationResult {
    guard !pending.hostId.isEmpty, pending.hostId == currentHomeId else {
      return FullGrantConfirmationResult(
        grants: grants,
        verifiedFullGrantIds: verifiedFullGrantIds,
        applied: false
      )
    }
    let confirmed = pending.grant.withLevel(.full)
    var nextVerified = verifiedFullGrantIds
    nextVerified.insert(confirmed.id)
    return FullGrantConfirmationResult(
      grants: BotGrant.merging(grants, with: [confirmed]),
      verifiedFullGrantIds: nextVerified,
      applied: true
    )
  }

  public enum OriginAction: Sendable {
    case createAndAnswer, createOnly, block
  }

  /// A cached conversation can outlive its subscription. Ask the origin once before relying on it.
  @MainActor public static func originAction(
    entries: [ThreadEntry]?, entryId: String, isWatched: Bool, hostNow: @autoclosure () -> Double,
    fetch: () async -> ThreadEntry?
  ) async -> OriginAction {
    if !isWatched || entries == nil, let fresh = await fetch() {
      return originAction(entries: [fresh], entryId: entryId, hostNow: hostNow())
    }
    guard let entries else { return .createAndAnswer }
    return originAction(entries: entries, entryId: entryId, hostNow: hostNow())
  }

  /// Expiry ends the proposal, not the draft. A decision elsewhere still takes precedence.
  public static func originAction(entries: [ThreadEntry], entryId: String, hostNow: Double) -> OriginAction {
    for case .botChange(let change) in entries where change.id == entryId && change.action == .create {
      switch change.outcome {
      case .expired: return .createOnly
      case nil:
        return change.expiresAt > 0 && change.expiresAt <= hostNow ? .createOnly : .createAndAnswer
      default: return .block
      }
    }
    return .block
  }

  /// Pops the next queued full-access confirmation that still matches `currentHomeId`, skipping
  /// stale prompts queued for an earlier computer.
  public static func nextPendingFullGrantConfirmation(
    queue: [PendingFullGrantConfirmation],
    currentHomeId: String
  ) -> (next: PendingFullGrantConfirmation?, remaining: [PendingFullGrantConfirmation]) {
    var rest = queue
    while !rest.isEmpty {
      let candidate = rest.removeFirst()
      if !candidate.hostId.isEmpty, candidate.hostId == currentHomeId {
        return (candidate, rest)
      }
    }
    return (nil, [])
  }
}
