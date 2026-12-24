import SwiftUI

extension EnvironmentValues {
  /// What a spinner's dots are drawn in instead of their own color.
  @Entry var loadingInk: Color?
}

extension View {
  /// Colors the spinners inside: on a fill, over a picture, or as the words beside them. Their
  /// style cannot read a `tint`.
  func loadingInk(_ color: Color?) -> some View { environment(\.loadingInk, color) }
}

/// `DotMatrix` for every `ProgressView` without a value; one with a value stays the system's bar.
/// Set at the root, it reaches the tabs, the pages pushed on a stack and what those present. A sheet
/// or cover that the window itself presents sets it again, as `yuyuSheet` does.
struct DotsProgressStyle: ProgressViewStyle {
  func makeBody(configuration: Configuration) -> some View {
    if configuration.fractionCompleted == nil {
      VStack(spacing: 8) {
        LoadingDots()
        configuration.label
      }
    } else {
      ProgressView(configuration)
    }
  }
}

extension ProgressViewStyle where Self == DotsProgressStyle {
  static var dots: DotsProgressStyle { DotsProgressStyle() }
}

/// The dots in the room the system's spinner takes, so that nothing around them moves: fox orange
/// for a page or a section, gray for the small sizes, which stand in rows.
private struct LoadingDots: View {
  @Environment(\.controlSize) private var controlSize
  @Environment(\.loadingInk) private var ink
  // The system's spinner grows with the text, and is as large at `.mini` as at `.small`.
  @ScaledMetric(relativeTo: .body) private var small: CGFloat = 14
  @ScaledMetric(relativeTo: .body) private var regular: CGFloat = 20

  var body: some View {
    let inRow = controlSize == .mini || controlSize == .small
    let room = inRow ? small : regular
    DotMatrix(size: controlSize == .mini ? room * 0.8 : room, tint: ink ?? (inRow ? Palette.ink3 : Palette.fox))
      .frame(width: room, height: room)
      // Where the system's spinner has it.
      .alignmentGuide(.firstTextBaseline) { $0[.top] }
      .accessibilityElement()
      .accessibilityLabel(Text("Loading"))
  }
}
