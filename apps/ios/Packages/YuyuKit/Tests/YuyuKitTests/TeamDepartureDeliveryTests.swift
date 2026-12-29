import Foundation
import Testing

@testable import YuyuKit

struct TeamDepartureDeliveryTests {
  typealias Setting = TeamLeavingTests.Setting

  private func parked() async throws -> Setting {
    let s = try Setting()
    let sync = try await s.open()
    let other = try TestPhone(s.world, s.me, isApproved: false)
    let applicant = other.start()
    await applicant.refresh(open: s.world.id)
    try await applicant.ask(s.world.id)
    let code = try #require(await applicant.scanCode(in: s.world.id))
    guard case .device(let device, _, let proof) = try await sync.read(code: code) else {
      throw TeamObstacle.gone
    }
    try await sync.approve(device, by: .code(proof), in: s.world.id)
    s.world.change { $0.instead["\(s.project)/envelopes"] = .refusal(409, "team_conflict") }
    for _ in 0..<5 { await s.phone.start().refresh(open: s.world.id) }
    try #require(posts(s) == 3)
    s.resetRequests()
    return s
  }

  private func posts(_ s: Setting) -> Int {
    s.world.now.asked.count { $0.hasSuffix("\(s.project)/envelopes") }
  }

  @Test(arguments: [false, true])
  func aFullSlotDoesNotStrandTheApproverAfterRestart(_ available: Bool) async throws {
    let s = try await parked()
    let team = s.world.id
    let first = try await s.open()
    s.world.change { $0.once["/\(team)/chain"] = .nothing }
    await #expect(throws: TeamObstacle.unreached) { try await first.revoke([s.phone.id], in: team) }
    #expect(posts(s) == 1)
    // A conflict only covered that attempt. It was never saved as our receipt.
    let next = try await s.open()
    #expect(posts(s) == 1)
    if available { s.world.change { $0.instead["\(s.project)/envelopes"] = nil } }
    try await next.revoke([s.phone.id], in: team)
    #expect(posts(s) == 2)
    #expect(await next.team?.ending?.why == .revoked)
  }

  @Test func leavingRetriesOnlyAfterConfirmation() async throws {
    let s = try await parked()
    let sync = try await s.open()
    let review = try await sync.reviewLeave(s.world.id)
    #expect(posts(s) == 0)
    #expect(try await sync.leave(review) == .cleared)
    #expect(posts(s) == 1)
    let calls = s.world.now.asked
    #expect(calls.last?.hasSuffix("/leave/confirm") == true)
  }

  @Test func aLimitIsNotProofThatSomeoneDeliveredTheKey() async throws {
    let s = try await parked()
    let sync = try await s.open()
    s.world.change { $0.once["\(s.project)/envelopes"] = .limited(60) }
    await #expect(throws: TeamObstacle.tooOften) { try await sync.revoke([s.phone.id], in: s.world.id) }
    let review = try await sync.reviewLeave(s.world.id)
    await #expect(throws: TeamLeaveError.rateLimited) { try await sync.leave(review) }
    #expect(posts(s) == 1)
    #expect(!s.world.now.asked.contains { $0.hasSuffix("/chain") || $0.hasSuffix("/leave/confirm") })
    #expect(try s.phone.keys != nil)
  }

  @Test func aParkedKeyStillObservesPausedProjectWrites() async throws {
    let s = try await parked()
    let world = s.world
    let lead = world.join("Lead")
    let member = world.join("Member")
    world.commit([.projectGrant(account: lead.account, role: 1)], in: s.project)
    let before = world.chain().commits.count - 1
    world.remove(lead)
    world.commit([.projectGrant(account: member.account, role: 2)], by: lead.device, in: s.project, asOf: before)
    let sync = try await s.open()
    await #expect(throws: TeamObstacle.paused) { try await sync.revoke([s.phone.id], in: world.id) }
    #expect(posts(s) == 0)
    #expect(try s.phone.keys != nil)
  }

  @Test func aParkedKeyStillNeedsCurrentPermission() async throws {
    let s = try await parked()
    let sync = try await s.open()
    s.world.change { $0.once["/members"] = .nothing }
    let review = try await sync.reviewLeave(s.world.id)
    await #expect(throws: TeamLeaveError.unavailable) { try await sync.leave(review) }
    #expect(posts(s) == 0)
    #expect(!s.world.now.asked.contains { $0.hasSuffix("/leave/confirm") })
    #expect(try s.phone.keys != nil)
  }
}
