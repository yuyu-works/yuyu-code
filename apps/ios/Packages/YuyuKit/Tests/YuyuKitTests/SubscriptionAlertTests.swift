import Foundation
import Observation
import Testing

@testable import YuyuKit

@Suite struct SubscriptionAlertTests {
  private let sent = Date(timeIntervalSince1970: 1_800_000_000)
  private var host: KnownHost {
    var host = KnownHost(name: "Studio", publicKey: Data(repeating: 1, count: 32), addresses: [])
    host.signingKey = Data(repeating: 2, count: 32)
    return host
  }

  private var event: JSONObject {
    [
      "v": 1, "host": .string(host.signingId!), "hostName": "Studio", "at": .double(sent.timeIntervalSince1970 * 1000),
      "tag": "test", "kind": "subscription-expiry", "level": "soon",
      "key": "0123456789abcdef0123456789abcdef", "agentId": "codex~work",
      "route": "b972a45ae06f81dd8d7a2bd074501936",
    ]
  }

  private func alert(_ fields: JSONObject) throws -> SubscriptionAlert {
    let content = try #require(PushContent(json: .object(fields), subscriptions: true))
    guard case .subscriptionExpiry(let alert) = content.kind else {
      throw TestError.unexpectedKind
    }
    return alert
  }

  private enum TestError: Error { case unexpectedKind }

  private func agent(_ id: String = "codex~work", account: String? = "workspace/a") throws -> AgentStatus {
    let data = Data(
      """
      {
        "id":"\(id)", "name":"Work", "harnessId":"codex", "state":"ready", "limits":[],
        "registered":true, "disabled":false, "signIn":"signed-in", "subscription":{"renews":false},
        "account":{"kind":"account", "email":" Work@Example.invalid ", "label":" Pro ", "tier":" Plus "}
      }
      """.utf8)
    var value = try JSONDecoder().decode(AgentStatus.self, from: data)
    value.account?.id = account
    return value
  }

  private var usage: SubscriptionAlert.Destination { .usage(hostId: host.id) }
  private var detail: SubscriptionAlert.Destination { .agent(hostId: host.id, agentId: "codex~work") }

  private func resolve(
    _ message: SubscriptionAlert, _ agents: [AgentStatus], providers: [String: AgentProvidersConfig] = [:],
    age: TimeInterval = 1
  ) -> SubscriptionAlert.Destination? {
    let now = sent.addingTimeInterval(age)
    return message.destination(pairedHost: host, snapshot: (host.id, now, agents, providers), now: now)
  }

  private func delivered(_ fields: JSONObject) throws -> PushNotice {
    let content = try #require(PushContent(json: .object(fields), subscriptions: true))
    let notice = try #require(PushNotice(content))
    return try #require(PushNotice(userInfo: notice.userInfo))
  }

  @Test func deliveryPreservesRouteAndTimeWithoutPrintingThem() throws {
    let notice = try delivered(event)
    #expect(try SubscriptionAlert(notice: notice) == alert(event))
    var changed = event
    changed["route"] = nil
    #expect(try delivered(changed) != notice)
    changed = event
    changed["at"] = .double((sent.timeIntervalSince1970 + 1) * 1000)
    #expect(try delivered(changed) != notice)
    let route = try #require(event["route"]?.stringValue)
    for text in [String(describing: notice), String(reflecting: notice)] {
      #expect(!text.contains(route))
      #expect(!text.contains(sent.description))
      #expect(!text.contains("1800000000"))
    }
  }

