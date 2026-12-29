/// SwiftUI can deliver the text change after a direct send has already captured
/// its draft revision. Save first and consume just that notification.
@MainActor
public final class NewSessionPromptSaves {
  private var savedPrompt: String?

  public init() {}

  public func beforeSending(_ prompt: String, save: (String) -> Void) {
    savedPrompt = prompt
    save(prompt)
  }

  /// A covered page keeps its input state when the page above it is popped.
  /// A removed page can only save its own snapshot.
  public func interrupted(
    _ words: String, in prompt: String, caret: Int, retained: Bool,
    update: (VoiceTranscriptInsertion.Result) -> Void, save: (String) -> Void
  ) {
    let inserted = VoiceTranscriptInsertion.insert(words, into: prompt, caretUTF16Offset: caret)
    if retained {
      savedPrompt = inserted.text
      update(inserted)
    }
    save(inserted.text)
  }

  public func changed(_ prompt: String, save: (String) -> Void) {
    let previous = savedPrompt
    savedPrompt = nil
    if previous != prompt { save(prompt) }
  }
}
