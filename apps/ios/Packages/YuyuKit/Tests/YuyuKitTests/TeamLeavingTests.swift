import Foundation
import Synchronization
import Testing

@testable import YuyuKit

struct TeamLeavingTests {
  private struct Setting {
    let world = TeamWorld()
    let phone: TestPhone
    let me: TeamWorld.Person
    let project: String
    let other: String

    init(owner: Bool = false) throws {
      let member = world.join("River")
      me = owner ? world.owner : member
      project = world.project("Atlas", with: [member])
      other = world.project("Maps", with: [member])
      _ = world.skill("Notes", "Project notes", in: project)
      _ = world.skill("Map", "Map notes", in: other)
      phone = try TestPhone(world, me)
      grants()
    }

    func grants(lead: Bool = false, alone: Bool = false) {
      let team = world.id
      let otherPerson = world.now.people.keys.first { $0 != me.id }!
      let mine: JSONValue = ["accountId": .string(me.id), "role": lead ? "lead" : "member"]
      let theirs: JSONValue = ["accountId": .string(otherPerson), "role": lead ? "member" : "lead"]
      world.change {
        $0.instead["\(project)/members"] = .json(200, ["members": alone ? [mine] : [mine, theirs]])
        $0.instead["\(other)/members"] = .json(
          200, ["members": [mine, ["accountId": .string(otherPerson), "role": "lead"]]])
        $0.instead["/\(team)/leave"] = .json(200, ["accountId": .string(me.id), "status": "removed"])
        $0.instead["/\(project)/leave"] = .json(200, ["accountId": .string(me.id)])
      }
    }

    func open() async throws -> TeamSync {
      let sync = phone.start()
      _ = try await phone.look(sync)
      return sync
    }

    /// Change just the live grants, after the phone has loaded its saved team.
    func listProjects(_ count: Int) -> [String] {
      let ids = (0..<count).map { TeamWorld.id(1000 + $0) }
      world.change { state in
        state.asked = []
        state.instead["/projects"] = .json(200, ["projects": .array(ids.map { ["id": .string($0)] })])
        state.instead["/members"] = state.instead["\(project)/members"]
      }
      return ids
    }

    var posts: [String] { world.now.asked.filter { $0.hasSuffix("/leave") } }
  }

  @Test(arguments: [2, 38, 39, 48, 49, 65, 99], [0, 60])
  func previewAndConfirmationShareTheMinute(count: Int, delay: Int) async throws {
    let s = try Setting()
    try await s.open().end()
    let requests = Mutex<[TimeInterval]>([])
    let api = TeamServer(base: TeamWorld.url) { request in
      let now = s.world.now.elapsed
      let limited = requests.withLock { times in
        times.removeAll { now - $0 >= 60 }
        times.append(now)
        return times.count > 120
      }
      if limited { s.world.change { $0.front = .refusal(429, "rate_limited") } }
      return try await s.world.fetch(request)
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    await sync.load()
    let team = s.world.id
    let ids = s.listProjects(count)
    let members = ids.map { "GET /\(team)/projects/\($0)/members" }
    let list = "GET /\(team)/projects"
    let forward = ["GET ", list] + members
    let start = s.world.now.elapsed
    let review = try await sync.reviewLeave(team)
    #expect(s.world.now.asked == forward)
    s.world.pass(TimeInterval(delay))
    #expect(try await sync.leave(review) == .cleared)
    let reverse = [list] + members.reversed()
    #expect(s.world.now.asked == forward + forward + reverse + ["POST /\(team)/leave"])
    // Even at 65 projects (200 reads), the final member check and POST belong to the same minute.
    #expect(requests.withLock { $0.count } >= 2)
    if count == 2 || (delay == 60 && count <= 48) {
      #expect(s.world.now.elapsed == start + TimeInterval(delay))
    }
  }

  @Test func aRefusedLeaveIsNeverSentTwice() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let keys = try s.phone.keys
    let review = try await sync.reviewLeave(s.world.id)
    s.world.change { $0.once["/leave"] = .refusal(401, "unauthorized") }
    await #expect(throws: TeamLeaveError.signIn) { try await sync.leave(review) }
    #expect(s.posts.count == 1)
    #expect(try s.phone.keys == keys)
    #expect(await s.phone.start().team?.id == s.world.id)
  }

