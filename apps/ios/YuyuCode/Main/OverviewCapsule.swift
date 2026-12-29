import SwiftUI

/// The all-computer count from HomeBoard, including work without a Home row.
struct OverviewCapsule: View {
  let count: Int
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    GlassButton {
      app.open(.overview)
    } label: {
      ViewThatFits(in: .horizontal) {
        face(showDots: true)
        face(showDots: false)
        if UIDevice.current.userInterfaceIdiom == .pad {
          Image(icon: .overview).font(.system(size: 20)).frame(width: 44, height: 44)
        }
      }
      .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: count)
    }
    .accessibilityLabel(count > 0 ? Text("Overview, \(count) running", tableName: "Yuyu") : Text("Overview"))
  }

  private func face(showDots: Bool) -> some View {
    HStack(spacing: 5) {
      Image(icon: .overview).font(.system(size: 20)).frame(width: 20)
      if count > 0 {
        if showDots { DotMatrix(size: 13, tint: Palette.attDot).padding(.leading, 3) }
        Text(verbatim: count > 99 ? "99+" : String(count))
          .font(.system(size: 16, weight: .semibold)).monospacedDigit()
          .contentTransition(reduceMotion ? .identity : .numericText())
      }
    }
    .padding(.leading, 12)
    .padding(.trailing, count > 0 ? 13 : 12)
    .frame(height: 44)
    .fixedSize()
  }
}