  @MainActor
  @Test func tapsUseOnlyTheFreshAccountAndBothHostReplies() async throws {
    let store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: store.file) }
    try store.save(host)
    // A grouped alert must still open the sending computer, even when the
    // user has several machines with the same display name.
    var other = KnownHost(name: "Studio", publicKey: Data(repeating: 3, count: 32), addresses: [])
    other.signingKey = Data(repeating: 4, count: 32)
    try store.save(other)
    let account = await AccountSetup().signedIn()
    let notice = try delivered(event)
    let original = try agent()
    let replacement = try agent(account: "workspace/b")
    let tap = SubscriptionAlertTap()
    let time = sent.addingTimeInterval(1)
    func open(_ notice: PushNotice, _ agents: [AgentStatus]) async -> SubscriptionAlert.Destination? {
      await tap.destination(for: notice, store: store, owner: account.pairingAccount, now: { time }) { timeout in
        #expect(timeout == .seconds(3))
        return try await SubscriptionAlertTap.profiles(from: HostClient(channel: ProfilesHost(agents: agents)))
      }
    }
    #expect(await open(notice, [original]) == detail)
    #expect(await open(notice, [replacement]) == usage)
    var grouped = event
    grouped["keys"] = ["one", "two"]
    #expect(await open(try delivered(grouped), [original]) == usage)
    grouped["host"] = .string(try #require(other.signingId))
    #expect(await open(try delivered(grouped), [original]) == .usage(hostId: other.id))
    let old = try #require(
      PushNotice(userInfo: [
        "kettu": """
        {"host":"\(notice.host)","hostName":"Studio","tag":"test","kind":"subscriptionExpiry","agentId":"codex~work","limitLevel":"soon"}
        """
      ]))
    #expect(old.subscriptionRoute == nil && old.subscriptionSentAt == nil)
    #expect(await open(old, [original]) == usage)
    let client = HostClient(channel: ProfilesHost(agents: [original], supportsProviders: false))
    #expect(try await client.listAllAgentProviders().isEmpty)
    let incomplete = await tap.destination(for: notice, store: store, owner: account.pairingAccount, now: { time }) {
      _ in
      try await SubscriptionAlertTap.profiles(from: client)
    }
    #expect(incomplete == usage)
  }

  private struct ProfilesHost: HostChannel {
    let agents: [AgentStatus]
    var supportsProviders = true

    func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      if method == "agents.list" { return try JSONValue(encoding: agents) }
      #expect(method == "agentProviders.listAll")
      guard supportsProviders else { throw HostRequestError(code: "unknown_method", message: "") }
      return .object([:])
    }
  }

  @MainActor
  @Test func unpairedOrRemovedSendersNeverStartARead() async throws {
    let store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: store.file) }
    let account = await AccountSetup().signedIn()
    let notice = try delivered(event)
    var removed = host
    removed.wasRemoved = true
    for pairing in [nil, removed] {
      if let pairing { try store.save(pairing) }
      let result = await SubscriptionAlertTap().destination(for: notice, store: store, owner: account.pairingAccount) {
        _ in
        Issue.record("Read from an unavailable pairing")
        return ([], [:])
      }
      #expect(result == nil)
    }
  }

  @MainActor
  @Test func tapsRejectLateSuccessAndFallBackOnFailure() async throws {
    let store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: store.file) }
    try store.save(host)
    let account = await AccountSetup().signedIn()
    let notice = try delivered(event)
    let original = try agent()
    let tap = SubscriptionAlertTap()
    var instant = ContinuousClock.now
    let late = await tap.destination(
      for: notice, store: store, owner: account.pairingAccount, now: { sent }, instant: { instant }
    ) { timeout in
      #expect(timeout == .seconds(3))
      instant += .seconds(3)
      return ([original], [:])
    }
    #expect(late == usage)
    let timedOut = await tap.destination(
      for: notice, store: store, owner: account.pairingAccount, now: { sent }, instant: { instant }
    ) { timeout in
      instant += timeout
      throw URLError(.timedOut)
    }
    #expect(timedOut == usage)
    let failed = await tap.destination(for: notice, store: store, owner: account.pairingAccount, now: { sent }) { _ in
      throw URLError(.notConnectedToInternet)
    }
    #expect(failed == usage)
  }

  @Observable fileprivate final class Navigation { var page = 0 }

  enum Interruption: CaseIterable { case anotherTap, navigation, removal, repaired, signOut, switchAccount }

  @MainActor
  @Test(arguments: Interruption.allCases)
  func interruptedTapsCannotNavigate(_ interruption: Interruption) async throws {
    let store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: store.file) }
    try store.save(host)
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let notice = try delivered(event)
    let original = try agent()
    let tap = SubscriptionAlertTap()
    let navigation = Navigation()
    let result = await tap.destination(
      for: notice, store: store, owner: account.pairingAccount, now: { sent },
      observeNavigation: { _ = navigation.page }
    ) { _ in
      switch interruption {
      case .anotherTap: tap.cancel()
      case .navigation:
        navigation.page = 1
        navigation.page = 0
      case .removal: try store.remove(host.id)
      case .repaired:
        try store.remove(host.id)
        try store.save(host)
      case .signOut: await account.signOut()
      case .switchAccount:
        await account.signOut()
        setup.service.state.withLock { $0.id = "account-b" }
        _ = await account.signIn { setup.service.approve($0) }
        #expect(account.pairingAccount.id == "account-b")
        throw URLError(.notConnectedToInternet)
      }
      return ([original], [:])
    }
    #expect(result == nil)
  }

  @Test func rechecksTheCurrentAccountOnThePairedComputer() throws {
    let message = try alert(event)
    let original = try agent()
    #expect(resolve(message, [original]) == detail)
    let replacement = try agent(account: "workspace/b")
    #expect(resolve(message, [replacement]) == usage)
    #expect(resolve(message, [original, replacement]) == usage)
    #expect(resolve(message, [try agent("codex")]) == usage)
    #expect(resolve(message, []) == usage)
    #expect(message.destination(pairedHost: host, snapshot: nil, now: sent) == usage)
    let other = ("another-computer", sent, [original], [String: AgentProvidersConfig]())
    #expect(message.destination(pairedHost: host, snapshot: other, now: sent) == usage)
    let old = (host.id, sent.addingTimeInterval(-1), [original], [String: AgentProvidersConfig]())
    #expect(message.destination(pairedHost: host, snapshot: old, now: sent) == usage)
  }

  @Test func aFreshTapCannotSelectAnotherAccountFromAnOlderHostList() throws {
    let work = try agent()
    let personal = try agent("codex", account: "workspace/b")
    var cache = HostCache()
    cache.loadAgents([personal])
    // The tap can read the computer over its own connection before the app has reconnected.
    guard case .agent(_, let id)? = resolve(try alert(event), [work]) else {
      throw TestError.unexpectedKind
    }
    #expect(AgentAccountSelection.viewed(in: cache.agents, requested: id) == nil)
    cache.loadAgents([personal, work])
    #expect(AgentAccountSelection.viewed(in: cache.agents, requested: id)?.id == work.id)
    #expect(AgentAccountSelection.viewed(in: cache.agents, requested: id, picked: personal.id)?.id == personal.id)
  }

  @Test func removingAnAccountKeepsTheChoiceOrReturnsToAnAvailableAccount() throws {
    let work = try agent()
    let personal = try agent("codex", account: "workspace/b")
    let third = try agent("codex~other", account: "workspace/c")
    func viewed(_ list: [AgentStatus], picked: String?, removing id: String) -> String? {
      AgentAccountSelection.viewed(in: list, requested: work.id, picked: picked, afterRemoving: id)?.id
    }
    let all = [third, personal, work]
    #expect(viewed(all, picked: personal.id, removing: work.id) == personal.id)
    #expect(viewed(all, picked: personal.id, removing: personal.id) == work.id)
    #expect(viewed(all, picked: nil, removing: work.id) == third.id)
    #expect(viewed([work], picked: nil, removing: work.id) == nil)
  }

  @Test func anUnknownOrRemovedSenderCannotOpenEvenUsage() throws {
    let message = try alert(event)
    #expect(message.destination(pairedHost: nil, snapshot: nil, now: sent) == nil)
    var changed = host
    changed.signingKey = Data(repeating: 3, count: 32)
    #expect(message.destination(pairedHost: changed, snapshot: nil, now: sent) == nil)
    var removed = host
    removed.wasRemoved = true
    #expect(message.destination(pairedHost: removed, snapshot: nil, now: sent) == nil)
  }

  @Test func missingAndMalformedRoutesKeepThePairedUsageTarget() throws {
    let original = try agent()
    let routeText = try #require(event["route"]?.stringValue)
    for route: JSONValue? in [nil, .null, .int(1), "short", .string(routeText.uppercased()), event["key"]] {
      var fields = event
      fields["route"] = route
      let message = try alert(fields)
      #expect(resolve(message, [original]) == usage)
    }
    var fields = event
    fields["key"] = "legacy"
    #expect(resolve(try alert(fields), [original]) == usage)
    fields = event
    fields.removeValue(forKey: "agentId")
    #expect(resolve(try alert(fields), [original]) == usage)
    fields["keys"] = ["one", "two"]
    #expect(resolve(try alert(fields), [original]) == usage)
  }

  @Test func onlyFreshAlertsMayOpenDetails() throws {
    let original = try agent()
    for (level, ttl): (JSONValue, TimeInterval) in [("soon", 600), ("stopped", 3600)] {
      var fields = event
      fields["level"] = level
      let message = try alert(fields)
      #expect(resolve(message, [original], age: ttl - 1) == detail)
      #expect(resolve(message, [original], age: ttl) == usage)
      #expect(resolve(message, [original], age: -1) == usage)
    }
  }

  @Test func onlyActiveSubscriptionProfilesCanMatch() throws {
    let message = try alert(event)
    let original = try agent()
    let changes: [(inout AgentStatus) -> Void] = [
      { $0.disabled = true }, { $0.registered = false }, { $0.subscription = nil },
      { $0.disabled = nil }, { $0.registered = nil }, { $0.uninstalled = true },
      { $0.account = nil }, { $0.account?.kind = "api_key" }, { $0.harnessId = nil },
      {
        $0.account?.id = nil; $0.account?.email = nil
      },
      { $0.signIn = "unknown" }, { $0.credentialExpired = true },
    ]
    for change in changes {
      var changed = original
      change(&changed)
      #expect(resolve(message, [changed]) == usage)
    }
    #expect(resolve(message, [original], providers: [original.id: .init(officialDisabled: true)]) == usage)
  }

  // Fixed vectors from expiryKey("profile", key), including a slash in the workspace id.
  @Test func groupsOnlyEligibleProfilesAndNeverGuessesAmongWorkspaces() throws {
    let message = try alert(event)
    let byEmail = try agent(account: nil)
    let first = try agent("codex")
    let second = try agent("codex~two", account: "workspace/b")
    #expect(resolve(message, [byEmail, first]) == detail)
    #expect(resolve(message, [byEmail, first, second]) == usage)
    #expect(
      resolve(message, [byEmail, first, second], providers: [second.id: .init(officialDisabled: true)]) == detail)
    var fields = event
    fields["route"] = "e4a411de39a0bc66cc4729cec338d1b2"
    let emailAlert = try alert(fields)
    #expect(resolve(emailAlert, [byEmail]) == detail)
    #expect(resolve(emailAlert, [byEmail, first, second]) == usage)
    var other = byEmail
    other.id = "antigravity"
    other.harnessId = "antigravity"
    fields["agentId"] = .string(other.id)
    fields["route"] = "befe02aedbe4c209505ef42b71ef1484"
    #expect(resolve(try alert(fields), [other]) == .agent(hostId: host.id, agentId: other.id))
  }

  @Test func groupedAlertsNeverCarryASingleAgent() throws {
    var fields = event
    let original = try agent()
    for keys: JSONValue in [[], ["one"], ["one", "two"]] {
      fields["keys"] = keys
      let message = try alert(fields)
      #expect(message.agentId == nil)
      #expect(resolve(message, [original]) == usage)
    }
  }

  @Test func legacyAndGroupedEventsStillDeduplicateWithoutAUsableRoute() throws {
    #expect(PushContent(json: .object(event), subscriptions: false) == nil)
    var fields = event
    fields.removeValue(forKey: "route")
    let legacy = try alert(fields)
    let original = try agent()
    #expect(resolve(legacy, [original]) == usage)
    fields.removeValue(forKey: "agentId")
    fields["keys"] = [fields["key"]!, "another"]
    fields["key"] = "batch"
    let batch = try alert(fields)
    #expect(batch.digests.count == 2)
    #expect(batch.digests.first == legacy.digests.first)
    #expect(resolve(batch, [original]) == usage)
  }

  @Test func routeIsNotDisplayText() throws {
    var fields = event
    fields["title"] = fields["route"]
    fields["body"] = "Check your plan"
    let content = try #require(PushContent(json: .object(fields), subscriptions: true))
    #expect(content.title == nil && content.body == nil)
    let message = try alert(fields)
    let route = try #require(fields["route"]?.stringValue)
    #expect(!String(reflecting: message).contains(route))
    #expect(message.safeHost(route).isEmpty)
    #expect(!message.safe(title: "Work", body: "Account acct_sample", hostName: "Studio"))
    #expect(!message.safe(title: "Work", body: "work@example.invalid", hostName: "Studio"))
    #expect(message.safe(title: "Work ends tomorrow", body: "Check your plan", hostName: "Studio"))
  }
}
