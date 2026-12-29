import Foundation
import Testing

@testable import YuyuKit

private func row(
  _ number: Int, held: Bool = false, tooLarge: Bool = false, imported: Bool = false, tool: String = "codex"
) -> JSONValue {
  [
    "dedupeKey": .string("k\(number)"), "acpSessionId": .string("s\(number)"), "harnessId": .string(tool),
    "cwd": .string(number == 7 ? "relative" : "/site"), "imported": .bool(imported),
    "held": .bool(held), "tooLarge": .bool(tooLarge),
  ]
}

private func page(
  _ rows: [JSONValue], next: String? = nil, total: Int? = nil, warning: Bool = false, unreadable: Bool = false
) -> JSONValue {
  var data: JSONObject = ["sessions": .array(rows), "total": .int(total ?? rows.count), "projects": []]
  if let next { data["nextCursor"] = .string(next) }
  if warning { data["warnings"] = [["harnessId": "codex", "message": "Not available"]] }
  if unreadable { data["unreadable"] = [["harnessId": "codex", "count": 1]] }
  return .object(data)
}

private func receipts(_ items: [JSONValue], failing: String? = nil) -> JSONValue {
  let results = items.reversed().map { item -> JSONValue in
    let key = item["clientKey"] ?? .null
    if let failing, item["acpSessionId"]?.stringValue == failing {
      return ["clientKey": key, "ok": false, "error": ["code": "invalid_params"]]
    }
    return ["clientKey": key, "ok": true]
  }
  return ["results": .array(results)]
}

@MainActor
private final class ImportHost: HostChannel {
  var generation: Int? = 1
  var pages: [JSONValue]
  var reads: [JSONValue] = []
  var batches: [[JSONValue]] = []
  var reply: @MainActor ([JSONValue], Int) async throws -> JSONValue = { items, _ in receipts(items) }
  private var writing: Set<Int> = []

  init(_ pages: [JSONValue]) { self.pages = pages }

  func open(hostId: String = "computer", cache: DeviceCache? = nil) async -> SessionImportState {
    let state = SessionImportState(client: HostClient(channel: self), hostId: hostId, cache: cache) {
      [weak self] in self?.generation
    }
    await state.sync()
    state.toggleAll(in: state.rows)
    return state
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "sessions.discoverImportable" {
      reads.append(params)
      guard !pages.isEmpty else { throw HostRequestError(code: "offline", message: "") }
      return pages.removeFirst()
    }
    #expect(method == "sessions.importBatch")
    #expect(params["autoAddProject"] == true)
    guard case .array(let items)? = params["items"] else { throw HostRequestError(code: "missing", message: "") }
    #expect(items.enumerated().allSatisfy { $0.element["clientKey"] == .string(String($0.offset)) })
    let connection = try #require(generation)
    let first = writing.insert(connection).inserted
    #expect(first)
    defer { writing.remove(connection) }
    batches.append(items)
    return try await reply(items, batches.count)
  }
}

