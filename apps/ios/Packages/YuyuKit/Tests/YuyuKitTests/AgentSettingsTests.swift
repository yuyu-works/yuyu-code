import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class StubChannel: HostChannel {
  private let results: [String: JSONValue]
  private let asked = Mutex<[(String, JSONValue)]>([])

  init(_ results: [String: JSONValue] = [:]) { self.results = results }

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0.map { ($0.0, $0.1) } } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    return results[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func json(_ text: String) throws -> JSONValue {
  try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
}

/// What the agents' settings pages read from a host and send back.
@Suite struct AgentSettingsTests {
  @Test func readsEditableRoles() async throws {
    let channel = StubChannel([
      "roles.listEditable": try json(
        """
        {"rolesDir":"/tmp/roles","occupiedSlugs":["reviewer"],"roles":[
          {"ref":"reviewer","slug":"reviewer","title":"Reviewer","description":"Reads a change",
           "suggests":{"agent":"codex"},"needs":{"skills":["review"],"mcp":[]},"body":"Read it.",
           "origin":{"kind":"user"},"file":"/tmp/roles/reviewer.md"}]}
        """)
    ])
    let roles = try await HostClient(channel: channel).editableRoles()
    #expect(roles.occupiedSlugs == ["reviewer"])
    #expect(roles.roles[0].suggests.agent == "codex")
    #expect(roles.roles[0].needs.skills == ["review"])
    #expect(roles.roles[0].body == "Read it.")
  }

  @Test func editingARoleKeepsItsOriginalSlugEvenWithoutARename() async throws {
    let channel = StubChannel()
    try await HostClient(channel: channel).saveRole(
      RoleDraft(slug: "reviewer", previousSlug: "reviewer", title: "Reviewer", body: "Check the changes."))
    let sent = try #require(channel.requests.first)
    #expect(sent.method == "roles.save")
    #expect(sent.params["slug"]?.stringValue == "reviewer")
    #expect(sent.params["previousSlug"]?.stringValue == "reviewer")
  }

  @Test func newRolesAndCopiesOmitThePreviousSlug() async throws {
    let channel = StubChannel()
    let client = HostClient(channel: channel)
    try await client.saveRole(RoleDraft(slug: "reviewer", title: "Reviewer", body: "Read it."))
    try await client.saveRole(RoleDraft(slug: "reviewer-copy", title: "Reviewer (Copy)", body: "Read it."))
    #expect(channel.requests.count == 2)
    for request in channel.requests {
      #expect(request.params["previousSlug"] == nil)
    }
  }

  @Test func savesARoleUnderItsNewName() async throws {
    let channel = StubChannel()
    try await HostClient(channel: channel).saveRole(
      RoleDraft(
        slug: "auditor", previousSlug: "reviewer", title: "Auditor", suggests: RoleSuggests(effort: "high"),
        body: "Read it."))
    let sent = channel.requests[0]
    #expect(sent.method == "roles.save")
    #expect(sent.params["previousSlug"]?.stringValue == "reviewer")
    #expect(sent.params["suggests"]?.objectValue == ["effort": "high"])
    #expect(RoleDraft.slug(for: "Code Reviewer", taken: ["code-reviewer"]) == "code-reviewer-2")
    #expect(RoleDraft.slug(for: "代码评审", taken: []) == "role")
  }

  @Test func readsTheHostsOwnSshServersAndSendsThemBackWhole() async throws {
    let channel = StubChannel([
      "sshVault.discoverConfig": try json(
        """
        {"state":"ok","candidates":[
          {"alias":"web-1","host":"10.0.8.41","port":22,"username":"deploy","groups":[],"tier":"standard",
           "source":"ssh_config","configFile":"~/.ssh/config"},
          {"alias":"api","host":"10.0.8.20","port":2222,"username":"deploy","groups":[],"tier":"standard",
           "alreadyAdded":true}]}
        """),
      "sshVault.importServers": ["imported": [["id": "1"]], "skipped": []],
    ])
    let client = HostClient(channel: channel)
    let hosts = try await client.sshConfigHosts()
    #expect(hosts.map(\.alias) == ["web-1", "api"])
    #expect(hosts[1].alreadyAdded)
    #expect(try await client.importSshServers([hosts[0]]) == 1)
    #expect(channel.requests[1].params["candidates"] == .array([hosts[0].json]))
    #expect(hosts[0].json["configFile"]?.stringValue == "~/.ssh/config")
  }

  @Test func throwsWhenTheSshConfigurationCannotBeRead() async throws {
    let channel = StubChannel(["sshVault.discoverConfig": ["state": "failed", "reason": "denied"]])
    await #expect(throws: SshConfigUnread(reason: "denied")) {
      try await HostClient(channel: channel).sshConfigHosts()
    }
  }

  @Test func readsAServersLastCheckAndAnUnknownProbe() throws {
    let server = try json(
      """
      {"id":"1","alias":"api","name":"API","host":"10.0.8.20","port":22,"username":"deploy","tier":"standard",
       "lastCheck":{"status":"host_key_changed","checkedAt":5,"latencyMs":12.4,
         "offeredKey":{"algorithm":"ssh-ed25519","fingerprint":"SHA256:new"},
         "expectedKey":{"algorithm":"ssh-ed25519","fingerprint":"SHA256:old"}}}
      """
    ).decode(as: SshVaultServer.self)
    #expect(server.title == "API")
    #expect(server.lastCheck?.offeredKey?.fingerprint == "SHA256:new")
    let probe = try json(#"{"serverId":"1","status":"auth_failed"}"#).decode(as: SshProbeResult.self)
    #expect(probe.status == .authFailed)
  }

  @Test func readsAndChangesTheNewerSettings() throws {
    let patch = HostSettingsPatch()
      .agentProxy("codex", .init(mode: "custom", url: "http://127.0.0.1:7890"))
      .agentProxy("claude-code", nil)
      .startedWorking(nil)
      .strictPermissions(true)
    #expect(patch.json["agentProxies"]?["codex"]?["mode"]?.stringValue == "custom")
    #expect(patch.json["agentProxies"]?["claude-code"] == .null)
    #expect(patch.json["startedSessions"]?["working"] == .null)
    #expect(patch.json["general"]?["strictPermissions"]?.boolValue == true)

    let status = try json(#"{"driver":true,"accessibility":"granted","fullDiskAccess":"denied"}"#)
      .decode(as: ComputerUseStatus.self)
    #expect(status.fullDiskAccess == false)
  }

  @Test func startsASignInAndReadsItsPage() async throws {
    let channel = StubChannel(["agents.startAgyLogin": ["url": "https://example.com/sign-in"]])
    let page = try await HostClient(channel: channel).startAntigravitySignIn("antigravity")
    #expect(page == URL(string: "https://example.com/sign-in"))
  }

  @Test func readsWhetherBotsKeepTheirOwnMemory() throws {
    let overview = try json(#"{"enabled":true,"botEnabled":false}"#).decode(as: MemoryOverview.self)
    #expect(overview.botEnabled == false)
    #expect(try json(#"{"enabled":true}"#).decode(as: MemoryOverview.self).botEnabled == nil)
  }

  @Test func allowsOnlyHttpAndHttpsSignInLinks() throws {
    #expect(AgentSignInLink.allowedWebURL(from: "https://example.com/sign-in?code=1") == URL(string: "https://example.com/sign-in?code=1"))
    #expect(AgentSignInLink.allowedWebURL(from: "HTTPS://example.com/login") == URL(string: "HTTPS://example.com/login"))
    #expect(AgentSignInLink.allowedWebURL(from: "http://127.0.0.1:8080/callback") == URL(string: "http://127.0.0.1:8080/callback"))

    #expect(AgentSignInLink.allowedWebURL(from: "javascript:alert(1)") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "myapp://approve/123") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "tel:10086") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "file:///etc/passwd") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "   ") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "https://") == nil)

    let jsURL = try #require(URL(string: "javascript:alert(1)"))
    let customURL = try #require(URL(string: "custom-app://open"))
    let httpsURL = try #require(URL(string: "https://accounts.example.com/oauth"))
    #expect(AgentSignInLink.allowedWebURL(jsURL) == nil)
    #expect(AgentSignInLink.allowedWebURL(customURL) == nil)
    #expect(AgentSignInLink.allowedWebURL(httpsURL) == httpsURL)
  }

  @Test func agentSignInDrawerOnlyOpensValidatedWebURLs() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let source = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Hosts/AgentSignIn.swift"), encoding: .utf8)

    let openCalls = source.components(separatedBy: "openURL(").count - 1
    #expect(openCalls == 1)
    let helperStart = try #require(source.range(of: "private func openSignInPage(")).lowerBound
    let helperEnd = try #require(source[helperStart...].range(of: "private func openHere()")).lowerBound
    let helper = String(source[helperStart..<helperEnd])
    let checkIdx = try #require(helper.range(of: "AgentSignInLink.allowedWebURL("))
    let openIdx = try #require(helper.range(of: "openURL(allowed)"))
    #expect(checkIdx.lowerBound < openIdx.lowerBound)
    #expect(helper.contains("failure ="))

    let openHereStart = helperEnd
    let openHereEnd = try #require(source[openHereStart...].range(of: "private func finish()")).lowerBound
    let openHere = String(source[openHereStart..<openHereEnd])
    #expect(openHere.contains("AgentSignInLink.allowedWebURL(raw)"))
    #expect(openHere.contains("AgentSignInLink.allowedWebURL(from: raw)"))
    #expect(!openHere.contains("openURL("))
  }
}

@Suite struct SubscriptionProtocolTests {
  typealias Plan = AgentStatus.Subscription

  private func agent(_ id: String, workspace: String = "team") throws -> AgentStatus {
    try JSONValue.object([
      "id": .string(id), "harnessId": "codex", "name": "Example", "state": "ready",
      "signIn": "signed-in", "limits": [],
      "account": ["id": .string(workspace), "kind": "account", "label": "Pro", "email": "one@example.com"],
      "subscription": ["renews": false],
    ]).decode()
  }

  @Test func editsOnlyOneFieldAndWaitsForStatus() async throws {
    let channel = StubChannel()
    let client = HostClient(channel: channel)
    var status = try agent("codex")
    try await client.setSubscription(status.id, .day("2024-02-29"))
    #expect(status.subscription?.date == nil)
    status.subscription = try json(#"{"renews":false,"date":{"day":"2024-02-29","source":"user"}}"#).decode()
    #expect(status.subscription?.date?.source == "user")
    try await client.setSubscription(status.id, .renews(false))
    try await client.setSubscription(status.id, .day(nil))
    try await client.setSubscription(status.id, .renews(nil))
    do {
      try await client.setSubscription(status.id, .day("2025-02-29"))
      Issue.record("Accepted an invalid day")
    } catch {}
    #expect(channel.requests.map(\.method) == Array(repeating: "agents.setSubscription", count: 4))
    #expect(
      channel.requests.map(\.params) == [
        ["agentId": "codex", "day": "2024-02-29"], ["agentId": "codex", "renews": false],
        ["agentId": "codex", "day": .null], ["agentId": "codex", "renews": .null],
      ])
  }

  @MainActor @Test func retriesOnlyTheFailedComputerAndRejectsAnotherWorkspace() async throws {
    let channel = StubChannel()
    let client = HostClient(channel: channel)
    let first = try agent("codex")
    let second = try agent("codex~work")
    let other = try agent("codex", workspace: "other")
    var old = first
    old.subscription = nil
    let readings = PlanReadings(hosts: [("a", [first]), ("b", [second]), ("c", [other])])
    let key = readings.accountKey(of: first)
    func target(_ host: String, _ item: AgentStatus) -> SubscriptionTarget? {
      SubscriptionTarget(host: host, agent: item, account: key, readings: readings)
    }
    var anonymous = first
    anonymous.account = nil
    let unidentified = try #require(SubscriptionTarget(host: "a", agent: anonymous, account: nil, readings: readings))
    let rejected = await SubscriptionChange.renews(false).write(to: [unidentified]) { _ in client }
    #expect(rejected == [unidentified])
    #expect(channel.requests.isEmpty)
    #expect(target("a", old) == nil)
    #expect(target("c", other) == nil)
    let a = try #require(target("a", first))
    let b = try #require(target("b", second))
    #expect(!a.matches(other, readings: readings))
    let change = SubscriptionChange.day("2027-01-01")
    let failed = await change.write(to: [a, b]) { $0 == a ? client : nil }
    #expect(failed == [b])
    let remaining = await change.write(to: failed) { _ in client }
    #expect(remaining.isEmpty)
    #expect(channel.requests.map { $0.params["agentId"]?.stringValue } == ["codex", "codex~work"])
  }

  @Test func oneAccountHasOnePriorityAndOneCalendarDay() throws {
    let now = "2026-12-25"
    func plan(_ day: String, _ source: String = "exact", _ time: Double = 0) -> Plan {
      Plan(date: .init(day: day, source: source, checkedAt: time), renews: source == "estimated")
    }
    var estimate = plan("2027-01-05", "estimated")
    estimate.renewsSet = true
    estimate.stopped = .init(at: 1234)
    estimate.routines = 2
    let user = plan("2027-01-02", "user")
    let today = plan(now, "exact", 5)
    let week = plan("2027-01-01", "exact", 6)
    let merged = try #require(Plan.acrossComputers([estimate, user, today, week]))
    #expect(Plan.acrossComputers([estimate, user])?.date == user.date)
    #expect(merged.date == week.date)
    #expect(merged.renews && merged.routines == 2 && merged.bots == nil)
    #expect(SubscriptionRisk(merged, expired: true, today: now) == .stopped)
    #expect(SubscriptionRisk(today, expired: true, today: now) == .login)
    #expect(SubscriptionRisk(today, expired: false, today: now) == .soon)
    #expect(SubscriptionRisk(week, expired: false, today: now) == .soon)
    #expect(SubscriptionRisk(user, expired: false, today: now) == .other)
    #expect(SubscriptionRisk(plan("2026-12-24"), expired: false, today: now) == .other)
    var signedOut = try agent("codex")
    signedOut.signIn = "required"
    #expect(signedOut.subscriptionLoginExpired && signedOut.limits.isEmpty)
    signedOut.account = nil
    #expect(!signedOut.subscriptionLoginExpired)
    for offset in [-8, 14] {
      let zone = try #require(TimeZone(secondsFromGMT: offset * 3600))
      let date = try #require(SubscriptionDay.date(now, zone: zone))
      #expect(SubscriptionDay.string(date, zone: zone) == now)
    }
  }

  @Test func quotaSortPreservesCustomKeys() throws {
    func card(_ key: String, _ risk: SubscriptionRisk, _ day: String?) -> QuotaSort.Card {
      .init(key: key, name: key, tier: "", windows: [], emptyRank: 0, risk: risk, day: day)
    }
    let cards = [
      card("z", .stopped, nil), card("b", .soon, "2026-12-26"), card("a", .login, "2027-03-01"),
      card("c", .other, "2026-12-25"),
    ]
    let exhausted = PlanLimit(
      window: "seven_day", label: "Weekly", usedPercent: 100, resetsAt: 1000, state: .reached, observedAt: 0)
    var full = card("full", .other, nil)
    full.windows = [QuotaWindow(exhausted, now: 0)]
    #expect(QuotaSort.risk.order(cards + [full], saved: [], now: 0) == ["z", "a", "b", "full", "c"])
    #expect(QuotaSort.expiry.order(cards, saved: [], now: 0) == ["c", "b", "a", "z"])
    #expect(QuotaSort(rawValue: "custom")?.order(cards, saved: ["a", "c"], now: 0) == ["a", "c", "z", "b"])
  }
}

@Suite struct AgentAccountSelectionTests {
  @Test func viewingStoppedAccountsDoesNotSendSettings() throws {
    var agent: AgentStatus = try json(
      #"{"id":"codex~work","name":"Work","state":"ready","signIn":"signed-in","limits":[],"subscription":{"renews":true,"stopped":{"at":100}}}"#
    ).decode()
    var writes: [JSONObject] = []
    func tap(_ item: AgentStatus, enabled: Bool = true) -> String {
      let pick = AgentAccountSelection(
        agent: item, inUse: false, off: false, needsSignIn: false, ordered: ["other", "codex", "codex~work"],
        canOrder: true, currentDefault: "codex", subscriptions: enabled)
      if let patch = pick.patch { writes.append(patch.json) }
      return pick.viewedId
    }
    #expect(tap(agent) == "codex~work")
    #expect(writes.isEmpty)
    agent.subscription?.stopped = nil
    agent.credentialExpired = true
    _ = tap(agent)
    #expect(writes.isEmpty)
    agent.credentialExpired = false
    _ = tap(agent)
    let expected = HostSettingsPatch().agentOrder(["other", "codex~work", "codex"]).defaultAgent("codex~work")
    #expect(writes == [expected.json])
    agent.subscription?.stopped = .init(at: 100)
    _ = tap(agent, enabled: false)
    #expect(writes == [expected.json, expected.json])
  }
}
