import Foundation
import Testing

@testable import YuyuKit

/// How a team and its projects come to a new key once somebody or a device is out, and what this phone does for that.
struct TeamRekeyingTests {
  /// Chen Mo has a phone in Lin Xiao's team. He Jia is an admin of it who set up a second project, and is to go.
  private struct Setting {
    let world: TeamWorld
    let lin: TeamWorld.Person
    let chen: TeamWorld.Person
    let he: TeamWorld.Person
    let phone: TestPhone
    let (first, second): (String, String)

    init(recovery: UInt64 = 1) throws {
      world = TeamWorld(recovery: recovery)
      lin = world.owner
      (chen, he) = (world.join("陈默"), world.join("何佳"))
      world.commit([.memberRole(account: he.account, role: 1)])
      first = world.project("结算服务", with: [chen, he])
      second = world.project("对账", with: [chen], by: he)
      phone = try TestPhone(world, chen)
    }

    /// The app, once there is nothing left for it to make.
    func opened(while time: SessionTime? = nil) async -> TeamSync {
      let sync = phone.start(time: time)
      await look(sync)
      return sync
    }

    func look(_ sync: TeamSync) async {
      await sync.refresh(open: world.id)
      await sync.settle()
    }

    /// Clocks for the phone, with something that happens each time it waits.
    func time(_ happens: @escaping @Sendable () -> Void) -> SessionTime {
      var time = world.time
      time.sleep = { [sleep = time.sleep] until in
        happens()
        try await sleep(until)
      }
      return time
    }

    var places: [String?] { [nil, first, second] }
    var lengths: [Int] { places.map { world.chain($0).commits.count } }
    /// How often a phone wanted to have something recorded.
    var tries: Int { world.now.asked.count { $0.hasPrefix("POST") && $0.hasSuffix("/chain") } }
    var alarms: [String?] { world.now.alarms.map { $0["reasonCode"]?.stringValue } }
    /// Whether the phone has the newest key of the team and of each project.
    var hasAllKeys: Bool {
      get throws {
        let keys = try phone.keys
        return places.allSatisfy { keys?[$0][world.chain($0).states.last!.epoch] != nil }
      }
    }

    func id(_ device: TeamGeneratedDevice) -> Data { TeamSuite.deviceID(device.keys) }

    /// Whether a commit was signed by the phone, and names what the server waited for.
    func isOurs(_ commit: TeamCommit, for reasons: Int = 1) -> Bool {
      commit.signer == id(phone.device) && commit.events.count == reasons
    }
  }

  // MARK: - Making one