@Suite @MainActor
struct SessionImportTests {
  @Test(arguments: [false, true])
  func importsInOrderAndStopsAfterTheCurrentBatch(stop: Bool) async {
    let host = ImportHost([
      page((1...200).map { row($0) }, next: "more", total: 250), page((201...250).map { row($0) }, total: 250),
    ])
    let state = await host.open()
    #expect(
      host.reads == [
        ["hideEmpty": true, "hideImported": true, "limit": 200],
        ["hideEmpty": true, "hideImported": true, "limit": 200, "cursor": "more"],
      ])
    host.reply = { [weak state] items, request in
      #expect(state?.imported == (request - 1) * 20)
      #expect(state?.total == 250)
      if request == 1 {
        await state?.run()
        if stop { state?.stop() }
      }
      return receipts(items)
    }
    await state.run()
    let count = stop ? 20 : 250
    #expect(host.batches.map(\.count) == (stop ? [20] : Array(repeating: 20, count: 12) + [10]))
    #expect(host.batches.flatMap { $0 }.compactMap { $0["acpSessionId"]?.stringValue } == (1...count).map { "s\($0)" })
    #expect(state.imported == count)
    #expect(state.selected.count == 250 - count)
    #expect(state.rows.count == state.selected.count)
  }

  @Test func splitsOnlyTheBatchRejectedBeforeWriting() async {
    let host = ImportHost([page((1...23).map { row($0) })])
    let state = await host.open()
    host.reply = { items, _ in
      if items.contains(where: { $0["projectPath"] == "relative" }) {
        throw HostRequestError(code: "invalid_params", message: "")
      }
      return receipts(items)
    }
    await state.run()
    #expect(host.batches.map(\.count) == [20] + Array(repeating: 1, count: 20) + [3])
    #expect(state.imported == 22)
    #expect(state.errors == ["k7": "invalid_params"])
    #expect(state.rows.map(\.id) == ["k7"])
  }

  @Test func reverseReceiptsRetryOnlyTheRefusedItem() async {
    let host = ImportHost([page([row(1, held: true), row(2), row(3)])])
    let state = await host.open()
    host.reply = { items, request in receipts(items, failing: request == 1 ? "s3" : nil) }
    await state.run()
    #expect(state.imported == 2)
    #expect(state.errors == ["k3": "invalid_params"])
    #expect(state.selected.isEmpty)
    await state.run(onlyFailures: true)
    #expect(host.batches.map(\.count) == [3, 1])
    #expect(host.batches.last?.first?["acpSessionId"] == "s3")
    #expect(state.rows.isEmpty)
  }

  @Test func lateSuccessSkipsTheCopyWhenTheNewBatchSplits() async {
    let copy = row(1, held: true)
    let host = ImportHost([page([copy]), page([copy, row(7)])])
    let state = await host.open()
    let started = AsyncStream.makeStream(of: Void.self)
    let release = AsyncStream.makeStream(of: Void.self)
    host.reply = { items, _ in
      started.continuation.finish()
      for await _ in release.stream {}
      return receipts(items)
    }
    let earlier = Task { await state.run() }
    for await _ in started.stream {}
    state.leave()
    host.generation = 2
    await state.sync()
    state.toggleAll(in: state.rows)
    state.toggle("k1")
    host.reply = { items, request in
      if request == 2 {
        release.continuation.finish()
        await earlier.value
      }
      if items.contains(where: { $0["projectPath"] == "relative" }) {
        throw HostRequestError(code: "invalid_params", message: "")
      }
      return receipts(items)
    }
    await state.run()
    #expect(host.batches.map { $0.compactMap { $0["acpSessionId"]?.stringValue } } == [["s1"], ["s1", "s7"], ["s7"]])
    #expect(state.imported == 1 && state.total == 2)
    #expect(state.errors == ["k7": "invalid_params"])
    #expect(!state.possibleCopy("k1"))
  }

  @Test func aFailedRegistrationMayAlreadyHaveMadeACopy() async {
    let host = ImportHost([page([row(1, held: true, tool: "claude-code"), row(2)])])
    let state = await host.open()
    host.reply = { items, request in receipts(items, failing: request == 1 ? "s1" : nil) }
    await state.run()
    #expect(state.possibleCopy("k1"))
    #expect(!state.canRetry)
    await state.run(onlyFailures: true)
    state.toggleAll(in: state.rows)
    await state.run()
    #expect(host.batches.map(\.count) == [2])
    state.toggle("k1")
    await state.run()
    #expect(host.batches.map(\.count) == [2, 1])
    #expect(state.rows.isEmpty)
  }

  @Test func missingDirectoryIsRefusedBeforeCopying() async {
    let host = ImportHost([page([row(1, held: true)])])
    let state = await host.open()
    host.reply = { items, request in
      if request == 1 { return ["results": [["clientKey": "0", "ok": false, "error": ["code": "cwd_missing"]]]] }
      return receipts(items)
    }
    await state.run()
    #expect(!state.possibleCopy("k1") && state.canRetry)
    await state.run(onlyFailures: true)
    #expect(host.batches.map(\.count) == [1, 1])
    #expect(state.rows.isEmpty)
  }

  @Test func anInterruptedRunKeepsAnEarlierCopyOffSelectAllAfterLeaving() async {
    let copy = row(1, held: true)
    let host = ImportHost([page([copy] + (2...21).map { row($0) }), page([copy]), page([copy])])
    let state = await host.open()
    host.reply = { items, request in
      if request == 2 { throw HostRequestError(code: "timeout", message: "") }
      return receipts(items)
    }
    await state.run()
    state.leave()
    await state.sync()
    state.toggleAll(in: state.rows)
    await state.run()
    #expect(host.batches.map(\.count) == [20, 1])
  }

  @Test func restartRestoresOnlyCopiesActuallySubmittedOnThatComputer() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: folder) }
    let copy: JSONValue = [
      "dedupeKey": "private-source", "acpSessionId": "private-id", "harnessId": "claude-code",
      "firstPrompt": "private-prompt", "configDir": "/private-config", "imported": false, "held": true,
    ]
    let listing = page([copy, row(21, held: true)])
    let host = ImportHost([page([copy] + (2...21).map { row($0, held: true) }), listing])
    let state = await host.open(cache: DeviceCache(folder: folder))
    host.reply = { _, _ in
      // Read a new cache while the original request still has no reply or disconnect.
      let restarted = ImportHost([listing])
      let restored = await restarted.open(cache: DeviceCache(folder: folder))
      #expect(restored.possibleCopy("private-source"))
      #expect(restored.selected == ["k21"])
      await restored.run(onlyFailures: true)
      #expect(restarted.batches.isEmpty)
      let other = await ImportHost([listing]).open(hostId: "another", cache: DeviceCache(folder: folder))
      #expect(other.selected == ["private-source", "k21"])
      throw HostRequestError(code: "timeout", message: "")
    }
    await state.run()
    #expect(host.batches.map(\.count) == [20])
    let again = ImportHost([page([copy, row(2)])])
    let reopened = await again.open(cache: DeviceCache(folder: folder))
    await reopened.run()
    #expect(again.batches.isEmpty)
    #expect(reopened.possibleCopy("k2"))
    let files = try FileManager.default.subpathsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".json") }
    #expect(!files.isEmpty)
    for file in files {
      let saved = try Data(contentsOf: folder.appending(path: file))
      #expect(!file.contains("private-"))
      #expect(!String(decoding: saved, as: UTF8.self).contains("private-"))
    }
  }

  @Test func restoredCopiesDistinguishSuccessFromPreflightRefusal() async {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: folder) }
    let listing = page([row(1, held: true), row(7, held: true)])
    let host = ImportHost([listing])
    let state = await host.open(cache: DeviceCache(folder: folder))
    host.reply = { items, _ in
      if items.contains(where: { $0["projectPath"] == "relative" }) {
        throw HostRequestError(code: "invalid_params", message: "")
      }
      return receipts(items)
    }
    await state.run()
    let next = ImportHost([listing])
    let restored = await next.open(cache: DeviceCache(folder: folder))
    #expect(restored.selected == ["k7"])
    #expect(restored.confirmedCopy("k1") && !restored.possibleCopy("k1"))
    #expect(!restored.possibleCopy("k7"))
  }

  @Test func cannotSubmitACopyWithoutSavingTheMarker() async throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .notDirectory)
    defer { try? FileManager.default.removeItem(at: file) }
    let host = ImportHost([page([row(1, held: true)])])
    let state = await host.open(cache: DeviceCache(folder: file.appending(path: "cache")))
    try Data().write(to: file)
    await state.run()
    #expect(host.batches.isEmpty)
    #expect(state.copyStorageFailed && !state.ready)
    #expect(state.selected == ["k1"])
  }

  @Test func aMissingRowKeepsItsSelectionButCannotBeSentOrRetried() async {
    let host = ImportHost([
      page([row(1), row(2)]), page([row(3)], warning: true), page([row(1), row(2)]),
    ])
    let state = await host.open()
    host.reply = { items, _ in receipts(items, failing: "s1") }
    state.toggle("k2")
    await state.run()
    state.toggle("k2")
    await state.refresh()
    #expect(state.selected == ["k2"])
    #expect(state.sendableCount == 0)
    #expect(!state.canRetry)
    #expect(state.selectableKeys(in: state.rows) == ["k3"])
    await state.run(onlyFailures: true)
    await state.run()
    #expect(host.batches.count == 1)
    await state.refresh()
    #expect(state.canRetry)
    await state.run()
    #expect(host.batches.last?.first?["acpSessionId"] == "s2")
  }

  @Test(arguments: [2, 3])
  func inconsistentPageTotalsRequireARefresh(lastTotal: Int) async {
    let host = ImportHost([
      page([row(1), row(2)], next: "2", total: 3), page([row(2)], total: lastTotal), page([row(3)]),
    ])
    let state = await host.open()
    #expect(state.incomplete)
    await state.run()
    #expect(state.incomplete)
    await state.refresh()
    #expect(!state.incomplete && state.ready)
    #expect(state.rows.map(\.id) == ["k3"])
  }

  @Test func reconnectAndReopenRequireExplicitConsentToRepeatACopy() async {
    let remaining = page([row(1), row(3)])
    let host = ImportHost([page([row(1, held: true), row(2)]), remaining, remaining])
    let state = await host.open()
    host.reply = { [weak host, weak state] items, request in
      if request == 1 {
        #expect(items.first?["fork"] == true)
        host?.generation = nil
        await state?.sync()
        throw HostRequestError(code: "offline", message: "")
      }
      return receipts(items)
    }
    await state.run()
    #expect(state.interrupted)
    #expect(state.selected == ["k2"])
    #expect(host.reads.count == 1)
    host.generation = 2
    await state.sync()
    #expect(state.rows.map(\.id) == ["k1", "k3"])
    #expect(state.selected.isEmpty)
    state.leave()
    await state.sync()
    #expect(state.possibleCopy("k1"))
    state.toggleAll(in: state.rows)
    await state.run()
    await state.run(onlyFailures: true)
    #expect(host.batches.map(\.count) == [2, 1])
    #expect(host.batches.last?.first?["acpSessionId"] == "s3")
    state.toggle("k1")
    await state.run()
    #expect(host.batches.last?.first?["acpSessionId"] == "s1")
    #expect(host.batches.last?.first?["fork"] == nil)
    #expect(state.rows.isEmpty)
  }

  @Test(arguments: ["timeout", "internal", "missing", "duplicate", "foreign", "malformed"])
  func unknownResultsRequireASuccessfulRead(problem: String) async {
    let rows = [row(1, held: true), row(2)] + (3...21).map { row($0, held: true) }
    let host = ImportHost([page(rows), page([row(1)], next: "more")])
    let state = await host.open()
    host.reply = { _, _ in
      switch problem {
      case "missing": return ["results": [["clientKey": "0", "ok": true]]]
      case "duplicate": return ["results": [["clientKey": "0", "ok": true], ["clientKey": "0", "ok": false]]]
      case "foreign": return ["results": [["clientKey": "foreign", "ok": true]]]
      case "malformed": return ["results": [["clientKey": "0", "ok": "true"]]]
      default: throw HostRequestError(code: problem, message: "invalid_params")
      }
    }
    await state.run()
    #expect(state.interrupted && state.loadFailed)
    #expect(state.possibleCopy("k1"))
    #expect(!state.possibleCopy("k21"))
    #expect(state.selected == ["k2", "k21"])
    await state.run()
    #expect(host.batches.map(\.count) == [20])
    host.pages = [page(rows)]
    await state.refresh()
    #expect(state.ready)
    #expect(state.selected == ["k2", "k21"])
  }

  @Test func oldReceiptCannotClearANewerUnansweredCopyOrResumeTheOldRun() async {
    let held = row(1, held: true)
    let host = ImportHost([page([held] + (2...21).map { row($0) }), page([held]), page([held])])
    let state = await host.open()
    host.reply = { [weak host, weak state] items, request in
      guard let host, let state else { throw CancellationError() }
      if request == 1 {
        host.generation = 2
        await state.sync()
        state.toggle("k1")
        await state.run()
        return receipts(items)
      }
      throw HostRequestError(code: "timeout", message: "")
    }
    await state.run()
    #expect(host.batches.map(\.count) == [20, 1])
    #expect(state.possibleCopy("k1"))
    #expect(state.rows.map(\.id) == ["k1"])
    let other = await ImportHost([page([held])]).open()
    #expect(other.selected == ["k1"])
    #expect(!other.possibleCopy("k1"))
  }

  @Test(arguments: [false, true])
  func incompleteDiscoveryPreservesOnlyRowsOfAffectedTools(unreadable: Bool) async {
    let host = ImportHost([
      page([row(1), row(2, tool: "pi")]),
      page([], next: "second"), page([], warning: !unreadable, unreadable: unreadable),
      page([], next: "loop"), page([], next: "loop"),
      page([]), page([], warning: true),
    ])
    let state = await host.open()
    await state.refresh()
    #expect(state.incomplete)
    #expect(state.rows.map(\.id) == ["k1"])
    #expect(state.selected == ["k1"])
    await state.refresh()
    #expect(state.loadFailed && state.incomplete)
    #expect(state.selected == ["k1"])
    await state.refresh()
    #expect(!state.incomplete && state.rows.isEmpty && state.selected.isEmpty)
    await state.refresh()
    #expect(state.incomplete && state.rows.isEmpty)
  }

  @Test func changesToEligibilityInvalidatePriorChoices() async {
    let host = ImportHost([
      page([row(1), row(2), row(3), row(4)]),
      page([row(1, held: true), row(2, tooLarge: true), row(3, imported: true)], next: "more"),
      page([row(4), row(4)]),
    ])
    let state = await host.open()
    await state.refresh()
    #expect(state.rows.map(\.id) == ["k1", "k2", "k4"])
    #expect(state.selected == ["k4"])
    state.toggle("k2")
    state.toggleAll(in: state.rows)
    #expect(state.selected == ["k1", "k4"])
  }

  @Test func localOfflineRefusalClearsPendingCopyWithoutDroppingOlderUncertainty() async {
    let listing = page([row(1, held: true), row(2)])
    let host = ImportHost([listing, listing, listing, listing])
    let state = await host.open()
    host.reply = { _, _ in
      throw HostRequestError(code: "offline", message: "The host is offline.", unsentLocally: true)
    }
    await state.run()
    #expect(!state.possibleCopy("k1"))
    #expect(!state.confirmedCopy("k1"))
    #expect(state.selectableKeys(in: state.rows) == ["k1", "k2"])

    // A spoofed wire error with code "offline" is not marked unsentLocally and keeps possibleCopy.
    let spoofed = HostRequestError.from(
      hostError: ["code": "offline", "message": "offline"], fallbackMessage: "fallback")
    #expect(!spoofed.unsentLocally)
    state.toggle("k1")
    host.reply = { _, _ in throw spoofed }
    await state.run()
    #expect(state.possibleCopy("k1"))

    // A subsequent local offline refusal clears only its own attempt, preserving the earlier uncertainty.
    state.toggle("k1")
    host.reply = { _, _ in
      throw HostRequestError(code: "offline", message: "The host is offline.", unsentLocally: true)
    }
    await state.run()
    #expect(state.possibleCopy("k1"))

    // Verify a real stopped RemoteChannel tags its offline refusal with unsentLocally.
    let key = NoiseKeyPair()
    let channel = RemoteChannel(
      host: KnownHost(name: "Mac", publicKey: key.publicKey, addresses: []),
      client: ClientInfo(version: "1.0.0", platform: "ios"),
      deviceKey: { NoiseKeyPair() })
    await channel.stop()
    do {
      _ = try await channel.request("sessions.importBatch", [:])
      Issue.record("Expected offline refusal from stopped RemoteChannel")
    } catch let error as HostRequestError {
      #expect(error.code == "offline")
      #expect(error.unsentLocally)
    } catch {
      Issue.record("Unexpected error: \(error)")
    }
  }
}
