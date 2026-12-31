import Foundation
import Synchronization
import Testing

@testable import YuyuKit

struct TeamLeavingTests {
  @Test func anUpdateRefusingLeaveKeepsTheTeamReadable() async throws {
    let setting = try Setting()
    let sync = try await setting.open()
    let world = setting.world
    let before = try #require(await sync.load().first)
    let review = try await sync.reviewLeave(world.id)
    world.change { $0.once["leave/confirm"] = .refusal(426, "client_upgrade_required") }
    await #expect(throws: TeamLeaveError.updateRequired) { try await sync.leave(review) }
    let after = try #require(await sync.load().first)
    #expect(after.requiresUpdate && after.resources == before.resources && after.pause == nil)
    #expect(try setting.phone.keys != nil)
  }

  struct Setting {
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
        $0.instead["/\(team)/leave/preview"] = .json(
          200,
          [
            "scopeToken": "sample",
            "projects": [
              Self.row(project, "ATLAS", alone: alone), Self.row(other, "MAPS"),
            ],
          ])
        $0.instead["/\(team)/leave/confirm"] = .json(200, ["accountId": .string(me.id), "status": "removed"])
        $0.instead["/\(project)/leave"] = .json(200, ["accountId": .string(me.id)])
      }
    }

    func open() async throws -> TeamSync {
      let sync = phone.start()
      _ = try await phone.look(sync)
      return sync
    }

    static func row(_ id: String, _ code: String, alone: Bool = false, lead: Bool = false) -> JSONValue {
      [
        "id": .string(id), "code": .string(code), "role": alone || lead ? "lead" : "member",
        "memberCount": alone ? 1 : 2, "willEmpty": .bool(alone),
      ]
    }

    func resetRequests() {
      world.change {
        $0.asked = []
        $0.sent = []
      }
    }

    /// Fill the same rolling window as normal reads without waiting on a real clock.
    func fillWindow(_ sync: TeamSync) async throws {
      let remaining = TeamServer.requestsPerSync - 2
      let batch = try #require(await sync.requests.reserve(remaining))
      defer { sync.requests.window.release(batch.id) }
      for _ in 0..<remaining { try #require(sync.requests.send(batch)) }
    }

    @MainActor func following(time: SessionTime? = nil) -> TeamFollowing {
      TeamFollowing { account in
        TeamSync(
          account, vault: phone.vault, files: phone.files, marks: phone.backup.marks, time: time ?? world.time)
      }
    }

    @MainActor func follow(
      _ following: TeamFollowing, _ login: YuyuAccount, api: TeamServer? = nil, clear: Bool = false
    ) async throws -> TeamSync {
      let change = following.follow(
        await login.status, owner: login.pairingAccount, server: "s1",
        lastAccount: { TeamSync.lastAccount(on: "s1", files: phone.files) }
      ) { id in
        guard let person = world.now.people[id] else { return nil }
        return TeamAccount(server: "s1", id: id, api: api ?? world.server(as: person), isOn: true) {
          world.identify()
        }
      }
      guard case .replace(let next, let cleared) = change else {
        Issue.record("The sign-in changed but the old sync was reused")
        throw TeamLeaveError.changed
      }
      #expect(clear == cleared)
      return try #require(next)
    }

    var posts: [String] { world.now.asked.filter { $0.hasSuffix("/leave") || $0.hasSuffix("/leave/confirm") } }
  }

  @Test(arguments: [0, 119])
  func onePreviewAndOneExplicitConfirmation(_ count: Int) async throws {
    let s = try Setting()
    let sync = try await s.open()
    let team = s.world.id
    let ids = (0..<count).map { TeamWorld.id(1000 + $0) }
    let rows = ids.enumerated().map { Setting.row($1, "P-\($0)", alone: $0 == 118) }
    s.resetRequests()
    s.world.change {
      $0.once["/leave/preview"] = .json(200, ["projects": .array(rows), "scopeToken": "sample+/= "])
    }
    let review = try await sync.reviewLeave(team)
    let preview = "POST /\(team)/leave/preview"
    try #require(s.world.now.asked == [preview])
    #expect(s.world.now.sent == [.object([:])])
    #expect(review.projects.map(\.id) == ids)
    #expect(review.projects.filter(\.willEmpty).map(\.code) == (count == 119 ? ["P-118"] : []))
    #expect(!String(reflecting: review).contains("sample+/="))
    #expect(try await sync.leave(review) == .cleared)
    #expect(s.world.now.asked == [preview, "POST /\(team)/leave/confirm"])
    #expect(s.world.now.sent.last == ["scopeToken": "sample+/= "])
  }

  @Test(arguments: [false, true])
  func aFinalAccessDelayCannotSendOrHideTheTeam(_ expires: Bool) async throws {
    let s = try Setting()
    try await s.open().end()
    let keys = try s.phone.keys
    s.resetRequests()
    let api = TeamServer(base: TeamWorld.url, fetch: { try await s.world.fetch($0) }) { _ in
      if s.world.now.asked.count == 1 {
        if !expires { return .unavailable }
        s.world.pass(1)
      }
      return .token(s.me.id)
    }
    let sync = s.phone.start(api)
    await sync.load()
    let review = try await sync.reviewLeave(s.world.id)
    s.world.pass(299)
    await #expect(throws: expires ? TeamLeaveError.changed : .unavailable) { try await sync.leave(review) }
    #expect(s.posts.isEmpty && s.world.now.asked.count == 1)
    #expect(try s.phone.keys == keys)
    #expect(await s.phone.start().team?.id == s.world.id)
  }

  @Test(arguments: [10, 300])
  func previewTransitCountsTowardExpiry(_ delay: Int) async throws {
    let s = try Setting()
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if request.url?.lastPathComponent == "preview" { s.world.pass(TimeInterval(delay)) }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    _ = try await s.phone.look(sync)
    s.resetRequests()
    if delay == 300 {
      await #expect(throws: TeamLeaveError.changed) { try await sync.reviewLeave(s.world.id) }
    } else {
      let review = try await sync.reviewLeave(s.world.id)
      s.world.pass(TimeInterval(300 - delay))
      await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    }
    #expect(s.world.now.asked == ["POST /\(s.world.id)/leave/preview"])
    #expect(await s.phone.start().team?.id == s.world.id)
  }

  @Test func expiryCancellationAndReplacementRequireNewConsent() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let team = s.world.id
    let keys = try s.phone.keys
    let expired = try await sync.reviewLeave(team)
    s.world.pass(300)
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(expired) }
    let cancelled = try await sync.reviewLeave(team)
    sync.discardLeave(cancelled)
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(cancelled) }
    let old = try await sync.reviewLeave(team)
    #expect(await sync.refresh(open: team) == .read)
    let current = try await sync.reviewLeave(team)
    sync.discardLeave(old)
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(old) }
    #expect(s.posts.isEmpty)
    #expect(try s.phone.keys == keys)
    #expect(try await sync.leave(current) == .cleared)
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(current) }
    #expect(s.posts.count == 1)
  }

  @Test func anUnapprovedDeviceCannotPreview() async throws {
    let s = try Setting()
    let phone = try TestPhone(s.world, s.me, isApproved: false)
    let sync = phone.start()
    _ = try await phone.look(sync)
    s.resetRequests()
    await #expect(throws: TeamLeaveError.signIn) { try await sync.reviewLeave(s.world.id) }
    #expect(s.world.now.asked.isEmpty)
  }

  @Test(.timeLimit(.minutes(1)), arguments: [false, true])
  func switchingTeamsDiscardsEvenALatePreview(_ late: Bool) async throws {
    let s = try Setting()
    let sent = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    defer { resume.continuation.finish() }
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if late && request.url?.lastPathComponent == "preview" {
        sent.continuation.finish()
        for await _ in resume.stream { break }
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let sync = s.phone.start(api)
    _ = try await s.phone.look(sync)
    let preview = Task {
      defer { sent.continuation.finish() }
      return try await sync.reviewLeave(s.world.id)
    }
    for await _ in sent.stream { break }
    sync.discardLeave()
    resume.continuation.finish()
    if late {
      await #expect(throws: TeamLeaveError.changed) { try await preview.value }
    } else {
      let review = try await preview.value
      await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    }
    #expect(s.posts.isEmpty)
  }

  @Test func concurrentConfirmationsSpendThePreviewOnce() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let review = try await sync.reviewLeave(s.world.id)
    s.world.change { $0.once["/leave/confirm"] = .refusal(409, "leave_scope_changed") }
    let first = Task { try await sync.leave(review) }
    let second = Task { try await sync.leave(review) }
    await #expect(throws: TeamLeaveError.changed) { try await first.value }
    await #expect(throws: TeamLeaveError.changed) { try await second.value }
    #expect(s.posts.count == 1)
  }

  @Test func aMembershipChangeRequiresAnotherPreviewAndExplicitConsent() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let team = s.world.id
    let keys = try s.phone.keys
    s.resetRequests()
    let first = try await sync.reviewLeave(team)
    #expect(first.projects.allSatisfy { !$0.willEmpty })
    s.world.change {
      $0.once["/leave/confirm"] = .refusal(409, "leave_scope_changed")
      $0.instead["/\(team)/leave/preview"] = .json(
        200,
        [
          "scopeToken": "new",
          "projects": [Setting.row(s.project, "ATLAS", alone: true), Setting.row(s.other, "MAPS")],
        ])
    }
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(first) }
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(first) }
    #expect(s.world.now.asked.count == 2)
    #expect(try s.phone.keys == keys)
    #expect(await s.phone.start().team?.projects.count == 2)
    let next = try await sync.reviewLeave(team)
    let project = next.projects.first(where: \.willEmpty)
    let emptied = try #require(project)
    #expect(emptied.code == "ATLAS" && emptied.memberCount == 1 && emptied.role == .lead)
    #expect(s.posts.count == 1)
    #expect(try await sync.leave(next) == .cleared)
    #expect(s.world.now.sent == [.object([:]), ["scopeToken": "sample"], .object([:]), ["scopeToken": "new"]])
  }

  @Test(arguments: [false, true])
  func unsupportedOrUnreachableLeaveOnlyRechecksMembership(_ confirming: Bool) async throws {
    let s = try Setting()
    let sync = try await s.open()
    let team = s.world.id
    let keys = try s.phone.keys
    let replies: [(TeamWorld.Answer, TeamLeaveError)] = [
      (.refusal(404, "not_found"), .unsupported), (.page(404), .unsupported),
      (.nothing, .unavailable), (.refusal(503, "unavailable"), .unavailable),
    ]
    for (reply, previewError) in replies {
      s.resetRequests()
      let route = confirming ? "/leave/confirm" : "/leave/preview"
      s.world.change { $0.once[route] = reply }
      if confirming {
        let review = try await sync.reviewLeave(team)
        await #expect(throws: TeamLeaveError.unavailable) { try await sync.leave(review) }
        await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
      } else {
        await #expect(throws: previewError) { try await sync.reviewLeave(team) }
      }
      let sent = ["POST /\(team)/leave/preview"] + (confirming ? ["POST /\(team)/leave/confirm"] : [])
      #expect(s.world.now.asked == sent + ["GET "])
      #expect(try s.phone.keys == keys)
      #expect(await s.phone.start().team?.projects.count == 2)
    }
  }

  @Test func aMissingPreviewAloneDoesNotIdentifyAnOlderServer() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let keys = try s.phone.keys
    let replies: [TeamWorld.Answer] = [.json(200, ["teams": []]), .nothing, .refusal(503, "unavailable")]
    for reply in replies {
      s.resetRequests()
      s.world.change {
        $0.once["/leave/preview"] = .refusal(404, "not_found")
        $0.once["teams"] = reply
      }
      await #expect(throws: TeamLeaveError.unavailable) { try await sync.reviewLeave(s.world.id) }
      #expect(s.world.now.asked == ["POST /\(s.world.id)/leave/preview", "GET "])
      #expect(try s.phone.keys == keys)
    }
  }

  @Test func aMissingTeamOnOneListCannotAuthorizeCleanup() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let keys = try s.phone.keys
    let review = try await sync.reviewLeave(s.world.id)
    s.world.change {
      $0.once["/leave/confirm"] = .refusal(404, "not_found")
      $0.once["teams"] = .json(200, ["teams": []])
    }
    await #expect(throws: TeamLeaveError.unconfirmed) { try await sync.leave(review) }
    #expect(try s.phone.keys == keys)
    let restarted = s.phone.start()
    #expect(await restarted.team == nil)
    #expect(try await s.phone.look(restarted).projects.count == 2)
    #expect(s.posts.count == 1)
  }

  @Test(arguments: [false, true])
  func aRateLimitBlocksFurtherAttemptsWithoutReplaying(_ confirming: Bool) async throws {
    let s = try Setting()
    let sync = try await s.open()
    s.resetRequests()
    let route = confirming ? "/leave/confirm" : "/leave/preview"
    s.world.change { $0.once[route] = .busy }
    if confirming {
      let review = try await sync.reviewLeave(s.world.id)
      await #expect(throws: TeamLeaveError.rateLimited) { try await sync.leave(review) }
      await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    }
    await #expect(throws: TeamLeaveError.rateLimited) { try await sync.reviewLeave(s.world.id) }
    await #expect(throws: TeamLeaveError.rateLimited) { try await sync.reviewLeave(s.world.id) }
    #expect(s.world.now.asked.count == (confirming ? 2 : 1))
    s.world.pass(1)
    let fresh = try await sync.reviewLeave(s.world.id)
    #expect(s.posts.count == (confirming ? 1 : 0))
    #expect(try await sync.leave(fresh) == .cleared)
  }

  @Test func retryAfterDateSurvivesRenewingTheSameAccount() {
    let world = TeamWorld()
    var time = world.time
    time.date = { Date(timeIntervalSince1970: 0) }
    let window = TeamRequestWindow()
    let first = TeamRequestBudget(window: window, time: time, owner: nil)
    first.deferRequests(for: TeamServer.leaveOperation(world.id), retryAfter: "Thu, 01 Jan 1970 00:00:30 GMT")
    first.stop()
    let next = TeamRequestBudget(window: window, time: time, owner: nil)
    world.pass(29)
    #expect(!next.canLeave(world.id))
    #expect(next.canLeave(TeamWorld.id(999)))
    world.pass(1)
    #expect(next.canLeave(world.id))
  }

  @Test(arguments: [false, true])
  func refusalsStopWithoutRetryingOrLosingData(_ confirming: Bool) async throws {
    let s = try Setting()
    let sync = try await s.open()
    let keys = try s.phone.keys
    let refusals: [(Int, String, TeamLeaveError)] = [
      (401, "unauthorized", .signIn), (403, "device_not_allowed", .signIn), (403, "forbidden", .signIn),
      (409, "leave_scope_unavailable", .scopeUnavailable), (409, "team_owner", .owner),
      (409, "last_lead", .lastLead([])), (409, "restore_replay_mode", .restoring),
    ]
    for (status, code, error) in refusals {
      s.resetRequests()
      let route = confirming ? "/leave/confirm" : "/leave/preview"
      s.world.change { $0.once[route] = .refusal(status, code) }
      if confirming {
        let review = try await sync.reviewLeave(s.world.id)
        await #expect(throws: error) { try await sync.leave(review) }
        await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
      } else {
        await #expect(throws: error) { try await sync.reviewLeave(s.world.id) }
      }
      #expect(s.world.now.asked.count == (confirming ? 2 : 1))
      #expect(try s.phone.keys == keys)
      #expect(await s.phone.start().team?.id == s.world.id)
    }
  }

  @Test func lastLeadUsesOnlyThisTeamsNamesAndTheConfirmedPreview() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let team = s.world.id
    let extra = TeamWorld.id(1000)
    s.resetRequests()
    s.world.change {
      $0.once["/leave/preview"] = .json(
        409, ["error": "last_lead", "projectIds": [.string(s.other), .string(s.project)]])
    }
    await #expect(throws: TeamLeaveError.lastLead(["Maps", "Atlas"])) { try await sync.reviewLeave(team) }
    #expect(s.world.now.asked == ["POST /\(team)/leave/preview"])

    s.resetRequests()
    let projects = [Setting.row(s.project, "ATLAS", lead: true), Setting.row(extra, "P-7", lead: true)]
    s.world.change {
      $0.once["/leave/preview"] = .json(200, ["scopeToken": "sample", "projects": .array(projects)])
      $0.once["/leave/confirm"] = .json(
        409, ["error": "last_lead", "projectIds": [.string(s.project), .string(extra)]])
    }
    let review = try await sync.reviewLeave(team)
    await #expect(throws: TeamLeaveError.lastLead(["Atlas", "P-7"])) { try await sync.leave(review) }
    await #expect(throws: TeamLeaveError.changed) { try await sync.leave(review) }
    #expect(s.world.now.asked == ["POST /\(team)/leave/preview", "POST /\(team)/leave/confirm"])
    #expect(await sync.team?.projects.count == 2)
  }

  @Test func lastLeadWithoutARecognizableListStaysGeneric() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let extra = TeamWorld.id(1000)
    let projects = [Setting.row(s.project, "ATLAS"), Setting.row(extra, "not a project code")]
    let ids: [JSONValue] = [
      "unexpected", [.string(s.project), 42], ["not-an-id"], [.string(s.other)], [.string(extra)],
      [.string(s.project), .string(s.project)],
    ]
    for list in ids {
      s.world.change {
        $0.once["/leave/preview"] = .json(200, ["scopeToken": "sample", "projects": .array(projects)])
        $0.once["/leave/confirm"] = .json(409, ["error": "last_lead", "projectIds": list])
      }
      let review = try await sync.reviewLeave(s.world.id)
      await #expect(throws: TeamLeaveError.lastLead([])) { try await sync.leave(review) }
    }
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
    s.resetRequests()
    let review = try await sync.reviewLeave(s.world.id)
    try await s.fillWindow(sync)
    let leaving = Task {
      defer { waiting.continuation.finish() }
      return try await sync.leave(review)
    }
    for await _ in waiting.stream { break }
    #expect(s.world.now.asked.count == 1)
    if signOut { await sync.end() } else { leaving.cancel() }
    await #expect(throws: TeamLeaveError.self) { try await leaving.value }
    #expect(s.world.now.asked.count == 1 && s.posts.isEmpty)
    #expect(try s.phone.keys == keys)
    #expect(await s.phone.start().team?.id == s.world.id)
  }

  @Test func onlyTheOwnerOfTheTeamHasToTransferIt() async throws {
    let s = try Setting(owner: true)
    let sync = try await s.open()
    await #expect(throws: TeamLeaveError.owner) { try await sync.reviewLeave(s.world.id) }
    let review = try await sync.reviewLeave(s.world.id, project: s.project)
    #expect(review.projects.isEmpty)
    #expect(s.posts.isEmpty)
  }

  @Test func anotherTeamsRestoreDoesNotBlockLeavingAProject() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let here: JSONValue = ["id": .string(s.world.id), "name": "Atlas", "role": "member"]
    let other: JSONValue = [
      "id": .string(TeamWorld.id(999)), "name": "Maps", "role": "member", "restoreReplayMode": true,
    ]
    s.world.change { $0.instead["teams"] = .json(200, ["teams": [other, here]]) }
    #expect(await sync.stillIn(s.world.id, s.project))
    let review = try await sync.reviewLeave(s.world.id, project: s.project)
    #expect(try await sync.leave(review) == .cleared)
    #expect(s.posts.count == 1)
  }

  @Test func singleProjectLeaveStillRechecksMembers() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let review = try await sync.reviewLeave(s.world.id, project: s.project)
    s.grants(lead: true)
    await #expect(throws: TeamLeaveError.lastLead(["Atlas"])) { try await sync.leave(review) }
    s.grants(lead: true, alone: true)
    await #expect(throws: TeamLeaveError.lastMember) { try await sync.reviewLeave(s.world.id, project: s.project) }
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
    #expect(opened.copyableText(in: before) == "Project notes")
    #expect(TeamResourceRead(page, text: nil, in: before)?.copyableText(in: before) == nil)
    var blocked = before
    let resourceIndex = try #require(blocked.resources.firstIndex { $0.id == id })
    blocked.resources[resourceIndex].isWithdrawn = true
    #expect(opened.copyableText(in: blocked) == nil)
    blocked = before
    blocked.pause = TeamPause(.teamMissing, since: .now)
    #expect(opened.copyableText(in: blocked) == nil)
    blocked = before
    let projectIndex = try #require(blocked.projects.firstIndex { $0.id == id.project })
    blocked.projects[projectIndex].pause = TeamPause(.teamMissing, since: .now)
    #expect(opened.copyableText(in: blocked) == nil)
    #expect(projectText.copyableText(in: blocked) == nil)
    #expect(teamText.copyableText(in: blocked) == "Team notes")


    resume.continuation.finish()
    if reply == .lost {
      await #expect(throws: TeamLeaveError.unconfirmed) { try await leaving.value }
    } else {
      #expect(try await leaving.value == .cleared)
    }
    let after = try #require(await sync.team)
    #expect(opened.text(in: after) == nil)
    #expect(opened.copyableText(in: after) == nil)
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
    #expect(s.posts == ["POST /\(s.world.id)/leave/confirm"])
    #expect(s.world.now.sent.last == ["scopeToken": "sample"])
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
    let answers: [TeamWorld.Answer] = [
      .page(200), .json(201, ["accountId": .string(s.me.id), "status": "removed"]),
      .json(200, ["accountId": .string(s.me.id)]),
      .json(200, ["accountId": .string(s.world.owner.id), "status": "removed"]),
    ]
    for answer in answers {
      let review = try await sync.reviewLeave(s.world.id)
      s.world.change { $0.once["/leave/confirm"] = answer }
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
      if request.url?.lastPathComponent == (wholeTeam ? "confirm" : "leave") {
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

  @Test func malformedPreviewsNeverOfferPartialConsent() async throws {
    let s = try Setting()
    let sync = try await s.open()
    let valid = Setting.row(s.project, "ATLAS")
    let invalid: [JSONValue] = [
      ["projects": [valid], "scopeToken": ""], ["scopeToken": "sample"],
      ["projects": [valid, valid], "scopeToken": "sample"],
      ["projects": [valid, Setting.row("bad", "MAPS")], "scopeToken": "sample"],
      ["projects": [valid, Setting.row(s.other, " ")], "scopeToken": "sample"],
      [
        "projects": [
          [
            "id": .string(s.project), "code": "ATLAS", "role": "lead", "memberCount": 1, "willEmpty": false,
          ]
        ], "scopeToken": "sample",
      ],
      [
        "projects": [
          [
            "id": .string(s.project), "code": "ATLAS", "role": "owner", "memberCount": 2, "willEmpty": false,
          ]
        ], "scopeToken": "sample",
      ],
    ]
    for body in invalid {
      s.world.change { $0.once["/leave/preview"] = .json(200, body) }
      await #expect(throws: TeamLeaveError.self) { try await sync.reviewLeave(s.world.id) }
    }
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
      if request.url?.lastPathComponent == "teams", s.world.now.asked.count(where: { $0 == "GET " }) == 2 {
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

  @MainActor @Test func aHostedProbeCanFinishAfterAnInviteOpenedTheSync() async throws {
    let s = try Setting()
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let following = s.following()
    let sync = try await s.follow(following, login)
    _ = try await s.phone.look(sync)
    s.resetRequests()
    following.apply(HostedTeamListing(nil, requiresUpdate: true), for: login.pairingAccount)
    await #expect(throws: TeamLeaveError.updateRequired) { try await sync.reviewLeave(s.world.id) }
    #expect(await sync.load().first?.requiresUpdate == true)
    #expect(s.world.now.asked.isEmpty)
  }

  @MainActor @Test(arguments: ["teams", "members"])
  func aNewSignInChecksForUpdatesAgainButKeepsRateLimits(_ path: String) async throws {
    let s = try Setting()
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let owner = login.pairingAccount
    let following = s.following()
    let old = try await s.follow(following, login)
    _ = try await s.phone.look(old)
    s.world.change { $0.once["/leave/preview"] = .limited(120) }
    await #expect(throws: TeamLeaveError.rateLimited) { try await old.reviewLeave(s.world.id) }
    s.world.change { $0.once[path] = .refusal(426, "client_upgrade_required") }
    #expect(try await s.phone.look(old).requiresUpdate)
    await login.signOut()
    await old.end()
    _ = await login.signIn { [service = setup.service] url in service.approve(url) }
    let next = try await s.follow(following, login)
    following.apply(HostedTeamListing(nil, requiresUpdate: true), for: owner)
    s.resetRequests()
    let team = try await s.phone.look(next)
    #expect(!team.requiresUpdate && !s.world.now.asked.isEmpty)
    await #expect(throws: TeamLeaveError.rateLimited) { try await next.reviewLeave(s.world.id) }
    #expect(!s.world.now.asked.contains { $0.hasSuffix("/leave/preview") })
  }

  @MainActor @Test(arguments: [false, true])
  func followKeepsOnlyTheCacheAcrossSignOut(_ switchAccount: Bool) async throws {
    let s = try Setting()
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let following = s.following()
    let old = try await s.follow(following, login)
    _ = try await s.phone.look(old)
    let keys = try s.phone.keys
    let review = try await old.reviewLeave(s.world.id)
    await login.signOut()
    let offline = try await s.follow(following, login)
    // The app drains the previous sync asynchronously. No operation may need that drain to invalidate it.
    await #expect(throws: TeamLeaveError.changed) { try await old.leave(review) }
    await old.end()
    #expect(await offline.team?.id == s.world.id)
    await #expect(throws: TeamLeaveError.changed) { try await offline.reviewLeave(s.world.id) }
    let id = switchAccount ? s.world.owner.id : s.me.id
    setup.service.state.withLock { $0.id = id }
    _ = await login.signIn { [service = setup.service] url in service.approve(url) }
    let next = try await s.follow(following, login, clear: switchAccount)
    await offline.end()
    #expect(following.isSignedIn(as: login.pairingAccount, id: id))
    #expect((next.requests.window === old.requests.window) == !switchAccount)
    let current = await next.team
    #expect((current == nil) == switchAccount)
    await #expect(throws: TeamLeaveError.changed) { try await next.leave(review) }
    #expect(try s.phone.keys == keys)
    #expect(s.posts.isEmpty)
  }

  @MainActor @Test(.timeLimit(.minutes(1)), arguments: [false, true])
  func followCancelsAPreviewOrConfirmationWaitingForQuota(_ confirming: Bool) async throws {
    let s = try Setting()
    try await s.open().end()
    let keys = try s.phone.keys
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let waiting = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    defer { resume.continuation.finish() }
    var time = s.world.time
    time.sleep = { _ in
      waiting.continuation.finish()
      for await _ in resume.stream { break }
      try Task.checkCancellation()
    }
    let following = s.following(time: time)
    let sync = try await s.follow(following, login)
    await sync.load()
    s.resetRequests()
    let review = try await sync.reviewLeave(s.world.id)
    try await s.fillWindow(sync)
    let work = Task {
      defer { waiting.continuation.finish() }
      if confirming {
        _ = try await sync.leave(review)
      } else {
        _ = try await sync.reviewLeave(s.world.id)
      }
    }
    for await _ in waiting.stream { break }
    #expect(s.world.now.asked.count == 1)
    await login.signOut()
    let offline = try await s.follow(following, login)
    await #expect(throws: TeamLeaveError.self) { try await work.value }
    #expect(s.world.now.asked.count == 1 && s.posts.isEmpty)
    #expect(try s.phone.keys == keys)
    await sync.end()
    #expect(await offline.team?.id == s.world.id)
  }

  @MainActor @Test(.timeLimit(.minutes(1)), arguments: [false, true])
  func followDiscardsALateReceiptEvenAfterTheSameAccountReturns(_ refused: Bool) async throws {
    let s = try Setting()
    let sent = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    let api = TeamServer(base: TeamWorld.url) { request in
      let answer = try await s.world.fetch(request)
      if request.url?.lastPathComponent == "confirm" {
        sent.continuation.finish()
        for await _ in resume.stream { break }
      }
      return answer
    } access: { _ in
      .token(s.me.id)
    }
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let following = s.following()
    let sync = try await s.follow(following, login, api: api)
    _ = try await s.phone.look(sync)
    let keys = try s.phone.keys
    let review = try await sync.reviewLeave(s.world.id)
    if refused {
      s.world.change {
        $0.once["/leave/confirm"] = .json(409, ["error": "last_lead", "projectIds": [.string(s.project)]])
      }
    }
    let leaving = Task {
      defer { sent.continuation.finish() }
      return try await sync.leave(review)
    }
    for await _ in sent.stream { break }
    defer { resume.continuation.finish() }
    await login.signOut()
    _ = try await s.follow(following, login)
    _ = await login.signIn { [service = setup.service] url in service.approve(url) }
    let next = try await s.follow(following, login)
    resume.continuation.finish()
    await #expect(throws: TeamLeaveError.unconfirmed) { try await leaving.value }
    await sync.end()
    #expect(try s.phone.keys == keys)
    // Only the new sign-in's membership check can lift the hold. It never replays the leave.
    #expect(await next.load().isEmpty)
    #expect(try await s.phone.look(next).id == s.world.id)
    #expect(s.posts.count == 1)
  }
}
