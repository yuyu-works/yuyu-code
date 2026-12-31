import SwiftUI

enum UsageStyle {
  static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
    Color(uiColor: UIColor { UIColor(hex: $0.userInterfaceStyle == .dark ? dark : light) })
  }

  static let ground = pair(0xf6f6f7, 0x0e0e10)
  static let card = pair(0xffffff, 0x212124)
  static let blue = pair(0x0060e2, 0x5b9aff)
  static let quiet = pair(0xd5d7dc, 0x4c4d53)
  static let plot = [
    pair(0x5b7bfa, 0x5b7bfa), pair(0xe08a63, 0xd9805a), pair(0x119fa0, 0x12a594), pair(0xe2a93b, 0xc48f2a),
  ]

  static func track(large: Bool = false) -> Color {
    Color(
      uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
          ? UIColor.white.withAlphaComponent(large ? 0.09 : 0.075)
          : UIColor(hex: 0x141a22).withAlphaComponent(large ? 0.065 : 0.05)
      })
  }
}

extension View {
  func usageSurface(_ radius: CGFloat = 18) -> some View {
    modifier(UsageSurface(radius: radius))
  }
}

private struct UsageSurface: ViewModifier {
  let radius: CGFloat
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    content.background {
      shape.fill(UsageStyle.card)
        .shadow(color: .black.opacity(scheme == .dark ? 0 : 0.035), radius: 2, y: 1)
        .overlay { if scheme == .light { shape.strokeBorder(.black.opacity(0.065), lineWidth: 0.5) } }
    }
  }
}

struct UsageTabs: View {
  @Binding var part: UsagePart
  let title: String
  let count: Int
  @Environment(\.dynamicTypeSize) private var type
  @State private var width: CGFloat = 390

  var body: some View {
    Segmented(
      selection: $part, options: [.stats, .quota], track: UsageStyle.track(large: true), height: 38,
      columns: type.isAccessibilitySize || (width < 350 && type >= .xxLarge) ? 1 : nil,
      radius: 11, thumb: UsageStyle.pair(0xffffff, 0x56565b)
    ) { tab in
      HStack(spacing: 5) {
        Text(verbatim: tab == .stats ? String(localized: "Usage statistics") : title)
          .font(Typography.scaled(15.5, tab == part ? .semibold : .medium, relativeTo: .body))
        if tab == .quota && count > 0 {
          UsageNumber.text(String(count), 12)
            .foregroundStyle(.white).padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
            .background(Palette.attDot, in: Capsule()).offset(y: -3)
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityValue(Text("Tab \(tab == .stats ? 1 : 2) of 2", tableName: "Yuyu"))
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
    .padding(.top, 4).padding(.bottom, 9)
  }
}
