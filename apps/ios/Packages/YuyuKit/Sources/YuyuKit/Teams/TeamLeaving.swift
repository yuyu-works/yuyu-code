import Foundation

/// Only a review issued by the current team on this sign-in can be confirmed, and only once.
public struct TeamLeaveReview: Sendable {
  fileprivate let id = UUID()
  fileprivate let team: String
  fileprivate let project: String?
  fileprivate let projects: Set<String>
  fileprivate let empty: Set<String>
  public let emptyProjects: [String]
}

public enum TeamLeaveError: Error, Equatable, Sendable {
  case owner, lastLead([String]), lastMember
  case changed, restoring, paused, signIn, unavailable, storage
  /// The request may have reached the server. Only a fresh membership check can lift the hold.
  case unconfirmed

  fileprivate init(_ error: TeamServerError) {
    switch error {
    case .signInNeeded: self = .signIn
    case .unreached: self = .unavailable
    case .refused(let refusal):
      self =
        switch refusal.code {
        case "team_owner": .owner
        case "last_lead": .lastLead([])
        case "last_member": .lastMember
        case "restore_replay_mode": .restoring
        case "device_not_allowed", "reauth_required": .signIn
        // A frozen team gives the same response as a missing one.
        case "not_found": .unavailable
        default: .unavailable
        }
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
  /// Keep the usual headroom for other requests. A new review or a different team does not start a new minute.
  private func takeLeaveRequest(_ team: String, submitting: Bool = false) async -> Bool {
    // Leave room for the POST so the last grant check does not go stale waiting for another minute.
    let limit = TeamServer.requestsPerSync - (submitting ? 0 : 1)
    while !isOver && !Task.isCancelled {
      let now = time.now()
      leaveRequests.removeAll { now - $0 >= .seconds(60) }
      guard leaveRequests.count >= limit, let first = leaveRequests.first else {
        leaveRequests.append(now)
        return true
      }
      // inTurn allows one waiter per team. Either the caller or end() can stop it.
      let wait = Task { try await time.sleep(first + .seconds(60)) }
      leaveWaits[team] = wait
      defer { leaveWaits[team] = nil }
      let result = await withTaskCancellationHandler {
        await wait.result
      } onCancel: {
        wait.cancel()
      }
      if case .failure = result { return false }
    }
    return false
  }

  private func leaveChecks(_ team: String) -> TeamServer {
    account.api.forLeaveChecks { await self.takeLeaveRequest(team) }
  }

  /// Reads the current grants, not the signed history, which may still include people who left.
  public func reviewLeave(_ team: String, project: String? = nil) async throws(TeamLeaveError) -> TeamLeaveReview {
    let result = await inTurn(team) { () async -> Result<TeamLeaveReview, TeamLeaveError> in
      do throws(TeamLeaveError) {
        let held = try canLeave(team, project)
        held.leaveReview = nil
        let review = try await review(held, project, leaveChecks(team))
        guard !isOver, !Task.isCancelled else { return .failure(.changed) }
        held.leaveReview = review.id
        return .success(review)
      } catch { return .failure(error) }
    }
    return try result.get()
  }

  /// Rechecks the consequences after confirmation. No background work ever repeats the POST.
  public func leave(_ review: TeamLeaveReview) async throws(TeamLeaveError) -> TeamLeaveResult {
    let result = await inTurn(review.team) { () async -> Result<TeamLeaveResult, TeamLeaveError> in
      do throws(TeamLeaveError) {
        let held = try canLeave(review.team, review.project)
        guard held.leaveReview == review.id else { return .failure(.changed) }
        held.leaveReview = nil
        let api = leaveChecks(review.team)
        _ = try await self.review(held, review.project, api, confirming: review)
        // Never persist an intent while still waiting for permission to send it.
        guard await takeLeaveRequest(review.team, submitting: true), !isOver, !Task.isCancelled else {
          return .failure(.changed)
        }
        return .success(try await submitLeave(held, review.project, api))
      } catch { return .failure(error) }
    }
    return try result.get()
  }

  private func canLeave(_ team: String, _ project: String?) throws(TeamLeaveError) -> Held {
    guard !isOver, let held = teams[team], TeamIDs.bytes(team) != nil,
      held.saved.detail.ending == nil, held.saved.detail.people.contains(where: \.isMe)
    else { throw .changed }
    if let project, TeamIDs.bytes(project) == nil || !held.saved.detail.projects.contains(where: { $0.id == project }) {
      throw .changed
    }
    guard !held.saved.detail.isRestoring else { throw .restoring }
    guard !held.isPaused(project) else { throw .paused }
    return held
  }

  private func review(
    _ held: Held, _ project: String?, _ api: TeamServer, confirming: TeamLeaveReview? = nil
  ) async throws(TeamLeaveError) -> TeamLeaveReview {
    let team = held.place.team
    let rows: [TeamWire.Team]
    do { rows = try await api.teams() } catch { throw TeamLeaveError(error) }
    guard let row = rows.first(where: { $0.id == team }) else { throw .changed }
    guard !rows.contains(where: { $0.restoreReplayMode == true }) else { throw .restoring }
    if project == nil, row.role == "owner" { throw .owner }
    guard TeamRole(rawValue: row.role) != nil else { throw .changed }
    let checked = try await grants(held, project, api, confirming: confirming)
    // Earlier projects may have lost their other lead while later projects were being read.
    if project == nil, let confirming {
      _ = try await grants(held, project, api, confirming: confirming, reverse: true)
    }
    return checked
  }

  private func grants(
    _ held: Held, _ project: String?, _ api: TeamServer, confirming: TeamLeaveReview?, reverse: Bool = false
  ) async throws(TeamLeaveError) -> TeamLeaveReview {
    let team = held.place.team
    var projects: [TeamWire.Project]
    do { projects = try await api.projects(team) } catch { throw TeamLeaveError(error) }
    if let project { projects.removeAll { $0.id != project } }
    let ids = Set(projects.map(\.id))
    guard ids.count == projects.count, project == nil || !ids.isEmpty else { throw .changed }
    if let confirming, confirming.projects != ids { throw .changed }
    if reverse { projects.reverse() }
    var empty: Set<String> = []
    var names: [String] = []
    var needsLead: [String] = []
    for item in projects {
      guard !isOver, !Task.isCancelled, TeamIDs.bytes(item.id) != nil else { throw .changed }
      let grants: ProjectGrants
      do { grants = try await api.get("/api/v1/teams/\(team)/projects/\(item.id)/members") } catch {
        throw TeamLeaveError(error)
      }
      let members = grants.members
      guard Set(members.map(\.accountId)).count == members.count,
        members.allSatisfy({ TeamIDs.bytes($0.accountId) != nil && ["member", "lead"].contains($0.role) }),
        let me = members.first(where: { $0.accountId == account.id })
      else { throw .changed }
      let name = held.saved.detail.projects.first { $0.id == item.id }?.name ?? Self.name(item.code) ?? item.id
      if members.count == 1 {
        guard project == nil else { throw .lastMember }
        empty.insert(item.id)
        names.append(name)
      } else if me.role == "lead", !members.contains(where: { $0.accountId != account.id && $0.role == "lead" }) {
        needsLead.append(name)
      }
    }
    guard needsLead.isEmpty else { throw .lastLead(needsLead) }
    if let confirming, confirming.empty != empty { throw .changed }
    return TeamLeaveReview(team: team, project: project, projects: ids, empty: empty, emptyProjects: names)
  }

  private func submitLeave(_ held: Held, _ project: String?, _ api: TeamServer) async throws(TeamLeaveError)
    -> TeamLeaveResult
  {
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
    let path = "/api/v1/teams/\(held.place.team)" + (project.map { "/projects/\($0)" } ?? "")
    let failure: TeamLeaveError
    do throws(TeamServerError) {
      let receipt: LeaveReceipt = try await account.api.send(
        "POST", "\(path)/leave", body: .object([:]), retryUnauthorized: false)
      if receipt.accountId == account.id, project == nil ? receipt.status == "removed" : receipt.status == nil {
        held.saved[project].departure = .confirmed
        return finishDeparture(held, project) ? .cleared : .cleanupPending
      }
      failure = .unavailable
    } catch {
      failure = TeamLeaveError(error)
      if case .refused(let refusal) = error, refusal.status < 500, refusal.status != 404 {
        cancelDeparture(held, project)
        throw failure
      }
      if error == .signInNeeded {
        cancelDeparture(held, project)
        throw failure
      }
    }
    guard await stillIn(held.place.team, project, checking: api) else { throw .unconfirmed }
    cancelDeparture(held, project)
    throw failure
  }

  func stillIn(_ team: String, _ project: String?, checking: TeamServer? = nil) async -> Bool {
    let api = checking ?? account.api.forOneSync()
    guard let rows = try? await api.teams(), !rows.contains(where: { $0.restoreReplayMode == true }),
      rows.contains(where: { $0.id == team })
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
