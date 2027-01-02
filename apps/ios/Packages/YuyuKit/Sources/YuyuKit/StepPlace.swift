import Foundation

private func nonEmptyHostId(_ hostId: String?) -> String? {
  guard let hostId, !hostId.isEmpty else { return nil }
  return hostId
}

/// A workflow step's session attributed to the computer where it actually runs.
public struct StepSession: Hashable, Sendable {
  public let hostId: String
  public let sessionId: String

  public init(hostId: String, sessionId: String) {
    self.hostId = hostId
    self.sessionId = sessionId
  }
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

  /// Every `(hostId, sessionId)` belonging to this task's steps, attributed to the computer where
  /// each step session actually runs (preserving unpaired remote host IDs) or `taskHostId` when it
  /// runs on this task's computer.
  public func stepSessions(on taskHostId: String) -> [StepSession] {
    var result: [StepSession] = []
    var seen: Set<StepSession> = []
    func record(hostId: String?, sessionId: String?) {
      guard let sessionId, !sessionId.isEmpty else { return }
      let targetHostId = nonEmptyHostId(hostId) ?? taskHostId
      let item = StepSession(hostId: targetHostId, sessionId: sessionId)
      if seen.insert(item).inserted { result.append(item) }
    }
    for step in steps {
      if let sid = step.sessionId, !sid.isEmpty {
        let hostId =
          nonEmptyHostId(step.hostId)
          ?? step.roundSessions?.last(where: { $0.sessionId == sid }).flatMap { nonEmptyHostId($0.hostId) }
        record(hostId: hostId, sessionId: sid)
      }
      for entry in step.roundSessions ?? [] where !entry.sessionId.isEmpty {
        let hostId =
          nonEmptyHostId(entry.hostId)
          ?? (entry.sessionId == step.sessionId ? nonEmptyHostId(step.hostId) : nil)
        record(hostId: hostId, sessionId: entry.sessionId)
      }
    }
    return result
  }
}

extension HomeChild {
  /// Builds the expanded step rows for a workflow card, preserving existing tree children and
  /// nested branches while filling in missing step sessions from each step's executing computer.
  public static func workflowRows(
    for task: TaskSummary,
    children: [HomeChild],
    sessionForStep: (TaskStepSummary) -> SessionSummary?
  ) -> [HomeChild] {
    let branches = Dictionary(grouping: children.indices.filter { children[$0].level > 1 }) { index in
      children[..<index].last(where: { $0.level == 1 })?.id
    }
    let steps = task.steps.map { step -> HomeChild in
      if let existing = children.first(where: { $0.id == "step/\(step.id)" }) {
        if case .step(let existingStep, nil) = existing.kind, let session = sessionForStep(step) {
          return HomeChild(
            kind: .step(existingStep, session: session),
            level: existing.level,
            subagents: existing.subagents,
            allSubagents: existing.allSubagents
          )
        }
        return existing
      }
      return HomeChild(kind: .step(step, session: sessionForStep(step)), level: 1)
    }
    return steps.flatMap { child in
      [child] + (branches[child.id] ?? []).map { children[$0] }
    }
  }

  /// Whether a running workflow child row should show a live indicator:
  /// uses the step's executing computer when paired, or falls back to the task's owning computer
  /// when the executing computer is not paired with this phone.
  public static func isRunningLive(
    stepHostId: String?,
    sessionId: String?,
    task: TaskSummary?,
    taskHostConnected: Bool,
    stepHostConnected: (_ otherHostId: String?) -> Bool?
  ) -> Bool {
    let other = nonEmptyHostId(stepHostId) ?? sessionId.flatMap { task?.otherHost(of: $0) }
    return stepHostConnected(other) ?? taskHostConnected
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

/// Runs at most one 2s / 5s / 15s retry round at a time while a task view is still missing,
/// stopping as soon as the view loads, the task is removed, or the caller cancels.
@MainActor
public final class TaskViewRetryLoop {
  public static let delays: [Duration] = [.seconds(2), .seconds(5), .seconds(15)]

  private var round: Task<Void, Never>?
  private var token: UUID?

  public init() {}

  public var isRunning: Bool { round != nil }

  public func cancel() {
    round?.cancel()
    round = nil
    token = nil
  }

  /// Starts a retry round when none is running and `needsRetry()` still holds.
  public func triggerIfNeeded(
    delays: [Duration] = TaskViewRetryLoop.delays,
    wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    needsRetry: @escaping @MainActor () -> Bool,
    isConnected: @escaping @MainActor () -> Bool,
    read: @escaping @MainActor () async -> Void
  ) {
    guard round == nil, needsRetry() else { return }
    let id = UUID()
    token = id
    round = Task { @MainActor [weak self] in
      defer {
        if let self, self.token == id {
          self.round = nil
          self.token = nil
        }
      }
      for delay in delays {
        guard !Task.isCancelled, needsRetry() else { return }
        do {
          try await wait(delay)
        } catch {
          return
        }
        guard !Task.isCancelled, needsRetry() else { return }
        if isConnected() { await read() }
      }
    }
  }
}
