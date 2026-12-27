import Observation

/// One drawer's confirmation and the output controls that belong to it.
@MainActor @Observable
public final class SharePageGate {
  public private(set) var generation = 0
  private var question: SharePage.Action?
  public private(set) var changing: SharePage.Action?
  public var asking: Bool { question != nil }

  public init() {}

  /// Stop held presses before presenting. The sheet can stop intercepting touches
  /// while the system still has the answer queued.
  public func ask(_ action: SharePage.Action) -> Int? {
    guard !asking, changing == nil, action == .unpublish || action == .access(.public) else { return nil }
    generation += 1
    question = action
    return generation
  }

  public func dismiss(_ id: Int) {
    guard asking, id == generation else { return }
    question = nil
    generation += 1
  }

  /// Claim the answer synchronously, before the task can yield to another tap.
  @discardableResult
  public func confirm(
    _ id: Int, perform: @escaping @MainActor (SharePage.Action) async -> Void
  ) -> Task<Void, Never>? {
    guard let action = question, id == generation else { return nil }
    changing = action
    question = nil
    generation += 1
    return Task {
      defer {
        changing = nil
        generation += 1
      }
      await perform(action)
    }
  }

  /// Check the live item at release, even if the original buttons are still on screen.
  public func item(_ live: SharePage.Item?, from generation: Int) -> SharePage.Item? {
    guard generation == self.generation, !asking, let live else { return nil }
    guard changing == nil else { return SharePage.Item(url: live.url, code: nil, canSend: false) }
    return live
  }
}
