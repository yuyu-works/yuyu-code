import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct FileDownloadTests {
  private actor DownloadChannel: HostChannel {
    enum Scenario {
      case missing, empty, disconnected, legacy, complete, growing, rewritten, longer, touched, middle, replaced, conflict
    }

    let scenario: Scenario
    let name: String
    var folder: URL?
    let hasID: Bool
    var lengths: [Int] = []
    var offsets: [Int] = []

    init(_ scenario: Scenario, name: String = UUID().uuidString, hasID: Bool = true) {
      self.hasID = hasID
      self.scenario = scenario
      self.name = name
    }

    nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      #expect(method == (scenario == .legacy ? "media.read" : "file.read"))
      let offset = try #require(params["offset"]?.intValue)
      let length = try #require(params["length"]?.intValue)
      let first = lengths.isEmpty
      lengths.append(length)
      offsets.append(offset)
      if scenario == .legacy && offset == 0 {
        return [
          "kind": "granted", "media": ["name": "clip.mp4", "kind": "video", "mimeType": "video/mp4", "size": 5],
          "offset": 0, "length": 2, "bytes": .bytes(Data("ab".utf8)),
        ]
      }
      if lengths.count == 2 && scenario != .complete && scenario != .growing {
        // Track only this download, even when other tests use the same temporary directory.
        let files = FileManager.default
        let prefix = scenario == .legacy ? "kettu-vid-" : "kettu-dl-"
        folder = try files.contentsOfDirectory(at: files.temporaryDirectory, includingPropertiesForKeys: nil)
          .first { $0.lastPathComponent.hasPrefix(prefix) && files.fileExists(atPath: $0.appending(path: name).path) }
        switch scenario {
        case .missing, .legacy: return ["kind": "not_found"]
        case .disconnected: throw HostRequestError(code: "offline", message: "Disconnected")
        case .conflict: throw HostRequestError(code: "conflict", message: "Changed")
        case .empty, .complete, .growing, .rewritten, .longer, .touched, .middle, .replaced: break
        }
      }
      var text = "abcde"
      if !first {
        if scenario == .growing { text = "abcdef" }
        if scenario == .longer { text = "ABCDEF" }
        if scenario == .rewritten { text = "ABCDE" }
      }
      var source = Data(text.utf8)
      if scenario == .middle {
        source = Data(repeating: 0, count: 160 * 1024 + 1)
        if !first { source[80 * 1024] = 1 }
      }
      let bytes = scenario == .empty && offset > 0 ? Data() : Data(source.dropFirst(offset).prefix(length))
      let changed = !first && [Scenario.growing, .rewritten, .touched, .middle].contains(scenario)
      var result: JSONObject = [
        "kind": "granted", "name": .string(name), "size": .int(source.count),
        "mtimeMs": .int(changed ? 200 : 100),
        "offset": .int(offset), "length": .int(bytes.count), "bytes": .bytes(bytes),
      ]
      if hasID { result["fileId"] = .string(!first && scenario == .replaced ? "second" : "first") }
      return .object(result)
    }
  }

  private struct FirstRead: HostChannel {
    let result: String
    func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      #expect(method == "file.read")
      switch result {
      case "cancelled": throw CancellationError()
      case "unknown_method", "offline": throw HostRequestError(code: result, message: result)
      default: return ["kind": .string(result)]
      }
    }
  }

  @Test func onlyAnUnknownFirstReadAllowsTheLegacyReader() async throws {
    func read(_ result: String) async throws -> URL? {
      try await HostClient(channel: FirstRead(result: result)).downloadFileIfAvailable(path: "a", projectPath: nil)
    }
    let legacy = try await read("unknown_method")
    #expect(legacy == nil)
    for result in ["forbidden", "not_found", "is_directory", "offline", "malformed", "granted"] {
      await #expect(throws: HostRequestError.self) { _ = try await read(result) }
    }
    await #expect(throws: CancellationError.self) { _ = try await read("cancelled") }
  }

  @Test func missingMiddleChunk() async throws { try await checkFailure(.missing) }
  @Test func emptyMiddleChunk() async throws { try await checkFailure(.empty) }
  @Test func disconnectedMidDownload() async throws { try await checkFailure(.disconnected) }

  @Test func missingVideoChunk() async throws { try await checkFailure(.legacy) }

  @Test func missingPreviewChunk() async throws {
    let channel = DownloadChannel(.legacy)
    let reader = MediaRangeReader(client: HostClient(channel: channel), projectPath: "/project", path: channel.name)
    await #expect(throws: HostRequestError.self) {
      _ = try await reader.readContents(size: 5, chunkSize: 2)
    }
  }

  @Test func changedDownloadDiscardsTemporaryFile() async throws {
    for scenario in [DownloadChannel.Scenario.rewritten, .touched, .replaced, .conflict] {
      try await checkFailure(scenario, expected: "conflict")
    }
  }

  @Test func sameSizeMiddleEditFailsWithoutSampling() async throws {
    let channel = DownloadChannel(.middle)
    try await checkFailure(.middle, expected: "conflict", using: channel, chunkSize: 160 * 1024)
    #expect(await channel.offsets == [0, 160 * 1024])
  }

  @Test func longerRewriteDiscardsAndRetriesFromZero() async throws {
    for hasID in [true, false] {
      let channel = DownloadChannel(.longer, hasID: hasID)
      try await checkFailure(.longer, expected: "conflict", using: channel)
      #expect(await channel.offsets == [0, 2, 0])
      let file = try await HostClient(channel: channel).downloadFileToTemp(path: channel.name, chunkSize: 2)
      defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
      #expect(await channel.offsets == [0, 2, 0, 0, 2, 4])
      #expect(try Data(contentsOf: file.url) == Data("ABCDEF".utf8))
    }
  }

  private func checkFailure(
    _ scenario: DownloadChannel.Scenario, expected: String = "incomplete_download",
    using existing: DownloadChannel? = nil, chunkSize: Int = 2
  ) async throws {
    let channel = existing ?? DownloadChannel(scenario)
    let client = HostClient(channel: channel)
    do {
      if scenario == .legacy {
        _ = try await client.downloadMediaToTemp(
          name: channel.name, projectPath: "/project", path: channel.name, sessionId: nil
        ) { _, _ in }
      } else {
        _ = try await client.downloadFileToTemp(path: channel.name, chunkSize: chunkSize)
      }
      Issue.record("Returned a partial file")
    } catch let error as HostRequestError {
      #expect(error.code == (scenario == .disconnected ? "offline" : expected))
      // A page offers to retry only a file that changed.
      #expect(error.isFileConflict == (expected == "conflict"))
    }
    let folder = try #require(await channel.folder)
    defer { try? FileManager.default.removeItem(at: folder) }
    #expect(!FileManager.default.fileExists(atPath: folder.path))
  }

  @Test func downloadsUseOnlySingleFileNames() async throws {
    for (name, expected) in [
      ("take..2.mp4", "take..2.mp4"), ("notes 2.txt", "notes 2.txt"),
      ("folder\\notes.txt", "report.txt"), ("folder/notes.txt", "report.txt"),
      (".", "report.txt"), ("", "report.txt"), (String(repeating: "x", count: 256), "report.txt"),
    ] {
      let client = HostClient(channel: DownloadChannel(.complete, name: name))
      let file = try await client.downloadFileToTemp(path: "docs/report.txt")
      let folder = file.url.deletingLastPathComponent()
      try #require(folder.lastPathComponent.hasPrefix("kettu-dl-"))
      defer { try? FileManager.default.removeItem(at: folder) }
      #expect(file.name == expected)
      #expect(file.url.lastPathComponent == expected)
      #expect(try Data(contentsOf: file.url) == Data("abcde".utf8))
    }
  }

  @Test func completeDownload() async throws {
    let channel = DownloadChannel(.complete)
    let progress = Mutex<[Int]>([])
    let file = try await HostClient(channel: channel).downloadFileToTemp(path: channel.name, chunkSize: 2) {
      received, total in
      #expect(total == 5)
      progress.withLock { $0.append(received) }
    }
    defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
    #expect(try Data(contentsOf: file.url) == Data("abcde".utf8))
    #expect(progress.withLock { $0 } == [2, 4, 5])
    #expect(await channel.lengths == [2, 2, 1])
  }

  @Test func growingFile() async throws {
    for hasID in [true, false] {
      let channel = DownloadChannel(.growing, hasID: hasID)
      let file = try await HostClient(channel: channel).downloadFileToTemp(path: channel.name, chunkSize: 2)
      defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
      #expect(await channel.offsets == [0, 2, 0, 4])
      #expect(await channel.lengths == [2, 2, 2, 1])
      #expect(file.size == 5)
      #expect(try Data(contentsOf: file.url) == Data("abcde".utf8))
    }
  }
}

