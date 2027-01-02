import Observation
import SwiftUI
import YuyuKit

/// Non-persisted Swarm UI coordination state shared across session header, thread approval rows,
/// session list member rows, and the Swarm panel.
@Observable
@MainActor
final class SwarmUiState {
  struct ApprovalOpenRequest: Equatable {
    let swarmKey: String
    let sessionId: String
    let entryId: String?
    let nonce: Int
  }

  static let shared = SwarmUiState()

  /// Shared focused member id per Swarm (`"\(hostId)\n\(swarmId)"`), nil for Everyone.
  private(set) var focusBySwarm: [String: String] = [:]
  /// One-shot request from the thread-end approval row to pop open a specific waiting approval block.
  private(set) var approvalOpenRequest: ApprovalOpenRequest?

  private var nextNonce = 0

  private init() {}

  func focus(for swarmKey: String) -> String? {
    focusBySwarm[swarmKey]
  }

  func setFocus(_ memberId: String?, for swarmKey: String) {
    if let memberId, !memberId.isEmpty {
      if focusBySwarm[swarmKey] != memberId {
        focusBySwarm[swarmKey] = memberId
      }
    } else if focusBySwarm[swarmKey] != nil {
      focusBySwarm.removeValue(forKey: swarmKey)
    }
  }

  func requestApprovalOpen(swarmKey: String, sessionId: String, entryId: String?) {
    nextNonce += 1
    approvalOpenRequest = ApprovalOpenRequest(
      swarmKey: swarmKey, sessionId: sessionId, entryId: entryId, nonce: nextNonce)
  }

  func clearApprovalOpen(nonce: Int) {
    if approvalOpenRequest?.nonce == nonce {
      approvalOpenRequest = nil
    }
  }

  func removeHost(_ hostId: String) {
    let prefix = "\(hostId)\n"
    focusBySwarm = focusBySwarm.filter { !$0.key.hasPrefix(prefix) }
    if approvalOpenRequest?.swarmKey.hasPrefix(prefix) == true {
      approvalOpenRequest = nil
    }
  }
}

/// Live Swarm state for a session (either as Coordinator or as a Worker member following its
/// Coordinator's snapshot), shared across the session header, thread-end approval rows,
/// Workbench tile, and Swarm panel.
@Observable
@MainActor
final class SwarmSessionModel {
  private struct MemberBinding {
    let memberName: String
    let sessionId: String
    let summary: SessionSummary
  }

  let hostId: String
  let sessionId: String
  @ObservationIgnored private weak var host: HostModel?
  private(set) var snapshot: SwarmSnapshot?
  private(set) var memberInfo: SwarmMemberInfo?
  private(set) var coordinatorSessionId: String?
  private(set) var loaded = false
  private(set) var error: String?
  var actionToast: MarketToast?

  private var requestState = SwarmApprovalRequestState()
  private var requestsGeneration = 0

  @ObservationIgnored private var followers = 0
  @ObservationIgnored private var followTask: Task<Void, Never>?
  @ObservationIgnored private var conversationResolution = SwarmConversationResolutionCache()
  private static var cache = HostSessionModelCache<HostModel, SwarmSessionModel>(maxEntries: 24)

  static func of(_ session: SessionModel) -> SwarmSessionModel {
    of(host: session.host, sessionId: session.id)
  }

  static func of(host: HostModel, sessionId: String) -> SwarmSessionModel {
    cache.getOrCreate(
      host: host,
      hostId: host.id,
      sessionId: sessionId,
      isActive: { $0.followers > 0 },
      onEvict: { $0.stop() },
      make: { SwarmSessionModel(host: host, sessionId: sessionId) }
    )
  }

  static func cached(host: HostModel, sessionId: String) -> SwarmSessionModel? {
    cache.cached(host: host, hostId: host.id, sessionId: sessionId, onEvict: { $0.stop() })
  }

  static func cached(hostId: String, sessionId: String) -> SwarmSessionModel? {
    cache.cached(hostId: hostId, sessionId: sessionId, onEvict: { $0.stop() })
  }

  static func removeHost(_ hostId: String) {
    cache.removeHost(hostId, onEvict: { $0.stop() })
  }

  static func trimMemory() {
    cache.trimMemory(isActive: { $0.followers > 0 }, onEvict: { $0.stop() })
  }

