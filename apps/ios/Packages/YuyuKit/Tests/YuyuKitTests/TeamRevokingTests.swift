import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// How somebody takes devices of their own out of a team.
struct TeamRevokingTests {
  /// Chen Mo is an admin of Lin Xiao's team with a computer, a phone and a tablet. The computer set up a project.
  private struct Setting {
    let world: TeamWorld
    let chen: TeamWorld.Person
    let project: String
    let phone: TestPhone
    let tablet = TeamSuite.generateDevice()

    /// - Parameter isIn: whether it is the phone in the team, or one that has not been let in.
    init(isIn: Bool = true) throws {
      world = TeamWorld()
      chen = world.join("陈默")
      world.commit([.memberRole(account: chen.account, role: 1)])
      project = world.project("结算服务", with: [world.owner], by: chen)
      world.project("收银台", with: [chen])
      world.add(tablet, of: chen)
      phone = try TestPhone(world, chen, isApproved: isIn)
    }

    func opened() async -> TeamSync {
      let sync = phone.start()
      await sync.refresh(open: world.id)
      return sync
    }

    var computer: String { chen.device.name }
    /// How often a phone wanted to have something recorded for the team.
    var tries: Int { world.now.asked.count { $0.hasPrefix("POST") && $0.hasSuffix("\(world.id)/chain") } }
    var length: Int { world.chain().commits.count }
    /// The devices that are in the team.
    var devices: Set<String> {
      Set(world.chain().states.last!.devices.filter { !$0.value.revoked }.map { TeamIDs.text($0.key) })
    }
    /// The devices that got the team's newest key.
    var recipients: Set<String> { Set(world.chain().states.last!.recipients.map(TeamIDs.text)) }
    var alarms: [String?] { world.now.alarms.map { $0["reasonCode"]?.stringValue } }
  }

  // MARK: - From a phone that is in the team

