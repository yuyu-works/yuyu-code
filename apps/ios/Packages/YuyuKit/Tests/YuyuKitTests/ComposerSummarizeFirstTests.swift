import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class SummarizeFirstMockChannel: HostChannel {
  typealias Handler = @Sendable (String, JSONValue, Int) async throws -> JSONValue

  private let handler: Handler
  private let recorded = Mutex<[(method: String, params: JSONValue)]>([])

  init(handler: @escaping Handler) {
    self.handler = handler
  }

  var requests: [(method: String, params: JSONValue)] {
    recorded.withLock { $0 }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    let callIndex = recorded.withLock { list -> Int in
      let index = list.count
      list.append((method: method, params: params))
      return index
    }
    return try await handler(method, params, callIndex)
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}

private final class CompactGate: Sendable {
  private struct State {
    var entered: CheckedContinuation<Void, Never>?
    var release: CheckedContinuation<JSONValue, any Error>?
    var didEnter = false
    var pendingResult: Result<JSONValue, any Error>?
  }

  private let state = Mutex(State())

  func waitForEntry() async {
    await withCheckedContinuation { continuation in
      let alreadyEntered = state.withLock { state -> Bool in
        if state.didEnter { return true }
        state.entered = continuation
        return false
      }
      if alreadyEntered {
        continuation.resume()
      }
    }
  }

  func pause() async throws -> JSONValue {
    try await withCheckedThrowingContinuation { continuation in
      let immediate = state.withLock { state -> (CheckedContinuation<Void, Never>?, Result<JSONValue, any Error>?) in
        state.didEnter = true
        let entered = state.entered
        state.entered = nil
        if let pending = state.pendingResult {
          state.pendingResult = nil
          return (entered, pending)
        }
        state.release = continuation
        return (entered, nil)
      }
      immediate.0?.resume()
      if let result = immediate.1 {
        continuation.resume(with: result)
      }
    }
  }

  func resume(returning value: JSONValue) {
    let continuation = state.withLock { state -> CheckedContinuation<JSONValue, any Error>? in
      if let release = state.release {
        state.release = nil
        return release
      }
      state.pendingResult = .success(value)
      return nil
    }
    continuation?.resume(returning: value)
  }

  func resume(throwing error: any Error) {
    let continuation = state.withLock { state -> CheckedContinuation<JSONValue, any Error>? in
      if let release = state.release {
        state.release = nil
        return release
      }
      state.pendingResult = .failure(error)
      return nil
    }
    continuation?.resume(throwing: error)
  }
}

@Suite struct ComposerSummarizeFirstTests {
  @Test func compactFailureAbortsFollowUpAndSurfacesError() async {
    let compactError = HostRequestError(code: "offline", message: "Computer disconnected")
    let channel = SummarizeFirstMockChannel { method, _, index in
      #expect(method == "sessions.queue")
      #expect(index == 0)
      throw compactError
    }
    let client = HostClient(channel: channel)

    do throws(CompactThenQueueError) {
      _ = try await ComposerSummarizeFirst.executeCompactThenQueue(
        sessionId: "s-1",
        content: [.text("Ship the patch")],
        using: client
      )
      Issue.record("Expected executeCompactThenQueue to throw when /compact fails")
    } catch {
      #expect(error.stage == .compact)
      let hostError = error.underlying as? HostRequestError
      #expect(hostError == compactError)
    }

    // Must stop immediately after `/compact` fails and never issue a follow-up send.
    #expect(channel.requests.count == 1)
    #expect(channel.requests[0].method == "sessions.queue")
    #expect(channel.requests[0].params["sessionId"] == "s-1")
    #expect(channel.requests[0].params["content"] == [["type": "text", "text": "/compact"]])
  }

  @Test func compactNetworkTimeoutAbortsFollowUpWithoutSwallowingError() async {
    let timeoutError = URLError(.timedOut)
    let channel = SummarizeFirstMockChannel { _, _, _ in
      throw timeoutError
    }
    let client = HostClient(channel: channel)

    do throws(CompactThenQueueError) {
      _ = try await ComposerSummarizeFirst.executeCompactThenQueue(
        sessionId: "s-timeout",
        content: [.text("Review PR #369")],
        using: client
      )
      Issue.record("Expected executeCompactThenQueue to propagate URLError")
    } catch {
      #expect(error.stage == .compact)
      let urlError = error.underlying as? URLError
      #expect(urlError?.code == .timedOut)
    }

    #expect(channel.requests.count == 1)
  }

  @Test @MainActor func coordinatorCompactFailureAbortsFollowUpRestoresDraftAndAllowsRetry() async {
    let shouldFailCompact = Mutex(true)
    let channel = SummarizeFirstMockChannel { method, _, index in
      #expect(method == "sessions.queue")
      let fail = shouldFailCompact.withLock { $0 }
      if fail {
        throw HostRequestError(code: "busy", message: "Host temporarily busy")
      }
      if index == 1 {
        return ["itemId": .null]
      }
      return ["itemId": "q-retry-1"]
    }
    let client = HostClient(channel: channel)
    let coordinator = SummarizeFirstCoordinator()

    var draft = "Explain the crash stack trace"
    var summarizeBeforeSend = true
    var reportedError: HostRequestError?
    var queuedIds: [String?] = []
    var inFlightDuringFailureCallback: Bool?

    let takenDraft = draft
    draft = ""
    summarizeBeforeSend = false

    let firstTask = coordinator.startCompactThenQueue(
      sessionId: "s-retry",
      content: [.text(takenDraft)],
      using: client,
      onSuccess: { itemId in
        queuedIds.append(itemId)
      },
      onFailure: { error in
        inFlightDuringFailureCallback = coordinator.isInFlight
        draft = takenDraft
        reportedError = error.underlying as? HostRequestError
        if error.stage == .compact {
          summarizeBeforeSend = true
        }
      }
    )

    #expect(firstTask != nil)
    #expect(coordinator.isInFlight)
    await firstTask?.value

    #expect(!coordinator.isInFlight)
    #expect(inFlightDuringFailureCallback == false)
    #expect(queuedIds.isEmpty)
    #expect(draft == "Explain the crash stack trace")
    #expect(summarizeBeforeSend == true)
    #expect(reportedError == HostRequestError(code: "busy", message: "Host temporarily busy"))
    #expect(channel.requests.count == 1)

    // Retry once the host recovers: /compact runs first, then the preserved draft queues cleanly.
    shouldFailCompact.withLock { $0 = false }
    reportedError = nil
    draft = ""
    summarizeBeforeSend = false

    let retryTask = coordinator.startCompactThenQueue(
      sessionId: "s-retry",
      content: [.text(takenDraft)],
      using: client,
      onSuccess: { itemId in
        queuedIds.append(itemId)
      },
      onFailure: { _ in
        Issue.record("Retry after recovery should succeed")
      }
    )

    await retryTask?.value
    #expect(!coordinator.isInFlight)
    #expect(queuedIds == ["q-retry-1"])
    #expect(draft.isEmpty)
    #expect(summarizeBeforeSend == false)
    #expect(channel.requests.count == 3)
    #expect(channel.requests[1].method == "sessions.queue")
    #expect(channel.requests[1].params["content"] == [["type": "text", "text": "/compact"]])
    #expect(channel.requests[2].method == "sessions.queue")
    #expect(channel.requests[2].params["content"] == [["type": "text", "text": "Explain the crash stack trace"]])
  }

  @Test func delayedStatusUpdateQueuesFollowUpBehindCompactWithoutBusyPromptError() async throws {
    // Simulate a host whose `sessions.queue` starts `/compact` immediately on an idle session
    // (returning `itemId: null` and making the host busy), while the iOS client has NOT yet
    // applied the `status: running` patch (`localIsActivelyRunning` stays false). Any mistaken
    // fallback to `sessions.prompt` would be rejected with `code: "busy"`.
    let hostRunning = Mutex(false)
    let localIsActivelyRunning = false

    let channel = SummarizeFirstMockChannel { method, params, _ in
      switch method {
      case "sessions.prompt":
        if hostRunning.withLock({ $0 }) {
          throw HostRequestError(code: "busy", message: "Session is busy")
        }
        hostRunning.withLock { $0 = true }
        return .null
      case "sessions.queue":
        let alreadyRunning = hostRunning.withLock { running -> Bool in
          if running { return true }
          running = true
          return false
        }
        if alreadyRunning {
          let firstText: String? =
            if case .array(let items)? = params["content"] {
              items.first?["text"]?.stringValue
            } else {
              nil
            }
          #expect(firstText == "Implement the fix now")
          return ["itemId": "q-after-compact"]
        }
        return ["itemId": .null]
      default:
        Issue.record("Unexpected RPC method: \(method)")
        return .null
      }
    }
    let client = HostClient(channel: channel)

    // Even when local status lags (`isActivelyRunning == false`) and the user prefers steering,
    // a forced-queue follow-up never chooses `.prompt` or `.queueAndSteer`.
    let forcedRoute = ComposerSendRoute.resolve(
      isActivelyRunning: localIsActivelyRunning,
      isWaitingBackground: false,
      hasComments: false,
      runningMode: .steer,
      supportsSteering: true,
      forceQueue: true
    )
    #expect(forcedRoute == .queue(optimistic: false))

    let queuedId = try await ComposerSummarizeFirst.executeCompactThenQueue(
      sessionId: "s-lag",
      content: [.text("Implement the fix now")],
      using: client
    )

    #expect(queuedId == "q-after-compact")
    #expect(channel.requests.map(\.method) == ["sessions.queue", "sessions.queue"])
    #expect(channel.requests[0].params["content"] == [["type": "text", "text": "/compact"]])
    #expect(channel.requests[1].params["content"] == [["type": "text", "text": "Implement the fix now"]])
  }

  @Test func fastCompactCompletionDispatchesFollowUpImmediatelyThroughQueue() async throws {
    // If `/compact` finishes on the host before the follow-up RPC arrives, `sessions.queue`
    // immediately dispatches the follow-up turn and returns `itemId: null`.
    let channel = SummarizeFirstMockChannel { method, _, _ in
      #expect(method == "sessions.queue")
      return ["itemId": .null]
    }
    let client = HostClient(channel: channel)

    let queuedId = try await ComposerSummarizeFirst.executeCompactThenQueue(
      sessionId: "s-fast",
      content: [.text("Continue after fast compact")],
      using: client
    )

    #expect(queuedId == nil)
    #expect(channel.requests.map(\.method) == ["sessions.queue", "sessions.queue"])
    #expect(channel.requests[0].params["content"] == [["type": "text", "text": "/compact"]])
    #expect(channel.requests[1].params["content"] == [["type": "text", "text": "Continue after fast compact"]])
  }

  @Test func compactThenQueueCarriesAttachmentsAndCommentsOnFollowUpOnly() async throws {
    let channel = SummarizeFirstMockChannel { method, _, index in
      #expect(method == "sessions.queue")
      return index == 0 ? ["itemId": .null] : ["itemId": "q-rich"]
    }
    let client = HostClient(channel: channel)

    let attachment = YuyuKit.Attachment(id: "att-1", type: "image", name: "trace.png")
    let comments = [PassageComment(passage: "use try?", note: "handle compact error explicitly")]
    let body = PassageComment.formatMessage(comments, text: "Also add tests")
    let marker = try #require(PassageComment.queuedMarker(comments, text: "Also add tests"))
    let content: [UserContent] = [.text(body), .ref(.attachment(attachment))]

    let queuedId = try await ComposerSummarizeFirst.executeCompactThenQueue(
      sessionId: "s-rich",
      content: content,
      comments: marker,
      using: client
    )

    #expect(queuedId == "q-rich")
    #expect(channel.requests.count == 2)
    #expect(channel.requests[0].params["content"] == [["type": "text", "text": "/compact"]])
    #expect(channel.requests[0].params["comments"] == nil)

    #expect(channel.requests[1].params["comments"] == ["count": 1, "text": "Also add tests"])
    let followUpContent: [JSONValue] =
      if case .array(let items)? = channel.requests[1].params["content"] {
        items
      } else {
        []
      }
    #expect(followUpContent.count == 2)
    #expect(followUpContent[0]["text"]?.stringValue == body)
    #expect(followUpContent[1]["type"]?.stringValue == "ref")
  }

  @Test func followUpFailureReportsFollowUpStageSoRetryDoesNotCompactTwice() async {
    let dropError = HostRequestError(code: "host_restarted", message: "Connection dropped")
    let channel = SummarizeFirstMockChannel { method, _, index in
      #expect(method == "sessions.queue")
      if index == 0 {
        return ["itemId": .null]
      }
      throw dropError
    }
    let client = HostClient(channel: channel)

    do throws(CompactThenQueueError) {
      _ = try await ComposerSummarizeFirst.executeCompactThenQueue(
        sessionId: "s-drop",
        content: [.text("Follow-up body")],
        using: client
      )
      Issue.record("Expected follow-up failure to throw CompactThenQueueError")
    } catch {
      #expect(error.stage == .followUp)
      #expect((error.underlying as? HostRequestError) == dropError)
    }

    #expect(channel.requests.map(\.method) == ["sessions.queue", "sessions.queue"])
  }

  @Test @MainActor func coordinatorRejectsConcurrentDuplicateCompactAndSupportsCancel() async {
    let gate = CompactGate()
    let channel = SummarizeFirstMockChannel { method, _, index in
      #expect(method == "sessions.queue")
      if index == 0 {
        return try await gate.pause()
      }
      return ["itemId": "q-single"]
    }
    let client = HostClient(channel: channel)
    let coordinator = SummarizeFirstCoordinator()

    var deliveredIds: [String?] = []
    let first = coordinator.startCompactThenQueue(
      sessionId: "s-lock",
      content: [.text("First send")],
      using: client,
      onSuccess: { deliveredIds.append($0) },
      onFailure: { _ in Issue.record("First send should succeed") }
    )
    #expect(first != nil)
    #expect(coordinator.isInFlight)

    // Duplicate tap while `/compact` is still in flight is ignored without sending any RPC.
    let duplicate = coordinator.startCompactThenQueue(
      sessionId: "s-lock",
      content: [.text("Duplicate send")],
      using: client,
      onSuccess: { _ in Issue.record("Duplicate send must not execute") },
      onFailure: { _ in Issue.record("Duplicate send must not fail") }
    )
    #expect(duplicate == nil)

    await gate.waitForEntry()
    #expect(channel.requests.count == 1)

    gate.resume(returning: ["itemId": .null])
    await first?.value

    #expect(!coordinator.isInFlight)
    #expect(deliveredIds == ["q-single"])
    #expect(channel.requests.count == 2)

    // Cancelling an in-flight compact releases the lock and suppresses stale callbacks.
    let cancelGate = CompactGate()
    let cancelChannel = SummarizeFirstMockChannel { _, _, _ in
      try await cancelGate.pause()
    }
    let cancelClient = HostClient(channel: cancelChannel)
    var staleCallbackFired = false

    let cancelledTask = coordinator.startCompactThenQueue(
      sessionId: "s-cancel",
      content: [.text("Should cancel")],
      using: cancelClient,
      onSuccess: { _ in staleCallbackFired = true },
      onFailure: { _ in staleCallbackFired = true }
    )
    #expect(cancelledTask != nil)
    #expect(coordinator.isInFlight)
    await cancelGate.waitForEntry()

    coordinator.cancel()
    #expect(!coordinator.isInFlight)

    cancelGate.resume(throwing: CancellationError())
    await cancelledTask?.value
    #expect(!staleCallbackFired)
  }

  @Test func resolveActionHandlesCompactCommandFallbackGuardsAndSideQuestions() {
    let withCompact = [
      SlashCommand(name: "plan", description: "Plan"),
      SlashCommand(name: "compact", description: "Compact context"),
    ]
    let withoutCompact = [
      SlashCommand(name: "plan", description: "Plan")
    ]

    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: true,
        isSwitchingAgent: false,
        isActivelyRunning: false,
        commands: withCompact,
        draftText: "Fix the race"
      ) == .compactThenQueue
    )

    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: true,
        isSwitchingAgent: false,
        isActivelyRunning: false,
        commands: withoutCompact,
        draftText: "  Fix the race  "
      )
        == .prependInstruction(
          "First summarize the earlier conversation concisely, then handle this request:\n\nFix the race"
        )
    )

    // Attachment-only / whitespace-only draft without `/compact` does not synthesize an empty prompt.
    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: true,
        isSwitchingAgent: false,
        isActivelyRunning: false,
        commands: withoutCompact,
        draftText: "  \n\t "
      ) == .standard
    )

    // Disabled, switching agent, running, or side question bypasses Summarize-first.
    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: false,
        isSwitchingAgent: false,
        isActivelyRunning: false,
        commands: withCompact,
        draftText: "Hello"
      ) == .standard
    )
    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: true,
        isSwitchingAgent: true,
        isActivelyRunning: false,
        commands: withCompact,
        draftText: "Hello"
      ) == .standard
    )
    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: true,
        isSwitchingAgent: false,
        isActivelyRunning: true,
        commands: withCompact,
        draftText: "Hello"
      ) == .standard
    )
    #expect(
      ComposerSummarizeFirst.resolve(
        summarizeRequested: true,
        isSwitchingAgent: false,
        isActivelyRunning: false,
        commands: withCompact,
        draftText: "/btw quick check",
        isSideQuestion: true
      ) == .standard
    )

    // Side question detection matches SessionModel's `/btw ` rules.
    #expect(
      ComposerSummarizeFirst.isSideQuestion(
        trimmedText: "/btw what changed?",
        hasSideChat: true,
        sessionCommands: withoutCompact
      )
    )
    #expect(
      !ComposerSummarizeFirst.isSideQuestion(
        trimmedText: "/btw what changed?",
        hasSideChat: false,
        sessionCommands: withoutCompact
      )
    )
    #expect(
      !ComposerSummarizeFirst.isSideQuestion(
        trimmedText: "/btw what changed?",
        hasSideChat: true,
        sessionCommands: [SlashCommand(name: "btw", description: "Agent btw")]
      )
    )
    #expect(
      !ComposerSummarizeFirst.isSideQuestion(
        trimmedText: "btw not a slash command",
        hasSideChat: true,
        sessionCommands: withoutCompact
      )
    )
  }

  @Test func sendRouteResolutionCoversIdleRunningBackgroundCommentsAndForceQueue() {
    // Normal idle send goes through `sessions.prompt`.
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: false,
        isWaitingBackground: false,
        hasComments: false,
        runningMode: .queue,
        supportsSteering: true
      ) == .prompt
    )

    // Forced queue overrides lagged idle state and steer preference alike.
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: false,
        isWaitingBackground: false,
        hasComments: false,
        runningMode: .steer,
        supportsSteering: true,
        forceQueue: true
      ) == .queue(optimistic: false)
    )
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: true,
        isWaitingBackground: false,
        hasComments: false,
        runningMode: .steer,
        supportsSteering: true,
        forceQueue: true
      ) == .queue(optimistic: false)
    )
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: false,
        isWaitingBackground: true,
        hasComments: true,
        runningMode: .queue,
        supportsSteering: false,
        forceQueue: true
      ) == .queue(optimistic: false)
    )

    // Active running respects runningMode and agent steering capability.
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: true,
        isWaitingBackground: false,
        hasComments: false,
        runningMode: .steer,
        supportsSteering: true
      ) == .queueAndSteer
    )
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: true,
        isWaitingBackground: false,
        hasComments: false,
        runningMode: .steer,
        supportsSteering: false
      ) == .queue(optimistic: false)
    )
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: true,
        isWaitingBackground: false,
        hasComments: false,
        runningMode: .queue,
        supportsSteering: true
      ) == .queue(optimistic: false)
    )

    // Idle commented or background-waiting sends use optimistic `sessions.queue`.
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: false,
        isWaitingBackground: false,
        hasComments: true,
        runningMode: .queue,
        supportsSteering: false
      ) == .queue(optimistic: true)
    )
    #expect(
      ComposerSendRoute.resolve(
        isActivelyRunning: false,
        isWaitingBackground: true,
        hasComments: false,
        runningMode: .queue,
        supportsSteering: false
      ) == .queue(optimistic: true)
    )
  }
}
