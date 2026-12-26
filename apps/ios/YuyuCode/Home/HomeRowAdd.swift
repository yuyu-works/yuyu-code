import SwiftUI

extension HomeSize {
  /// The gap between row content and the separate 44-point button.
  static let beforeAdd: CGFloat = 8
}

extension View {
  /// A sibling of the row's primary action, aligned with the computer's plus.
  func homeRowAdd(_ label: Text, enabled: Bool, action: @escaping () -> Void) -> some View {
    HStack(spacing: 0) {
      self
      Button(action: action) {
        Image(icon: .plus).font(Typography.icon(17)).foregroundStyle(Palette.ink3)
          .frame(width: 44, height: HomeSize.row).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!enabled)
      .accessibilityLabel(label)
      .padding(.trailing, 3)
      .layoutPriority(1)
    }
  }
}
