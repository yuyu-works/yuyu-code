import Foundation
import Testing

@testable import YuyuKit

// A message shown before the host has it: where its bubble settles, and how one whose answer was
// lost is told from one that never arrived.

private let phone = "phone-1"

private func session(queue: [JSONValue] = []) -> JSONObject {
  [
    "id": "s1", "agentId": "claude-code", "projectPath": "/tmp/project", "acpSessionId": "acp-1", "status": "ready",
    "title": nil, "config": [], "commands": [], "usage": nil, "error": nil, "turnStartedAt": nil, "turnStartUsed": nil,
    "createdAt": 1, "updatedAt": 1, "parentId": nil, "origin": "user", "subagent": nil, "routine": nil,
    "queue": .array(queue), "queuePaused": false,
  ]
}

private func message(_ id: String, _ text: String, at: Double, device: String? = phone) -> JSONObject {
  var entry: JSONObject = [
    "kind": "user", "id": .string(id), "content": [["type": "text", "text": .string(text)]], "at": .double(at),
  ]
  if let device { entry["device"] = ["id": .string(device), "name": "Phone"] }
  return entry
}

private let takeover: JSONObject = [
  "kind": "takeover", "id": "k:1", "agentId": "codex", "turns": 1, "omitted": 0, "carried": "", "after": nil,
]

private func thread(_ entries: [JSONObject], queue: [JSONValue] = []) throws -> ThreadState {
  try ThreadState(
    snapshot: SessionSnapshot(session: session(queue: queue), entries: entries, seq: 0, older: nil, plan: nil))
}

private func batch(_ seq: Int, _ patches: [Patch]) -> PatchBatch {
  PatchBatch(sessionId: "s1", seq: seq, from: nil, patches: patches)
}

@Suite struct OptimisticEchoes {
  @Test func settleUnderTheTakeoverLineOfTheirBatch() throws {
    var state = try thread([message("e:1", "Hi", at: 1)])
    var sends = OptimisticSendQueue()
    let bubble = try sends.enqueue(content: [.text("Go on")], into: &state, at: Date(timeIntervalSince1970: 10))
    #expect(state.order == ["e:1", bubble.id])

    _ = try sends.apply(
      [
        batch(1, [.entryAdd(takeover), .sessionUpdate(["agentId": "codex"])]),
        batch(2, [.entryAdd(message("e:2", "Go on", at: 10_000))]),
      ], after: 0, ownDeviceId: phone, to: &state)
    #expect(state.order == ["e:1", "k:1", "e:2"])
    #expect(sends.isEmpty)
    #expect(sends.takeSettled() == [bubble.id])
  }

  @Test func settleInPlaceWhenNothingCameBeforeThem() throws {
    var state = try thread([message("e:1", "Hi", at: 1)])
    var sends = OptimisticSendQueue()
    let first = try sends.enqueue(content: [.text("One")], into: &state, at: Date(timeIntervalSince1970: 10))
    let second = try sends.enqueue(content: [.text("Two")], into: &state, at: Date(timeIntervalSince1970: 11))

    _ = try sends.apply(
      [batch(1, [.entryAdd(message("e:2", "One", at: 10_000))])], after: 0, ownDeviceId: phone, to: &state)
    #expect(state.order == ["e:1", "e:2", second.id])
    #expect(sends.takeSettled() == [first.id])
    #expect(sends.pending.map(\.id) == [second.id])
  }

  @Test func goWithAThreadThatStartsOver() throws {
    var state = try thread([message("e:1", "Hi", at: 1)])
    var sends = OptimisticSendQueue()
    try sends.enqueue(content: [.text("Go on")], into: &state, at: Date(timeIntervalSince1970: 10))
    _ = try sends.apply(
      [batch(1, [.threadReset, .entryAdd(message("e:1", "Hi", at: 1))])], after: 0, ownDeviceId: phone, to: &state)
    #expect(state.order == ["e:1"])
    // Not a sign that the message arrived.
    #expect(sends.takeSettled().isEmpty)
  }
}

@Suite struct LostAnswers {
  private func find(_ mark: SentMark, in thread: ThreadState, whole: Bool = true) -> SentMark.Delivery {
    var taken: Set<String> = []
    return mark.delivery(of: [.text("Go on")], in: thread, whole: whole, ownDeviceId: phone, taken: &taken)
  }

  @Test func areSettledByTheMessageInTheThread() throws {
    let before = try thread([message("e:1", "Go on", at: 1_000)])
    let mark = SentMark(in: before, at: Date(timeIntervalSince1970: 100))
    #expect(mark.after == "e:1")

    // The same words sent earlier, or from elsewhere, are another message.
    #expect(find(mark, in: before) == .missing)
    let elsewhere = try thread([message("e:1", "Go on", at: 1_000), message("e:2", "Go on", at: 100_500, device: nil)])
    #expect(find(mark, in: elsewhere) == .missing)
    let after = try thread([message("e:1", "Go on", at: 1_000), takeover, message("e:2", "Go on", at: 100_500)])
    #expect(find(mark, in: after) == .arrived)
  }

