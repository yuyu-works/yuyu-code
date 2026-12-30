import Foundation
import Testing

@testable import YuyuKit

struct TeamProjectRotationTests {
  @Test func aReplacementGetsKeysAcrossFiftyProjectsWithinTheRequestLimit() async throws {
    let world = TeamWorld()
    let admin = world.join("Admin")
    world.commit([.memberRole(account: admin.account, role: 1)])
    let holder = world.join("Holder")
    let member = world.join("Member")
    let projects = (1...50).map { world.project("Shared \($0)", with: [holder, member]) }
    let phone = try TestPhone(world, holder)
    world.disown(member.device)
    world.renew()
    // The approver is outside all fifty projects. The holder must supply both epochs.
    let replacement = TeamSuite.generateDevice()
    world.add(replacement, of: member, method: 4, by: admin.device, handsOver: false)
    let recipient = TeamSuite.deviceID(replacement.keys)
    let sync = phone.start(time: world.time)
    let team = world.id
    var unread = Set(projects.map { "GET /\(team)/projects/\($0)/resources" })
    var rotated = false

    // On the first read even one project's record and keys span several pages. Later
    // reads must leave room for the final checks and still reach the last project's resources.
    for _ in 0..<20 {
      world.change { $0.asked = [] }
      await sync.refresh(open: team)
      let calls = world.now.asked
      #expect(calls.count <= 100)
      if let first = calls.first(where: { $0.contains("/projects/") && $0.contains("/chain/from/") }),
        !first.contains(projects[0])
      {
        rotated = true
      }
      if let delivery = calls.lastIndex(where: { $0.hasSuffix("/envelopes") }),
        let resources = calls.firstIndex(where: { $0.hasSuffix("/resources") })
      {
        #expect(delivery < resources)
      }
      unread.subtract(calls)
      if unread.isEmpty && projects.allSatisfy({ world.chain($0).envelopes[recipient] != nil }) { break }
      world.pass(60)
    }

    #expect(rotated)
    #expect(unread.isEmpty)
    for project in projects {
      let epochs = world.chain(project).envelopes[recipient]?.keys.sorted(by: >)
      #expect(epochs == [4, 3], "Project \(project)")
    }
    #expect(world.now.alarms.isEmpty)
  }

  private struct TwoProjects {
    let world: TeamWorld
    let phone: TestPhone
    let sync: TeamSync
    let q: String
    let p: String
    let recipient: Data

    init() async throws {
      let world = TeamWorld()
      let admin = world.join("Admin")
      world.commit([.memberRole(account: admin.account, role: 1)])
      let holder = world.join("Holder")
      let member = world.join("Member")
      q = world.project("Q", with: [holder, member])
      p = world.project("P", with: [holder, member])
      let phone = try TestPhone(world, holder)
      let sync = phone.start(time: world.time)
      // Cache both grants before revocation. Each project must fetch epoch 4 before sending.
      await sync.refresh(open: world.id)
      world.pass(60)
      world.change { $0.asked = [] }
      world.disown(member.device)
      world.renew()
      let replacement = TeamSuite.generateDevice()
      world.add(replacement, of: member, method: 4, by: admin.device, handsOver: false)
      recipient = TeamSuite.deviceID(replacement.keys)
      (self.world, self.phone, self.sync) = (world, phone, sync)
    }

    func received(_ project: String) -> [UInt64]? {
      world.chain(project).envelopes[recipient]?.keys.sorted()
    }
  }

  @Test(arguments: [true, false])
  func oneProjectCanFetchAndDeliverWhileTheOtherWaits(_ hasDelay: Bool) async throws {
    let s = try await TwoProjects()
    let path = "/\(s.world.id)/projects"
    let keys = "devices/\(s.phone.id)/envelopes/from/4"
    let q = "\(path)/\(s.q)/\(keys)"
    let p = "\(path)/\(s.p)/\(keys)"
    func reads() -> [String] {
      s.world.now.asked.filter { $0.hasPrefix("GET \(path)/") && $0.contains("/envelopes/from/") }
    }
    s.world.change { $0.once[q] = hasDelay ? .limited(90) : .page(429) }
    await s.sync.refresh(open: s.world.id)
    #expect(reads() == ["GET \(q)", "GET \(p)"])
    #expect(s.received(s.p) == [3, 4])
    #expect(s.received(s.q) == nil)

    s.world.pass(hasDelay ? 89 : 59)
    await s.sync.refresh(open: s.world.id)
    #expect(reads() == ["GET \(q)", "GET \(p)"])
    #expect(try s.phone.keys?[s.q][3] != nil)
    let cached = try #require(await s.sync.team?.projects.first { $0.id == s.q })
    #expect(cached.name == "Q" && cached.key == .here)
    #expect(s.received(s.q) == nil)

    s.world.pass(1)
    await s.sync.refresh(open: s.world.id)
    #expect(reads() == ["GET \(q)", "GET \(p)", "GET \(q)"])
    #expect(s.received(s.q) == [3, 4])
    #expect(s.world.now.asked.count { $0.hasSuffix("/envelopes") } == 2)
  }

  @Test(arguments: ["/members", "/devices", "/rekey"])
  func aMissingTeamCheckDefersBothProjects(_ route: String) async throws {
    let s = try await TwoProjects()
    s.world.change { $0.once[route] = .limited(90) }
    await s.sync.refresh(open: s.world.id)
    s.world.pass(89)
    await s.sync.refresh(open: s.world.id)
    #expect(s.world.now.asked.count { $0.hasSuffix(route) } == 1)
    #expect(!s.world.now.asked.contains { $0.hasSuffix("/envelopes") })
    s.world.pass(1)
    await s.sync.refresh(open: s.world.id)
    #expect(s.received(s.q) == [3, 4])
    #expect(s.received(s.p) == [3, 4])
  }
}