  private init(host: HostModel, sessionId: String) {
    self.hostId = host.id
    self.host = host
    self.sessionId = sessionId
  }

  isolated deinit {
    followTask?.cancel()
  }

  func stop() {
    followTask?.cancel()
    followTask = nil
    requestState.reset()
    conversationResolution.reset()
  }

  /// Root Coordinator session id resolved from metadata, snapshot, or parent chain.
  var resolvedCoordinatorId: String? {
    if let coordinatorSessionId { return coordinatorSessionId }
    guard let host else { return nil }
    if snapshot != nil || host.loadedThread(sessionId)?.swarm != nil || host.summary(sessionId)?.swarm != nil {
      return sessionId
    }
    var visited: Set<String> = [sessionId]
    var cursor = host.summary(sessionId)?.parentId ?? host.loadedThread(sessionId)?.session.parentId
    for _ in 0..<12 {
      guard let id = cursor, visited.insert(id).inserted else { break }
      if host.loadedThread(id)?.swarm != nil || host.summary(id)?.swarm != nil {
        return id
      }
      cursor = host.summary(id)?.parentId ?? host.loadedThread(id)?.session.parentId
    }
    return nil
  }

  /// Stable key for Swarm-scoped UI state (`focusBySwarm` and approval open requests).
  var swarmKey: String {
    let id = effectiveSnapshot?.swarmId ?? resolvedCoordinatorId ?? sessionId
    return "\(hostId)\n\(id)"
  }

  /// Live snapshot from `SwarmSessionModel`, falling back to the loaded Coordinator `ThreadState`.
  var effectiveSnapshot: SwarmSnapshot? {
    if let snapshot { return snapshot }
    guard let host else { return nil }
    if let coordId = resolvedCoordinatorId, let threadSwarm = host.loadedThread(coordId)?.swarm {
      return threadSwarm
    }
    return host.loadedThread(sessionId)?.swarm
  }

  var effectiveBadge: SwarmBadgeSummary? {
    if let snap = effectiveSnapshot {
      return snap.badgeSummary(waitingApprovalCount: pendingApprovals.count)
    }
    guard let host else { return nil }
    if let coordId = resolvedCoordinatorId, let summaryBadge = host.summary(coordId)?.swarm {
      return summaryBadge
    }
    return host.summary(sessionId)?.swarm
  }

  var hasSwarm: Bool {
    effectiveSnapshot != nil || memberInfo != nil || effectiveBadge != nil
  }

  /// Activity counts shared by the session header entry and the lanes card header.
  var activityCounts: SwarmActivityCounts {
    countSwarmActivity(snapshot: effectiveSnapshot, pendingApprovals: pendingApprovals, badge: effectiveBadge)
  }

  /// What each member runs as its Coordinator's menus name it, by member id.
  func models(of agents: [SwarmLaneAgent]) -> [String: RanModel] {
    guard let host, let coordinator = resolvedCoordinatorId else { return [:] }
    return agents.reduce(into: [:]) { $0[$1.id] = host.ranModel(swarm: $1.model, coordinator: coordinator) }
  }

  /// Turn start timestamps keyed by lowercased member name, for running block anchoring.
  var memberTurnStartedAt: [String: Double] {
    var map: [String: Double] = [:]
    for binding in memberBindings {
      if let started = binding.summary.turnStartedAt {
        map[binding.memberName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()] = started
      }
    }
    return map
  }

  /// Pending approval requests across all members of this Swarm.
  var pendingApprovals: [SwarmPendingApproval] {
    let _ = requestsGeneration
    let fallbackTitle = String(localized: "Approval requested")
    var out: [SwarmPendingApproval] = []
    for binding in memberBindings where binding.summary.permissionCount > 0 || binding.summary.attention == .permission
    {
      let sid = binding.sessionId
      let bucket = requestState.bucket(for: sid)
      let threadEntries = waitingEntries(in: host?.loadedThread(sid))
      let entries = requestState.waitingEntries(sessionId: sid, thread: threadEntries)
      let askedAt = bucket?.askedAt ?? [:]

      var added = 0
      for entry in entries {
        if let approval = Self.extractApproval(
          entry: entry, binding: binding, askedAtMs: askedAt[entry.id], fallbackTitle: fallbackTitle)
        {
          out.append(approval)
          added += 1
        }
      }
      if requestState.shouldSynthesizePendingPlaceholder(
        sessionId: sid, addedCount: added, skippedOptimistic: requestState.hasOptimisticAnswer(for: sid))
      {
        let activityText = binding.summary.activity?.shownText
        out.append(
          SwarmPendingApproval(
            memberName: binding.memberName,
            sessionId: sid,
            entryId: "pending",
            requestId: nil,
            title: activityText ?? fallbackTitle,
            requestedAt: binding.summary.updatedAt,
            approveOptionId: nil,
            rejectOptionId: nil))
      }
    }
    return out
  }

