import Foundation
import Synchronization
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

    init(sharesBoth: Bool = false) throws {
      let world = TeamWorld()
      let admin = world.join("Admin")
      world.commit([.memberRole(account: admin.account, role: 1)])
      let holder = world.join("Holder")
      let person = world.join("Member")
      let project = world.project("Shared", with: [holder, person])
      world.project("Other", with: sharesBoth ? [holder, person] : [holder])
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

  @Test func aRestartBetweenProjectsKeepsTheFirstReceipt() async throws {
    let s = try Setting(sharesBoth: true)
    let phone = s.phone
    let key = try phone.vault.cacheKey(of: phone.place)
    let checkpoint = Mutex<SavedTeam?>(nil)
    let api = TeamServer(base: TeamWorld.url) { request in
      // Keep exactly what a restart would find at the first network wait after the receipt.
      if s.uploads.count == 1 {
        let saved: SavedTeam? = try phone.files.read("state", of: phone.place, key: key)
        checkpoint.withLock { if $0 == nil { $0 = saved } }
      }
      return try await s.world.fetch(request)
    } access: { _ in
      .token(phone.person.id)
    }
    await phone.start(api).refresh()
    let posts = s.world.now.asked.filter { $0.hasSuffix("/envelopes") }
    try #require(posts.count == 2 && posts[0] != posts[1])
    let saved = try #require(checkpoint.withLock { $0 })
    try phone.files.write(saved, as: "state", of: phone.place, key: key)
    await phone.start().refresh()
    #expect(s.world.now.asked.filter { $0.hasSuffix("/envelopes") } == posts + [posts[1]])
  }

  @Test func aReceiptThatCannotBeSavedDelaysTheNextProject() async throws {
    let s = try Setting(sharesBoth: true)
    let phone = s.phone
    let folder = phone.folder.url.appending(path: "\(phone.place.server)/\(phone.place.name)")
    let state = folder.appending(path: "state")
    let previous = folder.appending(path: "previous")
    let api = TeamServer(base: TeamWorld.url) { request in
      let result = try await s.world.fetch(request)
      if request.httpMethod == "POST", request.url?.path.hasSuffix("/envelopes") == true, s.uploads.count == 1 {
        try FileManager.default.moveItem(at: state, to: previous)
        try FileManager.default.createDirectory(at: state, withIntermediateDirectories: false)
      }
      return result
    } access: { _ in
      .token(phone.person.id)
    }
    let sync = phone.start(api)
    await sync.refresh()
    #expect(s.uploads.count == 1)
    try FileManager.default.removeItem(at: state)
    try FileManager.default.moveItem(at: previous, to: state)
    await sync.refresh(open: s.world.id)
    await phone.start().refresh()
    let posts = s.world.now.asked.filter { $0.hasSuffix("/envelopes") }
    #expect(posts.count == 2 && Set(posts).count == 2)
  }

  @Test(arguments: [3, 4])
  func aMismatchedCachedKeyWaitsWithoutHoldingUpAnotherEpoch(_ bad: Int) async throws {
    let good = bad == 3 ? 4 : 3
    let s = try Setting()
    s.world.change { $0.standing[s.person.id] = "suspended" }
    await s.phone.start().refresh()
    var keys = try #require(try s.phone.keys)
    let original = try #require(keys[s.project][UInt64(bad)])
    let wrong = try #require(keys[s.project][UInt64(good)])
    keys[s.project][UInt64(bad)] = wrong
    try s.phone.vault.write(keys, as: .keys, of: s.phone.place)
    let sender = TeamSuite.deviceID(s.phone.device.keys)
    s.world.change {
      $0.standing[s.person.id] = "active"
      $0.chains[s.project]!.envelopes[sender]![UInt64(bad)] = nil
    }
    let sync = s.phone.start()
    await sync.refresh()
    #expect(s.epochs == [[good]])
    let project = try #require(await sync.team?.projects.first { $0.id == s.project })
    #expect(project.key == (bad == 4 ? .awaited : .here))
    s.world.handOver(s.project, to: s.phone.device, epochs: [UInt64(bad)])
    await sync.refresh(open: s.world.id)
    #expect(s.epochs == [[good], [bad]])
    #expect(try s.phone.keys?[s.project][UInt64(bad)] == original)
  }

  @Test func theApproverWaitsUntilProjectWritesResume() async throws {
    let world = TeamWorld()
    let lead = world.join("Lead")
    let member = world.join("Member")
    let project = world.project("Shared", with: [lead])
    world.commit([.projectGrant(account: lead.account, role: 1)], in: project)
    let phone = try TestPhone(world, world.owner)
    let sync = phone.start()
    await sync.refresh(open: world.id)
    let other = try TestPhone(world, world.owner, isApproved: false)
    let applicant = other.start()
    await applicant.refresh(open: world.id)
    try await applicant.ask(world.id)
    let code = try #require(await applicant.scanCode(in: world.id))
    guard case .device(let device, _, let scanned) = try await sync.read(code: code) else {
      throw TeamObstacle.gone
    }
    try await sync.approve(device, by: .code(scanned), in: world.id)

    // A grant signed against the old team head after the lead left pauses project writes.
    let before = world.chain().commits.count - 1
    world.remove(lead)
    world.commit([.projectGrant(account: member.account, role: 2)], by: lead.device, in: project, asOf: before)
    await sync.refresh(open: world.id)
    #expect(!world.now.asked.contains { $0.hasSuffix("\(project)/envelopes") })
    // The new team head also requires removing the former lead from the project.
    world.commit(
      [.projectRevoke(account: lead.account, reason: 2), .projectRevoke(account: member.account, reason: 1)],
      in: project)
    await phone.start().refresh()
    let recipient = TeamSuite.deviceID(world.request(device.id).keys)
    #expect(world.chain(project).envelopes[recipient]?[1] != nil)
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
      .nothing, .refusal(409, "rekey_pending"), .page(404), .json(200, [:]),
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

  @Test(arguments: [false, true])
  func aManualRefreshWaitsForTheDeliveryLimitAndRechecksAccess(_ revoked: Bool) async throws {
    let s = try Setting()
    let sync = s.phone.start()
    s.world.change { $0.once["\(s.project)/envelopes"] = .limited(60) }
    await sync.refresh()
    #expect(s.epochs == [[4, 3]])
    s.world.pass(59)
    await sync.refresh(open: s.world.id)
    #expect(s.epochs == [[4, 3]])
    if revoked { s.world.revoke(s.replacement) }
    s.world.pass(1)
    await sync.refresh(open: s.world.id)
    #expect(s.epochs == (revoked ? [[4, 3]] : [[4, 3], [4, 3]]))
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

  @Test func aFourthSenderIsolatesAFullEpochAcrossRestarts() async throws {
    let s = try Setting()
    // Three different accounts already supplied the newest epoch. The fourth sender
    // gets a conflict for the entire transaction if it contains that slot.
    let api = TeamServer(base: TeamWorld.url) { request in
      if let body = request.httpBody, request.url?.path.hasSuffix("/envelopes") == true,
        case .array(let rows)? = try JSONDecoder().decode(JSONValue.self, from: body)["envelopes"],
        rows.contains(where: { $0["epoch"]?.intValue == 4 })
      {
        s.world.change { $0.once["\(s.project)/envelopes"] = .refusal(409, "team_conflict") }
      }
      return try await s.world.fetch(request)
    } access: { _ in
      .token(s.phone.person.id)
    }
    await s.phone.start(api).refresh()
    #expect(s.epochs == [[4, 3]])
    for _ in 0..<8 {
      s.world.pass(60)
      await s.phone.start(api).refresh()
    }
    #expect(s.epochs.filter { $0 == [3] }.count == 1)
    #expect(s.epochs.filter { $0 == [4] }.count == 3)
    #expect(s.epochs.count == 5)
    let recipient = TeamSuite.deviceID(s.replacement.keys)
    #expect(s.world.chain(s.project).envelopes[recipient]?.keys.sorted() == [3])
  }

  @Test func aConflictNeedsNewPermissionBeforeTryingSmallerBatches() async throws {
    let s = try Setting()
    s.world.change { $0.once["\(s.project)/envelopes"] = .refusal(409, "team_conflict") }
    await s.phone.start().refresh()
    s.world.revoke(s.replacement)
    await s.phone.start().refresh()
    #expect(s.epochs == [[4, 3]])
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
    let lastPage = (s.world.chain(project).commits.count - 1) / 2 * 2
    s.world.change {
      $0.next["\(project)/chain/from/\(lastPage)"] = { state in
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
