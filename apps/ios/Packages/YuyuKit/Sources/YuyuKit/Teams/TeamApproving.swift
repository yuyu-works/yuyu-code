import CryptoKit
import Foundation
import os

/// What a scanned code turned out to be.
public enum TeamScan: Sendable {
  /// A device of this account's own.
  case device(TeamWaitingDevice, in: String, TeamScannedCode)
  /// Somebody else's, which takes digits. The device is nil when it is not up to this account to let it in.
  case someoneElses(TeamWaitingDevice?, in: String)
  case expired(in: String)
  case approved(in: String)
  /// This phone is not in that team itself.
  case unapproved(in: String)
  /// The server has another request under this name than the code says, so the team is paused.
  case differs(in: String)
  /// No code of a device, or none for a team of this account.
  case unknown
}

/// A code as this phone read it. It stays in memory, and printing it shows nothing of it.
public struct TeamScannedCode: Sendable {
  let code: TeamScanCode
}

extension TeamScannedCode: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "code" }
  public var debugDescription: String { "code" }
  public var customMirror: Mirror { Mirror(self, children: []) }
}

/// What shows that a request comes from the device that the user means.
public enum TeamProof: Sendable {
  case code(TeamScannedCode)
  /// The three groups that somebody read out.
  case digits([String])
}

/// A request that proves whose it is.
struct TeamApplication: Sendable {
  let signed: TeamSigned
  let enrollment: TeamEnrollment
  let kind: TeamDeviceKind
  let expiresAt: Date

  var id: String { TeamIDs.text(enrollment.request) }
  var account: Data { enrollment.applicant.account }
  var keys: TeamKeys { enrollment.applicant.keys }

  /// Nil when a row of the server's does not go with what the device signed, or with this team.
  init?(_ row: TeamWire.Request, in scope: TeamScope) {
    guard let body = TeamWire.bytes(row.body), let signature = TeamWire.bytes(row.signature),
      let enrollment = try? TeamIdentity.verifyEnrollment(TeamSigned(body: body, signature: signature)),
      enrollment.applicant.instance == scope.instance, enrollment.applicant.team == scope.team,
      TeamIDs.text(enrollment.request) == row.requestId, TeamIDs.text(enrollment.applicant.account) == row.accountId,
      TeamIDs.text(TeamSuite.deviceID(enrollment.applicant.keys)) == row.deviceId,
      let kind = TeamDeviceKind(rawValue: Int(enrollment.applicant.kind)), kind.rawValue == row.kind,
      let expiresAt = TeamWire.date(row.expiresAt)
    else { return nil }
    (signed, self.enrollment, self.kind) = (TeamSigned(body: body, signature: signature), enrollment, kind)
    self.expiresAt = expiresAt
  }
}

/// Letting other devices in, with this phone's own keys: one of this account's that shows a code, or anybody's that
/// has the same digits. What gets signed is what the user saw, or nothing is.
extension TeamSync {
  // MARK: - Reading a code

  /// Whether something that a camera read is meant to be the code of a new device.
  public static func isApprovalCode(_ text: String) -> Bool { TeamIdentity.isScanCode(text) }

  /// Finds the device that shows a code. It learns nothing from this, since the user has not seen yet which one it is.
  public func read(code text: String) async throws(TeamObstacle) -> TeamScan {
    guard !isOver, let code = try? TeamIdentity.parseScanCode(text) else { return .unknown }
    guard let identity = await identity() else { throw .unreached }
    let applicant = code.enrollment.applicant
    let (id, team) = (TeamIDs.text(code.enrollment.request), TeamIDs.text(applicant.team))
    guard applicant.instance == identity.instance, let known = teams[team], known.saved.detail.ending == nil else {
      return .unknown
    }
    return try await tryInTurn(team) { () async throws(TeamObstacle) -> TeamScan in
      let api = account.api.forOneSync()
      var (held, record) = try await current(team, api)
      guard held.device != nil else { return .unapproved(in: team) }
      guard applicant.account == account.bytes else {
        return .someoneElses(held.saved.detail.waiting.first { $0.id == id }, in: team)
      }
      let asked: TeamWire.Asked
      do throws(TeamServerError) { asked = try await api.request(id, in: team) } catch {
        guard error.deniesAccess else { throw TeamObstacle(error) }
        return record.approval(of: code.enrollment.request) == nil ? .expired(in: team) : .approved(in: team)
      }
      // Somebody may have seen to it since the record was read.
      if asked.status == "approved" { (held, record) = try await current(team, api) }
      if record.approval(of: code.enrollment.request) != nil { return .approved(in: team) }
      guard asked.status == "pending", !held.saved.aside.contains(id) else { return .expired(in: team) }
      guard let application = TeamApplication(asked.request, in: record.state.scope),
        application.signed.body == code.body
      else {
        await mistrust(held, api)
        return .differs(in: team)
      }
      return .device(waiting(application, asked.request), in: team, TeamScannedCode(code: code))
    }
  }

