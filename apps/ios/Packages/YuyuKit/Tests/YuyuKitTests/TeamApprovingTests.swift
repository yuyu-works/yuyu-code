import CryptoKit
import Foundation
import Security
import Testing

@testable import YuyuKit

/// How this phone lets other devices into a team.
struct TeamApprovingTests {
  /// Lin Xiao owns the team and has a computer and this phone in it.
  private struct Setting {
    let world: TeamWorld
    let lin: TeamWorld.Person
    let phone: TestPhone
    let project: String

    init() throws {
      world = TeamWorld()
      project = world.project("结算服务")
      lin = world.owner
      phone = try TestPhone(world, lin)
    }

    /// The app with the team on the screen.
    func opened() async -> TeamSync {
      let sync = phone.start()
      await sync.refresh(open: world.id)
      return sync
    }

    /// Another new phone, with its request on the server.
    func newcomer(_ person: TeamWorld.Person? = nil) async throws -> Newcomer {
      let phone = try TestPhone(world, person ?? lin, isApproved: false)
      let sync = phone.start()
      await sync.refresh(open: world.id)
      try await sync.ask(world.id)
      return Newcomer(phone: phone, sync: sync, request: try #require(world.now.requests.last).id)
    }

    /// How far the record goes, which nothing but an approval changes here.
    var length: Int { world.chain().commits.count }
    var alarms: [String?] { world.now.alarms.map { $0["reasonCode"]?.stringValue } }
    func asked(_ end: String) -> Int { world.now.asked.count { $0.hasSuffix(end) } }
  }

  private struct Newcomer {
    let phone: TestPhone
    let sync: TeamSync
    let request: String

    var world: TeamWorld { phone.world }
    var code: String { get async throws { try #require(await sync.scanCode(in: world.id)) } }
    var device: String { TeamIDs.text(TeamSuite.deviceID(world.request(request).keys)) }

    /// Shows its digits to a device that is ready to compare them.
    func shows(to device: TeamGeneratedDevice) async throws -> [String] {
      await sync.checkRequest(in: world.id)
      try await sync.reveal(to: TeamIDs.text(TeamSuite.deviceID(device.keys)), in: world.id)
      guard case .comparing(_, let digits, _)? = await sync.step else { return [] }
      return digits.groups
    }
  }

  // MARK: - Reading a code

  @Test func aCodeLeadsToTheDeviceThatShowsIt() async throws {
    let setting = try Setting()
    let world = setting.world
    let (first, second) = (try await setting.newcomer(), try await setting.newcomer())
    let sync = await setting.opened()
    #expect(await sync.team?.waiting.map(\.id) == [first.request, second.request])
    #expect(TeamSync.isApprovalCode(try await second.code))
    guard case .device(let device, world.id, let code) = try await sync.read(code: try await second.code) else {
      return wrong("not its device")
    }
    #expect(device.id == second.request && device.isMine && "\(code)" == "code")
    #expect(device.fingerprint == TeamIdentity.fingerprint(world.request(second.request).keys))
    // Nobody is told before the user has seen which one it is.
    #expect(setting.asked("/sas") == 0 && setting.alarms.isEmpty)
    #expect(await sync.team?.pause == nil)
  }

  @Test func aCodeThatIsOverIsNoReasonToStop() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let code = try await newcomer.code
    // It asked again, and shows another code by now.
    try await newcomer.sync.withdraw(world.id)
    try await newcomer.sync.ask(world.id)
    guard case .expired(world.id) = try await sync.read(code: code) else { return wrong("not expired") }
    let last = try await newcomer.code
    world.pass(48 * 3600)
    guard case .expired(world.id) = try await sync.read(code: last) else { return wrong("not expired") }
    // The server keeps requests for a while only.
    world.change { $0.requests = [] }
    guard case .expired(world.id) = try await sync.read(code: last) else { return wrong("not expired") }
    #expect(await sync.team?.pause == nil)
    #expect(setting.alarms.isEmpty && setting.asked("/sas") == 0)
  }

  @Test func aCodeThatWasAnsweredSaysSo() async throws {
    let setting = try Setting()
    let (world, lin) = (setting.world, setting.lin)
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let code = try await newcomer.code
    try world.scan(code, by: lin)
    // Right after the record was read, and before the request is.
    world.change { state in
      state.next["requests/\(newcomer.request)"] = { _ in }
      state.next["/rekey"] = { $0.approve(newcomer.request, by: lin.device, method: 1) }
    }
    guard case .approved(world.id) = try await sync.read(code: code) else { return wrong("not approved") }
    guard case .approved(world.id) = try await sync.read(code: code) else { return wrong("not approved") }
  }

  @Test func onlyCodesOfOwnTeamsAreKnown() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let code = try await newcomer.code
    let elsewhere = TeamWorld("会员组", number: 3)
    let other = try TestPhone(elsewhere, elsewhere.owner, isApproved: false)
    let there = other.start()
    await there.refresh(open: elsewhere.id)
    try await there.ask(elsewhere.id)
    let foreign = try #require(await there.scanCode(in: elsewhere.id))
    // The same names on another server mean something else.
    let here = try TeamIdentity.parseScanCode(code)
    var applicant = here.enrollment.applicant
    applicant = TeamApplicant(
      instance: Data(repeating: 1, count: 16), team: applicant.team, account: applicant.account, keys: applicant.keys,
      kind: applicant.kind)
    let twin = try TeamIdentity.signEnrollment(
      TeamEnrollment(
        applicant: applicant, commitment: here.enrollment.commitment, request: here.enrollment.request),
      seed: newcomer.phone.request!.device.sign.bytes)
    let away = try TeamIdentity.scanCode(body: twin.body, secret: here.secret.bytes)
    for text in ["https://yuyu.shanque.example", String(code.dropLast()), foreign, away] {
      guard case .unknown = try await sync.read(code: text) else { return wrong("known: \(text)") }
    }
    #expect(!TeamSync.isApprovalCode("yuyu://pair/1") && TeamSync.isApprovalCode(String(code.dropLast())))
    // This phone itself is not in the team.
    let phone = try TestPhone(world, world.owner, isApproved: false)
    let outside = phone.start()
    await outside.refresh(open: world.id)
    guard case .unapproved(world.id) = try await outside.read(code: code) else { return wrong("not that") }
  }

