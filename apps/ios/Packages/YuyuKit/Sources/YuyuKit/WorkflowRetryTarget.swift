extension TaskView {
  /// Retry addresses a step, even when a different request now waits on that step.
  public func matchesRetry(_ shown: TaskView, _ need: TaskNeed) -> Bool {
    guard summary.id == shown.id, summary.createdAt == shown.createdAt, workflowHash == shown.workflowHash,
      summary.archivedAt == nil, shown.archivedAt == nil, let step = need.stepId,
      shown.actionableNeeds().contains(need), actionableNeeds().contains(need),
      let before = shown.steps.first(where: { $0.id == step }),
      let now = summary.steps.first(where: { $0.id == step }),
      before.rounds == now.rounds, before.sessionId == now.sessionId
    else { return false }
    let latest = rounds.last { $0.stepId == step }
    let previous = shown.rounds.last { $0.stepId == step }
    guard latest?.id == previous?.id, latest?.sessionId == previous?.sessionId,
      latest?.n == previous?.n
    else { return false }
    let waits = waiting.filter { $0.stepId == step }
    guard waits == shown.waiting.filter({ $0.stepId == step }) else { return false }
    return !waits.isEmpty || latest != nil || summary.updatedAt == shown.updatedAt
  }
}
