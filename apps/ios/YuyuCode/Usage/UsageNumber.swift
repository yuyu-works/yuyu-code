import SwiftUI

/// Usage figures share a face. Dates, identifiers and prose keep their system font.
enum UsageNumber {
  private static let face = UIFont(name: "Outfit-SemiBold", size: 16)?.fontName
  private static let spacing: CGFloat = -0.015

  // Canvas labels already have a scaled point size. All other figures follow their text style.
  private static func font(_ size: CGFloat, relativeTo style: Font.TextStyle?) -> Font {
    guard let face else {
      if let style { return Typography.scaled(size, .semibold, relativeTo: style) }
      return .system(size: size, weight: .semibold)
    }
    if let style { return .custom(face, size: size, relativeTo: style) }
    return .custom(face, fixedSize: size)
  }

  /// Keep the surrounding localized label (and any dates in it) in the system face.
  static func inline(_ number: String, in label: String, _ size: CGFloat, relativeTo style: Font.TextStyle = .footnote)
    -> Text
  {
    var text = AttributedString(label)
    apply(number, in: &text, size, relativeTo: style)
    return Text(text)
  }

  static func apply(_ number: String, in text: inout AttributedString, _ size: CGFloat, relativeTo style: Font.TextStyle) {
    if let range = text.range(of: number) {
      text[range].font = font(size, relativeTo: style)
      text[range].tracking = size * spacing
    }
  }

  static func text(_ value: String, _ size: CGFloat, relativeTo style: Font.TextStyle? = .body) -> Text {
    Text(verbatim: value).font(font(size, relativeTo: style)).tracking(size * spacing)
  }
}
