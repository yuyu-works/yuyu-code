import Foundation

/// Cuts a very long paragraph into parts drawn one under the other. SwiftUI draws a `Text` into one
/// picture, and one taller than the GPU's 16,384 pixels comes out blank, as a message of 5,000
/// characters on one line does.
public enum TallText {
  /// Heading point size when body text is drawn at `bodySize`: H1/H2 sit 2 pt above body,
  /// and deeper headings match body so they never shrink below prose.
  public static func headingSize(level: Int, bodySize: Double) -> Double {
    level <= 2 ? bodySize + 2 : bodySize
  }

  /// The tallest a part may get, in points: 7,500 pixels at three to a point, which leaves room for
  /// letters wider than they are counted.
  private static let tallest = 2_500.0
  /// A narrow bubble; a wider one makes the parts shorter still.
  private static let narrowest = 220.0

  /// `text` in parts none of which is too tall at `size` points; one part when it is short enough,
  /// as nearly every message is. A part ends at a line break where there is one, which is left out,
  /// else after a sentence, else at a space.
  public static func parts(_ text: AttributedString, size: Double) -> [AttributedString] {
    let perLine = max(4, narrowest / max(size, 1))
    let mostLines = max(4, Int(tallest / (max(size, 1) * 1.45)))
    // Even with a line for each character it would fit.
    if text.characters.count <= mostLines { return [text] }

    let characters = text.characters
    var parts: [AttributedString] = []
    var start = text.startIndex
    var index = start
    var lines = 1
    var width = 0.0
    /// Where this part could end, best first: at a line break, after a sentence, at a space.
    var ends: [AttributedString.Index?] = [nil, nil, nil]

    while index < text.endIndex {
      let character = characters[index]
      let after = characters.index(after: index)
      if character.isNewline {
        lines += 1
        width = 0
      } else {
        let wide = character.utf8.count > 2 ? 1 : 0.55
        width += wide
        if width > perLine {
          lines += 1
          width = wide
        }
      }
      if lines > mostLines {
        let end = ends.compactMap(\.self).first ?? index
        // At the very start there is nothing to cut off yet.
        if end > start {
          parts.append(AttributedString(text[start..<end]))
          start = end
          if characters[start].isNewline { start = characters.index(after: start) }
        }
        index = start
        lines = 1
        width = 0
        ends = [nil, nil, nil]
        continue
      }
      // An end in the first half would leave parts for nothing.
      if lines > mostLines / 2 {
        if character.isNewline {
          ends[0] = index
        } else if "。！？；".contains(character) {
          ends[1] = after
        } else if character == " " {
          let before = index > start ? characters[characters.index(before: index)] : " "
          ends[".!?;".contains(before) ? 1 : 2] = after
        }
      }
      index = after
    }
    if start < text.endIndex { parts.append(AttributedString(text[start...])) }
    return parts
  }
}
