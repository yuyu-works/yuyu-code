import Foundation

/// One read per ID at a time. Callers for the same version share even a failed attempt.
/// A different version checks whether it is still needed after the current read ends.
@MainActor public final class KeyedReads {
  @MainActor private final class Read {
    let version: String
    private(set) var finished = false
    private var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    init(_ version: String) { self.version = version }

    func wait() async {
      let id = UUID()
      await withTaskCancellationHandler {
        await withCheckedContinuation { waiter in
          if finished || Task.isCancelled {
            waiter.resume()
          } else {
            waiters[id] = waiter
          }
        }
      } onCancel: {
        Task { @MainActor in self.waiters.removeValue(forKey: id)?.resume() }
      }
    }

    func finish() {
      finished = true
      for waiter in waiters.values { waiter.resume() }
      waiters.removeAll()
    }
  }

  private var active: [String: Read] = [:]

  public init() {}

  /// A delay holds no reservation, so an urgent version can go first. Once started, the read
  /// outlives the row that asked for it. Cancelling a caller releases just that waiter.
  public func run(
    _ id: String, version: String, ifNeeded: () -> Bool, delay: () -> Duration = { .zero },
    read: @escaping @MainActor () async -> Void
  ) async {
    while !Task.isCancelled, ifNeeded() {
      if let other = active[id], !other.finished {
        await other.wait()
        if other.version == version { return }
        continue
      }
      let pause = delay()
      if pause > .zero {
        do { try await Task.sleep(for: pause) } catch { return }
        continue
      }

      let own = Read(version)
      active[id] = own
      Task { @MainActor in
        // Awaiting a finished task can return inline. Retire this read before waking anyone.
        defer {
          if active[id] === own { active[id] = nil }
          own.finish()
        }
        await read()
      }
      await own.wait()
      return
    }
  }
}