  @Test(arguments: [
    ("member_removed", 1, 2), ("member_suspended", 2, 2), ("account_disabled", 3, 3), ("account_erased", 4, 4),
  ])
  func whoeverIsOutGetsNoNewKey(reason: String, inTeam: UInt64, inProject: UInt64) async throws {
    let setting = try Setting()
    let (world, he) = (setting.world, setting.he)
    let sync = await setting.opened()
    let before = setting.lengths
    #expect(setting.tries == 0)
    world.expel(he, reason)
    await setting.look(sync)
    #expect(setting.lengths == before.map { $0 + 1 } && setting.tries == 3)
    let team = world.said()
    #expect(setting.isOurs(team) && team.anchors.map { TeamIDs.text($0.project) } == [setting.second])
    #expect(
      team.ops.dropLast() == [
        .memberRemove(account: he.account, reason: inTeam), .revokeDevice(device: setting.id(he.device), reason: 2),
      ])
    for project in [setting.first, setting.second] {
      let said = world.said(project)
      // The server waits for a key without the person, and for one without their device.
      #expect(setting.isOurs(said, for: 2) && said.teamHead == world.chain().states.last!.head)
      #expect(said.ops.dropLast() == [.projectRevoke(account: he.account, reason: inProject)])
      #expect(!world.chain(project).states.last!.recipients.contains(setting.id(he.device)))
    }
    #expect(world.now.renewals.isEmpty && setting.alarms.isEmpty)
    #expect(try setting.hasAllKeys)
    let shown = try #require(await sync.team)
    #expect(shown.pause == nil && shown.updatingSince == nil && !shown.people.contains { $0.id == he.id })
    #expect(shown.projects.allSatisfy { $0.pause == nil && $0.updatingSince == nil && $0.key == .here })
    // There is nothing left to do.
    await setting.look(sync)
    #expect(setting.tries == 3)
  }

  @Test func aDeviceThatIsOutGetsNoNewKey() async throws {
    let setting = try Setting()
    let (world, he, lost) = (setting.world, setting.he, TeamSuite.generateDevice())
    world.add(lost, of: he)
    // The keys that the projects have now were made for it too.
    world.change { state in for project in state.projects { state.wait(for: "wrap_limit", in: project) } }
    world.renew(by: setting.chen)
    let sync = await setting.opened()
    let before = setting.lengths
    world.disown(lost)
    await setting.look(sync)
    #expect(setting.isOurs(world.said()))
    #expect(world.said().ops.dropLast() == [.revokeDevice(device: setting.id(lost), reason: 1)])
    // Only then does the server know that the projects need new ones as well.
    #expect(setting.lengths == before.map { $0 + 1 })
    for project in [setting.first, setting.second] {
      #expect(setting.isOurs(world.said(project)) && world.said(project).ops.count == 1)
      let recipients = world.chain(project).states.last!.recipients
      #expect(!recipients.contains(setting.id(lost)) && recipients.contains(setting.id(he.device)))
    }
    #expect(try world.now.renewals.isEmpty && setting.hasAllKeys)
  }

  @Test(arguments: [("wrap_limit", false), ("restore", false), ("wrap_limit", true), ("company_key_rotated", true)])
  func anotherKeyIsMadeWhenNobodyIsOut(reason: String, isForProject: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let (before, project) = (setting.lengths, isForProject ? setting.first : nil)
    world.change { $0.wait(for: reason, in: project) }
    await setting.look(sync)
    #expect(setting.lengths == zip(before, setting.places).map { $0 + ($1 == project ? 1 : 0) })
    #expect(setting.isOurs(world.said(project)) && world.said(project).ops.count == 1)
    #expect(try world.now.renewals.isEmpty && setting.hasAllKeys)
  }

  /// A commit takes so many steps and no more.
  @Test func aProjectGetsOneKeyForAllReasons() async throws {
    let setting = try Setting()
    let world = setting.world
    let tang = world.join("唐棠")
    world.commit([.projectGrant(account: tang.account, role: 2)], in: setting.first)
    let sync = await setting.opened()
    let before = setting.lengths
    world.expel(setting.he)
    world.expel(tang)
    world.change { for _ in 0..<70 { $0.wait(for: "wrap_limit", in: setting.first) } }
    await setting.look(sync)
    #expect(zip(setting.lengths, before).map { $0 - $1 } == [2, 1, 1])
    let said = world.said(setting.first)
    #expect(setting.isOurs(said, for: 62) && Set(said.ops.dropLast().map(\.code)) == [23] && said.ops.count == 3)
    #expect(world.now.renewals.isEmpty)
  }

  @Test func aProjectsRecoveryKeyGoesWithItsKeeper() async throws {
    let setting = try Setting()
    let world = setting.world
    let backup = TeamSuite.generateDevice()
    world.commit(
      [.addProjectRecovery(keys: backup.keys, custodian: setting.he.account)], by: setting.he.device, in: setting.second
    )
    let sync = await setting.opened()
    world.expel(setting.he)
    await setting.look(sync)
    #expect(
      world.said(setting.second).ops.dropLast() == [
        .projectRevoke(account: setting.he.account, reason: 2), .revokeProjectRecovery(device: setting.id(backup)),
      ])
    #expect(world.now.renewals.isEmpty)
  }

  /// Somebody taken out of one project stays in the team, and in the others.
  @Test func aProjectCanBeRidOfSomebodyAlone() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.lengths
    world.change { $0.wait(for: "project_member_removed", in: setting.first, person: setting.he.id) }
    await setting.look(sync)
    #expect(zip(setting.lengths, before).map { $0 - $1 } == [0, 1, 0])
    #expect(world.said(setting.first).ops.first == .projectRevoke(account: setting.he.account, reason: 1))
    #expect(world.now.renewals.isEmpty)
  }

  // MARK: - Leaving it to others

  /// - Parameter random: what the phone draws, from 0 to 1.
  @Test(arguments: [(0.0, 8.0), (0.5, 14.0), (1.0, 20.0)])
  func computersHaveAWhileToGoFirst(random: Double, seconds: Double) async throws {
    let setting = try Setting()
    let world = setting.world
    var time = world.time
    time.random = { random }
    let sync = await setting.opened(while: time)
    world.expel(setting.he)
    await sync.refresh(open: world.id)
    #expect(await sync.team?.updatingSince != nil)
    await sync.settle()
    #expect(world.now.elapsed == seconds && setting.tries == 3)
  }

  @Test func aRestoreDuringRenewalDoesNotTriggerAnotherRead() async throws {
    let setting = try Setting()
    let world = setting.world
    let chain = "\(world.id)/chain/from/\(world.chain().commits.count)"
    let sync = await setting.opened(
      while: setting.time {
        world.change {
          $0.asked = []
          $0.once[chain] = .refusal(409, "restore_replay_mode")
        }
      })
    world.expel(setting.he)
    await setting.look(sync)
    #expect(await sync.team?.isRestoring == true)
    #expect(world.now.asked.count { $0.hasSuffix(chain) } == 1)
    #expect(setting.tries == 0)
  }

  @Test func aComputerThatWasFasterIsEnough() async throws {
    let setting = try Setting()
    let (world, chen) = (setting.world, setting.chen)
    let sync = await setting.opened(while: setting.time { world.renew(by: chen) })
    world.expel(setting.he)
    await setting.look(sync)
    #expect(setting.tries == 0 && world.now.renewals.isEmpty)
    // What it made is here already.
    #expect(try setting.hasAllKeys)
    #expect(await sync.team?.updatingSince == nil)
  }

  /// Each of these is for somebody else to see to, or cannot be done now.
  @Test(arguments: ["reason", "account", "device", "project", "restoring", "gap"])
  func somethingForOthersIsLeftToThem(what: String) async throws {
    let setting = try Setting()
    let (world, me) = (setting.world, setting.chen)
    let theirs = world.project("收银台")
    let sync = await setting.opened()
    let before = setting.lengths
    world.change { state in
      switch what {
      case "reason": state.wait(for: "something_new")
      case "account": state.wait(for: "member_removed", person: me.id)
      case "device": state.wait(for: "device_revoked", person: me.id, device: setting.id(setting.phone.device))
      case "project": state.wait(for: "wrap_limit", in: theirs)
      default: state.wait(for: "wrap_limit")
      }
      // Projects come after the team.
      if what != "project" { state.wait(for: "wrap_limit", in: setting.first) }
      state.isRestoring = what == "restoring"
      if what == "gap" { state.instead["/requests"] = .page(502) }
      state.asked = []
    }
    await setting.look(sync)
    #expect(setting.lengths == before && setting.tries == 0 && setting.alarms.isEmpty)
    #expect(await sync.team?.pause == nil)
    #expect(world.now.asked.count { $0.hasSuffix("/rekey") } == 1)
  }

  /// Whoever is taken out of a project does not sign that, and does what is left to do elsewhere.
  @Test func nobodySignsThemselvesOut() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.lengths
    world.change { state in
      state.wait(for: "project_member_removed", in: setting.first, person: setting.chen.id)
      state.wait(for: "wrap_limit", in: setting.first)
      state.wait(for: "wrap_limit", in: setting.second)
    }
    await setting.look(sync)
    #expect(zip(setting.lengths, before).map { $0 - $1 } == [0, 0, 1] && setting.alarms.isEmpty)
  }

  /// What came of the record of one project does not pass. The others get their keys all the same.
  @Test(arguments: [true, false]) func aProjectThatIsPausedHoldsNothingUp(sinceThen: Bool) async throws {
    let setting = try Setting()
    let (world, first) = (setting.world, setting.first)
    let before = setting.lengths
    let breakIt = { @Sendable in
      guard world.chain(first).commits.count == before[1] else { return }
      world.publish(.activations, TeamWorld.list(), in: first)
      world.change { state in
        let commits = state.chains[first]!.commits
        state.chains[first]!.commits[commits.count - 1].signature = commits[0].signature
      }
    }
    let sync = await setting.opened(while: sinceThen ? setting.time(breakIt) : nil)
    if !sinceThen { breakIt() }
    world.change { state in
      for project in state.projects { state.wait(for: "wrap_limit", in: project) }
    }
    await setting.look(sync)
    #expect(zip(setting.lengths, before).map { $0 - $1 } == [0, 1, 1] && setting.tries == 1)
    #expect(await sync.team?.projects.filter { $0.pause != nil }.map(\.id) == [first])
  }

  @Test func aPhoneThatIsNotInMakesNoKeys() async throws {
    let setting = try Setting()
    let world = setting.world
    let phone = try TestPhone(world, setting.lin, isApproved: false)
    world.change { $0.wait(for: "wrap_limit") }
    let sync = phone.start()
    await setting.look(sync)
    #expect(setting.tries == 0)
    #expect(await sync.team?.phone == .unapproved)
  }

  // MARK: - What no server may ask for

  /// The owner cannot be taken out, and neither can what the team is recovered with.
  @Test(arguments: ["owner", "device", "recovery"]) func theOwnerStaysIn(target: String) async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.lengths
    world.change { state in
      switch target {
      case "owner": state.wait(for: "member_removed", person: setting.lin.id)
      case "device": state.wait(for: "device_revoked", person: setting.lin.id, device: setting.id(setting.lin.device))
      default: state.wait(for: "device_revoked", device: setting.id(state.recovery[3]!))
      }
    }
    await setting.look(sync)
    #expect(setting.lengths == before && setting.tries == 0)
    #expect(await sync.team?.pause?.reason == "commit_forbidden")
    #expect(setting.alarms == ["commit_forbidden"])
    await setting.look(sync)
    #expect(setting.tries == 0 && setting.alarms.count == 1)
  }

  /// Whoever is out signed something in a project, and others will go by what the commit says of that.
  @Test(arguments: ["hash", "older"]) func aProjectIsNamedAsItIsKnown(what: String) async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.lengths
    let commits = world.chain(setting.second).commits
    let named = what == "older" ? commits[commits.count - 2] : commits.last!
    let hash = what == "older" ? named.hash : commits[0].hash
    world.change { state in
      state.instead["/rekey"] = .json(
        200,
        [
          "tasks": [
            [
              "id": .string(TeamWorld.id(9000)), "reason": "member_removed", "targetAccountId": .string(setting.he.id),
              "createdAt": "2026-12-22T00:00:00Z",
              "projectAnchors": [
                ["projectId": .string(setting.second), "seq": .int(named.seq), "hash": .string(hash)]
              ],
            ]
          ]
        ])
    }
    await setting.look(sync)
    #expect(setting.lengths == before && setting.tries == 0)
    #expect(await sync.team?.pause?.isConflict == true)
    #expect(setting.alarms == ["chain_conflict"])
  }

  /// The project moved on while the phone waited, which it has not read yet.
  @Test func aProjectCanBeFurtherOn() async throws {
    let setting = try Setting()
    let (world, second) = (setting.world, setting.second)
    let more = setting.time {
      guard world.chain(second).commits.count < 6 else { return }
      world.publish(.activations, TeamWorld.list(), in: second, by: setting.he.device)
    }
    let sync = await setting.opened(while: more)
    world.expel(setting.he)
    await setting.look(sync)
    let anchor = try #require(world.said().anchors.first)
    #expect(anchor.head == world.chain(second).states[Int(anchor.head.seq)].head)
    #expect(world.now.renewals.isEmpty && setting.alarms.isEmpty)
  }

  // MARK: - When it does not go through

  @Test func aChangeAtTheSameTimeIsTriedAgain() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    world.change { state in
      state.wait(for: "wrap_limit")
      state.once["/chain"] = .refusal(409, "chain_conflict")
    }
    await setting.look(sync)
    #expect(setting.tries == 2 && world.now.renewals.isEmpty)
    // It stops at some point.
    world.change { state in
      state.wait(for: "wrap_limit")
      state.instead["/chain"] = .refusal(409, "chain_conflict")
    }
    await setting.look(sync)
    #expect(setting.tries == 14)
  }

  @Test func aKeyThatIsNotTakenIsLeftToOthersForAWhile() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.lengths
    world.change { state in
      for project in state.projects { state.wait(for: "wrap_limit", in: project) }
      state.instead["\(setting.first)/chain"] = .refusal(403, "commit_forbidden")
    }
    await setting.look(sync)
    #expect(zip(setting.lengths, before).map { $0 - $1 } == [0, 0, 1] && setting.tries == 2)
    await setting.look(sync)
    #expect(setting.tries == 2)
    world.change { $0.instead = [:] }
    world.pass(600)
    await setting.look(sync)
    #expect(setting.tries == 3)
    #expect(world.now.renewals.isEmpty)
    #expect(setting.alarms.isEmpty)
  }

  @Test func aLostAnswerMakesNoSecondKey() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    let before = setting.lengths
    world.change { state in
      state.wait(for: "wrap_limit")
      state.lost = ["/chain"]
    }
    await setting.look(sync)
    await setting.look(sync)
    #expect(zip(setting.lengths, before).map { $0 - $1 } == [1, 0, 0] && setting.tries == 1)
    #expect(try setting.hasAllKeys)
    // One that never got there is made later.
    world.change { state in
      state.wait(for: "wrap_limit")
      state.once["/chain"] = .nothing
    }
    await setting.look(sync)
    #expect(world.now.renewals.count == 1 && setting.tries == 2)
    await setting.look(sync)
    #expect(world.now.renewals.isEmpty && setting.tries == 3)
  }

  /// Signing out does not wait for a key that nobody needs from here any more.
  @Test(.timeLimit(.minutes(1))) func itStopsWithTheApp() async throws {
    let setting = try Setting()
    let world = setting.world
    var time = world.time
    time.sleep = { _ in try await Task.sleep(for: .seconds(3600)) }
    let sync = setting.phone.start(time: time)
    world.change { $0.wait(for: "wrap_limit") }
    await sync.refresh(open: world.id)
    #expect(await sync.renewing.count == 1)
    world.change { $0.asked = [] }
    await sync.end()
    #expect(world.now.asked.isEmpty)
    #expect(await sync.renewing.isEmpty)
  }

  @Test func pausingADelayedRenewalStillAllowsAForegroundRead() async throws {
    let setting = try Setting()
    let world = setting.world
    let gate = AsyncStream.makeStream(of: Void.self)
    var time = world.time
    time.sleep = { _ in for await _ in gate.stream { break } }
    let sync = setting.phone.start(time: time)
    world.change { $0.wait(for: "wrap_limit") }
    await sync.refresh(open: world.id)
    #expect(await sync.renewing.count == 1)
    world.change { $0.asked = [] }
    await sync.stopWaiting()
    gate.continuation.finish()
    await sync.settle()
    #expect(world.now.asked.isEmpty)
    #expect(await sync.refresh(open: world.id) == .read)
    await sync.settle()
    #expect(setting.tries == 1)
  }

  /// The team waits for a new key when somebody new wants to be let in.
  @Test func aDeviceIsLetInAfterTheNewKey() async throws {
    let setting = try Setting()
    let world = setting.world
    let phone = try TestPhone(world, setting.lin)
    let sync = phone.start()
    await setting.look(sync)
    let tang = world.welcome("唐棠")
    let device = TeamSuite.generateDevice()
    let request = world.ask(device, of: tang)
    world.expel(setting.he)
    await sync.refresh(open: world.id)
    let waiting = try #require(await sync.team?.waiting.first { $0.id == request })
    try await sync.startCheck(of: waiting, in: world.id)
    world.reveal(request)
    try await sync.readCheck(of: request, in: world.id)
    let digits = try #require(try world.digits(request, on: phone.device))
    await sync.settle()
    try await sync.approve(waiting, by: .digits(digits), in: world.id)
    #expect(world.request(request).status == "approved")
    #expect(world.chain().states.last!.recipients.contains(setting.id(device)))
    // What is left is for somebody in that project.
    #expect(Set(world.now.renewals.map(\.project)) == [setting.second])
  }

  // MARK: - A key that does not open

  @Test(arguments: [true, false]) func aDamagedKeyIsReplaced(isForProject: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let project = isForProject ? setting.first : nil
    spoil(project, setting)
    let sync = await setting.opened()
    func pause() async -> TeamPause? {
      let team = await sync.team
      return project == nil ? team?.pause : team?.projects.first { $0.id == project }?.pause
    }
    #expect(await pause()?.reason == "invalid_envelope")
    let before = setting.lengths
    try await sync.replaceKey(of: project, in: world.id)
    #expect(setting.lengths == zip(before, setting.places).map { $0 + ($1 == project ? 1 : 0) })
    #expect(world.said(project).ops.count == 1 && world.said(project).events.isEmpty)
    #expect(await pause() == nil)
    #expect(try setting.hasAllKeys)
    // There is nothing wrong with this one.
    try await sync.replaceKey(of: project, in: world.id)
    #expect(setting.tries == 1)
  }

  @Test func aGoodKeyThatComesLaterWillDo() async throws {
    let setting = try Setting()
    let world = setting.world
    spoil(setting.first, setting)
    let sync = await setting.opened()
    world.handOver(setting.first, to: setting.phone.device)
    try await sync.replaceKey(of: setting.first, in: world.id)
    #expect(await sync.team?.projects.allSatisfy { $0.pause == nil && $0.key == .here } == true)
    #expect(setting.tries == 0)
  }

  /// While the phone's own key does not open it makes none unasked, and then it sees to both at once.
  @Test func aDamagedKeyIsReplacedByTheOneThatIsWaitedFor() async throws {
    let setting = try Setting()
    let world = setting.world
    spoil(setting.first, setting)
    let sync = await setting.opened()
    world.change { $0.wait(for: "wrap_limit", in: setting.first) }
    await setting.look(sync)
    #expect(setting.tries == 0)
    try await sync.replaceKey(of: setting.first, in: world.id)
    #expect(setting.isOurs(world.said(setting.first)) && setting.tries == 1)
    #expect(world.now.renewals.isEmpty)
    #expect(await sync.team?.projects.allSatisfy { $0.pause == nil } == true)
  }

  @Test func aManualKeyLimitOnlyStopsRetriesInTheSameProject() async throws {
    let setting = try Setting()
    let world = setting.world
    spoil(setting.first, setting)
    spoil(setting.second, setting)
    let sync = await setting.opened()
    world.change { $0.once["/chain"] = .limited(3600) }
    for _ in 0..<2 {
      await #expect(throws: TeamObstacle.tooOften) { try await sync.replaceKey(of: setting.first, in: world.id) }
      #expect(setting.tries == 1)
    }
    try await sync.replaceKey(of: setting.second, in: world.id)
    #expect(setting.tries == 2 && world.now.elapsed < 3600)
    #expect(setting.isOurs(world.said(setting.second), for: 0))
  }

  @Test(arguments: [true, false]) func aManualKeyLimitAllowsARequestedKey(inProject: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    let project = inProject ? setting.first : nil
    spoil(project, setting)
    let sync = await setting.opened()
    world.change { $0.once["/chain"] = .limited(3600) }
    await #expect(throws: TeamObstacle.tooOften) { try await sync.replaceKey(of: project, in: world.id) }
    #expect(setting.tries == 1)
    world.change { $0.wait(for: "wrap_limit", in: project) }
    try await sync.replaceKey(of: project, in: world.id)
    #expect(setting.tries == 2 && world.now.elapsed < 3600)
    #expect(setting.isOurs(world.said(project)) && world.now.renewals.isEmpty)
  }

  @Test(arguments: [true, false]) func aKeyLimitAllowsDeviceRevocation(withTask: Bool) async throws {
    let setting = try Setting()
    let world = setting.world
    spoil(nil, setting)
    let sync = await setting.opened()
    if withTask { world.change { $0.wait(for: "wrap_limit") } }
    world.change { $0.once["/chain"] = .limited(3600) }
    await #expect(throws: TeamObstacle.tooOften) { try await sync.replaceKey(in: world.id) }
    // Another device supplies the key while the phone is still rate limited.
    if withTask { world.renew() }
    world.handOver(to: setting.phone.device)
    try await sync.replaceKey(in: world.id)
    #expect(setting.tries == 1)
    #expect(await sync.team?.pause == nil)
    let computer = setting.chen.device
    try await sync.revoke([computer.name], in: world.id)
    #expect(world.now.asked.count { $0 == "POST /\(world.id)/chain" } == 2)
    #expect(world.now.elapsed < 3600)
    #expect(world.said().ops.dropLast() == [.revokeDevice(device: setting.id(computer), reason: 1)])
  }

  @Test func theServerSaysWhyItTakesNoKey() async throws {
    let setting = try Setting()
    let world = setting.world
    spoil(nil, setting)
    let sync = await setting.opened()
    func replace(_ obstacle: TeamObstacle, tries: Int) async {
      let before = setting.tries
      await #expect(throws: obstacle) { try await sync.replaceKey(in: world.id) }
      #expect(setting.tries - before == tries)
    }
    world.change { $0.freeRenewals = 6 }
    await replace(.tooOften, tries: 1)
    world.pass(60)
    world.change { ($0.freeRenewals, $0.renewals) = (0, []) }
    world.change { $0.wait(for: "something_new") }
    await replace(.updating, tries: 1)
    world.change { ($0.renewals, $0.instead["/chain"]) = ([], .refusal(409, "chain_conflict")) }
    await replace(.overtaken, tries: 2)
    world.change { ($0.instead, $0.isAway) = ([:], true) }
    await replace(.unreached, tries: 0)
    world.change { ($0.isAway, $0.once["/chain"]) = (false, .refusal(409, "chain_conflict")) }
    try await sync.replaceKey(in: world.id)
    #expect(await sync.team?.pause == nil)
  }

  /// Another key does not help when something else is wrong.
  @Test func anotherPauseStandsAsItIs() async throws {
    let setting = try Setting()
    let world = setting.world
    let sync = await setting.opened()
    _ = world.join("唐棠")
    world.change { state in
      let last = state.chains[nil]!.commits.count - 1
      state.chains[nil]!.commits[last].signature = state.chains[nil]!.commits[0].signature
    }
    await setting.look(sync)
    #expect(await sync.team?.pause != nil)
    await #expect(throws: TeamObstacle.paused) { try await sync.replaceKey(in: world.id) }
    await #expect(throws: TeamObstacle.paused) { try await sync.replaceKey(of: setting.first, in: world.id) }
    #expect(setting.tries == 0)
  }

  /// Has the server give the phone something that is no key.
  private func spoil(_ project: String?, _ setting: Setting) {
    setting.world.change { state in
      let epoch = state.chains[project]!.states.last!.epoch
      state.chains[project]!.envelopes[setting.id(setting.phone.device)]![epoch] = [Data(repeating: 9, count: 80)]
    }
  }
}
