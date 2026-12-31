import Foundation
import Synchronization

/// Only a review issued by the current team on this sign-in can be confirmed, and only once.
public struct TeamLeaveReview: Sendable {
  public struct Project: Decodable, Sendable {
    public enum Role: String, Decodable, Sendable { case lead, member }
    public let id: String
    public let code: String
    public let role: Role
    public let memberCount: Int
    public let willEmpty: Bool
  }

  fileprivate let id: UUID
  fileprivate let team: String
  fileprivate let project: String?
  fileprivate let expires: ContinuousClock.Instant?
  public let projects: [Project]
}

/// One pending team leave per sign-in. A copy of the question never carries the server token.
final class TeamLeaveScope: Sendable {
  private struct Pending {
    let id: UUID
    var token: String?
    var expiry: Task<Void, Never>?
  }

  private let pending = Mutex<Pending?>(nil)

  func begin(_ id: UUID) {
    pending.withLock {
      $0?.expiry?.cancel()
      $0 = Pending(id: id)
    }
  }

  func contains(_ id: UUID) -> Bool { pending.withLock { $0?.id == id } }

  func store(_ token: String, for id: UUID, until deadline: ContinuousClock.Instant) -> Bool {
    pending.withLock {
      guard $0?.id == id else { return false }
      $0?.token = token
      $0?.expiry = Task { [weak self] in
        do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
        self?.discard(id)
      }
      return true
    }
  }

  func discard(_ id: UUID? = nil) {
    pending.withLock {
      guard id == nil || $0?.id == id else { return }
      $0?.expiry?.cancel()
      $0 = nil
    }
  }

  func take(_ id: UUID) -> String? {
    pending.withLock { current in
      guard current?.id == id else { return nil }
      defer { current = nil }
      current?.expiry?.cancel()
      return current?.token
    }
  }
}

private struct LeavePreview: Decodable, Sendable, CustomStringConvertible {
  let projects: [TeamLeaveReview.Project]
  let scopeToken: String

  var description: String { "LeavePreview(\(projects.count) projects)" }
}

public enum TeamLeaveError: Error, Equatable, Sendable {
  case updateRequired
  case owner, lastLead([String]), lastMember, unsupported
  case changed, restoring, paused, signIn, unavailable, storage, scopeUnavailable, rateLimited
  /// The request may have reached the server. Only a fresh membership check can lift the hold.
  case unconfirmed

  fileprivate init(_ error: TeamServerError, team: TeamSync.Held? = nil, preview: [TeamLeaveReview.Project]? = nil) {
    let wholeTeam = team != nil
    switch error {
    case .updateRequired: self = .updateRequired
    case .signInNeeded: self = .signIn
    case .unreached: self = .unavailable
    case .refused(let refusal):
      self =
        switch refusal.code {
        case "leave_scope_changed" where wholeTeam: .changed
        case "leave_scope_unavailable" where wholeTeam: .scopeUnavailable
        case _ where wholeTeam && refusal.status == 429: .rateLimited
        case "team_owner": .owner
        case "last_lead": .lastLead(team?.leadProjects(refusal.lastLeadProjectIDs, preview: preview) ?? [])
        case "last_member": .lastMember
        case "restore_replay_mode": .restoring
        case "device_not_allowed", "reauth_required": .signIn
        // A frozen team gives the same response as a missing one.
        case "not_found": .unavailable
        case _ where wholeTeam && refusal.status == 403: .signIn
        default: .unavailable
        }
    }
  }
}

private extension TeamServerError {
  var needsMembershipCheck: Bool {
    switch self {
    case .unreached: true
    case .signInNeeded, .updateRequired: false
    case .refused(let refusal): refusal.status == 404 || refusal.status >= 500
    }
  }
}

public enum TeamLeaveResult: Sendable {
  case cleared, cleanupPending
}

private struct ProjectGrants: Decodable, Sendable {
  struct Grant: Decodable, Sendable {
    let accountId: String
    let role: String
  }
  let members: [Grant]
}

private struct LeaveReceipt: Decodable, Sendable {
  let accountId: String
  let status: String?
}

extension TeamSync {
  /// Discard a dismissed question, or any outstanding team leave when changing teams.
  public nonisolated func discardLeave(_ review: TeamLeaveReview? = nil) {
    requests.leaveScope.discard(review?.id)
  }