  @Test(.timeLimit(.minutes(1)), arguments: [false, true])
  func cancellingAWaitLeavesNoPendingDeparture(signOut: Bool) async throws {
    let s = try Setting()
    try await s.open().end()
    let keys = try s.phone.keys
    let waiting = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    defer { resume.continuation.finish() }
    var time = s.world.time
    time.sleep = { _ in
      waiting.continuation.yield()
      for await _ in resume.stream { break }
      try Task.checkCancellation()
    }
    let sync = s.phone.start(time: time)
    await sync.load()
    _ = s.listProjects(49)
    let review = try await sync.reviewLeave(s.world.id)
    let leaving = Task {
      defer { waiting.continuation.finish() }
      return try await sync.leave(review)
    }
    for await _ in waiting.stream { break }
    #expect(s.world.now.asked.count == 99)
    if signOut { await sync.end() } else { leaving.cancel() }
    await #expect(throws: TeamLeaveError.self) { try await leaving.value }
    #expect(s.world.now.asked.count == 99 && s.posts.isEmpty)
    #expect(try s.phone.keys == keys)
    #expect(await s.phone.start().team?.id == s.world.id)
  }

  @Test func onlyTheOwnerOfTheTeamHasToTransferIt() async throws {
    let s = try Setting(owner: true)
    let sync = try await s.open()
    await #expect(throws: TeamLeaveError.owner) { try await sync.reviewLeave(s.world.id) }
    let review = try await sync.reviewLeave(s.world.id, project: s.project)
    #expect(review.emptyProjects.isEmpty)
    #expect(s.posts.isEmpty)
  }