  @Test func aLostDeviceIsTakenOut() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    let before = setting.length
    #expect(await Set(sync.team?.devices.map(\.id) ?? []) == [phone.id, setting.computer, setting.tablet.name])
    try await sync.revoke([setting.computer], in: world.id)
    let said = world.said()
    #expect(setting.length == before + 1 && TeamIDs.text(said.signer) == phone.id && said.events.isEmpty)
    #expect(said.ops.dropLast() == [.revokeDevice(device: TeamIDs.bytes(setting.computer)!, reason: 1)])
    // It names the one project that the computer signed something in.
    #expect(said.anchors.map { TeamIDs.text($0.project) } == [setting.project])
    #expect(!setting.recipients.contains(setting.computer) && setting.recipients.contains(phone.id))
    #expect(await sync.team?.devices.map(\.id) == [phone.id, setting.tablet.name])
    // The projects get new keys as well, without the user.
    await sync.settle()
    #expect(world.now.renewals.isEmpty)
    for project in world.now.projects {
      #expect(!world.chain(project).states.last!.recipients.contains(TeamIDs.bytes(setting.computer)!))
      #expect(try phone.keys?[project][world.chain(project).states.last!.epoch] != nil)
    }
    #expect(try phone.keys?[nil][world.chain().states.last!.epoch] != nil)
    // It is out for good.
    try await sync.revoke([setting.computer], in: world.id)
    #expect(setting.length == before + 1)
  }

  @Test func severalGoAtOnce() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.length
    try await sync.revoke([setting.computer, setting.tablet.name], in: world.id)
    #expect(setting.length == before + 1 && world.said().ops.count == 3)
    #expect(await sync.team?.devices.map(\.isThis) == [true])
  }

  @Test func thisPhoneCanGo() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = await setting.opened()
    let before = setting.length
    // The network fails right after that.
    world.change { $0.next["/chain"] = { $0.isAway = true } }
    try await sync.revoke([phone.id], in: world.id)
    #expect(setting.length == before + 1 && !setting.devices.contains(phone.id))
    #expect(setting.recipients.contains(setting.computer))
    #expect(await sync.team?.ending?.why == .revoked)
    #expect(try phone.keys == nil && phone.vault.read(.device, of: phone.place, as: TeamVault.Device.self) == nil)
    // It says so until somebody has read it, and can ask to be let in again.
    world.change { $0.isAway = false }
    await sync.refresh(open: world.id)
    #expect(await sync.team?.ending?.why == .revoked)
    await sync.startOver(world.id)
    try await sync.ask(world.id)
    #expect(world.now.requests.count == 1)
  }

  @Test func nobodyElsesDeviceIsTakenOut() async throws {
    let setting = try Setting()
    let world = setting.world
    let phone = try TestPhone(world, world.owner)
    let sync = phone.start()
    await sync.refresh(open: world.id)
    let before = setting.length
    try await sync.revoke([setting.computer], in: world.id)
    #expect(setting.length == before && setting.tries == 0)
  }

  // MARK: - When it does not go through

  @Test(arguments: [true, false]) func aLostAnswerTakesItOutOnce(isThis: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let (before, device) = (setting.length, isThis ? setting.phone.id : setting.computer)
    world.change { $0.lost = ["/chain"] }
    await #expect(throws: TeamObstacle.unreached) { try await sync.revoke([device], in: world.id) }
    #expect(setting.length == before + 1)
    try await sync.revoke([device], in: world.id)
    #expect(setting.length == before + 1 && setting.tries == 1)
    let shown = try #require(await sync.team)
    #expect(isThis ? shown.ending?.why == .revoked : shown.ending == nil && !shown.devices.contains { $0.id == device })
  }

  @Test func aChangeAtTheSameTimeIsTriedAgain() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let (before, owner) = (setting.length, world.owner)
    // Somebody publishes something in between.
    world.change { state in
      state.next["/anchors"] = { state in
        let team = TeamIDs.text(state.team)
        state.publish(.withdrawals, id: team, TeamWorld.list(), in: nil, by: owner.device)
      }
    }
    try await sync.revoke([setting.computer], in: world.id)
    #expect(setting.length == before + 2 && setting.tries == 2)
    #expect(!setting.recipients.contains(setting.computer))
    world.change { $0.instead["/chain"] = .refusal(409, "chain_conflict") }
    await #expect(throws: TeamObstacle.overtaken) { try await sync.revoke([setting.tablet.name], in: world.id) }
    #expect(setting.length == before + 2 && setting.tries == 4)
  }

  @Test func itWaitsForNewKeys() async throws {
    let setting = try Setting()
    let world = setting.world
    let he = world.join("何佳")
    let sync = await setting.opened()
    let before = setting.length
    world.expel(he)
    await #expect(throws: TeamObstacle.updating) { try await sync.revoke([setting.computer], in: world.id) }
    #expect(setting.length == before)
    await sync.settle()
    try await sync.revoke([setting.computer], in: world.id)
    #expect(setting.length == before + 2 && !setting.recipients.contains(setting.computer))
  }

  /// Everybody else goes by what the commit says of the projects.
  @Test(arguments: ["older", "hash"]) func aProjectIsNamedAsItIsKnown(what: String) async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.length
    let commits = world.chain(setting.project).commits
    let named = what == "older" ? commits[commits.count - 2] : commits.last!
    let anchor: JSONValue = [
      "projectId": .string(setting.project), "seq": .int(named.seq),
      "hash": .string(what == "older" ? named.hash : commits[0].hash),
    ]
    world.change { $0.instead["/anchors"] = .json(200, ["anchors": [anchor]]) }
    await #expect(throws: TeamObstacle.paused) { try await sync.revoke([setting.computer], in: world.id) }
    #expect(setting.length == before && setting.tries == 0 && setting.alarms == ["chain_conflict"])
    #expect(await sync.team?.pause?.isConflict == true)
    // While it is paused nothing of it goes on.
    world.change { $0.instead = [:] }
    await #expect(throws: TeamObstacle.paused) { try await sync.revoke([setting.computer], in: world.id) }
    #expect(setting.length == before && setting.tries == 0)
  }

  @Test func aProjectThatIsNotNamedRightIsNoAnswer() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let anchor: JSONValue = ["projectId": .string(setting.project), "seq": 1, "hash": "?"]
    world.change { $0.instead["/anchors"] = .json(200, ["anchors": [anchor]]) }
    await #expect(throws: TeamObstacle.unreached) { try await sync.revoke([setting.computer], in: world.id) }
    #expect(setting.tries == 0 && setting.alarms.isEmpty)
  }

  // MARK: - From one that is not

  /// All of somebody's devices are gone. The server shuts them out first, and then others can let in a new one.
  @Test func whoeverHasNoDeviceLeftStartsAnew() async throws {
    let setting = try Setting(isIn: false)
    let (world, phone, lin) = (setting.world, setting.phone, setting.world.owner)
    let sync = await setting.opened()
    let (before, old) = (setting.length, Set([setting.computer, setting.tablet.name]))
    #expect(await Set(sync.team?.devices.filter { $0.standing == .active }.map(\.id) ?? []) == old)
    try await sync.revoke(old, in: world.id)
    #expect(setting.length == before && setting.tries == 0)
    #expect(Set(world.now.renewals.map { TeamIDs.text($0.device!) }) == old)
    // They are in the record until a device that is left signs that they are not.
    #expect(await sync.team?.devices.map(\.standing) == [.leaving, .leaving])
    world.change { $0.instead["/rekey"] = .page(502) }
    let next = await setting.opened()
    #expect(await next.team?.devices.map(\.standing) == [.leaving, .leaving])
    world.change { $0.instead = [:] }
    // It does no harm to do that again.
    try await sync.revoke(old, in: world.id)
    #expect(world.now.renewals.count == 2)
    world.renew()
    await sync.refresh(open: world.id)
    #expect(await sync.team?.devices.isEmpty == true)

    try await sync.ask(world.id)
    let request = try #require(world.now.requests.last?.id)
    world.check(request, by: lin)
    await sync.checkRequest(in: world.id)
    try await sync.reveal(to: lin.device.name, in: world.id)
    try await sync.answer(true, to: request, in: world.id)
    world.approve(request, by: lin.device, method: 4)
    _ = try await phone.look(sync)
    // Somebody else let it in, so its user looks at the team once more.
    try await sync.confirm(true, request: request, in: world.id)
    #expect(await sync.team?.phone == .approved)
    #expect(await sync.team?.devices.map(\.isThis) == [true])
  }

  /// The phone was let in after its user had said that the digits differ, so nobody can use that device.
  @Test func whatThisPhoneWasOnceIsKnown() async throws {
    let setting = try Setting(isIn: false)
    let (world, tang) = (setting.world, setting.world.welcome("唐棠"))
    let (phone, lin) = (try TestPhone(world, tang, isApproved: false), world.owner)
    let sync = phone.start()
    await sync.refresh(open: world.id)
    try await sync.ask(world.id)
    let request = try #require(world.now.requests.last)
    world.check(request.id, by: lin)
    await sync.checkRequest(in: world.id)
    try await sync.reveal(to: lin.device.name, in: world.id)
    world.approve(request.id, by: lin.device, method: 4)
    try await sync.answer(false, to: request.id, in: world.id)
    let past = TeamIDs.text(TeamSuite.deviceID(request.keys))
    #expect(await sync.step == .over(.mismatch))
    #expect(await sync.team?.devices.map(\.id) == [past])
    #expect(await sync.team?.devices.map(\.standing) == [.abandoned])
    #expect(await sync.team?.wayIn == .lostDevices)
    // Also when the app was started again.
    let next = phone.start()
    await next.refresh(open: world.id)
    #expect(await next.team?.devices.map(\.standing) == [.abandoned])
    try await next.revoke([past], in: world.id)
    #expect(await next.team?.devices.map(\.standing) == [.leaving])
    world.renew()
    await next.refresh(open: world.id)
    #expect(await next.team?.devices.isEmpty == true)
  }

  @Test func itIsStillKnownWhenThePhoneStartsOver() async throws {
    let setting = try Setting(isIn: false)
    let (world, chen) = (setting.world, setting.chen)
    let sync = await setting.opened()
    /// The computer lets the phone in, which its user says yes or no to.
    func letIn(_ isSame: Bool) async throws -> TeamKeys {
      try await sync.ask(world.id)
      let request = try #require(world.now.requests.last)
      world.check(request.id, by: chen)
      await sync.checkRequest(in: world.id)
      try await sync.reveal(to: setting.computer, in: world.id)
      world.approve(request.id, by: chen.device, method: 2)
      try await sync.answer(isSame, to: request.id, in: world.id)
      return request.keys
    }
    let past = TeamIDs.text(TeamSuite.deviceID(try await letIn(false)))
    let keys = try await letIn(true)
    #expect(await sync.team?.phone == .approved)
    world.revoke(keys, by: chen.device)
    await sync.refresh(open: world.id)
    #expect(await sync.team?.ending?.why == .revoked)
    await sync.startOver(world.id)
    await sync.refresh(open: world.id)
    #expect(await sync.team?.devices.filter { $0.standing == .abandoned }.map(\.id) == [past])
  }

  @Test(arguments: ["reauth_required", "device_not_allowed"])
  func theServerWantsAFreshSignIn(code: String) async throws {
    let setting = try Setting(isIn: false)
    let world = setting.world
    let sync = await setting.opened()
    world.change { state in
      if code == "reauth_required" {
        state.isStale = true
      } else {
        state.instead[setting.computer] = .refusal(403, code)
      }
    }
    await #expect(throws: TeamObstacle.signInAgain) { try await sync.revoke([setting.computer], in: world.id) }
    #expect(world.now.renewals.isEmpty)
    world.change { ($0.isStale, $0.instead) = (false, [:]) }
    try await sync.revoke([setting.computer], in: world.id)
    #expect(world.now.renewals.count == 1)
  }

  @Test func theServerSaysWhyItShutsNothingOut() async throws {
    let setting = try Setting(isIn: false)
    let world = setting.world
    let owners = try TestPhone(world, world.owner, isApproved: false)
    let theirs = owners.start()
    await theirs.refresh(open: world.id)
    // The owner needs a device that is in the team for that, or the recovery code.
    await #expect(throws: TeamObstacle.notAllowed) {
      try await theirs.revoke([world.owner.device.name], in: world.id)
    }
    let sync = await setting.opened()
    world.change { $0.once[setting.computer] = .nothing }
    await #expect(throws: TeamObstacle.unreached) { try await sync.revoke([setting.computer], in: world.id) }
    #expect(world.now.renewals.isEmpty)
    // Somebody else had it in the record a moment before.
    world.change { $0.once[setting.computer] = .refusal(409, "team_conflict") }
    try await sync.revoke([setting.computer], in: world.id)
  }

  // MARK: - Before the server is removed from the phone

  /// Clocks on which waiting takes for ever, unless it is not needed any more.
  private func patient(_ world: TeamWorld) -> SessionTime {
    var time = world.time
    time.sleep = { _ in try await Task.sleep(for: .seconds(3600)) }
    return time
  }

  @Test(.timeLimit(.minutes(1))) func aServerThatIsRemovedDoesNotKeepThePhone() async throws {
    let setting = try Setting()
    let (world, phone) = (setting.world, setting.phone)
    let sync = phone.start(time: patient(world))
    await sync.refresh(open: world.id)
    await sync.revokeThisPhone()
    #expect(!setting.devices.contains(phone.id) && setting.recipients.contains(setting.computer))
    #expect(try phone.keys == nil)
  }

  /// Whatever waits for the server then is given up on, a look at the team as well as a new key.
  @Test(.timeLimit(.minutes(1)), arguments: [false, true])
  func aSlowServerHoldsNothingUp(isMakingKeys: Bool) async throws {
    let setting = try Setting()
    let (world, chen, phone) = (setting.world, setting.chen, setting.phone)
    await setting.opened().end()
    let (requests, arrived) = AsyncStream.makeStream(of: Void.self)
    let isSlow = Mutex(false)
    let unanswered = Mutex(0)
    let api = TeamServer(
      base: TeamWorld.url,
      fetch: { request in
        guard isSlow.withLock({ $0 }) else { return try await world.fetch(request) }
        arrived.yield()
        try await Task.sleep(for: .seconds(15))
        unanswered.withLock { $0 += 1 }
        throw URLError(.timedOut)
      }, access: { _ in .token(chen.id) })
    var time = world.time
    time.sleep = { [sleep = time.sleep] until in
      isSlow.withLock { $0 = true }
      try await sleep(until)
    }
    let sync = phone.start(api, time: time)
    await sync.load()
    if isMakingKeys { world.change { $0.wait(for: "wrap_limit") } } else { isSlow.withLock { $0 = true } }
    let look = Task { await sync.refresh(open: world.id) }
    for await _ in requests { break }
    await sync.revokeThisPhone()
    #expect(unanswered.withLock { $0 } == 0 && setting.devices.contains(phone.id))
    _ = await look.value
    await sync.end()
  }
}
