import Foundation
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