  @Test func checkCurrentGrantsTwiceAndNeverEmptyAProjectWithoutConsent() async throws {
    let s = try Setting()
    let sync = try await s.open()
    s.grants(lead: true)
    await #expect(throws: TeamLeaveError.lastLead(["Atlas"])) { try await sync.reviewLeave(s.world.id) }
    s.grants(lead: true, alone: true)
    await #expect(throws: TeamLeaveError.lastMember) { try await sync.reviewLeave(s.world.id, project: s.project) }
    let review = try await sync.reviewLeave(s.world.id)
    #expect(review.emptyProjects == ["Atlas"])
    s.grants()
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    let again = try await sync.reviewLeave(s.world.id)
    s.grants(lead: true, alone: true)
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(again) }
    #expect(s.posts.isEmpty)
  }

  @Test func leavingAProjectClearsOnlyItsKeysAndCachedTextEvenForALead() async throws {
    let s = try Setting(owner: true)
    let sync = try await s.open()
    let team = try #require(await sync.team)
    let removed = try #require(team.resources.first { $0.id.project == s.project })
    let kept = try #require(team.resources.first { $0.id.project == s.other })
    #expect(team.projects.first { $0.id == s.project }?.isLead == true)
    let saved = try s.phone.keys
    var keys = try #require(saved)
    #expect(keys.projects.removeValue(forKey: s.project) != nil)
    let review = try await sync.reviewLeave(s.world.id, project: s.project)
    #expect(s.posts.isEmpty)
    #expect(try await sync.leave(review) == .cleared)
    #expect(s.posts == ["POST /\(s.world.id)/projects/\(s.project)/leave"])
    #expect(s.world.now.sent.last == .object([:]))
    #expect(try s.phone.keys == keys)
    #expect(try !s.phone.files.names(of: s.phone.place).contains(TeamSync.file(of: removed.id)))
    for app in [sync, s.phone.start()] {
      let after = try #require(await app.team)
      #expect(after.projects.map(\.id) == [s.other])
      #expect(after.projectCount == 1 && after.phone == .approved)
      #expect(await app.text(of: removed.id, in: s.world.id) == nil)
      #expect(await app.text(of: kept.id, in: s.world.id) == "Map notes")
    }
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    #expect(s.posts.count == 1)
  }

  @Test func leavingClosesOnlyPagesInTheDepartingScope() {
    let id = TeamResource.ID(resource: "notes", project: "atlas", version: 1, digest: Data())
    var shared = id
    shared.project = nil
    let project = TeamRoute(team: "one", page: .project("atlas"))
    let page = TeamRoute(team: "one", page: .resource(id, from: "atlas"))
    let fromList = TeamRoute(team: "one", page: .resource(id))
    let fromProject = TeamRoute(team: "one", page: .resource(shared, from: "atlas"))
    let list = TeamRoute(team: "one", page: .resources)
    let sharedPage = TeamRoute(team: "one", page: .resource(shared))
    let other = TeamRoute(team: "one", page: .project("maps"))
    let otherPage = TeamRoute(team: "one", page: .resource(shared, from: "maps"))
    let elsewhere = TeamRoute(team: "two", page: .resource(id))
    var stack = [project, page, list, fromList, fromProject, sharedPage, other, otherPage, elsewhere]
    stack.removeAll { $0.isIn("one", project: "atlas") }
    #expect(stack == [list, sharedPage, other, otherPage, elsewhere])
    stack.removeAll { $0.isIn("one", project: nil) }
    #expect(stack == [elsewhere])
  }

  enum Reply: Sendable { case confirmed, lost, refused }

  @Test(arguments: [Reply.confirmed, .lost, .refused])
  func projectTextOpenedDuringConfirmation(_ reply: Reply) async throws {
    let s = try Setting()
    s.world.skill("Shared", "Team notes")
    let paused = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      let sent = request.url?.lastPathComponent == "leave"
      let checking =
        request.url!.path().hasSuffix("\(s.project)/members")
        && s.world.now.asked.count(where: { $0.hasSuffix("\(s.project)/members") }) == 2
      // A refused request briefly blocks new reads. For the other outcomes, open the text before dispatch.
      if reply == .refused ? sent : checking {
        paused.continuation.finish()
        for await _ in resume.stream { break }
      }
      if sent, reply == .lost {
        s.world.change { $0.isAway = true }
        throw URLError(.networkConnectionLost)
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    let before = try await s.phone.look(sync)
    let review = try await sync.reviewLeave(before.id, project: s.project)
    let id = try #require(before.resources.first { $0.id.project == s.project }?.id)
    let shared = try #require(before.resources.first { $0.id.project == nil }?.id)
    let other = try #require(before.resources.first { $0.id.project == s.other }?.id)
    let page = TeamRoute(team: before.id, page: .resource(id, from: s.project))
    let fromProject = TeamRoute(team: before.id, page: .resource(shared, from: s.project))
    let sharedPage = TeamRoute(team: before.id, page: .resource(shared))
    let otherPage = TeamRoute(team: before.id, page: .resource(other, from: s.other))
    if reply == .refused { s.world.change { $0.once["/leave"] = .refusal(409, "last_lead") } }
    let leaving = Task {
      defer { paused.continuation.finish() }
      return try await sync.leave(review)
    }
    for await _ in paused.stream { break }
    defer { resume.continuation.finish() }
    if reply == .refused {
      #expect(await sync.text(of: id, in: before.id) == nil)
      resume.continuation.finish()
      await #expect(throws: TeamLeaveError.lastLead([])) { try await leaving.value }
      let current = try #require(await sync.team)
      let restored = await sync.text(of: id, in: before.id)
      #expect(TeamResourceRead(page, text: restored, in: current)?.text(in: current) == "Project notes")
      return
    }
    #expect(s.posts.isEmpty)
    let text = try #require(await sync.text(of: id, in: before.id))
    let opened = try #require(TeamResourceRead(page, text: text, in: before))
    let kept = try #require(TeamResourceRead(otherPage, text: "Map notes", in: before))
    let teamText = try #require(TeamResourceRead(sharedPage, text: "Team notes", in: before))
    let projectText = try #require(TeamResourceRead(fromProject, text: "Team notes", in: before))
    #expect(opened.text(in: before) == "Project notes")

    resume.continuation.finish()
    if reply == .lost {
      await #expect(throws: TeamLeaveError.unconfirmed) { try await leaving.value }
    } else {
      #expect(try await leaving.value == .cleared)
    }
    let after = try #require(await sync.team)
    #expect(opened.text(in: after) == nil)
    #expect(TeamResourceRead(page, text: text, in: after) == nil)
    #expect(projectText.text(in: after) == nil)
    #expect(teamText.text(in: after) == "Team notes")
    #expect(kept.text(in: after) == "Map notes")
  }

  @Test func leavingATeamDoesNotForgetAnotherAccount() async throws {
    let s = try Setting()
    let other = s.phone.start(as: s.world.owner)
    _ = try await s.phone.look(other)
    await other.end()
    let sync = try await s.open()
    let review = try await sync.reviewLeave(s.world.id)
    let restarted = s.phone.start()
    await #expect(throws: TeamLeaveError.changed) { try await restarted.leave(review) }
    #expect(s.posts.isEmpty)
    #expect(try await sync.leave(review) == .cleared)
    #expect(s.posts == ["POST /\(s.world.id)/leave"])
    #expect(s.world.now.sent.last == .object([:]))
    #expect(await sync.load().isEmpty)
    #expect(await s.phone.start().load().isEmpty)
    #expect(try s.phone.files.names(of: s.phone.place).isEmpty)
    #expect(!s.phone.box.items.keys.contains { $0.contains(s.phone.place.name) })
    #expect(!s.phone.backup.marks.has(s.phone.place))
    #expect(await s.phone.start(as: s.world.owner).team?.id == s.world.id)
  }

  @Test func aRefusalOrWrongReceiptDoesNotClearAnything() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let keys = try s.phone.keys
    s.world.change { $0.isRestoring = true }
    await #expect(throws: TeamLeaveError.restoring) { try await sync.reviewLeave(s.world.id) }
    s.world.change { $0.isRestoring = false }
    let answers: [TeamWorld.Answer] = [
      .refusal(409, "last_lead"), .refusal(404, "not_found"), .nothing, .page(200),
      .json(200, ["accountId": .string(s.me.id)]),
      .json(200, ["accountId": .string(s.world.owner.id), "status": "removed"]),
    ]
    for answer in answers {
      let review = try await sync.reviewLeave(s.world.id)
      s.world.change { $0.once["/leave"] = answer }
      await #expect(throws: TeamLeaveError.self) { try await sync.leave(review) }
      #expect(try s.phone.keys == keys)
      #expect(await s.phone.start().team?.projects.count == 2)
    }
    #expect(s.posts.count == answers.count)
  }

  @Test func aRequestThatCannotBeSavedNeverGoesOut() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let keys = try s.phone.keys
    let review = try await sync.reviewLeave(s.world.id)
    let file = s.phone.folder.url.appending(path: "s1/\(s.phone.place.name)/state")
    let copy = file.appendingPathExtension("saved")
    try FileManager.default.moveItem(at: file, to: copy)
    try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
    await #expect(throws: TeamLeaveError.storage) { try await sync.leave(review) }
    #expect(s.posts.isEmpty)
    #expect(try s.phone.keys == keys)
    #expect(await sync.team?.projects.count == 2)
    try FileManager.default.removeItem(at: file)
    try FileManager.default.moveItem(at: copy, to: file)
    #expect(await s.phone.start().team?.projects.count == 2)
  }

  @Test func aFailedLocalWriteRetriesOnlyCleanupAfterRestart() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let review = try await sync.reviewLeave(s.world.id, project: s.project)
    s.phone.box.refused = ".keys"
    #expect(try await sync.leave(review) == .cleanupPending)
    #expect(await sync.team?.projects.map(\.id) == [s.other])
    #expect(await s.phone.start().team?.projects.map(\.id) == [s.other])
    s.phone.box.refused = nil
    #expect(await s.phone.start().team?.projects.map(\.id) == [s.other])
    #expect(try s.phone.keys?.projects[s.project] == nil)
    #expect(try s.phone.keys?.projects[s.other] != nil)
    #expect(s.posts.count == 1)
  }

  @Test(arguments: [false, true])
  func aLostReceiptIsNotPermissionToDeleteOrRepeat(_ wholeTeam: Bool) async throws {
    let s = try Setting()
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if request.url?.lastPathComponent == "leave" {
        s.world.change { $0.isAway = true }
        throw URLError(.networkConnectionLost)
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    let before = try await s.phone.look(sync)
    let text = try #require(before.resources.first { $0.id.project == s.project })
    let keys = try s.phone.keys
    let review = try await sync.reviewLeave(s.world.id, project: wholeTeam ? nil : s.project)
    await #expect(throws: TeamLeaveError.unconfirmed) { try await sync.leave(review) }
    let restarted = s.phone.start()
    for app in [sync, restarted] {
      let team = await app.team
      #expect((team == nil) == wholeTeam)
      if !wholeTeam { #expect(team?.projects.map(\.id) == [s.other]) }
      #expect(await app.text(of: text.id, in: s.world.id) == nil)
    }
    s.world.change {
      $0.isAway = false
      $0.isRestoring = true
    }
    await restarted.refresh(open: s.world.id)
    #expect(await restarted.text(of: text.id, in: s.world.id) == nil)
    s.world.change {
      $0.isRestoring = false
      if !wholeTeam {
        $0.instead["/projects"] = .json(200, ["projects": [["id": .string(s.other), "role": "member"]]])
      }
    }
    if !wholeTeam {
      let after = try await s.phone.look(restarted)
      #expect(after.projects.map(\.id) == [s.other])
      #expect(await restarted.text(of: text.id, in: s.world.id) == nil)
      s.world.change { $0.instead["/projects"] = nil }
    }
    #expect(try s.phone.keys == keys)
    let restored = try await s.phone.look(restarted)
    #expect(restored.projects.count == 2)
    #expect(await restarted.text(of: text.id, in: s.world.id) == "Project notes")
    #expect(s.posts.count == 1)
  }

  @Test func aChangeWhileCheckingOtherProjectsRequiresAnotherReview() async throws {
    let s = try Setting()
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if request.url!.path().hasSuffix("\(s.other)/members"),
        s.world.now.asked.count(where: { $0.hasSuffix("\(s.other)/members") }) == 2
      {
        s.grants(lead: true)
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    _ = try await s.phone.look(sync)
    let review = try await sync.reviewLeave(s.world.id)
    await #expect(throws: TeamLeaveError.lastLead(["Atlas"])) { try await sync.leave(review) }
    #expect(s.posts.isEmpty)
  }

  @Test func aReviewCannotFollowAnAccountChangeOrBeReusedOnFailure() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let review = try await sync.reviewLeave(s.world.id)
    s.world.change { $0.access = .signedOut }
    await #expect(throws: TeamLeaveError.signIn) { try await sync.leave(review) }
    s.world.change { $0.access = nil }
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    let second = try await sync.reviewLeave(s.world.id)
    await sync.end()
    let other = s.phone.start(as: s.world.owner)
    _ = try await s.phone.look(other)
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(second) }
    await #expect(throws: TeamLeaveError.changed) { try await other.leave(second) }
    #expect(s.posts.isEmpty)
  }

  @Test func aListStartedBeforeLeavingCannotBringTheTeamBack() async throws {
    let s = try Setting()
    let fetched = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if request.url?.lastPathComponent == "teams", s.world.now.asked.count(where: { $0 == "GET " }) == 3 {
        fetched.continuation.finish()
        for await _ in resume.stream { break }
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    _ = try await s.phone.look(sync)
    let review = try await sync.reviewLeave(s.world.id)
    let listing = Task {
      defer { fetched.continuation.finish() }
      await sync.refresh()
    }
    for await _ in fetched.stream { break }
    defer { resume.continuation.finish() }
    #expect(try await sync.leave(review) == .cleared)
    resume.continuation.finish()
    await listing.value
    #expect(await sync.load().isEmpty)
    #expect(await s.phone.start().load().isEmpty)
    #expect(s.phone.box.items.isEmpty)
  }

  @Test func aReceiptArrivingDuringSignOutStillClearsOnlyTheOriginalMembership() async throws {
    let s = try Setting()
    let sent = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if request.url?.lastPathComponent == "leave" {
        sent.continuation.finish()
        for await _ in resume.stream { break }
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    _ = try await s.phone.look(sync)
    let review = try await sync.reviewLeave(s.world.id)
    let leaving = Task {
      defer { sent.continuation.finish() }
      return try await sync.leave(review)
    }
    for await _ in sent.stream { break }
    let ending = Task { await sync.end() }
    while await !sync.isOver { await Task.yield() }
    resume.continuation.finish()
    await ending.value
    #expect(try await leaving.value == .cleared)
    #expect(await s.phone.start().load().isEmpty)
    #expect(s.phone.box.items.isEmpty)
    #expect(s.posts.count == 1)
  }
}
