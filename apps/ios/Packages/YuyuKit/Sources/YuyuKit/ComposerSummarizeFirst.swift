import Foundation
import Observation

/// How a composer submission handles the expired-cache "Summarize first" toggle.
public enum ComposerSummarizeFirstAction: Equatable, Sendable {
  /// Send the draft directly without summarizing first.
  case standard
  /// Enqueue `/compact` first, then unconditionally enqueue the user's draft via `sessions.queue`
  /// so delayed local status sync never causes a `sessions.prompt` `busy` failure.
  case compactThenQueue
  /// Agent does not expose `/compact`: prepend a summarize instruction to the outgoing text and
  /// send via the standard delivery path.
  case prependInstruction(String)
}

/// Which step of a two-step `compactThenQueue` send failed.
public enum CompactThenQueueFailureStage: Equatable, Sendable {
  /// The initial `/compact` `sessions.queue` request failed before the user's draft was sent.
  case compact
  /// `/compact` succeeded, but the follow-up `sessions.queue` request for the user's draft failed.
  case followUp
}

/// Failure reported by `ComposerSummarizeFirst.executeCompactThenQueue`, carrying both the failed
/// stage and the underlying transport or host error.
public struct CompactThenQueueError: Error, Sendable {
  public let stage: CompactThenQueueFailureStage
  public let underlying: any Error

  public init(stage: CompactThenQueueFailureStage, underlying: any Error) {
    self.stage = stage
    self.underlying = underlying
  }
}

/// Delivery route chosen for a live online, non-switching composer send.
public enum ComposerSendRoute: Equatable, Sendable {
  /// Starts a new turn immediately via `sessions.prompt` with an optimistic bubble.
  case prompt
  /// Delivers via `sessions.queue`. When `optimistic` is true (idle commented or waiting-background
  /// sends), inserts an optimistic bubble and rolls it back if the host returns a queue item id.
  /// When `optimistic` is false (running queue or forced follow-up after `/compact`), queues behind
  /// the active turn without inserting a premature optimistic bubble.
  case queue(optimistic: Bool)
  /// Queues via `sessions.queue` and steers into the running turn via `sessions.steer`.
  case queueAndSteer

  /// Resolves the host delivery route for an online, non-switching composer send.
  ///
  /// When `forceQueue` is true (such as the follow-up message after `/compact`), always chooses
  /// `.queue(optimistic: false)` regardless of whether local `isActivelyRunning` has caught up or
  /// whether `runningMode` prefers steering.
  public static func resolve(
    isActivelyRunning: Bool,
    isWaitingBackground: Bool,
    hasComments: Bool,
    runningMode: RunningSendMode,
    supportsSteering: Bool,
    forceQueue: Bool = false
  ) -> ComposerSendRoute {
    if forceQueue {
      return .queue(optimistic: false)
    }
    if isActivelyRunning {
      let effectiveMode = runningMode.effectiveMode(supportsSteering: supportsSteering)
      return effectiveMode == .steer ? .queueAndSteer : .queue(optimistic: false)
    }
    if hasComments || isWaitingBackground {
      return .queue(optimistic: true)
    }
    return .prompt
  }
}

/// Planning and execution helpers for expired-cache "Summarize first" sends.
public enum ComposerSummarizeFirst {
  public static let compactCommandName = "compact"
  public static let compactPromptText = "/compact"
  public static let instructionPrefix =
    "First summarize the earlier conversation concisely, then handle this request:\n\n"

  /// Localized instruction prefix for the active shown language.
  public static var localizedInstructionPrefix: String {
    t("First summarize the earlier conversation concisely, then handle this request:\n\n")
  }

  /// True when `commands` exposes the `/compact` slash command.
  public static func supportsCompactCommand(_ commands: [SlashCommand]) -> Bool {
    commands.contains { $0.name == compactCommandName }
  }

  /// True when `trimmedText` targets the ephemeral `/btw` side chat instead of the main turn.
  public static func isSideQuestion(
    trimmedText: String,
    hasSideChat: Bool,
    sessionCommands: [SlashCommand]
  ) -> Bool {
    trimmedText.hasPrefix("/btw ") && hasSideChat && !sessionCommands.contains { $0.name == "btw" }
  }

