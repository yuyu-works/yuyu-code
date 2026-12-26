import Foundation
import Testing
@testable import YuyuKit

@MainActor
struct CrashReportStoreTests {
  @Test func sendingReviewedFilesKeepsALateReport() throws {
    let name = UUID().uuidString
    let folder = FileManager.default.temporaryDirectory.appending(path: name, directoryHint: .isDirectory)
    let defaults = try #require(UserDefaults(suiteName: name))
    defer {
      try? FileManager.default.removeItem(at: folder)
      defaults.removePersistentDomain(forName: name)
    }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let store = CrashReportStore(folder: folder, defaults: defaults)
    let first = folder.appending(path: "crash-1.json")
    let late = folder.appending(path: "crash-2.json")
    try Data("{}".utf8).write(to: first)
    store.load()
    let review = store.review(includingFiles: true)
    #expect(review.files.map(\.lastPathComponent) == [first.lastPathComponent])

    try Data("{}".utf8).write(to: late)
    store.load()
    review.sent()

    #expect(store.files.map(\.lastPathComponent) == [late.lastPathComponent])
    #expect(store.sentStamps == Set([first.lastPathComponent]))
    #expect(!FileManager.default.fileExists(atPath: first.path))
    #expect(FileManager.default.fileExists(atPath: late.path))
  }
}