  /// Dependency token for SwiftUI `.task(id:)` to refresh pending member requests whenever waiting sessions change.
  var waitingRequestsKey: String {
    let connected = host?.state.isConnected == true ? "1" : "0"
    let waiting =
      memberBindings
      .filter { $0.summary.permissionCount > 0 || $0.summary.attention == .permission }
      .map { "\($0.sessionId):\($0.summary.permissionCount):\(Int($0.summary.updatedAt))" }
      .joined(separator: ",")
    return "\(connected)|\(requestsGeneration)|\(waiting)"
  }

  private func connectedClient() -> HostClient? {
    guard let host, host.state.isConnected else { return nil }
    return host.client
  }

  func reload() async {
    guard let client = connectedClient() else { return }
    do {
      let state = try await client.sessionSwarmState(sessionId)
      guard host != nil else { return }
      apply(state)
      error = nil
    } catch {
      guard let host else { return }
      if !loaded { self.error = host.words(for: error) }
    }
    guard host != nil else { return }
    loaded = true
    await refreshPendingApprovals(force: true)
  }

  /// Fetches `sessions.requests` for waiting member sessions not yet cached at the current signature.
  func refreshPendingApprovals(force: Bool = false) async {
    guard let client = connectedClient() else { return }
    let waiting = memberBindings.filter { $0.summary.permissionCount > 0 || $0.summary.attention == .permission }
    let waitingIds = Set(waiting.map(\.sessionId))
    if requestState.needsPrune(waitingSessionIds: waitingIds) {
      requestState.prune(waitingSessionIds: waitingIds)
    }

    for binding in waiting {
      guard !Task.isCancelled, host != nil else { return }
      let sid = binding.sessionId
      let signature = "swarm:\(binding.summary.permissionCount):\(Int(binding.summary.updatedAt)):\(requestsGeneration)"
      guard requestState.shouldFetch(sessionId: sid, signature: signature, force: force),
        let token = requestState.beginFetch(sessionId: sid, signature: signature, force: force)
      else { continue }
      do {
        let result = try await client.requests(sid)
        guard !Task.isCancelled, host != nil else {
          requestState.recordFailure(sessionId: sid, token: token)
          return
        }
        let stillWaiting = memberBindings.contains {
          $0.sessionId == sid && ($0.summary.permissionCount > 0 || $0.summary.attention == .permission)
        }
        guard stillWaiting else {
          requestState.recordFailure(sessionId: sid, token: token)
          continue
        }
        let entries = result.entries.map { ThreadEntry(json: $0) }.filter(Self.isWaitingEntry)
        requestState.recordSuccess(
          sessionId: sid,
          signature: signature,
          token: token,
          entries: entries,
          askedAt: result.askedAt ?? [:])
      } catch {
        requestState.recordFailure(sessionId: sid, token: token)
      }
    }
  }