  @Test func aCodeOfSomebodyElsesLeadsToDigits() async throws {
    let setting = try Setting()
    let world = setting.world
    let tang = world.welcome("唐棠")
    let newcomer = try await setting.newcomer(tang)
    let code = try await newcomer.code
    let sync = await setting.opened()
    guard case .someoneElses(let device?, world.id) = try await sync.read(code: code) else {
      return wrong("not that")
    }
    #expect(device.id == newcomer.request && !device.isMine)
    let scanned = TeamScannedCode(code: try TeamIdentity.parseScanCode(code))
    await #expect(throws: TeamObstacle.refused) {
      try await sync.approve(device, by: .code(scanned), in: world.id)
    }
    #expect(setting.asked("/sas") == 0 && setting.asked("/approve") == 0)
    // It is not up to everybody.
    let his = try TestPhone(world, world.join("何佳"))
    let other = his.start()
    await other.refresh(open: world.id)
    guard case .someoneElses(nil, world.id) = try await other.read(code: code) else { return wrong("not that") }
  }

  @Test func anotherRequestUnderTheSameNameStopsTheTeam() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let code = try await newcomer.code
    let sync = await setting.opened()
    let seen = try #require(await sync.team?.waiting.first)
    guard case .device(let device, _, let scanned) = try await sync.read(code: code) else {
      return wrong("not its device")
    }
    let other = TeamSuite.generateDevice()
    world.change { $0.replace(newcomer.request, keys: other.keys, seed: other.signSeed) }
    let length = setting.length
    guard case .differs(world.id) = try await sync.read(code: code) else { return wrong("not that") }
    #expect(await sync.team?.pause?.reason == "invalid_signature")
    #expect(setting.alarms == ["invalid_signature"])
    await #expect(throws: TeamObstacle.paused) {
      try await sync.approve(device, by: .code(scanned), in: world.id)
    }
    await #expect(throws: TeamObstacle.paused) { try await sync.startCheck(of: seen, in: world.id) }
    // One that changes after it was read is found out as well.
    let phone = try TestPhone(world, world.owner)
    let next = phone.start()
    await next.refresh(open: world.id)
    await #expect(throws: TeamObstacle.differs) { try await next.approve(device, by: .code(scanned), in: world.id) }
    #expect(setting.length == length + 1 && setting.asked("/sas") == 0 && setting.asked("/approve") == 0)
  }

  /// The list has the other one already when the user taps.
  @Test func theDeviceThatWasSeenIsTheOneThatIsMeant() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let seen = try #require(await sync.team?.waiting.first)
    let other = TeamSuite.generateDevice()
    world.change { $0.replace(newcomer.request, keys: other.keys, seed: other.signSeed) }
    #expect(try await setting.phone.look(sync).waiting.first?.id == seen.id)
    await #expect(throws: TeamObstacle.differs) { try await sync.startCheck(of: seen, in: world.id) }
    #expect(await sync.team?.pause?.reason == "invalid_signature")
    #expect(setting.alarms == ["invalid_signature"] && setting.asked("/sas") == 0)
  }

  /// The device is the same one, and what it asks with is not.
  @Test func aCodeGoesWithOneRequest() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let (device, code) = try await read(newcomer, sync)
    let own = try #require(try newcomer.phone.request?.device)
    world.change { $0.replace(newcomer.request, keys: own.publicKeys, seed: own.sign.bytes, isKept: false) }
    await #expect(throws: TeamObstacle.differs) { try await sync.approve(device, by: code, in: world.id) }
    #expect(await sync.team?.pause?.reason == "invalid_signature")
    #expect(setting.asked("/sas") == 0 && setting.asked("/approve") == 0)
  }

  @Test(arguments: [TeamWorld.Answer.nothing, .page(403), .page(404), .page(503)])
  func withoutTheServerNothingIsSaidOfACode(answer: TeamWorld.Answer) async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let code = try await newcomer.code
    let sync = await setting.opened()
    world.change { $0.instead["requests/\(newcomer.request)"] = answer }
    await #expect(throws: TeamObstacle.unreached) { try await sync.read(code: code) }
    world.change { $0.instead = [:] }
    world.change { $0.isAway = true }
    await #expect(throws: TeamObstacle.unreached) { try await sync.read(code: code) }
    world.change { $0.isAway = false }
    guard case .device = try await sync.read(code: code) else { return wrong("not its device") }
    #expect(await sync.team?.pause == nil)
  }

  // MARK: - By its code

  @Test func aDeviceIsLetInByItsCode() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let (length, epoch) = (setting.length, world.chain().states.last!.epoch)
    try await approve(newcomer, sync)
    let state = try #require(world.chain().states.last)
    #expect(setting.length == length + 1 && state.epoch == epoch)
    let commit = try TeamCommit.parse(try #require(TeamWire.bytes(world.chain().commits.last!.body)))
    #expect(commit.signer == TeamSuite.deviceID(setting.phone.device.keys))
    #expect(
      commit.ops == [
        .addDevice(
          account: setting.lin.account, keys: world.request(newcomer.request).keys, kind: 2, method: 1,
          request: TeamIDs.bytes(newcomer.request))
      ])
    // The answer to the code comes first, or the new phone could not tell who let it in.
    #expect(
      world.now.asked.filter { $0.hasPrefix("POST") }.map { $0.split(separator: "/").last }.suffix(2) == [
        "sas", "approve",
      ])
    let team = try #require(await sync.team)
    #expect(team.waiting.isEmpty && team.handled.first?.id == newcomer.request && team.handled.first?.by == nil)
    // It can start right away, and the keys of the projects come next.
    #expect(try await newcomer.phone.look(newcomer.sync).phone == .approved)
    #expect(try newcomer.phone.keys?.team == setting.phone.keys?.team)
    #expect(try newcomer.phone.keys?.projects.isEmpty == true)
    await sync.refresh(open: world.id)
    #expect(try await newcomer.phone.look(newcomer.sync).projects.map(\.name) == ["结算服务"])
    #expect(try newcomer.phone.keys == setting.phone.keys)
    #expect(setting.alarms.isEmpty)
  }

  @Test func keysAreHandedOverUntilAllAreThere() async throws {
    let setting = try Setting()
    let world = setting.world
    for name in ["何佳", "唐棠", "陈默"] { _ = world.join(name) }
    let other = world.project("对账")
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    try await approve(newcomer, sync)
    let body = try #require(world.now.sent.last { $0["backfillEnvelopes"] != nil })
    // The newest one is what it starts with.
    #expect(epochs(body["backfillEnvelopes"]) == [4, 3, 2, 1])
    func has(_ project: String) -> Bool {
      world.chain(project).envelopes[TeamIDs.bytes(newcomer.device)!]?.isEmpty == false
    }
    world.change { $0.instead["\(other)/envelopes"] = .page(503) }
    await sync.refresh(open: world.id)
    #expect(has(setting.project) && !has(other))
    // It is not forgotten when the app is closed.
    let next = setting.phone.start()
    world.change { $0.instead = [:] }
    await next.refresh()
    #expect(has(other))
    let sent = setting.asked("/envelopes")
    await next.refresh(open: world.id)
    #expect(setting.asked("/envelopes") == sent)
  }

  @Test func aDeviceThatIsOutAgainGetsNoMoreKeys() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    try await approve(newcomer, sync)
    world.revoke(world.request(newcomer.request).keys)
    await sync.refresh(open: world.id)
    #expect(setting.asked("/envelopes") == 0)
    #expect(world.chain(setting.project).envelopes[TeamIDs.bytes(newcomer.device)!] == nil)
  }

  /// It was never let in from here, and is somebody else's in the record.
  @Test func aDeviceThatOthersLetInGetsNoKeys() async throws {
    let setting = try Setting()
    let world = setting.world
    let he = world.join("何佳")
    world.project("对账", with: [he])
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    world.change { $0.instead["/approve"] = .refusal(409, "chain_conflict") }
    await #expect(throws: TeamObstacle.overtaken) { try await approve(newcomer, sync) }
    world.commit(
      [
        .addDevice(
          account: he.account, keys: world.request(newcomer.request).keys, kind: 2, method: 2,
          request: TeamIDs.bytes(TeamWorld.id(8000)))
      ], by: he.device)
    await sync.refresh(open: world.id)
    #expect(setting.asked("/envelopes") == 0)
  }

  /// Whoever changes phones lets the new one in with the old one and then takes that out. Nobody else hands its keys
  /// over.
  @Test func thisPhoneHandsItsKeysOverBeforeItGoes() async throws {
    let setting = try Setting()
    let world = setting.world
    let other = world.project("对账")
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    try await approve(newcomer, sync)
    let before = setting.length
    func has(_ project: String) -> Bool {
      world.chain(project).envelopes[TeamIDs.bytes(newcomer.device)!]?.isEmpty == false
    }
    #expect(!has(setting.project) && !has(other))
    world.change { $0.instead["\(other)/envelopes"] = .page(503) }
    await #expect(throws: TeamObstacle.unreached) { try await sync.revoke([setting.phone.id], in: world.id) }
    #expect(setting.length == before && has(setting.project) && !has(other))
    world.change { $0.instead = [:] }
    try await sync.revoke([setting.phone.id], in: world.id)
    #expect(setting.length == before + 1 && has(other))
    #expect(await sync.team?.ending?.why == .revoked)
  }

  /// A project that stopped here is no reason to lose its keys either, and one whose key never came is none to stay.
  @Test(arguments: [true, false]) func whatThisPhoneCannotHandOverIsWeighed(isHere: Bool) async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let other = world.project("对账", with: [world.join("何佳")])
    let newest = world.chain(other).states.last!.epoch
    #expect(newest == 2)
    // An older one that is here is no good without it.
    if !isHere { world.change { $0.chains[other]!.envelopes[TeamIDs.bytes(phone.id)!]![newest] = nil } }
    let sync = await setting.opened()
    #expect(await sync.team?.projects.map(\.key) == [.here, isHere ? .here : .awaited])
    let newcomer = try await setting.newcomer()
    try await approve(newcomer, sync)
    let before = setting.length
    guard isHere else {
      try await sync.revoke([phone.id], in: world.id)
      return #expect(setting.length == before + 1)
    }
    // What the server says of the project goes against what was checked of it.
    let good = world.chain(other).commits
    world.publish(.withdrawals, id: other, TeamWorld.list(), in: other)
    world.change { $0.chains[other]!.commits[good.count].signature = good[0].signature }
    await #expect(throws: TeamObstacle.paused) { try await sync.revoke([phone.id], in: world.id) }
    #expect(setting.length == before)
  }

  @Test(arguments: ["sas", "approve"]) func aLostAnswerMakesNoSecondCommit(path: String) async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let (device, code) = try await read(newcomer, sync)
    let length = setting.length
    world.change { $0.lost = [path] }
    await #expect(throws: TeamObstacle.unreached) { try await sync.approve(device, by: code, in: world.id) }
    #expect(setting.length == length + (path == "sas" ? 0 : 1))
    // The answer in the request stands also when its time is up.
    world.pass(700)
    try await sync.approve(device, by: code, in: world.id)
    #expect(setting.length == length + 1 && world.request(newcomer.request).checks.count == 1)
    #expect(await sync.team?.handled.first?.isApproved == true)
    // Its keys follow no matter how often it took.
    await sync.refresh(open: world.id)
    #expect(try await newcomer.phone.look(newcomer.sync).projects.map(\.name) == ["结算服务"])
  }

  @Test func aCodeIsNoGoodOnceDigitsAreCompared() async throws {
    let setting = try Setting()
    let (world, lin) = (setting.world, setting.lin)
    let sync = await setting.opened()
    let (first, second) = (try await setting.newcomer(), try await setting.newcomer())
    let length = setting.length
    let (own, code) = try await read(first, sync)
    try await sync.startCheck(of: own, in: world.id)
    await #expect(throws: TeamObstacle.checkStarted) { try await sync.approve(own, by: code, in: world.id) }
    // It shows its digits to the computer.
    world.check(second.request, by: lin)
    _ = try await second.shows(to: lin.device)
    let (other, answer) = try await read(second, sync)
    await #expect(throws: TeamObstacle.checkStarted) { try await sync.approve(other, by: answer, in: world.id) }
    #expect(setting.length == length && setting.asked("/approve") == 0)
    // Once this phone is done with a request, its code leads nowhere here.
    await sync.putAside(own.id, in: world.id)
    guard case .expired(world.id) = try await sync.read(code: try await first.code) else { return wrong("not over") }
  }

  // MARK: - What gets in the way

  @Test func somebodyElseWasFaster() async throws {
    let setting = try Setting()
    let (world, lin) = (setting.world, setting.lin)
    let he = world.join("何佳")
    world.commit([.memberRole(account: he.account, role: 1)])
    let sync = await setting.opened()
    let own = try await setting.newcomer()
    let (device, code) = try await read(own, sync)
    try world.scan(try await own.code, by: lin)
    world.approve(own.request, by: lin.device, method: 1)
    await #expect(throws: TeamObstacle.approvedAlready(by: nil)) {
      try await sync.approve(device, by: code, in: world.id)
    }
    let theirs = try await setting.newcomer(world.welcome("唐棠"))
    await sync.refresh(open: world.id)
    let seen = try #require(await sync.team?.waiting.first)
    world.approve(theirs.request, by: he.device, method: 4)
    await #expect(throws: TeamObstacle.approvedAlready(by: he.id)) {
      try await sync.startCheck(of: seen, in: world.id)
    }
    #expect(await sync.team?.waiting.isEmpty == true)
    #expect(await sync.team?.handled.count == 2)
    // The record is what tells who was let in, whatever the server lists.
    world.change { $0.requests[0].status = "pending" }
    #expect(try await setting.phone.look(sync).waiting.isEmpty)
  }

  @Test func aChangeAtTheSameTimeIsTriedAgain() async throws {
    let setting = try Setting()
    let (world, lin) = (setting.world, setting.lin)
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let (device, code) = try await read(newcomer, sync)
    let length = setting.length
    // Somebody else changes the team between the record that it goes by and its own commit.
    let change: @Sendable (inout TeamWorld.State) -> Void = { state in
      state.publish(.withdrawals, id: TeamIDs.text(state.team), TeamWorld.list(), in: nil, by: lin.device)
    }
    world.change { $0.next["/sas"] = change }
    try await sync.approve(device, by: code, in: world.id)
    #expect(setting.length == length + 2 && setting.asked("/approve") == 2)
    #expect(world.request(newcomer.request).status == "approved")
    // Twice in a row is for the user to know.
    let next = try await setting.newcomer()
    let (other, answer) = try await read(next, sync)
    world.change { $0.instead["/approve"] = .refusal(409, "chain_conflict") }
    await #expect(throws: TeamObstacle.overtaken) { try await sync.approve(other, by: answer, in: world.id) }
    #expect(setting.asked("/approve") == 4)
  }

  @Test func itGoesOnWhenTheNewKeysAreThere() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let (device, code) = try await read(newcomer, sync)
    // Something that only a newer version of the app knows to do.
    world.change { $0.wait(for: "something_new") }
    await #expect(throws: TeamObstacle.updating) { try await sync.approve(device, by: code, in: world.id) }
    #expect(await sync.team?.waiting.map(\.id) == [newcomer.request])
    world.change { $0.renewals = [] }
    try await sync.approve(device, by: code, in: world.id)
    #expect(world.request(newcomer.request).status == "approved")
  }

  @Test func comparingDigitsRespectsTheRestoreInterval() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    await sync.refresh(open: world.id)
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let chain = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change { $0.once[chain] = .refusal(409, "restore_replay_mode") }
    await sync.refresh(open: world.id)
    world.change { $0.asked = [] }
    await sync.readCheck(of: newcomer.request, in: world.id)
    #expect(world.now.asked.isEmpty)
    #expect(await sync.team?.isRestoring == true)
  }

  @Test func theServerSaysWhyItLetsNobodyIn() async throws {
    let setting = try Setting()
    let (world, lin) = (setting.world, setting.lin)
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    let (device, code) = try await read(newcomer, sync)
    func approve(_ obstacle: TeamObstacle) async {
      await #expect(throws: obstacle) { try await sync.approve(device, by: code, in: world.id) }
    }
    let length = setting.length
    let chain = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change { $0.once[chain] = .refusal(409, "restore_replay_mode") }
    await approve(.restoring)
    #expect(setting.asked("/approve") == 0)
    world.change { $0.isRestoring = true }
    await approve(.restoring)
    // A server that went back to a time before the team says the same, and is told of nothing that is signed.
    let asked = setting.asked("/sas") + setting.asked("/approve")
    world.change { $0.standing[lin.id] = nil }
    await approve(.restoring)
    #expect(setting.asked("/sas") + setting.asked("/approve") == asked)
    world.change { $0.standing[lin.id] = "active" }
    world.change { ($0.isRestoring, $0.once["/approve"]) = (false, .refusal(403, "commit_forbidden")) }
    await approve(.notAllowed)
    world.change { $0.once["/approve"] = .refusal(429, "quota_exceeded") }
    await approve(.tooManyDevices)
    world.change { $0.once["/approve"] = .refusal(400, "invalid_commit") }
    await approve(.refused)
    world.change { $0.isAway = true }
    await approve(.unreached)
    world.change { ($0.isAway, $0.access) = (false, .signedOut) }
    await approve(.signInNeeded)
    world.change { $0.access = nil }
    #expect(setting.length == length)
    try await newcomer.sync.withdraw(world.id)
    await approve(.gone)
    #expect(setting.length == length && setting.alarms.isEmpty)
  }

  // MARK: - By digits

  @Test func twoDevicesCompareDigits() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let newcomer = try await setting.newcomer()
    await sync.refresh(open: world.id)
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let until = Date(timeIntervalSince1970: TimeInterval(TeamWorld.start) + 600)
    #expect(await sync.check == .started(until: until))
    let groups = try await newcomer.shows(to: setting.phone.device)
    await sync.readCheck(of: newcomer.request, in: world.id)
    guard case .ready(let digits, until) = await sync.check else { return wrong("no digits") }
    #expect(groups.indices.map { digits.matches(groups[$0], at: $0) } == [true, true, true])
    #expect(!digits.matches(groups[0], at: 3) && !digits.matches("", at: 0) && !digits.matches(groups[1], at: 0))
    // It goes on where it was after the app was closed.
    let next = setting.phone.start()
    #expect(await next.check == .ready(digits, until: until))
    try await next.approve(device, by: .digits(groups), in: world.id)
    #expect(world.chain().states.last!.devices[TeamIDs.bytes(newcomer.device)!] != nil)
    #expect(await next.team?.waiting.isEmpty == true)
    // The new phone waits for its user's word.
    _ = try await newcomer.phone.look(newcomer.sync)
    #expect(await newcomer.sync.team?.phone == .unapproved)
    try await newcomer.sync.answer(true, to: newcomer.request, in: world.id)
    #expect(await newcomer.sync.team?.phone == .approved)
  }

  @Test func whatItSentIsKeptAndSentAgain() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    // Nothing is sent that is not kept.
    setting.phone.box.trouble = errSecInteractionNotAllowed
    await #expect(throws: TeamObstacle.cannotKeep) { try await sync.startCheck(of: device, in: world.id) }
    #expect(setting.asked("/sas") == 0 && world.request(newcomer.request).checks.isEmpty)
    setting.phone.box.trouble = nil
    world.change { $0.once["/sas"] = .nothing }
    await #expect(throws: TeamObstacle.unreached) { try await sync.startCheck(of: device, in: world.id) }
    #expect(await sync.check == .started(until: nil))
    let next = setting.phone.start()
    await next.load()
    world.change { $0.lost = ["/sas"] }
    await next.readCheck(of: newcomer.request, in: world.id)
    #expect(await next.team?.reach == .unreached)
    // By now the other device may have picked this one, and the server takes nothing more.
    let groups = try await newcomer.shows(to: setting.phone.device)
    await next.readCheck(of: newcomer.request, in: world.id)
    guard case .ready(let digits, _) = await next.check else { return wrong("no digits") }
    #expect(digits.matches(groups[2], at: 2))
    let sent = world.now.sent.compactMap { $0["approverDeviceId"] == nil ? nil : $0["nonce"]?.stringValue }
    #expect(sent.count == 3 && Set(sent).count == 1 && world.request(newcomer.request).checks.count == 1)
  }

  @Test func aPartThatIsNotTheirsStopsTheTeam() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let length = setting.length
    world.reveal(newcomer.request, Data(repeating: 9, count: 16))
    await sync.readCheck(of: newcomer.request, in: world.id)
    #expect(await sync.team?.pause?.reason == "invalid_signature")
    #expect(await sync.check == .started(until: Date(timeIntervalSince1970: TimeInterval(TeamWorld.start) + 600)))
    #expect(setting.alarms == ["invalid_signature"])
    await #expect(throws: TeamObstacle.paused) {
      try await sync.approve(device, by: .digits(["00000", "00000", "00000"]), in: world.id)
    }
    #expect(setting.length == length)
  }

  /// The promise is the same, so what was shown still goes with it.
  @Test(arguments: [true, false]) func theRequestStaysTheSameToTheEnd(isRead: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let groups = try await newcomer.shows(to: setting.phone.device)
    let length = setting.length
    let other = TeamSuite.generateDevice()
    let change: @Sendable (inout TeamWorld.State) -> Void = {
      $0.replace(newcomer.request, keys: other.keys, seed: other.signSeed)
    }
    if isRead {
      world.change(change)
      await sync.readCheck(of: newcomer.request, in: world.id)
      await #expect(throws: TeamObstacle.paused) {
        try await sync.approve(device, by: .digits(groups), in: world.id)
      }
    } else {
      // Right after the list of requests came, which has the one from before.
      world.change { $0.next["/devices/requests"] = change }
      await #expect(throws: TeamObstacle.differs) {
        try await sync.approve(device, by: .digits(groups), in: world.id)
      }
    }
    #expect(await sync.team?.pause?.reason == "invalid_signature")
    #expect(setting.alarms == ["invalid_signature"])
    #expect(setting.length == length && setting.asked("/approve") == 0)
  }

  @Test func whatTheServerSaidOnceStays() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    _ = try await newcomer.shows(to: setting.phone.device)
    await sync.readCheck(of: newcomer.request, in: world.id)
    let before = await sync.check
    guard case .ready = before else { return wrong("no digits") }
    world.change { $0.requests[0].revealed = Data(repeating: 9, count: 16) }
    await sync.readCheck(of: newcomer.request, in: world.id)
    #expect(await sync.check == before)
    #expect(await sync.team?.pause == nil)
    world.change { $0.requests[0].checks[0].nonce = Data(repeating: 9, count: 16) }
    await sync.readCheck(of: newcomer.request, in: world.id)
    #expect(await sync.team?.pause?.reason == "invalid_signature")
    #expect(setting.alarms == ["invalid_signature"])
  }

  @Test func otherDigitsLetNobodyIn() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    // Nobody has shown any yet.
    await #expect(throws: TeamObstacle.mismatch) {
      try await sync.approve(device, by: .digits(["00000", "00000", "00000"]), in: world.id)
    }
    let groups = try await newcomer.shows(to: setting.phone.device)
    let other = groups[0] == "00000" ? "00001" : "00000"
    for wrong in [[other, groups[1], groups[2]], [groups[0], groups[1], other], Array(groups.prefix(2)), []] {
      await #expect(throws: TeamObstacle.mismatch) {
        try await sync.approve(device, by: .digits(wrong), in: world.id)
      }
    }
    #expect(setting.asked("/approve") == 0)
    // Digits of a request count for no other.
    let second = try await setting.newcomer()
    await sync.refresh(open: world.id)
    let next = try #require(await sync.team?.waiting.last)
    #expect(next.id == second.request)
    await #expect(throws: TeamObstacle.checkOver) {
      try await sync.approve(next, by: .digits(groups), in: world.id)
    }
    #expect(setting.asked("/approve") == 0)
  }

  /// Its time is up, or the server has lost it.
  @Test(arguments: [true, false]) func aCheckIsOverOnce(isLate: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let groups = try await newcomer.shows(to: setting.phone.device)
    let check = world.request(newcomer.request).checks[0]
    world.change { state in
      if isLate { state.elapsed += 600 } else { state.requests[0].checks = [] }
    }
    await sync.readCheck(of: newcomer.request, in: world.id)
    #expect(await sync.check == .over)
    let length = setting.length
    await #expect(throws: TeamObstacle.checkOver) {
      try await sync.approve(device, by: .digits(groups), in: world.id)
    }
    // Also when the server has it again, and also after the app was closed.
    world.change { state in state.requests[0].checks = [check] }
    world.change { state in state.requests[0].checks[0].expiresAt += 1200 }
    let next = setting.phone.start()
    await #expect(throws: TeamObstacle.checkOver) { try await next.startCheck(of: device, in: world.id) }
    #expect(await next.check == .over && setting.length == length && setting.alarms.isEmpty)
    // The page was read, so it is for somebody else to see to.
    await next.putAside(newcomer.request, in: world.id)
    #expect(await next.team?.waiting.isEmpty == true)
    #expect(try await setting.phone.look(setting.phone.start()).waiting.isEmpty)
    // The next request of the same phone is another one.
    try await newcomer.sync.withdraw(world.id)
    try await newcomer.sync.ask(world.id)
    #expect(try await setting.phone.look(next).waiting.map(\.id) == [try #require(world.now.requests.last).id])
  }

  @Test func timeRunsOutByTheServersClock() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let groups = try await newcomer.shows(to: setting.phone.device)
    // This phone's clock is off by days.
    world.change { $0.drift = 72 * 3600 }
    await sync.refresh(open: world.id)
    try await sync.approve(device, by: .digits(groups), in: world.id)
    #expect(world.request(newcomer.request).status == "approved")
  }

  @Test func aDeviceComparesDigitsWithOneOther() async throws {
    let setting = try Setting()
    let (world, lin) = (setting.world, setting.lin)
    let he = world.join("何佳")
    world.commit([.memberRole(account: he.account, role: 1)])
    let (own, theirs) = (try await setting.newcomer(), try await setting.newcomer(world.welcome("唐棠")))
    world.check(own.request, by: lin)
    _ = try await own.shows(to: lin.device)
    world.check(theirs.request, by: he)
    _ = try await theirs.shows(to: he.device)
    let sync = await setting.opened()
    let waiting = try #require(await sync.team?.waiting)
    await #expect(throws: TeamObstacle.checkedElsewhere(by: nil)) {
      try await sync.startCheck(of: waiting[0], in: world.id)
    }
    await #expect(throws: TeamObstacle.checkedElsewhere(by: he.id)) {
      try await sync.startCheck(of: waiting[1], in: world.id)
    }
    #expect(await sync.team?.waiting.map(\.check) == [nil, nil])
  }

  @Test func aDeviceWhoseCodeWasAnsweredTakesNoDigits() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let (device, code) = try await read(newcomer, sync)
    world.change { $0.once["/approve"] = .nothing }
    await #expect(throws: TeamObstacle.unreached) { try await sync.approve(device, by: code, in: world.id) }
    await #expect(throws: TeamObstacle.answeredCode) { try await sync.startCheck(of: device, in: world.id) }
    #expect(await sync.check == nil)
    try await sync.approve(device, by: code, in: world.id)
    #expect(world.request(newcomer.request).status == "approved")
  }

  @Test func digitsAreNotWrittenDown() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    let groups = try await newcomer.shows(to: setting.phone.device)
    await sync.readCheck(of: newcomer.request, in: world.id)
    let team = try #require(await sync.team)
    guard case .ready(let digits, _)? = team.waiting.first?.check else { return wrong("no digits") }
    #expect(groups.count == 3 && groups.indices.allSatisfy { digits.matches(groups[$0], at: $0) })
    let written = String(decoding: try JSONEncoder().encode(team), as: UTF8.self)
    var dumped = ""
    dump(team, to: &dumped)
    let texts = [written, dumped, "\(team)", "\(digits)", String(reflecting: digits)]
    for group in groups { #expect(!texts.contains { $0.contains(group) }) }
  }

  // MARK: - Somebody new

  @Test func somebodyNewIsLetInByDigits() async throws {
    let setting = try Setting()
    let world = setting.world
    world.publish(.withdrawals, TeamWorld.list())
    let tang = world.welcome("唐棠")
    let newcomer = try await setting.newcomer(tang)
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    #expect(!device.isMine && !device.isReturning && device.invite == nil && device.project == nil)
    let epoch = world.chain().states.last!.epoch
    try await compare(newcomer, device, sync, setting.phone)
    let state = try #require(world.chain().states.last)
    #expect(state.epoch == epoch + 1 && state.members[tang.account]?.role == 2)
    #expect(await sync.team?.handled.first?.account == tang.id)
    // They get the new key and none from before, and what is published for the whole team was sealed for it.
    await sync.refresh(open: world.id)
    #expect(try setting.phone.keys?.team.keys.sorted() == [epoch, epoch + 1].filter { $0 > 0 })
    try await newcomer.sync.answer(true, to: newcomer.request, in: world.id)
    guard case .reviewing(let facts, _)? = await newcomer.sync.step else { return wrong("not reviewed") }
    #expect(facts.approver == setting.lin.id)
    try await newcomer.sync.confirm(true, request: newcomer.request, in: world.id)
    let team = try await newcomer.phone.look(newcomer.sync)
    #expect(team.phone == .approved && team.pause == nil && !team.lacksOlderContent)
    #expect(try newcomer.phone.keys?.team.keys.sorted() == [epoch + 1])
    // That is done once.
    let sent = setting.asked("/objects/wraps")
    #expect(sent == 1)
    await sync.refresh(open: world.id)
    #expect(setting.asked("/objects/wraps") == sent)
  }

  @Test func whatIsPublishedIsSealedAgainUntilItWorks() async throws {
    let setting = try Setting()
    let world = setting.world
    world.publish(.withdrawals, TeamWorld.list())
    let newcomer = try await setting.newcomer(world.welcome("唐棠"))
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await compare(newcomer, device, sync, setting.phone)
    world.change { $0.instead["/objects/wraps"] = .page(503) }
    await sync.refresh(open: world.id)
    world.change { $0.instead = [:] }
    let next = setting.phone.start()
    await next.refresh()
    let object = world.chain().objects[TeamObjectKey(type: 5, id: world.now.team)]?[1]
    guard case .array(let copies)? = object?["wraps"] else { return wrong("not sealed") }
    #expect(copies.count == 1)
  }

  @Test func anOpenInviteCanBringAProject() async throws {
    let setting = try Setting()
    let (world, project) = (setting.world, setting.project)
    let tang = world.claim("唐棠", project: project)
    let request = world.ask(TeamSuite.generateDevice(), of: tang)
    let sync = await setting.opened()
    let team = try #require(await sync.team)
    let device = try #require(team.waiting.first)
    #expect(device.invite == .open && device.inviter == setting.lin.id && device.project == project)
    #expect(!team.needsLead(device))
    let epochs = (world.chain().states.last!.epoch, world.chain(project).states.last!.epoch)
    try await sync.startCheck(of: device, in: world.id)
    world.reveal(request)
    let groups = try #require(try world.digits(request, on: setting.phone.device))
    // The server is busy, and wants a second.
    world.change { $0.once["/confirm"] = .busy }
    try await sync.approve(device, by: .digits(groups), in: world.id)
    #expect(world.now.elapsed == 1 && setting.asked("/confirm") == 2 && setting.asked("/approve") == 0)
    let (state, theirs) = (world.chain().states.last!, world.chain(project).states.last!)
    #expect(state.epoch == epochs.0 + 1 && theirs.epoch == epochs.1 + 1)
    #expect(state.members[tang.account]?.role == 2 && theirs.members[tang.account]?.role == 2)
    #expect(world.now.invites.first?.isOver == true)
    // The name of the project can be read with the new key alone.
    await sync.refresh(open: world.id)
    let name = world.chain(project).objects[TeamObjectKey(type: 1, id: TeamIDs.bytes(project)!)]?[1]
    guard case .array(let copies)? = name?["wraps"] else { return wrong("not sealed") }
    #expect(copies.count == 1)
    #expect(await sync.team?.projects.first?.members.map(\.account) == [setting.lin.id, tang.id])
  }

  @Test func aProjectTakesSomebodyWhoLeadsIt() async throws {
    let setting = try Setting()
    let world = setting.world
    let he = world.join("何佳")
    world.commit([.memberRole(account: he.account, role: 1)])
    // One that Lin Xiao is in, and one that Lin Xiao is told nothing of.
    let shared = world.project("收银台", with: [setting.lin], by: he)
    let hidden = world.project("对账", by: he)
    let tang = world.claim("唐棠", project: shared, by: he)
    let chen = world.claim("陈默", project: hidden, by: he)
    let requests = [tang, chen].map { world.ask(TeamSuite.generateDevice(), of: $0) }
    let sync = await setting.opened()
    let team = try #require(await sync.team)
    #expect(team.waiting.map { team.needsLead($0) } == [true, false])
    await #expect(throws: TeamObstacle.needsLead(by: he.id)) {
      try await sync.startCheck(of: team.waiting[0], in: world.id)
    }
    try await sync.startCheck(of: team.waiting[1], in: world.id)
    world.reveal(requests[1])
    let groups = try #require(try world.digits(requests[1], on: setting.phone.device))
    let length = setting.length
    await #expect(throws: TeamObstacle.needsLead(by: he.id)) {
      try await sync.approve(team.waiting[1], by: .digits(groups), in: world.id)
    }
    #expect(setting.length == length)
  }

  @Test func aProjectTakesWhoeverLeadsItNow() async throws {
    let setting = try Setting()
    let (world, project) = (setting.world, setting.project)
    let he = world.join("何佳")
    world.commit([.memberRole(account: he.account, role: 1)])
    world.commit([.projectGrant(account: he.account, role: 1)], in: project)
    let request = world.ask(TeamSuite.generateDevice(), of: world.claim("唐棠", project: project, by: he))
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    world.reveal(request)
    let groups = try #require(try world.digits(request, on: setting.phone.device))
    world.commit([.projectGrant(account: setting.lin.account, role: 2)], by: he.device, in: project)
    let length = setting.length
    await #expect(throws: TeamObstacle.needsLead(by: he.id)) {
      try await sync.approve(device, by: .digits(groups), in: world.id)
    }
    #expect(setting.length == length && setting.asked("/confirm") == 0)
  }

  /// Without the list of invites it is not known what comes with a request, which is not the same as nothing.
  @Test func invitesThatDoNotComeAreNoInvites() async throws {
    let setting = try Setting()
    let (world, project) = (setting.world, setting.project)
    let request = world.ask(TeamSuite.generateDevice(), of: world.claim("唐棠", project: project))
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    world.reveal(request)
    let groups = try #require(try world.digits(request, on: setting.phone.device))
    world.change { $0.instead["/invites"] = .page(404) }
    let now = try #require(try await setting.phone.look(sync).waiting.first)
    #expect(now.project == project && now.invite == .open)
    await #expect(throws: TeamObstacle.unreached) {
      try await sync.approve(device, by: .digits(groups), in: world.id)
    }
    #expect(setting.asked("/approve") == 0 && setting.asked("/confirm") == 0)
  }

  @Test func whatComesWithItIsWhatWasSeen() async throws {
    let setting = try Setting()
    let world = setting.world
    let tang = world.claim("唐棠")
    let request = world.ask(TeamSuite.generateDevice(), of: tang)
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    try await sync.startCheck(of: device, in: world.id)
    world.reveal(request)
    let groups = try #require(try world.digits(request, on: setting.phone.device))
    let length = setting.length
    world.change { $0.invites[0].project = setting.project }
    await #expect(throws: TeamObstacle.changed) {
      try await sync.approve(device, by: .digits(groups), in: world.id)
    }
    #expect(setting.length == length)
    // The user has another look.
    let now = try #require(await sync.team?.waiting.first)
    #expect(now.project == setting.project)
    try await sync.approve(now, by: .digits(groups), in: world.id)
    #expect(world.chain(setting.project).states.last!.members[tang.account] != nil)
  }

  @Test func somebodyWhoLostAllDevicesComesBack() async throws {
    let setting = try Setting()
    let world = setting.world
    let tang = world.join("唐棠")
    world.revoke(tang.device)
    let newcomer = try await setting.newcomer(tang)
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    #expect(device.isReturning)
    let since = world.chain().states.last!.members[tang.account]
    try await compare(newcomer, device, sync, setting.phone)
    #expect(world.chain().states.last!.members[tang.account] == since)
    let commit = try TeamCommit.parse(try #require(TeamWire.bytes(world.chain().commits.last!.body)))
    #expect(commit.ops.map(\.code) == [6, 8])
  }

  /// They are still in the projects that they were in, and nobody else hands them the keys of these.
  @Test func somebodyWhoComesBackGetsTheirKeys() async throws {
    let setting = try Setting()
    let world = setting.world
    let tang = world.join("唐棠")
    let theirs = world.project("对账", with: [tang])
    // The new keys that their old device does not get are there before they ask to be let in.
    world.disown(tang.device)
    world.renew()
    let newcomer = try await setting.newcomer(tang)
    let sync = await setting.opened()
    // A project that they are not in cannot be reached any more, which is nothing to them.
    let end = "\(setting.project)/chain/from/\(world.chain(setting.project).commits.count)"
    world.change { $0.instead[end] = .page(503) }
    try await compare(newcomer, try #require(await sync.team?.waiting.first), sync, setting.phone)
    await sync.refresh(open: world.id)
    let state = try #require(world.chain().states.last)
    let since = try #require(state.members[tang.account]?.epoch)
    func epochs(_ project: String? = nil) -> [UInt64]? {
      world.chain(project).envelopes[TeamIDs.bytes(newcomer.device)!]?.keys.sorted()
    }
    // None from before they came, and none of a project that they are not in.
    #expect(since > 1 && epochs() == Array(since...state.epoch))
    #expect(epochs(theirs) == [2, 3] && epochs(setting.project) == nil)
    try await newcomer.sync.answer(true, to: newcomer.request, in: world.id)
    try await newcomer.sync.confirm(true, request: newcomer.request, in: world.id)
    #expect(try await newcomer.phone.look(newcomer.sync).projects.map(\.name) == ["对账"])
    // That is done once, and then nothing keeps this phone here.
    let sent = setting.asked("/envelopes")
    await sync.refresh(open: world.id)
    #expect(sent == 2 && setting.asked("/envelopes") == sent)
    try await sync.revoke([setting.phone.id], in: world.id)
  }

  /// The record of a project still has somebody who was out of the team in the meantime. That gives them nothing of it.
  @Test func aProjectFromBeforeTheyLeftStaysClosed() async throws {
    let setting = try Setting()
    let world = setting.world
    let tang = world.join("唐棠")
    let old = world.project("对账", with: [tang])
    world.remove(tang)
    let device = TeamSuite.generateDevice()
    world.commit([
      .memberJoin(account: tang.account),
      .addDevice(
        account: tang.account, keys: device.keys, kind: 1, method: 4, request: TeamIDs.bytes(TeamWorld.id(8001))),
    ])
    world.change { $0.standing[tang.id] = "active" }
    world.revoke(device)
    let newcomer = try await setting.newcomer(tang)
    let sync = await setting.opened()
    try await compare(newcomer, try #require(await sync.team?.waiting.first), sync, setting.phone)
    await sync.refresh(open: world.id)
    #expect(world.chain(old).states.last!.members[tang.account] != nil)
    #expect(world.chain(old).envelopes[TeamIDs.bytes(newcomer.device)!] == nil)
    #expect(setting.asked("/envelopes") == 1)
  }

  @Test func whoeverMayNotLetsNobodyIn() async throws {
    let setting = try Setting()
    let world = setting.world
    let he = world.join("何佳")
    world.commit([.memberRole(account: he.account, role: 1)])
    let request = world.ask(TeamSuite.generateDevice(), of: world.welcome("唐棠"))
    let phone = try TestPhone(world, he)
    let sync = phone.start()
    let device = try #require(try await phone.look(sync).waiting.first)
    world.commit([.memberRole(account: he.account, role: 2)])
    await #expect(throws: TeamObstacle.notAllowed) { try await sync.startCheck(of: device, in: world.id) }
    #expect(world.request(request).checks.isEmpty)
    await #expect(throws: TeamObstacle.self) { try await sync.decline(device, in: world.id) }
    #expect(await sync.team?.handled.isEmpty == true)
  }

  // MARK: - Turning one down

  @Test func aRequestIsTurnedDown() async throws {
    let setting = try Setting()
    let world = setting.world
    let newcomer = try await setting.newcomer()
    let sync = await setting.opened()
    let device = try #require(await sync.team?.waiting.first)
    world.change { $0.isAway = true }
    await #expect(throws: TeamObstacle.unreached) { try await sync.decline(device, in: world.id) }
    #expect(await sync.team?.waiting.count == 1)
    #expect(await sync.team?.handled.isEmpty == true)
    world.change { ($0.isAway, $0.lost) = (false, ["/decline"]) }
    await #expect(throws: TeamObstacle.unreached) { try await sync.decline(device, in: world.id) }
    try await sync.decline(device, in: world.id)
    #expect(world.request(newcomer.request).status == "declined")
    #expect(await sync.team?.waiting.isEmpty == true)
    #expect(await sync.team?.handled.map(\.isApproved) == [false])
    #expect(try await setting.phone.look(setting.phone.start()).handled.count == 1)
    // Another device of the account's has let it in before.
    let next = try await setting.newcomer()
    let other = try #require(try await setting.phone.look(sync).waiting.first)
    try world.scan(try await next.code, by: setting.lin)
    world.approve(next.request, by: setting.lin.device, method: 1)
    await #expect(throws: TeamObstacle.approvedAlready(by: nil)) { try await sync.decline(other, in: world.id) }
  }

  // MARK: - Steps that several of these take

  private func read(_ newcomer: Newcomer, _ sync: TeamSync) async throws -> (TeamWaitingDevice, TeamProof) {
    guard case .device(let device, _, let code) = try await sync.read(code: try await newcomer.code) else {
      throw TeamObstacle.gone
    }
    return (device, .code(code))
  }

  private func approve(_ newcomer: Newcomer, _ sync: TeamSync) async throws {
    let (device, code) = try await read(newcomer, sync)
    try await sync.approve(device, by: code, in: newcomer.world.id)
  }

  /// Compares digits with a device and lets it in.
  private func compare(
    _ newcomer: Newcomer, _ device: TeamWaitingDevice, _ sync: TeamSync, _ phone: TestPhone
  ) async throws {
    try await sync.startCheck(of: device, in: newcomer.world.id)
    let groups = try await newcomer.shows(to: phone.device)
    try await sync.approve(device, by: .digits(groups), in: newcomer.world.id)
  }

  /// What a test got is not what it asked for.
  private func wrong(_ what: Comment, at place: SourceLocation = #_sourceLocation) {
    Issue.record(what, sourceLocation: place)
  }

  private func epochs(_ keys: JSONValue?) -> [Int?] {
    if case .array(let rows)? = keys { rows.map { $0["epoch"]?.intValue } } else { [] }
  }
}

extension TeamSync {
  /// How comparing digits with the first device that waits goes.
  fileprivate var check: TeamCheck? { team?.waiting.first?.check }
}
