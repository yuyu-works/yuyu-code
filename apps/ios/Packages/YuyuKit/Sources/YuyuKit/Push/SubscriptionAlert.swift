import CryptoKit
import Foundation

public struct SubscriptionAlert: Hashable, Sendable, CustomStringConvertible {
  public enum Level: String, Sendable {
    case soon, stopped
  }

  public let level: Level
  /// A profile name can survive a change of account. Only destination may select a detail page.
  public let agentId: String?
  let digests: [String]
  private let sender: String?
  let sentAt: Date?
  let route: String?

  public var description: String { "SubscriptionAlert(\(level.rawValue))" }

  init?(_ json: JSONValue) {
    guard let raw = json["level"]?.stringValue, let level = Level(rawValue: raw),
      let key = json["key"]?.stringValue, !key.isEmpty, key.utf8.count <= 512
    else { return nil }
    var keys: [String] = []
    if let list = json["keys"] {
      guard case .array(let events) = list, events.count <= 256 else { return nil }
      for event in events {
        guard let value = event.stringValue, !value.isEmpty, value.utf8.count <= 512 else { return nil }
        keys.append(value)
      }
    }
    // Even a partial batch with just one remaining key is not a single-account event.
    if json["keys"] == nil, let id = json["agentId"]?.stringValue, isPushId(id),
      id.wholeMatch(of: /[a-z][a-z0-9-]*(?:~[a-z0-9][a-z0-9-]{0,39})?/) != nil
    {
      agentId = id
    } else {
      agentId = nil
    }
    sender = json["host"]?.stringValue
    sentAt = json["at"]?.numberValue.map { Date(timeIntervalSince1970: $0 / 1000) }
    if agentId != nil, key.wholeMatch(of: /[a-f0-9]{32}/) != nil,
      let value = json["route"]?.stringValue, value.wholeMatch(of: /[a-f0-9]{32}/) != nil
    {
      route = value
    } else {
      route = nil
    }
    self.level = level
    // A grouped alert can overlap a single one. Compare the individual events when available.
    digests = (keys.isEmpty ? [key] : keys).map {
      Data(SHA256.hash(data: Data($0.utf8))).base64EncodedString()
    }
  }

  init?(notice: PushNotice) {
    guard notice.kind == .subscriptionExpiry else { return nil }
    let level = notice.limitLevel.flatMap(Level.init(rawValue:))
    self.level = level ?? .soon
    sender = notice.host
    agentId = notice.agentId
    digests = notice.subscriptionKeys ?? []
    sentAt = notice.subscriptionSentAt
    route = level == nil ? nil : notice.subscriptionRoute
  }

  public enum Destination: Equatable, Sendable {
    case usage(hostId: String)
    case agent(hostId: String, agentId: String)
  }

  /// Use the current pairing and a fresh read from that computer at tap time. Pass nil for
  /// an unavailable or incomplete read. Never use the merged usage cache across computers.
  public func destination(
    pairedHost: KnownHost?,
    snapshot: (hostId: String, readAt: Date, agents: [AgentStatus], providers: [String: AgentProvidersConfig])?,
    now: Date = .now
  ) -> Destination? {
    guard let pairedHost, !pairedHost.wasRemoved, let sender, pairedHost.signingId == sender else { return nil }
    let hostId = pairedHost.id
    let fallback = Destination.usage(hostId: hostId)
    // Match the two delivery windows in push-sender.ts, even for alerts still in Notification Center.
    let lifetime: TimeInterval = level == .stopped ? 3600 : 600
    guard let route, let agentId, let sentAt, let snapshot, snapshot.hostId == hostId,
      sentAt <= snapshot.readAt, snapshot.readAt <= now, now.timeIntervalSince(sentAt) < lifetime,
      snapshot.agents.count(where: { $0.id == agentId }) == 1
    else { return fallback }

    let eligible = snapshot.agents.filter {
      $0.isListed && $0.subscription != nil && snapshot.providers[$0.id]?.isOfficialDisabled != true
    }
    guard let agent = eligible.first(where: { $0.id == agentId }), agent.registered == true, agent.disabled == false,
      agent.harnessId == String(agentId.prefix { $0 != "~" }), agent.signIn == "signed-in",
      agent.uninstalled != true, !agent.subscriptionLoginExpired
    else { return fallback }

    let identities = eligible.map(Self.identity)
    let owner = Self.identity(agent)
    guard let key = AccountKeys(identities).key(of: owner) else { return fallback }
    // AccountKeys leaves an ambiguous email on its own card. It cannot identify a workspace.
    if key == owner.byEmail, identities.contains(where: { $0.byEmail == key && $0.byId != nil }) {
      return fallback
    }
    guard Self.matches(route, accountKey: key) else { return fallback }
    return .agent(hostId: hostId, agentId: agentId)
  }

