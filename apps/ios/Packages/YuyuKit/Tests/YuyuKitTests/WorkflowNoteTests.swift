import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A host that runs each `requestId` once, as its `Sends` does, and whose answers can be lost.
private final class NotedHost: HostChannel {
  struct State {
    /// What ran, as "where: words".
    var ran: [String] = []
    var known: Set<String> = []
    var lost = 0
    var refuses = false
  }

  let state = Mutex(State())
  var ran: [String] { state.withLock { $0.ran } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try state.withLock { state in
      let id = params["requestId"]?.stringValue
      if method == "sessions.checkSend" { return ["sent": .bool(state.known.contains(id ?? ""))] }
      if state.refuses { throw HostRequestError(code: "conflict", message: "No") }
      let scope = params["sessionId"]?.stringValue ?? params["taskId"]?.stringValue ?? ""
      var words = params["text"]?.stringValue ?? ""
      if case .array(let content)? = params["content"] { words = content.first?["text"]?.stringValue ?? "" }
      if id.map({ state.known.insert($0).inserted }) ?? true { state.ran.append("\(scope): \(words)") }
      if state.lost > 0 {
        state.lost -= 1
        throw HostRequestError(code: "host_restarted", message: "")
      }
      return ["itemId": nil]
    }
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

@MainActor @Suite struct WorkflowNoteTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: "kettu-note-\(UUID().uuidString)")
  private let host = NotedHost()

  /// As the page opens with it, after the app was closed too.
  private func note(_ workflow: String = "run", on computer: String = "mac", in account: String = "one") -> WorkflowNote
  {
    let drafts = DraftStore(folder: folder.appending(path: account), delay: 0, inbox: nil)
    return WorkflowNote(to: workflow, on: computer) { drafts }
  }

  private func send(_ note: WorkflowNote, to step: String = "step-1") async throws {
    let client = HostClient(channel: host)
    try await note.send(through: client, to: { step }) { words, requestId in
      _ = try await client.queue(step, content: [.text(words)], requestId: requestId)
    }
  }

  private func written(_ note: WorkflowNote, _ text: String) async {
    let file = note
    file.text = text
    // The store writes on a queue of its own.
    for _ in 0..<100 where self.note().text != text { try? await Task.sleep(for: .milliseconds(10)) }
  }

  @Test func staysOnTheDeviceForItsWorkflowComputerAndAccountOnly() async {
    defer { try? FileManager.default.removeItem(at: folder) }
    await written(note(), "Keep the old name")
    #expect(note().text == "Keep the old name")
    #expect(note("other").text == "")
    #expect(note(on: "mini").text == "")
    #expect(note(in: "two").text == "")
    await written(note(), "")
    #expect(note().text == "")
  }

  @Test func sentAgainAfterALostAnswerRunsOnce() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = note()
    first.text = "Keep the old name"
    host.state.withLock { $0.lost = 1 }
    await #expect(throws: HostRequestError.self) { try await send(first) }
    #expect(first.text == "Keep the old name" && first.unsure != nil)
    // The step it went to is over, and the app was closed meanwhile.
    let again = note()
    #expect(again.unsure?.requestId == first.unsure?.requestId)
    try await send(again, to: "step-2")
    #expect(host.ran == ["step-1: Keep the old name"])
    #expect(again.text == "" && again.unsure == nil)
    // The same words after that are another note.
    again.text = "Keep the old name"
    try await send(again, to: "step-2")
    #expect(host.ran == ["step-1: Keep the old name", "step-2: Keep the old name"])
  }

  @Test func oneClosedBeforeTheAnswerAsksWhetherItArrived() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = note()
    first.text = "Keep the old name"
    let client = HostClient(channel: host)
    var left: WorkflowNote?
    try await first.send(through: client, to: { "step-1" }) { words, requestId in
      left = note()
      _ = try await client.queue("step-1", content: [.text(words)], requestId: requestId)
    }
    let opened = try #require(left)
    #expect(opened.text == "Keep the old name" && opened.unsure != nil)
    await opened.check(with: client, wait: { _ in throw CancellationError() })
    #expect(opened.text == "" && opened.unsure == nil)
    #expect(host.ran == ["step-1: Keep the old name"])
  }

  @Test func whatWasTypedMeanwhileAndWhatWasRefusedStay() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let note = note()
    note.text = "Keep the old name"
    let client = HostClient(channel: host)
    try await note.send(through: client, to: { "step-1" }) { words, requestId in
      _ = try await client.queue("step-1", content: [.text(words)], requestId: requestId)
      note.text = "And the old icon"
    }
    #expect(note.text == "And the old icon" && note.unsure == nil)
    host.state.withLock { $0.refuses = true }
    await #expect(throws: HostRequestError.self) { try await send(note) }
    #expect(note.text == "And the old icon" && note.unsure == nil && note.ready)
    #expect(host.ran == ["step-1: Keep the old name"])
  }
}
