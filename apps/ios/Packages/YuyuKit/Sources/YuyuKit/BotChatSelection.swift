/// Explicit picks in one split window supersede even a pending return to the same chat.
@MainActor public final class BotChatSelection {
  private var revision = 0

  public init() {}

  public func picked() { revision += 1 }

  public func capture() -> @MainActor () -> Bool {
    { [weak self, revision] in self?.revision == revision }
  }
}
