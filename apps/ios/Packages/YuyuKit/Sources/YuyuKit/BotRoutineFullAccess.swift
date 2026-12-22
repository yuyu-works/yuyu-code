import Foundation

public extension Routine {
  /// Returns true when the security-relevant fields shown during Full access confirmation still
  /// match the routine re-read from the host.
  func matchesFullAccessConfirmation(_ other: Routine) -> Bool {
    id == other.id
      && prompt == other.prompt
      && projectPath == other.projectPath
      && botId == other.botId
      && scope.level == other.scope.level
      && agentId == other.agentId
      && updatedAt == other.updatedAt
  }

  /// Value shown by the routine permission control:
  /// - `true`: the routine itself has Full access enabled (preserved even while the computer is
  ///   offline and `features` is empty, so it is never downgraded to plain "Run commands").
  /// - `false`: the computer is online, supports `bot-routine-full-access`, and this Bot routine
  ///   does not currently have Full access.
  /// - `nil`: Full access is neither active nor currently offerable.
  func displayedBotFullAccess(connected: Bool, features: Set<String>) -> Bool? {
    if hasBotFullAccess { return true }
    guard connected, supportsBotFullAccess(features: features) else { return nil }
    return false
  }
}

public enum BotRoutineFullAccessGrantResult: Equatable, Sendable {
  case granted(Routine)
  case cancelled
  case hostUnavailable
  case unsupported
  case modified(refreshed: RoutineList)
  case reloadFailed(String)
  case updateFailed(String)
}

/// Coordinates device verification, fresh host re-read, confirmation comparison, and granting
/// `botFullAccess: true` for a Bot routine.
public enum BotRoutineFullAccessGrant {
  public static func execute(
    isolation: isolated (any Actor)? = #isolation,
    confirmed: Routine,
    verify: () async -> Bool,
    isConnected: () -> Bool,
    features: () -> Set<String>,
    reload: () async throws -> RoutineList,
    applySnapshot: (RoutineList) -> Void,
    update: (String, [RoutineChange]) async throws -> Routine,
    errorMessage: (any Error) -> String = { $0.localizedDescription }
  ) async -> BotRoutineFullAccessGrantResult {
    guard await verify() else { return .cancelled }
    guard isConnected() else { return .hostUnavailable }
    guard confirmed.supportsBotFullAccess(features: features()) else { return .unsupported }

    let list: RoutineList
    do {
      list = try await reload()
    } catch {
      return .reloadFailed(errorMessage(error))
    }
    applySnapshot(list)

    guard isConnected() else { return .hostUnavailable }
    guard let fresh = list.routines.first(where: { $0.id == confirmed.id }) else {
      return .modified(refreshed: list)
    }
    guard fresh.matchesFullAccessConfirmation(confirmed) else {
      return .modified(refreshed: list)
    }
    guard fresh.supportsBotFullAccess(features: features()) else {
      return .unsupported
    }

    do {
      let updated = try await update(
        fresh.id,
        [.scope(PermissionScope(level: .commands, web: fresh.scope.web), botFullAccess: true)]
      )
      return .granted(updated)
    } catch {
      return .updateFailed(errorMessage(error))
    }
  }
}
