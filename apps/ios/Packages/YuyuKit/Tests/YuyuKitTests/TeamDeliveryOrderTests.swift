import Foundation
import Testing

@testable import YuyuKit

struct TeamDeliveryOrderTests {
  private struct Setting {
    let world: TeamWorld
    let phone: TestPhone
    let project: String
    let approved: Data
    let peer: Data

    init() async throws {
      let world = TeamWorld()
      let member = world.join("Member")
      let project = world.project("Shared", with: [member])
      let phone = try TestPhone(world, world.owner)
      let sync = phone.start()
      await sync.refresh(open: world.id)

      // The owner's computer approves the member's replacement. This phone approves
      // another device before downloading the new team key from the same rotation.
      world.disown(member.device)
      world.renew()
      let replacement = TeamSuite.generateDevice()
      world.add(replacement, of: member, method: 4, by: world.owner.device, handsOver: false)
      let other = try TestPhone(world, world.owner, isApproved: false)
      let applicant = other.start()
      await applicant.refresh(open: world.id)
      try await applicant.ask(world.id)
      let code = try #require(await applicant.scanCode(in: world.id))
      guard case .device(let device, _, let proof) = try await sync.read(code: code) else {
        throw TeamObstacle.gone
      }
      try await sync.approve(device, by: .code(proof), in: world.id)
      approved = TeamSuite.deviceID(world.request(device.id).keys)
      peer = TeamSuite.deviceID(replacement.keys)
      (self.world, self.phone, self.project) = (world, phone, project)
      world.pass(60)
      world.change { $0.asked = [] }
    }

    var teamPath: String { "/\(world.id)/envelopes" }
    var projectPath: String { "/\(world.id)/projects/\(project)/envelopes" }
    var posts: [String] { world.now.asked.filter { $0.hasSuffix("/envelopes") } }
  }

  @Test func aFailedTeamDeliveryLeavesTheProjectsAndTheNextTeamRunning() async throws {
    let s = try await Setting()
    let (world, owner) = (s.world, s.phone.person)
    let later = TeamWorld("Later", number: 3)
    later.change { ($0.people[owner.id], $0.standing[owner.id]) = (owner, "active") }
    let request = TeamIDs.bytes(TeamWorld.id(99))
    later.commit([
      .memberJoin(account: owner.account),
      .addDevice(account: owner.account, keys: owner.device.keys, kind: 1, method: 4, request: request),
    ])
    let (first, second, path) = (world.id, later.id, s.teamPath)
    world.change {
      $0.olderReceiptKeys = later.receiptKeys
      $0.once["teams"] = .json(
        200,
        [
          "teams": [
            ["id": .string(first), "name": "First", "role": "owner"],
            ["id": .string(second), "name": "Later", "role": "member"],
          ]
        ])
      $0.once[path] = .refusal(403, "forbidden")
    }
    let api = TeamServer(base: TeamWorld.url) { request in
      try await (request.url!.path().contains(second) ? later : world).fetch(request)
    } access: { _ in
      .token(owner.id)
    }
    await s.phone.start(api).refresh(open: first)
    let calls = world.now.asked
    let resources = try #require(calls.firstIndex { $0.hasSuffix("/resources") })
    let deliveries = ["POST \(path)", "POST \(s.projectPath)", "POST \(s.projectPath)"]
    #expect(s.posts == deliveries)
    #expect(calls.prefix(resources).filter { $0.hasSuffix("/envelopes") } == deliveries)
    #expect(world.chain(s.project).envelopes[s.approved]?[1] != nil)
    #expect(world.chain(s.project).envelopes[s.peer]?[2] != nil)
    #expect(later.now.asked.contains("GET /\(second)/projects"))

    world.pass(60)
    await s.phone.start().refresh(open: first)
    #expect(s.posts == deliveries + ["POST \(path)"])
    #expect(world.chain().envelopes[s.approved]?[3] != nil)
  }

  @Test func rereadingANewerProjectDoesNotRetryARefusedTeamDelivery() async throws {
    let s = try await Setting()
    let (world, path, project) = (s.world, s.teamPath, s.project)
    world.change { $0.once[path] = .refusal(403, "forbidden") }
    let api = TeamServer(base: TeamWorld.url) { request in
      let reply = try await world.fetch(request)
      if reply.1.statusCode == 403, request.url!.path().hasSuffix(path) {
        // The next project commit refers to a team head that the phone has yet to read.
        world.add(TeamSuite.generateDevice(), of: world.owner)
        world.publish(.project, TeamCBOR.fields([.text("Renamed")]), in: project)
      }
      return reply
    } access: { _ in
      .token(world.owner.id)
    }
    let sync = s.phone.start(api)
    let team = try await s.phone.look(sync)
    #expect(world.now.asked.count { $0 == "GET /\(world.id)/projects" } == 2)
    #expect(team.projects.first?.name == "Renamed" && team.projects.first?.pause == nil)
    #expect(s.posts.count { $0 == "POST \(path)" } == 1)
    #expect(world.chain().envelopes[s.approved]?[3] == nil)

    world.pass(60)
    await sync.refresh()
    #expect(s.posts.count { $0 == "POST \(path)" } == 2)
    #expect(world.chain().envelopes[s.approved]?[3] != nil)
  }

  @Test func onlyACheckedTeamReceiptSettlesTheDebt() async throws {
    let refusals: [TeamWorld.Answer] = [
      .refusal(404, "not_found"), .json(200, [:]), .json(200, ["stored": -1]),
      .json(200, ["stored": 4]), .json(200, ["stored": .double(0.5)]),
    ]
    for refusal in refusals {
      let s = try await Setting()
      let path = s.teamPath
      s.world.change { $0.once[path] = refusal }
      await s.phone.start().refresh()
      #expect(s.posts.count { $0 == "POST \(path)" } == 1)
      s.world.pass(60)
      await s.phone.start().refresh()
      #expect(s.posts.count { $0 == "POST \(path)" } == 2)
      #expect(s.world.chain().envelopes[s.approved]?[3] != nil)
      s.world.pass(60)
      await s.phone.start().refresh()
      #expect(s.posts.count { $0 == "POST \(path)" } == 2)
    }
  }
}
