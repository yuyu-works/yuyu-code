import Foundation

/// One recording belongs to one editor. Its result may be used for a button action only
/// while that editor is still current. All other completions go back to the original draft.
@MainActor
public final class VoiceDraftRecording {
  public enum Target: Hashable, Sendable {
    case bot(BotFirstMessageTarget)
    case session(hostId: String, sessionId: String)
    case newSession(UUID)
  }

  private let target: Target
  private let current: @MainActor () -> Target?
  private var keep: (@MainActor (String) -> Void)?

  public init(target: Target, current: @escaping @MainActor () -> Target?, keep: @escaping @MainActor (String) -> Void)
  {
    self.target = target
    self.current = current
    self.keep = keep
  }

  public var isCurrent: Bool { keep != nil && current() == target }

  /// Consume before calling the editor. Saving a draft can itself change the visible chat.
  public func finish(_ text: String, using action: (@MainActor (String) -> Void)? = nil) {
    guard let keep else { return }
    self.keep = nil
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { return }
    if let action, current() == target {
      action(words)
    } else {
      keep(words)
    }
  }

  /// Leaving the page can never authorize the pending Send action.
  public func interrupt(_ visible: String) {
    finish(visible)
  }

  public func cancel() {
    keep = nil
  }
}