  /// Match expiryKey("profile", key) over JSON.stringify's UTF-8 bytes.
  private static func matches(_ route: String, accountKey: String) -> Bool {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    guard let data = try? encoder.encode(["subscription-expiry", "profile", accountKey]) else { return false }
    let expected = SHA256.hash(data: data).prefix(16).map { String(format: "%02x", $0) }.joined()
    return expected == route
  }

  /// Apply the host's plan label and tier normalization before grouping with AccountKeys.
  private static func identity(_ agent: AgentStatus) -> AccountIdentity {
    var profile = agent
    if var account = profile.account {
      account.label = account.label.trimmingCharacters(in: .whitespacesAndNewlines)
      account.tier =
        agent.harnessId == "antigravity" ? nil : account.tier?.trimmingCharacters(in: .whitespacesAndNewlines)
      profile.account = account
    }
    return profile.accountIdentity
  }

  private func privateText(_ text: String) -> Bool {
    text.contains("@") || text.contains("~") || text.contains(where: \.isNewline)
      || text.range(of: #"(?i)[0-9a-f]{32}|\b(?:acct|account|org|user)[-_]"#, options: .regularExpression) != nil
  }

  func safeHost(_ name: String) -> String {
    privateText(name) ? "" : name
  }

  /// The host supplies localized, display-safe copy. Never fall back to a routing id as a name.
  func safe(title: String?, body: String?, hostName: String) -> Bool {
    guard let title, let body, !title.isEmpty, !body.isEmpty, safeHost(hostName) == hostName else { return false }
    for line in [title, body] {
      if privateText(line) { return false }
      if let agentId, line.contains(agentId) { return false }
    }
    return true
  }
}

/// A bounded record of subscription events. Only digests survive a delivery.
public struct SubscriptionEvents: Codable, Sendable {
  private var recent: [String] = []

  public init() {}

  public mutating func insert(_ notice: PushNotice) -> Bool {
    guard notice.kind == .subscriptionExpiry, let keys = notice.subscriptionKeys, !keys.isEmpty else { return false }
    let known = Set(recent)
    let fresh = Set(keys).subtracting(known)
    guard !fresh.isEmpty else { return false }
    recent.append(contentsOf: fresh)
    if recent.count > 256 { recent.removeFirst(recent.count - 256) }
    return true
  }

  private static let lock = NSLock()

  /// Serialize extension instances when pushes from multiple computers arrive together.
  public static func firstDelivery(_ notice: PushNotice, in folder: URL) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    let file = AppGroupFile<SubscriptionEvents>(
      url: folder.appendingPathComponent("subscription-events.json"),
      protection: .completeFileProtectionUntilFirstUserAuthentication)
    var events = file.read() ?? SubscriptionEvents()
    guard events.insert(notice) else { return false }
    try? file.write(events)
    return true
  }
}

/// Local privacy choices for pushes already in flight when the user changes a setting.
public struct SubscriptionPushPolicy: Codable, Equatable, Sendable {
  public var details: Bool
  public var muted: Set<String>

  public init(details: Bool, muted: Set<String>) {
    self.details = details
    self.muted = muted
  }

  public static func file(in folder: URL) -> AppGroupFile<Self> {
    AppGroupFile(
      url: folder.appendingPathComponent("subscription-push-policy.json"),
      protection: .completeFileProtectionUntilFirstUserAuthentication)
  }
}
