/// All composers on one computer share the same upload budget. Leave room for live user picks.
@MainActor
public final class SharedUploadQueue {
  private var waiting: [@MainActor () async -> Void] = []
  private var active = 0

  public init() {}

  public func enqueue(_ work: @escaping @MainActor () async -> Void) {
    waiting.append(work)
    startNext()
  }

  private func startNext() {
    guard active < 4, !waiting.isEmpty else { return }
    active += 1
    let work = waiting.removeFirst()
    Task {
      await work()
      active -= 1
      startNext()
    }
  }
}
