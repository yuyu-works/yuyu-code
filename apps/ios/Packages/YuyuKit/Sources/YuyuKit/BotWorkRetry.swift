import Foundation

/// Capture both IDs when presenting a retry action, before any account picker or reconnect.
public enum RetryTarget: Equatable, Sendable {
  case untargeted
  case failure(noticeId: String, turnId: String)
  case stale

  public init(notice: NoticeEntry?, summary: SessionSummary?, status: SessionStatus?) {
    if status == .failed || status == .authRequired {
      self = .untargeted
    } else if let summary, summary.supportsTargetedRetry != true {
      self = .untargeted
    } else if notice == nil, summary?.lastTurn?.reason == .limit, status == .ready || status == .closed {
      // A background wakeup or a dismissed card can leave just the limit to continue.
      self = .untargeted
    } else if let notice, let last = summary?.lastTurn, last.reason == .failed || last.reason == .limit {
      if let id = notice.retryTurnId, !id.isEmpty {
        self = .failure(noticeId: notice.id, turnId: id)
      } else if abs(last.endedAt) <= 9_007_199_254_740_991, let time = Int64(exactly: last.endedAt) {
        self = .failure(noticeId: notice.id, turnId: "legacy-\(time)")
      } else {
        self = .stale
      }
    } else {
      self = .stale
    }
  }
}

/// Shared by the failure card, title menu and bottom bar of a session.
public struct SessionRetryState: Sendable {
  public private(set) var retrying = false
  private var accepted: BotWorkRetry?

  public init() {}

  public func alreadySubmitted(_ retry: BotWorkRetry) -> Bool { accepted?.matches(retry) == true }

  public mutating func begin() -> Bool {
    guard !retrying else { return false }
    retrying = true
    return true
  }

  public mutating func finish(accepted: BotWorkRetry? = nil) {
    if let accepted { self.accepted = accepted }
    retrying = false
  }
}

/// The failed turn the user saw. A host can reuse a notice on a later failure.
public struct BotWorkRetry: Equatable, Sendable {
  public private(set) var failure: ThreadState.BotWorkFailure
  public let agentId: String
  private let retryTarget: RetryTarget
  private let sessionId: String
  private let projectPath: String
  private let provider: SessionProviderView?
  private let status: SessionStatus
  private let updatedAt: Double
  private let lastTurn: LastTurn?
  private let bot: BotSessionRef?
  private let worktree: SessionWorktree?
  private var agentStopped: Bool
  private let seq: Int
  private let connection: Int
  private let generation: Int

  public init?(thread: ThreadState, summary: SessionSummary?, seq: Int, connection: Int, generation: Int) {
    guard let summary, let failure = thread.botWorkFailure(summary), summary.status == thread.session.status,
      summary.lastTurn != nil || summary.status == .failed || summary.status == .authRequired
    else { return nil }
    self.failure = failure
    let card: NoticeEntry?
    if case .notice(let id) = failure, case .notice(let notice) = thread.byId[id] {
      card = notice
    } else {
      card = nil
    }
    retryTarget = RetryTarget(notice: card, summary: summary, status: thread.session.status)
    agentStopped = card?.cause == "agent_stopped"
    agentId = summary.agentId
    sessionId = summary.id
    projectPath = summary.projectPath
    provider = summary.provider
    status = summary.status
    updatedAt = summary.updatedAt
    lastTurn = summary.lastTurn
    bot = summary.bot
    worktree = summary.worktree
    self.seq = seq
    self.connection = connection
    self.generation = generation
  }

  /// Both a failed start and a failed turn can run again after the host removed the worktree.
  public var recreatesWorktree: Bool { worktree?.state == "gone" }

  /// Same-account retry is refused for paged-out summaries and unexpected agent exits.
  public var allowsSameAccountRetry: Bool { failure != .summary && !agentStopped }

  public enum Failure: Error, Equatable {
    case changed, unavailable, unconfirmed
  }

  /// Loading the missing notice can refine a summary, never replace a known notice or
  /// change the turn, connection, snapshot generation or patch sequence being confirmed.
  public func matches(_ current: Self?) -> Bool {
    guard var current else { return false }
    if failure == .summary, case .notice = current.failure {
      current.failure = .summary
      current.agentStopped = false
    }
    return self == current
  }