  // MARK: - Comparing digits

  /// Gets ready to compare digits with a device. A phone can do that once for each request, and has ten minutes for
  /// it.
  public func startCheck(of device: TeamWaitingDevice, in team: String) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      let api = account.api.forOneSync()
      let (held, record) = try await current(team, api)
      let application = try await application(of: device, held, record, api)
      if held.checks[device.id] == nil {
        let check = TeamVault.Check(
          body: application.signed.body, signature: application.signed.signature, nonce: Self.random())
        do { try change(held) { $0[device.id] = check } } catch { throw .cannotKeep }
        save(held)
      }
      guard try await compare(device.id, held, api) else {
        let (held, record) = try await current(team, api)
        _ = try await self.application(of: device, held, record, api)
        throw .gone
      }
    }
  }

  /// Reads how far it is with comparing digits. That is little to ask for, so that a page can do it every few seconds.
  public func readCheck(of request: String, in team: String) async {
    let api = account.api.forOneSync()
    await inTurn(team) {
      guard !requiresUpdate(team), !waitingForRestore(team) else { return }
      guard !isOver, let held = teams[team], !held.isPaused(), held.checks[request]?.isOver == false else { return }
      do throws(TeamObstacle) {
        if try await compare(request, held, api) { return show(team, reach: .current) }
        await look(at: team, api, isBrief: true)
      } catch {
        switch error {
        case .unreached: show(team, reach: .unreached)
        case .signInNeeded: show(team, reach: .signInNeeded)
        case .gone, .notAllowed: await look(at: team, api, isBrief: true)
        default: break
        }
      }
    }
  }

  /// Takes a request that this phone cannot compare digits for any more off its list. Somebody else still can.
  public func putAside(_ request: String, in team: String) {
    guard !isOver, let held = teams[team] else { return }
    held.saved.aside.insert(request)
    held.saved.detail.waiting.removeAll { $0.id == request }
    forgetCheck(request, held)
    save(held)
  }

  /// Goes on with comparing digits. The server is given this phone's part until it has it, always the same one, and
  /// the other device's part counts only if it is the one that its request spoke of.
  ///
  /// - Returns: whether the request still waits.
  private func compare(_ id: String, _ held: Held, _ api: TeamServer) async throws(TeamObstacle) -> Bool {
    guard let own = held.device, let check = held.checks[id] else { throw .gone }
    guard !check.isOver else { throw .checkOver }
    let team = held.saved.detail.id
    if check.expiresAt == nil {
      do { _ = try await api.check(check.nonce, by: own.id, of: id, in: team) } catch {
        // It may have got there before, and only the answer got lost.
        guard case .refused(let refusal) = error, refusal.code == "team_conflict" else { throw obstacle(error) }
      }
    }
    let asked: TeamWire.Asked
    do { asked = try await api.request(id, in: team) } catch { throw obstacle(error) }
    guard !isOver, held.checks[id] == check else { throw .gone }
    guard TeamWire.bytes(asked.request.body) == check.body else {
      await mistrust(held, api)
      throw .differs
    }
    guard asked.status == "pending" else { return false }

    let mine = asked.challenges.first { $0.approverDeviceId == TeamIDs.text(own.id) }
    let isKept = mine.flatMap { TeamWire.bytes($0.nonce) } == check.nonce
    if !isKept, check.expiresAt == nil {
      // The server never took it, so there is nothing to go on with.
      forgetCheck(id, held)
      save(held)
      if mine != nil { throw .answeredCode }
      guard asked.revealedNonce != nil else { throw .refused }
      let other = asked.challenges.first { $0.expired != true }?.approverAccountId
      throw .checkedElsewhere(by: other == account.id ? nil : other)
    }
    var next = check
    if let mine {
      next.expiresAt = TeamWire.date(mine.expiresAt) ?? check.expiresAt
      next.revealed = check.revealed ?? asked.revealedNonce.map { TeamWire.bytes($0) ?? Data() }
      guard isKept, next.revealed == nil || digits(of: next, held) != nil else {
        await mistrust(held, api)
        throw .differs
      }
    }
    next.isOver = mine == nil || mine?.expired == true
    if next != check {
      do { try change(held) { $0[id] = next } } catch { throw .cannotKeep }
      save(held)
    }
    if next.isOver { throw .checkOver }
    return true
  }

  /// How far comparing digits with a device is, put together from what is kept of it.
  func check(of request: String, _ held: Held) -> TeamCheck? {
    guard let check = held.checks[request] else { return nil }
    if check.isOver { return .over }
    guard let expiry = check.expiresAt, let digits = digits(of: check, held) else {
      return .started(until: check.expiresAt)
    }
    return .ready(digits, until: expiry)
  }

  /// The digits that the other device has to show. Nil until it does, and when its part of them is not the right one.
  private func digits(of check: TeamVault.Check, _ held: Held) -> TeamExpectedDigits? {
    guard let own = held.device, let revealed = check.revealed, let enrollment = check.enrollment else { return nil }
    let code = try? TeamIdentity.safetyCode(
      enrollment: enrollment, reveal: revealed, approver: own.publicKeys, locked: check.nonce, challenge: check.nonce)
    return code.map(TeamExpectedDigits.init)
  }

  // MARK: - Letting it in

  /// Lets a device in. The keys that it may have besides the team's newest one are handed over in the next refresh.
  ///
  /// It is safe to do this again when no answer came. While the team is getting new keys it throws `updating`, and is
  /// to be tried again every few seconds.
  public func approve(
    _ device: TeamWaitingDevice, by proof: TeamProof, in team: String
  ) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      var met: Set<TeamObstacle> = []
      while let obstacle = try await letIn(device, by: proof, in: team) {
        guard met.insert(obstacle).inserted else { throw obstacle }
      }
    }
  }

  /// Turns a request down. That takes no more than a tap, since nobody gets anything by it.
  public func decline(_ device: TeamWaitingDevice, in team: String) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      let api = account.api.forOneSync()
      do throws(TeamServerError) { try await api.decline(device.id, in: team) } catch {
        guard case .refused(let refusal) = error, refusal.code == "team_conflict" else { throw obstacle(error) }
        // Somebody has seen to it, or it ran out.
        let (held, record) = try await current(team, api)
        _ = try await application(of: device, held, record, api)
        throw .gone
      }
      guard !isOver, let held = teams[team] else { return }
      let handled = TeamHandledDevice(
        id: device.id, account: device.account, isMine: device.isMine, kind: device.kind, isApproved: false, by: nil,
        at: time.date())
      held.saved.detail.handled = Array(([handled] + held.saved.detail.handled).prefix(Self.mostHandled))
      held.saved.detail.waiting.removeAll { $0.id == device.id }
      forgetCheck(device.id, held)
      save(held)
    }
  }

  /// Tries to let a device in.
  ///
  /// - Returns: nil once the record has it, or what was in the way and may not be the next time.
  private func letIn(
    _ device: TeamWaitingDevice, by proof: TeamProof, in team: String
  ) async throws(TeamObstacle) -> TeamObstacle? {
    let api = account.api.forOneSync()
    let (held, record) = try await current(team, api)
    if let own = held.device, let request = TeamIDs.bytes(device.id),
      record.approval(of: request)?.commit.signer == own.id
    {
      // It got there before, and only the answer got lost.
      return nil
    }
    let application = try await application(of: device, held, record, api)
    guard let enrollment = try await verify(proof, for: application, held, api) else { return .gone }
    let invite = held.invites[device.id]
    guard let admission = try await admission(of: enrollment, by: proof, invite, held, record, api) else {
      return .overtaken
    }
    note(admission, of: enrollment, until: application.expiresAt, invite, held, record)
    do {
      if let invite {
        try await api.confirm(
          invite.id, for: device.account, in: team, admission.commit, project: admission.project)
      } else {
        try await api.approve(device.id, in: team, admission.commit, older: admission.older)
      }
    } catch {
      guard case .refused(let refusal) = error else { throw TeamObstacle(error) }
      switch refusal.code {
      case "chain_conflict": return .overtaken
      case "team_conflict": if case .code = proof { return .gone } else { return .checkOver }
      case "not_found" where invite != nil:
        // The server does not say that a project comes with an invite to somebody who is not in it.
        return .needsLead(by: invite?.inviterId)
      case _ where refusal.isBusy:
        try? await time.sleep(time.now() + .seconds(1))
        return .tooOften
      default: throw obstacle(error)
      }
    }
    guard !isOver else { return nil }
    held.saved.gone += held.saved.detail.waiting.filter { $0.id == device.id }
    held.saved.detail.waiting.removeAll { $0.id == device.id }
    forgetCheck(device.id, held)
    save(held)
    _ = try? await current(team, account.api.forOneSync())
    return nil
  }

  /// Checks that a request comes from the device that the user means.
  ///
  /// - Returns: what the proof is about, which is what gets signed. Nil when the request does not wait any more.
  private func verify(
    _ proof: TeamProof, for application: TeamApplication, _ held: Held, _ api: TeamServer
  ) async throws(TeamObstacle) -> TeamEnrollment? {
    switch proof {
    case .digits(let groups):
      guard held.checks[application.id] != nil else { throw .checkOver }
      guard try await compare(application.id, held, api) else { return nil }
      guard let check = held.checks[application.id], let digits = digits(of: check, held),
        (try? TeamIdentity.confirmCode(digits.code, groups: groups)) != nil
      else { throw .mismatch }
      return check.enrollment
    case .code(let scanned):
      let code = scanned.code
      guard code.body == application.signed.body else {
        await mistrust(held, api)
        throw .differs
      }
      guard let own = held.device, application.account == account.bytes,
        let answer = try? TeamIdentity.scanAnswer(
          code.enrollment, secret: code.secret.bytes, approver: own.publicKeys)
      else { throw .refused }
      let team = held.saved.detail.id
      do { _ = try await api.check(answer, by: own.id, of: application.id, in: team) } catch {
        guard case .refused(let refusal) = error, refusal.code == "team_conflict" else { throw obstacle(error) }
        // A device leaves one answer for a request, and that is always the same. One that is there already will do,
        // also when its time is up.
        let asked: TeamWire.Asked
        do { asked = try await api.request(application.id, in: team) } catch { throw obstacle(error) }
        guard asked.status == "pending" else { return nil }
        let kept = asked.challenges.first { $0.approverDeviceId == TeamIDs.text(own.id) }
        guard let nonce = kept.flatMap({ TeamWire.bytes($0.nonce) }), TeamSuite.constantTimeEqual(nonce, answer) else {
          throw .checkStarted
        }
      }
      return code.enrollment
    }
  }

  /// What lets a device in.
  private struct Admission {
    var commit: TeamDraft
    /// Keys that it may have besides the one that the commit brings.
    var older: [TeamSealedKey] = []
    var project: TeamDraft?
  }

  /// Signs what lets a device in, as things stand in the record.
  ///
  /// - Returns: nil when a project goes by more of the record than was read.
  private func admission(
    of enrollment: TeamEnrollment, by proof: TeamProof, _ invite: TeamWire.Invite?, _ held: Held,
    _ record: TeamRecord, _ api: TeamServer
  ) async throws(TeamObstacle) -> Admission? {
    guard let own = held.device else { throw .gone }
    let applicant = enrollment.applicant
    let (person, isMine) = (applicant.account, applicant.account == account.bytes)
    let method: UInt64 = if !isMine { 4 } else if case .code = proof { 1 } else { 2 }
    let known = record.state.members[person]
    let addition = TeamOperation.addDevice(
      account: person, keys: applicant.keys, kind: applicant.kind, method: method, request: enrollment.request)
    let commit: TeamDraft
    do {
      guard !isMine else {
        let commit = try record.draft([addition], rotates: false, by: own, at: time.date())
        let older = try record.seal(held.keys[nil], to: applicant.keys, from: known?.epoch ?? .max)
        return Admission(commit: commit, older: Array(older.prefix(TeamServer.mostKeys)))
      }
      commit = try record.draft(
        (known == nil ? [.memberJoin(account: person)] : []) + [addition], rotates: true, by: own, at: time.date())
    } catch { throw refused(error) }
    guard let project = invite?.projectId else { return Admission(commit: commit) }

    let look = Look(api: api, isLast: false)
    guard let (theirs, _) = await bringUp(project, held, record, look, isListed: true) else {
      if look.isBehind { return nil }
      throw held.isPaused(project) ? .paused : look.isSignedOut ? .signInNeeded : .unreached
    }
    // Nothing is given of a project that nobody has set up, and nobody is let into one twice.
    guard !theirs.commits.isEmpty, theirs.state.members[person] == nil else { return Admission(commit: commit) }
    guard TeamChain.lead(theirs.state, team: record.state, account: account.bytes) else {
      throw .needsLead(by: invite?.inviterId)
    }
    do {
      let grant = try theirs.draft(
        [.projectGrant(account: person, role: 2)], rotates: true, by: own, at: time.date(), team: commit.state)
      return Admission(commit: commit, project: grant)
    } catch { throw refused(error) }
  }

  /// Notes what is to be done for a device once it is in, before the server is told: whether it is may only come out
  /// later.
  private func note(
    _ admission: Admission, of enrollment: TeamEnrollment, until end: Date, _ invite: TeamWire.Invite?, _ held: Held,
    _ record: TeamRecord
  ) {
    let person = enrollment.applicant.account
    // Somebody new has all there is for them with that.
    if record.state.members[person] != nil {
      let isAll = admission.older.first?.epoch == record.state.epoch && admission.older.count < TeamServer.mostKeys
      let device = TeamIDs.text(TeamSuite.deviceID(enrollment.applicant.keys))
      held.saved.owed[device] = SavedTeam.Owed(until: end, done: isAll ? [""] : [])
    }
    if person != account.bytes {
      held.saved[nil].mustReseal = true
      if admission.project != nil { held.saved[invite?.projectId].mustReseal = true }
    }
    save(held)
  }

  // MARK: - What all of it goes by

  /// Brings a team up to date before anything is signed for it.
  func current(
    _ team: String, _ api: TeamServer
  ) async throws(TeamObstacle) -> (held: Held, record: TeamRecord) {
    guard !requiresUpdate(team) else { throw .updateRequired }
    let look = await visit(team, api, try await list(api), isBrief: true)
    if requiresUpdate(team) { throw look.failed.contains(nil) ? .paused : .updateRequired }
    guard !isOver, let held = teams[team], held.saved.detail.ending == nil else { throw .gone }
    guard !held.isPaused() else { throw .paused }
    guard !held.saved.detail.isRestoring else { throw .restoring }
    if !api.waitForBudget, look.isLimited { throw .tooOften }
    guard look.gaps.isEmpty, let record = held.record else { throw look.isSignedOut ? .signInNeeded : .unreached }
    return (held, record)
  }

  /// The request of a device that the user looked at, if this account may still answer it and it still says the same.
  private func application(
    of device: TeamWaitingDevice, _ held: Held, _ record: TeamRecord, _ api: TeamServer
  ) async throws(TeamObstacle) -> TeamApplication {
    guard let now = held.saved.detail.waiting.first(where: { $0.id == device.id }),
      let application = held.applications[device.id]
    else {
      if let approval = TeamIDs.bytes(device.id).flatMap(record.approval) {
        throw .approvedAlready(by: approval.account == account.bytes ? nil : approval.account.map(TeamIDs.text))
      }
      throw device.isMine || held.saved.detail.role.approvesOthers ? .gone : .notAllowed
    }
    guard now.isAsSeen(device) else {
      await mistrust(held, api)
      throw .differs
    }
    guard now.project == device.project else { throw .changed }
    if held.saved.detail.needsLead(now) { throw .needsLead(by: now.inviter) }
    return application
  }

  /// The server says something else than a device signed or than was read before, so nothing more of the team is
  /// believed.
  func mistrust(_ held: Held, _ api: TeamServer, _ reason: TeamErrorReason = .invalidSignature) async {
    pause(held, nil, .failed(reason), Look(api: api, isLast: true))
    await report(held, api)
  }

  /// Changes what is kept of comparing digits.
  private func change(_ held: Held, _ change: (inout [String: TeamVault.Check]) -> Void) throws {
    var checks = held.checks
    change(&checks)
    guard !isOver, checks != held.checks else { return }
    try vault.write(checks, as: .checks, of: held.place)
    held.checks = checks
  }

  private func forgetCheck(_ request: String, _ held: Held) {
    forgetChecks(held, except: Set(held.checks.keys).subtracting([request]))
  }

  func forgetChecks(_ held: Held, except requests: Set<String>) {
    do { try change(held) { $0 = $0.filter { requests.contains($0.key) } } } catch {
      Logger.teams.error("Could not forget digits: \(error.localizedDescription)")
    }
  }

  /// Why the server lets no device in, or out.
  func obstacle(_ error: TeamServerError) -> TeamObstacle {
    if case .refused(let refusal) = error, refusal.status == 403 { .notAllowed } else { TeamObstacle(error) }
  }

  /// Why this phone cannot sign it.
  func refused(_ error: any Error) -> TeamObstacle {
    Logger.teams.error("Could not sign a commit: \(String(describing: error), privacy: .public)")
    return (error as? TeamProtocolError)?.code == .commitForbidden ? .notAllowed : .refused
  }
}

extension TeamVault.Check {
  /// What the other device asked for. It is the same from the first look at it until it is let in.
  fileprivate var enrollment: TeamEnrollment? {
    try? TeamIdentity.verifyEnrollment(TeamSigned(body: body, signature: signature))
  }
}
