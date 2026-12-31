import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Answers requests as a test tells it to, and notes what it was asked.
private final class TestWire: Sendable {
  enum Answer: Sendable {
    case json(Int, String, headers: [String: String] = [:])
    case nothing
  }

  private let state: Mutex<(answers: [Answer], asked: [URLRequest])>

  init(_ answers: Answer...) { state = Mutex((answers, [])) }

  var asked: [URLRequest] { state.withLock { $0.asked } }

  var fetch: AccountService.Fetch {
    { [self] request in
      let answer = state.withLock { state in
        state.asked.append(request)
        return state.answers.count > 1 ? state.answers.removeFirst() : state.answers.first ?? .nothing
      }
      guard case .json(let status, let text, let headers) = answer else { throw URLError(.cannotConnectToHost) }
      return (
        Data(text.utf8),
        HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
      )
    }
  }

  func server(_ access: @escaping @Sendable (String?) async -> TeamServer.Access = { _ in .token("a1") }) -> TeamServer
  {
    TeamServer(base: URL(string: "https://yuyu.shanque.example")!, fetch: fetch, access: access)
  }
}

private let team = "5a3c0000-0000-4000-8000-000000000002"

private func failure(_ ask: () async throws(TeamServerError) -> some Any) async -> TeamServerError? {
  do {
    _ = try await ask()
    return nil
  } catch { return error }
}

struct TeamServerTests {
  @Test(arguments: [403, 404, 426, 500, 502, 503])
  func anAnswerWithoutTheServersOwnCodeSaysNothing(_ status: Int) async {
    for page in ["", "<html>Sign in</html>", #"{"message":"Not Found"}"#, #"{"error":"Not Found"}"#, "[]"] {
      let server = TestWire(.json(status, page)).server()
      #expect(await failure { () async throws(TeamServerError) in try await server.teams() } == .unreached)
    }
  }

  @Test func aPageThatAnswersInItsPlaceIsNoEmptyList() async {
    for page in ["<html>Maintenance</html>", "{}", #"{"ok":true}"#, #"{"teams":"none"}"#] {
      let server = TestWire(.json(200, page)).server()
      #expect(await failure { () async throws(TeamServerError) in try await server.teams() } == .unreached)
    }
  }

