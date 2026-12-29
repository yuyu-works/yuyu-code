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

  public func changed(_ prompt: String, save: (String) -> Void) {
    let previous = savedPrompt
    savedPrompt = nil
    if previous != prompt { save(prompt) }
  }
}
