import CryptoKit
import Foundation
import Testing

@testable import YuyuKit

struct TeamRecordTests {
  private func record(_ world: TeamWorld, _ project: String? = nil, isHosted: Bool = false) throws -> TeamRecord {
    try TeamRecord(scope: world.now.scope(project), isHosted: isHosted)
  }

  private func read(_ world: TeamWorld, _ project: String? = nil, team: TeamRecord? = nil) throws -> TeamRecord {
    var record = try record(world, project)
    try record.add(world.chain(project).commits, receiptKeys: world.receiptKeys, team: team)
    return record
  }

  @Test func aRecordIsCheckedCommitByCommit() throws {
    let world = TeamWorld()
    let tang = world.join("唐棠")
    world.remove(world.join("何佳"))
    let project = world.project("结算服务", with: [tang])
    let team = try read(world)
    #expect(team.states == world.chain().states)
    #expect(team.state.members.count == 2 && team.state.epoch == 4)
    #expect(Set(team.keyChecks.keys) == [1, 2, 3, 4])
    for (epoch, key) in world.chain().keys {
      #expect(try team.keyChecks[epoch] == TeamSuite.keyCheck(scope: team.state.scope, epoch: epoch, key: key))
    }
    let read = try read(world, project, team: team)
    #expect(read.states == world.chain(project).states)
    #expect(read.publications[TeamObjectKey(type: 1, id: TeamIDs.bytes(project)!)]?.keys.sorted() == [1])

    // What is saved are the commits, which are checked again after a launch.
    let saved = try JSONDecoder().decode([TeamRecord.Commit].self, from: JSONEncoder().encode(team.commits))
    var again = try record(world)
    try again.add(saved, receiptKeys: world.receiptKeys)
    #expect(again.state == team.state)
  }

  @Test(arguments: [
    (\TeamRecord.Commit.body, TeamErrorReason.invalidFormat), (\.hash, .chainConflict),
    (\.signature, .invalidSignature), (\.receipt, .invalidReceipt),
  ])
  func aCommitThatDoesNotPassStaysOutWithAllAfterIt(
    _ part: WritableKeyPath<TeamRecord.Commit, String> & Sendable, _ reason: TeamErrorReason
  ) throws {
    let world = TeamWorld()
    for name in ["唐棠", "何佳", "陈默"] { _ = world.join(name) }
    var commits = world.chain().commits
    var bytes = try #require(Data(base64Encoded: commits[2][keyPath: part]))
    bytes[bytes.count - 1] ^= 1
    commits[2][keyPath: part] = bytes.base64EncodedString()
    var record = try record(world)
    let error = #expect(throws: TeamProtocolError.self) { try record.add(commits, receiptKeys: world.receiptKeys) }
    // A changed body is either no commit any more or none that this device signed.
    #expect(error?.code == reason || (part == \.body && error?.code != nil))
    #expect(record.commits == Array(commits[..<2]) && record.states.count == 2 && record.verified.count == 2)
    // The right one still fits.
    try record.add(world.chain().commits[2...], receiptKeys: world.receiptKeys)
    #expect(record.state == world.chain().states.last)
  }

  @Test func aCommitLeftOutOrRepeatedDoesNotPass() throws {
    let world = TeamWorld()
    for name in ["唐棠", "何佳"] { _ = world.join(name) }
    let commits = world.chain().commits
    for wrong in [[commits[0], commits[2]], [commits[0], commits[0]], [commits[1]]] {
      var record = try record(world)
      let error = #expect(throws: TeamProtocolError.self) { try record.add(wrong, receiptKeys: world.receiptKeys) }
      #expect(error?.code == .chainConflict)
    }
    // The number that the server gives has to be the one that was signed.
    for seq in [-1, 0, 2] {
      var (record, wrong) = (try record(world), commits)
      wrong[1].seq = seq
      let error = #expect(throws: TeamProtocolError.self) { try record.add(wrong, receiptKeys: world.receiptKeys) }
      #expect(error?.code == .chainConflict && record.commits.count == 1)
    }
    // Another team's record is none of this one's.
    var record = try record(TeamWorld(number: 3))
    #expect(throws: TeamProtocolError.self) { try record.add(commits, receiptKeys: world.receiptKeys) }
    #expect(record.commits.isEmpty)
  }

