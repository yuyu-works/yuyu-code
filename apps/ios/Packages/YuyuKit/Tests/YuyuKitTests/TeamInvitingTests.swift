import Foundation
import Security
import Testing

@testable import YuyuKit

/// How an account comes to a team by an invite, and this phone with it.
struct TeamInvitingTests {
  /// Lin Xiao has a team, and Tang Tang a phone and nothing to do with the team yet.
  private struct Setting {
    let world: TeamWorld
    let lin: TeamWorld.Person
    let tang: TeamWorld.Person
    let phone: TestPhone
    let project: String

    init(recovery: UInt64 = 1) throws {
      world = TeamWorld(recovery: recovery)
      project = world.project("结算服务")
      (lin, tang) = (world.owner, world.somebody("唐棠"))
      phone = try TestPhone(world, tang, isApproved: false)
    }

    /// Takes an invite as its page does, which shows first what it is for.
    func take(_ text: String, _ sync: TeamSync) async throws {
      let invitation = try #require(TeamInvitation(text))
      try await sync.join(invitation, as: try await sync.preview(invitation), model: "iPhone 17 Pro")
    }

    /// The app after an invite was taken.
    func joined(_ text: String) async throws -> TeamSync {
      let sync = phone.start()
      try await take(text, sync)
      return sync
    }

