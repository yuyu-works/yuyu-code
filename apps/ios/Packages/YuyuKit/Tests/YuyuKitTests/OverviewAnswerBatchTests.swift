import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class BatchComputer: HostChannel {
  let entries = Mutex<[JSONValue]>([])
  let writes = Mutex<[JSONValue]>([])
  let fail = Mutex(false)
  let connected = Mutex(true)
  let readFails = Mutex(false)

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "sessions.requests" {
      if readFails.withLock({ $0 }) { throw HostRequestError(code: "internal", message: "Read failed") }
      return ["entries": .array(entries.withLock { $0 })]
    }
    #expect(method == "permissions.respond")
    #expect(BatchAnswerScope.active)
    writes.withLock { $0.append(params) }
    if fail.withLock({ $0 }) { throw HostRequestError(code: "internal", message: "Failed") }
    return .null
  }

  static func read(_ request: String = "r", file: String = "notes", mustAsk: Bool = false, suffix: String = "") -> JSONValue {
    var permission: JSONObject = [
      "requestId": .string(request),
      "options": [
        ["kind": "allow_always", "id": "always", "name": "Always"],
        ["kind": "reject_always", "id": "never", "name": "Never"],
        ["kind": "allow_once", "id": .string("yes" + suffix), "name": "Allow once"],
        ["kind": "reject_once", "id": .string("no" + suffix), "name": "Deny"],
      ],
    ]
    if mustAsk { permission["mustAsk"] = true }
    return [
      "kind": "tool", "id": "entry", "toolKind": "read", "title": "Read", "status": "pending",
      "content": [], "locations": [], "rawInput": .string(file), "permission": .object(permission),
    ]
  }

  static func command(_ host: String, _ line: String) -> JSONValue {
    var entry = read(host, file: line, suffix: host).objectValue!
    entry["toolKind"] = "execute"
    entry["title"] = "Run"
    return .object(entry)
  }

  @MainActor func row(
    _ host: String, mustAsk: Bool = false, id: String? = nil, command: String? = nil
  ) throws -> OverviewAnswerBatch.Row {
    let entry = command.map { Self.command(host, $0) } ?? Self.read(id ?? host, mustAsk: mustAsk, suffix: host)
    entries.withLock { $0 = [entry] }
    guard case .tool(let tool) = ThreadEntry(json: try #require(entry.objectValue)) else {
      throw CancellationError()
    }
    return .init(
      hostId: host, computer: host, sessionId: "same", title: "Session", folder: nil, tool: tool,
      client: HostClient(channel: self), check: { self.connected.withLock { $0 } ? .current : .skipped }, refresh: {})
  }
}

@MainActor
struct OverviewAnswerBatchTests {
  private func open(_ a: BatchComputer, _ b: BatchComputer) throws -> OverviewAnswerBatch {
    let one = try a.row("A")
    let two = try b.row("B")
    let blocked = try BatchComputer().row("C", mustAsk: true)
    #expect(OverviewAnswerBatch.open([one, blocked]) == nil)
    let page = try #require(OverviewAnswerBatch.open([one, blocked, two]))
    #expect(page.rows.map(\.hostId) == ["A", "B"])
    page.toggle(0)
    page.toggle(1)
    return page
  }

  @Test func menuToAllowSkipsAnsweredAndNeverSubstitutesNewRequest() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let page = try open(a, b)
    page.ask(allow: true)
    #expect(page.selected.count == 2)
    #expect(a.writes.withLock { $0.isEmpty })
    a.entries.withLock { $0 = [] }
    await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
    #expect(page.result?.gone == 1 && page.result?.sent == 1)
    #expect(a.writes.withLock { $0.isEmpty })
    #expect(b.writes.withLock { $0 } == [["sessionId": "same", "requestId": "B", "optionId": "yesB"]])