  @Test func onlyTheServersReceiptsCount() throws {
    let world = TeamWorld()
    var record = try record(world)
    let stranger = Curve25519.Signing.PrivateKey().publicKey.rawRepresentation
    for keys in [[], [stranger]] {
      let error = #expect(throws: TeamProtocolError.self) {
        try record.add(world.chain().commits, receiptKeys: keys)
      }
      #expect(error?.code == .invalidReceipt)
    }
    try record.add(world.chain().commits, receiptKeys: [stranger] + world.receiptKeys)
    #expect(record.commits.count == 1)
  }

  @Test func aProjectWaitsForTheTeamCommitsItRefersTo() throws {
    let world = TeamWorld()
    var team = try read(world)
    let project = world.project("结算服务", with: [world.join("唐棠")])
    var record = try record(world, project)
    let commits = world.chain(project).commits
    let error = #expect(throws: TeamProtocolError.self) {
      try record.add(commits, receiptKeys: world.receiptKeys, team: team)
    }
    #expect(error?.code == .syncRequired && record.commits.isEmpty)
    try team.add(world.chain().commits[1...], receiptKeys: world.receiptKeys)
    try record.add(commits, receiptKeys: world.receiptKeys, team: team)
    #expect(record.state == world.chain(project).states.last)
  }

  @Test func theServersKindDecidesWhichTeamsItMayHave() throws {
    let hosted = TeamWorld(mode: 1)
    var record = try record(hosted, isHosted: true)
    try record.add(hosted.chain().commits, receiptKeys: hosted.receiptKeys)
    // A company server's team on the hosted service, and the other way around.
    var wrong = try self.record(hosted, isHosted: false)
    #expect(throws: TeamProtocolError.self) {
      try wrong.add(hosted.chain().commits, receiptKeys: hosted.receiptKeys)
    }
    let company = TeamWorld(recovery: 2)
    wrong = try self.record(company, isHosted: true)
    #expect(throws: TeamProtocolError.self) {
      try wrong.add(company.chain().commits, receiptKeys: company.receiptKeys)
    }
  }

  @Test func itKnowsWhoCameBackWithOnlyNewDevices() throws {
    let world = TeamWorld()
    let he = world.join("何佳")
    let tang = world.join("唐棠")
    // One more, approved by the first one, is nothing to tell, and neither is another one in its place.
    let lost = TeamSuite.generateDevice()
    world.add(lost, of: tang)
    world.revoke(lost, by: tang.device)
    world.add(TeamSuite.generateDevice(), of: tang)
    #expect(try read(world).replaced.isEmpty)
    world.revoke(he.device)
    #expect(try read(world).replaced.isEmpty)
    let phone = TeamSuite.generateDevice()
    world.add(phone, of: he, method: 4, by: world.owner.device)
    let record = try read(world)
    #expect(record.replaced == [he.account: record.state.head!.seq])
    let addition = try #require(record.addition(of: TeamSuite.deviceID(phone.keys)))
    #expect(addition.method == 4 && addition.commit.account == world.owner.account)
    #expect(record.addition(of: Data(count: 16)) == nil)
    // From here on it approves the next ones itself.
    world.add(TeamSuite.generateDevice(), of: he, by: phone)
    #expect(try read(world).replaced == record.replaced)
  }

  @Test func idsReadOnlyAsTheServerWritesThem() {
    let id = TeamWorld.id(7)
    #expect(TeamIDs.bytes(id).map(TeamIDs.text) == id)
    for wrong in [id.uppercased(), "{\(id)}", String(id.dropLast()), ""] { #expect(TeamIDs.bytes(wrong) == nil) }
  }
}
