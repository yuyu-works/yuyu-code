import CryptoKit
import Foundation
import os

/// This phone's own way into a team. It asks to be let in, shows a code to scan or digits to compare, and takes its
/// place once the record and the user say so.
///
/// What the user says is taken down at once, also while something else is read of the team. So whatever waited for
/// the server looks up again what is kept of the request.
extension TeamSync {
  // MARK: - What the user does

  /// Asks for this phone to be let into a team. A request that somebody may still approve stays as it is, since its
  /// keys are nowhere but here.
  ///
  /// - Parameter model: what kind of phone this is, for people to tell it by.
  public func ask(_ team: String, model: String? = nil) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      let api = account.api.forOneSync()
      let listed = try await list(api)
      guard try !open(team).isPaused() else { throw .paused }
      if try open(team).request != nil {
        // Somebody may just have approved the last one.
        let look = await visit(team, api, listed)
        guard !look.gaps.contains(nil) else { throw look.isSignedOut ? .signInNeeded : .unreached }
        guard try await takeBack(team, api, listed, only: .timedOut) else { return }
      }
      let held = try open(team)
      guard held.saved.detail.ending == nil else { throw .gone }
      guard held.device == nil else { return }
      try await begin(held, model: model)
      try await send(held, api)
      _ = await visit(team, api, listed)
    }
  }

  /// Takes this phone's request back.
  public func withdraw(_ team: String) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      let api = account.api.forOneSync()
      _ = try await takeBack(team, api, try await list(api))
    }
  }

  /// The devices of this account that wait to be let into a team, for a phone that is not in it either. Only so many
  /// of them may wait at a time.
  public func ownRequests(in team: String) async throws(TeamObstacle) -> [TeamWaitingDevice] {
    guard !isOver, let identity = await identity(), let id = TeamIDs.bytes(team) else { throw .unreached }
    let rows: [TeamWire.Request]
    do { rows = try await account.api.forOneSync().requests(team) } catch { throw TeamObstacle(error) }
    let scope = TeamScope(instance: identity.instance, team: id)
    return rows.compactMap { row in
      TeamApplication(row, in: scope).flatMap { $0.account == account.bytes ? waiting($0, row) : nil }
    }
  }

  /// Takes back the request of another device of this account, so that nobody approves it any more.
  public func withdraw(_ device: TeamWaitingDevice, in team: String) async throws(TeamObstacle) {
    do { try await account.api.forOneSync().withdraw(device.id, in: team) } catch {
      // It waits no longer when somebody has seen to it, or when the server does not have it.
      if case .refused(let refusal) = error, refusal.code == "team_conflict" || refusal.deniesAccess { return }
      throw TeamObstacle(error)
    }
  }

  /// The code that another phone of the account scans to approve this one. It has a secret in it: it is to be shown,
  /// and never written down or sent.
  public func scanCode(in team: String) -> String? {
    guard let held = teams[team], let request = held.request, request.expiresAt != nil, held.saved.end == nil,
      let scan = request.scan
    else { return nil }
    return try? TeamIdentity.scanCode(body: request.body, secret: scan.bytes)
  }

  /// Reads how this phone's request stands. That is little to ask for, so that a page can do it every few seconds.
  public func checkRequest(in team: String) async {
    let api = account.api.forOneSync()
    await inTurn(team) {
      guard !requiresUpdate(team), !waitingForRestore(team) else { return }
      // When only the user's word is missing, there is nothing to learn from the server.
      guard !isOver, let held = teams[team], let request = held.request, !held.awaitsWord, !held.isPaused() else {
        return
      }
      let look = Look(api: api, listed: nil, isRecheck: false, isLast: false)
      // Once approval is known it is the record that needs to catch up.
      if let record = held.record, request.approval == nil {
        do throws(TeamServerError) {
          let asked = try await requestStatus(request, held, api)
          guard !isOver, held.request?.id == request.id else { return }
          if asked.status == "pending", !hasNews(asked, held, record) {
            await take(asked, held, record, look)
            guard !isOver else { return }
            held.saved.detail.reach = look.reach
            return save(held)
          }
        } catch {
          guard error.deniesAccess else { return show(held, error, look) }
        }
      }
      do throws(TeamServerError) { _ = await visit(team, api, try await api.teams()) } catch { show(held, error, look) }
    }
  }

  /// Picks the device to compare digits with. That is for good: the digits are only worth something when there is no
  /// second one. They show as soon as the server has this phone's part of them, which `checkRequest` sees to when
  /// the network fails here.
  public func reveal(to checker: TeamChecker.ID, in team: String) async throws(TeamObstacle) {
    guard !requiresUpdate(team) else { throw .updateRequired }
    guard !isOver, let held = teams[team], let request = held.request else { throw .gone }
    if request.check == nil {
      guard let offer = held.offers.first(where: { $0.checker.id == checker }) else { throw .gone }
      do {
        try change(held, request.id) {
          $0.check = TeamVault.Request.Check(
            device: offer.checker.id, account: offer.checker.account, kind: offer.checker.kind, keys: offer.keys,
            nonce: offer.nonce, expiresAt: offer.checker.expiresAt)
        }
      } catch { throw .cannotKeep }
      save(held)
    }
    guard held.request?.check?.device == checker else { throw .gone }
    await checkRequest(in: team)
  }

  /// Takes down whether the other device has the same digits. It holds without the server: after a yes the approval
  /// of that device counts, and after a no nothing does any more.
  public func answer(_ isSame: Bool, to request: String, in team: String) async throws(TeamObstacle) {
    guard !requiresUpdate(team) else { throw .updateRequired }
    guard !isOver, let held = teams[team], held.request?.id == request, held.request?.check?.isRevealed == true else {
      throw .gone
    }
    if isSame {
      do { try change(held, request) { $0.check?.isConfirmed = true } } catch { throw .cannotKeep }
      save(held)
    } else {
      stop(held, .mismatch, alarm: .invalidSignature)
    }
    await look(at: team)
  }

  /// Takes down whether this is the team that the user meant to join. Nothing of it was opened until now, and after a
  /// no its keys are gone.
  public func confirm(_ isRight: Bool, request: String, in team: String) async throws(TeamObstacle) {
    guard !requiresUpdate(team) else { throw .updateRequired }
    guard !isOver, let held = teams[team], held.request?.id == request, let facts = held.saved.facts else {
      throw .gone
    }
    if isRight {
      do { try change(held, request) { $0.reviewed = facts } } catch { throw .cannotKeep }
      save(held)
    } else {
      stop(held, nil)
    }
    await look(at: team)
  }

  // MARK: - Asking

  func open(_ team: String) throws(TeamObstacle) -> Held {
    guard !isOver else { throw .unreached }
    do { return try hold(team) } catch {
      Logger.teams.error("Could not read a team: \(error.localizedDescription)")
      throw .cannotKeep
    }
  }

  func list(_ api: TeamServer) async throws(TeamObstacle) -> [TeamWire.Team] {
    do { return try await api.teams() } catch { throw TeamObstacle(error) }
  }

  private func look(at team: String) async {
    let api = account.api.forOneSync()
    await inTurn(team) { await look(at: team, api) }
  }

  /// Looks at a team in a turn that has begun.
  func look(at team: String, _ api: TeamServer, isBrief: Bool = false) async {
    do throws(TeamServerError) { _ = await visit(team, api, try await api.teams(), isBrief: isBrief) } catch {
      show(team, reach: TeamReach(error))
    }
  }

  /// Makes a request with keys of its own and keeps it.
  func begin(_ held: Held, model: String?) async throws(TeamObstacle) {
    guard held.request == nil else { throw .cannotKeep }
    // Do not replace the previous outcome or generate a new request during a known wait.
    guard account.api.canAsk(held.place.team) else { throw .tooOften }
    guard let identity = await identity(), let team = TeamIDs.bytes(held.saved.detail.id) else { throw .unreached }
    // A previous version may have recorded the decline without marking the next request for digits.
    var previousDecline: TeamJoining.End?
    if case .declined? = held.saved.end {
      previousDecline = held.saved.end
      held.saved.needsDigits = true
      if var invite = held.invite, invite.secret != nil {
        // Keep the project and the anchor, but do not ask for one-tap approval again.
        invite.secret = nil
        do { try change(held, to: invite) } catch { throw .cannotKeep }
      }
    }
    let id = UUID().uuidString.lowercased()
    let device = TeamSuite.generateDevice()
    let nonce = Self.random()
    do {
      let applicant = TeamApplicant(
        instance: identity.instance, team: team, account: account.bytes, keys: device.keys,
        kind: UInt64(TeamDeviceKind.phone.rawValue))
      let invite = held.invite?.id.flatMap(TeamIDs.bytes)
      var mac: Data?
      if let invite, let secret = held.invite?.secret {
        mac = try TeamIdentity.enrollMac(applicant: applicant, invite: invite, secret: secret.bytes)
      }
      let signed = try TeamIdentity.signEnrollment(
        TeamEnrollment(
          applicant: applicant, commitment: try TeamIdentity.nonceCommit(nonce), request: TeamIDs.bytes(id) ?? Data(),
          invite: invite, mac: mac),
        seed: device.signSeed)
      let request = TeamVault.Request(
        id: id, isByInvite: mac != nil, device: TeamVault.Device(device), nonce: TeamSecret(nonce),
        scan: takesDigits(held) ? nil : TeamSecret(Self.random()), previousDecline: previousDecline,
        body: signed.body, signature: signed.signature, model: model)
      try vault.write(request, as: .request, of: held.place)
      held.request = request
    } catch {
      Logger.teams.error("Could not keep a request: \(error.localizedDescription)")
      throw .cannotKeep
    }
    // Nobody has vouched yet for what was read of the team, so that starts anew. What the server is still to be
    // told stays.
    let alarms = held.saved[nil].alarms
    (held.commits, held.record, held.offers, held.readInFullAt) = (SavedCommits(), nil, [], nil)
    (held.saved.end, held.saved.facts, held.saved.scopes, held.saved.detail.notices) = (nil, nil, [:], [])
    held.saved[nil].alarms = alarms
    save(held)
  }

  /// Somebody who came by a link that says nothing of the team has nobody to scan a code either.
  func takesDigits(_ held: Held) -> Bool { held.saved.needsDigits || held.invite?.preview != nil }

  static func random() -> Data { SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) } }

  /// Sends the request that is kept. One that came through before may be sent again.
  func send(_ held: Held, _ api: TeamServer) async throws(TeamObstacle) {
    guard let request = held.request else { return }
    let team = held.saved.detail.id
    guard api.canAsk(team) else { throw .tooOften }
    do {
      let expiry = try await send(request, held, api)
      do { try change(held, request.id) { $0.expiresAt = TeamWire.date(expiry) } } catch {
        // It is looked up again as long as it is not kept.
        Logger.teams.error("Could not keep when a request runs out: \(error.localizedDescription)")
      }
      if !isOver { save(held) }
    } catch {
      // Without an answer the server may well have it.
      guard case .refused(let refusal) = error else { throw TeamObstacle(error) }
      // A server that did not take this retry has no new outcome to replace a previous decline.
      if held.request?.id == request.id { finish(held, request.previousDecline) }
      if refusal.status == 400, var invite = held.invite, invite.id != nil {
        // An invite is good for two days, also for one who took it. Then it takes digits.
        (invite.id, invite.secret) = (nil, nil)
        do { try change(held, to: invite) } catch { throw .cannotKeep }
        try await begin(held, model: request.model)
        return try await send(held, api)
      }
      guard refusal.code == "rate_limited" else { throw TeamObstacle(error) }
      // Listing pending devices and submitting an application have separate limits.
      let waiting = (try? await account.api.forOneSync().requests(team))?.filter { $0.accountId == account.id }
      throw waiting.map { $0.count >= Self.mostWaiting } == true ? .tooManyWaiting : .tooOften
    }
  }

  /// How many devices of an account can wait in a team at a time.
  private static let mostWaiting = 5

  /// - Returns: when the request runs out.
  private func send(_ request: TeamVault.Request, _ held: Held, _ api: TeamServer)
    async throws(TeamServerError) -> String
  {
    let team = held.saved.detail.id
    let signed = TeamSigned(body: request.body, signature: request.signature)
    var model = request.model
    while true {
      do { return try await api.ask(team, signed, model: model).expiresAt } catch {
        guard case .refused(let refusal) = error else { throw error }
        if refusal.status == 400, model != nil {
          // An older server takes no names.
          model = nil
        } else if refusal.code == "team_conflict" {
          // It came through, and only the answer got lost.
          return try await requestStatus(request, held, api).request.expiresAt
        } else {
          throw error
        }
      }
    }
  }

  /// Takes a request back, so that nobody approves it any more.
  ///
  /// - Parameter end: only does so for a request that ended like this here.
  /// - Returns: whether there is none any more. It stays when it was approved in the meantime.
  private func takeBack(
    _ team: String, _ api: TeamServer, _ listed: [TeamWire.Team], only end: TeamJoining.End? = nil
  ) async throws(TeamObstacle) -> Bool {
    let held = try open(team)
    guard let request = held.request else { return held.device == nil }
    guard !held.awaitsWord, end == nil || held.saved.end == end else { return false }
    do { try await api.withdraw(request.id, in: team) } catch {
      if case .refused(let refusal) = error, refusal.code == "team_conflict" {
        // Somebody has seen to it, and only the record tells how.
        _ = await visit(team, api, listed)
        let held = try open(team)
        return held.device == nil && held.request == nil
      }
      guard error.deniesAccess else { throw TeamObstacle(error) }
      // A missing request cannot confirm withdrawal once the server has reported approval.
      if request.approval != nil { throw .unreached }
    }
    if !isOver, held.request?.id == request.id { finish(held, nil) }
    return true
  }

  // MARK: - What became of it

  /// Any read, including a poll, may be the last time the server shows the approval. Keep that fact with this
  /// request before reading anything else. Admission still requires the signed record and the usual checks.
  private func requestStatus(_ request: TeamVault.Request, _ held: Held, _ api: TeamServer)
    async throws(TeamServerError) -> TeamWire.Asked
  {
    if request.approval == .unsaved { try keepApproval(request, held) }
    let asked: TeamWire.Asked
    do { asked = try await api.request(request.id, in: held.saved.detail.id) } catch {
      if request.approval != nil, error.deniesAccess { throw .unreached }
      throw error
    }
    guard !isOver, held.request?.id == request.id, asked.request.requestId == request.id else { throw .unreached }
    switch asked.status {
    case "approved": try keepApproval(request, held)
    case "pending":
      // A stale answer cannot reopen an approved request for another comparison.
      guard request.approval == nil else { throw .unreached }
    case "expired", "withdrawn", "declined": break
    default: throw .unreached
    }
    return asked
  }

  private func keepApproval(_ request: TeamVault.Request, _ held: Held) throws(TeamServerError) {
    do { try change(held, request.id) { $0.approval = .saved } } catch {
      // Protect the keys in memory and retry the write before asking again.
      held.request?.approval = .unsaved
      throw .unreached
    }
  }

  /// Finds out what became of this phone's request. Only the record lets it in, so that comes first, and the server's
  /// word tells no more than how it goes on.
  func follow(_ held: Held, _ record: TeamRecord, _ look: Look) async {
    guard let request = held.request else { return }
    if held.saved.closed == request.id, case .declined? = held.saved.end {
      return finish(held, held.saved.end)
    }
    let verdict = record.verdict(on: request, of: account.bytes, invite: held.invite)
    held.awaitsWord = verdict == .unconfirmed
    if case .unreviewed = verdict { held.awaitsWord = true }
    switch verdict {
    case .none: await readRequest(held, record, look)
    case .revoked: finish(held, .expired)
    case .scanned(let signer): await readAnswer(of: signer, held, look)
    case .unconfirmed:
      held.saved.end = nil
      // Whoever approved it had the digits, so this phone's part came through, whatever became of the answer.
      do { try change(held, request.id) { $0.check?.isRevealed = true } } catch { look.missed(nil) }
    case .unreviewed(let facts): (held.saved.end, held.saved.facts) = (nil, facts)
    case .good: admit(held, look)
    case .refused(let reason): stop(held, .unproven, alarm: reason)
    case .changed(let before, let now): stop(held, .changed(from: before, to: now), alarm: .chainConflict)
    }
  }

  /// Whether the device that approved this phone has scanned it. Until that can be read nothing is known, and the
  /// approval stands.
  private func readAnswer(of signer: TeamVerdict.Signer, _ held: Held, _ look: Look) async {
    guard let request = held.request else { return }
    held.saved.end = nil
    let asked: TeamWire.Asked
    do { asked = try await requestStatus(request, held, look.api) } catch {
      guard error.deniesAccess else { return look.missed(nil, error) }
      // The server keeps a request for a while only.
      if !isOver, held.request?.id == request.id { finish(held, .expired) }
      return
    }
    guard !isOver, held.request?.id == request.id else { return }
    let answer = asked.challenges.first { $0.approverDeviceId == signer.device }
    if let nonce = answer.flatMap({ TeamWire.bytes($0.nonce) }), request.isAnswer(nonce, by: signer.keys) {
      admit(held, look)
    } else {
      // The server keeps this one also when the device was taken out of the team since.
      stop(held, .unproven, alarm: .invalidSignature)
    }
  }

  /// Goes by what the server says of a request that is not in the record.
  private func readRequest(_ held: Held, _ record: TeamRecord, _ look: Look) async {
    guard let request = held.request else { return }
    do {
      let asked = try await requestStatus(request, held, look.api)
      guard !isOver, held.request?.id == request.id else { return }
      await take(asked, held, record, look)
    } catch {
      guard error.deniesAccess else { return look.missed(nil, error) }
      guard !isOver, held.request?.id == request.id else { return }
      guard request.expiresAt != nil else {
        // It never got there.
        do { try await send(held, look.api) } catch { if held.request != nil { look.missed(nil) } }
        return
      }
      // A server that went back to a time before the request may still get the approval from somebody's computer.
      let isRestoring = await isRestoring(look)
      guard !isOver, held.request?.id == request.id else { return }
      switch isRestoring {
      case true?: held.saved.detail.isRestoring = true
      case false?: finish(held, .expired)
      case nil: look.missed(nil)
      }
    }
  }

  /// Whether a device wants to compare digits that may not let this phone in by the record as it was last read: it
  /// may have come to the team since, or taken over once the user's own devices were gone.
  private func hasNews(_ asked: TeamWire.Asked, _ held: Held, _ record: TeamRecord) -> Bool {
    let strangers = asked.challenges.filter { $0.expired != true && offer($0, record.state) == nil }.map(\.nonce)
    defer { held.strangers.formUnion(strangers) }
    return !held.strangers.isSuperset(of: strangers)
  }

  private func take(_ asked: TeamWire.Asked, _ held: Held, _ record: TeamRecord, _ look: Look) async {
    guard let request = held.request else { return }
    switch asked.status {
    case "pending": break
    case "approved":
      // The record may lag for longer than one pass. Try again on the next refresh.
      if look.isLast { look.missed(nil) } else { look.isBehind = true }
      return
    case "declined":
      if let account = asked.declinedBy, let name = Self.name(asked.declinedByDisplayName) {
        held.saved.detail.names[account] = name
      }
      // This is a confirmed decline. Losing contact or timing out does not change how to ask again.
      held.saved.needsDigits = true
      return finish(held, .declined(by: asked.declinedBy))
    case "withdrawn": return finish(held, nil)
    case "expired": return finish(held, .expired)
    default: return look.missed(nil)
    }
    if request.expiresAt == nil, let expiry = TeamWire.date(asked.request.expiresAt) {
      do { try change(held, request.id) { $0.expiresAt = expiry } } catch { look.missed(nil) }
    }
    // Whoever has scanned the code left the answer to it in the same place. That is nobody to compare digits with.
    let challenges = asked.challenges.filter { row in
      guard let nonce = TeamWire.bytes(row.nonce), let sign = TeamWire.bytes(row.signPk),
        let kem = TeamWire.bytes(row.kemPk)
      else { return false }
      return !request.isAnswer(nonce, by: TeamKeys(sign: sign, kem: kem))
    }
    for row in challenges {
      if let name = Self.name(row.approverDisplayName) { held.saved.detail.names[row.approverAccountId] = name }
    }
    let alive = challenges.filter { $0.expired != true }
    guard let check = request.check else {
      held.offers = alive.compactMap { offer($0, record.state) }
      // Each device can check a request once, so with these nobody can start over.
      held.saved.end = alive.isEmpty && !challenges.isEmpty ? .timedOut : nil
      return
    }
    if let row = challenges.first(where: { $0.approverDeviceId == check.device }) {
      // The server keeps the first part of the digits that a device gave, and never takes another.
      guard TeamWire.bytes(row.nonce) == check.nonce, TeamWire.bytes(row.signPk) == check.keys.sign,
        TeamWire.bytes(row.kemPk) == check.keys.kem
      else { return stop(held, .unproven, alarm: .invalidSignature) }
    }
    held.saved.end = alive.contains { $0.approverDeviceId == check.device } ? nil : .timedOut
    guard !check.isRevealed, held.saved.end == nil else { return }
    if asked.revealedNonce.flatMap(TeamWire.bytes) != request.nonce.bytes {
      do { try await look.api.reveal(request.nonce.bytes, for: request.id, in: held.saved.detail.id) } catch {
        return look.missed(nil, error)
      }
    }
    guard !isOver else { return }
    do { try change(held, request.id) { $0.check?.isRevealed = true } } catch { look.missed(nil) }
  }

  /// A device that wants to compare digits, if the record says that it may let this phone in.
  private func offer(_ row: TeamWire.Challenge, _ state: TeamChainState) -> Held.Offer? {
    guard let id = TeamIDs.bytes(row.approverDeviceId), let device = state.devices[id], !device.revoked,
      let kind = TeamDeviceKind(rawValue: Int(device.kind)), let person = device.account,
      TeamIDs.text(person) == row.approverAccountId, TeamWire.bytes(row.signPk) == device.keys.sign,
      TeamWire.bytes(row.kemPk) == device.keys.kem, let nonce = TeamWire.bytes(row.nonce), nonce.count == 16,
      let expiresAt = TeamWire.date(row.expiresAt)
    else { return nil }
    let isMine = person == account.bytes
    // Whoever has a device in the team lets in the next one with it, and nobody else does.
    let hasDevice = state.devices.values.contains { !$0.revoked && $0.kind <= 2 && $0.account == account.bytes }
    guard isMine || (TeamChain.manager(state, account: person) && !hasDevice && account.bytes != state.owner) else {
      return nil
    }
    return Held.Offer(
      checker: TeamChecker(
        id: row.approverDeviceId, account: row.approverAccountId, isMine: isMine, kind: kind,
        fingerprint: TeamIdentity.fingerprint(device.keys), expiresAt: expiresAt),
      keys: TeamVault.Device.PublicKeys(sign: device.keys.sign, kem: device.keys.kem), nonce: nonce)
  }

  // MARK: - How it ends

  /// Makes the keys of the request this phone's own.
  private func admit(_ held: Held, _ look: Look) {
    guard let request = held.request else { return }
    do { try vault.write(request.device, as: .device, of: held.place) } catch {
      Logger.teams.error("Could not keep a device's keys: \(error.localizedDescription)")
      return look.missed(nil)
    }
    marks.add(held.place)
    held.device = request.device
    held.saved.detail.phone = .approved
    held.saved.detail.wasApproved = false
    (held.saved.end, held.saved.facts, held.readInFullAt) = (nil, nil, nil)
    forgetRequest(held)
    do { try change(held, to: nil) } catch {
      Logger.teams.error("Could not forget an invite: \(error.localizedDescription)")
    }
  }

  /// Gives the request up because nothing shows that this team let this phone in, or because the user says so. From
  /// here on only digits will do, whatever an invite said.
  private func stop(_ held: Held, _ end: TeamJoining.End?, alarm: TeamErrorReason? = nil) {
    held.saved.needsDigits = true
    if var invite = held.invite {
      (invite.id, invite.secret, invite.anchor) = (nil, nil, nil)
      // The user gets to see how the team differs, and looks at it again if they ask once more.
      if case .changed? = end { invite.preview = nil }
      do { try change(held, to: invite) } catch {
        Logger.teams.error("Could not forget an invite: \(error.localizedDescription)")
      }
    }
    if let request = held.request { held.saved.dropped.insert(request.id) }
    if let alarm { raise(alarm, held, nil) }
    finish(held, end)
  }

  /// Notes how the request ended and forgets its keys, in this order: `hold` goes on from there.
  func finish(_ held: Held, _ end: TeamJoining.End?) {
    guard !isOver else { return }
    if let request = held.request {
      held.saved.closed = request.id
      held.saved.past.insert(TeamIDs.text(request.device.id))
    }
    (held.saved.end, held.saved.facts) = (end, nil)
    if case .declined? = end, let request = held.request {
      held.saved.needsDigits = true
      held.saved.declinedInvite = request.enrollment?.invite.map(TeamIDs.text)
      do { try persist(held) } catch {
        // Retain the original request. If the Keychain is writable, even an offline
        // restart can finish saving the decline without showing the old scan code.
        try? change(held, request.id) { $0.pendingDecline = end }
        return save(held)
      }
    } else {
      save(held)
    }
    forgetRequest(held)
    save(held)
  }

  private func forgetRequest(_ held: Held) {
    (held.request, held.offers, held.awaitsWord) = (nil, [], false)
    do { try vault.delete(.request, of: held.place) } catch {
      Logger.teams.error("Could not forget a request: \(error.localizedDescription)")
    }
  }

  /// Changes what is kept of a request, if it is still that one.
  private func change(_ held: Held, _ id: String, _ change: (inout TeamVault.Request) -> Void) throws {
    guard !isOver, var request = held.request, request.id == id else { return }
    change(&request)
    guard request != held.request else { return }
    try vault.write(request, as: .request, of: held.place)
    held.request = request
  }

  // MARK: - Showing it

  /// How this phone's request stands, put together from what is kept of it.
  func joining(_ held: Held) -> TeamJoining? {
    guard held.device == nil else { return nil }
    if let end = held.saved.end { return TeamJoining(step: .over(end)) }
    guard let request = held.request else { return nil }
    // Nobody can approve it either once the invite is over.
    let expiry = request.expiresAt.map { min($0, held.invite?.expiresAt ?? $0) }
    return TeamJoining(
      step: step(of: request, held),
      request: TeamJoining.Request(
        id: request.id, fingerprint: TeamIdentity.fingerprint(request.device.publicKeys), expiresAt: expiry,
        isScannable: request.scan != nil, isByInvite: request.isByInvite, followsDecline: request.previousDecline != nil
      ),
      inviter: held.invite?.inviter)
  }

  private func step(of request: TeamVault.Request, _ held: Held) -> TeamJoining.Step {
    if let facts = held.saved.facts { return .reviewing(facts, isConfirmed: request.reviewed == facts) }
    guard let check = request.check else {
      return held.offers.isEmpty ? .waiting : .offered(held.offers.map(\.checker))
    }
    let checker = TeamChecker(
      id: check.device, account: check.account, isMine: check.account == account.id, kind: check.kind,
      fingerprint: TeamIdentity.fingerprint(TeamKeys(sign: check.keys.sign, kem: check.keys.kem)),
      expiresAt: check.expiresAt)
    guard check.isRevealed, let digits = request.digits else { return .revealing(checker) }
    return .comparing(checker, digits, isConfirmed: check.isConfirmed)
  }
}

