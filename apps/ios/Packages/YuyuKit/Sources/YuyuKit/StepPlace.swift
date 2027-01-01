import Foundation

private func nonEmptyHostId(_ hostId: String?) -> String? {
  guard let hostId, !hostId.isEmpty else { return nil }
  return hostId
}

extension TaskSummary {
  /// Which other computer runs `sessionId` for a step of this task, or nil when it runs on this
  /// task's computer or does not belong to it.
  public func otherHost(of sessionId: String) -> String? {
    guard !sessionId.isEmpty else { return nil }
    for step in steps {
      if step.sessionId == sessionId { return nonEmptyHostId(step.hostId) }
      if let entry = step.roundSessions?.last(where: { $0.sessionId == sessionId }) {
        return nonEmptyHostId(entry.hostId)
      }
    }
    return nil
  }
}

extension TaskView {
  /// Which other computer runs `sessionId` for this task, or nil when it runs on this task's
  /// computer or does not belong to it.
  public func otherHost(of sessionId: String) -> String? {
    guard !sessionId.isEmpty else { return nil }
    if let round = rounds.last(where: { $0.sessionId == sessionId }) {
      return nonEmptyHostId(round.hostId)
    }
    return summary.otherHost(of: sessionId)
  }
}

/// The workflow of another computer that runs its latest round of a step in this session.
public func remoteStep(in tasks: some Collection<TaskSummary>, sessionHostId: String, sessionId: String)
  -> (task: TaskSummary, ref: SessionTaskRef)?
{
  guard !sessionHostId.isEmpty, !sessionId.isEmpty else { return nil }
  var best: (task: TaskSummary, ref: SessionTaskRef)?
  for task in tasks where task.archivedAt == nil && (task.status == .running || task.status == .cancelled) {
    for step in task.steps where nonEmptyHostId(step.hostId) == sessionHostId && step.sessionId == sessionId {
      let roundId: String
      if let roundSessions = step.roundSessions, !roundSessions.isEmpty {
        let numbered = roundSessions.compactMap { entry in entry.n.map { (n: $0, entry: entry) } }
        if let latest = numbered.reduce(
          nil as (n: Int, entry: TaskStepSummary.RoundSession)?,
          { current, item in
            current.map { item.n >= $0.n ? item : $0 } ?? item
          })
        {
          guard latest.n == step.rounds, latest.entry.sessionId == sessionId else { continue }
          if let entryHost = nonEmptyHostId(latest.entry.hostId), entryHost != sessionHostId { continue }
          roundId = latest.entry.roundId ?? ""
        } else {
          guard let last = roundSessions.last, last.sessionId == sessionId else { continue }
          if let entryHost = nonEmptyHostId(last.hostId), entryHost != sessionHostId { continue }
          roundId = last.roundId ?? ""
        }
      } else {
        roundId = ""
      }
      let candidate = (task: task, ref: SessionTaskRef(taskId: task.id, stepId: step.id, roundId: roundId))
      if let current = best {
        let candidateRunning = candidate.task.status == .running
        let currentRunning = current.task.status == .running
        let wins =
          candidateRunning != currentRunning
          ? candidateRunning
          : candidate.task.updatedAt > current.task.updatedAt
        if wins { best = candidate }
      } else {
        best = candidate
      }
      break
    }
  }
  return best
}

/// A remote workflow step matched to a specific session on its executing computer.
public struct RemoteStepMatch: Hashable, Sendable {
  public let sessionHostId: String
  public let sessionId: String
  public let taskHostId: String
  public let ref: SessionTaskRef

  public init(sessionHostId: String, sessionId: String, taskHostId: String, ref: SessionTaskRef) {
    self.sessionHostId = sessionHostId
    self.sessionId = sessionId
    self.taskHostId = taskHostId
    self.ref = ref
  }

  public func isFor(sessionHostId: String, sessionId: String) -> Bool {
    self.sessionHostId == sessionHostId && self.sessionId == sessionId
  }
}
