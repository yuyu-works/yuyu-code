import CryptoKit
import Foundation
import Security
import Synchronization
import Testing

@testable import YuyuKit

struct TeamSyncTests {
  @Test func onlyMemberRequiresAnExplicitSelfAndCountsSuspendedMembers() {
    var team = TeamDetail(id: "team")
    let owner = TeamPerson(id: "owner", role: .owner, standing: .active, devices: 1, isMe: true)
    let other = TeamPerson(id: "other", role: .member, standing: .suspended, devices: 0, isMe: false)
    #expect(!team.onlyMemberIsMe)
    team.people = [other]
    #expect(!team.onlyMemberIsMe)
    team.people = [owner]
    #expect(team.onlyMemberIsMe)
    team.people.append(other)
    #expect(!team.onlyMemberIsMe)
  }

  /// Lin Xiao's team, with Tang Tang in one of its two projects.
  private struct Setting {
    let world = TeamWorld()
    let tang: TeamWorld.Person
    let project: String
    let rules: String
    let review: String

    init() {
      tang = world.join("唐棠")
      project = world.project("结算服务", about: "每天的结算", with: [tang])
      world.project("收银台")
      world.publish(
        .repository,
        TeamCBOR.fields([
          .uint(1), .text("https://github.com/shanque/settlement"), nil, .text("main"), .text("shanque / settlement"),
        ]), in: project)
      rules = world.skill("结算口径说明", "先核对，再入账", in: project)
      review = world.skill("评审清单", "一条一条看")
      world.publish(
        .activations, TeamWorld.list(world.using(rules, version: 1, of: project), world.using(review, version: 1)),
        in: project)
    }
  }

  private static func key(_ kind: TeamObjectKind, _ id: String) -> TeamObjectKey {
    TeamObjectKey(type: kind.rawValue, id: TeamIDs.bytes(id)!)
  }

  // MARK: - Reading

  @Test func aTeamIsReadAndKept() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    #expect(team.name == "支付组" && team.role == .member && team.phone == .approved && team.reach == .current)
    #expect(team.readAt == world.time.date() && team.pause == nil && team.unverified == 0 && !team.lacksOlderContent)
    #expect(team.projectCount == 1 && team.projects.count == 1)
    let project = try #require(team.projects.first)
    #expect(project.name == "结算服务" && !project.isLead && project.key == .here)
    #expect(project.members.map(\.isLead) == [true, false])
    #expect(project.members.map { team.names[$0.account] } == ["林晓", "唐棠"])
    #expect(project.repository?.url == "https://github.com/shanque/settlement")
    #expect(project.repository?.name == "shanque / settlement" && project.repository?.branch == "main")
    #expect(project.knowsRepository)
    let resources = try #require(team.resources(in: project))
    #expect(Set(resources.map(\.name)) == ["结算口径说明", "评审清单"])
    let rules = try #require(resources.first { $0.id.project != nil })
    #expect(await sync.text(of: rules.id, in: world.id) == "先核对，再入账")
    #expect(team.people.map(\.role) == [.owner, .member] && team.people.map(\.devices) == [1, 2])
    #expect(team.people.map(\.isMe) == [false, true])
    #expect(team.devices.map(\.isThis) == [true, false] && team.devices.map(\.kind) == [.phone, .computer])
    #expect(team.devices[0].approvedBy == nil && team.devices[1].approvedBy == world.owner.id)

    // Nothing of it lies open on the disk.
    let paths = try #require(FileManager.default.subpaths(atPath: phone.folder.url.path))
    for path in paths {
      guard let data = try? Data(contentsOf: phone.folder.url.appending(path: path)) else { continue }
      for word in ["结算服务", "唐棠", "先核对"] { #expect(data.range(of: Data(word.utf8)) == nil) }
    }
  }

  /// The first of the five things to try again on a phone: a team that once withdrew something, and no network.
  @Test func withoutTheServerAllStaysAsItWas() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    _ = world.skill("评审清单", "两条两条看", id: setting.review)
    world.publish(.withdrawals, TeamWorld.list(TeamWorld.withdrawing(setting.review, version: 1, ofProject: false)))
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    #expect(team.newestResources.map(\.id.version).sorted() == [1, 2])
    #expect(team.projects.first?.uses?.map(\.resource) == [setting.rules])

    world.change { $0.isAway = true }
    world.pass(3600)
    var away = team
    away.reach = .unreached
    #expect(try await phone.look(sync) == away)
    #expect(await sync.check(again: world.id) == .unreached)
    let restarted = phone.start()
    #expect(await restarted.load() == [team])
    #expect(try await phone.look(restarted) == away)
    for resource in team.resources { #expect(await restarted.text(of: resource.id, in: world.id) != nil) }

    world.change { $0.isAway = false }
    let back = try await phone.look(restarted)
    var now = team
    now.readAt = world.time.date()
    #expect(back == now && world.now.alarms.isEmpty)
  }