extension TeamVault.Request {
  fileprivate var enrollment: TeamEnrollment? {
    try? TeamIdentity.verifyEnrollment(TeamSigned(body: body, signature: signature))
  }

  /// Whether this is what the device with these keys makes of the code to scan.
  func isAnswer(_ nonce: Data, by approver: TeamKeys) -> Bool {
    guard let scan, let enrollment,
      let answer = try? TeamIdentity.scanAnswer(enrollment, secret: scan.bytes, approver: approver)
    else { return false }
    return TeamSuite.constantTimeEqual(answer, nonce)
  }

  /// The digits to compare with the device that was picked, always the same ones.
  var digits: TeamDigits? {
    guard let check, let enrollment else { return nil }
    let approver = TeamKeys(sign: check.keys.sign, kem: check.keys.kem)
    let code = try? TeamIdentity.safetyCode(
      enrollment: enrollment, reveal: nonce.bytes, approver: approver, locked: check.nonce, challenge: check.nonce)
    return code.map(TeamDigits.init)
  }
}

extension TeamObstacle {
  init(_ error: TeamServerError) {
    switch error {
    case .unreached: self = .unreached
    case .signInNeeded: self = .signInNeeded
    case .updateRequired: self = .updateRequired
    case .refused(let refusal):
      self =
        switch refusal.code {
        case "quota_exceeded": .tooManyDevices
        case "rate_limited": .tooOften
        case "restore_replay_mode": .restoring
        case "reauth_required": .signInAgain
        case "rekey_pending": .updating
        case "chain_conflict": .overtaken
        default: refusal.deniesAccess ? .gone : .refused
        }
    }
  }
}
