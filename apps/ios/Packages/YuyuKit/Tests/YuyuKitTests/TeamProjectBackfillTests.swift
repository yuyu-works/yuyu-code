import Foundation
import Testing

@testable import YuyuKit

struct TeamProjectBackfillTests {
  /// A member replaces their last device. The admin who approves it has never been in the project.
  private struct Setting {
    let world: TeamWorld
    let phone: TestPhone
    let project: String
    let person: TeamWorld.Person
    let replacement: TeamGeneratedDevice

    init() throws {
      let world = TeamWorld()
      let admin = world.join("Admin")
      world.commit([.memberRole(account: admin.account, role: 1)])
      let holder = world.join("Holder")
      let person = world.join("Member")
      let project = world.project("Shared", with: [holder, person])
      world.project("Other", with: [holder])
      let phone = try TestPhone(world, holder)
      world.disown(person.device)
      world.renew()
      let replacement = TeamSuite.generateDevice()
      world.add(replacement, of: person, method: 4, by: admin.device, handsOver: false)
      (self.world, self.phone, self.project) = (world, phone, project)
      (self.person, self.replacement) = (person, replacement)
    }

    var uploads: [JSONValue] { world.now.sent.filter { $0["senderDeviceId"] != nil } }

    var epochs: [[Int]] {
      uploads.map { body in
        guard case .array(let rows)? = body["envelopes"] else { return [] }
        return rows.compactMap { $0["epoch"]?.intValue }
      }
    }
  }

  @Test func aProjectPeerSuppliesTheReplacementOnce() async throws {
    let s = try Setting()
    let sync = s.phone.start()
    await sync.refresh()
    // The grant was at epoch 3. The old device's revocation made epoch 4.
    #expect(s.epochs == [[4, 3]])
    let delivery = try #require(s.uploads.first)
    #expect(delivery["senderDeviceId"]?.stringValue == s.phone.id)
    let id = TeamSuite.deviceID(s.replacement.keys)
    let chain = s.world.chain(s.project)
    let received = try #require(chain.envelopes[id])
    #expect(received.keys.sorted() == [3, 4])
    for epoch in received.keys {
      let key = try #require(chain.keys[epoch])
      let scope = s.world.now.scope(s.project)
      let check = try TeamSuite.keyCheck(scope: scope, epoch: epoch, key: key)
      let context = TeamEnvelopeContext(scope: scope, epoch: epoch, recipient: id, check: check)
      let envelope = try #require(received[epoch]?.first)
      let opened = try TeamEnvelope.open(context, privateKey: s.replacement.kemSecret, sealed: envelope)
      #expect(opened == key)
    }
    #expect(s.world.chain().envelopes[id] == nil)
    s.world.change { $0.asked = [] }
    await sync.refresh(open: s.world.id)
    await s.phone.start().refresh()
    #expect(!s.world.now.asked.contains { $0.contains("envelopes") })
    #expect(s.world.now.alarms.isEmpty)
  }

  @Test func theReplacementDoesNotSendKeysToItself() async throws {
    let world = TeamWorld()
    let person = world.join("Member")
    let project = world.project("Shared", with: [person])
    world.disown(person.device)
    world.renew()
    let phone = try TestPhone(world, person, isApproved: false)
    world.add(phone.device, of: person, method: 4, by: world.owner.device)
    try phone.vault.write(TeamVault.Device(phone.device), as: .device, of: phone.place)
    await phone.start().refresh()
    #expect(try phone.keys?[project][3] != nil)
    #expect(!world.now.asked.contains { $0.hasSuffix("/envelopes") })
  }

  @Test func missingEarlierKeysAreSuppliedWhenTheyArrive() async throws {
    let s = try Setting()
    let sender = TeamSuite.deviceID(s.phone.device.keys)
    s.world.change { $0.chains[s.project]!.envelopes[sender]![3] = nil }
    let sync = s.phone.start()
    await sync.refresh()
    #expect(s.epochs == [[4]])
    s.world.handOver(s.project, to: s.phone.device, epochs: [3])
    await sync.refresh(open: s.world.id)
    #expect(s.epochs == [[4], [3]])
  }

  @Test func aProjectRotationResumesDeliveryOnTheNextRefresh() async throws {
    let s = try Setting()
    let sync = s.phone.start()
    // Let another client handle the rotation. Only the project record advances.
    s.world.change { $0.wait(for: "something_new", in: s.project) }
    await sync.refresh()
    #expect(s.uploads.isEmpty)
    s.world.renew()
    await sync.refresh()
    #expect(s.epochs == [[4, 3]])
  }

  @Test func rotationAlreadySuppliedTheLatestKey() async throws {
    let s = try Setting()
    let another = s.world.join("New member")
    s.world.commit([.projectGrant(account: another.account, role: 2)], in: s.project)
    await s.phone.start().refresh()
    #expect(s.epochs == [[4, 3]])
    #expect(s.world.chain(s.project).envelopes[TeamSuite.deviceID(s.replacement.keys)]?.keys.sorted() == [3, 4, 5])
  }

  @Test func unfinishedDeliveriesResumeAfterAnotherLook() async throws {
    let unavailable: [TeamWorld.Answer] = [
      .nothing, .busy, .refusal(409, "rekey_pending"), .page(404), .json(200, [:]),
    ]
    for answer in unavailable {
      let s = try Setting()
      s.world.change { $0.once["\(s.project)/envelopes"] = answer }
      let sync = s.phone.start()
      await sync.refresh()
      #expect(s.epochs == [[4, 3]])
      await sync.refresh()
      #expect(s.epochs == [[4, 3], [4, 3]])
      await s.phone.start().refresh()
      #expect(s.uploads.count == 2)
    }
  }