  /// Answers a pending Swarm member approval inline via `HostClient.respondToPermission`.
  /// Falls back to opening the member session when the request has no simple allow/reject option.
  func answerApproval(
    _ approval: SwarmPendingApproval,
    approve: Bool,
    onFallbackOpenSession: ((String) -> Void)? = nil
  ) async {
    let optionId = approve ? approval.approveOptionId : approval.rejectOptionId
    guard let requestId = approval.requestId, let optionId, !optionId.isEmpty else {
      onFallbackOpenSession?(approval.sessionId)
      return
    }
    if approve {
      guard await AppLock.mayAllow(), let host else { return }
      let folder =
        host.summary(approval.sessionId)?.folder.nilIfEmpty
        ?? host.loadedThread(approval.sessionId)?.session.projectPath.nilIfEmpty
      let stillOpen =
        requestState.bucket(for: approval.sessionId)?.entries.contains { entry in
          switch entry {
          case .tool(let tool):
            return tool.id == approval.entryId
              && tool.permission?.requestId == requestId
              && AskedSubject(tool, folder: folder) == approval.subject
          case .botWorkRequest(let work):
            return work.id == approval.entryId
              && work.permission?.requestId == requestId
              && AskedSubject(work.syntheticToolEntry, folder: folder) == approval.subject
          default:
            return false
          }
        } ?? false
      guard stillOpen else { return }
    }
    guard let client = host?.client else { return }
    let answerKey = approval.id
    requestState.markOptimisticallyAnswered(answerKey)
    do {
      try await client.respondToPermission(approval.sessionId, requestId: requestId, optionId: optionId)
      guard host != nil else { return }
      requestsGeneration += 1
      await refreshPendingApprovals(force: true)
    } catch let err as HostRequestError where err.answeredAlready || err.code == "not_found" {
      guard host != nil else { return }
      requestsGeneration += 1
      await refreshPendingApprovals(force: true)
    } catch {
      requestState.clearOptimisticallyAnswered(answerKey)
      if let words = host?.words(for: error) {
        actionToast = MarketToast(text: words, ok: false)
      }
    }
  }

  /// Subscribes to live `session.patch` and `sessions.updated` events while any Swarm view is shown.
  func follow() async {
    followers += 1
    if followTask == nil, host != nil {
      followTask = Task { [weak self] in await self?.runFollow() }
    }
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(3600))
    }
    followers = max(0, followers - 1)
    if followers == 0 {
      followTask?.cancel()
      followTask = nil
    }
  }

  private func apply(_ state: SessionSwarmState) {
    if let next = state.snapshot {
      snapshot = next
    }
    memberInfo = state.memberInfo
    coordinatorSessionId = state.coordinatorSessionId
  }

  private func runFollow() async {
    guard let updates = host?.updates() else { return }
    await reload()
    for await update in updates {
      guard !Task.isCancelled, host != nil else { break }
      switch update {
      case .connected, .foreground:
        await reload()
      case .event(let json):
        let watchId = resolvedCoordinatorId ?? sessionId
        if let updated = SwarmSnapshot.fromEvent(json, sessionId: watchId) {
          snapshot = updated
          loaded = true
          await refreshPendingApprovals()
        } else if watchId != sessionId, let updated = SwarmSnapshot.fromEvent(json, sessionId: sessionId) {
          snapshot = updated
          loaded = true
          await refreshPendingApprovals()
        } else if let type = json["type"]?.stringValue,
          type == "sessions.updated" || type == "session.patch" || type == "sessions.list"
        {
          await refreshPendingApprovals()
        }
      default:
        break
      }
    }
  }

  // MARK: Member bindings & approval extraction

  private var memberBindings: [MemberBinding] {
    guard let host, let coordId = resolvedCoordinatorId else { return [] }
    var out: [MemberBinding] = []
    var seenSessionIds: Set<String> = []

    func addBinding(memberName: String, sid: String) {
      guard seenSessionIds.insert(sid).inserted,
        let summary = host.summary(sid),
        summary.archivedAt == nil
      else { return }
      out.append(MemberBinding(memberName: memberName, sessionId: sid, summary: summary))
    }

    if let snap = effectiveSnapshot {
      for member in snap.members {
        if let sid = resolveMemberSessionId(member, members: snap.members, coordinatorSessionId: coordId) {
          addBinding(memberName: member.name, sid: sid)
        }
      }
    } else {
      addBinding(memberName: "coordinator", sid: coordId)
      for summary in host.subagents(of: coordId) {
        var rawName = summary.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        while rawName.hasPrefix("@") { rawName.removeFirst() }
        addBinding(memberName: rawName.isEmpty ? summary.id : rawName, sid: summary.id)
      }
    }
    return out
  }

  private func resolveMemberSessionId(
    _ member: SwarmMember, members: [SwarmMember], coordinatorSessionId: String
  ) -> String? {
    #if DEBUG
      Speed2Probe.update { $0.swarmResolveCalls += 1 }
    #endif
    if member.role == .coordinator { return coordinatorSessionId }
    guard let host else { return nil }
    if let sid = member.sessionId, host.summary(sid) != nil { return sid }
    if !member.conversationId.isEmpty {
      let acpGeneration = host.acpSessionIdGeneration
      if let sid = conversationResolution.resolve(
        conversationId: member.conversationId,
        members: members,
        acpGeneration: acpGeneration,
        scan: { host.sessionIds(matchingAcpSessionIds: $0) }
      ) {
        return sid
      }
    }
    let normalized = member.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    for summary in host.subagents(of: coordinatorSessionId) {
      let title = summary.title?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
      if title == normalized || title == "@\(normalized)" {
        return summary.id
      }
    }
    return nil
  }

  private func waitingEntries(in state: ThreadState?) -> [ThreadEntry] {
    guard let state else { return [] }
    return state.entries.filter(Self.isWaitingEntry)
  }

  private static func isWaitingEntry(_ entry: ThreadEntry) -> Bool {
    guard let req = OpenRequest(entry) else { return false }
    return !req.calm
  }

  private static func extractApproval(
    entry: ThreadEntry,
    binding: MemberBinding,
    askedAtMs: Double?,
    fallbackTitle: String
  ) -> SwarmPendingApproval? {
    guard isWaitingEntry(entry) else { return nil }
    let requestedAt = askedAtMs ?? binding.summary.updatedAt

    // Plain permissions (including requests asking for extra access, which strip approveOptionId)
    // keep subject and rejectOptionId so the popover offers only Open request and Reject.
    if let plain = SwarmPendingApproval(
      entry: entry, memberName: binding.memberName, sessionId: binding.sessionId, requestedAt: requestedAt,
      fallbackTitle: fallbackTitle, folder: binding.summary.folder.nilIfEmpty)
    {
      return plain
    }

    let genericTitle: String
    switch entry {
    case .tool(let tool):
      genericTitle = SwarmPendingApproval.fallbackToolTitle(tool, fallbackTitle: fallbackTitle)
    case .deviceAccess(let e): genericTitle = e.deviceName
    case .surfaceAccess(let e): genericTitle = e.targetName
    case .fileAccess(let e):
      genericTitle =
        e.reason.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? e.paths.first ?? fallbackTitle
    case .genui(let e): genericTitle = e.title.nilIfEmpty ?? fallbackTitle
    case .decision(let e): genericTitle = e.title.nilIfEmpty ?? fallbackTitle
    default: genericTitle = fallbackTitle
    }
    return SwarmPendingApproval(
      memberName: binding.memberName,
      sessionId: binding.sessionId,
      entryId: entry.id,
      requestId: nil,
      title: genericTitle,
      requestedAt: requestedAt,
      approveOptionId: nil,
      rejectOptionId: nil)
  }
}

