extension TaskSummary {
  /// A workflow can restart in place, including on the same step.
  public func matchesWorkflowStop(_ shown: TaskSummary) -> Bool {
    guard id == shown.id, createdAt == shown.createdAt, workflowId == shown.workflowId,
      status == .running, shown.status == .running, archivedAt == nil, shown.archivedAt == nil,
      end == nil, shown.end == nil, at == shown.at, !steps.isEmpty || updatedAt == shown.updatedAt
    else { return false }
    return steps.elementsEqual(shown.steps) { live, old in
      live.id == old.id && live.state == old.state && live.rounds == old.rounds
        && live.sessionId == old.sessionId && live.effectiveRoundStartedAt == old.effectiveRoundStartedAt
        && live.heldByUser == old.heldByUser
    }
  }
}
