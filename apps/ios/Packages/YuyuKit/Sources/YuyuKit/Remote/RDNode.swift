import Foundation
import Network

/// The dedicated HTTPS origin comes only from a verified sponsor list, never a pairing or a peer.
public struct RDNode: Hashable, Sendable {
  public let id: String
  public let name: String
  public let origin: String
  public let pin: String
  public let generation: Int64
  public let maxStreams: Int

  public func sameRoute(as other: RDNode) -> Bool {
    id == other.id && origin == other.origin && pin == other.pin
      && generation == other.generation && maxStreams == other.maxStreams
  }
}

/// Load and the ordinary relay's latency affect new viewers only.
struct RDCandidate: Hashable, Sendable {
  let node: RDNode
  let origin: String
  let penaltyMs: Int
  let load: Int

  func matches(_ other: RDCandidate) -> Bool {
    origin == other.origin && node.sameRoute(as: other.node)
  }

  func conflicts(with official: RegionList) -> Bool {
    official.regions.contains { $0.id == node.id || $0.origin == origin || $0.origin == node.origin }
  }

  static func ranked(_ candidates: [Self], rtt: (String) -> Int?) -> [Self] {
    func rank(_ candidate: Self) -> (Int, Int, String) {
      let latency = rtt(candidate.origin)
      return (latency == nil ? 1 : 0, (latency ?? 0) + candidate.penaltyMs + 2 * candidate.load, candidate.node.id)
    }
    return candidates.sorted { rank($0) < rank($1) }
  }

  /// Reserve origins before ordinary routing drops duplicate, malformed or excess entries.
  static func parse(entries: [JSONValue], kept: [ListedRegion], main: String) -> [Self] {
    var byID: [String: JSONValue] = [:]
    var duplicateIDs: Set<String> = []
    var origins: Set<String> = []
    var conflicts: Set<String> = []
    func reserve(_ origin: String) {
      if !origins.insert(origin).inserted { conflicts.insert(origin) }
    }
    if let origin = Relay.origin(of: main) { reserve(origin) }
    func dedicated(_ origin: String, _ rd: JSONValue?) -> String? {
      guard case .int(let port)? = rd?["port"], (1024...65535).contains(port),
        var parts = URLComponents(string: origin)
      else { return nil }
      parts.port = port
      return parts.string
    }
    for raw in entries {
      if let id = raw["id"]?.stringValue, byID.updateValue(raw, forKey: id) != nil { duplicateIDs.insert(id) }
      guard let origin = raw["url"]?.stringValue.flatMap(Relay.origin(of:)) else { continue }
      reserve(origin)
      if let endpoint = dedicated(origin, raw["rd"]) { reserve(endpoint) }
    }
    return kept.compactMap { region in
      guard !duplicateIDs.contains(region.id), !conflicts.contains(region.origin), let raw = byID[region.id],
        region.isSponsor, region.state == .active, raw["state"]?.stringValue == "active",
        raw["group"]?.stringValue == "community", raw["operator"]?.stringValue == "sponsor",
        let pin = region.pin, Data(base64URL: pin)?.base64URL == pin,
        region.origin == raw["url"]?.stringValue, let target = RelayPin.pinnedTarget(origin: region.origin),
        IPv4Address(target.host) != nil || IPv6Address(target.host) != nil,
        let rd = raw["rd"], case .int(1)? = rd["v"], rd["webOrigin"] == nil,
        case .int(let generation)? = rd["generation"], (1...9_007_199_254_740_991).contains(generation),
        case .int(let limit)? = rd["maxStreams"], (1...Int(Int32.max)).contains(limit),
        case .int(let load) = rd["load"] ?? .int(0), (0...100).contains(load),
        let endpoint = dedicated(region.origin, rd), !conflicts.contains(endpoint)
      else { return nil }
      let node = RDNode(
        id: region.id, name: region.localizedName(for: Bundle.main.preferredLocalizations.first), origin: endpoint,
        pin: pin,
        generation: Int64(generation), maxStreams: limit)
      return Self(node: node, origin: region.origin, penaltyMs: region.penaltyMs, load: load)
    }
  }
}

/// A single viewer's credential, never eligible for ordinary relay fallback.
struct RDGrant: Sendable {
  let node: RDNode
  let token: String
  let expiresAt: Date
  let account: String
  let family: String
  var binding: UUID? = nil

  func sameRoute(as other: RDGrant) -> Bool {
    node.sameRoute(as: other.node) && binding == other.binding && account == other.account && family == other.family
  }
}

extension RDGrant {
  /// The node verifies the signature. Check the destination and lifetime before disclosing a token.
  init?(node: RDNode, credential: RelayToken.NodeToken, now: Date) {
    let parts = credential.token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, parts[0] == "kr2", Data(base64URL: String(parts[2]))?.count == 64,
      let payload = Data(base64URL: String(parts[1])),
      let claims = try? JSONDecoder().decode(JSONValue.self, from: payload),
      claims["n"]?.stringValue == node.id, case .int(let rd)? = claims["rd"], Int64(rd) == node.generation,
      let key = claims["k"]?.stringValue, key.wholeMatch(of: /[A-Za-z0-9_-]{1,16}/) != nil,
      let account = claims["a"]?.stringValue, account.wholeMatch(of: /[0-9a-f]{32}/) != nil,
      let family = claims["f"]?.stringValue, family.wholeMatch(of: /[0-9a-f]{32}/) != nil,
      case .int(let issued)? = claims["i"], issued > 0,
      case .int(let expiry)? = claims["e"], expiry <= 9_007_199_254_740_991,
      expiry > issued, expiry - issued <= 3_600_000,
      Date(timeIntervalSince1970: Double(issued) / 1000) <= now.addingTimeInterval(300)
    else { return nil }
    let end = Date(timeIntervalSince1970: Double(expiry) / 1000)
    guard end == credential.expiresAt, end > now else { return nil }
    self.init(node: node, token: credential.token, expiresAt: end, account: account, family: family)
  }
}
