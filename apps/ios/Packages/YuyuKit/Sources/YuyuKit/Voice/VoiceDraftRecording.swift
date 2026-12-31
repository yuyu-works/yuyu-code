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
  fileprivate let target: Target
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

/// Where the recognized words go after a pause or a failed finish. A draft belongs to
/// the original sign-in. Only that same speaker may fall back to a recording's editor.
public enum VoiceInterruptionRoute: Equatable, Sendable {
  case originalDraft, editor, recording, notKept

  public static func choose(
    hasDraft: Bool, saved: Bool, sameSpeaker: Bool, editorIsCurrent: Bool
  ) -> Self {
    if hasDraft && saved { return .originalDraft }
    guard sameSpeaker else { return .notKept }
    return editorIsCurrent ? .editor : .recording
  }

  /// Only the automatic insertion callback is eligible here, never the pending Send action.
  @MainActor
  public func deliver(
    _ words: String, to attempt: VoiceDraftRecording?, onAutoFinish: (@MainActor (String) -> Void)?
  ) {
    switch self {
    case .originalDraft, .notKept: attempt?.cancel()
    case .editor: attempt?.finish(words, using: onAutoFinish)
    case .recording: attempt?.interrupt(words)
    }
  }
}

/// A sidebar can archive an empty chat without dismissing its visible composer.
/// Stop only that chat's recording before the archive takes its undo snapshot.
@MainActor
public final class BotVoiceDrafts {
  private struct Active {
    weak var recording: VoiceDraftRecording?
    let stop: @MainActor (VoiceDraftRecording) -> Void
  }

  private var active: [BotFirstMessageTarget: Active] = [:]

  public init() {}

  public func track(_ recording: VoiceDraftRecording, stop: @escaping @MainActor (VoiceDraftRecording) -> Void) {
    guard case .bot(let chat) = recording.target else { return }
    active = active.filter { $0.value.recording != nil }
    active[chat] = Active(recording: recording, stop: stop)
  }

  public func beforeArchive(_ chat: BotFirstMessageTarget) {
    guard let entry = active.removeValue(forKey: chat), let recording = entry.recording, recording.isCurrent else {
      return
    }
    entry.stop(recording)
  }
}