  /// Resolves how a composer submission should apply "Summarize first".
  public static func resolve(
    summarizeRequested: Bool,
    isSwitchingAgent: Bool,
    isActivelyRunning: Bool,
    hasCompactCommand: Bool,
    draftText: String,
    isSideQuestion: Bool = false,
    instructionPrefix: String = ComposerSummarizeFirst.instructionPrefix
  ) -> ComposerSummarizeFirstAction {
    guard summarizeRequested, !isSwitchingAgent, !isActivelyRunning, !isSideQuestion else {
      return .standard
    }
    if hasCompactCommand {
      return .compactThenQueue
    }
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return .standard
    }
    return .prependInstruction(instructionPrefix + trimmed)
  }

  /// Convenience overload resolving directly from the merged slash command list.
  public static func resolve(
    summarizeRequested: Bool,
    isSwitchingAgent: Bool,
    isActivelyRunning: Bool,
    commands: [SlashCommand],
    draftText: String,
    isSideQuestion: Bool = false,
    instructionPrefix: String = ComposerSummarizeFirst.instructionPrefix
  ) -> ComposerSummarizeFirstAction {
    resolve(
      summarizeRequested: summarizeRequested,
      isSwitchingAgent: isSwitchingAgent,
      isActivelyRunning: isActivelyRunning,
      hasCompactCommand: supportsCompactCommand(commands),
      draftText: draftText,
      isSideQuestion: isSideQuestion,
      instructionPrefix: instructionPrefix
    )
  }

  /// Executes the two-step Summarize-first send when the agent supports `/compact`:
  /// 1. Enqueues `/compact` via `sessions.queue`. Any error aborts immediately with
  ///    `CompactThenQueueError(stage: .compact, underlying:)` without sending the user's draft.
  /// 2. Unconditionally enqueues the user's draft via `sessions.queue` (never `sessions.prompt`),
  ///    eliminating the `busy` race window when local `isActivelyRunning` has not synced yet.
  ///    Returns the queued item id, or `nil` if compaction had already finished and the host
  ///    started the follow-up turn immediately.
  public static func executeCompactThenQueue(
    sessionId: String,
    content: [UserContent],
    comments: QueuedComments? = nil,
    using client: HostClient
  ) async throws(CompactThenQueueError) -> String? {
    do {
      _ = try await client.queue(sessionId, content: [.text(compactPromptText)])
    } catch {
      throw CompactThenQueueError(stage: .compact, underlying: error)
    }

    do {
      return try await client.queue(sessionId, content: content, comments: comments)
    } catch {
      throw CompactThenQueueError(stage: .followUp, underlying: error)
    }
  }
}

/// Coordinates the two-step expired-cache Summarize-first send (`/compact` + queued draft) for a
/// single session, guarding against concurrent double-sends and preserving exact failure stage
/// semantics so callers can restore the draft, report the error, and keep or clear the toggle.
@Observable
@MainActor
public final class SummarizeFirstCoordinator {
  /// Whether a `/compact` + follow-up draft request sequence is currently in flight.
  public private(set) var isInFlight = false

  @ObservationIgnored private var activeTask: Task<Void, Never>?
  @ObservationIgnored private var generation = 0

  public init() {}

  /// Cancels any in-flight Summarize-first sequence and releases the lock.
  public func cancel() {
    generation += 1
    activeTask?.cancel()
    activeTask = nil
    isInFlight = false
  }

  /// Synchronously acquires the in-flight lock and starts the two-step `/compact` + queued draft
  /// delivery. Returns `nil` without sending any RPC when a Summarize-first send is already running.
  @discardableResult
  public func startCompactThenQueue(
    sessionId: String,
    content: [UserContent],
    comments: QueuedComments? = nil,
    using client: HostClient,
    onSuccess: @escaping @MainActor (String?) -> Void,
    onFailure: @escaping @MainActor (CompactThenQueueError) -> Void
  ) -> Task<Void, Never>? {
    guard !isInFlight else { return nil }
    generation += 1
    let token = generation
    isInFlight = true
    let task = Task { @MainActor [weak self] in
      defer {
        if let self, self.generation == token {
          self.isInFlight = false
          self.activeTask = nil
        }
      }
      do throws(CompactThenQueueError) {
        let itemId = try await ComposerSummarizeFirst.executeCompactThenQueue(
          sessionId: sessionId,
          content: content,
          comments: comments,
          using: client
        )
        guard let self, self.generation == token else { return }
        self.isInFlight = false
        self.activeTask = nil
        onSuccess(itemId)
      } catch {
        guard let self, self.generation == token else { return }
        self.isInFlight = false
        self.activeTask = nil
        onFailure(error)
      }
    }
    activeTask = task
    return task
  }
}