  public func reviewLeave(_ team: String, project: String? = nil) async throws(TeamLeaveError) -> TeamLeaveReview {
    let result = await inTurn(team) { () async -> Result<TeamLeaveReview, TeamLeaveError> in
      do throws(TeamLeaveError) {
        let held = try canLeave(team, project)
        held.leaveReview = nil
        let id = UUID()
        let review: TeamLeaveReview
        if let project {
          try await checkProject(held, project, account.api)
          review = TeamLeaveReview(id: id, team: team, project: project, expires: nil, projects: [])
        } else {
          review = try await previewLeave(held, id)
        }
        guard canSendLeave else {
          discardLeave(review)
          return .failure(.changed)
        }
        held.leaveReview = id
        return .success(review)
      } catch { return .failure(error) }
    }
    return try result.get()
  }

  private func previewLeave(_ held: Held, _ id: UUID) async throws(TeamLeaveError) -> TeamLeaveReview {
    let team = held.place.team
    requests.leaveScope.begin(id)
    do throws(TeamLeaveError) {
      guard requests.canLeave(team) else { throw .rateLimited }
      // The server issues the token before its response reaches us. Count the round trip
      // against the five minutes and leave the opaque token untouched.
      let expires = time.now() + .seconds(300)
      let preview: LeavePreview
      do {
        let retrying = held.saved.resumingDeparture() || !held.saved.parkedDeliveries().isEmpty
        let api = retrying ? account.api.forOneSync(waitForBudget: false) : account.api
        preview = try await api.send(
          "POST", "/api/v1/teams/\(team)/leave/preview", body: .object([:]), teamLeave: .preview(id))
      } catch {
        guard canSendLeave, requests.leaveScope.contains(id) else { throw .changed }
        if error.needsMembershipCheck, await stillIn(team, nil),
          case .refused(let refusal) = error, refusal.status == 404
        {
          guard canSendLeave, requests.leaveScope.contains(id) else { throw .changed }
          throw .unsupported
        }
        throw TeamLeaveError(error, team: held)
      }
      guard time.now() < expires else { throw .changed }
      guard !preview.scopeToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        Set(preview.projects.map(\.id)).count == preview.projects.count,
        preview.projects.allSatisfy({
          TeamIDs.bytes($0.id) != nil && !$0.code.isEmpty && AccountReading.withoutControls($0.code) == $0.code
            && $0.memberCount > 0 && $0.willEmpty == ($0.memberCount == 1)
        })
      else { throw .scopeUnavailable }
      guard canSendLeave, requests.leaveScope.store(preview.scopeToken, for: id, until: expires) else { throw .changed }
      return TeamLeaveReview(id: id, team: team, project: nil, expires: expires, projects: preview.projects)
    } catch {
      requests.leaveScope.discard(id)
      throw error
    }
  }

  /// Recheck a single project as before. A team leave is conditional on the exact preview the user saw.
  public func leave(_ review: TeamLeaveReview) async throws(TeamLeaveError) -> TeamLeaveResult {
    let result = await inTurn(review.team) { () async -> Result<TeamLeaveResult, TeamLeaveError> in
      defer { discardLeave(review) }
      do throws(TeamLeaveError) {
        guard let held = teams[review.team], held.leaveReview == review.id else { throw .changed }
        held.leaveReview = nil
        _ = try canLeave(review.team, review.project)
        if review.project == nil {
          guard requests.leaveScope.contains(review.id) else { throw .changed }
          guard requests.canLeave(review.team) else { throw .rateLimited }
        }
        // A preview never uploads keys. Only the user's confirmation retries parked slots.
        let slots = held.saved.parkedDeliveries(in: review.project)
        let retrying = !slots.isEmpty || held.saved.resumingDeparture(in: review.project)
        let batch: TeamRequestBudget.Batch
        if retrying {
          var covered = Set<TeamDepartureSlot>()
          do throws(TeamObstacle) {
            let (_, record) = try await current(review.team, account.api.forOneSync(waitForBudget: false))
            batch = try await retryParked(
              slots, held: held, team: record, excluding: [], covered: &covered, leaving: review.project,
              before: review.expires)
          } catch {
            switch error {
            case .updateRequired: throw .updateRequired
            case .tooOften: throw .rateLimited
            case .paused, .updating: throw .paused
            case .signInNeeded, .signInAgain: throw .signIn
            case .restoring: throw .restoring
            case .cannotKeep: throw .storage
            default: throw .unavailable
            }
          }
        } else {
          // The deadline applies through quota waits and the final account access check.
          guard let pass = await requests.reserve(review.project == nil ? 1 : 4, before: review.expires) else {
            throw .changed
          }
          batch = pass
        }
        defer { requests.window.release(batch.id) }
        if retrying { _ = try canLeave(review.team, review.project) }
        guard canSendLeave else { throw .changed }
        var api = account.api
        api.finalPass = batch
        if let project = review.project { try await checkProject(held, project, api) }
        guard canSendLeave, time.now() < batch.until else { throw .changed }
        return .success(try await submitLeave(held, review, api, batch))
      } catch { return .failure(error) }
    }
    return try result.get()
  }

