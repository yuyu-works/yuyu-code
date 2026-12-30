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
  }

  @Test func keepsReadyAndTerminalDiffsUntouchedOnReconnect() {
    #expect(!DiffLoadState.ready.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.terminal.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.loading.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.idle.shouldRetryOnConnect(connected: true))
    #expect(!DiffLoadState.ready.shouldLoadCommit(connected: true))
    #expect(!DiffLoadState.terminal.shouldLoadCommit(connected: true))
    #expect(!DiffLoadState.loading.shouldLoadCommit(connected: true))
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
