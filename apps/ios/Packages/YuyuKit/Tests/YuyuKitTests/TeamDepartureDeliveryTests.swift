import Foundation
import Testing

@testable import YuyuKit

struct TeamDepartureDeliveryTests {
  typealias Setting = TeamLeavingTests.Setting

  private func parked(extra: Int = 0) async throws -> Setting {
    let s = try Setting()
    let projects = [s.project] + (0..<extra).map { s.world.project("Extra \($0)", with: [s.me]) }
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
    s.world.change { state in
      for project in projects { state.instead["\(project)/envelopes"] = .refusal(409, "team_conflict") }
    }
    for _ in 0..<(extra == 0 ? 5 : 12) {
      s.world.pass(60)
      await s.phone.start().refresh(open: s.world.id)
    }
    let calls = s.world.now.asked
    for project in projects {
      try #require(calls.count { $0.hasSuffix("\(project)/envelopes") } == 3)
    }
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

  @Test(arguments: [false, true])
  func departureContinuesAcrossRequestWindowsAndRestarts(_ revoke: Bool) async throws {
    // Checking each of fourteen full slots needs more than one minute's requests.
    let s = try await parked(extra: 13)
    let team = s.world.id
    let final = revoke ? "POST /\(team)/chain" : "POST /\(team)/leave/confirm"
    var retried = Set<String>()
    for turn in 0..<4 {
      s.world.pass(60)
      s.resetRequests()
      let sync = s.phone.start()
      _ = await sync.load()
      let before = s.world.now.elapsed
      do {
        if revoke {
          try await sync.revoke([s.phone.id], in: team)
        } else {
          let review = try await sync.reviewLeave(team)
          #expect(try await sync.leave(review) == .cleared)
        }
      } catch TeamObstacle.tooOften where revoke {
      } catch TeamLeaveError.rateLimited where !revoke {
      }
      let calls = s.world.now.asked
      #expect(calls.count <= TeamServer.requestsPerSync)
      #expect(s.world.now.elapsed == before)
      let uploads = calls.filter { $0.hasSuffix("/envelopes") }
      for path in uploads { #expect(retried.insert(path).inserted) }
      if calls.contains(final) {
        #expect(turn > 0 && retried.count == 14)
        #expect(calls.count { $0 == final } == 1)
        return
      }
      #expect(!uploads.isEmpty)
      #expect(try s.phone.keys != nil)
    }
    Issue.record("The next request window must reach the departure")
  }

  @Test func anotherTapInTheSameWindowDoesNotWaitOrUpload() async throws {
    let s = try await parked()
    let sync = s.phone.start()
    _ = await sync.load()
    try await s.fillWindow(sync)
    let before = s.world.now.elapsed
    let review = try await sync.reviewLeave(s.world.id)
    await #expect(throws: TeamLeaveError.rateLimited) { try await sync.leave(review) }
    await #expect(throws: TeamLeaveError.rateLimited) { try await sync.reviewLeave(s.world.id) }
    await #expect(throws: TeamObstacle.tooOften) { try await sync.revoke([s.phone.id], in: s.world.id) }
    #expect(s.world.now.elapsed == before && posts(s) == 0)
    s.world.pass(60)
    let next = try await sync.reviewLeave(s.world.id)
    #expect(try await sync.leave(next) == .cleared)
    #expect(posts(s) == 1)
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