  private var canSendLeave: Bool { !isOver && requests.isCurrent && !Task.isCancelled }

  private func canLeave(_ team: String, _ project: String?) throws(TeamLeaveError) -> Held {
    guard !requiresUpdate(team) else { throw .updateRequired }
    guard canSendLeave, let held = teams[team], TeamIDs.bytes(team) != nil,
      held.saved.detail.ending == nil, held.saved.detail.people.contains(where: \.isMe)
    else { throw .changed }
    if let project, TeamIDs.bytes(project) == nil || !held.saved.detail.projects.contains(where: { $0.id == project }) {
      throw .changed
    }
    guard !held.saved.detail.isRestoring else { throw .restoring }
    guard !held.isPaused(project) else { throw .paused }
    if project == nil {
      guard held.saved.detail.role != .owner else { throw .owner }
      guard held.saved.detail.phone == .approved else { throw .signIn }
    }
    return held
  }

  private func checkProject(
    _ held: Held, _ project: String, _ api: TeamServer
  ) async throws(TeamLeaveError) {
    let team = held.place.team
    let rows: [TeamWire.Team]
    do { rows = try await api.teams() } catch { throw TeamLeaveError(error) }
    guard let row = rows.first(where: { $0.id == team }) else { throw .changed }
    guard row.restoreReplayMode != true else { throw .restoring }
    guard TeamRole(rawValue: row.role) != nil else { throw .changed }
    let projects: [TeamWire.Project]
    do { projects = try await api.projects(team).filter { $0.id == project } } catch { throw TeamLeaveError(error) }
    guard projects.count == 1, let item = projects.first, canSendLeave else { throw .changed }
    let grants: ProjectGrants
    do { grants = try await api.get("/api/v1/teams/\(team)/projects/\(project)/members") } catch {
      throw TeamLeaveError(error)
    }
    let members = grants.members
    guard Set(members.map(\.accountId)).count == members.count,
      members.allSatisfy({ TeamIDs.bytes($0.accountId) != nil && ["member", "lead"].contains($0.role) }),
      let me = members.first(where: { $0.accountId == account.id })
    else { throw .changed }
    guard members.count > 1 else { throw .lastMember }
    if me.role == "lead", !members.contains(where: { $0.accountId != account.id && $0.role == "lead" }) {
      let name = held.saved.detail.projects.first { $0.id == project }?.name ?? Self.name(item.code) ?? project
      throw .lastLead([name])
    }
  }

  private func submitLeave(
    _ held: Held, _ review: TeamLeaveReview, _ api: TeamServer, _ batch: TeamRequestBudget.Batch
  ) async throws(TeamLeaveError) -> TeamLeaveResult {
    let project = review.project
    if project == nil, !requests.leaveScope.contains(review.id) { throw .changed }
    // Keep the intent with the encrypted state before dispatch, including across an offline restart.
    held.saved[project].departure = .pending
    do { try persist(held) } catch {
      held.saved[project].departure = nil
      throw .storage
    }
    held.sendingLeave = project ?? ""
    defer {
      held.sendingLeave = nil
      publish()
    }
    let path = "/api/v1/teams/\(held.place.team)"
    let failure: TeamLeaveError
    do throws(TeamServerError) {
      let receipt: LeaveReceipt
      if let project {
        receipt = try await api.send(
          "POST", "\(path)/projects/\(project)/leave", body: .object([:]), retryUnauthorized: false)
      } else {
        receipt = try await api.send("POST", "\(path)/leave/confirm", teamLeave: .confirm(review.id))
      }
      if !canSendLeave { throw TeamServerError.unreached }
      if receipt.accountId == account.id, project == nil ? receipt.status == "removed" : receipt.status == nil {
        var result = TeamLeaveResult.cleanupPending
        guard
          requests.commit({
            held.saved[project].departure = .confirmed
            if finishDeparture(held, project) { result = .cleared }
          })
        else { throw TeamServerError.unreached }
        return result
      }
      failure = .unavailable
    } catch {
      failure = TeamLeaveError(error, team: project == nil ? held : nil, preview: review.projects)
      // An unused last slot proves no POST was dispatched, even if access or the pass expired.
      if !requests.window.finished(batch.id) {
        cancelDeparture(held, project)
        throw canSendLeave && time.now() < batch.until ? failure : .changed
      }
      guard canSendLeave else { throw .unconfirmed }
      if !error.needsMembershipCheck {
        cancelDeparture(held, project)
        throw failure
      }
    }
    guard await stillIn(held.place.team, project), canSendLeave else { throw .unconfirmed }
    cancelDeparture(held, project)
    throw failure
  }

