import CryptoKit
import Foundation
import Security
import Testing

@testable import YuyuKit

/// How this phone gets into a team.
struct TeamAskingTests {
  /// Tang Tang is in Lin Xiao's team with a computer, and has a new phone.
  private struct Setting {
    let world: TeamWorld
    let tang: TeamWorld.Person
    let phone: TestPhone

    init(recovery: UInt64 = 1) throws {
      world = TeamWorld(recovery: recovery)
      tang = world.join("唐棠")
      world.project("结算服务", with: [tang])
      phone = try TestPhone(world, tang, isApproved: false)
    }

    /// The app with the team on the screen.
    func opened() async -> TeamSync {
      let sync = phone.start()
      await sync.refresh(open: world.id)
      return sync
    }

    /// The same, with the phone's request on the server.
    func asked() async throws -> (sync: TeamSync, request: String) {
      let sync = await opened()
      try await sync.ask(world.id)
      return (sync, try #require(world.now.requests.last).id)
    }

    /// The app with digits on the screen, to compare with one of the devices in the team.
    func comparing(with person: TeamWorld.Person? = nil) async throws -> (sync: TeamSync, request: String) {
      let (sync, request) = try await asked()
      world.check(request, by: person ?? tang)
      await sync.checkRequest(in: world.id)
      try await sync.reveal(to: Self.id(of: (person ?? tang).device), in: world.id)
      return (sync, request)
    }

    static func id(of device: TeamGeneratedDevice) -> String { TeamIDs.text(TeamSuite.deviceID(device.keys)) }

    var alarms: [String?] { world.now.alarms.map { $0["reasonCode"]?.stringValue } }
    /// Whether the phone ever asked for keys, which only a phone does that is in.
    var askedForKeys: Bool { world.now.asked.contains { $0.contains("/envelopes/") } }
  }

  // MARK: - Asking

  @Test func anUpdateWhileComparingDoesNotDiscardTheRequestOrRaiseAnAlarm() async throws {
    let setting = try Setting()
    let (sync, id) = try await setting.comparing()
    let world = setting.world
    world.change { $0.once["teams"] = .refusal(426, "client_upgrade_required") }
    #expect(await sync.refresh(open: world.id) == .updateRequired)
    await #expect(throws: TeamObstacle.updateRequired) { try await sync.answer(false, to: id, in: world.id) }
    #expect(try setting.phone.request?.id == id)
    #expect(setting.alarms.isEmpty)
  }

  @Test func anUpdateKeepsThePendingRequestUntilTheNextLaunch() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    world.change { $0.once["requests"] = .refusal(426, "client_upgrade_required") }
    await #expect(throws: TeamObstacle.updateRequired) { try await sync.ask(world.id) }
    let kept = try #require(try phone.request)
    world.change { $0.asked = [] }
    await sync.checkRequest(in: world.id)
    await #expect(throws: TeamObstacle.updateRequired) { try await sync.ask(world.id) }
    #expect(world.now.asked.isEmpty && world.now.alarms.isEmpty)
    await sync.end()
    let next = phone.start()
    await next.load()
    await next.checkRequest(in: world.id)
    #expect(world.now.requests.map(\.id) == [kept.id])
  }

