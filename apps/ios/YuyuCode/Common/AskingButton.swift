import SwiftUI
import YuyuKit

/// One button, from its press until the computer answered what the press asked for.
@Observable final class Press {
  /// An answer is on its way: another press does nothing.
  private(set) var waits = false
  /// It has been on its way for long enough to be worth a spinner.
  private(set) var shows = false
  @ObservationIgnored private var turn = 0
  @ObservationIgnored private var asks = 0

  /// Runs a button's action, whose requests this press then follows, also those of a task that the
  /// action starts.
  func run(_ action: @escaping () -> Void) {
    guard !waits else { return }
    turn += 1
    asks = 0
    let turn = turn
    let follower = AskFollower(
      began: { Task { @MainActor in self.count(1, of: turn) } },
      ended: { Task { @MainActor in self.count(-1, of: turn) } })
    // The action runs in a task: iOS before 26.4 aborts when an object of the main actor, such as
    // this one once its button is gone, is freed on the main thread while a value is bound outside
    // of a task (swiftlang/swift#88036).
    AskingChannel.$follower.withValue(follower) { Task { action() } }
  }

  private func count(_ by: Int, of turn: Int) {
    guard turn == self.turn else { return }
    asks += by
    guard waits != (asks > 0) else { return }
    waits = asks > 0
    if !waits { shows = false }
    Task {
      try? await Task.sleep(for: .milliseconds(300))
      guard turn == self.turn else { return }
      if asks > 0 {
        shows = true
      } else {
        // What the press left running, as a page it opened, asks for itself from here on.
        self.turn += 1
      }
    }
  }
}

extension EnvironmentValues {
  /// The button's answer is on its way.
  @Entry var isAsking = false
}

/// Whether a button's label shows by itself that its answer is on the way.
private nonisolated struct ShowsAsking: PreferenceKey {
  static let defaultValue = false
  static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// An icon in a button's label, which gives way to a spinner while the answer is on its way.
struct AskingIcon<Icon: View>: View {
  @ViewBuilder var icon: Icon
  @Environment(\.isAsking) private var isAsking

  var body: some View {
    icon
      .opacity(isAsking ? 0 : 1)
      .overlay { if isAsking { ProgressView().controlSize(.mini) } }
      .showsAsking()
  }
}

/// The spinner alone, before the words of a label without an icon.
struct AskingMark: View {
  @Environment(\.isAsking) private var isAsking

  var body: some View {
    if isAsking { ProgressView().controlSize(.mini) }
  }
}

extension View {
  /// A button's label that shows by itself that the answer is on its way, so stays in place.
  func showsAsking() -> some View { preference(key: ShowsAsking.self, value: true) }
}

/// A button that asks a computer for something: `look`, and from its press until the answer a
/// spinner in the place of its icon, or of all it shows where it has none, and no second press.
struct AskingButtonStyle<Look: ButtonStyle>: PrimitiveButtonStyle {
  let look: Look

  func makeBody(configuration: Configuration) -> some View {
    AskingButton(configuration: configuration, look: look)
  }
}

private struct AskingButton<Look: ButtonStyle>: View {
  let configuration: PrimitiveButtonStyleConfiguration
  let look: Look
  @State private var press = Press()
  @State private var iconShows = false

  var body: some View {
    let hidden = press.shows && !iconShows
    Button(role: configuration.role) {
      press.run { configuration.trigger() }
    } label: {
      configuration.label
        .environment(\.isAsking, press.shows)
        .onPreferenceChange(ShowsAsking.self) { iconShows = $0 }
        .opacity(hidden ? 0 : 1)
        .overlay { if hidden { ProgressView().controlSize(.small) } }
    }
    .buttonStyle(look)
  }
}

/// A button that draws itself, as with `.plain`.
struct BareButtonLook: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
  }
}

extension PrimitiveButtonStyle where Self == AskingButtonStyle<BareButtonLook> {
  /// `.plain` for a button that asks a computer.
  static var asking: Self { AskingButtonStyle(look: BareButtonLook()) }
}

extension PrimitiveButtonStyle where Self == AskingButtonStyle<YuyuButtonStyle> {
  /// The kit's `look` for a button that asks a computer.
  static func asking(_ look: YuyuButtonStyle) -> Self { AskingButtonStyle(look: look) }
}
