/// A scope update replaces both the level and the web flag. Finish applying the host's
/// reply before the next editor reads either one, even across different detail pages.
@MainActor public final class RoutineWrites {
  private struct Key: Hashable {
    let host: String
    let routine: String
  }

  private var tails: [Key: (id: Int, task: Task<Void, Never>)] = [:]
  private var serial = 0
  public init() {}

  @discardableResult
  public func enqueue(
    host: String, routine: String, write: @escaping @MainActor () async -> Void
  ) -> Task<Void, Never> {
    let key = Key(host: host, routine: routine)
    serial += 1
    let id = serial
    let previous = tails[key]?.task
    let task = Task {
      await previous?.value
      await write()
      if tails[key]?.id == id { tails[key] = nil }
    }
    tails[key] = (id, task)
    return task
  }
}
