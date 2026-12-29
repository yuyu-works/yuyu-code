import Foundation
import Testing
import YuyuKit

@MainActor
struct LinkAnswerWaitTests {
  @Test func onlyATimelyOwnReplyCanOpenThePage() throws {
    let wait = LinkAnswerWait()
    let attemptId = wait.begin(connected: { true }, expired: { Issue.record("Unexpected timeout") })
    let attempt = try #require(attemptId)
    let second = wait.begin(connected: { true }, expired: {})
    #expect(second == nil)
    wait.startDeadline(attempt)
    #expect(wait.finish(attempt, allowed: true))
    #expect(wait.allowed)
    #expect(!wait.busy)
    #expect(!wait.finish(attempt, allowed: true))
  }

  @Test func lateSuccessAfterTimeoutOnlyRecordsPermission() async throws {
    let wait = LinkAnswerWait()
    var failures = 0
    let firstId = wait.begin(connected: { true }, expired: { failures += 1 })
    let first = try #require(firstId)
    wait.startDeadline(first, timeout: .milliseconds(5))
    try await Task.sleep(for: .milliseconds(300))
    #expect(!wait.busy)
    #expect(failures == 1)
    let retryId = wait.begin(connected: { true }, expired: { failures += 1 })
    let retry = try #require(retryId)
    #expect(!wait.finish(first, allowed: true))
    #expect(wait.allowed)
    #expect(wait.busy)
    #expect(wait.finish(retry, allowed: true))
    #expect(failures == 1)
  }

  @Test func disconnectionDuringUnlockOrReplyEndsThisAttempt() throws {
    @MainActor final class Connection {
      var online = true
    }
    for sent in [false, true] {
      let wait = LinkAnswerWait()
      let connection = Connection()
      var failures = 0
      let attemptId = wait.begin(connected: { connection.online }, expired: { failures += 1 })
      let attempt = try #require(attemptId)
      if sent { wait.startDeadline(attempt) }
      connection.online = false
      #expect(!wait.current(attempt))
      #expect(!wait.busy)
      connection.online = true
      #expect(!wait.finish(attempt, allowed: sent))
      #expect(wait.allowed == sent)
      #expect(failures == 1)
    }
  }

  @Test func delayedTimerCannotMakeAnExpiredReplyTimely() throws {
    let wait = LinkAnswerWait()
    var failures = 0
    let attemptId = wait.begin(connected: { true }, expired: { failures += 1 })
    let attempt = try #require(attemptId)
    wait.startDeadline(attempt, timeout: .zero)
    #expect(!wait.finish(attempt, allowed: true))
    #expect(wait.allowed)
    #expect(!wait.busy)
    #expect(failures == 1)
  }

  @Test func aReceiptAfterTimeoutDoesNotCompleteAnotherTap() throws {
    let request = BotWorkRequestEntry(
      id: "entry", workSessionId: "session",
      permission: PendingPermission(
        requestId: "request", options: [.init(id: "yes", name: "Open", kind: .allowOnce)],
        elicitation: .url(server: "service", message: "Review", url: "https://example.org/start"))
    ).syntheticToolEntry
    var answered = request
    answered.permission = nil
    answered.permissionResult = .answered(optionId: "yes", kind: .allowOnce)
    let wait = LinkAnswerWait()
    let firstId = wait.begin(connected: { true }, expired: {})
    let first = try #require(firstId)
    wait.startDeadline(first, timeout: .zero)
    #expect(!wait.current(first))
    #expect(!wait.allowed)
    #expect(!wait.canReopen(request, answer: answered))
    let retryId = wait.begin(connected: { true }, expired: {})
    let retry = try #require(retryId)
    #expect(!wait.finish(first, allowed: true))
    #expect(wait.allowed)
    #expect(!wait.canReopen(request, answer: answered))
    #expect(wait.current(retry))
    #expect(wait.finish(retry))
    #expect(wait.allowed)
    #expect(!wait.busy)
    #expect(wait.canReopen(request, answer: answered))
    answered.permissionResult = .answered(optionId: "another", kind: .allowOnce)
    #expect(!wait.canReopen(request, answer: answered))
    answered.permissionResult = .withdrawn
    #expect(!wait.canReopen(request, answer: answered))
  }
}