  @Test func areSettledByTheMessageInTheQueue() throws {
    let mark = SentMark(after: "e:1", at: 100_000)
    var queued = message("q:1", "Go on", at: 100_500)
    queued["kind"] = nil
    let after = try thread([message("e:1", "Hi", at: 1_000)], queue: [.object(queued)])
    #expect(find(mark, in: after) == .arrived)
  }

  @Test func takeOneMessageEach() throws {
    let mark = SentMark(after: "e:1", at: 100_000)
    let after = try thread([message("e:1", "Hi", at: 1_000), message("e:2", "Go on", at: 100_500)])
    var taken: Set<String> = []
    let found = (0..<2).map { _ in
      mark.delivery(of: [.text("Go on")], in: after, whole: true, ownDeviceId: phone, taken: &taken)
    }
    #expect(found == [.arrived, .missing])
  }

  @Test func stayUnknownWhenThePageStartsAfterTheyWent() throws {
    let mark = SentMark(after: "e:1", at: 100_000)
    let later = try thread([message("e:90", "Something else", at: 9_000_000)])
    #expect(find(mark, in: later, whole: false) == .unknown)
    #expect(find(mark, in: later, whole: true) == .missing)
    // A page that reaches back past the time it went shows all there was.
    let covering = try thread([message("e:40", "Earlier", at: 5_000), message("e:90", "Later", at: 9_000_000)])
    #expect(find(mark, in: covering, whole: false) == .missing)
  }
}

@Suite struct HeldDrafts {
  private func store() -> DraftStore {
    DraftStore(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), delay: 0)
  }

  @Test func keepTheAgentPickedWithThem() throws {
    let drafts = store()
    defer { try? FileManager.default.removeItem(at: drafts.folder) }
    let held = SessionDraft.Held(
      text: "Go on",
      switchTo: SessionDraft.Switch(
        agentId: "codex", options: ["model": .string("gpt-5"), "fast": .bool(true)], summarize: true,
        provider: .provider(SessionProviderView(providerId: "p1", model: "m1"))),
      sent: SentMark(after: "e:1", at: 5))
    let official = SessionDraft.Held(text: "Back", switchTo: SessionDraft.Switch(agentId: "codex", provider: .official))
    drafts.save(SessionDraft(text: "", held: [held, official]), for: "s1", on: "h1")
    drafts.flushNow()

    let read = DraftStore(folder: drafts.folder).draft("s1", on: "h1")
    #expect(read?.held == [held, official])
  }

  @Test func savedBeforeThatAreReadAsTheyWere() throws {
    let saved = #"{"text":"a","items":[],"surfaces":[],"held":[{"text":"b","comments":[],"items":[],"surfaces":[]}]}"#
    let draft = try JSONDecoder().decode(SessionDraft.self, from: Data(saved.utf8))
    #expect(draft.held == [SessionDraft.Held(text: "b")])
  }

  @Test func optimisticQueuePlaceholderSuppressesDuplicateHeldCardUntilRolledBack() throws {
    let state = try thread([message("e:1", "Hi", at: 1)])
    var queue = OptimisticQueue()

    // Running-turn queued send: shown in ComposerQueue, never duplicated in HeldMessages even after 400ms.
    let pending = queue.enqueue(content: [.text("Queued while busy")], in: state)
    var runningSend = HeldMessageDeliveryState()
    runningSend.beginSending(pendingQueueId: pending.localId, wasAlreadyHeld: false)
    #expect(queue.merged(with: []).map(\.id) == [pending.localId])
    #expect(!runningSend.showsInHeldCards)

    runningSend.isLate = true
    #expect(!runningSend.showsInHeldCards)

    // Draining a second held message after reconnect marks it late immediately, yet it stays out of
    // HeldMessages while represented by an optimistic queue card.
    let drainedPending = queue.enqueue(content: [.text("Second offline message")], in: state)
    var drainedSend = HeldMessageDeliveryState()
    #expect(drainedSend.showsInHeldCards)
    drainedSend.beginSending(pendingQueueId: drainedPending.localId, wasAlreadyHeld: true)
    #expect(drainedSend.isLate)
    #expect(drainedSend.isSending)
    #expect(!drainedSend.showsInHeldCards)

    // Transient offline/host_restarted failure rolls back the optimistic queue card and returns the
    // message to HeldMessages without losing its waiting state.
    queue.rollback(localId: drainedPending.localId)
    drainedSend.returnToWaiting()
    #expect(!queue.merged(with: []).contains { $0.id == drainedPending.localId })
    #expect(drainedSend.pendingQueueId == nil)
    #expect(drainedSend.bubble == nil)
    #expect(drainedSend.isWaiting)
    #expect(drainedSend.showsInHeldCards)

    // A handover without a thread bubble or queue card still shows in HeldMessages once late.
    var handover = HeldMessageDeliveryState()
    handover.beginSending(bubble: nil, pendingQueueId: nil, wasAlreadyHeld: false)
    #expect(!handover.showsInHeldCards)
    handover.isLate = true
    #expect(handover.showsInHeldCards)

    // A message with a thread bubble never duplicates into HeldMessages even when draining.
    var bubbled = HeldMessageDeliveryState()
    bubbled.beginSending(bubble: "optimistic:1", pendingQueueId: nil, wasAlreadyHeld: true)
    #expect(!bubbled.showsInHeldCards)
  }
}