  @Test func theUpdateNoticeNeedsBothTheStatusAndTheCode() async throws {
    for (status, code) in [(426, "unavailable"), (409, "client_upgrade_required")] {
      let wire = TestWire(.json(status, #"{"error":"\#(code)"}"#), .json(200, #"{"teams":[]}"#))
      let server = wire.server()
      let error = await failure { () async throws(TeamServerError) in try await server.teams() }
      #expect(error == .refused(TeamRefusal(status: status, code: code)))
      #expect(try await server.teams().isEmpty)
    }
    let wire = TestWire(.json(426, #"{"error":"client_upgrade_required"}"#))
    let listing = await wire.server().hostedListing()
    #expect(listing.requiresUpdate && listing.allowed == nil)
    let server = wire.server().withHostedListing(listing)
    #expect(await failure { () async throws(TeamServerError) in try await server.teams() } == .updateRequired)
    #expect(wire.asked.count == 1)
  }

  @Test func theServerMayWriteAnEmptyListAsNull() async throws {
    #expect(try await TestWire(.json(200, #"{"teams":null}"#)).server().teams().isEmpty)
    #expect(try await TestWire(.json(200, #"{"teams":[]}"#)).server().teams().isEmpty)
  }

  @Test func aRefusalInTheServersOwnWordsCounts() async {
    let server = TestWire(.json(404, #"{"error":"not_found","error_description":"not found"}"#)).server()
    let error = await failure { () async throws(TeamServerError) in try await server.members(team) }
    #expect(error == .refused(TeamRefusal(status: 404, code: "not_found")))
    #expect(TeamRefusal(status: 404, code: "not_found").deniesAccess)
    #expect(TeamRefusal(status: 403, code: "forbidden").deniesAccess)
    // These are about the device and the sign-in.
    #expect(!TeamRefusal(status: 403, code: "device_not_allowed").deniesAccess)
    #expect(!TeamRefusal(status: 403, code: "reauth_required").deniesAccess)
    #expect(!TeamRefusal(status: 409, code: "not_initialized").deniesAccess)
  }

  @Test func itTellsWhetherItIsBeingRestoredWhenAskedToWrite() async throws {
    func answer(_ status: Int, _ text: String) async -> Bool? {
      await TestWire(.json(status, text)).server().isRestoring()
    }
    #expect(await answer(409, #"{"error":"restore_replay_mode"}"#) == true)
    #expect(await answer(400, #"{"error":"invalid_request"}"#) == false)
    for (status, code) in [(409, "team_conflict"), (403, "forbidden"), (429, "rate_limited"), (503, "server_error")] {
      #expect(await answer(status, #"{"error":"\#(code)"}"#) == nil)
    }
    for status in [200, 400, 409, 502] {
      for page in ["", "{}", "<html>Bad Request</html>"] { #expect(await answer(status, page) == nil) }
    }
    #expect(await TestWire(.nothing).server().isRestoring() == nil)

    // Nothing in it could make a team.
    let wire = TestWire(.json(400, #"{"error":"invalid_request"}"#))
    _ = await wire.server().isRestoring()
    let request = try #require(wire.asked.first)
    #expect(request.httpMethod == "POST" && request.url?.path() == "/api/v1/teams")
    #expect(request.httpBody == Data("{}".utf8) && wire.asked.count == 1)
  }

  @Test func itSaysHowLongToWait() async {
    let server = TestWire(.json(429, #"{"error":"rate_limited"}"#, headers: ["Retry-After": "30"])).server()
    let error = await failure { () async throws(TeamServerError) in try await server.teams() }
    #expect(error == .refused(TeamRefusal(status: 429, code: "rate_limited", retryAfter: 30)))
  }

  @Test func onlyTheSameTeamAndOperationWaitAcrossRefreshes() async throws {
    let world = TeamWorld()
    let wire = TestWire(.json(429, #"{"error":"rate_limited"}"#, headers: ["Retry-After": "60"]), .json(200, "{}"))
    let window = TeamRequestWindow()
    var server = wire.server()
    server.budget = TeamRequestBudget(window: window, time: world.time, owner: nil)
    let sync = server.forOneSync()
    let path = "/api/v1/teams/\(team)"
    let ask = "\(path)/devices/requests"
    _ = try? await sync.post(ask, [:], as: JSONValue.self)
    // Checking pending devices, leaving, delivering keys and asking in another team remain independent.
    _ = try await sync.get(ask, as: JSONValue.self)
    let preview = UUID()
    sync.budget.leaveScope.begin(preview)
    let _: JSONValue = try await sync.send("POST", "\(path)/leave/preview", teamLeave: .preview(preview))
    _ = try await sync.post("\(path)/projects/\(TeamWorld.id(10))/envelopes", [:], as: JSONValue.self)
    _ = try await sync.post("/api/v1/teams/\(TeamWorld.id(3))/devices/requests", [:], as: JSONValue.self)
    #expect(wire.asked.count == 5)
    world.pass(59)
    _ = try? await server.forOneSync().post(ask, [:], as: JSONValue.self)
    server.budget = TeamRequestBudget(window: window, time: world.time, owner: nil)
    _ = try? await server.post(ask, [:], as: JSONValue.self)
    #expect(wire.asked.count == 5)
    // Another server or account has a separate window.
    var other = wire.server()
    other.budget = TeamRequestBudget(window: TeamRequestWindow(), time: world.time, owner: nil)
    _ = try await other.post(ask, [:], as: JSONValue.self)
    world.pass(1)
    _ = try await server.post(ask, [:], as: JSONValue.self)
    #expect(wire.asked.count == 7)
  }

  @Test func aRateLimitDuringAccessRenewalPreventsReplayingTheRequest() async {
    let wire = TestWire(
      .json(401, #"{"error":"invalid_token"}"#),
      .json(429, #"{"error":"rate_limited"}"#, headers: ["Retry-After": "60"]),
      .json(200, #"{"members":[]}"#))
    let budget = TeamRequestBudget(window: TeamRequestWindow(), time: SessionTime(), owner: nil)
    var server = wire.server { refused in
      guard refused != nil else { return .token("a1") }
      var other = wire.server()
      other.budget = budget
      _ = try? await other.members(team)
      return .token("a2")
    }
    server.budget = budget
    _ = try? await server.members(team)
    #expect(wire.asked.count == 2)
  }

  @Test(arguments: [true, false])
  func anEnvelopeLimitIncludesOtherProjectsInThatTeam(_ hasDelay: Bool) async throws {
    let world = TeamWorld()
    let body = hasDelay ? #"{"error":"rate_limited","retryAfter":90}"# : #"{"error":"rate_limited"}"#
    let wire = TestWire(.json(429, body), .json(200, "{}"))
    var server = wire.server()
    server.budget = TeamRequestBudget(window: TeamRequestWindow(), time: world.time, owner: nil)
    let path = "/api/v1/teams/\(team)/projects"
    _ = try? await server.post("\(path)/\(TeamWorld.id(10))/envelopes", [:], as: JSONValue.self)
    world.pass(hasDelay ? 89 : 59)
    _ = try? await server.post("\(path)/\(TeamWorld.id(11))/envelopes", [:], as: JSONValue.self)
    #expect(wire.asked.count == 1)
    world.pass(1)
    _ = try await server.post("\(path)/\(TeamWorld.id(11))/envelopes", [:], as: JSONValue.self)
    #expect(wire.asked.count == 2)
  }

  @Test func aTeamLeaveLimitDoesNotBlockAnotherTeam() async throws {
    let wire = TestWire(.json(429, #"{"error":"rate_limited"}"#, headers: ["Retry-After": "60"]), .json(200, "{}"))
    let budget = TeamRequestBudget(window: TeamRequestWindow(), time: SessionTime(), owner: nil)
    var server = wire.server()
    server.budget = budget
    let id = UUID()
    budget.leaveScope.begin(id)
    let _: JSONValue? = try? await server.send("POST", "/api/v1/teams/\(team)/leave/preview", teamLeave: .preview(id))
    let next = UUID()
    budget.leaveScope.begin(next)
    let _: JSONValue = try await server.send(
      "POST", "/api/v1/teams/\(TeamWorld.id(3))/leave/preview", teamLeave: .preview(next))
    #expect(wire.asked.count == 2)
  }

  @Test func anUnknownTeamDoesNotHoldUpOtherInvitations() async throws {
    let wire = TestWire(.json(429, #"{"error":"rate_limited"}"#, headers: ["Retry-After": "60"]), .json(200, "{}"))
    var server = wire.server()
    server.budget = TeamRequestBudget(window: TeamRequestWindow(), time: TeamWorld().time, owner: nil)
    try? await server.forOneSync().turnDown("one")
    try? await server.forOneSync().turnDown("one")
    #expect(wire.asked.count == 1)
    try await server.forOneSync().turnDown("two")
    #expect(wire.asked.count == 2)
  }

  @Test func accessTheServerDoesNotTakeIsReplacedOnce() async throws {
    let refusal = TestWire.Answer.json(401, #"{"error":"invalid_token"}"#)
    let wire = TestWire(refusal, .json(200, #"{"teams":[]}"#))
    _ = try await wire.server { $0 == nil ? .token("a1") : .token("a2") }.teams()
    #expect(wire.asked.map { $0.value(forHTTPHeaderField: "Authorization") } == ["Bearer a1", "Bearer a2"])

    // However much new access there is, and all the less with the same once more.
    let still = TestWire(refusal, refusal, .json(200, #"{"teams":[]}"#))
    let server = still.server { .token(($0 ?? "a") + "1") }
    #expect(await failure { () async throws(TeamServerError) in try await server.teams() } == .signInNeeded)
    #expect(still.asked.count == 2)
    let same = TestWire(refusal, .json(200, #"{"teams":[]}"#))
    let other = same.server { _ in .token("a1") }
    #expect(await failure { () async throws(TeamServerError) in try await other.teams() } == .signInNeeded)
    #expect(same.asked.count == 1)
  }

  @Test func withoutAccessNothingGoesOut() async {
    let wire = TestWire(.json(200, #"{"teams":[]}"#))
    let signedOut = wire.server { _ in .signedOut }
    #expect(await failure { () async throws(TeamServerError) in try await signedOut.teams() } == .signInNeeded)
    // Renewing did not work just now, which is no end of the sign-in.
    let waiting = wire.server { _ in .unavailable }
    #expect(await failure { () async throws(TeamServerError) in try await waiting.teams() } == .unreached)
    #expect(wire.asked.isEmpty)
  }

  @Test func oneSyncGivesUpAfterTwoRequestsWithoutAnAnswer() async throws {
    let wire = TestWire(.nothing)
    let sync = wire.server().forOneSync()
    for _ in 0..<5 {
      #expect(await failure { () async throws(TeamServerError) in try await sync.teams() } == .unreached)
    }
    #expect(wire.asked.count == 2)

    let flaky = TestWire(.nothing, .json(200, #"{"teams":[]}"#), .nothing, .json(200, #"{"teams":[]}"#))
    let other = flaky.server().forOneSync()
    for _ in 0..<2 {
      #expect(await failure { () async throws(TeamServerError) in try await other.teams() } == .unreached)
      _ = try await other.teams()
    }
  }

  @Test func oneSyncStaysWithinWhatTheServerTakes() async throws {
    let wire = TestWire(.json(200, #"{"teams":[]}"#))
    let sync = wire.server().forOneSync()
    for _ in 0..<100 { _ = try await sync.teams() }
    #expect(await failure { () async throws(TeamServerError) in try await sync.teams() } == .unreached)
    #expect(wire.asked.count == 100 && !sync.hasGivenUp)

    let busy = TestWire(.json(429, #"{"error":"rate_limited"}"#), .json(200, #"{"teams":[]}"#))
    let other = busy.server().forOneSync()
    for _ in 0..<2 { _ = await failure { () async throws(TeamServerError) in try await other.teams() } }
    #expect(busy.asked.count == 1 && !other.hasGivenUp)
  }

  @Test func theServersSamplesRead() throws {
    struct File: Decodable {
      struct Sample: Decodable {
        var name: String
        var response: JSONValue
      }
      var samples: [Sample]
    }
    let file = try JSONDecoder().decode(File.self, from: resource("team-mobile"))
    let samples = Dictionary(uniqueKeysWithValues: file.samples.map { ($0.name, $0.response) })
    func answer<Answer: Decodable>(_ name: String, as _: Answer.Type) throws -> Answer {
      try JSONDecoder().decode(Answer.self, from: JSONEncoder().encode(samples[name]))
    }
    let members = try answer("members", as: TeamWire.Members.self).members
    #expect(members.map(\.displayName) == ["林晓", "唐棠", "ch***@example.com"])
    #expect(members.map(\.role) == ["owner", "member", "member"])
    let devices = try answer("devices", as: TeamWire.Devices.self).devices
    #expect(devices.map(\.kind) == [1, 2, 1, 3, 1])
    #expect(devices[1].deviceModel == "iPhone 15" && devices[3].accountId == nil)
    let requests = try answer("requests", as: TeamWire.Requests.self).requests
    #expect(requests.map(\.deviceName) == ["唐棠的 iPhone", nil])
    #expect(requests[1].inviteId != nil && requests[0].inviteId == nil)
    let expiry = try #require(TeamWire.date(requests[0].expiresAt))
    #expect(abs(expiry.timeIntervalSince1970 - 1_767_495_845.12) < 0.001)
  }

  @Test func timesAndBytesReadOnlyAsTheServerWritesThem() {
    #expect(TeamWire.date("2026-01-02T03:04:05Z") == Date(timeIntervalSince1970: 1_767_323_045))
    #expect(TeamWire.date("2026-01-02T03:04:05.5Z") == Date(timeIntervalSince1970: 1_767_323_045.5))
    #expect(TeamWire.date("2026-01-02T11:04:05.500000000+08:00") == Date(timeIntervalSince1970: 1_767_323_045.5))
    #expect(TeamWire.date("yesterday") == nil)
    #expect(TeamWire.bytes("AAE=") == Data([0, 1]))
    // Bits left over, no padding, the other alphabet and a line break.
    for text in ["AAF=", "AAE", "_-A=", "AAE=\n"] { #expect(TeamWire.bytes(text) == nil) }
  }

  @Test func discoveryNamesTheReceiptKeys() throws {
    let current = Data(repeating: 1, count: 32).base64EncodedString()
    let earlier = Data(repeating: 2, count: 32).base64EncodedString()
    func keys(_ more: String) throws -> [UInt8?] {
      let document = """
        {"schemaVersion":1,"instanceId":"5a3c0000-0000-4000-8000-000000000001","mode":"self-hosted",
        "name":"Shanque","egress":"internal","recovery":"members-only","minimumClientVersion":"0.1.0",
        "modules":["account","teams"],"identityProviders":[{"type":"oidc","issuer":"https://sso.shanque.example",
        "start":"/api/auth/oidc/start"}],"endpoints":{"account":"https://yuyu.shanque.example",
        "token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"}\(more)}
        """
      return try InstanceDiscovery.parse(data: Data(document.utf8), expectedOrigin: "https://yuyu.shanque.example")
        .receiptKeys.map(\.first)
    }
    #expect(try keys(#","receiptPk":"\#(current)","receiptVerifyKeys":["\#(current)","\#(earlier)"]"#) == [1, 2])
    #expect(try keys(#","receiptPk":"\#(current)""#) == [1])
    #expect(try keys(#","receiptPk":"AAE=","receiptVerifyKeys":["\#(earlier)",7]"#) == [2])
    #expect(try keys("").isEmpty)
  }

  @Test func printingAKeyShowsNothingOfIt() {
    struct Holder { var key: TeamSecret }
    let bytes = Data((1...32).map { UInt8($0 * 7) })
    let device = TeamSuite.generateDevice()
    var shown = "\(TeamSecret(bytes)) \(Holder(key: TeamSecret(bytes)))"
    dump(Holder(key: TeamSecret(bytes)), to: &shown)
    dump(device, to: &shown)
    shown += "\(device) \(String(reflecting: device))"
    for secret in [bytes, device.signSeed, device.kemSecret] {
      #expect(!shown.contains(secret.base64EncodedString()))
      #expect(!shown.contains(secret.map(String.init).prefix(4).joined(separator: "\n")))
      #expect(!shown.contains("- \(secret[0])\n"))
    }
  }
}

@MainActor
struct HostedTeamGateTests {
  @Test func explicitInvitationSurvivesSignInAndExpiration() {
    let world = TeamWorld()
    let sent = world.invite(world.somebody("唐棠"))
    #expect(HostedTeamGate.acceptsInvite(sent.app))
    #expect(HostedTeamGate.acceptsInvite(sent.web))
    #expect(!HostedTeamGate.acceptsInvite(sent.code))
    #expect(HostedTeamGate.inviteStep(signedIn: false, needsSignIn: false, official: nil) == .signIn)
    #expect(HostedTeamGate.inviteStep(signedIn: true, needsSignIn: false, official: nil) == .load)
    #expect(HostedTeamGate.inviteStep(signedIn: true, needsSignIn: true, official: nil) == .signIn)
    #expect(HostedTeamGate.inviteStep(signedIn: true, needsSignIn: false, official: false) == .unsupported)
  }

  @Test func firstPasteAndScanRecognizeTheSameTeamLinks() {
    let world = TeamWorld()
    let sent = world.invite(world.somebody("唐棠"))
    for link in [sent.app, sent.web] {
      #expect(HostedTeamGate.input(link, enabled: false, sample: false) == .invite)
      #expect(HostedTeamGate.input(link, enabled: true, sample: true) == nil)
    }
    for text in [sent.code, "K7M9-P4X2", "https://example.com/"] {
      #expect(HostedTeamGate.input(text, enabled: true, sample: false) == nil)
    }
    let approval = "yuyu-team-enroll:invalid"
    #expect(HostedTeamGate.input(approval, enabled: false, sample: false) == nil)
    #expect(HostedTeamGate.input(approval, enabled: true, sample: false) == .approval)
  }

  @Test func foregroundUsesOnlyTheRestOfTheMinute() {
    let gate = HostedTeamGate()
    gate.didRead(now: 100)
    #expect(gate.resumeDelay(hasTeams: true, now: 145) == 15)
    #expect(gate.resumeDelay(hasTeams: true, now: 160) == 0)
    #expect(gate.resumeDelay(hasTeams: true, now: 180) == 0)
    #expect(gate.resumeDelay(hasTeams: false, now: 180) == 600)
  }

  @Test func transientDiscoveryFailureCanRetryOnReconnect() async {
    let gate = HostedTeamGate()
    let wire = TestWire(.nothing, .json(404, ""))
    #expect(gate.begin("a", enabled: true, now: 10))
    let missing = await wire.server().hostedListing()
    #expect(!gate.finish("a", answer: missing, cached: false) { _ in Issue.record("No reply") })
    #expect(gate.begin("a", enabled: true, now: 11))
    let denied = await wire.server().hostedListing()
    #expect(!gate.finish("a", answer: denied, cached: false) { _ in })
    #expect(!gate.begin("a", enabled: true, now: 12))
  }

  @Test func noTeamsUntilAllowed() async {
    let wire = TestWire(.json(404, ""), .json(200, #"{"teams":[]}"#), .nothing, .json(404, ""))
    let gate = HostedTeamGate()
    var saved = Set<String>()
    var opened = 0
    func ask(_ id: String?, at second: Double, enabled: Bool = true) async {
      guard gate.begin(id, enabled: enabled, now: second), let id else { return }
      let answer = await wire.server().hostedListing()
      if gate.finish(id, answer: answer, cached: saved.contains(id), remember: { allowed in
        if allowed { saved.insert(id) } else { saved.remove(id) }
      }) { opened += 1 }
    }
    #expect(YuyuBrand.HOSTED_TEAMS && !YuyuBrand.TEAM_INSTANCES)
    await ask(nil, at: 0)
    await ask("a", at: 0, enabled: false)
    #expect(wire.asked.isEmpty)
    await ask("a", at: 1)
    await ask("a", at: 1800)
    #expect(wire.asked.count == 1 && saved.isEmpty && opened == 0)
    await ask("a", at: 1801)
    await ask("a", at: 3601)
    #expect(opened == 2 && saved.contains("a"))
    await ask("b", at: 3602)
    #expect(opened == 2 && saved.contains("a"))
    await ask("a", at: 3603)
    #expect(saved.isEmpty && wire.asked.count == 5)
    #expect(wire.asked.allSatisfy { $0.url?.path == "/api/v1/teams" })
  }

  @Test func firstSyncConsumesTheSameList() async throws {
    let wire = TestWire(.json(200, #"{"teams":[]}"#))
    let api = wire.server()
    let listing = await api.hostedListing()
    let teams = try await api.withHostedListing(listing).teams()
    #expect(teams.isEmpty && wire.asked.count == 1)
  }

  @Test(arguments: [false, true])
  func theUpdateKeepsTheExistingGrantAndStopsProbes(_ cached: Bool) async {
    let gate = HostedTeamGate()
    let wire = TestWire(.json(426, #"{"error":"client_upgrade_required"}"#))
    #expect(gate.begin("a", enabled: true, now: 0))
    let answer = await wire.server().hostedListing()
    var changed = false
    let allowed = gate.finish("a", answer: answer, cached: cached) { _ in changed = true }
    #expect(allowed == cached && !changed)
    #expect(!gate.begin("a", enabled: true, now: 3600))
    #expect(gate.begin("b", enabled: true, now: 3601))
  }
}
