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
}