  @Test func aPhoneThatIsNotApprovedReadsNoContent() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang, isApproved: false)
    let team = try await phone.look(phone.start())
    #expect(team.phone == .unapproved && team.projectCount == 1 && team.projects.isEmpty && team.resources.isEmpty)
    #expect(team.name == "支付组" && team.people.count == 2 && team.standing == .unapproved)
    #expect(!setting.world.now.asked.contains { $0.contains("envelopes") || $0.contains("/projects/") })
  }

  @Test func aTeamThatIsNotOpenIsOnlyGlancedAt() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    func asked(open: Bool = false) async throws -> [String] {
      world.change { $0.asked = [] }
      _ = try await phone.look(sync, open: open)
      return world.now.asked.map { String($0.split(separator: "/").last ?? "teams") }
    }
    #expect(try await asked().contains("members"))
    let glance = try await asked()
    #expect(glance.count == 5 && !glance.contains("members"))
    #expect(try await asked(open: true).contains("members"))
    // Anything new in its record, another project, or enough time.
    _ = world.join("何佳")
    #expect(try await asked().contains("members"))
    #expect(try await asked().count == 5)
    let other = world.project("对账", with: [tang])
    _ = try await asked()
    #expect(world.now.asked.contains { $0.contains(other) })
    #expect(try await asked().count == 5)
    world.pass(600)
    #expect(try await asked().contains("members"))
  }

  @Test func newContentTakesThePlaceOfOld() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    let before = try await phone.look(sync)
    world.publish(.project, TeamCBOR.fields([.text("结算平台")]), in: project)
    _ = world.skill("评审清单", "两条两条看", id: setting.review)
    let team = try await phone.look(sync)
    #expect(team.projects.first?.name == "结算平台")
    // The version in use stays to be read next to the newest one.
    let reviews = team.resources.filter { $0.id.resource == setting.review }
    #expect(reviews.map(\.id.version).sorted() == [1, 2])
    #expect(team.resources(in: team.projects[0])?.filter { $0.id.resource == setting.review }.map(\.id.version) == [1])
    #expect(try phone.files.names(of: phone.place).count { $0.hasPrefix("text-") } == 3)

    world.publish(.activations, TeamWorld.list(), in: project)
    let without = try await phone.look(sync)
    #expect(without.projects.first?.uses == [])
    #expect(without.resources.map(\.id.version).sorted() == [1, 2])
    #expect(try phone.files.names(of: phone.place).count { $0.hasPrefix("text-") } == 2)
    #expect(before.resources.count == 2)
  }

  @Test func onlyWhatWasMissingIsAskedForAgain() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    setting.world.change { $0.asked = [] }
    _ = try await phone.look(sync)
    #expect(!setting.world.now.asked.contains { $0.contains("versions") || $0.contains("resources/") })
    #expect(!setting.world.now.asked.contains { $0.contains("envelopes") })
  }

  // MARK: - Keys

  @Test func withoutItsKeyAProjectWaits() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang, handsOver: false)
    world.handOver(to: phone.device)
    let sync = phone.start()
    let waiting = try await phone.look(sync)
    #expect(waiting.projects.first?.key == .awaited && waiting.projects.first?.name == nil && waiting.pause == nil)
    #expect(waiting.projects.first?.members.count == 2 && waiting.projects.first?.pause == nil)
    // What it says of its repository and of what it uses is not known then, which is not the same as nothing.
    #expect(waiting.projects.first?.knowsRepository == false && waiting.projects.first?.uses == nil)
    #expect(waiting.resources.map(\.id.resource) == [setting.review])
    world.handOver(project, to: phone.device)
    let team = try await phone.look(sync)
    #expect(team.projects.first?.key == .here && team.projects.first?.name == "结算服务")
    #expect(try phone.keys?.projects[project]?.count == world.chain(project).keys.count - 1)
  }

  @Test func aKeyThatDoesNotOpenPausesWhatItIsFor() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang)
    let (id, epoch) = (TeamSuite.deviceID(phone.device.keys), world.chain(project).states.last!.epoch)
    let good = try #require(world.chain(project).envelopes[id]?[epoch])
    let wrong = Data(repeating: 1, count: 80)
    world.change { $0.chains[project]!.envelopes[id]![epoch] = [wrong] }
    let sync = phone.start()
    let team = try await phone.look(sync)
    #expect(team.projects.first?.key == .damaged && team.projects.first?.pause?.reason == "invalid_envelope")
    #expect(team.pause == nil && team.projects.first?.pause?.isConflict == false)
    #expect(world.now.alarms.compactMap { $0["projectId"]?.stringValue } == [project])

    // One that opens is enough, however many do not.
    world.change { $0.chains[project]!.envelopes[id]![epoch] = [wrong] + good }
    #expect(await sync.check(again: world.id) == .passed)
    let after = try #require(await sync.load().first)
    #expect(after.projects.first?.key == .here && after.projects.first?.name == "结算服务")
  }

  @Test func nothingIsOpenedWithAKeyThatCouldNotBeKept() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    let sync = phone.start()
    // The Keychain is locked by the time the keys come.
    let box = phone.box
    setting.world.change { $0.next["chain/from/0"] = { _ in box.trouble = errSecInteractionNotAllowed } }
    let team = try await phone.look(sync)
    #expect(team.projects.first?.name == nil && team.resources.isEmpty && team.readAt == nil && team.pause == nil)
    box.trouble = nil
    #expect(try await phone.look(sync).projects.first?.name == "结算服务")
  }

  @Test func whatCannotBeOpenedIsTriedAgainWithMoreKeys() async throws {
    let setting = Setting()
    let world = setting.world
    _ = world.join("何佳")
    let phone = try TestPhone(world, setting.tang, handsOver: false)
    world.handOver(setting.project, to: phone.device)
    let newest = world.chain().states.last!.epoch
    world.handOver(to: phone.device, epochs: [newest])
    let sync = phone.start()
    func tries() -> Int { world.now.asked.count { $0.hasSuffix("resources/\(setting.review)") } }
    let team = try await phone.look(sync)
    #expect(team.lacksOlderContent && !team.resources.contains { $0.id.resource == setting.review })
    #expect(team.pause == nil && team.readAt != nil)
    let first = tries()
    #expect(try await phone.look(sync).lacksOlderContent && tries() == first)
    // Somebody seals it again, which nothing tells.
    world.sealAgain(.resource, id: setting.review, version: 1)
    world.pass(600)
    let opened = try await phone.look(sync)
    #expect(!opened.lacksOlderContent && opened.resources.contains { $0.id.resource == setting.review })

    // An older key that comes later opens it at once.
    let other = try TestPhone(world, world.owner, handsOver: false)
    world.change { state in
      state.chains[nil]!.objects[Self.key(.resource, setting.review)]![1] = {
        var object = $0.objectValue!
        object["wraps"] = nil
        return .object(object)
      }(state.chains[nil]!.objects[Self.key(.resource, setting.review)]![1]!)
    }
    world.handOver(to: other.device, epochs: [newest])
    let owners = other.start()
    #expect(try await other.look(owners).lacksOlderContent)
    world.handOver(to: other.device)
    #expect(try await other.look(owners).resources.contains { $0.id.resource == setting.review })
  }

  // MARK: - Out of a team

  @Test(arguments: [403, 404])
  func whatAnswersInFrontOfTheServerTakesNothingAway(_ status: Int) async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    let kept = phone.box.items
    world.change { $0.front = .page(status) }
    let away = try await phone.look(sync)
    #expect(away.reach == .unreached && away.phone == .approved && away.projects == team.projects)

    // The list comes through without the team, and the record does not.
    world.change {
      $0.front = nil
      $0.instead = ["teams": .json(200, ["teams": []]), "chain/from/\($0.chains[nil]!.commits.count)": .page(status)]
    }
    #expect(try await phone.look(sync).reach == .unreached)
    #expect(phone.box.items == kept)
    world.change { $0.instead = [:] }
    let back = try await phone.look(sync)
    #expect(back.reach == .current && back.phone == .approved && back.projects == team.projects)
  }

  @Test func itTakesTheListAndTheRecordToBeOutOfATeam() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    let kept = phone.box.items
    let record = "chain/from/\(world.chain().commits.count)"
    world.change { $0.instead = ["teams": .json(200, ["teams": []])] }
    #expect(try await phone.look(sync).ending == nil)
    world.change { $0.instead = [record: .refusal(404, "not_found")] }
    let refused = try await phone.look(sync)
    #expect(refused.ending == nil && refused.reach == .unreached && phone.box.items == kept)

    world.change {
      $0.standing[tang.id] = nil; $0.instead = [:]
    }
    let team = try await phone.look(sync)
    var nothing = TeamDetail(id: world.id, name: "支付组")
    nothing.ending = TeamEnding(why: .removed, at: world.time.date())
    nothing.takesDigits = true
    #expect(team == nothing && team.standing == .ended)
    #expect(try phone.vault.read(.device, of: phone.place, as: TeamVault.Device.self) == nil && phone.keys == nil)
    #expect(try !phone.files.names(of: phone.place).contains { $0.hasPrefix("text-") })
    #expect(await phone.start().load() == [nothing])

    // Let in again, it starts from nothing.
    world.change { $0.standing[tang.id] = "active" }
    let again = try await phone.look(sync)
    #expect(again.ending == nil && again.phone == .unapproved && again.projects.isEmpty)
    world.change { $0.standing[tang.id] = nil }
    _ = try await phone.look(sync)
    await sync.remove(world.id)
    #expect(await sync.load().isEmpty)
    #expect(await phone.start().load().isEmpty)
  }

  @Test func theOwnerIsNeverOutOfTheirTeam() async throws {
    let world = TeamWorld()
    world.project("结算服务")
    let phone = try TestPhone(world, world.owner)
    let sync = phone.start()
    let team = try await phone.look(sync)
    let kept = phone.box.items
    world.change { ($0.standing, $0.isRestoring) = ([:], true) }
    let early = try await phone.look(sync)
    #expect(early.isRestoring && early.pause == nil && early.ending == nil && phone.box.items == kept)
    world.change { $0.isRestoring = false }
    let gone = try await phone.look(sync)
    #expect(gone.ending == nil && gone.pause?.reason == "team_missing" && gone.pause?.isConflict == true)
    #expect(!gone.isRestoring)
    #expect(gone.projects == team.projects && phone.box.items == kept)
    #expect(await sync.check(again: world.id) == .stillPaused)
    world.change { $0.standing[$0.chains[nil]!.states[0].owner.map(TeamIDs.text)!] = "active" }
    #expect(await sync.check(again: world.id) == .passed)
    #expect(await sync.load().first?.pause == nil)
  }

  @Test func aServerThatWentBackToABackupTakesNobodyOut() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let before = try await phone.look(sync)
    let kept = phone.box.items
    // The backup is from before this account came. Nothing follows until the server says what is going on.
    world.change {
      ($0.standing[tang.id], $0.isRestoring, $0.once["new team"]) = (nil, true, .refusal(429, "rate_limited"))
    }
    let unsure = try await phone.look(sync)
    #expect(unsure.ending == nil && unsure.reach == .unreached && phone.box.items == kept)
    world.pass(60)
    let waiting = try await phone.look(sync)
    #expect(waiting.isRestoring && waiting.ending == nil && waiting.pause == nil && waiting.reach == .current)
    #expect(waiting.projects == before.projects && phone.box.items == kept)
    #expect(world.now.asked.filter { $0 == "POST " }.count == 2)
    // It takes changes again before it has this team's record back, and does not say so then.
    world.change { $0.isRestoring = false }
    world.pass(6 * 86_400)
    let still = try await phone.look(phone.start())
    #expect(still.isRestoring && still.ending == nil && phone.box.items == kept)

    world.change { $0.standing[tang.id] = "active" }
    let after = try await phone.look(sync)
    #expect(!after.isRestoring && after.ending == nil && after.projects == before.projects)
    world.change { $0.standing[tang.id] = nil }
    #expect(try await phone.look(sync).ending?.why == .removed)
  }

  @Test func aWeekAfterARestoreTheServersWordCountsAgain() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.change { ($0.standing[tang.id], $0.isRestoring) = (nil, true) }
    #expect(try await phone.look(sync).isRestoring)
    world.change { $0.isRestoring = false }
    world.pass(8 * 86_400)
    #expect(try await phone.look(sync).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @Test func aRestoreCanBeTheFirstAnswerAboutATeam() async throws {
    let world = TeamWorld()
    let phone = try TestPhone(world, world.join("唐棠"), isApproved: false)
    let sync = phone.start()
    #expect(await sync.load().isEmpty)
    world.change { $0.once["chain/from/0"] = .refusal(409, "restore_replay_mode") }
    let waiting = try await phone.look(sync)
    #expect(waiting.isRestoring && waiting.reach == .current && waiting.ending == nil && waiting.pause == nil)
    #expect(waiting.name == world.now.name && waiting.readAt == nil && !world.now.asked.contains("POST "))
    #expect(await phone.start().load() == [waiting])
    let back = try await phone.look(sync)
    #expect(!back.isRestoring && back.reach == .current && back.ending == nil)
  }

  @Test(arguments: [(409, "team_conflict"), (503, "restore_replay_mode")])
  func onlyARestoreRefusalMeansToWait(_ status: Int, _ code: String) async throws {
    let world = TeamWorld()
    let phone = try TestPhone(world, world.owner)
    world.change { $0.once["chain/from/0"] = .refusal(status, code) }
    let team = try await phone.look(phone.start())
    #expect(!team.isRestoring && team.reach == .unreached && team.ending == nil)
  }

  @Test func oneTeamsRestoreDoesNotHideAnotherTeamsRemoval() async throws {
    let setting = Setting()
    let (active, restoring) = (setting.world, TeamWorld("会员组", number: 3))
    let phone = try TestPhone(active, setting.tang)
    let sync = phone.start(Self.server(active, restoring, for: setting.tang))
    restoring.change {
      $0.isRestoring = true
      $0.instead["chain/from/0"] = .refusal(409, "restore_replay_mode")
    }
    let request = active.ask(TeamSuite.generateDevice(), of: setting.tang)
    let team = try await phone.look(sync)
    #expect(!team.isRestoring && team.reach == .current && team.projects.map(\.id) == [setting.project])
    let device = try #require(team.waiting.first)
    try await sync.decline(device, in: active.id)
    #expect(active.request(request).status == "declined")

    active.change { $0.standing[setting.tang.id] = nil }
    await sync.refresh()
    let teams = await sync.load()
    let waiting = try #require(teams.first { $0.id == restoring.id })
    #expect(waiting.isRestoring && waiting.ending == nil && waiting.reach == .current)
    #expect(teams.first { $0.id == active.id }?.ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @Test(arguments: [(UInt64(1), TeamEnding.Why.removed), (2, .suspended), (3, .suspended)])
  func theRecordSaysHowItEnded(_ reason: UInt64, _ why: TeamEnding.Why) async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.remove(tang, reason: reason)
    world.change { $0.standing[tang.id] = "active" }
    let team = try await phone.look(sync)
    #expect(team.ending?.why == why && team.projects.isEmpty)
    #expect(try phone.keys == nil)
  }

  @Test func aPhoneThatIsRevokedForgetsTheTeam() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.revoke(phone.device, by: tang.device)
    #expect(try await phone.look(sync).ending?.why == .revoked)
    #expect(try phone.vault.read(.device, of: phone.place, as: TeamVault.Device.self) == nil && phone.keys == nil)
    // The account is still in the team. It says so until somebody starts over.
    #expect(try await phone.look(sync).ending?.why == .revoked)
    await sync.startOver(world.id)
    let team = try await phone.look(sync)
    #expect(team.ending == nil && team.phone == .unapproved && team.projectCount == 1)
  }

  @Test func whoeverIsRevokedAndThenRemovedIsToldSo() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    world.revoke(phone.device, by: tang.device)
    #expect(try await phone.look(sync).ending?.why == .revoked)
    world.remove(tang)
    #expect(try await phone.look(sync).ending?.why == .removed)
  }

  @Test func aRecordWithoutThisPhoneIsNoProof() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang, isApproved: false)
    try phone.vault.write(TeamVault.Device(phone.device), as: .device, of: phone.place)
    let kept = phone.box.items
    let team = try await phone.look(phone.start())
    #expect(team.ending == nil && team.pause?.reason == "device_missing" && team.pause?.isConflict == true)
    for (name, item) in kept { #expect(phone.box.items[name] == item) }
  }

  @Test func whatCannotBeForgottenYetIsTriedAgain() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.revoke(phone.device, by: tang.device)
    phone.box.trouble = errSecInteractionNotAllowed
    // Saying that the keys are gone while they are not would leave them here for good.
    #expect(try await phone.look(sync).ending == nil)
    phone.box.trouble = nil
    #expect(try phone.keys != nil)
    #expect(try await phone.look(sync).ending?.why == .revoked)
    #expect(try phone.keys == nil)
  }

  @Test func aProjectIsForgottenOnceTheServerSaysSoTwice() async throws {
    let setting = Setting()
    let (world, tang, project) = (setting.world, setting.tang, setting.project)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    let text = try #require(team.resources.first { $0.id.project == project }).id
    let record = "projects/\(project)/chain/from/\(world.chain(project).commits.count)"
    world.change { $0.instead = ["/projects": .json(200, ["projects": []]), record: .page(404)] }
    #expect(try await phone.look(sync).projects.count == 1)
    world.change { ($0.instead, $0.isRestoring) = ([:], true) }
    world.commit([.projectRevoke(account: tang.account, reason: 1)], in: project)
    #expect(try await phone.look(sync).projects.count == 1)
    #expect(try phone.keys?.projects[project] != nil)

    world.change { $0.isRestoring = false }
    let without = try await phone.look(sync)
    #expect(without.projects.isEmpty && without.projectCount == 0 && without.pause == nil)
    #expect(without.resources.map(\.id.resource) == [setting.review])
    #expect(try phone.keys?.projects[project] == nil && phone.keys?.team.isEmpty == false)
    #expect(await sync.text(of: text, in: world.id) == nil)
    // It is not asked for over and over, and comes back as a whole.
    world.change { $0.asked = [] }
    _ = try await phone.look(sync)
    #expect(!world.now.asked.contains { $0.contains(project) })
    world.commit([.projectGrant(account: tang.account, role: 2)], in: project)
    #expect(try await phone.look(sync).projects.count == 1)
  }

  @Test func whoeverLedAProjectKeepsItsKeys() async throws {
    let setting = Setting()
    let (world, tang, project) = (setting.world, setting.tang, setting.project)
    world.commit([.projectGrant(account: tang.account, role: 1)], in: project)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    #expect(try await phone.look(sync).projects.first?.isLead == true)
    world.commit([.projectRevoke(account: tang.account, reason: 1)], in: project)
    #expect(try await phone.look(sync).projects.isEmpty)
    #expect(try phone.keys?.projects[project]?.isEmpty == false)
  }

  @Test func aServerThatWentBackWithoutSayingSoTakesNoProject() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let backup = world.now
    let project = backup.projects[1]
    // This account came to the project after the backup, and then somebody else to the team.
    world.commit([.projectGrant(account: tang.account, role: 2)], in: project)
    world.sealAgain(.project, id: project, version: 1, in: project)
    _ = world.join("何佳")
    let now = world.now
    let sync = phone.start()
    let team = try await phone.look(sync)
    #expect(team.projects.map(\.name) == ["结算服务", "收银台"] && team.projects.map(\.key) == [.here, .here])
    let kept = phone.box.items

    world.change { $0 = backup }
    for sync in [sync, phone.start()] {
      let back = try await phone.look(sync)
      #expect(back == team && phone.box.items == kept)
    }
    // Whatever this phone signed would go on from a record that the server does not have.
    await #expect(throws: TeamObstacle.unreached) { try await sync.revoke([tang.device.name], in: world.id) }
    #expect(world.now.sent.isEmpty)

    // Once all of it is there again, the phone goes on with the keys it has.
    world.change { $0 = now }
    world.publish(.project, TeamCBOR.fields([.text("收银平台")]), in: project)
    #expect(try await phone.look(sync).projects.map(\.name) == ["结算服务", "收银平台"])
    #expect(phone.box.items == kept)
  }

  // MARK: - Pausing

  @Test func aCommitThatDoesNotPassPausesTheTeam() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let before = try await phone.look(sync)
    _ = world.join("何佳")
    let right = world.now.chains
    world.change { state in
      let last = state.chains[nil]!.commits.count - 1
      state.chains[nil]!.commits[last].signature = state.chains[nil]!.commits[0].signature
    }
    let team = try await phone.look(sync)
    let pause = try #require(team.pause)
    #expect(pause.reason == "invalid_signature" && !pause.isConflict && team.standing == .paused)
    #expect(
      team.details(of: pause) == """
        Time: \(world.time.date().ISO8601Format())
        Team: \(world.id)
        Reason: invalid_signature
        """)
    #expect(team.projects == before.projects && team.people == before.people && team.readAt == before.readAt)
    for resource in team.resources { #expect(await sync.text(of: resource.id, in: world.id) != nil) }
    // It has stood since then, however often it is looked at.
    world.pass(60)
    #expect(try await phone.look(sync).pause == team.pause)
    // The server is told once, and of nothing but the reason and the place in the record.
    #expect(await sync.check(again: world.id) == .stillPaused)
    let alarm = try #require(world.now.alarms.first)
    #expect(world.now.alarms.count == 1 && alarm["reasonCode"]?.stringValue == "invalid_signature")
    #expect(Set(alarm.objectValue!.keys) == ["reasonCode", "seq", "hash"])
    #expect(alarm["seq"]?.intValue == right[nil]!.commits.count - 2)

    // What comes next is right, and it still takes a check of all of it to go on, also after a restart.
    world.change { $0.chains = right }
    world.pass(60)
    let restarted = phone.start()
    let still = try await phone.look(restarted)
    #expect(still.pause == team.pause && still.people.count == 2)
    #expect(await restarted.check(again: world.id) == .passed)
    let after = try #require(await restarted.load().first)
    #expect(after.pause == nil && after.people.count == 3 && after.projects == before.projects)
  }

  /// The other record is as long as the one here, shorter, and longer.
  @Test(arguments: [2, 1, 3])
  func anotherRecordThanBeforePausesTheTeam(_ others: Int) async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let earlier = world.now.chains
    for name in ["何佳", "周一"] { _ = world.join(name) }
    let right = world.now.chains
    let sync = phone.start()
    let before = try await phone.look(sync)
    // The server goes on from an older copy of its own. Without anything new it is only behind.
    world.change { $0.chains = earlier }
    #expect(try await phone.look(sync).pause == nil)
    for name in ["陈默", "周二", "周三"].prefix(others) { _ = world.join(name) }
    let team = try await phone.look(sync)
    #expect(team.pause?.reason == "chain_conflict" && team.pause?.isConflict == true)
    #expect(team.people == before.people && team.projects == before.projects)
    // Read from its first commit on, that record passes by itself. It is still another one.
    #expect(await sync.check(again: world.id) == .stillPaused)
    #expect(await sync.load().first?.pause == team.pause)
    world.change { $0.chains = right }
    #expect(await sync.check(again: world.id) == .passed)
  }

  @Test func anotherRecordOfAProjectPausesTheProject() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang)
    let earlier = world.now.chains
    let about = TeamCBOR.fields([.text("结算服务"), .text("每周的结算")])
    world.publish(.project, about, in: project)
    let sync = phone.start()
    #expect(try await phone.look(sync).projects.first?.pause == nil)
    world.change { $0.chains = earlier }
    #expect(try await phone.look(sync).projects.first?.pause == nil)
    world.publish(.project, about, in: project)
    let team = try await phone.look(sync)
    #expect(team.pause == nil && team.projects.first?.pause?.reason == "chain_conflict")
  }

  /// The server has less of the paused record than this phone, which is the same as far as it goes.
  @Test(arguments: [false, true]) func aCheckWaitsForAServerThatIsBehind(_ isOfProject: Bool) async throws {
    let setting = Setting()
    let (world, project) = (setting.world, isOfProject ? setting.project : nil)
    func change(_ name: String) {
      if let project {
        world.publish(.project, TeamCBOR.fields([.text(name)]), in: project)
      } else {
        _ = world.join(name)
      }
    }
    let phone = try TestPhone(world, setting.tang)
    let earlier = world.now.chains
    change("何佳")
    let sync = phone.start()
    _ = try await phone.look(sync)
    change("周一")
    let right = world.now.chains
    world.change { state in
      let last = state.chains[project]!.commits.count - 1
      state.chains[project]!.commits[last].signature = state.chains[project]!.commits[0].signature
    }
    let team = try await phone.look(sync)
    #expect((isOfProject ? team.projects.first?.pause : team.pause)?.reason == "invalid_signature")

    // That tells nothing of what the record was paused for, and nothing in it is wrong.
    world.change { $0.chains = earlier }
    for sync in [sync, phone.start()] {
      #expect(await sync.check(again: world.id) == .unreached)
      #expect(await sync.load().first == team)
    }
    #expect(world.now.alarms.map { $0["reasonCode"]?.stringValue } == ["invalid_signature"])
    world.change { $0.chains = right }
    #expect(await sync.check(again: world.id) == .passed)
  }

  @Test func aCheckTakesAllOfTheRecord() async throws {
    let setting = Setting()
    let world = setting.world
    let phone = try TestPhone(world, setting.tang)
    _ = try await phone.look(phone.start())
    try phone.damage("record")
    // Nothing else refers to it, so only the end that the server names tells that it is missing.
    _ = world.join("何佳")
    let sync = phone.start()
    world.change { $0.withheld = 1 }
    #expect(await sync.check(again: world.id) == .stillPaused)
    #expect(await sync.load().first?.pause?.reason == "chain_conflict")
    world.change { $0.withheld = 0 }
    #expect(await sync.check(again: world.id) == .passed)
  }

  @Test func newReceiptKeysAreLookedUp() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.change { state in
      state.olderReceiptKeys.append(state.receiptKey.publicKey.rawRepresentation)
      state.receiptKey = Curve25519.Signing.PrivateKey()
      state.isNameless = true
    }
    _ = world.join("何佳")
    // It cannot say who it is just now, which proves nothing.
    let away = try await phone.look(sync)
    #expect(away.pause == nil && away.reach == .unreached && away.people.count == 2)
    world.change { $0.isNameless = false }
    let team = try await phone.look(sync)
    #expect(team.pause == nil && team.people.count == 3)
    #expect(await sync.check(again: world.id) == .passed)

    // A key it never names is another matter.
    let named = world.now.receiptKey
    world.change { $0.receiptKey = Curve25519.Signing.PrivateKey() }
    _ = world.join("陈默")
    world.change { $0.receiptKey = named }
    let paused = try await phone.look(sync)
    #expect(paused.pause?.reason == "invalid_receipt" && paused.people.count == 3)
  }

  @Test func aCommitMadeInBetweenIsNoFault() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    let owner = world.owner
    let (he, device) = (TeamIDs.bytes(TeamWorld.id(901))!, TeamSuite.generateDevice())
    let record = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change { state in
      state.asked = []
      // Right after the phone has read the record of the team.
      state.next[record] = { state in
        state.commit(
          [
            .memberJoin(account: he),
            .addDevice(account: he, keys: device.keys, kind: 1, method: 4, request: TeamIDs.bytes(TeamWorld.id(902))!),
          ], by: owner.device)
        state.publish(
          .project, id: project, TeamCBOR.fields([.text("结算平台")]), in: project, by: owner.device)
      }
    }
    let team = try await phone.look(sync)
    #expect(team.projects.first?.name == "结算平台" && team.projects.first?.pause == nil && team.pause == nil)
    #expect(team.readAt == world.time.date() && world.now.asked.count { $0.hasSuffix(record) } == 2)
  }

  @Test func aRecordThatIsKeptBackPausesTheProject() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    _ = world.join("何佳")
    world.publish(.project, TeamCBOR.fields([.text("结算平台")]), in: project)
    world.change { $0.withheld = 1 }
    let team = try await phone.look(sync)
    #expect(team.pause == nil && team.projects.first?.pause?.reason == "sync_required")
    #expect(team.projects.first?.name == "结算服务")
    // Nothing that came was wrong.
    #expect(world.now.alarms.isEmpty)
    world.change { $0.withheld = 0 }
    #expect(await sync.check(again: world.id) == .passed)
    #expect(await sync.load().first?.projects.first?.name == "结算平台")
  }

  @Test func aProjectIsShownWhenItsRecordNeverPassed() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let right = world.chain(project).commits[0].signature
    world.change { $0.chains[project]!.commits[0].signature = $0.chains[nil]!.commits[0].signature }
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    let shown = try #require(team.projects.first)
    #expect(team.projects.count == 1 && team.projectCount == 1 && shown.id == project && shown.name == nil)
    #expect(shown.pause?.reason == "invalid_signature" && team.pause == nil)
    // Nothing is said of what was not read.
    #expect(shown.members.isEmpty && !shown.knowsRepository && shown.uses == nil)

    world.change { $0.chains[project]!.commits[0].signature = right }
    #expect(await sync.check(again: world.id) == .passed)
    #expect(await sync.load().first?.projects.map(\.name) == ["结算服务"])
  }

  @Test func aPublishedTextTheServerDoesNotHavePausesTheProject() async throws {
    let setting = Setting()
    let (world, project) = (setting.world, setting.project)
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    let path = "projects/\(project)/versions/1"
    world.change { $0.instead[path] = .page(404) }
    let away = try await phone.look(sync)
    #expect(away.projects.first?.name == nil && away.projects.first?.pause == nil && away.readAt == nil)

    // Whoever is not in the project any more hears the same of its record.
    let record = "projects/\(project)/chain/from/\(world.chain(project).commits.count)"
    let refusal = TeamWorld.Answer.refusal(404, "not_found")
    world.change { state in
      state.instead[path] = refusal
      state.next[record] = { $0.instead[record] = refusal }
    }
    #expect(try await phone.look(sync).projects.first?.pause == nil)
    world.change { $0.instead[record] = nil }
    let team = try await phone.look(sync)
    #expect(team.projects.first?.pause?.reason == "invalid_object" && team.pause == nil)
    #expect(world.now.alarms.map { $0["reasonCode"]?.stringValue } == ["invalid_object"])
    #expect(world.now.alarms.first?["projectId"]?.stringValue == project)
    // Only that project stops.
    _ = world.skill("评审清单", "两条两条看", id: setting.review)
    #expect(try await phone.look(sync).newestResources.contains { $0.id.version == 2 })
  }

  @Test func aTextThatDoesNotPassPausesTheTeam() async throws {
    let setting = Setting()
    let world = setting.world
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    let before = try await phone.look(sync)
    let new = world.skill("记账口径", "按天")
    let key = Self.key(.resource, new)
    let right = world.chain().objects[key]!
    world.change { state in
      var object = right[1]!.objectValue!
      object["signature"] = .string(state.chains[nil]!.commits[0].signature)
      state.chains[nil]!.objects[key]![1] = .object(object)
    }
    let team = try await phone.look(sync)
    #expect(team.pause?.reason == "invalid_signature" && team.resources == before.resources)
    world.change { $0.chains[nil]!.objects[key] = right }
    #expect(await sync.check(again: world.id) == .passed)
    #expect(await sync.load().first?.resources.contains { $0.name == "记账口径" } == true)
  }

  @Test func anOlderVersionThanSeenIsAskedForTwice() async throws {
    let setting = Setting()
    let (world, review) = (setting.world, setting.review)
    let first = try #require(world.chain().objects[Self.key(.resource, review)]?[1])
    _ = world.skill("评审清单", "两条两条看", id: review)
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    _ = world.skill("评审清单", "三条三条看", id: review)
    // Something on the way answers with what it had kept.
    world.change { $0.once["resources/\(review)"] = .json(200, first) }
    let team = try await phone.look(sync)
    #expect(team.pause == nil && team.newestResources.contains { $0.id.resource == review && $0.id.version == 3 })
    _ = world.skill("评审清单", "四条四条看", id: review)
    world.change { $0.instead["resources/\(review)"] = .json(200, first) }
    let back = try await phone.look(sync)
    #expect(back.pause?.reason == "chain_conflict" && back.newestResources == team.newestResources)
    #expect(await sync.check(again: world.id) == .stillPaused)
    world.change { $0.instead = [:] }
    #expect(await sync.check(again: world.id) == .passed)
  }

  @Test func aListThatGoesBackIsNotedAsWell() async throws {
    let setting = Setting()
    let (world, review) = (setting.world, setting.review)
    let key = Self.key(.resource, review)
    let first = world.chain().objects[key]!
    _ = world.skill("评审清单", "两条两条看", id: review)
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    // Both versions are here, the older one for the project that uses it.
    #expect(try await phone.look(sync).resources.count == 3)
    world.change { $0.chains[nil]!.objects[key] = first }
    #expect(try await phone.look(sync).pause?.reason == "chain_conflict")
  }

  @Test func onlyTheVeryTextAProjectNamesIsInUse() async throws {
    let world = TeamWorld()
    let tang = world.join("唐棠")
    let project = world.project("结算服务", with: [tang])
    let before = world.now.chains
    let skill = world.skill("口径", "先核对，再入账")
    let key = Self.key(.resource, skill)
    let first = world.chain().objects[key]!
    // The same version once more, with another text.
    world.change { $0.chains = before }
    _ = world.skill("口径", "先入账，再核对", id: skill)
    world.publish(.activations, TeamWorld.list(world.using(skill, version: 1)), in: project)
    world.change { $0.chains[nil]!.objects[key] = first }
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    let read = try #require(team.projects.first)
    #expect(read.uses?.count == 1 && team.resources(in: read) == [] && team.unverified == 1 && team.pause == nil)
    #expect(try await phone.look(sync).unverified == 1)
  }

  @Test func whatIsSavedAndDoesNotOpenPausesTheTeam() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    let team = try await phone.look(phone.start())
    try phone.damage("record")
    let sync = phone.start()
    let damaged = try #require(await sync.load().first)
    #expect(damaged.pause?.reason == "state_damaged" && damaged.projects.map(\.name) == ["结算服务"])
    #expect(try await phone.look(sync).pause != nil)
    #expect(await sync.check(again: setting.world.id) == .passed)
    #expect(await sync.load().first?.projects == team.projects)

    // A newer or older app may word it in another way, which is no damage.
    try phone.files.write(["?"], as: "state", of: phone.place, key: phone.vault.cacheKey(of: phone.place))
    let other = phone.start()
    #expect(await other.load().first?.pause == nil)
    #expect(try await phone.look(other).projects.map(\.name) == ["结算服务"])
  }

  @Test func filesWithoutTheirKeysAreNoDamage() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    _ = try await phone.look(phone.start())
    // A new phone that was set up from this one has its files, and none of its keys.
    phone.box.items = [:]
    let sync = phone.start()
    var unknown = TeamDetail(id: setting.world.id)
    unknown.wasApproved = true
    #expect(await sync.load() == [unknown])
    let team = try await phone.look(sync)
    #expect(team.phone == .unapproved && team.pause == nil && team.ending == nil && team.projectCount == 1)
  }

  @Test func anAlarmWaitsForTheServer() async throws {
    let setting = Setting()
    let world = setting.world
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    _ = world.join("何佳")
    world.change { state in
      state.chains[nil]!.commits[state.chains[nil]!.commits.count - 1].signature =
        state.chains[nil]!.commits[0].signature
      state.instead["security-alarms"] = .refusal(429, "rate_limited")
    }
    _ = try await phone.look(sync)
    #expect(world.now.alarms.isEmpty)
    world.change { $0.instead = [:] }
    _ = try await phone.look(phone.start())
    #expect(world.now.alarms.count == 1)
  }

  // MARK: - Devices that wait

  @Test func onlyRequestsThisAccountMayAnswerAreShown() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let chen = TeamWorld.Person(id: TeamWorld.id(901), name: "陈默", devices: [])
    let owners = world.ask(TeamSuite.generateDevice(), of: world.owner, kind: 1, model: "MacBook Pro")
    let tangs = world.ask(TeamSuite.generateDevice(), of: tang)
    let newcomers = world.ask(TeamSuite.generateDevice(), of: chen)
    let phone = try TestPhone(world, world.owner)
    let sync = phone.start()
    let team = try await phone.look(sync)
    #expect(team.waiting.map(\.id) == [owners, newcomers] && team.standing == .devicesWaiting(2))
    #expect(team.waiting.map(\.isMine) == [true, false] && team.waiting.map(\.kind) == [.computer, .phone])
    #expect(team.waiting.map(\.model) == ["MacBook Pro", "iPhone 15"] && team.names[chen.id] == "陈默")
    #expect(team.waiting[0].askedAt == Date(timeIntervalSince1970: TimeInterval(TeamWorld.start)))
    let other = try TestPhone(world, tang)
    #expect(try await other.look(other.start()).waiting.map(\.id) == [tangs])

    // One that does not prove whose it is counts, and is not shown.
    world.change { $0.requests[2].account = tang.id }
    let refused = try await phone.look(sync)
    #expect(refused.waiting.map(\.id) == [owners] && refused.unverified == 1 && refused.pause == nil)
    world.pass(48 * 3600)
    #expect(try await phone.look(sync).waiting.isEmpty)
  }

  /// Whatever the server shows them.
  @Test func nobodySeesRequestsTheyHaveNoSayIn() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let chen = TeamWorld.Person(id: TeamWorld.id(901), name: "陈默", devices: [])
    let request = world.ask(TeamSuite.generateDevice(), of: chen)
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    world.change { $0.listsAll = true }
    #expect(try await phone.look(sync).waiting.isEmpty)
    world.commit([.memberRole(account: tang.account, role: 1)])
    #expect(try await phone.look(sync).waiting.map(\.id) == [request])
    // Nobody but the owner lets the owner in, also when there is no device of theirs left.
    world.ask(TeamSuite.generateDevice(), of: world.owner)
    world.revoke(world.owner.device)
    let team = try await phone.look(sync)
    #expect(team.waiting.map(\.id) == [request] && team.unverified == 0 && team.pause == nil)
  }

  /// The server lists a request in a way that the device that asks never signed.
  @Test(arguments: ["requestId", "deviceId", "kind", "server", "team"])
  func whatADeviceSignedIsWhatIsShown(part: String) async throws {
    let setting = Setting()
    let world = setting.world
    let device = TeamSuite.generateDevice()
    let request = world.ask(device, of: world.owner)
    let phone = try TestPhone(world, world.owner)
    let sync = phone.start()
    #expect(try await phone.look(sync).waiting.map(\.id) == [request])
    world.change { state in
      let other = TeamIDs.bytes(TeamWorld.id(7))!
      switch part {
      case "server": state.replace(request, keys: device.keys, seed: device.signSeed, instance: other)
      case "team": state.replace(request, keys: device.keys, seed: device.signSeed, team: other)
      default: state.overwritten[part] = part == "kind" ? 1 : .string(TeamWorld.id(7))
      }
    }
    let team = try await phone.look(sync)
    #expect(team.waiting.isEmpty && team.unverified == 1)
  }

  @Test func whatSomebodyElseAnsweredIsHandled() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    world.commit([.memberRole(account: tang.account, role: 1)])
    let phone = try TestPhone(world, world.owner)
    let sync = phone.start()
    let (one, two) = (TeamSuite.generateDevice(), TeamSuite.generateDevice())
    let chen = TeamWorld.Person(id: TeamWorld.id(901), name: "陈默", devices: [one])
    let zhou = TeamWorld.Person(id: TeamWorld.id(902), name: "周一", devices: [two])
    let (first, second) = (world.ask(one, of: chen), world.ask(two, of: zhou))
    #expect(try await phone.look(sync).waiting.count == 2)
    // Withdrawn by whoever asked, or answered by a commit that this look does not have yet.
    let rows = world.now.requests
    world.change { $0.requests = [] }
    let without = try await phone.look(sync)
    #expect(without.waiting.isEmpty && without.handled.isEmpty)
    world.change { $0.requests = rows }
    world.approve(first, by: tang.device, method: 4)
    let team = try await phone.look(sync)
    #expect(team.waiting.map(\.id) == [second] && team.handled.map(\.id) == [first])
    #expect(team.handled[0].isApproved && team.handled[0].by == tang.id && team.handled[0].account == chen.id)
    #expect(try await phone.look(phone.start()).handled == team.handled)
  }

  // MARK: - Notices

  @Test func everybodyIsToldOnceThatSomebodysDevicesWereReplaced() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let he = world.join("何佳")
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    #expect(try await phone.look(sync).notices.isEmpty)
    world.revoke(he.device)
    world.add(TeamSuite.generateDevice(), of: he, method: 4, by: world.owner.device)
    let notice = try #require(try await phone.look(sync).notices.first)
    #expect(notice.what == .replacedDevices(account: he.id) && !notice.isRead)
    await sync.dismiss(notice.id, in: world.id)
    let after = try await phone.look(phone.start())
    #expect(after.notices.map(\.id) == [notice.id] && after.notices[0].isRead && after.names[he.id] == "何佳")
    // It is nothing to whoever came later.
    let late = try TestPhone(world, world.join("陈默"))
    #expect(try await late.look(late.start()).notices.isEmpty)
  }

  @Test func everybodyIsToldWhenTheCompanyNamesAnotherOwner() async throws {
    let world = TeamWorld(recovery: 2)
    let (tang, he) = (world.join("唐棠"), world.join("何佳"))
    let phone = try TestPhone(world, tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    let owner = world.owner
    world.recover(for: he)
    let team = try await phone.look(sync)
    #expect(team.notices.map(\.what) == [.recoveredOwner(from: owner.id, to: he.id)])
    #expect(team.person(he.id)?.role == .owner && team.person(owner.id)?.role == .member)
  }

  @Test func itSaysHowTheListCame() async throws {
    let setting = Setting()
    let world = setting.world
    let sync = try TestPhone(world, setting.tang).start()
    // Whoever asks while others wait gets the same answer.
    async let one = sync.refresh()
    async let two = sync.refresh()
    #expect(await [one, two] == [.read, .read])
    world.change { $0.isAway = true }
    #expect(await sync.refresh() == .unreached)
    world.change { $0.front = .page(404) }
    #expect(await sync.refresh() == .unreached)
    world.change { ($0.front, $0.instead) = (nil, ["teams": .refusal(404, "not_found")]) }
    #expect(await sync.refresh() == .refused)
    world.change { $0.access = .signedOut }
    #expect(await sync.refresh() == .signInNeeded)
    #expect(await sync.load().count == 1)
    await sync.end()
    #expect(await sync.refresh() == .unreached)
  }

  @Test func whatCouldNotBeSavedIsSavedLater() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    let folder = phone.folder.url.appending(path: phone.place.server)
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o500])
    let sync = phone.start()
    _ = try await phone.look(sync)
    #expect(await phone.start().load().isEmpty)
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
    let team = try await phone.look(sync)
    #expect(await phone.start().load() == [team])
  }

  // MARK: - Several teams

  /// A server where `person` is in both teams, the first of which comes first in their list.
  private static func server(
    _ first: TeamWorld, _ second: TeamWorld, for person: TeamWorld.Person, firstPage: Gate? = nil
  ) -> TeamServer {
    second.change { ($0.people[person.id], $0.standing[person.id]) = (person, "active") }
    let request = TeamIDs.bytes(TeamWorld.id(99))!
    second.commit([
      .memberJoin(account: person.account),
      .addDevice(account: person.account, keys: person.device.keys, kind: 1, method: 4, request: request),
    ])
    let keys = second.receiptKeys
    first.change { $0.olderReceiptKeys = keys }
    let fetch: AccountService.Fetch = { request in
      let path = request.url!.path()
      guard request.httpMethod == "GET", path.hasSuffix("/teams") else {
        let answer = try await (path.contains(second.id) ? second : first).fetch(request)
        if path.hasSuffix("/chain/from/0") { await firstPage?.wait() }
        return answer
      }
      let lists = [try await first.fetch(request), try await second.fetch(request)]
      var teams: [JSONValue] = []
      for (list, _) in lists {
        if case .array(let rows)? = try JSONDecoder().decode(JSONValue.self, from: list)["teams"] { teams += rows }
      }
      return (try JSONEncoder().encode(["teams": .array(teams)] as JSONValue), lists[0].1)
    }
    return TeamServer(base: TeamWorld.url, fetch: fetch) { _ in .token(person.id) }
  }

  @Test func onlyTheRestoringTeamWaitsTenMinutesBetweenAutomaticReads() async throws {
    let setting = Setting()
    let (active, restoring) = (setting.world, TeamWorld("Maps", number: 3))
    let phone = try TestPhone(active, setting.tang)
    let sync = phone.start(Self.server(active, restoring, for: setting.tang))
    restoring.change { $0.instead["chain/from/0"] = .refusal(409, "restore_replay_mode") }
    await sync.refresh(open: restoring.id)
    // An inconclusive manual read must not cancel the original ten-minute wait.
    restoring.change { $0.once["chain/from/0"] = .nothing }
    await sync.refresh(open: restoring.id)
    #expect(await sync.load().first { $0.id == restoring.id }?.reach == .unreached)
    for minute in 1...10 {
      active.pass(60)
      active.change { $0.asked = [] }
      restoring.change { $0.asked = [] }
      await sync.refresh(open: restoring.id, timed: true)
      #expect(active.now.asked.contains { $0.contains("/chain/from/") })
      #expect(restoring.now.asked.contains { $0.contains("/chain/from/") } == (minute == 10))
    }

    // A refresh from the user or a change notification goes through right away.
    restoring.change { $0.instead = [:] }
    await sync.refresh(open: restoring.id)
    let back = try #require(await sync.load().first { $0.id == restoring.id })
    #expect(!back.isRestoring && back.readAt != nil)
    active.pass(60)
    restoring.change { $0.asked = [] }
    await sync.refresh(timed: true)
    #expect(restoring.now.asked.contains { $0.contains("/chain/from/") })
  }

  @Test func aTeamThatIsNotAskedForAnyMoreIsNotOutOfReach() async throws {
    let setting = Setting()
    let (first, second) = (setting.world, TeamWorld("会员组", number: 3))
    let phone = try TestPhone(first, setting.tang)
    let sync = phone.start(Self.server(first, second, for: setting.tang))
    // The texts of the first team take all that is asked for in one go.
    let rows = (1000..<1100).map { ["id": .string(TeamWorld.id($0)), "kind": 1, "version": 1] as JSONValue }
    first.change { $0.instead["resources"] = .json(200, ["resources": .array(rows)]) }
    #expect(await sync.refresh(open: first.id) == .read)
    let teams = await sync.load()
    #expect(teams.map(\.reach) == [.current, .current] && teams.last?.readAt == nil)
    #expect(second.now.asked == ["GET "])
    first.change { $0.instead = [:] }
    _ = try await phone.look(sync)
    #expect(await sync.load().map { $0.readAt != nil } == [true, true])
  }

  @Test(arguments: [TeamObstacle.differs, .paused, .mismatch])
  func anUpdateKeepsTheResultOfACompletedCheck(_ result: TeamObstacle) async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    let sync = phone.start()
    let window = sync.requests.window
    let team = setting.world.id
    await #expect(throws: result) {
      try await sync.tryInTurn(team) { () async throws(TeamObstacle) -> Void in
        window.requireUpdate(for: team)
        throw result
      }
    }
    #expect(sync.requiresUpdate(team))
  }

  @Test func anUpdateLeavesTheExistingPauseInPlace() throws {
    var team = TeamDetail(id: "team")
    team.reach = .unreached
    team.pause = TeamPause(.damaged, since: Date(timeIntervalSince1970: 100))
    let saved = team
    team.requiresUpdate = true
    #expect(team.standing == .paused)
    let data = try JSONEncoder().encode(team)
    #expect(try JSONDecoder().decode(TeamDetail.self, from: data) == saved)
  }

  @Test(arguments: ["teams", "members", "resources"])
  func anUpdateKeepsCheckedContentAndDoesNotRepeat(_ path: String) async throws {
    let setting = Setting()
    let world = setting.world
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    let before = try await phone.look(sync)
    let keys = try phone.keys
    world.change { $0.once[path] = .refusal(426, "client_upgrade_required") }
    let stopped = try await phone.look(sync)
    #expect(stopped.requiresUpdate && stopped.pause == nil && stopped.ending == nil)
    #expect(stopped.resources == before.resources && stopped.projects == before.projects)
    let kept = try phone.keys
    #expect(kept != nil && kept == keys)
    for resource in before.resources { #expect(await sync.text(of: resource.id, in: world.id) != nil) }
    world.change { $0.asked = [] }
    await sync.refresh(open: world.id, timed: true)
    await sync.check(again: world.id)
    #expect(world.now.asked == (path == "teams" ? [] : ["GET "]))
    #expect(world.now.alarms.isEmpty)
    await sync.end()
    let restarted = phone.start()
    #expect(try await phone.look(restarted) == before)
    #expect(!world.now.asked.isEmpty)
  }

  @Test func timedListFindsAnotherTeamAfterInviteRequiresUpdate() async throws {
    let first = TeamWorld()
    var person = first.somebody("River")
    person.devices = [TeamSuite.generateDevice()]
    let phone = try TestPhone(first, person, isApproved: false)
    let second = TeamWorld("Maps", number: 3)
    let sync = phone.start(Self.server(first, second, for: person))
    let invitation = try #require(TeamInvitation(first.invite(person).app))
    let preview = try await sync.preview(invitation)
    first.change { $0.once["claim"] = .refusal(426, "client_upgrade_required") }
    await #expect(throws: TeamObstacle.updateRequired) {
      try await sync.join(invitation, as: preview, model: "iPhone")
    }
    #expect(await sync.load().isEmpty)
    first.change { $0.asked = [] }
    await sync.refresh(timed: true)
    #expect(first.now.asked == ["GET "])
    #expect(await sync.load().map(\.id) == [second.id])
  }

  @Test func anUpdateForOneTeamDoesNotStopAnother() async throws {
    let setting = Setting()
    let (first, second) = (setting.world, TeamWorld("Maps", number: 3))
    let phone = try TestPhone(first, setting.tang)
    let sync = phone.start(Self.server(first, second, for: setting.tang))
    first.change { $0.once["chain/from/0"] = .refusal(426, "client_upgrade_required") }
    await sync.refresh(open: first.id)
    first.change { $0.asked = [] }
    _ = second.join("River")
    await sync.refresh(open: first.id, timed: true)
    let teams = await sync.load()
    #expect(teams.first?.requiresUpdate == true && teams.last?.people.count == 3)
    #expect(first.now.asked == ["GET "])
  }

  @Test func aTeamThatShutsThisPhoneOutHoldsUpNoOther() async throws {
    let setting = Setting()
    let (first, second) = (setting.world, TeamWorld("会员组", number: 3))
    let phone = try TestPhone(first, setting.tang)
    let sync = phone.start(Self.server(first, second, for: setting.tang))
    await sync.refresh(open: first.id)
    let before = await sync.load()
    let keys = try phone.keys
    // The record does not say so yet.
    first.change { $0.instead["resources"] = .refusal(403, "device_not_allowed") }
    _ = second.join("何佳")
    await sync.refresh(open: first.id)
    let teams = await sync.load()
    #expect(teams.first == before.first && teams.last?.people.count == 3)
    #expect(try keys != nil && phone.keys == keys)
  }

  // MARK: - Signing out and other accounts

  /// As the app is built now. Whatever it shows of teams comes from a `TeamAccount`.
  @Test func whileTeamsAreSwitchedOffThereAreNone() throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    #expect(TeamAccount(server: "s1", id: tang.id, api: world.server(as: tang)) { world.identify() } == nil)
    #expect(world.now.asked.isEmpty && world.now.identified == 0)
  }

  @Test func aSignInThatIsOverIsSaid() async throws {
    let setting = Setting()
    let phone = try TestPhone(setting.world, setting.tang)
    let sync = phone.start()
    let team = try await phone.look(sync)
    setting.world.change { $0.access = .signedOut }
    var over = team
    over.reach = .signInNeeded
    #expect(try await phone.look(sync) == over)
    setting.world.change { $0.access = .unavailable }
    #expect(try await phone.look(sync).reach == .unreached)
  }

  @Test func anotherAccountSeesNothingOfIt() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    _ = try await phone.look(phone.start())
    let owners = phone.start(as: world.owner)
    #expect(TeamSync.lastAccount(on: "s1", files: phone.files) == tang.id)
    // Its own list may still be on its way, or not come at all.
    #expect(await owners.load().isEmpty)
    #expect(TeamSync.lastAccount(on: "s1", files: phone.files) == nil)
    await owners.refresh()
    #expect(await owners.load().map(\.phone) == [.unapproved])
    #expect(TeamSync.lastAccount(on: "s1", files: phone.files) == world.owner.id)
    // Back in the first one, all is there at once.
    let sync = phone.start()
    #expect(await sync.load().map(\.phone) == [.approved])
    #expect(try await phone.look(sync).phone == .approved)
  }

  @Test func whoeverComesBackLearnsWhatTheyAreOutOf() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    _ = try await phone.look(phone.start())
    let he = world.join("何佳")
    await phone.start(as: he).refresh()
    #expect(TeamSync.lastAccount(on: "s1", files: phone.files) == he.id)
    world.remove(tang)
    #expect(try await phone.look(phone.start()).ending?.why == .removed)
    #expect(try phone.keys == nil && phone.vault.read(.device, of: phone.place, as: TeamVault.Device.self) == nil)
  }

  @Test(arguments: [true, false])
  func stoppingARefreshBeforeTheListReturnsEndsThatPass(timed: Bool) async throws {
    let world = TeamWorld()
    let member = world.join("River")
    let phone = try TestPhone(world, member)
    let gate = Gate()
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await world.fetch(request)
      if request.url!.path().hasSuffix("/teams") { await gate.wait() }
      return answer
    } access: { _ in
      .token(member.id)
    }
    let sync = phone.start(api)
    let first = Task { await sync.refresh(timed: timed) }
    await gate.reached()
    first.cancel()
    gate.open()
    _ = await first.value
    #expect(world.now.asked == ["GET "])

    world.change { $0.asked = [] }
    #expect(await sync.refresh() == .read)
    #expect(world.now.asked.filter { $0 == "GET " }.count == 1)
    #expect(world.now.asked.contains { $0.contains("/chain/from/") })
  }

  @Test func aManualRefreshDuringAPollStillReadsTheLatestRecord() async throws {
    let world = TeamWorld()
    let member = world.join("River")
    let phone = try TestPhone(world, member)
    let gate = Gate()
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await world.fetch(request)
      if request.url!.path().contains("/chain/from/") { await gate.wait() }
      return answer
    } access: { _ in
      .token(member.id)
    }
    let sync = phone.start(api)
    world.change { $0.once["chain/from/0"] = .refusal(409, "restore_replay_mode") }
    let poll = Task { await sync.refresh(timed: true) }
    await gate.reached()
    let manual = Task { await sync.refresh() }
    gate.open()
    _ = await poll.value
    #expect(await manual.value == .read)
    #expect(world.now.asked.filter { $0.hasSuffix("/chain/from/0") }.count == 2)
    #expect(await sync.team?.isRestoring == false)
  }

  @Test func stoppingDuringARecordSkipsTheNextPageAndTheNextTeam() async throws {
    let setting = Setting()
    let (first, second) = (setting.world, TeamWorld("Maps", number: 3))
    let phone = try TestPhone(first, setting.tang)
    let gate = Gate()
    let sync = phone.start(Self.server(first, second, for: setting.tang, firstPage: gate))
    let poll = Task { await sync.refresh(timed: true) }
    await gate.reached()
    poll.cancel()
    gate.open()
    _ = await poll.value
    #expect(first.now.asked == ["GET ", "GET /\(first.id)/chain/from/0"])
    #expect(second.now.asked == ["GET "])
  }

  @Test func nothingIsKeptAfterItEnded() async throws {
    let setting = Setting()
    let (world, tang) = (setting.world, setting.tang)
    let phone = try TestPhone(world, tang)
    // The keys are on their way while the server is taken off the phone.
    let gate = Gate()
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await world.fetch(request)
      if request.url!.path().contains("envelopes") { await gate.wait() }
      return answer
    } access: { _ in
      .token(tang.id)
    }
    let sync = phone.start(api)
    let look = Task { await sync.refresh(open: world.id) }
    await gate.reached()
    let end = Task { await sync.end() }
    while await !sync.isOver { await Task.yield() }
    gate.open()
    await end.value
    try TeamSync.forget(server: "s1", vault: phone.vault, files: phone.files, marks: phone.backup.marks)
    _ = await look.value
    await sync.refresh(open: world.id)
    #expect(phone.box.items.isEmpty)
    #expect(try phone.files.names(of: phone.place).isEmpty && phone.files.index("s1") == nil)
  }

  @Test func whatIsDoneAfterTheEndLeavesNothing() async throws {
    let setting = Setting()
    let world = setting.world
    let he = world.join("何佳")
    let phone = try TestPhone(world, setting.tang)
    let sync = phone.start()
    _ = try await phone.look(sync)
    world.revoke(he.device)
    world.add(TeamSuite.generateDevice(), of: he, method: 4, by: world.owner.device)
    let team = try await phone.look(sync)
    await sync.end()
    try TeamSync.forget(server: "s1", vault: phone.vault, files: phone.files, marks: phone.backup.marks)
    // A page that is still open.
    await sync.dismiss(try #require(team.notices.first).id, in: world.id)
    for id in [world.id, TeamWorld.id(77)] {
      #expect(await sync.text(of: try #require(team.resources.first).id, in: id) == nil)
      #expect(await sync.check(again: id) == .unreached)
      await sync.startOver(id)
      await sync.remove(id)
    }
    #expect(await sync.load().isEmpty)
    #expect(phone.box.items.isEmpty)
    #expect(try phone.files.names(of: phone.place).isEmpty && phone.files.index("s1") == nil)
  }
}

/// Holds back whoever comes to it until it opens.
private final class Gate: Sendable {
  private let waiting = AsyncStream.makeStream(of: Void.self)
  private let opening = AsyncStream.makeStream(of: Void.self)

  func wait() async {
    waiting.continuation.yield()
    for await _ in opening.stream { break }
  }
  func reached() async { for await _ in waiting.stream { break } }
  func open() {
    opening.continuation.yield()
    opening.continuation.finish()
  }
}
