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
    let first = try #require(tracker.begin(connected: false))
    #expect(tracker.state == .loading)

    // Host connects before the first read settles: the replacement task takes over.
    let second = try #require(tracker.begin(connected: true))
    #expect(second != first)
    #expect(tracker.state == .loading)

    // Cancelled first attempt unwinds with CancellationError (nil failure words): ignored.
    #expect(!tracker.finishFailure(attempt: first, words: nil))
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
    #expect(tracker.begin(connected: false) == nil)
    #expect(tracker.begin(connected: true) == nil)
    #expect(tracker.begin(connected: true, force: true) == nil)
  }

  @Test func commitLoadRecoversAfterEarlyCancellationOrFailureOnReconnect() throws {
    // Earlier attempt unwinds with CancellationError before the reconnect task starts.
    var cancelledFirst = CommitLoadTracker()
    let first = try #require(cancelledFirst.begin(connected: false))
    #expect(cancelledFirst.finishFailure(attempt: first, words: nil))
    #expect(cancelledFirst.state == .idle)
    #expect(cancelledFirst.failure == nil)
    let second = try #require(cancelledFirst.begin(connected: true))
    #expect(cancelledFirst.finishSuccess(attempt: second))
    #expect(cancelledFirst.state == .ready)

    // Failed attempt stays failed while offline, then retries on reconnect and ignores stale replies.
    var failedFirst = CommitLoadTracker()
    let attempt1 = try #require(failedFirst.begin(connected: false))
    #expect(failedFirst.finishFailure(attempt: attempt1, words: "Offline"))
    #expect(failedFirst.state == .failed)
    #expect(failedFirst.failure == "Offline")
    #expect(failedFirst.begin(connected: false) == nil)

    let attempt2 = try #require(failedFirst.begin(connected: true))
    #expect(failedFirst.state == .loading)
    #expect(failedFirst.failure == nil)
    #expect(!failedFirst.finishSuccess(attempt: attempt1))
    #expect(failedFirst.finishSuccess(attempt: attempt2))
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
