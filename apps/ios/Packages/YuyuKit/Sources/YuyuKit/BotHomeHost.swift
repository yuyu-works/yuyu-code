import Foundation

/// Per-host ownership snapshot used by `BotHomeHost.resolve`.
public struct BotHomeHostSnapshot: Hashable, Sendable {
  public var hostId: String
  /// Map from paired client device ID -> confirmed two-way `twoWayHostId`.
  public var pairedDeviceHostIds: [String: String]
  /// Raw Bot IDs currently owned by this host.
  public var botIds: Set<String>
  /// Raw Bot work request IDs currently owned by this host.
  public var botRequestIds: Set<String>
  /// Optional `bot_work` session refs on this host, used to learn device->host across sibling sessions.
  public var workBotRefs: [BotSessionRef]

  public init(
    hostId: String,
    pairedDeviceHostIds: [String: String] = [:],
    botIds: Set<String> = [],
    botRequestIds: Set<String> = [],
    workBotRefs: [BotSessionRef] = []
  ) {
    self.hostId = hostId
    self.pairedDeviceHostIds = pairedDeviceHostIds
    self.botIds = botIds
    self.botRequestIds = botRequestIds
    self.workBotRefs = workBotRefs
  }
}

/// Pure resolver for a Bot session's owning computer (`homeHostId`), matching desktop
/// `resolveBotHomeHost` and `learnDeviceHomeHost`.
///
/// Work one computer dispatches to another records the sender's client device ID in
/// `session.bot.homeHostId`, not the sender's host ID. Resolving maps that device ID back to a
/// known paired host first via confirmed two-way pairing records (`twoWayHostId`), then via the
/// sender host's own Bot and work request records (including sibling work sessions carrying the
/// same device ID). An unresolved ID stays as-is so another computer's Bot is never mistaken for
/// a synced Bot with the same ID on the session's own host.
public enum BotHomeHost {
  /// Whether a host is still paired to this device and eligible to act as a Bot's home computer.
  /// Offline/reconnecting hosts remain paired; computers that removed/rejected this device or
  /// signed in to another account do not.
  public static func isPairedBotHomeHost(
    closing: ClosingReason?,
    wasRemoved: Bool = false
  ) -> Bool {
    !wasRemoved && closing?.forgetsDevice != true && closing != .otherAccount
  }

  /// Extracts confirmed two-way pairing links (`device.id -> device.twoWayHostId`) from paired devices.
  public static func pairedDeviceHostIds(from devices: [PairedDevice]) -> [String: String] {
    var out: [String: String] = [:]
    for device in devices {
      let id = device.id.trimmingCharacters(in: .whitespacesAndNewlines)
      let hostId = device.twoWayHostId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !id.isEmpty, !hostId.isEmpty {
        out[id] = hostId
      }
    }
    return out
  }

  /// Resolves the owning host ID of a Bot session running on `sessionHostId`.
  public static func resolve(
    sessionHostId: String,
    bot: BotSessionRef?,
    hosts: [BotHomeHostSnapshot]
  ) -> String {
    guard let rawHome = nonEmpty(bot?.homeHostId) else { return sessionHostId }

    var knownHostIds: Set<String> = []
    knownHostIds.reserveCapacity(hosts.count)
    var sessionHost: BotHomeHostSnapshot?
    for host in hosts {
      knownHostIds.insert(host.hostId)
      if host.hostId == sessionHostId { sessionHost = host }
    }

    // 1. Confirmed two-way pairing (`device.id -> device.twoWayHostId`), preferring the session's
    //    own host (which authenticated that device) and accepting only known paired hosts.
    if let mapped = nonEmpty(sessionHost?.pairedDeviceHostIds[rawHome]), knownHostIds.contains(mapped) {
      return mapped
    }
    for host in hosts where host.hostId != sessionHostId {
      if let mapped = nonEmpty(host.pairedDeviceHostIds[rawHome]), knownHostIds.contains(mapped) {
        return mapped
      }
    }

    // 2. Sender host's own Bot + work request record (never learned from a moved `bot_main` chat).
    if let bot, bot.role != .main {
      if let direct = learnHostFromBotAndRequest(
        deviceId: rawHome,
        sessionHostId: sessionHostId,
        botId: bot.botId,
        requestId: bot.requestId,
        hosts: hosts
      ) {
        return direct
      }

      // 3. Sibling `bot_work` sessions sharing the same sender device ID (when this session's own
      //    requestId is absent or already pruned).
      for host in hosts {
        for ref in host.workBotRefs where ref.role != .main {
          guard nonEmpty(ref.homeHostId) == rawHome else { continue }
          if let learned = learnHostFromBotAndRequest(
            deviceId: rawHome,
            sessionHostId: host.hostId,
            botId: ref.botId,
            requestId: ref.requestId,
            hosts: hosts
          ) {
            return learned
          }
        }
      }
    }

    // 4. Already a known host ID or unrecognized ID: keep as-is, never fall back to `sessionHostId`.
    return rawHome
  }

  /// Returns the paired home host ID to fetch a Bot's view and avatar from, or `nil` when the
  /// owning computer is not among `hosts` (never falling back to `sessionHostId`).
  public static func pairedHomeHostId(
    sessionHostId: String,
    bot: BotSessionRef?,
    hosts: [BotHomeHostSnapshot]
  ) -> String? {
    let homeId = resolve(sessionHostId: sessionHostId, bot: bot, hosts: hosts)
    return hosts.contains { $0.hostId == homeId } ? homeId : nil
  }

  /// Lazy overload of `resolve` that returns `sessionHostId` immediately without invoking
  /// `hostsProvider` when `bot.homeHostId` is absent or blank (same-host Bot).
  public static func resolve(
    sessionHostId: String,
    bot: BotSessionRef?,
    hosts hostsProvider: () throws -> [BotHomeHostSnapshot]
  ) rethrows -> String {
    guard nonEmpty(bot?.homeHostId) != nil else { return sessionHostId }
    return resolve(sessionHostId: sessionHostId, bot: bot, hosts: try hostsProvider())
  }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    return trimmed
  }

  private static func learnHostFromBotAndRequest(
    deviceId: String,
    sessionHostId: String,
    botId: String?,
    requestId: String?,
    hosts: [BotHomeHostSnapshot]
  ) -> String? {
    guard let cleanBotId = nonEmpty(botId), let cleanReqId = nonEmpty(requestId) else { return nil }
    for candidate in hosts {
      if candidate.hostId == deviceId || candidate.hostId == sessionHostId { continue }
      if candidate.botIds.contains(cleanBotId), candidate.botRequestIds.contains(cleanReqId) {
        return candidate.hostId
      }
    }
    return nil
  }
}
