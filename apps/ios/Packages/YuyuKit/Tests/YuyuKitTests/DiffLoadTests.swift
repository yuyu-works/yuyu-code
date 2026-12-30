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
}