  @Test func aLostReceiptIsReconciledWithoutReplacingTheEnvelopes() async throws {
    let s = try Setting()
    s.world.change { $0.lost = ["\(s.project)/envelopes"] }
    await s.phone.start().refresh()
    let id = TeamSuite.deviceID(s.replacement.keys)
    let saved = try #require(s.world.chain(s.project).envelopes[id])
    await s.phone.start().refresh()
    await s.phone.start().refresh()
    #expect(s.uploads.count == 2)
    #expect(s.world.chain(s.project).envelopes[id] == saved)
  }

  @Test func serverAlreadyHasTheseEnvelopes() async throws {
    let s = try Setting()
    s.world.change { $0.once["\(s.project)/envelopes"] = .json(200, ["stored": 0]) }
    await s.phone.start().refresh()
    await s.phone.start().refresh()
    #expect(s.epochs == [[4, 3]])
  }

  @Test func noDeliveryUntilMembershipAndBothRecordsAreCurrent() async throws {
    let s = try Setting()
    let sync = s.phone.start()
    s.world.change { $0.standing[s.person.id] = "suspended" }
    await sync.refresh(open: s.world.id)
    s.world.change {
      $0.standing[s.person.id] = "active"
      $0.isRestoring = true
    }
    await sync.refresh(open: s.world.id)
    s.world.change {
      $0.isRestoring = false
      $0.once["/rekey"] = .nothing
    }
    await sync.refresh(open: s.world.id)
    #expect(s.uploads.isEmpty)
    await sync.refresh(open: s.world.id)
    #expect(s.epochs == [[4, 3]])
  }

  @Test func pendingWorkDoesNotAuthorizeAnotherAttempt() async throws {
    for reason in ["revoke", "project", "team"] {
      let s = try Setting()
      s.world.change { $0.once["\(s.project)/envelopes"] = .nothing }
      await s.phone.start().refresh()
      switch reason {
      case "revoke": s.world.revoke(s.replacement)
      case "project": s.world.commit([.projectRevoke(account: s.person.account, reason: 1)], in: s.project)
      default: s.world.remove(s.person)
      }
      await s.phone.start().refresh()
      #expect(s.epochs == [[4, 3]])
    }
  }

  @Test func anUnsignedRevocationAlreadyDefersDelivery() async throws {
    let s = try Setting()
    s.world.disown(s.replacement)
    let sync = s.phone.start()
    await sync.refresh()
    await sync.settle()
    #expect(s.uploads.isEmpty)
  }

  @Test func aNewGrantCannotInheritPendingWork() async throws {
    let s = try Setting()
    s.world.change { $0.once["/envelopes"] = .nothing }
    await s.phone.start().refresh()
    s.world.commit([.projectRevoke(account: s.person.account, reason: 1)], in: s.project)
    s.world.commit([.projectGrant(account: s.person.account, role: 2)], in: s.project)
    await s.phone.start().refresh()
    #expect(s.epochs == [[4, 3]])
    #expect(s.world.chain(s.project).envelopes[TeamSuite.deviceID(s.replacement.keys)]?.keys.sorted() == [6])
  }

  @Test func incompleteDeviceAndMemberListsDoNotAuthorizeSending() async throws {
    let s = try Setting()
    let sync = s.phone.start()
    s.world.change { $0.once["/devices"] = .json(200, ["devices": []]) }
    await sync.refresh(open: s.world.id)
    s.world.change { $0.once["/members"] = .json(200, ["members": []]) }
    await sync.refresh(open: s.world.id)
    #expect(s.uploads.isEmpty)
    await sync.refresh(open: s.world.id)
    #expect(s.epochs == [[4, 3]])
  }

  @Test func aChangedProjectHeadDefersSending() async throws {
    let s = try Setting()
    let (lead, account, project) = (s.world.owner.device, s.person.account, s.project)
    s.world.change {
      $0.next["\(project)/resources"] = { state in
        state.commit([.projectRevoke(account: account, reason: 1)], by: lead, in: project)
      }
    }
    await s.phone.start().refresh()
    #expect(s.uploads.isEmpty)
  }

  @Test func aLaterApprovalIsFoundWithoutOpeningTheTeam() async throws {
    let world = TeamWorld()
    let admin = world.join("Admin")
    world.commit([.memberRole(account: admin.account, role: 1)])
    let holder = world.join("Holder")
    let member = world.join("Member")
    let project = world.project("Shared", with: [holder, member])
    let phone = try TestPhone(world, holder)
    let sync = phone.start()
    await sync.refresh()
    world.disown(member.device)
    world.renew()
    await sync.refresh(timed: true)
    #expect(!world.now.asked.contains { $0.hasSuffix("/envelopes") })

    // Only the team record advances after this full project read.
    let replacement = TeamSuite.generateDevice()
    world.add(replacement, of: member, method: 4, by: admin.device, handsOver: false)
    await sync.refresh(timed: true)
    let deliveries = world.chain(project).envelopes[TeamSuite.deviceID(replacement.keys)]
    #expect(deliveries?.keys.sorted() == [3, 4])
    _ = world.join("Another member")
    await sync.refresh(timed: true)
    #expect(world.now.asked.filter { $0.hasSuffix("/envelopes") }.count == 1)
  }
}
