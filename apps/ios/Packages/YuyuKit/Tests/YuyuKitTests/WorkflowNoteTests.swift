import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A host that runs each `requestId` once, as its `Sends` does, and whose answers can be lost.
private final class NotedHost: HostChannel {
  struct State {
    /// What ran, as "where: words".
    var ran: [String] = []
    var checked: [String] = []
    var known: Set<String> = []
    var lost = 0
    var refuses = false
    var offline = false
  }

  let state = Mutex(State())
  var ran: [String] { state.withLock { $0.ran } }
  var checked: [String] { state.withLock { $0.checked } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try state.withLock { state in
      let id = params["requestId"]?.stringValue
      if method == "sessions.checkSend" {
        if let id { state.checked.append(id) }
        return ["sent": .bool(state.known.contains(id ?? ""))]
      }
      if state.offline { throw HostRequestError(code: "offline", message: "Offline", unsentLocally: true) }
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

  @Test func remoteStepAsksTaskHostSendsToRemoteAndChecksReceiptOnRemote() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let remote = NotedHost()
    remote.state.withLock { $0.lost = 1 }
    let taskClient = HostClient(channel: host)
    let remoteClient = HostClient(channel: remote)
    var askedTaskHost = 0

    let first = note(on: "mac")
    first.text = "Use the shorter heading"
    await #expect(throws: HostRequestError.self) {
      try await first.send { hostId in
        hostId == "mini" ? remoteClient : taskClient
      } to: {
        askedTaskHost += 1
        return WorkflowNote.Target(scope: "step-remote", hostId: "mini")
      } run: { words, requestId, client in
        _ = try await client.queue("step-remote", content: [.text(words)], requestId: requestId)
      }
    }
    #expect(askedTaskHost == 1)
    #expect(host.ran.isEmpty && remote.ran == ["step-remote: Use the shorter heading"])
    let pending = try #require(first.unsure)
    #expect(pending.hostId == "mini" && pending.scope == "step-remote")
    #expect(first.text == "Use the shorter heading")

    // Changing destination host makes PendingSend.next issue a fresh requestId.
    let sameHost = PendingSend.next(
      after: pending, scope: "step-remote", message: pending.message, options: "", hostId: "mini")
    let localHost = PendingSend.next(
      after: pending, scope: "step-remote", message: pending.message, options: "", hostId: nil)
    #expect(sameHost.requestId == pending.requestId && localHost.requestId != pending.requestId)

    // After relaunch, retrying asks the remote host for the receipt and does not resend.
    let reopened = note(on: "mac")
    #expect(reopened.unsure?.hostId == "mini" && reopened.unsure?.requestId == pending.requestId)
    let went = try await reopened.send { hostId in
      hostId == "mini" ? remoteClient : taskClient
    } to: {
      askedTaskHost += 1
      return WorkflowNote.Target(scope: "step-next", hostId: "mini")
    } run: { words, requestId, client in
      _ = try await client.queue("step-next", content: [.text(words)], requestId: requestId)
    }
    #expect(went == WorkflowNote.Target(scope: "step-remote", hostId: "mini"))
    #expect(askedTaskHost == 1 && host.checked.isEmpty && remote.checked == [pending.requestId])
    #expect(remote.ran == ["step-remote: Use the shorter heading"])
    #expect(reopened.text == "" && reopened.unsure == nil)
  }

  @Test func unpairedOrOfflineRemoteLeavesDraftWithoutPendingMark() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    struct NotPaired: Error {}
    let remote = NotedHost()
    remote.state.withLock { $0.offline = true }
    let taskClient = HostClient(channel: host)
    let remoteClient = HostClient(channel: remote)

    let note = note(on: "mac")
    note.text = "Check the error copy"
    await #expect(throws: NotPaired.self) {
      try await note.send { hostId in
        hostId == "mini" ? remoteClient : taskClient
      } to: {
        throw NotPaired()
      } run: { words, requestId, client in
        _ = try await client.queue("step-remote", content: [.text(words)], requestId: requestId)
      }
    }
    #expect(note.text == "Check the error copy" && note.unsure == nil && note.ready)

    await #expect(throws: HostRequestError.self) {
      try await note.send { hostId in
        hostId == "mini" ? remoteClient : taskClient
      } to: {
        WorkflowNote.Target(scope: "step-remote", hostId: "mini")
      } run: { words, requestId, client in
        _ = try await client.queue("step-remote", content: [.text(words)], requestId: requestId)
      }
    }
    #expect(note.text == "Check the error copy" && note.unsure == nil && note.ready)
    // The cleared pending mark is written on the draft store's own queue.
    for _ in 0..<100 where self.note(on: "mac").unsure != nil { try? await Task.sleep(for: .milliseconds(10)) }
    #expect(self.note(on: "mac").unsure == nil)
    #expect(host.ran.isEmpty && remote.ran.isEmpty)
  }

  @Test func legacyDraftWithoutHostIdDecodesAndChecksTaskHost() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let text = "Keep the old name"
    let legacyJSON: JSONValue = [
      "requestId": "req-legacy",
      "scope": "step-1",
      "message": .string(PendingSend.message(text: text)),
      "options": "",
      "unsure": true,
    ]
    let legacy = try legacyJSON.decode(as: PendingSend.self)
    #expect(legacy.hostId == nil && legacy.unsure)

    let drafts = DraftStore(folder: folder.appending(path: "one"), delay: 0, inbox: nil)
    await drafts.saveAndFlush(SessionDraft(text: text, pending: legacy), for: WorkflowNote.key("run"), on: "mac")
    host.state.withLock { _ = $0.known.insert("req-legacy") }

    let restored = note(on: "mac")
    #expect(restored.unsure?.hostId == nil && restored.unsure?.requestId == "req-legacy")
    let taskClient = HostClient(channel: host)
    let remote = NotedHost()
    let remoteClient = HostClient(channel: remote)
    let went = try await restored.send { hostId in
      hostId == nil ? taskClient : remoteClient
    } to: {
      WorkflowNote.Target(scope: "step-2")
    } run: { words, requestId, client in
      _ = try await client.queue("step-2", content: [.text(words)], requestId: requestId)
    }
    #expect(went == WorkflowNote.Target(scope: "step-1", hostId: nil))
    #expect(host.checked == ["req-legacy"] && remote.checked.isEmpty)
    #expect(restored.text == "" && restored.unsure == nil)
  }
}