  /// Re-read the execution computer, then check the local connection and selection after
  /// the last suspension. Only sessions.retry may start work, including a same-account retry.
  @MainActor
  public func submit(using client: HostClient, target: Target?, isCurrent: () -> Bool) async throws {
    guard isCurrent(), target != nil || allowsSameAccountRetry else { throw Failure.changed }
    if let target {
      guard try await target.available(on: client, current: agentId) else { throw Failure.unavailable }
    }
    let page = try await client.snapshot(sessionId)
    let thread = try await ThreadState.reading(page)
    let latest = try await client.session(sessionId)
    guard !Task.isCancelled, isCurrent(),
      matches(Self(thread: thread, summary: latest, seq: page.seq, connection: connection, generation: generation))
    else { throw Failure.changed }
    let accepted: Bool
    if let target {
      if let backup = target.backup, latest?.botWorkBackup != backup { throw Failure.unavailable }
      accepted = try await client.retry(
        sessionId, switchingTo: target.id, options: target.backup?.options ?? [:],
        provider: target.provider, failure: retryTarget)
    } else {
      accepted = try await client.retry(sessionId, failure: retryTarget)
    }
    guard accepted else { throw Failure.changed }
    // A void acknowledgement can also mean that no turn started. Never resend on uncertainty.
    do {
      guard let after = try await client.session(sessionId), after.id == sessionId,
        after.agentId == (target?.id ?? agentId),
        after.status.isRunning || after.status == .starting || after.lastTurn?.endedAt != lastTurn?.endedAt
      else { throw Failure.unconfirmed }
    } catch {
      throw Failure.unconfirmed
    }
  }

  /// Pin the account and route as well as the agent slot. Names alone need not be unique.
  public struct Target: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let account: AgentAccount?
    public let provider: SessionProviderArg
    public let backup: BotWorkBackup?
    private let model: ConfigOption?

    public init?(
      agent: AgentStatus, current: String, custom: SessionProviderView?, officialDisabled: Bool,
      model: ConfigOption?, limits: [PlanLimit], now: Double, backup: BotWorkBackup? = nil
    ) {
      guard agent.id != current, !agent.id.isEmpty, agent.task?.state != "running",
        backup == nil || backup?.agentId == agent.id,
        let provider = agent.botWorkRetryProvider(
          custom: backup == nil ? custom : nil, officialDisabled: officialDisabled)
      else { return nil }
      var selected = model
      if case .string(let id) = backup?.options[model?.id ?? "model"] {
        selected = ConfigOption.modelOption(model, value: id)
      }
      if provider == .official && limits.holding(selected).contains(where: { $0.isReached(now: now) }) { return nil }
      id = agent.id
      name = agent.name
      account = agent.account
      self.model = model
      self.provider = provider
      self.backup = backup
    }

    /// Group only by what the user can see. Use the pinned agent IDs for a stable order,
    /// never as part of the account number or as a replacement for the user's selection.
    public static func accountNumbers(for labels: [String: (name: String, detail: String)]) -> [String: Int] {
      let groups = Dictionary(grouping: labels) { [$0.value.name, $0.value.detail] }
      var numbers: [String: Int] = [:]
      for group in groups.values where group.count > 1 {
        for (index, id) in group.map(\.key).sorted().enumerated() {
          numbers[id] = index + 1
        }
      }
      return numbers
    }

    fileprivate func available(on client: HostClient, current: String) async throws -> Bool {
      guard let agent = try await client.agents().first(where: { $0.id == id }) else { return false }
      let config = try await client.listAllAgentProviders()[id] ?? AgentProvidersConfig()
      let custom =
        config.bindings.isEmpty
        ? nil
        : AgentProviderRouting.resolveDefaultProvider(
          agentId: id, config: config, providers: try await client.listProviders())
      return Self(
        agent: agent, current: current, custom: custom, officialDisabled: config.isOfficialDisabled,
        model: model, limits: agent.limits, now: Date.now.timeIntervalSince1970 * 1000, backup: backup) == self
    }
  }
}