    var request: TeamWorld.Asked { get throws { try #require(world.now.requests.last) } }

    /// Shows digits to Lin Xiao's computer, and says whether they are the same.
    func compare(_ sync: TeamSync, isSame: Bool = true) async throws {
      let request = try request.id
      world.check(request, by: lin)
      await sync.checkRequest(in: world.id)
      try await sync.reveal(to: TeamIDs.text(TeamSuite.deviceID(lin.device.keys)), in: world.id)
      #expect(try world.digits(request, on: lin.device) != nil)
      try await sync.answer(isSame, to: request, in: world.id)
    }

    /// Lets the phone in with Lin Xiao's computer.
    func approve(method: UInt64) throws { world.approve(try request.id, by: lin.device, method: method) }

    var alarms: [String?] { world.now.alarms.map { $0["reasonCode"]?.stringValue } }
    /// Whether the phone ever asked for keys, which only a phone does that is in.
    var askedForKeys: Bool { world.now.asked.contains { $0.contains("/envelopes/") } }
    func asked(_ end: String) -> Int { world.now.asked.count { $0.hasSuffix(end) } }
    /// What the invites are good for: whether somebody took them.
    var taken: [Bool] { world.now.invites.map { $0.claimedBy != nil } }
  }

  // MARK: - Reading one

  @Test(arguments: ["preview", "chain", "claim", "decline"])
  func anUpdateStopsOnlyTheAffectedInvite(_ path: String) async throws {
    let setting = try Setting()
    let world = setting.world
    let invitation = world.invite(setting.tang).app
    let sync = setting.phone.start()
    world.change { $0.once[path] = .refusal(426, "client_upgrade_required") }
    for _ in 0..<2 {
      if path == "decline" {
        let link = try #require(TeamInvitation(invitation))
        await #expect(throws: TeamObstacle.updateRequired) { try await sync.decline(link) }
      } else {
        await #expect(throws: TeamObstacle.updateRequired) { try await setting.take(invitation, sync) }
      }
    }
    #expect(setting.asked(path) == 1 && setting.taken == [false] && setting.alarms.isEmpty)
    #expect(await sync.load().isEmpty)
    if path == "preview" {
      let other = try #require(TeamInvitation(world.invite().web))
      #expect(try await sync.preview(other).team == world.id)
    }
  }

  @Test func aFragmentAloneIsNotAnInviteCode() throws {
    let world = TeamWorld()
    let sent = world.invite(world.somebody("River"))
    let last = try #require(sent.code.split(separator: ".").last)
    for fragment in [sent.token, String(last), "  #\(sent.token)\n"] {
      #expect(TeamInvitation(fragment) == nil)
      #expect(TeamInvitation.isIncompleteLink(fragment))
    }
    #expect(!TeamInvitation.isIncompleteLink(sent.code))
    #expect(!TeamInvitation.isIncompleteLink("not a code"))
    #expect(!TeamInvitation.isIncompleteLink(String(sent.token.dropLast())))
  }

  @Test func onlyWholeInvitesAreRead() throws {
    let world = TeamWorld()
    let sent = world.invite(world.somebody("唐棠"))
    let app = try #require(TeamInvitation(" \(sent.app)\n"))
    #expect(app.place == .server(sent.server) && app.token == sent.token && app.secret?.bytes == sent.secret)
    #expect(app.anchor == TeamVault.Invite.Anchor(seq: sent.head.seq, hash: sent.head.hash))
    let code = try #require(TeamInvitation(sent.code))
    #expect(code.place == .unsaid && code.token == sent.token && code.secret == app.secret && code.anchor == app.anchor)
    for link in [sent.web, sent.web.replacing("#", with: "/#")] {
      let web = try #require(TeamInvitation(link))
      #expect(web.place == .site("\(TeamWorld.url)") && web.token == sent.token)
      #expect(web.secret == nil && web.anchor == nil)
    }
    let parts = sent.code.split(separator: ".").map(String.init)
    let (two, three) = (parts.prefix(2).joined(separator: "."), parts.prefix(3).joined(separator: "."))
    let native = "yuyu://team/invite/\(sent.server)#"
    let page = "\(TeamWorld.url)/team/invite"
    let refused = [
      "", "支付组", sent.token, two, three, "\(sent.code).", "\(sent.code).x", String(sent.code.dropLast()),
      native, native + two, native + three, "yuyu://team/invite/#\(sent.code)", "yuyu://team/invite/支付组#\(sent.code)",
      "yuyu://team/join/\(sent.server)#\(sent.code)", "\(page)#\(sent.code)", "\(page)?a=b#\(sent.token)", page,
      "\(TeamWorld.url)/team#\(sent.token)", sent.web.replacing("https:", with: "http:"),
      sent.web.replacing("https://", with: "https://lin@"), "file:///team/invite#\(sent.token)",
    ]
    for text in refused { #expect(TeamInvitation(text) == nil, "\(text)") }
    var dumped = ""
    dump(app, to: &dumped)
    for text in ["\(app)", String(reflecting: app), dumped] {
      #expect(!parts.contains { $0.count > 5 && text.contains($0) })
    }
  }

  @Test func anInviteIsLookedAtBeforeItIsTaken() async throws {
    let setting = try Setting(recovery: 2)
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(setting.tang, project: setting.project)
    let sync = phone.start()
    let company = try #require(world.now.recovery[5]?.keys)
    // The record says who can open the team, whatever else the server says of that.
    var preview = TeamPreview(
      team: world.id, name: "支付组", inviter: setting.lin.id, inviterName: "林晓", inviterRole: .owner,
      project: "P-\(setting.project.suffix(3))",
      recovery: TeamRecovery(isByCompany: true, fingerprint: TeamIdentity.fingerprint(company)), isChecked: true,
      expiresAt: Date(timeIntervalSince1970: TimeInterval(TeamWorld.start + 48 * 3600)))
    #expect(try await sync.preview(try #require(TeamInvitation(sent.app))) == preview)
    preview.isChecked = false
    #expect(try await sync.preview(try #require(TeamInvitation(sent.web))) == preview)
    (preview.isOpen, preview.project) = (true, nil)
    #expect(try await sync.preview(try #require(TeamInvitation(world.invite().web))) == preview)
    #expect(await sync.load().isEmpty && setting.taken == [false, false] && phone.box.items.isEmpty)
    #expect(setting.asked("claim") == 0)
  }

  @Test func anInviteIsShownToItsOwnServerOnly() async throws {
    let setting = try Setting()
    let world = setting.world
    let sent = world.invite(setting.tang)
    let sync = setting.phone.start()
    let preview = try await sync.preview(try #require(TeamInvitation(sent.app)))
    world.change { ($0.asked, $0.sent) = ([], []) }
    let foreign = [
      sent.app.replacing(sent.server, with: TeamWorld.id(7)),
      sent.web.replacing("shanque", with: "kuaidi"), sent.web.replacing(".example", with: ".example:8443"),
    ]
    for text in foreign {
      let invitation = try #require(TeamInvitation(text))
      #expect(try await !sync.isFor(invitation), "\(text)")
      await #expect(throws: TeamObstacle.refused) { _ = try await sync.preview(invitation) }
      await #expect(throws: TeamObstacle.refused) { try await sync.join(invitation, as: preview) }
      await #expect(throws: TeamObstacle.refused) { try await sync.decline(invitation) }
    }
    // A code does not say whose it is, so that is for the user to know.
    for text in [sent.app, sent.web, sent.code] {
      #expect(try await sync.isFor(try #require(TeamInvitation(text))), "\(text)")
    }
    #expect(world.now.asked.isEmpty && world.now.sent.isEmpty)
  }

  /// Somebody else had the invite in between, or it was one for whoever comes first.
  @Test(arguments: ["hash", "place", "open"]) func anInviteThatNamesAnotherRecordIsNotTaken(part: String) async throws {
    let setting = try Setting()
    let world = setting.world
    _ = world.join("何佳")
    var sent = world.invite(part == "open" ? nil : setting.tang)
    switch part {
    case "hash": sent.head = TeamHead(seq: 0, hash: sent.head.hash)
    case "place": sent.head = TeamHead(seq: sent.head.seq + 1, hash: sent.head.hash)
    default: break
    }
    let sync = setting.phone.start()
    await #expect(throws: TeamObstacle.anotherTeam) { try await setting.take(sent.app, sync) }
    #expect(await sync.load().isEmpty && setting.taken == [false] && setting.phone.box.items.isEmpty)
  }

  @Test(arguments: ["signature", "end", "receipts"]) func aRecordThatDoesNotPassIsNotJoined(part: String) async throws {
    let setting = try Setting()
    let world = setting.world
    let sent = world.invite(setting.tang)
    _ = world.join("何佳")
    world.change { state in
      switch part {
      case "signature": state.chains[nil]!.commits[1].signature = state.chains[nil]!.commits[0].signature
      case "end": state.withheld = 1
      default: state.receiptKey = .init()
      }
    }
    let sync = setting.phone.start()
    for text in [sent.app, sent.web] {
      await #expect(throws: TeamObstacle.badRecord) { try await setting.take(text, sync) }
    }
    // Whose record it is has to be known for that.
    world.change { $0.isNameless = true }
    await #expect(throws: TeamObstacle.unreached) { try await setting.take(sent.app, setting.phone.start()) }
    #expect(setting.taken == [false] && setting.phone.box.items.isEmpty)
  }

  // MARK: - Getting in

  @Test func oneTapLetsInWhoeverCameByALinkFromTheApp() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(setting.tang)
    let sync = try await setting.joined(sent.app)
    let asked = try setting.request
    let team = try #require(await sync.team)
    let joining = try #require(team.joining)
    #expect(joining.step == .waiting && joining.inviter == setting.lin.id && joining.request?.isByInvite == true)
    #expect(team.name == "支付组" && team.names[setting.lin.id] == "林晓" && team.phone == .unapproved)
    #expect(asked.model == "iPhone 17 Pro" && setting.taken == [true])
    // By this the computer that sent it knows that nobody else took it.
    try TeamIdentity.verifyInvite(
      enrollment: asked.enrollment, invite: try #require(TeamIDs.bytes(sent.id)), target: setting.tang.account,
      secret: sent.secret)
    #expect(await phone.start().team?.joining == joining)
    try setting.approve(method: 3)
    #expect(try await phone.look(sync).phone == .approved)
    #expect(await sync.team?.joining == nil)
    #expect(setting.alarms.isEmpty && setting.askedForKeys)
  }

  /// The server showed one record before the invite was taken, and has another one after that.
  @Test func aLinkFromTheAppHoldsTheServerToItsRecord() async throws {
    let setting = try Setting()
    let (world, made) = (setting.world, TeamWorld())
    let sent = world.invite(setting.tang)
    world.change { [other = made.now] state in
      state.next["claim"] = { ($0.chains, $0.projects, $0.receiptKey) = (other.chains, [], other.receiptKey) }
    }
    let sync = try await setting.joined(sent.app)
    #expect(await sync.step == .waiting)
    world.approve(try setting.request.id, by: made.owner.device, method: 3)
    #expect(try await setting.phone.look(sync).joining?.step == .over(.unproven))
    #expect(setting.alarms == ["chain_conflict"] && !setting.askedForKeys)
  }

  /// Nothing in it says which team it is for, so the user looks at that again once this phone is let in.
  @Test(arguments: [true, false]) func aLinkToAPageTakesDigitsAndAnotherLook(isOpen: Bool) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = try await setting.joined(world.invite(isOpen ? nil : setting.tang).web)
    let joining = try #require(await sync.team?.joining)
    #expect(joining.step == .waiting && joining.inviter == setting.lin.id)
    #expect(joining.request?.isScannable == false && joining.request?.isByInvite == false)
    #expect(await sync.scanCode(in: world.id) == nil)
    #expect(await sync.team?.takesDigits == true)
    let asked = try setting.request.enrollment
    #expect(asked.invite.map(TeamIDs.text) == world.now.invites[0].id && asked.mac == nil)
    try await setting.compare(sync)
    try setting.approve(method: 4)
    let facts = TeamFacts(
      owner: setting.lin.id, approver: setting.lin.id, recovery: TeamRecovery(isByCompany: false), wasPreviewed: true)
    #expect(try await phone.look(sync).joining?.step == .reviewing(facts, isConfirmed: false))
    #expect(!setting.askedForKeys)
    try await sync.confirm(true, request: try setting.request.id, in: world.id)
    #expect(await sync.team?.phone == .approved)
    #expect(setting.alarms.isEmpty && setting.askedForKeys)
  }

  /// One tap is not enough for a link that says nothing of the team.
  @Test func anApprovalByALinkThatNamesNothingIsTurnedDown() async throws {
    let setting = try Setting()
    let sync = try await setting.joined(setting.world.invite(setting.tang).web)
    try setting.approve(method: 3)
    #expect(try await setting.phone.look(sync).joining?.step == .over(.unproven))
    #expect(setting.alarms == ["invalid_signature"] && !setting.askedForKeys)
  }

  /// The server said that only members can open the team, and the record that the company can.
  @Test func aTeamThatIsNotWhatItWasSaidToBeIsNotJoined() async throws {
    let setting = try Setting(recovery: 2)
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(setting.tang)
    let sync = phone.start()
    let invitation = try #require(TeamInvitation(sent.web))
    var preview = try await sync.preview(invitation)
    let now = preview.recovery
    preview.recovery = TeamRecovery(isByCompany: false)
    try await sync.join(invitation, as: preview)
    try await setting.compare(sync)
    try setting.approve(method: 4)
    let end = TeamJoining.End.changed(from: preview.recovery, to: now)
    #expect(try await phone.look(sync).joining?.step == .over(end))
    #expect(await phone.start().step == .over(end))
    #expect(setting.alarms == ["chain_conflict"] && !setting.askedForKeys)
    // The user has seen by now what it is, and looks at it once more if they still want to join.
    world.revoke(try setting.request.keys)
    let next = phone.start()
    try await next.ask(world.id)
    try await setting.compare(next)
    try setting.approve(method: 4)
    let facts = TeamFacts(owner: setting.lin.id, approver: setting.lin.id, recovery: now, wasPreviewed: false)
    #expect(try await phone.look(next).joining?.step == .reviewing(facts, isConfirmed: false))
  }

  // MARK: - When it does not go through

  @Test(arguments: [true, false]) func aLostAnswerTakesTheInviteOnce(isOpen: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let sent = world.invite(isOpen ? nil : setting.tang)
    let sync = setting.phone.start()
    let invitation = try #require(TeamInvitation(isOpen ? sent.web : sent.app))
    let preview = try await sync.preview(invitation)
    world.change { $0.lost = ["claim"] }
    await #expect(throws: TeamObstacle.unreached) { try await sync.join(invitation, as: preview) }
    #expect(await sync.load().isEmpty && setting.taken == [true])
    #expect(world.now.requests.isEmpty)
    try await sync.join(invitation, as: preview)
    #expect(await sync.step == .waiting)
    // What the invite is called never came, so digits it is.
    #expect(world.now.requests.count == 1)
    #expect(try setting.request.enrollment.invite == nil)
    #expect(await sync.team?.joining?.request?.isByInvite == false)
  }

  @Test(arguments: [true, false], [true, false])
  func theNextLookTellsWhetherAnInviteWasTaken(wasTaken: Bool, isOpen: Bool) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(isOpen ? nil : setting.tang)
    world.change { state in
      if wasTaken { state.lost = ["claim"] } else { state.once["claim"] = .nothing }
    }
    let sync = phone.start()
    await #expect(throws: TeamObstacle.unreached) { try await setting.take(isOpen ? sent.web : sent.app, sync) }
    // The app is closed. Nobody knows yet whether the account is in that team.
    let next = phone.start()
    #expect(await next.load().isEmpty)
    world.change { $0.isAway = true }
    await next.refresh()
    #expect(await next.load().isEmpty && !phone.box.items.isEmpty)
    world.change { $0.isAway = false }
    await next.refresh()
    if wasTaken {
      let team = try #require(await next.team)
      #expect(team.phone == .unapproved && team.joining == nil)
      try await next.ask(world.id)
      return #expect(await next.step == .waiting)
    }
    #expect(await next.load().isEmpty && phone.box.items.isEmpty)
    try await setting.take(isOpen ? sent.web : sent.app, next)
    #expect(await next.step == .waiting)
    #expect(setting.taken == [true])
  }