private extension String {
  var nilIfEmpty: String? {
    isEmpty ? nil : self
  }
}

extension HostModel {
  /// Returns Swarm sidebar members (excluding the Coordinator) for a session list row.
  @MainActor
  func swarmSidebarMembers(for summary: SessionSummary) -> [SwarmSidebarMember] {
    let snapshot =
      loadedThread(summary.id)?.swarm ?? SwarmSessionModel.cached(host: self, sessionId: summary.id)?.snapshot
    let hasSwarm = summary.swarm != nil || snapshot != nil
    guard hasSwarm else { return [] }
    return deriveSwarmSidebarMembers(
      hasSwarm: hasSwarm,
      snapshot: snapshot,
      subagents: subagents(of: summary.id)
    )
  }

  /// Stable Swarm state key for a coordinator session summary.
  @MainActor
  func swarmKey(for coordinator: SessionSummary) -> String {
    let snapshot =
      loadedThread(coordinator.id)?.swarm
      ?? SwarmSessionModel.cached(host: self, sessionId: coordinator.id)?.snapshot
    let swarmId = snapshot?.swarmId ?? coordinator.id
    return "\(id)\n\(swarmId)"
  }
}

extension AppModel {
  /// Opens a Swarm sidebar member row: navigates to its member session when available, or focuses
  /// that member in the Coordinator's Swarm panel otherwise.
  @MainActor
  func openSwarmSidebarMember(
    host: HostModel,
    coordinator: SessionSummary,
    member: SwarmSidebarMember
  ) {
    if let sid = member.sessionId, host.summary(sid) != nil {
      open(SessionRef(hostId: host.id, sessionId: sid), regular: usesSplitSelection)
      return
    }
    SwarmUiState.shared.setFocus(member.name, for: host.swarmKey(for: coordinator))
    open(.workbenchPanel(SessionRef(hostId: host.id, sessionId: coordinator.id), .swarm))
  }
}
