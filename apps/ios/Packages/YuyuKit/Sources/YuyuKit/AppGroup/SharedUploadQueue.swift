/// One queue per host, shared by the composers and immediate Bot deliveries.
/// Wait before reading the bytes so queued attachments do not occupy upload buffers.
@MainActor
public final class SharedUploadQueue {
  private var running = 0
  private var waiting: [CheckedContinuation<Void, Never>] = []

  public init() {}

  public func withSlot<T>(_ upload: @MainActor () async throws -> T) async rethrows -> T {
    if running < 4 {
      running += 1
    } else {
      await withCheckedContinuation { waiting.append($0) }
    }
    defer {
      if waiting.isEmpty {
        running -= 1
      } else {
        waiting.removeFirst().resume()
      }
    }
    return try await upload()
  }

  public func enqueue(_ work: @escaping @MainActor () async -> Void) {
    Task { await withSlot { await work() } }
  }
}
