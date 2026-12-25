import Foundation

/// How discarding a Bot's delivery proceeds after checking what the worktree holds.
public enum BotDeliveryDiscardDecision: Hashable, Sendable {
  /// The host told us what is in the worktree and something would be lost; show the detailed list.
  case listLosses(WorktreeInspection)
  /// The host told us what is in the worktree and nothing would be lost; send the discard directly.
  case sendDirectly
  /// The worktree could not be inspected (unpaired, offline, missing session, failed read, or an
  /// older host that cannot say what would be lost); ask the plain confirmation alert first.
  case confirmPlain

  /// Decides how a delivery discard should proceed from an optional `WorktreeInspection`.
  /// Pass `nil` when the worktree's host is unpaired, disconnected, has no session, or reading failed.
  public static func decide(_ inspected: WorktreeInspection?) -> Self {
    guard let inspected, inspected.saysWhatIsLost else { return .confirmPlain }
    let hasUncommittedPart = inspected.repositories?.contains(where: { $0.state.uncommitted > 0 }) ?? false
    return (inspected.isAtStake || hasUncommittedPart) ? .listLosses(inspected) : .sendDirectly
  }
}
