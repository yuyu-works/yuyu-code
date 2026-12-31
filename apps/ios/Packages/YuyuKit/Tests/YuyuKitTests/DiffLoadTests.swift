import Testing

@testable import YuyuKit

@Suite struct DiffLoadTests {
  @Test func reloadsTheVisibleFileOnlyWhenItsPathOrGenerationChanges() throws {
    let file = ChangedFile(path: "file.txt", status: .modified, insertions: nil, deletions: nil)
    let other = ChangedFile(path: "other.txt", status: .added, insertions: 1, deletions: 0)
    let first = try #require(DiffLoadKey(file: file, generation: 1))
    #expect(DiffLoadKey(file: file, generation: 1) == first)
    #expect(DiffLoadKey(file: other, generation: 1) != first)
    let refreshed = try #require(DiffLoadKey(file: file, generation: 2))
    #expect(refreshed != first)
    #expect(DiffLoadKey(file: nil, generation: 3) == nil)
  }

  @Test func acceptsOnlyFilesInTheCurrentGeneration() {
    let file = ChangedFile(path: "file.txt", status: .modified, insertions: nil, deletions: nil)
    #expect(file.acceptsDiff(from: 1, current: 1, files: [file]))
    #expect(!file.acceptsDiff(from: 1, current: 2, files: [file]))
    #expect(!file.acceptsDiff(from: 2, current: 2, files: []))
    var renamed = file
    renamed.oldPath = "before.txt"
    renamed.status = .renamed
    #expect(!file.acceptsDiff(from: 2, current: 2, files: [renamed]))
  }

  @Test func retriesFailedLoadOnReconnectOnly() {
    #expect(DiffLoadState.failed.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.failed.shouldRetryOnConnect(connected: false))
    #expect(DiffLoadState.failed.shouldLoadCommit(connected: true))
    #expect(!DiffLoadState.failed.shouldLoadCommit(connected: false))
    #expect(DiffLoadState.idle.shouldLoadCommit(connected: true))
    #expect(DiffLoadState.idle.shouldLoadCommit(connected: false))
    #expect(DiffLoadState.loading.shouldLoadCommit(connected: true))
    #expect(DiffLoadState.loading.shouldLoadCommit(connected: false))
  }

  @Test func keepsReadyAndTerminalDiffsUntouchedOnReconnect() {
    #expect(!DiffLoadState.ready.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.terminal.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.loading.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.idle.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.ready.shouldLoadCommit(connected: true))
    #expect(!DiffLoadState.ready.shouldLoadCommit(connected: false))
    #expect(!DiffLoadState.terminal.shouldLoadCommit(connected: true))
    #expect(!DiffLoadState.terminal.shouldLoadCommit(connected: false))
  }

  @Test func commitLoadTakesOverWhenConnectionChangesBeforePreviousAttemptCancels() throws {
    var tracker = CommitLoadTracker()
    var files: [ChangedFile] = []

    // Opened while reconnecting: first read begins and stays in flight.
    let firstAttempt = tracker.begin(connected: false)
    let first = try #require(firstAttempt)
    #expect(tracker.state == .loading)

    // Host connects before the first read settles: the replacement task takes over.
    let secondAttempt = tracker.begin(connected: true)
    let second = try #require(secondAttempt)
    #expect(second != first)
    #expect(tracker.state == .loading)

    // Cancelled first attempt unwinds with CancellationError (nil failure words): ignored.
    let cancelledAccepted = tracker.finishFailure(attempt: first, words: nil)
    #expect(!cancelledAccepted)
    #expect(tracker.state == .loading)
    #expect(tracker.failure == nil)

    // Second attempt succeeds and populates the commit's files.
    let expected = [ChangedFile(path: "file.txt", status: .modified, insertions: 2, deletions: 1)]
    if tracker.finishSuccess(attempt: second) { files = expected }
    #expect(tracker.state == .ready)
    #expect(tracker.loaded)
    #expect(tracker.failure == nil)
    #expect(files == expected)

    // Subsequent connection flips do not reload an already loaded commit.
    let reloadOffline = tracker.begin(connected: false)
    #expect(reloadOffline == nil)
    let reloadOnline = tracker.begin(connected: true)
    #expect(reloadOnline == nil)
    let reloadForced = tracker.begin(connected: true, force: true)
    #expect(reloadForced == nil)
  }

  @Test func commitLoadRecoversAfterEarlyCancellationOrFailureOnReconnect() throws {
    // Earlier attempt unwinds with CancellationError before the reconnect task starts.
    var cancelledFirst = CommitLoadTracker()
    let firstAttempt = cancelledFirst.begin(connected: false)
    let first = try #require(firstAttempt)
    let cancelledApplied = cancelledFirst.finishFailure(attempt: first, words: nil)
    #expect(cancelledApplied)
    #expect(cancelledFirst.state == .idle)
    #expect(cancelledFirst.failure == nil)
    let secondAttempt = cancelledFirst.begin(connected: true)
    let second = try #require(secondAttempt)
    let recovered = cancelledFirst.finishSuccess(attempt: second)
    #expect(recovered)
    #expect(cancelledFirst.state == .ready)

    // Failed attempt stays failed while offline, then retries on reconnect and ignores stale replies.
    var failedFirst = CommitLoadTracker()
    let initialAttempt = failedFirst.begin(connected: false)
    let attempt1 = try #require(initialAttempt)
    let failureApplied = failedFirst.finishFailure(attempt: attempt1, words: "Offline")
    #expect(failureApplied)
    #expect(failedFirst.state == .failed)
    #expect(failedFirst.failure == "Offline")
    let offlineRetry = failedFirst.begin(connected: false)
    #expect(offlineRetry == nil)

    let reconnectAttempt = failedFirst.begin(connected: true)
    let attempt2 = try #require(reconnectAttempt)
    #expect(failedFirst.state == .loading)
    #expect(failedFirst.failure == nil)
    let staleAccepted = failedFirst.finishSuccess(attempt: attempt1)
    #expect(!staleAccepted)
    let retryAccepted = failedFirst.finishSuccess(attempt: attempt2)
    #expect(retryAccepted)
    #expect(failedFirst.state == .ready)
  }

  @Test func rejectsLateResponseFromEarlierAttemptInSameGeneration() {
    let file = ChangedFile(path: "file.txt", status: .modified, insertions: nil, deletions: nil)
    #expect(!file.acceptsDiff(from: 1, current: 1, attempt: 1, currentAttempt: 2, files: [file]))
    #expect(file.acceptsDiff(from: 1, current: 1, attempt: 2, currentAttempt: 2, files: [file]))
    #expect(!file.acceptsDiff(from: 1, current: 1, attempt: 2, currentAttempt: nil, files: [file]))
    #expect(!file.acceptsDiff(from: 1, current: 2, attempt: 2, currentAttempt: 2, files: [file]))
    #expect(!DiffLoadState.acceptsCommit(attempt: 1, currentAttempt: 2, loaded: false))
    #expect(DiffLoadState.acceptsCommit(attempt: 2, currentAttempt: 2, loaded: false))
    #expect(!DiffLoadState.acceptsCommit(attempt: 2, currentAttempt: 2, loaded: true))
  }

  @Test func reloadsFailedFileWhenOpenedAgain() {
    #expect(DiffLoadState.idle.shouldLoadOnOpen)
    #expect(DiffLoadState.failed.shouldLoadOnOpen)
    #expect(!DiffLoadState.loading.shouldLoadOnOpen)
    #expect(!DiffLoadState.ready.shouldLoadOnOpen)
    #expect(!DiffLoadState.terminal.shouldLoadOnOpen)
  }
}
