import YuyuKit
import SwiftUI

/// What a find in the session found: the messages that hold every word, oldest first.
@Observable
final class SessionFinder {
  var query = ""
  private var engine = SessionFindEngine()

  var matches: [String] { engine.matches }
  /// The match shown, counted from the newest.
  var index: Int {
    get { engine.index }
    set { engine.index = newValue }
  }
  var capped: Bool { engine.capped }
  var loadedOnly: Bool { engine.loadedOnly }

  func position(of entryId: String) -> Int? { engine.position(of: entryId) }

  var current: String? { engine.currentEntryId }

  /// Reads the host's matches, or searches what is loaded on a host without find.
  func search(_ model: SessionModel) async {
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard words.count >= 2 else {
      engine.clear()
      return
    }
    try? await Task.sleep(for: .milliseconds(250))
    guard !Task.isCancelled else { return }
    var next = engine
    await next.search(
      sessionId: model.id,
      query: words,
      client: model.host.client,
      loadedEntries: model.entries
    )
    guard !Task.isCancelled else { return }
    engine = next
  }

  func step(_ by: Int) {
    _ = engine.step(by)
  }
}

/// The find bar under the title: the words, which match of how many, older and newer, close.
struct FindBar: View {
  @Bindable var finder: SessionFinder
  let move: () -> Void
  let close: () -> Void
  @FocusState private var focused: Bool

  var body: some View {
    VStack(spacing: 6) {
      bar
      if finder.loadedOnly, finder.query.trimmingCharacters(in: .whitespaces).count >= 2 {
        Text("Only loaded messages were searched.")
          .font(Typography.facts)
          .foregroundStyle(Palette.ink2)
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
          .yuyuGlass(in: Capsule())
          .padding(.horizontal, 16)
      }
    }
    .onAppear { focused = true }
  }

  private var bar: some View {
    HStack(spacing: 8) {
      Image(icon: .search).font(Typography.icon(16)).foregroundStyle(Palette.ink3)
      TextField("Find in session", text: $finder.query)
        .font(.system(size: 15))
        .frame(minWidth: 0, maxWidth: .infinity)
        .focused($focused)
        .submitLabel(.search)
        .onSubmit { step(1) }
      if finder.query.trimmingCharacters(in: .whitespaces).count >= 2 {
        Text(
          verbatim: finder.matches.isEmpty ? "0" : "\(finder.matches.count - finder.index) / \(finder.matches.count)"
        )
        .font(.system(size: 13).monospacedDigit())
        .foregroundStyle(Palette.ink3)
        .fixedSize()
      }
      button(.chevronUp, "Earlier match") { step(1) }
        .disabled(finder.index >= finder.matches.count - 1)
      button(.chevronDown, "Later match") { step(-1) }
        .disabled(finder.index == 0)
      button(.close, "Close") { close() }
    }
    .padding(.leading, 12)
    .padding(.trailing, 6)
    .frame(height: 40)
    // Glass alone lets the thread's words show through between those typed here.
    .background(Palette.card.opacity(0.84), in: Capsule())
    .yuyuGlass(in: Capsule())
    .padding(.horizontal, 16)
  }

  private func step(_ by: Int) {
    guard !finder.matches.isEmpty else { return }
    finder.step(by)
    move()
  }

  private func button(_ icon: ImageResource, _ label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(icon: icon).font(Typography.icon(17)).foregroundStyle(Palette.ink2)
        .frame(width: 30, height: 30).contentShape(Circle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(label))
  }
}