  func stillIn(_ team: String, _ project: String?) async -> Bool {
    let api = account.api.forOneSync()
    guard let rows = try? await api.teams(), let row = rows.first(where: { $0.id == team }),
      row.restoreReplayMode != true
    else { return false }
    guard let project else { return true }
    return (try? await api.projects(team).contains { $0.id == project }) == true
  }

  func cancelDeparture(_ held: Held, _ project: String?) {
    held.saved[project].departure = nil
    // If this fails, the next launch will check membership again before exposing the cache.
    try? persist(held)
  }
}

// MARK: - Local cleanup

extension TeamSync {
  /// Only a matching receipt authorizes cleanup. An unanswered request stays isolated until sync can resolve it.
  func retryDepartures(_ held: Held) {
    if held.saved[nil].departure == .confirmed {
      _ = finishDeparture(held, nil)
      return
    }
    for (project, scope) in held.saved.scopes where !project.isEmpty && scope.departure == .confirmed {
      _ = finishDeparture(held, project)
    }
  }

  private func finishDeparture(_ held: Held, _ project: String?) -> Bool {
    do {
      // Leave a receipt for the next launch before touching the keys. If storage is unavailable, the
      // pre-dispatch marker still prevents an offline launch from showing the old data.
      try persist(held)
      guard let project else {
        try drop(held)
        return true
      }

      var keys = held.keys
      if keys.projects.removeValue(forKey: project) != nil {
        try vault.write(keys, as: .keys, of: held.place)
        held.keys = keys
      }
      let others = held.saved.scopes.filter { $0.key != project }
      let kept = Set(others.values.flatMap { $0.resources.map { Self.file(of: $0.id) } })
      for resource in held.saved[project].resources {
        let name = Self.file(of: resource.id)
        if !kept.contains(name) { try files.delete(name, of: held.place) }
      }
      held.projects[project] = nil
      held.listed?.removeAll { $0 == project }
      held.renewals.removeAll { $0.project == project }
      held.invites = held.invites.filter { $0.value.projectId != project }
      held.saved.gone.removeAll { $0.project == project }
      held.saved.detail.hideProject(project)
      forgetProject(project, held)
      try persist(held)
      return true
    } catch {
      held.saved[project].departure = .confirmed
      return false
    }
  }
}

extension TeamSync.Held {
  /// A rejected preview has no codes. At confirmation, even a known name must belong to that preview.
  fileprivate func leadProjects(_ ids: [String], preview: [TeamLeaveReview.Project]?) -> [String] {
    guard !ids.isEmpty, let detail = visibleDetail else { return [] }
    var names: [String: String] = [:]
    for project in detail.projects { names[project.id] = project.name }
    if let preview {
      var reviewed: [String: String] = [:]
      for item in preview {
        let code = item.code.wholeMatch(of: /[A-Za-z0-9_-]{1,100}/) != nil ? item.code : nil
        reviewed[item.id] = names[item.id] ?? code
      }
      names = reviewed
    }
    let labels = ids.compactMap { names[$0] }
    return labels.count == ids.count ? labels : []
  }

  var visibleDetail: TeamDetail? {
    guard saved[nil].departure == nil || sendingLeave == "" else { return nil }
    var visible = saved.detail
    for project in visible.projects where project.id != sendingLeave && saved[project.id].departure != nil {
      visible.hideProject(project.id)
    }
    return visible
  }
}

extension TeamDetail {
  fileprivate mutating func hideProject(_ id: String) {
    if projects.contains(where: { $0.id == id }) {
      projects.removeAll { $0.id == id }
      projectCount = max(projects.count, projectCount - 1)
    }
    resources.removeAll { $0.id.project == id }
    waiting.removeAll { $0.project == id }
  }
}
