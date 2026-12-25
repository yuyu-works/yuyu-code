import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class OverviewPermissionNoteChannel: HostChannel {
  private let failures: Mutex<[String: [HostRequestError]]>
  private let recorded = Mutex<[(String, JSONValue)]>([])
  private let queuedItemId: String?

  init(failures: [String: [HostRequestError]] = [:], queuedItemId: String? = "note-1") {
    self.failures = Mutex(failures)
    self.queuedItemId = queuedItemId
  }

  var requests: [(method: String, params: JSONValue)] {
    recorded.withLock { $0.map { ($0.0, $0.1) } }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    recorded.withLock { $0.append((method, params)) }
    let failure = failures.withLock { state -> HostRequestError? in
      guard var pending = state[method], !pending.isEmpty else { return nil }
      let next = pending.removeFirst()
      state[method] = pending
      return next
    }
    if let failure { throw failure }
    if method == "sessions.queue", let queuedItemId {
      return .object(["itemId": .string(queuedItemId)])
    }
    return .null
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}

@Suite struct OverviewPermissionNoteTests {
  @Test func pendingNoteClearsOnlyWhenItsPermissionRequestResolves() {
    #expect(
      shouldClearPendingOverviewPermissionNote(
        pendingPermissionRequestId: "permission-1", resolvedPermissionRequestId: "permission-1"))
    #expect(
      !shouldClearPendingOverviewPermissionNote(
        pendingPermissionRequestId: "permission-1", resolvedPermissionRequestId: "permission-2"))
    #expect(
      !shouldClearPendingOverviewPermissionNote(
        pendingPermissionRequestId: nil, resolvedPermissionRequestId: "permission-2"))
  }

  @Test func detailDismissesOnlyWhenQueueIsEmptyPendingNoteIsGoneAndNotEmbedded() {
    #expect(
      shouldDismissOverviewDetail(
        hasRemainingItems: false, hasPendingPermissionNote: false, embedded: false))
    #expect(
      !shouldDismissOverviewDetail(
        hasRemainingItems: false, hasPendingPermissionNote: true, embedded: false))
    #expect(
      !shouldDismissOverviewDetail(
        hasRemainingItems: false, hasPendingPermissionNote: false, embedded: true))
    #expect(
      !shouldDismissOverviewDetail(
        hasRemainingItems: true, hasPendingPermissionNote: false, embedded: false))
    #expect(
      !shouldDismissOverviewDetail(
        hasRemainingItems: true, hasPendingPermissionNote: true, embedded: true))
  }

  @Test func onlyOptionsThatTakeNotesIncludeThemInThePermissionAnswer() {
    let approvedPlan = OverviewPermissionAnswerPlan(
      option: PendingPermission.Option(id: "continue-plan", name: "Continue planning", kind: .allowOnce, note: true),
      note: "  Keep the migration order.  "
    )
    let allowOnce = OverviewPermissionAnswerPlan(
      option: PendingPermission.Option(id: "allow", name: "Allow once", kind: .allowOnce, note: false),
      note: "Keep the migration order."
    )
    let allowAlways = OverviewPermissionAnswerPlan(
      option: PendingPermission.Option(id: "always", name: "Always allow", kind: .allowAlways, note: false),
      note: "Keep the migration order."
    )
    let rejected = OverviewPermissionAnswerPlan(
      option: PendingPermission.Option(id: "reject", name: "Reject", kind: .rejectOnce, note: false),
      note: "Keep the migration order."
    )

    #expect(approvedPlan.responseNote == "Keep the migration order.")
    #expect(approvedPlan.followUpNote == nil)
    #expect(approvedPlan.followUpAction == nil)
    #expect(allowOnce.responseNote == nil)
    #expect(allowOnce.followUpNote == "Keep the migration order.")
    #expect(allowOnce.followUpAction == .steer)
    #expect(allowAlways.responseNote == nil)
    #expect(allowAlways.followUpAction == .steer)
    #expect(rejected.responseNote == nil)
    #expect(rejected.followUpNote == "Keep the migration order.")
    #expect(rejected.followUpAction == .sendNow)
  }

  @Test func rejectedPermissionNotesUseSendNowAfterQueueing() async throws {
    let channel = OverviewPermissionNoteChannel()
    let client = HostClient(channel: channel)
    let sender = OverviewPermissionNoteSender(
      sessionId: "session-1", text: "Do not run that command.", action: .sendNow, requestId: "retry-1")

    try await sender.send(using: client)

    #expect(channel.requests.map(\.method) == ["sessions.queue", "sessions.sendNow"])
    #expect(channel.requests[0].params["requestId"] == .string("retry-1"))
    #expect(channel.requests[1].params["itemId"] == .string("note-1"))
  }

  @Test func allowedPermissionNotesUseSteerAndKeepBusyOrRestrictedNotesQueued() async throws {
    for code in ["busy", "restricted"] {
      let channel = OverviewPermissionNoteChannel(
        failures: ["sessions.steer": [HostRequestError(code: code, message: code)]]
      )
      let client = HostClient(channel: channel)
      let sender = OverviewPermissionNoteSender(
        sessionId: "session-2", text: "Continue after this turn.", action: .steer, requestId: "retry-2")

      try await sender.send(using: client)
      try await sender.send(using: client)

      #expect(channel.requests.map(\.method) == ["sessions.queue", "sessions.steer"])
      #expect(channel.requests[0].params["requestId"] == .string("retry-2"))
      #expect(channel.requests[1].params["itemId"] == .string("note-1"))
    }
  }

  @Test(arguments: [OverviewPermissionNoteAction.steer, .sendNow])
  func aQueuedNoteIsDeliveredWhenDispatchReturnsNotFound(action: OverviewPermissionNoteAction) async throws {
    let method = action == .steer ? "sessions.steer" : "sessions.sendNow"
    let channel = OverviewPermissionNoteChannel(
      failures: [method: [HostRequestError(code: "not_found", message: "No longer queued")]]
    )
    let client = HostClient(channel: channel)
    let sender = OverviewPermissionNoteSender(
      sessionId: "session-not-found", text: "Already delivered.", action: action, requestId: "not-found-1")

    try await sender.send(using: client)

    #expect(channel.requests.map(\.method) == ["sessions.queue", method])
    #expect(channel.requests.filter { $0.method == "sessions.queue" }.count == 1)
  }

  @Test(arguments: [OverviewPermissionNoteAction.steer, .sendNow])
  func retrySettlesWhenTheQueuedNoteDispatchReturnsNotFound(action: OverviewPermissionNoteAction) async throws {
    let method = action == .steer ? "sessions.steer" : "sessions.sendNow"
    let channel = OverviewPermissionNoteChannel(
      failures: [
        method: [
          HostRequestError(code: "offline", message: "Offline"),
          HostRequestError(code: "not_found", message: "No longer queued"),
        ]
      ]
    )
    let client = HostClient(channel: channel)
    let sender = OverviewPermissionNoteSender(
      sessionId: "session-retry-not-found", text: "Already delivered.", action: action, requestId: "retry-not-found")

    await #expect(throws: HostRequestError(code: "offline", message: "Offline")) {
      try await sender.send(using: client)
    }
    try await sender.send(using: client)

    #expect(channel.requests.filter { $0.method == method }.count == 2)
    #expect(channel.requests.filter { $0.method == "sessions.queue" }.count == 1)
    #expect(
      channel.requests.filter { $0.method == "sessions.queue" }.map { $0.params["requestId"] } == [
        .string("retry-not-found")
      ])
  }

  @Test func aFailedFollowUpCanRetryWithoutQueueingOrAnsweringAgain() async throws {
    let channel = OverviewPermissionNoteChannel(
      failures: ["sessions.sendNow": [HostRequestError(code: "offline", message: "Offline")]]
    )
    let client = HostClient(channel: channel)
    let sender = OverviewPermissionNoteSender(
      sessionId: "session-3", text: "Try a different approach.", action: .sendNow, requestId: "retry-3")

    await #expect(throws: HostRequestError(code: "offline", message: "Offline")) {
      try await sender.send(using: client)
    }
    try await sender.send(using: client)

    #expect(channel.requests.map(\.method) == ["sessions.queue", "sessions.sendNow", "sessions.sendNow"])
    #expect(channel.requests.filter { $0.method == "sessions.queue" }.count == 1)
    #expect(channel.requests[0].params["requestId"] == .string("retry-3"))
    #expect(channel.requests[1].params["itemId"] == .string("note-1"))
    #expect(channel.requests[2].params["itemId"] == .string("note-1"))
  }
}
