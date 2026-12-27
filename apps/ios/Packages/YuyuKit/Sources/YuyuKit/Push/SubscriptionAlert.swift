import CryptoKit
import Foundation

public struct SubscriptionAlert: Hashable, Sendable {
  public enum Level: String, Sendable {
    case soon, stopped
  }

  public let level: Level
  public let agentId: String?
  let digests: [String]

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
    if let item = json["agentId"] {
      guard let id = item.stringValue, isPushId(id), !id.contains("@"), keys.count <= 1,
        !id.contains(where: \.isWhitespace)
      else { return nil }
      agentId = id
    } else {
      agentId = nil
    }
    self.level = level
    // A grouped alert can overlap a single one. Compare the individual events when available.
    digests = (keys.isEmpty ? [key] : keys).map {
      Data(SHA256.hash(data: Data($0.utf8))).base64EncodedString()
    }
  }

  func safeHost(_ name: String) -> String {
    name.contains("@") || name.contains(where: \.isNewline) ? "" : name
  }

  /// The host supplies localized, display-safe copy. Never fall back to a routing id as a name.
  func safe(title: String?, body: String?, hostName: String) -> Bool {
    guard let title, let body, !title.isEmpty, !body.isEmpty, safeHost(hostName) == hostName else { return false }
    for line in [title, body] {
      if line.contains("@") || line.contains("~") || line.contains(where: \.isNewline) { return false }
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
