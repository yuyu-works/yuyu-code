import CryptoKit
import Foundation
import Testing

@testable import YuyuKit

struct TeamContentTests {
  private func record(_ world: TeamWorld, _ project: String? = nil, team: TeamRecord? = nil) throws -> TeamRecord {
    var record = try TeamRecord(scope: world.now.scope(project), isHosted: false)
    try record.add(world.chain(project).commits, receiptKeys: world.receiptKeys, team: team)
    return record
  }

  private func keys(_ world: TeamWorld, _ project: String? = nil) -> [UInt64: TeamSecret] {
    world.chain(project).keys.mapValues(TeamSecret.init)
  }

  private func object(_ world: TeamWorld, _ key: TeamObjectKey, _ version: UInt64, in project: String? = nil) throws
    -> TeamWire.Object
  {
    let object = try #require(world.chain(project).objects[key]?[version])
    return try JSONDecoder().decode(TeamWire.Object.self, from: JSONEncoder().encode(object))
  }

  private func key(_ kind: TeamObjectKind, _ id: String) -> TeamObjectKey {
    TeamObjectKey(type: kind.rawValue, id: TeamIDs.bytes(id)!)
  }

  @Test func aTextOpensWithItsKeyAndNoOther() throws {
    let world = TeamWorld()
    let project = world.project("结算服务", about: "每天的结算")
    let team = try record(world)
    let record = try record(world, project, team: team)
    let about = key(.project, project)
    let sealed = try object(world, about, 1, in: project)
    func open(_ keys: [UInt64: TeamSecret]) throws -> TeamReader.Version {
      try TeamReader(record: record, team: team, keys: keys).open(sealed, about, version: 1)
    }
    let payload = try #require(try open(keys(world, project)).payload)
    let text = try TeamText.Project(payload)
    #expect(text.name == "结算服务" && text.about == "每天的结算")
    // Without a key it is only closed. With a wrong one it is not what it says it is.
    #expect(try open([:]).payload == nil)
    let wrong = #expect(throws: TeamProtocolError.self) { _ = try open([1: TeamSecret(Data(count: 32))]) }
    #expect(wrong?.code == .invalidObject)
  }

  @Test func aTextCountsOnlyWhenAllOfItIsRight() throws {
    let world = TeamWorld()
    let tang = world.join("唐棠")
    let project = world.project("结算服务", with: [tang])
    let skill = world.skill("口径", "先核对，再入账")
    _ = world.skill("口径", "先入账，再核对", id: skill)
    let team = try record(world)
    let reader = TeamReader(record: team, team: nil, keys: keys(world))
    let right = try object(world, key(.resource, skill), 1)
    #expect(try reader.open(right, key(.resource, skill), version: nil).payload != nil)

    func flipped(_ text: String) -> String {
      var bytes = Data(base64Encoded: text)!
      bytes[bytes.count - 1] ^= 1
      return bytes.base64EncodedString()
    }
    for part in [\TeamWire.Object.header, \.ciphertext, \.signature] {
      var wrong = right
      wrong[keyPath: part] = flipped(wrong[keyPath: part])
      #expect(throws: TeamProtocolError.self) { try reader.open(wrong, key(.resource, skill), version: nil) }
    }
    // Another version, or another skill, than the one that was asked for.
    #expect(throws: TeamProtocolError.self) { try reader.open(right, key(.resource, skill), version: 2) }
    #expect(throws: TeamProtocolError.self) { try reader.open(right, key(.resource, project), version: 1) }
    // The text of a project in the place of another one of the same project.
    let about = try object(world, key(.project, project), 1, in: project)
    let inProject = TeamReader(record: try record(world, project, team: team), team: team, keys: keys(world, project))
    #expect(throws: TeamProtocolError.self) { try inProject.open(about, key(.activations, project), version: 1) }
    #expect(throws: TeamProtocolError.self) { try inProject.open(right, key(.resource, skill), version: 1) }
  }