    let next = try open(a, b)
    next.ask(allow: true)
    await next.confirm(inFlight: InFlightAnswers()) {
      a.entries.withLock { $0 = [BatchComputer.read("later")] }
      b.entries.withLock { $0 = [BatchComputer.read("B", file: "changed", suffix: "B")] }
      return true
    }
    #expect(next.result?.sent == 0)
    #expect(a.writes.withLock { $0.isEmpty })
    #expect(b.writes.withLock { $0.count } == 1)
  }

  @Test func cancelDenyOnceAndKeepGoingAfterFailure() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let page = try open(a, b)
    page.ask(allow: true)
    page.cancel()
    await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
    #expect(a.writes.withLock { $0.isEmpty } && b.writes.withLock { $0.isEmpty })
    a.fail.withLock { $0 = true }
    page.ask(allow: false)
    await page.confirm(inFlight: InFlightAnswers(), authorize: { false })
    await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
    #expect(page.result?.failed == 1 && page.result?.sent == 1)
    for (host, id) in [(a, "A"), (b, "B")] {
      #expect(host.writes.withLock { $0 } == [["sessionId": "same", "requestId": .string(id), "optionId": .string("no" + id)]])
    }
  }

  @Test func offlineDuringAuthenticationAndDoubleConfirm() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let page = try open(a, b)
    page.ask(allow: true)
    await page.confirm(inFlight: InFlightAnswers()) {
      await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
      a.connected.withLock { $0 = false }
      return true
    }
    a.connected.withLock { $0 = true }
    #expect(page.result?.skipped == 1 && page.result?.sent == 1)
    #expect(a.writes.withLock { $0.isEmpty } && b.writes.withLock { $0.count } == 1)
  }

  @Test func onlyPlainPermissionsInTheCurrentScope() throws {
    let base = try BatchComputer().row("A").tool
    func eligible(_ edit: (inout ToolEntry) -> Void) -> Bool {
      var tool = base
      edit(&tool)
      return OverviewAnswerBatch.choices(tool, hostId: "A", filter: "A", excludedSource: false) != nil
    }
    #expect(!eligible { tool in
      tool.question = "Pick one"
      tool.permission?.options = [.init(id: "choice-0", name: "A", kind: .allowOnce),
                                  .init(id: "choice-1", name: "B", kind: .allowOnce)]
    })
    #expect(!eligible { $0.question = "Confirm\\nPublish?" })
    #expect(!eligible { $0.permission?.options.append(.init(id: "other", name: "B", kind: .allowOnce)) })
    #expect(!eligible { $0.permission?.options.removeAll { $0.kind == .rejectOnce } })
    #expect(!eligible { $0.permission?.commandPreview = "ls" })
    #expect(!eligible { $0.description = "Extra" })
    #expect(!eligible { $0.commandInput = "{}" })
    #expect(!eligible { $0.rawInput = String(repeating: "a", count: 61) })
    #expect(!eligible { $0.rawInput = String(repeating: "宽", count: 31) })
    #expect(eligible { $0.rawInput = String(repeating: "a", count: 60) })
    #expect(eligible { $0.toolKind = .execute; $0.rawInput = "ls"; $0.permission?.risky = false })
    #expect(!eligible { $0.toolKind = .execute; $0.rawInput = "ls && pwd" })
    #expect(OverviewAnswerBatch.choices(base, hostId: "A", filter: "B", excludedSource: false) == nil)
    #expect(OverviewAnswerBatch.choices(base, hostId: "A", filter: nil, excludedSource: true) == nil)
    var raw = try #require(BatchComputer.read().objectValue)
    raw["content"] = [["type": "diff", "path": "a.ts", "oldText": "a", "newText": "b"]]
    guard case .tool(let edit) = ThreadEntry(json: raw) else { throw CancellationError() }
    #expect(edit.content.count == 1)
    #expect(OverviewAnswerBatch.choices(edit, hostId: "A", filter: nil, excludedSource: false) == nil)
    var codex = base
    codex.permission?.options = [.init(id: "cancel", name: "Stop", kind: .rejectOnce),
                                  .init(id: "once", name: "Once", kind: .allowOnce),
                                  .init(id: "decline", name: "Continue", kind: .rejectOnce)]
    #expect(OverviewAnswerBatch.choices(codex, hostId: "A", filter: nil, excludedSource: false)?.deny == "decline")
  }

  @Test func overviewCountsTheReadPathWithoutJSONIndentation() throws {
    func eligible(_ path: String, input: String) throws -> Bool {
      var raw = try #require(BatchComputer.read().objectValue)
      raw["locations"] = [["path": .string(path), "line": 1]]
      raw["rawInput"] = .string(input)
      guard case .tool(let read) = ThreadEntry(json: raw) else { throw CancellationError() }
      return OverviewAnswerBatch.choices(read, hostId: "A", filter: nil, excludedSource: false) != nil
    }
    let input = "{\n  \"file_path\": \"notes.txt\"\n}"
    #expect(try eligible("notes.txt", input: input))
    #expect(try !eligible("other.txt", input: input))
    #expect(try !eligible("notes\n.txt", input: "{\n  \"file_path\": \"notes\\n.txt\"\n}"))
    #expect(try !eligible("notes.txt", input: "{\n  \"file_path\": \"notes.txt\",\n  \"offset\": 1\n}"))
  }

  @Test func overviewChecksUntrimmedCommandsAndCountsUnicodeScalars() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let one = try a.row("A", command: String(repeating: "汉", count: 30))
    let edge = String(repeating: "x", count: 58) + "\u{2705}"
    let long = "x" + edge
    for line in [long, String(repeating: "汉", count: 31), "\nls", "ls\n", "ls\t-a", "ls\u{7F}",
                 String(repeating: "x", count: 59) + "\u{250}"] {
      let other = try b.row("B", command: line)
      #expect(OverviewAnswerBatch.open([one, other]) == nil)
    }
    let latin = try b.row("B", command: String(repeating: "x", count: 59) + "\u{24F}")
    #expect(OverviewAnswerBatch.open([one, latin]) != nil)
    let two = try b.row("B", command: edge)
    let page = try #require(OverviewAnswerBatch.open([one, two]))
    page.toggle(0)
    page.toggle(1)
    page.ask(allow: true)
    b.entries.withLock { $0 = [BatchComputer.command("B", long)] }
    await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
    #expect(page.result?.sent == 1 && page.result?.skipped == 1)
    #expect(a.writes.withLock { $0.count } == 1)
    #expect(b.writes.withLock { $0.isEmpty })
  }

  @Test func aRetrySendsOnlyTheFailedOriginal() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let page = try open(a, b)
    a.fail.withLock { $0 = true }
    page.ask(allow: true)
    await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
    #expect(page.problems[0] == .send)
    #expect(page.selected == Set([0]))
    page.toggle(1)
    a.fail.withLock { $0 = false }
    page.ask(allow: true)
    await page.confirm(inFlight: InFlightAnswers(), authorize: { true })
    #expect(a.writes.withLock { $0.count } == 2)
    #expect(b.writes.withLock { $0.count } == 1)
    #expect(page.problems.isEmpty)
  }

  @Test func identicalRequestIdsOnDifferentComputersStayIndependent() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let first = try a.row("A", id: "same")
    let second = try b.row("B", id: "same")
    let page = try #require(OverviewAnswerBatch.open([first, second]))
    page.toggle(0)
    page.toggle(1)
    a.readFails.withLock { $0 = true }
    page.ask(allow: false)
    await page.confirm(inFlight: InFlightAnswers(), authorize: { false })
    #expect(page.problems[0] == .read)
    #expect(page.selected == Set([0]))
    #expect(b.writes.withLock { $0 } == [["sessionId": "same", "requestId": "same", "optionId": "noB"]])
    a.readFails.withLock { $0 = false }
    a.entries.withLock { $0 = [BatchComputer.read("same", file: "changed", suffix: "A")] }
    page.ask(allow: false)
    await page.confirm(inFlight: InFlightAnswers(), authorize: { false })
    #expect(page.problems[0] == .changed)
    #expect(a.writes.withLock { $0.isEmpty })
    #expect(b.writes.withLock { $0.count } == 1)
  }

  @Test func switchingScopeDuringVerificationDropsTheSelection() async throws {
    let a = BatchComputer(), b = BatchComputer()
    let page = try open(a, b)
    page.ask(allow: true)
    await page.confirm(inFlight: InFlightAnswers()) {
      page.invalidate()
      return true
    }
    #expect(page.selected.isEmpty && page.pending == nil)
    #expect(a.writes.withLock { $0.isEmpty } && b.writes.withLock { $0.isEmpty })
  }

  @Test nonisolated func unreadBatchAnswerIsNotReplayedOnResume() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    await setup.host.speak(2)
    await setup.host.onRequest { _, _, _ in .success(.null) }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    await setup.host.deafen(true)
    let answer = Task {
      try await BatchAnswerScope.$active.withValue(true) {
        try await HostClient(channel: channel).respondToPermission("same", requestId: "r", optionId: "yes")
      }
    }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == "permissions.respond" } }
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    do {
      try await answer.value
      Issue.record("The answer was replayed")
    } catch let error as HostRequestError {
      #expect(error.code == "stale")
    }
    #expect(await setup.host.requests.allSatisfy { $0["method"] != "permissions.respond" })
    await channel.stop()
  }
}
