import Testing

@testable import YuyuKit

@Suite struct DiffLoadTests {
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
