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

  private var partial = ""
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

  /// A recognizer can clear the preview just before reporting an error or an empty final packet.
  public func recognized(_ text: String) {
    guard keep != nil, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    partial = text
  }

  /// Consume before calling the editor. Saving a draft can itself change the visible chat.
  public func finish(_ text: String, using action: (@MainActor (String) -> Void)? = nil) {
    guard let keep else { return }
    let fallback = partial
    cancel()
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if words.isEmpty {
      if !fallback.isEmpty { keep(fallback.trimmingCharacters(in: .whitespacesAndNewlines)) }
    } else if let action, current() == target {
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
    partial = ""
    keep = nil
  }
}
