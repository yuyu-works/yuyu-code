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

  /// Inspect every raw entry, even ones ordinary routing discarded or normalized.
  static func parse(entries: [JSONValue], kept: [ListedRegion], main: String) -> RDNode? {
    let marked = entries.filter { $0["rd"] != nil }
    guard marked.count == 1, let raw = marked.first,
      raw["state"]?.stringValue == "active", raw["group"]?.stringValue == "community",
      raw["operator"]?.stringValue == "sponsor",
      let id = raw["id"]?.stringValue, entries.filter({ $0["id"]?.stringValue == id }).count == 1,
      let region = kept.first(where: { $0.id == id }), region.state == .active, region.isSponsor,
      let pin = region.pin, Data(base64URL: pin)?.base64URL == pin,
      region.origin == raw["url"]?.stringValue, region.origin != Relay.origin(of: main),
      let target = RelayPin.pinnedTarget(origin: region.origin),
      IPv4Address(target.host) != nil || IPv6Address(target.host) != nil,
      let rd = raw["rd"], case .int(1)? = rd["v"],
      case .int(let generation)? = rd["generation"], (1...9_007_199_254_740_991).contains(generation),
      case .int(let limit)? = rd["maxStreams"], (1...Int(Int32.max)).contains(limit),
      case .int(let port)? = rd["port"], (1024...65535).contains(port),
      var endpoint = URLComponents(string: region.origin), endpoint.port != port
    else { return nil }
    endpoint.port = port
    guard let origin = endpoint.string, origin != Relay.origin(of: main),
      !entries.contains(where: { $0["url"]?.stringValue.flatMap(Relay.origin(of:)) == origin })
    else { return nil }
    return RDNode(
      id: id, name: region.localizedName(for: Bundle.main.preferredLocalizations.first), origin: origin, pin: pin,
      generation: Int64(generation), maxStreams: limit)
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
}

extension RDGrant {
  /// The node verifies the signature. Check the destination and lifetime before disclosing a token.
  init?(node: RDNode, credential: RelayToken.NodeToken, now: Date) {
    let parts = credential.token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, parts[0] == "kr2", Data(base64URL: String(parts[2]))?.count == 64,
      let payload = Data(base64URL: String(parts[1])),
      let claims = try? JSONDecoder().decode(JSONValue.self, from: payload),
      claims["n"]?.stringValue == node.id, case .int(let rd)? = claims["rd"], Int64(rd) == node.generation,
      let account = claims["a"]?.stringValue, !account.isEmpty,
      let family = claims["f"]?.stringValue, !family.isEmpty,
      case .int(let expiry)? = claims["e"]
    else { return nil }
    let end = min(credential.expiresAt, Date(timeIntervalSince1970: Double(expiry) / 1000))
    guard end > now else { return nil }
    self.init(node: node, token: credential.token, expiresAt: end, account: account, family: family)
  }
}
