import Foundation

/// The destination embedded in a reply, independent of the computer that supplied the reply.
public struct ArtifactLink: Hashable, Sendable {
  public struct Numbered: Hashable, Sendable {
    public let number: Int
    public let slug: String?

    /// The closest matching title survives insertions. A renamed slide or paragraph keeps its number.
    public func index(in titles: [String?], paragraph: Bool = false) -> Int? {
      let original = number - 1
      if let slug {
        let matches = titles.indices.filter { index in
          guard let title = titles[index] else { return false }
          let words = paragraph ? title.split(whereSeparator: \.isWhitespace).prefix(6).joined(separator: " ") : title
          return ArtifactLink.slug(words, limit: paragraph ? 48 : 120) == slug
        }
        if let nearest = matches.min(by: { abs($0 - original) < abs($1 - original) }) { return nearest }
      }
      return titles.indices.contains(original) ? original : nil
    }
  }

  public enum Place: Hashable, Sendable {
    case page(String), frame(String), file(String)
    case section(String, Numbered?), slide(Numbered)
    case range(String, CellRange)
  }

  /// The desktop's scheme, which agents write.
  public static let prefix = "kettu://artifact/"
  /// Links copied for people have the app's own scheme.
  static let prefixes = [prefix, "\(YuyuBrand.urlScheme)://artifact/"]
  public let id: String
  public let place: Place?

  public init?(_ url: URL) {
    let raw = url.absoluteString
    guard let prefix = Self.prefixes.first(where: raw.hasPrefix), url.query == nil, url.fragment == nil
    else { return nil }
    let parts = raw.dropFirst(prefix.count).split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
    guard let first = parts.first, first.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9_-]{0,63}/) != nil else { return nil }
    id = String(first)
    if parts.count == 1 {
      place = nil
    } else {
      guard let target = Self.parsePlace(parts[1]) else { return nil }
      place = target
    }
  }

  /// The address in a page's words of an artifact link from outside, which comes under the app's own scheme. Nil for
  /// any other link; a malformed one makes no `ArtifactLink`.
  public static func address(from url: URL) -> URL? {
    guard [YuyuBrand.urlScheme, "kettu"].contains(url.scheme?.lowercased()), url.host()?.lowercased() == "artifact",
      let host = url.absoluteString.range(of: "://artifact", options: .caseInsensitive)
    else { return nil }
    let path = url.absoluteString[host.upperBound...].drop { $0 == "/" }
    return URL(string: prefix + path)
  }

  private static func parsePlace(_ path: Substring) -> Place? {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count >= 2, let value = parts[1].removingPercentEncoding else { return nil }
    switch parts[0] {
    case "page", "frame":
      guard parts.count == 2, value.wholeMatch(of: /[A-Za-z0-9_-]{1,64}/) != nil else { return nil }
      return parts[0] == "page" ? .page(value) : .frame(value)
    case "file":
      guard let file = path.dropFirst("file/".count).removingPercentEncoding, ArtifactPaths.pathProblem(file) == nil,
        ArtifactPaths.isHTML(file)
      else { return nil }
      return .file(file)
    case "section":
      guard validSlug(value) else { return nil }
      if parts.count == 2 { return .section(value, nil) }
      guard parts.count == 3, let text = parts[2].removingPercentEncoding, let ref = numbered(text, max: 100_000)
      else { return nil }
      return .section(value, ref)
    case "slide":
      guard parts.count == 2, let ref = numbered(value, max: 10_000) else { return nil }
      return .slide(ref)
    case "range":
      guard parts.count == 3, value.count <= 120, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        !value.hasPrefix("'"), !value.hasSuffix("'"), !value.contains(where: { "[]:*?/\\".contains($0) }),
        parts[2].wholeMatch(of: /[A-Z0-9:]+/) != nil, let range = Workbook.parseRange(String(parts[2]))
      else { return nil }
      return .range(value, range)
    default: return nil
    }
  }

  private static func validSlug(_ value: String) -> Bool {
    value.unicodeScalars.count <= 120 && value.wholeMatch(of: /[\p{L}\p{N}_-]+/) != nil
  }

  private static func numbered(_ value: String, max: Int) -> Numbered? {
    guard let match = value.wholeMatch(of: /([1-9][0-9]{0,5})(?:-(.+))?/), let number = Int(match.1),
      number <= max
    else { return nil }
    let slug = match.2.map(String.init)
    if let slug, !validSlug(slug) { return nil }
    return Numbered(number: number, slug: slug)
  }

  public static func slug(_ heading: String, limit: Int = 120) -> String {
    let words = heading.lowercased().replacing(/[^\p{L}\p{N}\s_-]/, with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines).replacing(/[\s-]+/, with: "-")
    let slug = String(words.prefix(limit)).replacing(/-+$/, with: "")
    return slug.isEmpty ? "section" : slug
  }
}

public enum ReplyLink {
  /// Only the schemes handled by replies can become UIKit and VoiceOver actions.
  public static func canOpen(_ url: URL) -> Bool {
    ["http", "https", "mailto", LocalFileLink.scheme].contains(url.scheme ?? "") || LocalFileLink.isLocalURL(url)
      || ArtifactLink(url) != nil
  }
}