@Suite @MainActor struct HostFileDownloadTests {
  private let entry = HostFsEntry(name: "a", path: "/first/a", kind: "file")

  @Test(arguments: [true, false])
  func leavingDropsLateSuccessOrConflictAndKeepsNewSpinner(_ succeeds: Bool) async throws {
    let job = HostFileDownload()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    let url = folder.appending(path: "a")
    try Data([1]).write(to: url)
    var release: CheckedContinuation<Void, Never>?
    var old: Task<Void, Never>?
    await withCheckedContinuation { (started: CheckedContinuation<Void, Never>) in
      old = job.start(entry, shareOnly: true) {
        await withCheckedContinuation { pending in
          release = pending
          started.resume()
        }
        if !succeeds { throw HostRequestError(code: "conflict", message: "old") }
        return (url, "a", 1)
      } ready: { _, _ in
        Issue.record("Shared a stale file")
      } failed: { _ in
        Issue.record("Reported a stale failure")
      }
    }
    job.cancel()
    let next = HostFsEntry(name: "b", path: "/second/b", kind: "file")
    let (waiting, stop) = AsyncStream<Void>.makeStream()
    defer { stop.finish() }
    let newer = job.start(next, shareOnly: false) {
      for await _ in waiting {}
      throw CancellationError()
    } ready: { _, _ in Issue.record("Unexpected handoff") } failed: { _ in Issue.record("Unexpected error") }
    let pending = try #require(release)
    pending.resume()
    await old?.value
    #expect(old?.isCancelled == true)
    #expect(job.path == next.path)
    #expect(job.retry == nil)
    if succeeds { #expect(!FileManager.default.fileExists(atPath: folder.path)) }
    job.cancel()
    await newer?.value
  }

  @Test func retryAndRowStartOnlyOneDownload() async throws {
    let job = HostFileDownload()
    var calls = 0
    func attempt(_ share: Bool) -> Task<Void, Never>? {
      job.start(entry, shareOnly: share) {
        calls += 1
        throw HostRequestError(code: "conflict", message: "changed")
      } ready: { _, _ in Issue.record("Unexpected handoff") } failed: { _ in Issue.record("Unexpected error") }
    }
    await attempt(true)?.value
    let retry = try #require(job.retry)
    #expect(retry.entry == entry)
    #expect(retry.shareOnly)
    let active = attempt(retry.shareOnly)
    let duplicate = attempt(false)
    #expect(duplicate == nil)
    await active?.value
    #expect(calls == 2)
    #expect(job.path == nil)
    job.cancel()
    #expect(job.retry == nil)
  }

  @Test func retryTakesTheFileAsTheFolderListsItNow() async throws {
    let job = HostFileDownload()
    await job.start(entry, shareOnly: false) {
      throw HostRequestError(code: "conflict", message: "changed")
    } ready: { _, _ in Issue.record("Unexpected handoff") } failed: { _ in Issue.record("Unexpected error") }?.value
    let retry = try #require(job.retry)
    let other = HostFsEntry(name: "b", path: "/first/b", kind: "file")
    let changed = HostFsEntry(name: "a", path: entry.path, kind: "file", size: 9, mtimeMs: 200)
    #expect(changed != entry)
    #expect(retry.current(in: [other, changed]) == changed)
    #expect(retry.current(in: [other]) == nil)
    #expect(retry.current(in: [HostFsEntry(name: "a", path: "/second/a", kind: "file")]) == nil)
    #expect(retry.current(in: [HostFsEntry(name: "a", path: entry.path, kind: "dir")]) == nil)
  }
}