  @Test func theServerSaysWhyItTakesNoInvite() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(setting.tang)
    let sync = phone.start()
    let invitation = try #require(TeamInvitation(sent.app))
    let preview = try await sync.preview(invitation)
    func join(_ obstacle: TeamObstacle) async {
      await #expect(throws: obstacle) { try await sync.join(invitation, as: preview) }
      #expect(await sync.load().isEmpty && phone.box.items.isEmpty)
      #expect(setting.taken == [false] && world.now.requests.isEmpty)
    }
    phone.box.refused = ".invite"
    await #expect(throws: TeamObstacle.cannotKeep) { try await sync.join(invitation, as: preview) }
    #expect(await sync.load().isEmpty && setting.asked("claim") == 0)
    phone.box.refused = nil
    world.change { $0.wait(for: "wrap_limit") }
    await join(.updating)
    world.change { ($0.renewals, $0.once["claim"]) = ([], .refusal(429, "rate_limited")) }
    await join(.tooOften)
    world.pass(60)
    world.change { $0.invites[0].isOver = true }
    await join(.gone)
    await #expect(throws: TeamObstacle.gone) { _ = try await sync.preview(invitation) }
    // Many come at once, and the server has them wait for a second.
    world.change { ($0.invites[0].isOver, $0.once["claim"]) = (false, .busy) }
    try await sync.join(invitation, as: preview)
    #expect(await sync.step == .waiting)
    #expect(setting.taken == [true])
  }