  @Test func aPhoneAsksOnceWithKeysOfItsOwn() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    try await sync.ask(world.id, model: "iPhone 17 Pro")
    let asked = try #require(world.now.requests.first)
    let joining = try #require(await sync.team?.joining)
    #expect(joining.step == .waiting && joining.request?.id == asked.id && joining.request?.isScannable == true)
    #expect(joining.request?.fingerprint == TeamIdentity.fingerprint(asked.keys))
    #expect(joining.request?.expiresAt == Date(timeIntervalSince1970: TimeInterval(TeamWorld.start + 48 * 3600)))
    #expect(asked.model == "iPhone 17 Pro" && asked.enrollment.applicant.kind == 2)
    // It stands as long as somebody may approve it, also when the app was started again.
    try await sync.ask(world.id)
    let next = phone.start()
    #expect(await next.team?.joining == joining)
    try await next.ask(world.id)
    #expect(world.now.requests.map(\.id) == [asked.id])
  }

  @Test func nothingIsSentThatIsNotKept() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    phone.box.trouble = errSecInteractionNotAllowed
    await #expect(throws: TeamObstacle.cannotKeep) { try await sync.ask(world.id) }
    #expect(world.now.requests.isEmpty)
    phone.box.trouble = nil
    world.change { $0.isAway = true }
    await #expect(throws: TeamObstacle.unreached) { try await sync.ask(world.id) }
    #expect(try phone.request == nil)
  }

  @Test(arguments: [true, false]) func aLostAnswerLeavesOneRequest(isLostOnTheWayBack: Bool) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    world.change { state in
      if isLostOnTheWayBack { state.lost = ["requests"] } else { state.once["requests"] = .nothing }
    }
    await #expect(throws: TeamObstacle.unreached) { try await sync.ask(world.id) }
    let kept = try #require(try phone.request)
    #expect(world.now.requests.map(\.id) == (isLostOnTheWayBack ? [kept.id] : []))
    // It is not known yet whether anybody could approve it.
    #expect(await sync.step == .waiting)
    #expect(await sync.scanCode(in: world.id) == nil)
    let next = phone.start()
    await next.load()
    await next.checkRequest(in: world.id)
    #expect(world.now.requests.map(\.id) == [kept.id])
    #expect(await next.scanCode(in: world.id) != nil)
  }

  @Test func sendingItTwiceIsNoHarm() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    world.change { $0.lost = ["requests"] }
    await #expect(throws: TeamObstacle.unreached) { try await sync.ask(world.id) }
    let kept = try #require(try phone.request)
    // The server cannot find it for now, and then says that it has it, and then nothing any more.
    let path = "requests/\(kept.id)"
    world.change { state in
      state.once[path] = .refusal(404, "not_found")
      state.next["requests"] = { $0.once[path] = .nothing }
    }
    await sync.checkRequest(in: world.id)
    #expect(try phone.request?.id == kept.id)
    await sync.checkRequest(in: world.id)
    #expect(await sync.scanCode(in: world.id) != nil)
    #expect(world.now.requests.map(\.id) == [kept.id])
  }

  @Test func checkingARequestWaitsForTheTeamRecordDuringRestore() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let (sync, request) = try await setting.asked()
    let chain = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change { $0.once[chain] = .refusal(409, "restore_replay_mode") }
    #expect(try await phone.look(sync).isRestoring)
    world.change { $0.asked = [] }
    await sync.checkRequest(in: world.id)
    #expect(world.now.asked.isEmpty)
    #expect(try phone.request?.id == request)
    let back = try await phone.look(sync)
    #expect(!back.isRestoring)
  }

  @Test func theServerSaysWhyItTakesNoRequest() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let sync = await setting.opened()
    func ask(_ obstacle: TeamObstacle) async throws {
      await #expect(throws: obstacle) { try await sync.ask(world.id) }
      #expect(try phone.request == nil)
      #expect(await sync.team?.joining == nil)
    }
    world.change { $0.once["requests"] = .refusal(429, "quota_exceeded") }
    try await ask(.tooManyDevices)
    world.change { $0.isRestoring = true }
    try await ask(.restoring)
    world.change { $0.isRestoring = false }
    for _ in 0..<5 { world.ask(TeamSuite.generateDevice(), of: tang) }
    try await ask(.tooManyWaiting)
    world.pass(60)
    for _ in 0..<5 { world.ask(TeamSuite.generateDevice(), of: tang) }
    world.change { state in for index in state.requests.indices { state.requests[index].status = "withdrawn" } }
    try await ask(.tooOften)
    // An older server takes no names.
    world.pass(60)
    world.change { ($0.requests, $0.isOld) = ([], true) }
    try await sync.ask(world.id, model: "iPhone 17 Pro")
    #expect(world.now.requests.count == 1 && world.now.requests[0].model == nil)
  }

  /// A phone that is not in the team sees which ones take up the room, and makes some.
  @Test func devicesThatWaitCanBeTakenBack() async throws {
    let setting = try Setting()
    let (world, tang) = (setting.world, setting.tang)
    let sync = await setting.opened()
    let ids = (0..<5).map { _ in world.ask(TeamSuite.generateDevice(), of: tang) }
    world.ask(TeamSuite.generateDevice(), of: world.somebody("何佳"))
    await #expect(throws: TeamObstacle.tooManyWaiting) { try await sync.ask(world.id) }
    // An owner's phone would be told of everybody's.
    world.change { $0.listsAll = true }
    let waiting = try await sync.ownRequests(in: world.id)
    #expect(waiting.map(\.id) == ids && waiting.allSatisfy { $0.isMine && $0.model == "iPhone 15" })
    world.change { $0.lost = [ids[1]] }
    await #expect(throws: TeamObstacle.unreached) { try await sync.withdraw(waiting[1], in: world.id) }
    try await sync.withdraw(waiting[1], in: world.id)
    #expect(try await sync.ownRequests(in: world.id).count == 4)
    // Somebody let one of them in meanwhile.
    world.approve(ids[0], by: tang.device, method: 2)
    try await sync.withdraw(waiting[0], in: world.id)
    #expect(world.now.requests[0].status == "approved")
    await #expect(throws: TeamObstacle.tooOften) { try await sync.ask(world.id) }
    world.pass(60)
    try await sync.ask(world.id)
    #expect(await sync.step == .waiting)
  }

  @Test func whoLetsThisPhoneInIsToldByTheRecord() async throws {
    let setting = try Setting()
    let (world, tang) = (setting.world, setting.tang)
    let sync = await setting.opened()
    #expect(await sync.team?.wayIn == .ownComputer)
    let tablet = TeamSuite.generateDevice()
    world.add(tablet, of: tang)
    await sync.refresh(open: world.id)
    #expect(await sync.team?.wayIn == .ownPhone)
    world.disown(tablet)
    await sync.refresh(open: world.id)
    #expect(await sync.team?.wayIn == .ownComputer)
    world.disown(tang.device)
    await sync.refresh(open: world.id)
    #expect(await sync.team?.wayIn == .others)
    // Nobody lets the owner in.
    let owners = try TestPhone(world, world.owner, isApproved: false).start()
    await owners.refresh(open: world.id)
    #expect(await owners.team?.wayIn == .ownComputer)
    world.disown(world.owner.device)
    await owners.refresh(open: world.id)
    #expect(await owners.team?.wayIn == .recoveryCode)
  }

  @Test func aBusyServerDoesNotEraseThePreviousDecline() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, _) = try await setting.asked()
    world.change { state in
      (state.requests[0].status, state.requests[0].declinedBy) = ("declined", tang.id)
    }
    await sync.checkRequest(in: world.id)
    world.change { $0.once["requests"] = .limited(60) }
    await #expect(throws: TeamObstacle.tooOften) { try await sync.ask(world.id) }
    world.change { $0.asked = [] }
    world.pass(59)
    await #expect(throws: TeamObstacle.tooOften) { try await sync.ask(world.id) }
    #expect(!world.now.asked.contains("POST /\(world.id)/devices/requests"))
    #expect(try phone.request == nil)
    #expect(await sync.step == .over(.declined(by: tang.id)))
    world.pass(1)
    let next = phone.start()
    #expect(await next.step == .over(.declined(by: tang.id)))
    try await next.ask(world.id)
    let retry = try #require(await next.team?.joining?.request)
    #expect(retry.followsDecline && !retry.isScannable)
  }

  @Test func oneThatIsOverMakesRoomForAnother() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, first) = try await setting.asked()
    world.pass(48 * 3600)
    let team = try await phone.look(sync)
    #expect(team.joining == TeamJoining(step: .over(.expired)))
    #expect(try phone.request == nil)
    try await sync.ask(world.id)
    // An expired request alone still permits a scan.
    #expect(await sync.scanCode(in: world.id) != nil)
    let second = try #require(world.now.requests.last)
    #expect(second.id != first && second.keys != world.request(first).keys)
    world.change { state in
      (state.requests[1].status, state.requests[1].declinedBy) = ("declined", tang.id)
    }
    await sync.checkRequest(in: world.id)
    #expect(await sync.step == .over(.declined(by: tang.id)))
    // It says so until somebody has read it.
    let next = phone.start()
    #expect(await next.step == .over(.declined(by: tang.id)))
    #expect(try await phone.look(next).joining?.step == .over(.declined(by: tang.id)))
    try await next.ask(world.id)
    #expect(await next.step == .waiting)
    #expect(await next.scanCode(in: world.id) == nil)
    #expect(try phone.request?.scan == nil)
    let restarted = phone.start()
    let retry = try #require(await restarted.team?.joining?.request)
    #expect(!retry.isScannable && retry.followsDecline)
    #expect(await restarted.scanCode(in: world.id) == nil)
    world.check(retry.id, by: tang)
    await restarted.checkRequest(in: world.id)
    try await restarted.reveal(to: Setting.id(of: tang.device), in: world.id)
    let digits = try #require(try world.digits(retry.id, on: tang.device))
    #expect(await restarted.comparison?.groups == digits)
    try await restarted.answer(true, to: retry.id, in: world.id)
    world.approve(retry.id, by: tang.device, method: 2)
    await restarted.checkRequest(in: world.id)
    #expect(await restarted.team?.phone == .approved)
    #expect(setting.alarms.isEmpty)
  }

  @Test(arguments: [TeamWorld.Answer.nothing, .page(403), .page(404), .page(503), .refusal(429, "rate_limited")])
  func aRequestWaitsWhileNothingAnswers(answer: TeamWorld.Answer) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let (sync, request) = try await setting.asked()
    world.change { $0.instead["requests/\(request)"] = answer }
    #expect(try await phone.look(sync).joining?.step == .waiting)
    await #expect(throws: TeamObstacle.self) { try await sync.withdraw(world.id) }
    #expect(try phone.request?.id == request)
    if case .json(429, _) = answer { world.pass(60) }
    world.change { $0.instead = [:] }
    #expect(try await phone.look(sync).joining?.request?.id == request)
    #expect(world.now.requests.count == 1 && world.request(request).status == "pending")
  }

  @Test func anApprovalWhileItLooksIsNotMissed() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang)
    // Right after the record was read, and before the request is.
    let end = "chain/from/\(world.chain().commits.count)"
    world.change { $0.next[end] = { $0.approve(request, by: tang.device, method: 1) } }
    #expect(try await phone.look(sync).phone == .approved)
  }

  @Test(arguments: [TeamWorld.Answer.refusal(403, "forbidden"), .refusal(404, "not_found")])
  func anApprovalWaitsForTheRecordAcrossRestarts(answer: TeamWorld.Answer) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    let keys = try #require(try phone.request).device
    try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang)
    // Every read in this pass still returns the complete record from before the approval.
    world.change { $0.requests[0].status = "approved" }
    let waiting = try await phone.look(sync)
    #expect(waiting.phone == .unapproved && waiting.joining?.request?.id == request)
    #expect(try phone.request?.device == keys)

    let next = phone.start()
    world.change { $0.instead["requests/\(request)"] = answer }
    #expect(try await phone.look(next).joining?.request?.id == request)
    await #expect(throws: TeamObstacle.unreached) { try await next.withdraw(world.id) }
    #expect(try phone.request?.device == keys)
    // The record has caught up, but the answer to the scan is still missing.
    world.approve(request, by: tang.device, method: 1)
    #expect(try await phone.look(next).joining?.request?.id == request)
    #expect(try phone.request?.device == keys)
    #expect(!setting.askedForKeys)

    world.change { $0.instead = [:] }
    #expect(try await phone.look(next).phone == .approved)
    let device: TeamVault.Device? = try phone.vault.read(.device, of: phone.place)
    #expect(device == keys && world.now.requests.count == 1)
    #expect(try phone.request == nil)
  }

  @Test func anApprovalSeenOnlyByThePollIsKept() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let (sync, request) = try await setting.asked()
    let path = "requests/\(request)"
    world.change { state in
      state.requests[0].status = "approved"
      state.next[path] = { $0.instead[path] = .refusal(404, "not_found") }
    }
    await sync.checkRequest(in: world.id)
    #expect(try await phone.look(phone.start()).joining?.request?.id == request)
    #expect(try phone.request?.id == request)
  }

  @Test func anApprovalIsSavedWhenTheKeychainIsWritableAgain() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let (sync, request) = try await setting.asked()
    world.change { $0.requests[0].status = "approved" }
    phone.box.refused = ".request"
    await sync.checkRequest(in: world.id)
    phone.box.refused = nil
    world.change { $0.instead["requests/\(request)"] = .refusal(404, "not_found") }
    #expect(try await phone.look(sync).joining?.request?.id == request)
    #expect(try await phone.look(phone.start()).joining?.request?.id == request)
  }

  @Test func anUnknownStatusDoesNotExpireARequest() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let (sync, request) = try await setting.asked()
    let kept = try #require(try phone.request)
    world.change { $0.requests[0].status = "processing" }
    #expect(try await phone.look(sync).joining?.request?.id == request)
    #expect(try phone.request == kept)
    world.change { $0.requests[0].status = "expired" }
    #expect(try await phone.look(phone.start()).joining?.step == .over(.expired))
    #expect(try phone.request == nil)
  }

  @Test func aRequestCanBeTakenBack() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    try await sync.withdraw(world.id)
    #expect(world.request(request).status == "withdrawn")
    #expect(await sync.team?.joining == nil)
    #expect(try phone.request == nil)
    // Somebody was faster.
    try await sync.ask(world.id)
    let last = try #require(world.now.requests.last)
    try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang)
    world.approve(last.id, by: tang.device, method: 1)
    try await sync.withdraw(world.id)
    #expect(await sync.team?.phone == .approved)
  }

  @Test func aRequestEndsWithTheMembership() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, _) = try await setting.asked()
    world.remove(tang)
    let team = try await phone.look(sync)
    #expect(team.ending?.why == .removed && team.joining == nil)
    #expect(try phone.request == nil)
    await #expect(throws: TeamObstacle.gone) { try await sync.ask(world.id) }
  }

  @Test func aPausedTeamIsNotAskedAnything() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = phone.start()
    let right = world.now.chains
    world.change { $0.chains[nil]!.commits[1].signature = $0.chains[nil]!.commits[0].signature }
    #expect(try await phone.look(sync).pause?.reason == "invalid_signature")
    await #expect(throws: TeamObstacle.paused) { try await sync.ask(world.id) }
    #expect(world.now.requests.isEmpty)
    #expect(await sync.team?.pause != nil)
    world.change { $0.chains = right }
    #expect(await sync.check(again: world.id) == .passed)
    try await sync.ask(world.id)
    #expect(world.now.requests.count == 1)
  }

  // MARK: - By scan

  @Test func thePhoneThatScannedItLetsItIn() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang)
    // The answer is nobody to compare digits with, and no check that can run out.
    #expect(try await phone.look(sync).joining?.step == .waiting)
    world.pass(700)
    #expect(try await phone.look(sync).joining?.step == .waiting)
    world.approve(request, by: tang.device, method: 1)
    let team = try await phone.look(sync)
    #expect(team.phone == .approved && team.joining == nil && team.projects.map(\.name) == ["结算服务"])
    #expect(try phone.request == nil)
    let own: TeamVault.Device = try #require(try phone.vault.read(.device, of: phone.place))
    #expect(own.publicKeys == world.request(request).keys)
    #expect(world.request(request).revealed == nil && setting.alarms.isEmpty)
    #expect(await phone.start().team?.phone == .approved)
  }

  /// The server can write an approval, and cannot answer the code.
  @Test(arguments: [nil, Data(repeating: 1, count: 16)])
  func anApprovalWithoutTheRightAnswerIsTurnedDown(answer: Data?) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    if let answer { world.check(request, by: tang, nonce: answer) }
    world.approve(request, by: tang.device, method: 1)
    let team = try await phone.look(sync)
    #expect(team.phone == .unapproved && team.joining?.step == .over(.unproven))
    #expect(try phone.request == nil)
    #expect(setting.alarms == ["invalid_signature"] && !setting.askedForKeys)
    // From here on only digits will do.
    let next = phone.start()
    try await next.ask(world.id)
    #expect(await next.team?.joining?.request?.isScannable == false)
    #expect(await next.scanCode(in: world.id) == nil)
    #expect(await next.team?.takesDigits == true)
    let last = try #require(world.now.requests.last)
    world.approve(last.id, by: tang.device, method: 1)
    #expect(try await phone.look(next).joining?.step == .over(.unproven))
  }

  /// Digits that nobody compared let nobody in.
  @Test(arguments: [2, 4]) func anApprovalOfDigitsNobodySawIsTurnedDown(method: UInt64) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    if method == 4 { world.revoke(tang.device) }
    let (sync, request) = try await setting.asked()
    world.approve(request, by: method == 4 ? world.owner.device : tang.device, method: method)
    #expect(try await phone.look(sync).joining?.step == .over(.unproven))
    #expect(try phone.request == nil)
    #expect(setting.alarms == ["invalid_signature"] && !setting.askedForKeys)
  }

  @Test(arguments: [true, false]) func aDeviceThatIsGoneSinceIsLookedAtAsWell(hasAnswered: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let old = TeamSuite.generateDevice()
    world.add(old, of: tang)
    let (sync, request) = try await setting.asked()
    if hasAnswered { try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang, on: old) }
    world.approve(request, by: old, method: 1)
    world.revoke(old)
    let team = try await phone.look(sync)
    #expect(team.phone == (hasAnswered ? .approved : .unapproved))
    #expect(team.joining?.step == (hasAnswered ? nil : .over(.unproven)))
    #expect(setting.alarms == (hasAnswered ? [] : ["invalid_signature"]))
  }

  @Test func anApprovalStandsUntilItIsKnownWhoScannedIt() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang)
    world.approve(request, by: tang.device, method: 1)
    let answers: [TeamWorld.Answer] = [
      .nothing, .page(403), .page(404), .page(503), .refusal(429, "rate_limited"), .refusal(500, "internal"),
    ]
    for answer in answers {
      world.change { $0.instead["requests/\(request)"] = answer }
      let team = try await phone.look(sync)
      #expect(team.phone == .unapproved && team.joining?.step == .waiting && team.joining?.request?.id == request)
      // Its keys are nowhere else, so another one does not take its place.
      await #expect(throws: TeamObstacle.unreached) { try await sync.ask(world.id) }
      #expect(try phone.request?.id == request)
      if case .json(429, _) = answer { world.pass(60) }
    }
    #expect(world.now.requests.count == 1 && setting.alarms.isEmpty)
    world.change { $0.instead = [:] }
    #expect(try await phone.look(sync).phone == .approved)
  }

  @Test func aRequestTheServerHasNoMoreIsOver() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    try world.scan(try #require(await sync.scanCode(in: world.id)), by: tang)
    world.approve(request, by: tang.device, method: 1)
    world.change { $0.requests = [] }
    #expect(try await phone.look(sync).joining?.step == .over(.expired))
    #expect(setting.alarms.isEmpty)
    try await sync.ask(world.id)
    #expect(await sync.scanCode(in: world.id) != nil)
  }

  // MARK: - By digits

  @Test func twoDevicesShowTheSameDigits() async throws {
    let setting = try Setting()
    let (world, tang) = (setting.world, setting.tang)
    let (sync, request) = try await setting.asked()
    world.check(request, by: tang)
    await sync.checkRequest(in: world.id)
    guard case .offered(let checkers)? = await sync.step else { throw Unexpected() }
    let checker = try #require(checkers.first)
    #expect(checkers.count == 1 && checker.isMine && checker.kind == .computer && checker.account == tang.id)
    #expect(checker.fingerprint == TeamIdentity.fingerprint(tang.device.keys))
    // Nobody gets this phone's part before a device was picked.
    #expect(world.request(request).revealed == nil)
    try await sync.reveal(to: checker.id, in: world.id)
    let digits = try #require(try world.digits(request, on: tang.device))
    #expect(digits.count == 3 && digits.allSatisfy { $0.count == 5 })
    #expect(await sync.comparison == Comparison(checker: checker, groups: digits, isConfirmed: false))
    try await sync.answer(true, to: request, in: world.id)
    #expect(await sync.comparison == Comparison(checker: checker, groups: digits, isConfirmed: true))
    #expect(await sync.team?.phone == .unapproved)
    world.approve(request, by: tang.device, method: 2)
    await sync.checkRequest(in: world.id)
    #expect(await sync.team?.phone == .approved)
    #expect(await sync.team?.projects.map(\.name) == ["结算服务"])
    #expect(setting.alarms.isEmpty)
  }

  /// The last of the five things to try again on a phone.
  @Test(arguments: [true, false]) func anApprovalWaitsForTheUsersWord(isSame: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.comparing()
    let digits = try #require(await sync.comparison)
    world.approve(request, by: tang.device, method: 2)
    let team = try await phone.look(sync)
    #expect(await sync.comparison == digits)
    #expect(team.phone == .unapproved && team.projects.allSatisfy { $0.name == nil })
    // Neither time nor another request nor a new start gets past it.
    world.pass(3600)
    try await sync.ask(world.id)
    let next = phone.start()
    #expect(await next.comparison == digits)
    _ = try await phone.look(next)
    #expect(await next.comparison == digits)
    #expect(world.now.requests.count == 1 && !setting.askedForKeys)

    try await next.answer(isSame, to: request, in: world.id)
    if isSame {
      #expect(await next.team?.phone == .approved)
      #expect(await next.team?.projects.map(\.name) == ["结算服务"])
      return #expect(setting.alarms.isEmpty)
    }
    #expect(await next.team?.phone == .unapproved)
    #expect(await next.step == .over(.mismatch))
    #expect(try phone.request == nil)
    #expect(setting.alarms == ["invalid_signature"])
    // The approval that is there already does nothing any more.
    #expect(try await phone.look(phone.start()).joining?.step == .over(.mismatch))
    try await next.ask(world.id)
    #expect(await next.step == .waiting)
    #expect(await next.scanCode(in: world.id) == nil)
    #expect(!setting.askedForKeys)
  }

  @Test func whatTheUserSaysHoldsWithoutTheServer() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, first) = try await setting.comparing()
    world.change { $0.isAway = true }
    try await sync.answer(false, to: first, in: world.id)
    #expect(await sync.step == .over(.mismatch))
    #expect(try phone.request == nil)
    #expect(await phone.start().step == .over(.mismatch))
    world.change { $0.isAway = false }
    let next = phone.start()
    _ = try await phone.look(next)
    #expect(world.request(first).status == "withdrawn" && setting.alarms == ["invalid_signature"])

    try await next.ask(world.id)
    let second = try #require(world.now.requests.last).id
    world.check(second, by: tang)
    await next.checkRequest(in: world.id)
    try await next.reveal(to: Setting.id(of: tang.device), in: world.id)
    world.change { $0.isAway = true }
    try await next.answer(true, to: second, in: world.id)
    #expect(await next.comparison?.isConfirmed == true)
    #expect(await phone.start().comparison?.isConfirmed == true)
    // The user may still change their mind.
    try await next.answer(false, to: second, in: world.id)
    #expect(await next.step == .over(.mismatch))
    await #expect(throws: TeamObstacle.gone) { try await next.answer(true, to: second, in: world.id) }
  }

  /// The third of the five things to try again on a phone.
  @Test(arguments: [true, false]) func digitsShowOnceTheNetworkIsBack(isLostOnTheWayBack: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    world.check(request, by: tang)
    await sync.checkRequest(in: world.id)
    world.change { state in
      if isLostOnTheWayBack { state.lost = ["reveal"] } else { state.isAway = true }
    }
    try await sync.reveal(to: Setting.id(of: tang.device), in: world.id)
    guard case .revealing? = await sync.step else { throw Unexpected() }
    let next = phone.start()
    guard case .revealing? = await next.step else { throw Unexpected() }
    world.change { $0.isAway = false }
    await next.checkRequest(in: world.id)
    #expect(await next.comparison?.groups == (try world.digits(request, on: tang.device)))
    #expect(world.now.requests.count == 1)
  }

  /// Whoever approved it had the digits, so the user gets to see them as well.
  @Test func digitsShowForAnApprovalThatWasFaster() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    world.check(request, by: tang)
    await sync.checkRequest(in: world.id)
    world.change { $0.lost = ["reveal"] }
    try await sync.reveal(to: Setting.id(of: tang.device), in: world.id)
    world.approve(request, by: tang.device, method: 2)
    _ = try await phone.look(sync)
    #expect(await sync.comparison?.groups == (try world.digits(request, on: tang.device)))
    #expect(await sync.team?.phone == .unapproved)
  }

  @Test(arguments: [true, false]) func onlyTheDeviceThatWasPickedCounts(isConfirmed: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let other = TeamSuite.generateDevice()
    world.add(other, of: tang, kind: 1)
    let (sync, request) = try await setting.asked()
    world.check(request, by: tang)
    world.check(request, by: tang, on: other)
    await sync.checkRequest(in: world.id)
    guard case .offered(let checkers)? = await sync.step else { throw Unexpected() }
    #expect(checkers.map(\.id) == [tang.device, other].map(Setting.id))
    try await sync.reveal(to: checkers[0].id, in: world.id)
    await #expect(throws: TeamObstacle.gone) { try await sync.reveal(to: checkers[1].id, in: world.id) }
    if isConfirmed { try await sync.answer(true, to: request, in: world.id) }
    world.approve(request, by: other, method: 2)
    #expect(try await phone.look(sync).joining?.step == .over(.unproven))
    #expect(try phone.request == nil)
    #expect(setting.alarms == ["invalid_signature"] && !setting.askedForKeys)
  }

  @Test func aDeviceKeepsItsPartOfTheDigits() async throws {
    let setting = try Setting()
    let world = setting.world
    let (sync, _) = try await setting.comparing()
    world.change { $0.requests[0].checks[0].nonce = Data(repeating: 9, count: 16) }
    await sync.checkRequest(in: world.id)
    #expect(await sync.step == .over(.unproven))
  }

  @Test func onlyTheServerSaysThatTimeIsUp() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.comparing()
    let digits = await sync.comparison
    // The clock here is an hour fast.
    world.change { $0.drift = 3600 }
    await sync.checkRequest(in: world.id)
    #expect(await sync.comparison == digits)
    world.pass(600)
    await sync.checkRequest(in: world.id)
    #expect(await sync.step == .over(.timedOut))
    // It was approved in time after all, so only the user's word is missing.
    world.approve(request, by: tang.device, method: 2)
    _ = try await phone.look(sync)
    #expect(await sync.comparison == digits)
    try await sync.answer(true, to: request, in: world.id)
    #expect(await sync.team?.phone == .approved)
  }

  @Test func afterACheckThatRanOutItAsksAnew() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let (sync, first) = try await setting.comparing()
    world.pass(601)
    #expect(try await phone.look(sync).joining?.step == .over(.timedOut))
    #expect(setting.alarms.isEmpty)
    try await sync.ask(world.id)
    #expect(world.now.requests.map(\.status) == ["withdrawn", "pending"])
    #expect(try phone.request?.id == world.now.requests[1].id && first == world.now.requests[0].id)
    // That was no mismatch, so another phone may scan it.
    #expect(await sync.step == .waiting)
    #expect(await sync.scanCode(in: world.id) != nil)
  }

  @Test func onlyDevicesThatMayLetItInAreOffered() async throws {
    let setting = try Setting()
    let (world, tang) = (setting.world, setting.tang)
    let he = world.join("何佳")
    let (sync, request) = try await setting.asked()
    // Tang Tang has a device that can do it, so nobody else does, and least of all one that is not in the team.
    world.check(request, by: he)
    world.check(request, by: world.owner)
    world.check(request, by: tang, on: TeamSuite.generateDevice())
    await sync.checkRequest(in: world.id)
    #expect(await sync.step == .waiting)
    let reads = { world.now.asked.filter { $0.contains("/chain/") }.count }
    let before = reads()
    await sync.checkRequest(in: world.id)
    #expect(reads() == before)
    // One that came to the team after the last look at it.
    let late = TeamSuite.generateDevice()
    world.add(late, of: tang, kind: 1)
    world.check(request, by: tang, on: late)
    await sync.checkRequest(in: world.id)
    guard case .offered(let checkers)? = await sync.step else { throw Unexpected() }
    #expect(checkers.map(\.id) == [Setting.id(of: late)])
    // For one that the record has, it is not read again.
    let after = reads()
    world.check(request, by: tang)
    await sync.checkRequest(in: world.id)
    guard case .offered(let both)? = await sync.step else { throw Unexpected() }
    #expect(Set(both.map(\.id)) == [Setting.id(of: late), Setting.id(of: tang.device)] && reads() == after)
  }

  /// Nobody else could let this phone in while the user had a device in the team.
  @Test func whoMayLetItInByNowIsOfferedAtOnce() async throws {
    let setting = try Setting()
    let (world, tang) = (setting.world, setting.tang)
    let (sync, request) = try await setting.asked()
    world.revoke(tang.device)
    world.check(request, by: world.owner)
    await sync.checkRequest(in: world.id)
    guard case .offered(let checkers)? = await sync.step else { throw Unexpected() }
    #expect(checkers.map(\.id) == [Setting.id(of: world.owner.device)])
  }

  /// The server shows the phone a team that it made up, and the user compares with a computer that has the real one.
  @Test func aTeamThatTheServerMadeUpIsNotJoined() async throws {
    let (made, real) = (try Setting(), try Setting())
    #expect(made.world.id == real.world.id && made.tang.id == real.tang.id)
    let (sync, request) = try await made.asked()
    // It passes the request on, and what the phone says to it.
    real.world.change { [asked = made.world.request(request)] in $0.requests.append(asked) }
    real.world.check(request, by: real.tang)
    made.world.check(request, by: made.tang)
    await sync.checkRequest(in: made.world.id)
    try await sync.reveal(to: Setting.id(of: made.tang.device), in: made.world.id)
    real.world.change { [revealed = made.world.request(request).revealed] in $0.requests[0].revealed = revealed }
    let there = try #require(try real.world.digits(request, on: real.tang.device))
    #expect(await sync.comparison?.groups != there)
    made.world.approve(request, by: made.tang.device, method: 2)
    #expect(try await made.phone.look(sync).phone == .unapproved)
    try await sync.answer(false, to: request, in: made.world.id)
    #expect(await sync.step == .over(.mismatch))
    #expect(await sync.team?.phone == .unapproved)
    #expect(!made.askedForKeys)
  }

  // MARK: - Looking at the team first

  /// Tang Tang lost all devices, so Lin Xiao lets the phone in, and nothing but the digits says what team this is.
  @Test(arguments: [true, false]) func somebodyElsesApprovalIsLookedAtFirst(isRight: Bool) async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    world.revoke(tang.device)
    let (sync, request) = try await setting.comparing(with: world.owner)
    #expect(await sync.comparison?.checker.isMine == false)
    try await sync.answer(true, to: request, in: world.id)
    world.approve(request, by: world.owner.device, method: 4)
    let facts = TeamFacts(
      owner: world.owner.id, approver: world.owner.id, recovery: TeamRecovery(isByCompany: false), wasPreviewed: false)
    #expect(try await phone.look(sync).joining?.step == .reviewing(facts, isConfirmed: false))
    let next = phone.start()
    #expect(await next.step == .reviewing(facts, isConfirmed: false))
    #expect(try await phone.look(next).phone == .unapproved && !setting.askedForKeys)
    try await next.confirm(isRight, request: request, in: world.id)
    #expect(setting.alarms.isEmpty)
    if isRight { return #expect(await next.team?.phone == .approved) }
    #expect(await next.team?.phone == .unapproved)
    #expect(await next.team?.joining == nil)
    #expect(!setting.askedForKeys)
    #expect(try phone.request == nil)
    try await next.ask(world.id)
    #expect(await next.scanCode(in: world.id) == nil)
    #expect(await next.step == .waiting)
  }

  @Test func anotherTeamThanTheOneLookedAtIsLookedAtAgain() async throws {
    let setting = try Setting(recovery: 2)
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let he = world.join("何佳")
    world.revoke(tang.device)
    let (sync, request) = try await setting.comparing(with: world.owner)
    try await sync.answer(true, to: request, in: world.id)
    world.approve(request, by: world.owner.device, method: 4)
    _ = try await phone.look(sync)
    world.change { $0.isAway = true }
    try await sync.confirm(true, request: request, in: world.id)
    guard case .reviewing(_, isConfirmed: true)? = await sync.step else { throw Unexpected() }
    world.change { $0.isAway = false }
    world.recover(for: he)
    guard case .reviewing(let facts, isConfirmed: false)? = try await phone.look(sync).joining?.step else {
      throw Unexpected()
    }
    #expect(facts.owner == he.id && facts.approver == world.owner.id && facts.recovery.isByCompany)
    #expect(facts.recovery.fingerprint != nil && !setting.askedForKeys)
  }

  @Test func anApprovalTakenBackIsOver() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.comparing()
    world.approve(request, by: tang.device, method: 2)
    _ = try await phone.look(sync)
    world.revoke(world.request(request).keys)
    #expect(try await phone.look(sync).joining?.step == .over(.expired))
    #expect(setting.alarms.isEmpty)
    try await sync.ask(world.id)
    #expect(world.now.requests.count == 2)
  }

  // MARK: - What is kept

  @Test func whatIsSecretStaysInTheKeychain() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.asked()
    let kept = try #require(try phone.request)
    let code = try #require(await sync.scanCode(in: world.id))
    let secrets = [kept.device.sign, kept.device.kem, kept.nonce, try #require(kept.scan)].map(\.bytes)
    #expect(try TeamIdentity.parseScanCode(code).secret == kept.scan)
    let sent = world.now.sent.flatMap(\.texts)
    #expect(!sent.isEmpty)
    world.check(request, by: tang)
    await sync.checkRequest(in: world.id)
    try await sync.reveal(to: Setting.id(of: tang.device), in: world.id)
    let state: JSONValue = try #require(
      try phone.files.read("state", of: phone.place, key: phone.vault.cacheKey(of: phone.place)))
    let shown = try #require(await sync.team?.joining)
    let digits = try #require(await sync.comparison?.groups)
    let own = try #require(await sync.digits)
    let printed = [
      "\(kept)", String(reflecting: kept), "\(shown)", String(reflecting: shown), "\(own)", String(reflecting: own),
    ]
    for secret in secrets {
      let text = secret.base64EncodedString()
      for place in [sent, state.texts, printed] {
        #expect(!place.contains { $0.contains(text) || Data(base64Encoded: $0)?.range(of: secret) != nil })
      }
    }
    #expect(!(state.texts + printed).contains { text in digits.contains { text.contains($0) } })
  }

  @Test func anAppThatWasStoppedInBetweenGoesOnFromThere() async throws {
    let setting = try Setting()
    let (world, phone, tang) = (setting.world, setting.phone, setting.tang)
    let (sync, request) = try await setting.comparing()
    let before = phone.box.items
    try await sync.answer(false, to: request, in: world.id)
    // It was noted, and the keys were still there.
    phone.box.items = before
    let next = phone.start()
    #expect(await next.step == .over(.mismatch))
    #expect(try phone.request == nil)

    try await next.ask(world.id)
    let second = try #require(world.now.requests.last).id
    world.check(second, by: tang)
    await next.checkRequest(in: world.id)
    try await next.reveal(to: Setting.id(of: tang.device), in: world.id)
    try await next.answer(true, to: second, in: world.id)
    let kept = phone.box.items
    world.approve(second, by: tang.device, method: 2)
    #expect(try await phone.look(next).phone == .approved)
    phone.box.items.merge(kept) { $1 }
    let last = phone.start()
    #expect(await last.team?.phone == .approved)
    #expect(await last.team?.joining == nil)
    #expect(try phone.request == nil)
  }

  @Test func aPhoneThatWasTakenOutIsLetInByDigits() async throws {
    let setting = try Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.revoke(phone.device)
    #expect(try await phone.look(sync).ending?.why == .revoked)
    // Until somebody has read it.
    await #expect(throws: TeamObstacle.gone) { try await sync.ask(world.id) }
    #expect(world.now.requests.isEmpty)
    await sync.startOver(world.id)
    try await sync.ask(world.id)
    #expect(await sync.step == .waiting)
    #expect(await sync.scanCode(in: world.id) == nil)
    #expect(await sync.team?.wasApproved == false)
    // Whoever takes the team off the list starts like a new phone.
    try await sync.withdraw(world.id)
    world.remove(tang)
    #expect(try await phone.look(sync).ending?.why == .removed)
    await sync.remove(world.id)
    #expect(phone.box.items.isEmpty)
  }
}

private struct Unexpected: Error {}

/// The digits as the page shows them.
private struct Comparison: Equatable {
  var checker: TeamChecker
  var groups: [String]
  var isConfirmed: Bool
}

extension TeamSync {
  fileprivate var comparison: Comparison? {
    guard case .comparing(let checker, let digits, let isConfirmed)? = step else { return nil }
    return Comparison(checker: checker, groups: digits.groups, isConfirmed: isConfirmed)
  }
  fileprivate var digits: TeamDigits? { if case .comparing(_, let digits, _)? = step { digits } else { nil } }
}

extension JSONValue {
  /// All texts in it, however deep.
  fileprivate var texts: [String] {
    switch self {
    case .string(let text): [text]
    case .array(let items): items.flatMap(\.texts)
    case .object(let fields): fields.flatMap { [$0.key] + $0.value.texts }
    default: []
    }
  }
}
