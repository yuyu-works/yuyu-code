import Foundation

/// The links to artifacts in a text that a person reads.
extension ArtifactLink {
  /// An address written out, up to the last character that can end one, so that the punctuation of
  /// the sentence around it stays out.
  private static let written = try! NSRegularExpression(
    pattern: "(?<![A-Za-z0-9])(?:" + prefixes.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|")
      + #")[A-Za-z0-9\-._~!*'():%/]*[A-Za-z0-9_-]"#)

  /// Whether a text has an artifact's address in it, as a link's or written out.
  public static func isMentioned(in text: String) -> Bool { prefixes.contains { text.contains($0) } }

  /// The artifacts' addresses written out in `text`.
  static func addresses(in text: String) -> [(range: Range<String.Index>, url: URL, id: String)] {
    guard isMentioned(in: text) else { return [] }
    return written.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
      guard let range = Range(match.range, in: text), let url = URL(string: String(text[range])),
        let link = ArtifactLink(url)
      else { return nil }
      return (range, url, link.id)
    }
  }

  /// `text` with a link on each artifact's address written out in its prose. Such a link, and one
  /// whose words are only an address, shows what `name` says for the artifact's id. Nil when the
  /// text has neither; code and links with words of their own stay as they are.
  public static func naming(_ text: AttributedString, _ name: (String) -> String) -> AttributedString? {
    var out = AttributedString()
    var found = false
    for run in text.runs {
      let words = String(text[run.range].characters)
      guard isMentioned(in: words), run.inlinePresentationIntent?.contains(.code) != true else {
        out.append(text[run.range])
        continue
      }
      if let url = run.link {
        let label = URL(string: words.trimmingCharacters(in: .whitespacesAndNewlines))
        if let link = ArtifactLink(url), label.flatMap(ArtifactLink.init) != nil {
          out.append(AttributedString(name(link.id), attributes: run.attributes))
          found = true
        } else {
          out.append(text[run.range])
        }
        continue
      }
      var rest = words.startIndex
      for address in addresses(in: words) {
        out.append(AttributedString(String(words[rest..<address.range.lowerBound]), attributes: run.attributes))
        var attributes = run.attributes
        attributes.link = address.url
        out.append(AttributedString(name(address.id), attributes: attributes))
        rest = address.range.upperBound
        found = true
      }
      out.append(AttributedString(String(words[rest...]), attributes: run.attributes))
    }
    return found ? out : nil
  }
}
