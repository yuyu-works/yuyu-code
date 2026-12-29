/// Resolution result for an approval-open request targeted at a specific Swarm member approval.
public enum SwarmApprovalOpenResolution: Equatable, Sendable {
  case open(taskId: String)
  case wait
  case clear
}

/// Strictly resolves an approval-open request against derived lane tasks without ever falling back
/// to another Swarm member's waiting approval.
public func resolveSwarmApprovalOpenTarget(
  tasks: [SwarmLaneTask],
  requestedSessionId: String,
  requestedEntryId: String?,
  loaded: Bool
) -> SwarmApprovalOpenResolution {
  let sessionWaiting = tasks.filter {
    $0.status == .waiting && $0.approval?.sessionId == requestedSessionId
  }

  if let wanted = requestedEntryId, !wanted.isEmpty, wanted != "pending" {
    if let exact = sessionWaiting.first(where: { $0.approval?.entryId == wanted }) {
      return .open(taskId: exact.id)
    }
    if !loaded || sessionWaiting.contains(where: { $0.approval?.entryId == "pending" }) {
      return .wait
    }
    return .clear
  }

  if let real = sessionWaiting.first(where: { $0.approval?.entryId != "pending" }) {
    return .open(taskId: real.id)
  }
  if let placeholder = sessionWaiting.first {
    return .open(taskId: placeholder.id)
  }
  return loaded ? .clear : .wait
}
