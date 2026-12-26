import Foundation

/// Public Marketplace links only name a page. Split the raw path before decoding either
/// segment once, then fold ASCII case just as the public catalog does.
public struct MarketplaceLink: Hashable, Sendable {
  public let handle: String
  public let slug: String
  public var address: String { "@\(handle)/\(slug)" }

  public static func recognizes(_ url: URL) -> Bool {
    url.scheme?.lowercased() == YuyuBrand.urlScheme && url.host()?.lowercased() == "marketplace"
  }

  public init?(_ url: URL) {
    let prefix = "\(YuyuBrand.urlScheme)://marketplace/"
    let raw = url.absoluteString
    guard raw.hasPrefix(prefix), raw.utf8.count <= prefix.utf8.count + 3 * (1 + 32 + 1 + 32) else { return nil }
    let parts = raw.dropFirst(prefix.count).split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2, let author = parts[0].removingPercentEncoding, author.hasPrefix("@"),
      let name = parts[1].removingPercentEncoding
    else { return nil }
    func valid(_ value: String) -> Bool {
      value.utf8.allSatisfy { $0 < 128 } && value.wholeMatch(of: /[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?/) != nil
    }
    let publisher = String(author.dropFirst())
    guard valid(publisher), valid(name) else { return nil }
    handle = publisher.lowercased()
    slug = name.lowercased()
  }
}

public enum MarketplaceLinkResult: Equatable, Sendable {
  case found(String), gone, takenDown, newer
}

extension HostClient {
  /// The computer owns the catalog setting. Older computers either lack the method or use
  /// the old share endpoint, which answers "gone" even for public listings.
  public func resolveMarketplaceLink(_ link: MarketplaceLink) async throws -> MarketplaceLinkResult {
    func found(_ id: String?) throws -> MarketplaceLinkResult {
      guard let id, id.wholeMatch(of: /[a-z2-7]{10}/) != nil else { throw URLError(.badServerResponse) }
      return .found(id)
    }
    do {
      let result = try await channel.request("market.sharedListing", ["address": .string(link.address)])
      switch result["state"]?.stringValue {
      case "found": return try found(result["id"]?.stringValue)
      case "taken-down": return .takenDown
      case "newer": return .newer
      case "gone": break
      default: throw URLError(.badServerResponse)
      }
    } catch let error as HostRequestError where error.unknownMethod {
      // Resolve from the public directory below.
    }

    var cursor: String?
    var seen = Set<String>()
    repeat {
      try Task.checkCancellation()
      let page = try await marketCommunity(publisher: link.handle, cursor: cursor, refresh: cursor == nil)
      if let match = page.items.first(where: {
        $0.visibility == .everyone && $0.handle == link.handle && $0.slug == link.slug
      }) {
        return try found(match.id)
      }
      guard page.error == nil else { throw URLError(.badServerResponse) }
      cursor = page.next
      if let cursor, cursor.isEmpty || !seen.insert(cursor).inserted { throw URLError(.badServerResponse) }
    } while cursor != nil
    return .gone
  }
}
