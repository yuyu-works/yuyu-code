import Observation

/// A hold belongs to a particular round even when another round reuses its conversation.
public struct StepHoldTarget: Equatable, Sendable {
  public let state: StepHoldBarState
  public let taskId: String
  public let stepId: String
  public let roundId: String
  public let origin: String?
  private let taskHostId: String
  private let sessionHostId: String
  private let sessionId: String
  private let workflowId: String
  private let workflowHash: String
  private let createdAt: Double

  public init?(
    view: TaskView, ref: SessionTaskRef, taskHostId: String, sessionHostId: String, sessionId: String,
    connected: Bool, isActivelyRunning: Bool, stepName: String, originAvailable: Bool = true
  ) {
    guard connected, view.id == ref.taskId, view.archivedAt == nil,
      view.status == .running || view.status == .cancelled,
      let step = view.steps.first(where: { $0.id == ref.stepId }),
      let round = view.rounds.last(where: { $0.stepId == ref.stepId && $0.sessionId == sessionId }),
      !round.id.isEmpty, (round.hostId ?? taskHostId) == sessionHostId
    else { return nil }
    if view.status == .running {
      // A session reference can still name a previous round when the computer reused it.
      guard
        ref.roundId == round.id
          || view.rounds.contains(where: {
            $0.id == ref.roundId && $0.stepId == ref.stepId && $0.sessionId == sessionId && $0.n < round.n
          })
      else { return nil }
      guard step.sessionId == sessionId, (step.hostId ?? taskHostId) == sessionHostId,
        view.rounds.last(where: { $0.stepId == ref.stepId })?.id == round.id,
        round.state == .working || round.state == .picking
      else { return nil }
    }
    let source = view.from?.sessionId ?? view.summary.from?.sessionId
    guard source != sessionId,
      let state = StepHoldBarState.resolve(
        taskStatus: view.status, heldByUser: round.heldByUser, isActivelyRunning: isActivelyRunning,
        stepName: stepName, canReturnToOrigin: originAvailable && source?.isEmpty == false)
    else { return nil }
    self.state = state
    taskId = view.id
    stepId = step.id
    roundId = round.id
    origin = source
    self.taskHostId = taskHostId
    self.sessionHostId = sessionHostId
    self.sessionId = sessionId
    workflowId = view.workflowId
    workflowHash = view.workflowHash
    createdAt = view.createdAt
  }

  func matches(_ fresh: TaskView) -> Bool {
    let name = if case .talking(let name) = state { name } else { "" }
    let originAvailable = if case .workflowStopped(let canReturn) = state { canReturn } else { false }
    return StepHoldTarget(
      view: fresh, ref: SessionTaskRef(taskId: taskId, stepId: stepId, roundId: roundId),
      taskHostId: taskHostId, sessionHostId: sessionHostId, sessionId: sessionId, connected: true,
      isActivelyRunning: false, stepName: name, originAvailable: originAvailable) == self
  }
}

@MainActor
private final class StepHoldDeadline {
  private var finished = false
  private var continuation: CheckedContinuation<TaskView?, any Error>?
  private var work: Task<Void, Never>?
  private var timer: Task<Void, Never>?

  func start(
    limit: Duration,
    continuation: CheckedContinuation<TaskView?, any Error>,
    wait: @escaping @Sendable (Duration) async throws -> Void,
    operation: @escaping @MainActor () async throws -> TaskView?
  ) {
    guard !finished else {
      continuation.resume(throwing: CancellationError())
      return
    }
    if Task.isCancelled {
      finished = true
      continuation.resume(throwing: CancellationError())
      return
    }
    self.continuation = continuation
    timer = Task { @MainActor in
      do {
        try await wait(limit)
      } catch {
        return
      }
      self.finish(.failure(HostRequestError(code: "timeout", message: "The request timed out.")))
    }
    work = Task { @MainActor in
      do {
        let value = try await operation()
        self.finish(.success(value))
      } catch {
        self.finish(.failure(error))
      }
    }
  }

  func finish(_ result: Result<TaskView?, any Error>) {
    guard !finished else { return }
    finished = true
    work?.cancel()
    timer?.cancel()
    work = nil
    timer = nil
    continuation?.resume(with: result)
    continuation = nil
  }
}

@Observable
@MainActor
public final class StepHoldActions {
  /// Combined budget for the task read plus retry or stop RPC, excluding biometric authentication.
  public static let timeout: Duration = .seconds(15)
  public private(set) var busy = false

  public init() {}

  /// The write only names the step or task. Recheck its round after authentication and the read.
  public func send(
    _ shown: StepHoldTarget, stop: Bool, client: HostClient,
    timeout: Duration = StepHoldActions.timeout,
    wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    canSend: @escaping @MainActor () -> Bool, verify: @MainActor () async -> Bool,
    stopWorkflow: @escaping @MainActor (String) async throws -> TaskView?
  ) async throws -> TaskView? {
    if case .workflowStopped = shown.state { return nil }
    guard !busy, canSend() else { return nil }
    busy = true
    defer { busy = false }
    if !stop {
      guard await verify(), canSend() else { return nil }
    }
    return try await withDeadline(timeout, wait: wait) {
      let fresh = try await client.task(shown.taskId)
      guard !Task.isCancelled, canSend(), fresh.id == shown.taskId else { return nil }
      guard shown.matches(fresh) else { return fresh }
      if stop { return try await stopWorkflow(shown.taskId) }
      return try await client.retryStep(taskId: shown.taskId, stepId: shown.stepId, note: nil)
    }
  }

  private func withDeadline(
    _ limit: Duration,
    wait: @escaping @Sendable (Duration) async throws -> Void,
    operation: @escaping @MainActor () async throws -> TaskView?
  ) async throws -> TaskView? {
    let deadline = StepHoldDeadline()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        deadline.start(limit: limit, continuation: continuation, wait: wait, operation: operation)
      }
    } onCancel: {
      Task { @MainActor in
        deadline.finish(.failure(CancellationError()))
      }
    }
  }
}
