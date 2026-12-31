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

/// The two controls share one host field. Only a level change authorizes a
/// different scope, and it applies only to the task the user reviewed.
public enum RoutineScopeEdit: Sendable {
  case web(Bool)
  case level(PermissionScope.Level, confirmed: Routine)

  public func matches(_ current: Routine) -> Bool {
    guard case .level(_, let shown) = self else { return true }
    // A queued web toggle can change both web and updatedAt.
    return current.id == shown.id && current.prompt == shown.prompt
      && current.projectPath == shown.projectPath && current.agentId == shown.agentId
      && current.botId == shown.botId && current.scope.level == shown.scope.level
      && current.botFullAccess == shown.botFullAccess
      && current.standalonePermissionMode == shown.standalonePermissionMode
  }

  public func change(for current: Routine, features: Set<String>) -> RoutineChange? {
    guard matches(current) else { return nil }
    var scope = current.scope
    switch self {
    case .web(let enabled):
      scope.web = enabled
      return .scope(scope)
    case .level(let level, _):
      scope.level = level
      return .scope(
        scope,
        botFullAccess: current.supportsBotFullAccess(features: features) ? false : nil,
        clearPermissionMode: current.standalonePermissionMode != nil)
    }
  }
}