  @Test func aTextSaysOnlyWhatItsKindMay() throws {
    let world = TeamWorld()
    let resource = key(.resource, world.skill("口径", "先核对，再入账"))
    let team = try record(world)
    var sealed = try object(world, resource, 1)
    let header = try #require(TeamWire.bytes(sealed.header))
    let checked = try TeamObject.verifyObject(
      state: team.state, team: nil,
      record: TeamSigned(body: header, signature: #require(TeamWire.bytes(sealed.signature))),
      ciphertext: #require(TeamWire.bytes(sealed.ciphertext)), publication: nil)
    let dek = try TeamObject.unwrapDEK(
      key: #require(world.chain().keys[checked.context.epoch]), nonce: checked.wrapNonce,
      wrapped: checked.wrappedDEK, aad: TeamObject.wrapAAD(checked.context))
    // Signed and sealed by somebody who may, with an app that does not look at what it sends.
    func open(_ payload: TeamCBORValue) throws -> TeamReader.Version {
      let ciphertext = try TeamObject.encryptObject(
        dek: dek, nonce: checked.nonce, header: header, plain: TeamCBOR.encode(payload, allowText: true), type: 3)
      let message = TeamSuite.domainMessage("object-sig", header, Data(SHA256.hash(data: ciphertext)))
      sealed.ciphertext = ciphertext.base64EncodedString()
      sealed.signature = try TeamSuite.signRaw(message: message, seed: world.owner.device.signSeed)
        .base64EncodedString()
      return try TeamReader(record: team, team: nil, keys: keys(world)).open(sealed, resource, version: nil)
    }
    #expect(try open(TeamCBOR.fields([.uint(1), .text("口径"), .text("按天")])).payload != nil)
    for wrong in [
      TeamCBOR.fields([.uint(1), .text(String(repeating: "长", count: 50)), .text("按天")]),
      TeamCBOR.fields([.uint(1), .text("口径"), .text("按天"), nil, .text("别的")]),
      TeamCBOR.fields([.uint(3), .text("口径"), .text("按天")]),
    ] {
      let error = #expect(throws: TeamProtocolError.self) { try open(wrong) }
      #expect(error?.code == .invalidFormat)
    }
  }

  @Test func onlyThePublishedTextCounts() throws {
    let world = TeamWorld()
    let project = world.project("结算服务")
    let before = world.now.chains
    world.publish(.project, TeamCBOR.fields([.text("结算平台")]), in: project)
    let published = try object(world, key(.project, project), 2, in: project)
    let team = try record(world)
    let reader = TeamReader(
      record: try record(world, project, team: team), team: team, keys: keys(world, project))
    // The same lead signs another one for the same place, and the record says nothing of it.
    world.change { $0.chains = before }
    world.publish(.project, TeamCBOR.fields([.text("别的")]), in: project)
    let other = try object(world, key(.project, project), 2, in: project)
    #expect(try reader.open(published, key(.project, project), version: 2).payload != nil)
    let error = #expect(throws: TeamProtocolError.self) { try reader.open(other, key(.project, project), version: 2) }
    #expect(error?.code == .invalidObject)
  }

  @Test func aTextThatRefersToMoreOfTheRecordWaitsForIt() throws {
    let world = TeamWorld()
    var team = try record(world)
    _ = world.join("唐棠")
    let skill = world.skill("口径", "先核对，再入账")
    let sealed = try object(world, key(.resource, skill), 1)
    let early = TeamReader(record: team, team: nil, keys: keys(world))
    let error = #expect(throws: TeamProtocolError.self) { try early.open(sealed, key(.resource, skill), version: nil) }
    #expect(error?.code == .syncRequired)
    try team.add(world.chain().commits[1...], receiptKeys: world.receiptKeys)
    let reader = TeamReader(record: team, team: nil, keys: keys(world))
    #expect(try reader.open(sealed, key(.resource, skill), version: nil).point.team.seq == 1)
  }

  @Test func aTextSealedAgainOpensWithTheNewerKey() throws {
    let world = TeamWorld()
    let skill = world.skill("口径", "先核对，再入账")
    let resource = key(.resource, skill)
    _ = world.join("唐棠")
    let newer = keys(world).filter { $0.key == 2 }
    let team = try record(world)
    let reader = TeamReader(record: team, team: nil, keys: newer)
    #expect(try reader.open(object(world, resource, 1), resource, version: nil).payload == nil)

    world.sealAgain(.resource, id: skill, version: 1)
    var sealed = try object(world, resource, 1)
    let payload = try #require(try reader.open(sealed, resource, version: nil).payload)
    #expect(try TeamText.Resource(payload).text == "先核对，再入账")
    // A copy that does not pass is passed over for one that does.
    let good = sealed.wraps![0]
    sealed.wraps = [TeamWire.Object.Wrap(record: good.record, signature: sealed.signature), good]
    #expect(try reader.open(sealed, resource, version: nil).payload != nil)
    sealed.wraps = [TeamWire.Object.Wrap(record: good.record, signature: sealed.signature)]
    #expect(try reader.open(sealed, resource, version: nil).payload == nil)
  }

  @Test func whatSomebodyPublishedAfterTheyHadLeftOnlyWithdraws() throws {
    let world = TeamWorld()
    let tang = world.join("唐棠")
    let project = world.project("结算服务", with: [tang])
    world.commit([.projectGrant(account: tang.account, role: 1)], in: project)
    let (a, b) = (TeamWorld.id(901), TeamWorld.id(902))
    world.publish(.withdrawals, TeamWorld.list(TeamWorld.withdrawing(a, version: 1, ofProject: true)), in: project)
    let last = world.chain().commits.count - 1
    world.remove(tang)
    // The server takes two more, as if Tang had made them before.
    world.publish(.project, TeamCBOR.fields([.text("别的")]), in: project, by: tang.device, asOf: last)
    world.publish(
      .withdrawals, TeamWorld.list(TeamWorld.withdrawing(b, version: 3, ofProject: false)), in: project,
      by: tang.device, asOf: last)

    let team = try record(world)
    let record = try record(world, project, team: team)
    let effective = try TeamLocal.effective(project: record.verified, team: team.verified)
    let about = try #require(record.published(.project, id: TeamIDs.bytes(project)!, effective: effective))
    #expect(about.inForce == [1] && about.latest.version == 2)
    let lists = try #require(record.published(.withdrawals, id: TeamIDs.bytes(project)!, effective: effective))
    #expect(lists.inForce == [1, 2])
    let reader = TeamReader(record: record, team: team, keys: keys(world, project))
    let payloads = try lists.inForce.map { version in
      let sealed = try object(world, lists.key, version, in: project)
      return (version: version, payload: try #require(try reader.open(sealed, lists.key, version: version).payload))
    }
    let withdrawn = try TeamText.withdrawn(in: payloads)
    #expect(withdrawn.map(\.resource) == [a, b] && withdrawn.map(\.isTeams) == [false, true])
    #expect(withdrawn.map(\.version) == [1, 3])
    // Another version in force is another text to read.
    #expect(about.source != record.published(.project, id: about.key.id, effective: nil)?.source)
  }
}
