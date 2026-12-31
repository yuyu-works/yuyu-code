import SwiftUI

/// Only standalone figures use Outfit. Dates, identifiers and prose inherit the system face.
enum UsageNumber {
  static func font(_ size: CGFloat, regular: Bool = false) -> Font {
    let name = regular ? "Outfit-Regular" : "Outfit-SemiBold"
    guard UIFont(name: name, size: size) != nil else {
      return Typography.scaled(size, regular ? .regular : .semibold, relativeTo: .body)
    }
    return .custom(name, size: size, relativeTo: .body)
  }

  static func text(_ value: String, _ size: CGFloat, regular: Bool = false) -> Text {
    Text(verbatim: value).font(font(size, regular: regular)).tracking(-size * 0.025)
  }
}