  @Test(arguments: [true, false]) func joiningTwiceAsksOnce(isSent: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let sent = world.invite(setting.tang)
    let sync = setting.phone.start()
    let invitation = try #require(TeamInvitation(sent.app))
    let preview = try await sync.preview(invitation)
    world.change { state in
      if isSent { state.lost = ["requests"] } else { state.once["requests"] = .nothing }
    }
    await #expect(throws: TeamObstacle.unreached) { try await sync.join(invitation, as: preview) }
    #expect(await sync.step == .waiting)
    try await sync.join(invitation, as: preview)
    #expect(world.now.requests.count == 1 && setting.asked("claim") == 1)
    #expect(await sync.team?.joining?.request?.expiresAt != nil)
    #expect(await sync.team?.joining?.request?.isByInvite == true)
    // It was let in by the time somebody opens the link again.
    try setting.approve(method: 3)
    try await sync.join(invitation, as: preview)
    #expect(await sync.team?.phone == .approved)
    #expect(world.now.requests.count == 1 && setting.asked("claim") == 1)
  }

  @Test func aPausedTeamTakesNoInvite() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = try await setting.joined(world.invite().web)
    let next = world.invite(setting.tang)
    let invitation = try #require(TeamInvitation(next.app))
    let preview = TeamPreview(
      team: world.id, name: nil, inviter: setting.lin.id, recovery: TeamRecovery(isByCompany: false), isChecked: true)
    _ = world.join("何佳")
    world.change { state in
      let last = state.chains[nil]!.commits.count - 1
      state.chains[nil]!.commits[last].signature = state.chains[nil]!.commits[0].signature
    }
    #expect(try await phone.look(sync).pause != nil)
    try await sync.withdraw(world.id)
    await #expect(throws: TeamObstacle.paused) { try await sync.join(invitation, as: preview) }
    #expect(setting.taken == [true, false])
  }

  // MARK: - When it is over

  @Test(arguments: [TeamWorld.Answer.refusal(403, "forbidden"), .refusal(404, "not_found")])
  func anApprovedOpenInviteWaitsForTheMissingTeamAfterRestart(answer: TeamWorld.Answer) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = try await setting.joined(world.invite().web)
    try await setting.compare(sync)
    // The request says yes before the account's list or the record includes this member.
    world.change { $0.requests[0].status = "approved" }
    let request = try setting.request.id
    #expect(try await phone.look(sync).joining?.request?.id == request)
    let kept = try #require(try phone.request)

    let chain = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change { ($0.asked, $0.instead[chain]) = ([], answer) }
    let next = phone.start()
    #expect(try await phone.look(next).joining?.request?.id == request)
    #expect(setting.asked(chain) > 0 && !setting.askedForKeys)
    #expect(try phone.request == kept)

    world.change { $0.instead[chain] = nil }
    try setting.approve(method: 4)
    guard case .reviewing? = try await phone.look(next).joining?.step else { throw TeamObstacle.gone }
    try await next.confirm(true, request: request, in: world.id)
    let device: TeamVault.Device? = try phone.vault.read(.device, of: phone.place)
    #expect(device == kept.device && world.now.requests.count == 1)
  }

  @Test func anOpenInviteThatRunsOutTakesTheRequestWithIt() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite()
    world.pass(40 * 3600)
    let sync = try await setting.joined(sent.web)
    #expect(await sync.refresh() == .read)
    #expect(await sync.step == .waiting)
    let end = Date(timeIntervalSince1970: TimeInterval(TeamWorld.start + 48 * 3600))
    #expect(await sync.team?.joining?.request?.expiresAt == end)
    world.pass(9 * 3600)
    #expect(try await phone.look(sync).joining?.step == .over(.inviteGone))
    #expect(try phone.request == nil)
    // It says so until somebody has read it.
    let next = phone.start()
    #expect(try await phone.look(next).joining?.step == .over(.inviteGone))
    await next.remove(world.id)
    #expect(await next.load().isEmpty && phone.box.items.isEmpty)
    #expect(setting.alarms.isEmpty)
    // Another one is as good as the first was.
    try await setting.take(world.invite().web, next)
    #expect(await next.step == .waiting)
  }

  @Test func anotherInviteTakesThePlaceOfOneThatRanOut() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = try await setting.joined(world.invite().web)
    world.pass(49 * 3600)
    #expect(try await phone.look(sync).joining?.step == .over(.inviteGone))
    try await setting.take(world.invite(setting.tang).app, sync)
    #expect(await sync.step == .waiting)
    try setting.approve(method: 3)
    #expect(try await phone.look(sync).phone == .approved)
  }

  /// A server that is back at a time before the invite was taken, or only before the request, gets the approval from
  /// somebody's computer later on.
  @Test(arguments: [true, false], [true, false])
  func aServerThatIsBeingRestoredEndsNoRequest(isOpen: Bool, knowsInvite: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let sync = try await setting.joined(world.invite(isOpen ? nil : tang).web)
    try await setting.compare(sync)
    let (request, step, before) = (try #require(try phone.request), await sync.step, world.now)
    try setting.approve(method: 4)
    let after = world.now
    world.change { state in
      (state, state.requests, state.isRestoring) = (before, [], true)
      if !knowsInvite { (state.invites, state.claimants, state.standing[tang.id]) = ([], [], nil) }
      // Nothing follows until the server says what is going on.
      state.once["new team"] = .refusal(429, "rate_limited")
    }
    #expect(try await phone.look(sync).joining?.step == step)
    world.pass(60)
    let team = try await phone.look(sync)
    #expect(team.isRestoring && team.joining?.step == step)
    #expect(try phone.request == request)
    world.change { ($0, $0.requests, $0.isRestoring) = (after, [], true) }
    guard case .reviewing? = try await phone.look(sync).joining?.step else { throw TeamObstacle.gone }
    #expect(setting.alarms.isEmpty)
  }

  /// Nothing brings back what was in no record yet.
  @Test(arguments: [true, false], [true, false])
  func afterARestoreThePhoneAsksAgain(isOpen: Bool, knowsInvite: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let sync = try await setting.joined(world.invite(isOpen ? nil : tang).web)
    let first = try #require(try phone.request)
    world.change { state in
      (state.requests, state.isRestoring) = ([], true)
      if !knowsInvite { (state.invites, state.claimants, state.standing[tang.id]) = ([], [], nil) }
    }
    #expect(try await phone.look(sync).isRestoring)
    world.change { $0.isRestoring = false }
    if knowsInvite {
      let team = try await phone.look(sync)
      #expect(!team.isRestoring && team.joining?.step == .over(.expired))
      try await sync.ask(world.id)
    } else {
      try await setting.take(world.invite(isOpen ? nil : tang).web, sync)
    }
    let team = try #require(await sync.team)
    #expect(!team.isRestoring && team.joining?.step == .waiting)
    #expect(try setting.request.id != first.id && phone.request?.id == setting.request.id)
  }

  @Test(arguments: [false, true])
  func aDeclineWaitsForTheStateFile(beforeRetryingAnInvite invited: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let phone = if invited { setting.phone } else { try TestPhone(world, world.join("Lin"), isApproved: false) }
    let sync = phone.start()
    if invited {
      try await setting.take(world.invite(setting.tang).app, sync)
    } else {
      await sync.refresh(open: world.id)
      try await sync.ask(world.id)
      #expect(await sync.scanCode(in: world.id) != nil)
    }
    let original = try setting.request.id
    let folder = phone.folder.url.appending(path: "\(phone.place.server)/\(phone.place.name)")
    let file = folder.appending(path: "state")
    let previous = folder.appending(path: "previous")
    let manager = FileManager.default
    try manager.moveItem(at: file, to: previous)
    try manager.createDirectory(at: file, withIntermediateDirectories: false)
    world.change { $0.requests[0].status = "declined" }
    await sync.checkRequest(in: world.id)
    #expect(try phone.request?.id == original)
    #expect(await sync.scanCode(in: world.id) == nil)
    _ = try? await sync.ask(world.id)
    #expect(world.now.requests.count == 1)
    #expect(try phone.request?.id == original)
    try manager.removeItem(at: file)
    try manager.moveItem(at: previous, to: file)

    let next = phone.start()
    #expect(await next.step == .over(.declined(by: nil)))
    #expect(await next.scanCode(in: world.id) == nil)
    _ = try await phone.look(next)
    #expect(try phone.request == nil)
    try await next.ask(world.id)
    let retry = try #require(await next.team?.joining?.request)
    #expect(retry.followsDecline && !retry.isScannable && !retry.isByInvite)
    #expect(try setting.request.enrollment.mac == nil)
    #expect(await next.scanCode(in: world.id) == nil)
  }

  @Test func aRateLimitedInviteKeepsItsDeclineUntilANewClaim() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = try await setting.joined(world.invite().web)
    world.change { $0.requests[0].status = "declined" }
    await sync.checkRequest(in: world.id)
    world.change { $0.once["requests"] = .limited(60) }
    await #expect(throws: TeamObstacle.tooOften) { try await sync.ask(world.id) }
    world.pass(59)
    await #expect(throws: TeamObstacle.tooOften) { try await sync.ask(world.id) }
    #expect(await sync.step == .over(.declined(by: nil)))
    #expect(try setting.phone.request == nil)
    #expect(world.now.requests.count == 1)
    world.pass(1)
    let other = world.invite(setting.tang)
    try await setting.take(other.app, sync)
    let request = try #require(await sync.team?.joining?.request)
    #expect(!request.followsDecline && request.isByInvite && !request.isScannable)
    #expect(try setting.request.enrollment.invite.map(TeamIDs.text) == other.id)
  }

  @Test func aNewInviteDoesNotRetryTheDeclinedOne() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = try await setting.joined(world.invite().web)
    world.change { $0.requests[0].status = "declined" }
    await sync.checkRequest(in: world.id)
    let other = world.invite(setting.tang)
    let next = setting.phone.start()
    try await setting.take(other.app, next)
    let request = try #require(await next.team?.joining?.request)
    #expect(!request.followsDecline && request.isByInvite && !request.isScannable)
    #expect(try setting.request.enrollment.invite.map(TeamIDs.text) == other.id)
    #expect(try setting.request.enrollment.mac != nil)
    #expect(await next.scanCode(in: world.id) == nil)
  }

  @Test func retryingAfterTheInviteExpiresStillExplainsTheDecline() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = try await setting.joined(world.invite(setting.tang).app)
    world.change { $0.requests[0].status = "declined" }
    await sync.checkRequest(in: world.id)
    world.pass(48 * 3600)
    try await sync.ask(world.id)
    let retry = try #require(await sync.team?.joining?.request)
    #expect(retry.followsDecline && !retry.isScannable && !retry.isByInvite)
    #expect(try setting.request.enrollment.invite == nil)
  }

  @Test(arguments: [false, true])
  func retryingADeclinedInviteNeedsDigits(_ compares: Bool) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(setting.tang, project: setting.project)
    let sync = try await setting.joined(sent.app)
    world.change { state in
      (state.requests[0].status, state.requests[0].declinedBy) = ("declined", setting.lin.id)
    }
    await sync.checkRequest(in: world.id)
    #expect(await sync.step == .over(.declined(by: setting.lin.id)))

    let next = phone.start()
    try await next.ask(world.id)
    let retry = try #require(await next.team?.joining?.request)
    #expect(retry.followsDecline && !retry.isScannable && !retry.isByInvite)
    #expect(await next.scanCode(in: world.id) == nil)
    let enrollment = try setting.request.enrollment
    #expect(enrollment.invite.map(TeamIDs.text) == sent.id && enrollment.mac == nil)
    #expect(setting.asked("claim") == 1)
    if compares {
      try await setting.compare(next)
      try setting.approve(method: 4)
      #expect(try await phone.look(next).phone == .approved)
    } else {
      try setting.approve(method: 3)
      #expect(try await phone.look(next).joining?.step == .over(.unproven))
      #expect(!setting.askedForKeys)
    }
  }

  /// An invite is good for two days, and the account is in the team for longer.
  @Test func anInviteThatIsOverLeavesDigits() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = try await setting.joined(world.invite(setting.tang).app)
    world.pass(48 * 3600)
    #expect(try await phone.look(sync).joining?.step == .over(.expired))
    try await sync.ask(world.id)
    let asked = try setting.request.enrollment
    #expect(world.now.requests.count == 2 && asked.invite == nil && asked.mac == nil)
    #expect(await sync.team?.joining?.request?.isByInvite == false)
    // The link named the record, so there is nothing more to look at.
    try await setting.compare(sync)
    try setting.approve(method: 4)
    #expect(try await phone.look(sync).phone == .approved)
  }

  /// Also when its page is still open.
  @Test(arguments: [true, false]) func afterDigitsThatDifferAnInviteIsNoGood(isAgain: Bool) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let invitation = try #require(TeamInvitation(world.invite(setting.tang).app))
    let sync = phone.start()
    let preview = try await sync.preview(invitation)
    try await sync.join(invitation, as: preview)
    try await setting.compare(sync, isSame: false)
    #expect(await sync.step == .over(.mismatch))
    if isAgain { try await sync.join(invitation, as: preview) } else { try await sync.ask(world.id) }
    let asked = try setting.request.enrollment
    #expect(world.now.requests.count == 2 && asked.invite == nil && asked.mac == nil)
    #expect(setting.asked("claim") == 1)
    #expect(await sync.scanCode(in: world.id) == nil)
    try setting.approve(method: 3)
    #expect(try await phone.look(sync).joining?.step == .over(.unproven))
    #expect(!setting.askedForKeys)
  }

  /// The phone still has what it had of the team, as it did not look since.
  @Test(arguments: [true, false]) func whoeverWasRemovedCanComeBack(hasLooked: Bool) async throws {
    let world = TeamWorld()
    let tang = world.join("唐棠")
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    #expect(try await phone.look(sync).phone == .approved)
    let before = try #require(try phone.keys?.team)
    world.remove(tang)
    if hasLooked { #expect(try await phone.look(sync).ending?.why == .removed) }
    let invitation = try #require(TeamInvitation(world.invite(tang).app))
    try await sync.join(invitation, as: try await sync.preview(invitation))
    #expect(await sync.step == .waiting)
    #expect(await sync.team?.ending == nil)
    #expect(try phone.keys?.team.isEmpty != false)
    world.approve(try #require(world.now.requests.last).id, by: world.owner.device, method: 3)
    let team = try await phone.look(sync)
    #expect(team.phone == .approved && team.pause == nil)
    #expect(try phone.keys.map { $0.team.keys.contains { before.keys.contains($0) } } == false)
  }

  /// The account's list does not have the team before somebody says yes to an open invite.
  @Test func whoeverWasRemovedCanTakeAnOpenInvite() async throws {
    let world = TeamWorld()
    let tang = world.join("唐棠")
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    #expect(try await phone.look(sync).phone == .approved)
    world.remove(tang)
    #expect(try await phone.look(sync).ending?.why == .removed)
    let invitation = try #require(TeamInvitation(world.invite().web))
    try await sync.join(invitation, as: try await sync.preview(invitation))
    #expect(await sync.step == .waiting)
    #expect(await sync.team?.ending == nil)
  }

  // MARK: - What is kept

  @Test func anInviteStaysInTheKeychain() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sent = world.invite(setting.tang)
    let sync = try await setting.joined(sent.app)
    let secret = sent.secret.base64EncodedString()
    func places(_ text: String) -> [String] {
      phone.box.items.filter { String(decoding: $0.value, as: UTF8.self).replacing("\\/", with: "/").contains(text) }
        .map { String($0.key.split(separator: "/").last ?? "") }
    }
    // It is only good for one, and that was here.
    #expect(places(sent.token).isEmpty && places(secret).count == 1)
    let state: JSONValue = try #require(
      try phone.files.read("state", of: phone.place, key: phone.vault.cacheKey(of: phone.place)))
    let written = String(decoding: try JSONEncoder().encode(state), as: UTF8.self).replacing("\\/", with: "/")
    let shown = try #require(await sync.team)
    let kept = try #require(try phone.vault.read(.invite, of: phone.place, as: TeamVault.Invite.self))
    for text in [written, "\(shown)", "\(kept)", String(reflecting: kept)] {
      #expect(!text.contains(sent.token) && !text.contains(secret))
    }
    try setting.approve(method: 3)
    #expect(try await phone.look(sync).phone == .approved)
    #expect(places(secret).isEmpty)
    #expect(try phone.vault.read(.invite, of: phone.place, as: TeamVault.Invite.self) == nil)
  }

  @Test func anInviteCanBeTurnedDown() async throws {
    let setting = try Setting()
    let world = setting.world
    let invitation = try #require(TeamInvitation(world.invite(setting.tang).app))
    let sync = setting.phone.start()
    world.change { $0.isAway = true }
    await #expect(throws: TeamObstacle.unreached) { try await sync.decline(invitation) }
    world.change { ($0.isAway, $0.lost) = (false, ["decline"]) }
    await #expect(throws: TeamObstacle.unreached) { try await sync.decline(invitation) }
    try await sync.decline(invitation)
    #expect(world.now.invites[0].isOver && setting.taken == [false])
    #expect(await sync.load().isEmpty)
  }
}
