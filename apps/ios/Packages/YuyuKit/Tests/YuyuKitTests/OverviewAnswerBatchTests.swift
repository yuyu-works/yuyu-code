import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class BatchComputer: HostChannel {
  let entries = Mutex<[JSONValue]>([])
  let writes = Mutex<[JSONValue]>([])
  let fail = Mutex(false)
  let connected = Mutex(true)

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "sessions.requests" { return ["entries": .array(entries.withLock { $0 })] }
    #expect(method == "permissions.respond")
    #expect(BatchAnswerScope.active)
    writes.withLock { $0.append(params) }
    if fail.withLock({ $0 }) { throw HostRequestError(code: "internal", message: "Failed") }
    return .null
  }

  static func read(_ request: String = "r", file: String = "notes", mustAsk: Bool = false) -> JSONValue {
    var permission: JSONObject = [
      "requestId": .string(request),
      "options": [
        ["kind": "allow_always", "id": "always", "name": "Always"],
        ["kind": "reject_always", "id": "never", "name": "Never"],
        ["kind": "allow_once", "id": "yes", "name": "Allow once"],
        ["kind": "reject_once", "id": "no", "name": "Deny"],
      ],
    ]
    if mustAsk { permission["mustAsk"] = true }
    return [
      "kind": "tool", "id": "entry", "toolKind": "read", "title": "Read", "status": "pending",
      "content": [], "locations": [], "rawInput": .string(file), "permission": .object(permission),
    ]
  }

  @MainActor func row(_ host: String, mustAsk: Bool = false) throws -> OverviewAnswerBatch.Row {
    let entry = Self.read(mustAsk: mustAsk)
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
    #expect(b.writes.withLock { $0 } == [["sessionId": "same", "requestId": "r", "optionId": "yes"]])

    let next = try open(a, b)
    next.ask(allow: true)
    await next.confirm(inFlight: InFlightAnswers()) {
      a.entries.withLock { $0 = [BatchComputer.read("later")] }
      b.entries.withLock { $0 = [BatchComputer.read(file: "changed")] }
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
    for host in [a, b] {
      #expect(host.writes.withLock { $0 } == [["sessionId": "same", "requestId": "r", "optionId": "no"]])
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
