import Foundation
import Observation
import Synchronization
import Testing

@testable import YuyuKit

private final class FailingChannel: HostChannel, @unchecked Sendable {
  let errorCode: String
  private(set) var methods: [String] = []

  init(errorCode: String) {
    self.errorCode = errorCode
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    methods.append(method)
    throw HostRequestError(code: errorCode, message: "Unsupported method \(method)")
  }
}

private func sampleInboxItemJSON(
  id: String = "msg-1",
  kind: String = "default_chosen",
  renderKind: String = "pick",
  status: String = "open",
  unread: Bool = true,
  createdAt: Double = 100_000,
  updatedAt: Double = 100_000,
  laterAt: Double? = nil,
  done: JSONValue? = nil
) -> JSONValue {
  var obj: JSONObject = [
    "id": .string(id),
    "sessionId": "s-1",
    "taskId": "task-1",
    "projectPath": "/code/kettu-ios",
    "agentId": "codex",
    "agentName": "Codex",
    "harness": "codex",
    "kind": .string(kind),
    "renderKind": .string(renderKind),
    "title": "Folder icons for the project list",
    "context": "I went with B so the list could keep moving.",
    "taskTitle": "Refresh the project icons",
    "createdAt": .double(createdAt),
    "updatedAt": .double(updatedAt),
    "unread": .bool(unread),
    "status": .string(status),
    "options": [
      [
        "id": "a",
        "title": "A",
        "summary": "Outline",
        "preview": [
          "kind": "image", "blob": .string(String(repeating: "a", count: 64)), "mimeType": "image/png", "width": 120,
          "height": 120,
        ],
      ],
      [
        "id": "b",
        "title": "B",
        "summary": "Filled tab",
        "recommended": true,
        "pros": ["Higher contrast"],
        "cons": ["Slightly heavier"],
        "preview": ["kind": "artifact", "artifactId": "art-1", "artifactVersion": 2, "frame": "frame-b"],
      ],
      [
        "id": "c",
        "title": "C",
        "summary": "Two-tone",
        "preview": [
          "kind": "html", "htmlBlob": .string(String(repeating: "c", count: 64)),
          "pngBlob": .string(String(repeating: "d", count: 64)),
        ],
      ],
    ],
    "facts": [
      ["label": "Branch", "value": "feat/project-icons", "mono": true],
      ["label": "Files", "value": "3 icons updated"],
    ],
    "link": [
      "label": "Open App Store Connect",
      "url": "https://appstoreconnect.apple.com",
      "subtitle": "kettu-ios · Build 30",
    ],
    "suggestions": ["Done, it's submitted", "Remind me tonight"],
    "artifacts": [
      ["id": "art-1", "title": "Icon comparison", "kind": "canvas", "version": 2]
    ],
  ]
  if let laterAt { obj["laterAt"] = .double(laterAt) }
  if let done { obj["done"] = done }
  return .object(obj)
}

@Suite struct AgentInboxModelAndRPCTests {
  @Test func reportWithoutOptions() throws {
    let json: JSONValue = [
      "id": "m", "sessionId": "s", "kind": "report", "renderKind": "report", "title": "Finished",
      "taskTitle": "Check build", "createdAt": 100, "updatedAt": 100, "unread": true, "status": "open",
    ]
    let item = try json.decode(as: AgentInboxItem.self)
    #expect(item.renderKind.rawValue == "report")
  }

  @Test func decodesAndEncodesFullAgentInboxItemWithAllPreviewKinds() throws {
    let raw = sampleInboxItemJSON()
    let item: AgentInboxItem = try raw.decode()

    #expect(item.id == "msg-1")
    #expect(item.sessionId == "s-1")
    #expect(item.taskId == "task-1")
    #expect(item.kind == .defaultChosen)
    #expect(item.kind.tone == .info)
    #expect(item.renderKind == .pick)
    #expect(item.unread == true)
    #expect(item.status == .open)
    #expect(item.options?.count == 3)
    #expect(item.recommendedOption?.id == "b")
    #expect(item.hasVisualPreviews == true)
    #expect(item.options?[0].preview?.kind == .image)
    #expect(item.options?[0].preview?.preferredImageBlob == String(repeating: "a", count: 64))
    #expect(item.options?[1].preview?.kind == .artifact)
    #expect(item.options?[1].preview?.artifactId == "art-1")
    #expect(item.options?[1].preview?.artifactVersion == 2)
    #expect(item.options?[1].preview?.frame == "frame-b")
    #expect(item.options?[1].pros == ["Higher contrast"])
    #expect(item.options?[1].cons == ["Slightly heavier"])
    #expect(item.options?[2].preview?.kind == .html)
    #expect(item.options?[2].preview?.preferredImageBlob == String(repeating: "d", count: 64))
    #expect(item.facts?.count == 2)
    #expect(item.facts?[0].mono == true)
    #expect(item.link?.label == "Open App Store Connect")
    #expect(item.suggestions == ["Done, it's submitted", "Remind me tonight"])
    #expect(item.artifacts?.first?.version == 2)

    let data = try JSONEncoder().encode(item)
    let roundTripped = try JSONDecoder().decode(AgentInboxItem.self, from: data)
    #expect(roundTripped == item)
  }

  @Test func decodesAgentInboxDoneFromDesktopStringOrArrayShapes() throws {
    // Desktop Kettu#5400 shape: `outcome` is String, `artifacts` is [AgentInboxArtifact]
    let desktopRaw = sampleInboxItemJSON(
      id: "done-desktop",
      kind: "report",
      renderKind: "approval",
      status: "done",
      unread: false,
      done: [
        "answer": "approve",
        "at": 200_000,
        "label": "Merged",
        "outcome": "Sent follow-up to session",
        "artifacts": [["id": "art-9", "title": "Release notes", "kind": "doc", "version": 1]],
      ]
    )
    let desktopItem: AgentInboxItem = try desktopRaw.decode()
    #expect(desktopItem.kind.tone == .ok)
    #expect(desktopItem.done?.answer == .approve)
    #expect(desktopItem.done?.label == "Merged")
    #expect(desktopItem.done?.outcome == ["Sent follow-up to session"])
    #expect(desktopItem.done?.outcomeText == "Sent follow-up to session")
    #expect(desktopItem.done?.artifacts?.first?.id == "art-9")

    // Array shape: `outcome` is [String], `artifacts` is [String], `answer` is object
    let arrayRaw = sampleInboxItemJSON(
      id: "done-array",
      kind: "failed",
      renderKind: "decision",
      status: "done",
      unread: false,
      done: [
        "answer": ["option": "retry", "text": "Use port 8788"],
        "at": 210_000,
        "label": "Retried · passed",
        "outcome": ["Restarted server", "Health check green"],
        "artifacts": ["art-log-1"],
      ]
    )
    let arrayItem: AgentInboxItem = try arrayRaw.decode()
    #expect(arrayItem.kind.tone == .danger)
    #expect(arrayItem.done?.answer == .reply(option: "retry", text: "Use port 8788"))
    #expect(arrayItem.done?.outcome == ["Restarted server", "Health check green"])
    #expect(arrayItem.done?.artifacts?.first?.id == "art-log-1")
  }

  @Test func roundTripsAllAgentInboxAnswerVariants() throws {
    let cases: [AgentInboxAnswer] = [
      .approve,
      .decline,
      .archive,
      .reply(option: "b", text: nil),
      .reply(option: nil, text: "Done, submitted"),
      .reply(option: "a", text: "Use thinner stroke"),
    ]
    for answer in cases {
      let data = try JSONEncoder().encode(answer)
      let decoded = try JSONDecoder().decode(AgentInboxAnswer.self, from: data)
      #expect(decoded == answer)
    }
    #expect(AgentInboxAnswer.approve.json == .string("approve"))
    #expect(AgentInboxAnswer.decline.json == .string("decline"))
    #expect(AgentInboxAnswer.archive.json == .string("archive"))
    #expect(AgentInboxAnswer.reply(option: "b", text: "Switch").json == ["option": "b", "text": "Switch"])
  }

  @Test func callsAllAgentInboxRPCsWithExactWireContract() async throws {
    let openItem = sampleInboxItemJSON(id: "m-1", status: "open", unread: true)
    let readItem = sampleInboxItemJSON(id: "m-1", status: "open", unread: false)
    let laterItem = sampleInboxItemJSON(id: "m-1", status: "open", unread: false, laterAt: 500_000)
    let doneItem = sampleInboxItemJSON(
      id: "m-1", status: "done", unread: false,
      done: ["answer": ["option": "b", "text": "Looks good"], "at": 250_000, "label": "Kept the default"]
    )
    let archivedItem = sampleInboxItemJSON(
      id: "m-1", status: "done", unread: false,
      done: ["answer": "archive", "at": 260_000, "label": "Archived"]
    )

    let recorder = CallRecorder([
      "agentInbox.list": ["items": [openItem]],
      "agentInbox.answer": ["item": doneItem],
      "agentInbox.markRead": ["item": readItem],
      "agentInbox.markAllRead": ["count": 3],
      "agentInbox.later": ["item": laterItem],
      "agentInbox.reopen": ["item": openItem],
      "agentInbox.archive": ["item": archivedItem],
    ])
    let client = HostClient(channel: recorder)

    let listed = try await client.agentInboxList(status: .open, limit: 50)
    #expect(listed.count == 1)
    #expect(recorder.requests[0].method == "agentInbox.list")
    #expect(recorder.requests[0].params["status"]?.stringValue == "open")
    #expect(recorder.requests[0].params["limit"]?.intValue == 50)

    let answered = try await client.agentInboxAnswer(
      id: "m-1", answer: .reply(option: "b", text: "Looks good"), label: "Kept the default")
    #expect(answered.status == .done)
    #expect(recorder.requests[1].method == "agentInbox.answer")
    #expect(recorder.requests[1].params["id"]?.stringValue == "m-1")
    #expect(recorder.requests[1].params["answer"]?["option"]?.stringValue == "b")
    #expect(recorder.requests[1].params["answer"]?["text"]?.stringValue == "Looks good")
    #expect(recorder.requests[1].params["label"]?.stringValue == "Kept the default")

    let marked = try await client.agentInboxMarkRead(id: "m-1", unread: false)
    #expect(marked.unread == false)
    #expect(recorder.requests[2].method == "agentInbox.markRead")
    #expect(recorder.requests[2].params["unread"]?.boolValue == false)

    let count = try await client.agentInboxMarkAllRead()
    #expect(count == 3)
    #expect(recorder.requests[3].method == "agentInbox.markAllRead")

    let deferred = try await client.agentInboxLater(id: "m-1", until: 500_000)
    #expect(deferred.laterAt == 500_000)
    #expect(recorder.requests[4].method == "agentInbox.later")
    #expect(recorder.requests[4].params["until"]?.numberValue == 500_000)

    let reopened = try await client.agentInboxReopen(id: "m-1")
    #expect(reopened.status == .open)
    #expect(recorder.requests[5].method == "agentInbox.reopen")

    let archived = try await client.agentInboxArchive(id: "m-1")
    #expect(archived.done?.answer == .archive)
    #expect(recorder.requests[6].method == "agentInbox.archive")
  }

  @Test func olderHostsDegradeGracefullyWhenAgentInboxUnsupported() async throws {
    let channel = FailingChannel(errorCode: "unknown_method")
    let client = HostClient(channel: channel)

    let items = try await client.agentInboxList(status: .all)
    #expect(items.isEmpty)

    let markedCount = try await client.agentInboxMarkAllRead()
    #expect(markedCount == 0)
    #expect(channel.methods == ["agentInbox.list", "agentInbox.markAllRead"])
  }

  @Test func markAllReadKeepsItsPositionInTheHostEventStream() async throws {
    struct MarkedHost: HostChannel {
      let expected: UUID
      func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        Issue.record("The channel dropped the request mark")
        return ["count": 0]
      }
      func request(_ method: String, _ params: JSONValue, mark: UUID) async throws
        -> (result: JSONValue, marked: Bool)
      {
        #expect(method == "agentInbox.markAllRead")
        #expect(params == .object([:]))
        #expect(mark == expected)
        return (["count": 2], true)
      }
    }
    let mark = UUID()
    let client = HostClient(channel: AskingChannel(MarkedHost(expected: mark)))
    let reply = try await client.agentInboxMarkAllRead(mark: mark)
    #expect(reply.marked && reply.count == 2)
  }

  @Test func decodesAgentInboxChangedHostEvents() throws {
    let itemEvent = try HostEvent(json: [
      "type": "agentInbox.changed",
      "item": sampleInboxItemJSON(id: "m-live"),
    ])
    guard case .agentInboxChanged(let payload1) = itemEvent else {
      Issue.record("Expected .agentInboxChanged")
      return
    }
    #expect(payload1.item?.id == "m-live")
    #expect(payload1.removedId == nil)

    let removedEvent = try HostEvent(json: [
      "type": "agentInbox.changed",
      "removedId": "m-old",
    ])
    guard case .agentInboxChanged(let payload2) = removedEvent else {
      Issue.record("Expected .agentInboxChanged")
      return
    }
    #expect(payload2.removedId == "m-old")

    let allReadEvent = try HostEvent(json: [
      "type": "agentInbox.changed",
      "allRead": true,
    ])
    guard case .agentInboxChanged(let payload3) = allReadEvent else {
      Issue.record("Expected .agentInboxChanged")
      return
    }
    #expect(payload3.allRead == true)
  }

  @Test func approvalSubmissionPreservesDeclineSemanticsEvenWhenNoteEntered() {
    let declineEmpty = AgentInboxApprovalSubmission.resolve(action: .decline, note: "")
    #expect(declineEmpty == AgentInboxApprovalSubmission(answer: .decline, label: .declined))
    #expect(declineEmpty.answer.json == .string("decline"))

    let declineWhitespace = AgentInboxApprovalSubmission.resolve(action: .decline, note: "  \n\t ")
    #expect(declineWhitespace == AgentInboxApprovalSubmission(answer: .decline, label: .declined))

    let declineWithNote = AgentInboxApprovalSubmission.resolve(action: .decline, note: "  Hold off on merging  ")
    #expect(declineWithNote == AgentInboxApprovalSubmission(answer: .decline, label: .declined))
    #expect(declineWithNote.answer.json == .string("decline"))

    let approveEmpty = AgentInboxApprovalSubmission.resolve(action: .primary, note: "")
    #expect(approveEmpty == AgentInboxApprovalSubmission(answer: .approve, label: .approved))
    #expect(approveEmpty.answer.json == .string("approve"))

    let approveWhitespace = AgentInboxApprovalSubmission.resolve(action: .primary, note: " \n ")
    #expect(approveWhitespace == AgentInboxApprovalSubmission(answer: .approve, label: .approved))

    let sendWithNote = AgentInboxApprovalSubmission.resolve(action: .primary, note: "  Hold off on merging  ")
    #expect(
      sendWithNote == AgentInboxApprovalSubmission(answer: .reply(option: nil, text: "Hold off on merging"), label: nil)
    )
    #expect(sendWithNote.answer.json == ["text": "Hold off on merging"])
    #expect(declineWithNote != sendWithNote)
  }

  @Test func approvalConsumesNoteAndDraftReconciliationPreservesUserText() {
    var draft = InboxReplyDraft()
    draft.text = "  Hold off on merging  "
    let decline = AgentInboxApprovalSubmission.resolve(action: .decline, note: draft.text)
    #expect(decline.answer.json == .string("decline"))
    #expect(!decline.consumesNote)
    let original = draft
    draft.didSend(decline.answer, snapshot: original)
    #expect(draft.text == "  Hold off on merging  ")

    let approveEmpty = AgentInboxApprovalSubmission.resolve(action: .primary, note: "   ")
    #expect(!approveEmpty.consumesNote)
    draft.didSend(.reply(option: "a"), snapshot: original)
    #expect(draft == original)

    let send = AgentInboxApprovalSubmission.resolve(action: .primary, note: original.text)
    #expect(send.consumesNote)
    draft.text = "Message 2"
    draft.didSend(send.answer, snapshot: original)
    #expect(draft.text == "Message 2")

    draft = original
    draft.didSend(send.answer, snapshot: original)
    #expect(draft.text == "")
  }

  @Test func suggestionsLeaveTheHandwrittenNoteIntact() {
    var draft = InboxReplyDraft()
    draft.text = "My own note"
    draft.toggleSuggestion("Wait")
    draft.toggleSuggestion("Check again")
    #expect(draft.reply == "Check again")
    draft.toggleSuggestion("Check again")
    #expect(draft.reply == "My own note")

    draft.toggleSuggestion("Wait")
    let snapshot = draft
    draft.didSend(.reply(text: "Wait"), snapshot: snapshot)
    #expect(draft.reply == "My own note")

    draft.toggleSuggestion("My own note")
    let identical = draft
    draft.didSend(.reply(text: "My own note"), snapshot: identical)
    #expect(draft.reply == "My own note")
    #expect(draft.suggestion == nil)
  }

  @Test func openingAMessageRestoresItsSelectedOptionAlongsideItsNote() throws {
    var item = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    var draft = InboxReplyDraft()
    #expect(draft.activeOption(for: item)?.id == "b")
    draft.selectedOptionId = "a"
    draft.text = "Use the outline"
    #expect(draft.activeOption(for: item)?.id == "a")
    #expect(InboxReplyDraft().activeOption(for: item)?.id == "b")

    item.options = item.options?.filter { $0.id != "a" }
    #expect(draft.activeOption(for: item)?.id == "b")
    item.options = nil
    #expect(draft.activeOption(for: item) == nil)
  }

  @Test func aWhitespaceOnlyNoteDoesNotKeepAnEmptyDetailOpen() {
    var draft = InboxReplyDraft()
    draft.text = "  \n\t "
    #expect(!draft.hasNote)
    draft.text = "  Wait for me  "
    #expect(draft.hasNote)
  }

  @Test func aLateConfirmationCannotConsumeTheSameNoteTypedAgain() {
    var draft = InboxReplyDraft()
    draft.text = "Ready"
    let sent = draft
    draft.text = ""
    draft.text = "Ready"
    draft.didSend(.reply(text: "Ready"), snapshot: sent)
    #expect(draft.text == "Ready")
  }

  @Test func offlineReadsOnlyFollowTheExactMessageOnTheSameComputer() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    var state = AgentInboxReducerState()
    for id in ["a", "b", "c", "d"] { state.applyList(hostId: id, items: [original]) }
    let unread = state.unreadItems()
    state.markAllRead()
    for snapshot in unread { state.deferRead(snapshot) }
    #expect(state.unreadOpenCount == 0)
    state.removeHost("d")
    var newer = original
    newer.updatedAt += 1
    state.applyList(hostId: "a", items: [original])
    state.applyList(hostId: "b", items: [newer])
    state.applyEvent(hostId: "c", event: AgentInboxChangedEvent(allRead: true))
    state.applyList(hostId: "d", items: [original])
    let retry = state.takeDeferredReads(hostId: "a")
    #expect(retry == [original])
    #expect(state.items["b/msg-1"]?.item == newer)
    for id in ["a", "b", "c", "d"] {
      let stale = state.takeDeferredReads(hostId: id)
      #expect(stale.isEmpty)
    }
  }

  @Test func failedBatchReadCannotReinsertRemovedMessagesOrUndoNewerEvents() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    var state = AgentInboxReducerState()
    for id in ["removed", "changed", "gone", "unchanged"] {
      state.applyList(hostId: id, items: [original])
    }
    let unread = state.unreadItems()
    state.markAllRead()
    state.removeHost("removed")
    var done = original
    done.status = .done
    done.unread = false
    done.updatedAt += 1
    state.applyEvent(hostId: "changed", event: AgentInboxChangedEvent(item: done))
    state.applyEvent(hostId: "gone", event: AgentInboxChangedEvent(removedId: original.id))
    for snapshot in unread { state.restoreUnread(snapshot) }
    #expect(state.items["removed/msg-1"] == nil)
    #expect(state.items["changed/msg-1"]?.item == done)
    #expect(state.items["gone/msg-1"] == nil)
    #expect(state.items["unchanged/msg-1"]?.item == original)
  }

  @Test func aLocalAllReadEventOnlyConfirmsTheOriginalBatchInEitherOrder() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    let incoming = try sampleInboxItemJSON(id: "new").decode(as: AgentInboxItem.self)
    for eventFirst in [true, false] {
      var state = AgentInboxReducerState()
      for id in ["a", "b", "offline"] { state.applyList(hostId: id, items: [original]) }
      let started = state.beginMarkAllRead(hostId: "a")
      let token = try #require(started)
      #expect(state.items["a/msg-1"]?.item.unread == false)
      state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(item: incoming))
      let duplicate = state.beginMarkAllRead(hostId: "a")
      #expect(duplicate == nil)
      if !eventFirst { state.finishMarkAllRead(hostId: "a", token: token, count: 1, marked: true) }
      state.markAllReadAnswered(hostId: "a", mark: UUID())
      let external = state.applyEvent(hostId: "b", event: AgentInboxChangedEvent(allRead: true))
      let local = state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(allRead: true))
      #expect(external && !local)
      if eventFirst { state.finishMarkAllRead(hostId: "a", token: token, count: nil) }
      else { state.markAllReadAnswered(hostId: "a", mark: token) }
      #expect(state.items["a/msg-1"]?.item.unread == false)
      #expect(state.items["a/new"]?.item == incoming)
      #expect(state.items["b/msg-1"]?.item.unread == false)
      #expect(state.items["offline/msg-1"]?.item == original)
      // A later read on another device still applies to this computer.
      state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(allRead: true))
      #expect(state.items["a/new"]?.item.unread == false)
    }
  }

  @Test func anAbsentLocalEventCannotConsumeAnExternalReadAfterTheAnswer() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    let incoming = try sampleInboxItemJSON(id: "new").decode(as: AgentInboxItem.self)
    for markFirst in [true, false] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "a", items: [original])
      let started = state.beginMarkAllRead(hostId: "a")
      let token = try #require(started)
      if markFirst { state.markAllReadAnswered(hostId: "a", mark: token) }
      state.finishMarkAllRead(hostId: "a", token: token, count: 1, marked: true)
      if !markFirst { state.markAllReadAnswered(hostId: "a", mark: token) }
      state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(item: incoming))
      let external = state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(allRead: true))
      #expect(external)
      #expect(state.unreadItems(hostId: "a").isEmpty)
    }
  }

  @Test func markAllReadFailureRestoresOnlyItsOwnUnconfirmedReads() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    let other = try sampleInboxItemJSON(id: "other").decode(as: AgentInboxItem.self)
    let removed = try sampleInboxItemJSON(id: "gone").decode(as: AgentInboxItem.self)
    var state = AgentInboxReducerState()
    for id in ["a", "b"] { state.applyList(hostId: id, items: [original, other, removed]) }
    let first = state.beginMarkAllRead(hostId: "a")
    let second = state.beginMarkAllRead(hostId: "b")
    let a = try #require(first)
    let b = try #require(second)
    state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(removedId: removed.id))
    state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(removedId: other.id))
    state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(item: other))
    let current = ScopedAgentInboxItem(hostId: "a", item: other)
    state.markRead(current)
    let newer = state.pendingReadToken(for: current)
    state.finishMarkAllRead(hostId: "b", token: b, count: 0)
    state.finishMarkAllRead(hostId: "a", token: a, count: nil)
    #expect(state.items["a/msg-1"]?.item == original)
    #expect(state.items["a/gone"] == nil)
    #expect(state.items["a/other"]?.item.unread == false)
    #expect(state.pendingReadToken(for: current) == newer)
    #expect(state.unreadItems(hostId: "b").isEmpty)
    state.applyEvent(hostId: "b", event: AgentInboxChangedEvent(item: original))
    state.applyEvent(hostId: "b", event: AgentInboxChangedEvent(allRead: true))
    #expect(state.unreadItems(hostId: "b").isEmpty)
  }

  @Test func anEarlierSingleReadCanOnlyRollBackIfTheWholeInboxReadAlsoFails() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    let second = try sampleInboxItemJSON(id: "other").decode(as: AgentInboxItem.self)
    let first = ScopedAgentInboxItem(hostId: "a", item: original)
    for singleFirst in [true, false] {
      for success in [true, false] {
        var state = AgentInboxReducerState()
        state.applyList(hostId: "a", items: [original, second])
        state.markRead(first)
        let started = state.beginMarkAllRead(hostId: "a")
        let token = try #require(started)
        if singleFirst {
          state.restoreUnread(first)
          #expect(state.items[first.id]?.item.unread == false)
        }
        state.finishMarkAllRead(hostId: "a", token: token, count: success ? 2 : nil)
        if !singleFirst {
          #expect(state.items[first.id]?.item.unread == false)
          state.restoreUnread(first)
        }
        #expect(state.pendingReadToken(for: first) == nil)
        #expect(state.items[first.id]?.item.unread == !success)
        #expect(state.items["a/other"]?.item.unread == !success)
      }
    }
  }

  @Test func localAndRemoteAllReadOnlyClearNotificationsOfTheReadMessages() throws {
    let first = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    var second = try sampleInboxItemJSON(id: "second").decode(as: AgentInboxItem.self)
    second.sessionId = "s-2"
    var old = try sampleInboxItemJSON(id: "old", unread: false).decode(as: AgentInboxItem.self)
    old.sessionId = "s-3"
    var elsewhere = old
    elsewhere.unread = true
    let cutoff = Date(timeIntervalSince1970: 100)
    for local in [true, false] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "a", items: [first, second, old])
      state.applyList(hostId: "b", items: [elsewhere])
      state.markRead(ScopedAgentInboxItem(hostId: "a", item: first))
      let batch = state.notificationsForMarkAllRead(hostId: "a", through: cutoff)
      let token = local ? state.beginMarkAllRead(hostId: "a") : nil
      let external = state.applyEvent(hostId: "a", event: AgentInboxChangedEvent(allRead: true))
      #expect(external == !local)
      if let token { state.finishMarkAllRead(hostId: "a", token: token, count: 2) }

      func clears(_ notice: PushNotice, at date: Date? = nil) -> Bool {
        batch.includes(notice, signingId: "signer-a", deliveredAt: date ?? cutoff)
      }
      var notice = PushNotice(
        host: "signer-a", hostName: "Studio", tag: "one", kind: .turnEnded, sessionId: first.sessionId,
        inboxItemId: first.id)
      #expect(clears(notice))
      #expect(!clears(notice, at: cutoff.addingTimeInterval(1)))
      notice.host = "signer-b"
      #expect(!clears(notice))
      notice.host = "signer-a"
      notice.inboxItemId = second.id
      #expect(!clears(notice))
      notice.sessionId = second.sessionId
      #expect(clears(notice))
      notice.inboxItemId = nil
      #expect(!clears(notice))
      notice.typed = "Unsent reply"
      #expect(!clears(notice))
      notice.typed = nil
      notice.kind = .permission
      #expect(!clears(notice))
      notice.kind = .error
      notice.sessionId = old.sessionId
      #expect(!clears(notice))
      notice.kind = .routineEnded
      notice.sessionId = "unrelated"
      #expect(!clears(notice))
    }
  }

  @Test func reconnectOrRePairingInvalidatesAnOutstandingAllRead() throws {
    let original = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    for removing in [true, false] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "a", items: [original])
      let started = state.beginMarkAllRead(hostId: "a")
      let old = try #require(started)
      if removing {
        state.removeHost("a")
        state.applyList(hostId: "a", items: [original])
      } else {
        state.cancelMarkAllRead(hostId: "a")
      }
      let next = state.beginMarkAllRead(hostId: "a")
      let current = try #require(next)
      state.finishMarkAllRead(hostId: "a", token: old, count: nil)
      #expect(state.items["a/msg-1"]?.item.unread == false)
      state.finishMarkAllRead(hostId: "a", token: current, count: nil)
      #expect(state.items["a/msg-1"]?.item == original)
    }
  }

  @Test func repeatedListsDoNotCancelOrDuplicateAReadInFlight() throws {
    var pushed = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    pushed.sender = pushed.resolvedSender
    let snapshot = ScopedAgentInboxItem(hostId: "h", item: pushed)
    var state = AgentInboxReducerState()
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(item: pushed))
    state.markAllRead()
    state.deferRead(snapshot)
    var listed = pushed
    listed.sender = nil
    state.applyList(hostId: "h", items: [listed])
    let first = state.takeDeferredReads(hostId: "h")
    #expect(first == [pushed])
    state.applyList(hostId: "h", items: [listed])
    let second = state.takeDeferredReads(hostId: "h")
    #expect(second.isEmpty)
    #expect(state.unreadOpenCount == 0)
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(allRead: true))
    state.restoreUnread(snapshot)
    #expect(state.unreadOpenCount == 0)
    var confirmed = pushed
    confirmed.unread = false
    confirmed.updatedAt += 1
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(item: confirmed))
    state.applyList(hostId: "h", items: [listed])
    #expect(state.items[snapshot.id]?.item == confirmed)
    listed.updatedAt += 2
    state.applyList(hostId: "h", items: [listed])
    #expect(state.unreadOpenCount == 1)
  }

  @Test func aSlowRefreshCannotUndoAReadConfirmedWhileTheListWasInFlight() throws {
    let item = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    let snapshot = ScopedAgentInboxItem(hostId: "h", item: item)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "h", items: [item])
    state.markRead(snapshot)
    state.deferRead(snapshot)
    let start = state
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(allRead: true))
    state.applyRefresh(hostId: "h", response: AgentInboxListResponse(items: [item]), since: start)
    state.restoreUnread(snapshot)
    #expect(state.items[snapshot.id]?.item.unread == false)
    let retries = state.takeDeferredReads(hostId: "h")
    #expect(retries.isEmpty)
  }

  @Test func aReadDuringRefreshWaitsForTheComputerToConfirmTheExactMessage() throws {
    var item = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    item.sender = item.resolvedSender
    let snapshot = ScopedAgentInboxItem(hostId: "h", item: item)
    var state = AgentInboxReducerState()
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(item: item))
    let start = state
    state.markRead(snapshot)
    state.deferRead(snapshot)
    state.applyRefresh(hostId: "h", response: AgentInboxListResponse(items: []), since: start)
    #expect(state.items[snapshot.id]?.item.unread == false)
    let unconfirmed = state.takeDeferredReads(hostId: "h")
    #expect(unconfirmed.isEmpty)

    let reservation = state.beginReply(hostId: "h", item: item)
    let token = try #require(reservation)
    var listed = item
    listed.sender = nil
    let legacy = AgentInboxListResponse(items: [listed])
    let reconnect = state
    state.applyRefresh(hostId: "h", response: legacy, since: reconnect)
    let confirmed = state.takeDeferredReads(hostId: "h")
    #expect(confirmed == [item])
    #expect(state.isCurrentReply(hostId: "h", itemId: item.id, token: token))

    var receipt = listed
    receipt.unread = false
    receipt.updatedAt += 1
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(item: receipt))
    #expect(state.isCurrentReply(hostId: "h", itemId: item.id, token: token))
    var other = receipt
    other.sender = AgentInboxSender(kind: .task, id: "another-task")
    #expect(other.answerTarget != item.answerTarget)

    let again = state
    state.applyEvent(hostId: "h", event: AgentInboxChangedEvent(removedId: item.id))
    state.applyRefresh(hostId: "h", response: legacy, since: again)
    state.restoreUnread(snapshot)
    #expect(state.items[snapshot.id] == nil)
    #expect(!state.isCurrentReply(hostId: "h", itemId: item.id, token: token))
  }

  @Test func aLegacyReadDoesNotFollowAReplacementSender() throws {
    let listed = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    let snapshot = ScopedAgentInboxItem(hostId: "h", item: listed)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "h", items: [listed])
    state.markRead(snapshot)
    state.deferRead(snapshot)
    var replacement = listed
    replacement.sender = AgentInboxSender(kind: .task, id: "another-task")
    state.applyList(hostId: "h", items: [replacement])
    let retries = state.takeDeferredReads(hostId: "h")
    #expect(retries.isEmpty)
    #expect(state.items[snapshot.id]?.item == replacement)
  }

  @Test func aLateAnswerCannotCloseAReopenedMessageOrRestoreARemovedOne() throws {
    var state = AgentInboxReducerState()
    let open = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    state.applyList(hostId: "host", items: [open])
    let started = state.beginReply(hostId: "host", item: open)
    let token = try #require(started)
    var confirmed = open
    confirmed.status = .done
    confirmed.done = AgentInboxDone(answer: .decline, at: 101)
    confirmed.updatedAt = 102
    let accepted = state.settleAnswer(
      hostId: "host", token: token, submitted: open, answer: .decline, result: confirmed)
    #expect(accepted)
    let eventAlreadyArrived = state.settleAnswer(
      hostId: "host", token: token, submitted: open, answer: .decline, result: confirmed)
    #expect(eventAlreadyArrived)
    state.applyEvent(hostId: "host", event: AgentInboxChangedEvent(item: open))
    let afterReopen = state.settleAnswer(
      hostId: "host", token: token, submitted: open, answer: .decline, result: confirmed)
    #expect(!afterReopen)
    #expect(state.items["host/msg-1"]?.item.status == .open)
    state.removeHost("host")
    let afterRemoval = state.settleAnswer(
      hostId: "host", token: token, submitted: open, answer: .decline, result: confirmed)
    #expect(!afterRemoval)
    #expect(state.items.isEmpty)
  }

  @Test func repliesRequireTheDisplayedContentAndAllowReadReceipts() throws {
    var state = AgentInboxReducerState()
    let shown = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    var changed = shown
    changed.context = "A different question"
    state.applyList(hostId: "host", items: [changed])
    let stale = state.beginReply(hostId: "host", item: shown)
    #expect(stale == nil)
    changed = shown
    changed.options?[0].title = "A different action"
    state.applyEvent(hostId: "host", event: AgentInboxChangedEvent(item: changed))
    let unseenOption = state.beginReply(hostId: "host", item: shown)
    #expect(unseenOption == nil)
    changed = shown
    changed.status = .done
    changed.done = AgentInboxDone(answer: .approve, at: 101)
    state.applyEvent(hostId: "host", event: AgentInboxChangedEvent(item: changed))
    let answeredElsewhere = state.beginReply(hostId: "host", item: shown)
    #expect(answeredElsewhere == nil)
    changed = shown
    changed.autoArchiveSummary = true
    state.applyList(hostId: "host", items: [changed])
    let archived = state.beginReply(hostId: "host", item: changed)
    #expect(archived == nil)

    var read = shown
    read.unread = false
    read.updatedAt += 1
    state.applyEvent(hostId: "host", event: AgentInboxChangedEvent(item: read))
    let started = state.beginReply(hostId: "host", item: shown)
    let token = try #require(started)
    var done = read
    done.status = .done
    done.done = AgentInboxDone(answer: .approve, at: 102)
    state.applyEvent(hostId: "host", event: AgentInboxChangedEvent(item: done))
    let followUpWhileWaiting = state.beginReply(hostId: "host", item: done)
    #expect(followUpWhileWaiting == nil)
    let receipt = state.settleAnswer(hostId: "host", token: token, submitted: shown, answer: .approve, result: done)
    #expect(receipt)
    state.finishReply(hostId: "host", itemId: shown.id, token: token)
    #expect(!state.isSending(hostId: "host", itemId: shown.id))
  }

  @Test func aPendingReplyIsSharedAcrossWindowsButNeverAcrossComputersOrPairings() throws {
    var state = AgentInboxReducerState()
    let shown = try sampleInboxItemJSON().decode(as: AgentInboxItem.self)
    for host in ["mac", "pc"] { state.applyList(hostId: host, items: [shown]) }
    let first = state.beginReply(hostId: "mac", item: shown)
    let token = try #require(first)
    let second = state.beginReply(hostId: "mac", item: shown)
    #expect(second == nil)
    let other = state.beginReply(hostId: "pc", item: shown)
    #expect(other != nil)
    state.removeHost("mac")
    state.applyList(hostId: "mac", items: [shown])
    let afterPairing = state.beginReply(hostId: "mac", item: shown)
    let newToken = try #require(afterPairing)
    state.finishReply(hostId: "mac", itemId: shown.id, token: token)
    #expect(state.isCurrentReply(hostId: "mac", itemId: shown.id, token: newToken))
    state.applyList(hostId: "mac", items: [])
    state.applyList(hostId: "mac", items: [shown])
    #expect(!state.isCurrentReply(hostId: "mac", itemId: shown.id, token: newToken))
    #expect(state.isSending(hostId: "pc", itemId: shown.id))
  }

  @Test func approvalRPCSubmitsExactWirePayloadForDeclineWithNoteVsApproveAndSend() async throws {
    let declinedDone = sampleInboxItemJSON(
      id: "apr-1",
      kind: "report",
      renderKind: "approval",
      status: "done",
      unread: false,
      done: ["answer": "decline", "at": 300_000, "label": "Declined", "outcome": "Declined"]
    )
    let recorder = CallRecorder([
      "agentInbox.answer": ["item": declinedDone]
    ])
    let client = HostClient(channel: recorder)

    let declineWithNote = AgentInboxApprovalSubmission.resolve(action: .decline, note: "Do not ship yet")
    let declinedItem = try await client.agentInboxAnswer(
      id: "apr-1",
      answer: declineWithNote.answer,
      label: declineWithNote.label?.rawValue
    )
    #expect(declinedItem.done?.answer == .decline)
    #expect(declinedItem.done?.label == "Declined")
    #expect(recorder.requests[0].method == "agentInbox.answer")
    #expect(recorder.requests[0].params["id"]?.stringValue == "apr-1")
    #expect(recorder.requests[0].params["answer"] == .string("decline"))
    #expect(recorder.requests[0].params["label"]?.stringValue == "Declined")

    let approveEmpty = AgentInboxApprovalSubmission.resolve(action: .primary, note: "")
    _ = try await client.agentInboxAnswer(
      id: "apr-1",
      answer: approveEmpty.answer,
      label: approveEmpty.label?.rawValue
    )
    #expect(recorder.requests[1].params["answer"] == .string("approve"))
    #expect(recorder.requests[1].params["label"]?.stringValue == "Approved")

    let sendNote = AgentInboxApprovalSubmission.resolve(action: .primary, note: "  Wait for QA  ")
    _ = try await client.agentInboxAnswer(
      id: "apr-1",
      answer: sendNote.answer,
      label: sendNote.label?.rawValue
    )
    #expect(recorder.requests[2].params["answer"] == ["text": "Wait for QA"])
    #expect(recorder.requests[2].params["label"] == nil)
  }
}

@Suite struct InboxBadgeGroupingAndSortingTests {
  @Test func overviewBadgeCountsOnlyBlockingItemsWithNoReadyFallback() {
    #expect(OverviewBadgeState.resolve(waitingCount: 3) == .waiting(3))
    #expect(OverviewBadgeState.resolve(waitingCount: 0) == .hidden)
    // Legacy overload with readyCount > 0 still stays hidden when waitingCount == 0.
    #expect(OverviewBadgeState.resolve(waitingCount: 0, readyCount: 5) == .hidden)
    #expect(OverviewBadgeState.resolve(waitingCount: 2, readyCount: 5) == .waiting(2))
    #expect(OverviewBadgeState.formattedCount(99) == "99")
    #expect(OverviewBadgeState.formattedCount(100) == "99+")
    #expect(OverviewBadgeState.hidden.displayText == nil)
    #expect(OverviewBadgeState.hidden.count == 0)
  }

  @Test func inboxRequestRowsIncludeVisualDecisionsAsNonBatchable() throws {
    let decisionEntry = ThreadEntry(json: [
      "kind": "decision",
      "id": "dec-1",
      "at": 120_000,
      "title": "Pick header layout",
      "status": "waiting",
      "options": [["id": "a", "label": "A", "summary": "Compact"]],
    ])
    let safePerm = ThreadEntry(json: [
      "kind": "tool",
      "id": "perm-safe",
      "title": "Run tests",
      "toolKind": "execute",
      "status": "pending",
      "content": [],
      "locations": [],
      "permissionResult": nil,
      "rawInput": "swift test",
      "permission": [
        "requestId": "req-1",
        "risk": "safe",
        "options": [["id": "once", "name": "Allow once", "kind": "allow_once"]],
      ],
    ])
    let destructivePerm = ThreadEntry(json: [
      "kind": "tool",
      "id": "perm-dest",
      "title": "Remove worktree",
      "toolKind": "execute",
      "status": "pending",
      "content": [],
      "locations": [],
      "permissionResult": nil,
      "rawInput": "git worktree remove --force ../old",
      "permission": [
        "requestId": "req-2",
        "risk": "destructive",
        "options": [["id": "once", "name": "Allow once", "kind": "allow_once"]],
      ],
    ])

    let rows = InboxRequestRow.rows(
      entries: [decisionEntry, safePerm, destructivePerm],
      askedAt: ["perm-safe": 110_000, "perm-dest": 130_000],
      suggestions: nil,
      fallbackAskedAt: 100_000
    )
    #expect(rows.count == 3)
    #expect(rows[0].entryId == "dec-1")
    #expect(rows[0].kind == .decision)
    #expect(rows[0].isBatchEligible == false)
    #expect(rows[0].decisionTitle == "Pick header layout")
    #expect(rows[1].isBatchEligible == true)
    #expect(rows[2].kind == .permission(.destructive))
    #expect(rows[2].kind.tone == .danger)
    #expect(rows[2].isBatchEligible == false)
  }

  @Test func multiHostReducerAppliesListsEventsMarkAllReadAndDeferredOrdering() throws {
    var state = AgentInboxReducerState()
    let m1: AgentInboxItem = try sampleInboxItemJSON(id: "m1", unread: true, createdAt: 100, updatedAt: 100).decode()
    let m2: AgentInboxItem = try sampleInboxItemJSON(
      id: "m2", unread: true, createdAt: 300, updatedAt: 300, laterAt: 900
    ).decode()
    let m3: AgentInboxItem = try sampleInboxItemJSON(id: "m3", unread: false, createdAt: 200, updatedAt: 200).decode()
    let m4: AgentInboxItem = try sampleInboxItemJSON(
      id: "m4", status: "done", unread: false, createdAt: 50, updatedAt: 400,
      done: ["answer": "archive", "at": 400]
    ).decode()

    state.applyList(hostId: "h1", items: [m1, m2, m4])
    state.applyList(hostId: "h2", items: [m3])

    #expect(state.unreadOpenCount == 2)

    // At nowMs=500: m2 is deferred (laterAt=900 > 500), so non-deferred m3 (200), m1 (100) come before m2.
    let openAt500 = state.openItems(nowMs: 500)
    #expect(openAt500.map(\.item.id) == ["m3", "m1", "m2"])

    // Once snooze expires (nowMs=1000), m2 sorts back to top by createdAt (300).
    let openAt1000 = state.openItems(nowMs: 1_000)
    #expect(openAt1000.map(\.item.id) == ["m2", "m3", "m1"])

    // Live allRead event clears unread only on h1.
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(allRead: true))
    #expect(state.unreadOpenCount == 0)

    // Live removedId event deletes item.
    state.applyEvent(hostId: "h2", event: AgentInboxChangedEvent(removedId: "m3"))
    #expect(state.openItems(nowMs: 500).map(\.item.id) == ["m1", "m2"])

    // removeHost clears all h1 items.
    state.removeHost("h1")
    #expect(state.items.isEmpty)
  }

  @Test func ordersBlockingItemsWithDeferredAtEndAndSortsRunningNow() {
    struct Stub { let id: String; let askedAt: Double }
    let items = [
      Stub(id: "old", askedAt: 100),
      Stub(id: "newest", askedAt: 300),
      Stub(id: "mid", askedAt: 200),
    ]
    let ordered = InboxOrdering.orderBlocking(
      items,
      id: \.id,
      askedAt: \.askedAt,
      deferredAt: ["newest": 500, "old": 400]
    )
    // Non-deferred first ("mid"), then deferred by earliest deferral ("old" at 400, "newest" at 500).
    #expect(ordered.map(\.id) == ["mid", "old", "newest"])

    struct RunStub { let id: String; let group: InboxOrdering.RunningNowGroup; let updatedAt: Double }
    let runs = [
      RunStub(id: "r1", group: .running, updatedAt: 500),
      RunStub(id: "w1", group: .needsYou, updatedAt: 100),
      RunStub(id: "r2", group: .running, updatedAt: 800),
      RunStub(id: "w2", group: .needsYou, updatedAt: 300),
    ]
    let sortedRuns = InboxOrdering.sortRunningNow(runs, group: \.group, updatedAt: \.updatedAt, id: \.id)
    #expect(sortedRuns.map(\.id) == ["w2", "w1", "r2", "r1"])
  }

  @Test func bucketsDoneItemsByCalendarDay() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))

    let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 15, minute: 0)))
    let todayMorning = try #require(
      calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 8, minute: 42)))
    let todayEarlier = try #require(
      calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 7, minute: 55)))
    let yesterdayEvening = try #require(
      calendar.date(from: DateComponents(year: 2026, month: 12, day: 11, hour: 18, minute: 20)))
    let threeDaysAgo = try #require(
      calendar.date(from: DateComponents(year: 2026, month: 12, day: 9, hour: 11, minute: 0)))

    struct DoneStub { let id: String; let at: Double }
    let list = [
      DoneStub(id: "older", at: threeDaysAgo.timeIntervalSince1970 * 1000),
      DoneStub(id: "t2", at: todayEarlier.timeIntervalSince1970 * 1000),
      DoneStub(id: "y1", at: yesterdayEvening.timeIntervalSince1970 * 1000),
      DoneStub(id: "t1", at: todayMorning.timeIntervalSince1970 * 1000),
    ]

    let sections = InboxOrdering.groupDoneByDay(list, doneAt: \.at, id: \.id, now: now, calendar: calendar)
    #expect(sections.count == 3)
    #expect(sections[0].bucket == .today)
    #expect(sections[0].items.map(\.id) == ["t1", "t2"])
    #expect(sections[1].bucket == .yesterday)
    #expect(sections[1].items.map(\.id) == ["y1"])
    #expect(sections[2].bucket == .day(calendar.startOfDay(for: threeDaysAgo)))
    #expect(sections[2].items.map(\.id) == ["older"])
  }
}

@Suite struct InboxSenderGroupingTabDotAndFallbackTests {
  private func makeItem(
    id: String,
    sessionId: String = "s-1",
    taskId: String? = nil,
    routineId: String? = nil,
    botId: String? = nil,
    sender: AgentInboxSender? = nil,
    kind: AgentInboxKind = .report,
    status: AgentInboxStatus = .open,
    unread: Bool = true,
    laterAt: Double? = nil,
    createdAt: Double = 1_000,
    updatedAt: Double? = nil,
    done: AgentInboxDone? = nil,
    finished: AgentInboxFinished? = nil
  ) -> AgentInboxItem {
    AgentInboxItem(
      id: id,
      sessionId: sessionId,
      taskId: taskId,
      routineId: routineId,
      botId: botId,
      sender: sender,
      kind: kind,
      renderKind: .question,
      title: "Title \(id)",
      taskTitle: "Sender \(id)",
      createdAt: createdAt,
      updatedAt: updatedAt ?? createdAt,
      unread: unread,
      laterAt: laterAt,
      status: status,
      done: done,
      finished: finished
    )
  }

  @Test func passesFinishedTrueAndCallsSenderMuteRemoveRestoreRPCs() async throws {
    let sender = AgentInboxSender(kind: .routine, id: "r-nightly")
    let itemJSON: JSONValue = [
      "id": "m-fin",
      "sessionId": "s-run-1",
      "routineId": "r-nightly",
      "sender": ["kind": "routine", "id": "r-nightly"],
      "kind": "report",
      "renderKind": "question",
      "title": "All checks passed",
      "taskTitle": "Nightly sweep",
      "createdAt": 100_000,
      "updatedAt": 100_000,
      "unread": true,
      "status": "open",
      "finished": [
        "steps": 41,
        "durationMs": 2_280_000,
        "pullRequests": [
          ["url": "https://github.com/example/repo/pull/208", "repo": "example/repo", "number": 208]
        ],
      ],
    ]

    let recorder = CallRecorder([
      "agentInbox.list": ["items": [itemJSON], "muted": [["kind": "routine", "id": "r-muted"]]],
      "agentInbox.mute": ["muted": [["kind": "routine", "id": "r-muted"], ["kind": "routine", "id": "r-nightly"]]],
      "agentInbox.removeSender": ["removedIds": ["m-fin"], "undoUntil": 200_000],
      "agentInbox.restoreSender": ["items": [itemJSON]],
    ])
    let client = HostClient(channel: recorder)

    let response = try await client.agentInboxListResponse(status: .all, finished: true)
    #expect(recorder.requests[0].method == "agentInbox.list")
    #expect(recorder.requests[0].params["finished"]?.boolValue == true)
    #expect(response.items.count == 1)
    #expect(response.items[0].sender == sender)
    #expect(response.items[0].finished?.steps == 41)
    #expect(response.items[0].finished?.durationMs == 2_280_000)
    #expect(response.items[0].finished?.pullRequests?.first?.number == 208)
    #expect(response.muted == [AgentInboxSender(kind: .routine, id: "r-muted")])

    let muted = try await client.agentInboxMute(sender: sender, muted: true)
    #expect(recorder.requests[1].method == "agentInbox.mute")
    #expect(recorder.requests[1].params["sender"]?["kind"]?.stringValue == "routine")
    #expect(recorder.requests[1].params["sender"]?["id"]?.stringValue == "r-nightly")
    #expect(recorder.requests[1].params["muted"]?.boolValue == true)
    #expect(muted.count == 2)

    let removed = try await client.agentInboxRemoveSender(sender)
    #expect(recorder.requests[2].method == "agentInbox.removeSender")
    #expect(removed.removedIds == ["m-fin"])
    #expect(removed.undoUntil == 200_000)

    let restored = try await client.agentInboxRestoreSender(sender)
    #expect(recorder.requests[3].method == "agentInbox.restoreSender")
    #expect(restored.map(\.id) == ["m-fin"])
  }

  @Test func decodesMutedInAgentInboxChangedEvent() throws {
    let event = try HostEvent(json: [
      "type": "agentInbox.changed",
      "muted": [["kind": "session", "id": "s-quiet"]],
    ])
    guard case .agentInboxChanged(let payload) = event else {
      Issue.record("Expected .agentInboxChanged")
      return
    }
    #expect(payload.muted == [AgentInboxSender(kind: .session, id: "s-quiet")])
  }

  @Test func groupsBySenderAcrossComputersNewestFirstWithEarlierHistory() {
    var state = AgentInboxReducerState()
    let routineSender = AgentInboxSender(kind: .routine, id: "r-1")
    let sessionSender = AgentInboxSender(kind: .session, id: "s-2")
    let botSender = AgentInboxSender(kind: .bot, id: "b-1")
    let taskSender = AgentInboxSender(kind: .task, id: "t-1")

    state.applyList(
      hostId: "h1",
      items: [
        makeItem(id: "r-old", sessionId: "run-1", sender: routineSender, status: .done, unread: false, createdAt: 100),
        makeItem(id: "r-new", sessionId: "run-2", sender: routineSender, kind: .failed, unread: true, createdAt: 500),
        makeItem(id: "s-msg", sessionId: "s-2", sender: sessionSender, unread: false, createdAt: 300),
        makeItem(id: "b-msg", sessionId: "b-chat", sender: botSender, unread: true, createdAt: 600),
      ],
      muted: []
    )
    state.applyList(
      hostId: "h2",
      items: [
        makeItem(id: "t-msg", sessionId: "t-s1", sender: taskSender, kind: .handOff, unread: true, createdAt: 400)
      ],
      muted: []
    )

    let threads = state.senderThreads()
    #expect(threads.count == 4)
    #expect(threads.map(\.latest.id) == ["b-msg", "r-new", "t-msg", "s-msg"])
    #expect(threads[1].earlier.map(\.id) == ["r-old"])
    #expect(threads[1].isUnreadFailure == true)
    #expect(threads[2].hasWaitingHandOff == true)
    #expect(threads[2].hasUnread == false)
    #expect(threads.allSatisfy { $0.supportsSenderActions })
  }

  @Test func deniedBotCardWithNoteReopensInInbox() throws {
    let bot = AgentInboxSender(kind: .bot, id: "b")
    let item = makeItem(id: "ask", sender: bot, kind: .handOff, status: .done, unread: false)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [item], muted: [])
    let row = try #require(state.senderThread(hostId: "mac", sender: bot))
    var note = InboxReplyDraft()
    note.text = "Keep this"
    let drafts: [InboxDetailRoute: InboxReplyDraft] = [.message(hostId: "mac", itemId: item.id): note]
    let route = try #require(row.inboxRoute(drafts: drafts))
    let detail = try #require(state.detail(for: route))
    #expect(drafts[detail.draftKey]?.unsentText == note.text)
    #expect(row.inboxRoute() == nil)
  }

  @Test func botQuestionsStayInInboxAcrossNewerReportsCompletionDeferralAndMute() throws {
    let botSender = AgentInboxSender(kind: .bot, id: "b-1")
    let handOff = makeItem(
      id: "b-handoff", sessionId: "b-s1", botId: "b-1", sender: botSender, kind: .handOff, status: .open,
      unread: false, createdAt: 100)
    let report = makeItem(
      id: "b-report", sessionId: "b-s2", botId: "b-1", sender: botSender, kind: .report, status: .open,
      unread: true, createdAt: 200)

    // 1. Bot sends a hand-off then a newer report: waitingMessage points at the hand-off, not the Bot page.
    var state = AgentInboxReducerState()
    state.applyList(hostId: "h1", items: [handOff, report], muted: [])
    let activeThread = try #require(state.senderThread(hostId: "h1", sender: botSender))
    #expect(activeThread.latest.id == "b-report")
    #expect(activeThread.waitingMessage(nowMs: 300)?.id == "b-handoff")
    #expect(activeThread.hasWaitingHandOff == true)
    #expect(activeThread.opensBotPage == false)

    // 2. Completing the hand-off lets tapping the Bot open the Bot page again.
    let doneHandOff = makeItem(
      id: "b-handoff", sessionId: "b-s1", botId: "b-1", sender: botSender, kind: .handOff, status: .done,
      unread: false, createdAt: 100)
    state.applyList(hostId: "h1", items: [doneHandOff, report], muted: [])
    let doneThread = try #require(state.senderThread(hostId: "h1", sender: botSender))
    #expect(doneThread.waitingMessage(nowMs: 300) == nil)
    #expect(doneThread.hasWaitingHandOff == false)
    #expect(doneThread.opensBotPage == true)
    #expect(doneThread.inboxRoute() == nil)

    // 3. The deferred hand-off returns to Overview and Inbox at the same time.
    let nowMs = Date.now.timeIntervalSince1970 * 1000
    let deferredFuture = makeItem(
      id: "b-handoff", sessionId: "b-s1", botId: "b-1", sender: botSender, kind: .handOff, status: .open,
      unread: false, laterAt: nowMs + 3_600_000, createdAt: 100)
    state.applyList(hostId: "h1", items: [deferredFuture], muted: [])
    let deferredThread = try #require(state.senderThread(hostId: "h1", sender: botSender))
    #expect(deferredThread.hasWaitingHandOff == false)
    #expect(deferredThread.opensBotPage == false)
    #expect(state.tabDot == .none)
    #expect(OverviewWaitingDeduplicator.waitingThread(deferredThread) { _ in false } == nil)

    let deferredBoundary = makeItem(
      id: "b-handoff", sessionId: "b-s1", botId: "b-1", sender: botSender, kind: .handOff, status: .open,
      unread: false, laterAt: 100, createdAt: 50)
    state.applyList(hostId: "h1", items: [deferredBoundary], muted: [])
    let boundaryThread = try #require(state.senderThread(hostId: "h1", sender: botSender))
    #expect(boundaryThread.waitingMessage(nowMs: 90) == nil)
    #expect(boundaryThread.waitingMessage(nowMs: 100)?.id == "b-handoff")
    #expect(state.tabDot(nowMs: 90) == .none)
    #expect(state.tabDot(nowMs: 100) == .waiting)
    #expect(OverviewWaitingDeduplicator.waitingThread(boundaryThread, nowMs: 90) { _ in false } == nil)
    #expect(
      OverviewWaitingDeduplicator.waitingThread(boundaryThread, nowMs: 100) { _ in false }?.latest == deferredBoundary)

    let deferredExpired = makeItem(
      id: "b-handoff", sessionId: "b-s1", botId: "b-1", sender: botSender, kind: .handOff, status: .open,
      unread: false, laterAt: nowMs - 1_000, createdAt: 100)
    state.applyList(hostId: "h1", items: [deferredExpired], muted: [])
    let expiredThread = try #require(state.senderThread(hostId: "h1", sender: botSender))
    #expect(expiredThread.hasWaitingHandOff == true)
    #expect(expiredThread.opensBotPage == false)

    state.applyList(hostId: "h1", items: [deferredBoundary, report], muted: [])
    let withReport = try #require(state.senderThread(hostId: "h1", sender: botSender))
    let snoozed = try #require(withReport.inboxRoute(nowMs: 90))
    #expect(state.detail(for: snoozed)?.thread.latest == report)
    #expect(state.detail(for: snoozed)?.otherMessages == [deferredBoundary])
    let due = try #require(withReport.inboxRoute(nowMs: 100))
    #expect(state.detail(for: due)?.thread.latest == deferredBoundary)

    // 4. Muting the Bot clears "Needs you" but keeps the open hand-off reachable instead of jumping to Bot chat.
    state.applyList(hostId: "h1", items: [handOff, report], muted: [botSender])
    let mutedThread = try #require(state.senderThread(hostId: "h1", sender: botSender))
    #expect(mutedThread.hasWaitingHandOff == false)
    #expect(mutedThread.waitingMessage(nowMs: 300) == nil)
    #expect(mutedThread.opensBotPage == false)
  }

  @Test @MainActor func idleLaterSamplesOncePerConnection() {
    let clock = HostClock()
    var inbox = AgentInboxReducerState()
    inbox.applyList(hostId: "other", items: [makeItem(id: "x", laterAt: 40)], muted: [])
    #expect(clock.laterSession(in: inbox, hostId: "mac", connection: 1) == nil)
    let item = makeItem(id: "later", sessionId: "idle", laterAt: 75)
    inbox.applyList(hostId: "mac", items: [makeItem(id: "plain"), item], muted: [])
    #expect(clock.laterSession(in: inbox, hostId: "mac", connection: 1) == "idle")
    #expect(clock.laterSession(in: inbox, hostId: "mac", connection: 1) == nil)
    #expect(clock.laterSession(in: inbox, hostId: "mac", connection: 2) == "idle")
    clock.read(hostNow: 1000, at: Date(timeIntervalSince1970: 1))
    #expect(clock.laterSession(in: inbox, hostId: "mac", connection: 3) == nil)
  }

  @Test @MainActor func laterUsesEachHostClockForWakeBadgeAndRoute() throws {
    let local = 100_000.0
    let now = Date(timeIntervalSince1970: local / 1000)
    for skew in [-30_000.0, 30_000.0] {
      let host = HostClock()
      host.read(hostNow: local + skew, at: now)
      let bot = AgentInboxSender(kind: .bot, id: "b")
      let item = makeItem(id: "ask", sender: bot, kind: .handOff, unread: false, laterAt: host.hostMs(now) + 5000)
      let report = makeItem(id: "news", sender: bot, unread: false, createdAt: 2000)
      var state = AgentInboxReducerState()
      state.clockOffsets["mac"] = host.offset
      state.applyList(hostId: "mac", items: [item, report], muted: [])
      var delay: Double?
      let clock = InboxDeferralClock(now: { local }) { ms, _ in
        delay = ms; return {}
      }
      clock.update(state)
      #expect(delay == 5000)
      let row = try #require(state.senderThread(hostId: "mac", sender: bot))
      #expect(state.tabDot(nowMs: local) == .none)
      #expect(row.indicator(nowMs: local) == .none)
      #expect(row.inboxRoute(nowMs: local) == row.messageRoute(for: report))
      #expect(state.tabDot(nowMs: local + 5000) == .waiting)
      #expect(row.inboxRoute(nowMs: local + 5000) == row.messageRoute(for: item))
    }
  }

  @Test @MainActor func deferralWakeRestoresBothIndicatorsAndCancelsObsoleteDeadlines() throws {
    var time = 90.0
    var pending: [Double: @MainActor () -> Void] = [:]
    let clock = InboxDeferralClock(now: { time }) { delay, wake in
      let deadline = time + delay
      pending[deadline] = wake
      return { pending[deadline] = nil }
    }
    var state = AgentInboxReducerState()
    var item = makeItem(id: "a", kind: .handOff, unread: false, laterAt: 100)
    let other = makeItem(id: "b", kind: .handOff, unread: false, laterAt: 120)
    state.applyList(hostId: "mac", items: [item])
    state.applyList(hostId: "pc", items: [other])
    clock.update(state)
    let row = try #require(state.senderThread(hostId: "mac", sender: item.resolvedSender))
    #expect(row.indicator(nowMs: clock.nowMs) == .none)
    #expect(state.tabDot(nowMs: clock.nowMs) == .none)
    #expect(Array(pending.keys) == [100])

    let rowChanged = Mutex(false)
    let tabChanged = Mutex(false)
    withObservationTracking {
      _ = row.indicator(nowMs: clock.nowMs)
    } onChange: {
      rowChanged.withLock { $0 = true }
    }
    withObservationTracking {
      _ = state.tabDot(nowMs: clock.nowMs)
    } onChange: {
      tabChanged.withLock { $0 = true }
    }

    // The original row and list stay untouched. Only the scheduled wake advances the UI clock.
    time = 100
    let wake = try #require(pending[time])
    wake()
    #expect(rowChanged.withLock { $0 })
    #expect(tabChanged.withLock { $0 })
    #expect(row.indicator(nowMs: clock.nowMs) == .waiting)
    #expect(state.tabDot(nowMs: clock.nowMs) == .waiting)
    #expect(Array(pending.keys) == [120])

    item.laterAt = 110
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: item))
    clock.update(state)
    #expect(Array(pending.keys) == [110])
    item.laterAt = 115
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: item))
    clock.update(state)
    #expect(Array(pending.keys) == [115])
    item.status = .done
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: item))
    clock.update(state)
    #expect(Array(pending.keys) == [120])
    state.removeHost("pc")
    clock.update(state)
    #expect(pending.isEmpty)

    state.applyList(hostId: "pc", items: [other])
    clock.update(state)
    time = 125
    clock.reschedule()
    #expect(pending.isEmpty)
    #expect(state.tabDot(nowMs: clock.nowMs) == .waiting)
  }

  @Test @MainActor func laterUsesEachComputersClockAcrossRowsBadgesAndWakeups() throws {
    let host = HostClock()
    let start = Date(timeIntervalSince1970: 6_000)
    host.read(hostNow: 5_400_000, at: start)
    let source = makeItem(id: "slow", kind: .handOff)
    var delayed = try #require(InboxItemAction.later.optimisticUpdate(of: source, nowMs: host.hostMs(start)))
    #expect(delayed.laterAt == 9_000_000)
    delayed.unread = true
    var time = 9_050_000.0
    var pending: [Double: @MainActor () -> Void] = [:]
    let clock = InboxDeferralClock(now: { time }) { delay, wake in
      let deadline = time + delay
      pending[deadline] = wake
      return { pending[deadline] = nil }
    }
    var state = AgentInboxReducerState()
    state.clockOffsets["mac"] = host.offset
    state.clockOffsets["fast"] = -600_000
    state.applyList(hostId: "mac", items: [delayed])
    state.applyList(hostId: "pc", items: [makeItem(id: "same", kind: .handOff, laterAt: 9_750_000)])
    state.applyList(hostId: "fast", items: [makeItem(id: "fast", kind: .handOff, laterAt: 10_300_000)])
    clock.update(state)
    let row = try #require(state.senderThread(hostId: "mac", sender: delayed.resolvedSender))
    let pinned = try #require(state.messageThread(hostId: "mac", itemId: delayed.id, sessionId: delayed.sessionId))
    let rows = state.senderThreads()
    #expect(state.openItems(nowMs: time).map(\.hostId) == ["mac", "fast", "pc"])
    #expect(state.tabDot(nowMs: time) == .none)
    #expect(row.indicator(nowMs: time) == .none)
    #expect(pinned.indicator(nowMs: time) == .none)
    #expect(OverviewWaitingDeduplicator.waitingThread(row, nowMs: time) { _ in false } == nil)
    #expect(OverviewBadgeState.resolve(waitingCount: 0, threads: rows, nowMs: time) == .hidden)
    #expect(Array(pending.keys) == [9_600_000])
    time = 9_600_000
    let wake = try #require(pending[time])
    wake()
    #expect(state.tabDot(nowMs: clock.nowMs) == .waiting)
    #expect(row.indicator(nowMs: clock.nowMs) == .waiting)
    #expect(rows.filter { $0.waitingMessage(nowMs: clock.nowMs) != nil }.map(\.hostId) == ["mac"])
    #expect(Array(pending.keys) == [9_700_000])
    time = 9_700_000
    let next = try #require(pending[time])
    next()
    #expect(Set(rows.filter { $0.waitingMessage(nowMs: clock.nowMs) != nil }.map(\.hostId)) == ["mac", "fast"])
    #expect(Array(pending.keys) == [9_750_000])
    state.removeHost("mac")
    #expect(state.clockOffsets["mac"] == nil)
  }

  @Test func nonBotWaitingHandOffSurvivesANewerReport() throws {
    let routineSender = AgentInboxSender(kind: .routine, id: "r-1")
    let handOff = makeItem(
      id: "r-handoff", sessionId: "r-s1", routineId: "r-1", sender: routineSender, kind: .handOff, status: .open,
      unread: false, createdAt: 100)
    let report = makeItem(
      id: "r-report", sessionId: "r-s2", routineId: "r-1", sender: routineSender, kind: .report, status: .open,
      unread: true, createdAt: 200)

    var state = AgentInboxReducerState()
    state.applyList(hostId: "h1", items: [handOff, report], muted: [])
    let thread = try #require(state.senderThread(hostId: "h1", sender: routineSender))
    #expect(thread.latest.id == "r-report")
    #expect(thread.waitingMessage(nowMs: 300)?.id == "r-handoff")
    #expect(thread.hasWaitingHandOff == true)
    #expect(thread.opensBotPage == false)

    state.applyList(hostId: "h1", items: [handOff, report], muted: [routineSender])
    let muted = try #require(state.senderThread(hostId: "h1", sender: routineSender))
    #expect(muted.waitingMessage(nowMs: 300) == nil)
    #expect(muted.hasWaitingHandOff == false)

    let deferred = makeItem(
      id: "r-handoff", sessionId: "r-s1", routineId: "r-1", sender: routineSender, kind: .handOff, status: .open,
      unread: false, laterAt: 500, createdAt: 100)
    state.applyList(hostId: "h1", items: [deferred, report], muted: [])
    let deferredThread = try #require(state.senderThread(hostId: "h1", sender: routineSender))
    #expect(deferredThread.waitingMessage(nowMs: 400) == nil)
    #expect(deferredThread.waitingMessage(nowMs: 500)?.id == "r-handoff")
  }

  @Test func inboxRowReadsOnlyTheWaitingCardAndKeepsItsSiblingsReachable() async throws {
    for kind in [AgentInboxSenderKind.bot, .routine] {
      let sender = AgentInboxSender(kind: kind, id: "nightly")
      let first = makeItem(id: "first", sessionId: "s1", sender: sender, kind: .handOff, createdAt: 10)
      let waiting = makeItem(id: "waiting", sessionId: "s2", sender: sender, kind: .handOff, createdAt: 20)
      let report = makeItem(id: "report", sessionId: "s3", sender: sender, createdAt: 30)
      let hidden = makeItem(id: "hidden", sessionId: "archived", sender: sender, createdAt: 40)
      var state = AgentInboxReducerState()
      state.applyList(hostId: "mac", items: [first, waiting, report, hidden, makeItem(id: "other")], muted: [])
      state.applyList(hostId: "pc", items: [waiting, report], muted: [])
      let row = try #require(state.senderThread(hostId: "mac", sender: sender, isSessionArchived: { _, id in id == "archived" }))
      let route = try #require(row.inboxRoute())
      let detail = try #require(state.detail(for: route, isSessionArchived: { _, id in id == "archived" }))
      #expect(detail.thread.latest == waiting)
      #expect(detail.source == row)
      #expect(detail.source?.supportsSenderActions == true)
      #expect(detail.otherMessages == [report, first])
      var tracker = InboxDetailReadTracker()
      let recorder = CallRecorder(["agentInbox.markRead": ["item": sampleInboxItemJSON(id: "waiting", unread: false)]])
      let client = HostClient(channel: recorder)
      for read in tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: true) {
        state.markRead(read)
        try await client.agentInboxMarkRead(id: read.item.id)
      }
      #expect(recorder.requests.map { $0.params["id"]?.stringValue } == ["waiting"])
      #expect(state.items["mac/waiting"]?.item.unread == false)
      #expect(state.items["pc/waiting"]?.item.unread == true)
      for sibling in detail.otherMessages {
        let next = row.messageRoute(for: sibling)
        let shown = try #require(state.detail(for: next, isSessionArchived: { _, id in id == "archived" }))
        #expect(shown.thread.allItems == [sibling])
        #expect(shown.otherMessages.map(\.id).contains("waiting"))
      }
      state.setMuted(hostId: "mac", sender: sender, muted: true)
      let muted = try #require(state.senderThread(hostId: "mac", sender: sender, isSessionArchived: { _, id in id == "archived" }))
      let mutedRoute = try #require(muted.inboxRoute())
      let mutedDetail = try #require(state.detail(for: mutedRoute, isSessionArchived: { _, id in id == "archived" }))
      #expect(mutedDetail.thread.latest == report)
      #expect(mutedDetail.otherMessages.map(\.id) == ["waiting", "first"])
      let notification = try #require(state.detail(for: .message(hostId: "mac", itemId: "waiting")))
      #expect(notification.source == nil)
      #expect(notification.otherMessages.isEmpty)
    }
  }

  @Test func slowArchiveKeepsItsTargetErrorAndIncomingUnreadMessage() throws {
    let original = makeItem(id: "original", unread: false, createdAt: 20)
    let older = makeItem(id: "older", unread: false, createdAt: 10)
    let incoming = makeItem(id: "new", createdAt: 30)
    for items in [[original], [original, older]] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "mac", items: items, muted: [])
      let row = try #require(state.senderThreads().first)
      let list = try #require(row.inboxRoute())
      for route in [list, InboxDetailRoute.message(hostId: "mac", itemId: original.id)] {
        state.applyList(hostId: "mac", items: items, muted: [])
        let shown = try #require(state.detail(for: route))
        let pinned = shown.pinnedRoute
        let archived = try #require(InboxItemAction.archive.optimisticUpdate(of: original))
        state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: archived))
        #expect(state.detail(for: pinned)?.thread.latest == archived)
        state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: incoming))
        let pending = try #require(state.detail(for: pinned))
        #expect(pending.thread.latest == archived)
        var tracker = InboxDetailReadTracker()
        let reads = tracker.automaticReads(thread: pending.thread, isPageVisible: true, isAppForeground: true)
        #expect(reads.isEmpty)
        #expect(state.items["mac/new"]?.item.unread == true)
        let restored = state.replaceItem(hostId: "mac", expected: archived, with: original)
        #expect(restored)
        let failed = try #require(state.detail(for: pinned))
        #expect(failed.thread.latest == original)
        #expect(failed.error(in: ["mac/original": "Offline", "mac/new": "Wrong"]) == "Offline")
        #expect(failed.otherMessages.first == (route == list ? incoming : nil))
        let later = try #require(InboxItemAction.later.optimisticUpdate(of: original))
        state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: later))
        #expect(state.detail(for: pinned)?.thread.allItems == [later])
      }
    }
  }

  @Test func archivedMessageKeepsDraftForReopenAndOnlyDismissesAnEmptyPhoneDetail() async throws {
    let open = sampleInboxItemJSON(id: "note", unread: false)
    let item = try open.decode(as: AgentInboxItem.self)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [item], muted: [])
    let page = try #require(state.detail(for: .sender(hostId: "mac", sender: item.resolvedSender)))
    let route = page.pinnedRoute
    var drafts: [InboxDetailRoute: InboxReplyDraft] = [:]
    drafts[page.draftKey, default: InboxReplyDraft()].text = "  Keep this note  "
    let recorder = CallRecorder([
      "agentInbox.archive": ["item": sampleInboxItemJSON(id: item.id, status: "done", unread: false,
        done: ["answer": "archive", "at": 300, "label": "Archived"])],
      "agentInbox.reopen": ["item": open],
    ])
    let client = HostClient(channel: recorder)
    let archived = try await InboxItemAction.archive.request(client: client, itemId: item.id)
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: archived))
    let saved = try #require(state.detail(for: route))
    let status = InboxArchiveState.resolve(item: saved.thread.latest, sessionArchived: false, containerArchived: false)
    #expect(status == .message)
    #expect(status.allowsItemActions)
    #expect(InboxArchiveState.resolve(item: archived, sessionArchived: true, containerArchived: false) == .session)
    #expect(!InboxArchiveState.session.allowsItemActions)
    let draft = try #require(drafts[saved.draftKey])
    #expect(draft.unsentText == "  Keep this note  ")
    #expect(drafts[.message(hostId: "pc", itemId: item.id)] == nil)
    #expect(drafts[.message(hostId: "mac", itemId: "other")] == nil)
    let empty = InboxReplyDraft()
    #expect(!InboxItemAction.archive.shouldDismiss(draft: draft, inSplitView: false))
    #expect(InboxItemAction.archive.shouldDismiss(draft: empty, inSplitView: false))
    #expect(!InboxItemAction.archive.shouldDismiss(draft: empty, inSplitView: true))
    #expect(InboxItemAction.later.shouldDismiss(draft: draft, inSplitView: false))
    #expect(!InboxItemAction.reopen.shouldDismiss(draft: draft, inSplitView: false))
    #expect(InboxItemAction.reopen.optimisticUpdate(of: archived)?.status == .open)
    let reopened = try await InboxItemAction.reopen.request(client: client, itemId: saved.thread.latest.id)
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: reopened))
    let editing = try #require(state.detail(for: route))
    #expect(editing.thread.latest.status == .open)
    #expect(drafts[editing.draftKey]?.text == draft.text)
    #expect(recorder.requests.map { $0.params["id"]?.stringValue } == ["note", "note"])
  }

  @Test func replaceItemOnlyUpdatesExpectedMessageAndPreservesNewerLiveChanges() {
    let sender = AgentInboxSender(kind: .session, id: "s-1")
    let first = makeItem(id: "m-1", sessionId: "s-1", sender: sender, kind: .handOff, status: .open, unread: false, createdAt: 100)
    let sibling = makeItem(id: "m-2", sessionId: "s-1", sender: sender, kind: .report, status: .open, unread: true, createdAt: 200)

    var state = AgentInboxReducerState()
    state.applyList(hostId: "h1", items: [first, sibling], muted: [])

    // Optimistically archive only m-1; m-2 remains visible, and rollback restores m-1 when unchanged.
    var archived = first
    archived.status = .done
    archived.done = AgentInboxDone(answer: .archive, at: 300, label: "Archived", outcome: ["Archived"])
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: archived))
    #expect(state.senderThread(hostId: "h1", sender: sender)?.allItems.map(\.id) == ["m-2"])
    #expect(state.replaceItem(hostId: "h1", expected: archived, with: first) == true)
    #expect(state.senderThread(hostId: "h1", sender: sender)?.allItems.map(\.id) == ["m-2", "m-1"])

    // A live update arriving while the RPC is in flight must not be overwritten by a stale rollback.
    var optimisticLater = first
    optimisticLater.laterAt = 5_000
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: optimisticLater))
    var liveAnswered = first
    liveAnswered.status = .done
    liveAnswered.updatedAt = 400
    liveAnswered.done = AgentInboxDone(answer: .reply(option: "a", text: nil), at: 400, label: "Picked A")
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: liveAnswered))
    #expect(state.replaceItem(hostId: "h1", expected: optimisticLater, with: first) == false)
    #expect(state.items["h1/m-1"]?.item == liveAnswered)

    // Removing the message while in flight must not allow rollback to resurrect it, nor can a mismatched id overwrite.
    #expect(state.replaceItem(hostId: "h1", expected: liveAnswered, with: sibling) == false)
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(removedId: "m-1"))
    #expect(state.replaceItem(hostId: "h1", expected: liveAnswered, with: first) == false)
    #expect(state.items["h1/m-1"] == nil)
    #expect(state.items["h1/m-2"]?.item == sibling)
  }

  @Test func badgesUseOnlyVisibleDueMessagesAndPrioritizeWaiting() throws {
    var state = AgentInboxReducerState()
    let muted = AgentInboxSender(kind: .session, id: "quiet")
    let due = makeItem(id: "later", sessionId: "later", kind: .handOff, laterAt: 500)
    let hidden = makeItem(id: "hidden", sessionId: "archived")
    let items = [due, hidden, makeItem(id: "quiet", sessionId: "quiet", sender: muted)]
    state.applyList(hostId: "mac", items: items, muted: [muted])
    let archived: (String, String) -> Bool = { _, session in session == "archived" }
    let row = try #require(state.senderThread(hostId: "mac", sender: due.resolvedSender))
    #expect(row.indicator(nowMs: 400) == .none)
    #expect(state.tabDot(nowMs: 400, isSessionArchived: archived) == .none)
    #expect(state.tabDot(nowMs: 500, isSessionArchived: archived) == .waiting)
    state.applyList(hostId: "pc", items: [makeItem(id: "a"), makeItem(id: "b"), makeItem(id: "c", status: .done)])
    let rows = state.senderThreads(isSessionArchived: archived)
    #expect(OverviewBadgeState.resolve(waitingCount: 0, threads: rows, nowMs: 400).count == 3)
    #expect(OverviewBadgeState.resolve(waitingCount: 1, threads: rows, nowMs: 500) == .waiting(1))
    state.applyEvent(hostId: "pc", event: AgentInboxChangedEvent(allRead: true))
    let remaining = state.senderThreads(isSessionArchived: archived)
    #expect(OverviewBadgeState.resolve(waitingCount: 0, threads: remaining, nowMs: 400) == .hidden)
  }

  @Test func tabDotPrioritizesWaitingHandOffOverUnreadAndIgnoresMutedSenders() {
    var state = AgentInboxReducerState()
    let handOffSender = AgentInboxSender(kind: .routine, id: "r-todo")
    let unreadSender = AgentInboxSender(kind: .session, id: "s-new")

    #expect(state.tabDot == .none)

    state.applyList(
      hostId: "h1",
      items: [
        makeItem(id: "m-unread", sessionId: "s-new", sender: unreadSender, kind: .report, unread: true, createdAt: 200)
      ],
      muted: []
    )
    #expect(state.tabDot == .unread)

    // Adding an open hand-off upgrades the dot from blue (.unread) to orange (.waiting).
    state.applyEvent(
      hostId: "h1",
      event: AgentInboxChangedEvent(
        item: makeItem(
          id: "m-todo", sessionId: "s-run", sender: handOffSender, kind: .handOff, status: .open, unread: false,
          createdAt: 300)
      )
    )
    #expect(state.tabDot == .waiting)

    // Muting the hand-off sender drops back to blue (.unread) from the other sender.
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(muted: [handOffSender]))
    #expect(state.tabDot == .unread)

    // Muting both senders clears the dot completely.
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(muted: [handOffSender, unreadSender]))
    #expect(state.tabDot == .none)

    // Unmuting and completing the hand-off + marking unread read leaves .none.
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(muted: []))
    state.applyEvent(
      hostId: "h1",
      event: AgentInboxChangedEvent(
        item: makeItem(
          id: "m-todo", sessionId: "s-run", sender: handOffSender, kind: .handOff, status: .done, unread: false,
          createdAt: 300)
      )
    )
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(allRead: true))
    #expect(state.tabDot == .none)
  }

  @Test func olderHostFallbackGroupsByBotRoutineTaskSessionAndHidesSenderActions() {
    var state = AgentInboxReducerState()
    // Older host returns `muted == nil` and items without `sender`.
    let botItem = makeItem(
      id: "i-bot", sessionId: "s-b", taskId: "t-x", routineId: "r-x", botId: "bot-9", createdAt: 400)
    let routineItem = makeItem(id: "i-r", sessionId: "s-r", taskId: "t-y", routineId: "r-7", createdAt: 300)
    let taskItem = makeItem(id: "i-t", sessionId: "s-t", taskId: "t-5", createdAt: 200)
    let sessionItem = makeItem(id: "i-s", sessionId: "s-only", createdAt: 100)

    state.applyList(hostId: "legacy", items: [botItem, routineItem, taskItem, sessionItem], muted: nil)

    #expect(state.supportsSenderActions(on: "legacy") == false)
    let threads = state.senderThreads()
    #expect(threads.count == 4)
    #expect(threads[0].sender == AgentInboxSender(kind: .bot, id: "bot-9"))
    #expect(threads[1].sender == AgentInboxSender(kind: .routine, id: "r-7"))
    #expect(threads[2].sender == AgentInboxSender(kind: .task, id: "t-5"))
    #expect(threads[3].sender == AgentInboxSender(kind: .session, id: "s-only"))
    #expect(threads.allSatisfy { !$0.supportsSenderActions && !$0.isMuted })
  }

  @Test func routineExternalNavigationRoutesIntoLibraryTabWithBackfill() {
    let context = ExternalSessionContext(
      hostId: "h1",
      sessionId: "s-run",
      origin: .routine,
      routineId: "r-daily")
    let action = ExternalNavigationPlanner.planSession(
      currentTab: .inbox,
      currentStacks: [.inbox: []],
      hostId: "h1",
      sessionId: "s-run",
      context: context,
      hintRoutine: true)
    #expect(
      action
        == .replace(
          tab: .library,
          stack: [
            .routines(hostId: nil),
            .routine(hostId: "h1", routineId: "r-daily"),
            .routineRun(hostId: "h1", sessionId: "s-run"),
          ],
          needsBackfill: false))

    // Cold-start without routineId opens Routines + RoutineRun and later backfills Routine in between.
    let cold = ExternalNavigationPlanner.planSession(
      currentTab: .home,
      currentStacks: [.home: []],
      hostId: "h1",
      sessionId: "s-run",
      context: nil,
      hintRoutine: true)
    #expect(
      cold
        == .replace(
          tab: .library,
          stack: [.routines(hostId: nil), .routineRun(hostId: "h1", sessionId: "s-run")],
          needsBackfill: true))

    let backfilled = ExternalNavigationPlanner.backfillSession(
      tab: .library,
      currentStack: [.routines(hostId: nil), .routineRun(hostId: "h1", sessionId: "s-run")],
      context: context)
    #expect(
      backfilled == [
        .routines(hostId: nil),
        .routine(hostId: "h1", routineId: "r-daily"),
        .routineRun(hostId: "h1", sessionId: "s-run"),
      ])
  }

  @Test func archivedMessagesSessionsAndTasksAreHiddenConsistentlyAcrossThreadsAndTabDot() {
    let archivedByLabel = AgentInboxItem(
      id: "arch-label",
      sessionId: "s-arch-label",
      sender: AgentInboxSender(kind: .session, id: "s-arch-label"),
      kind: .report,
      renderKind: .question,
      title: "Archived by label",
      taskTitle: "Archived label session",
      createdAt: 100,
      updatedAt: 100,
      unread: true,
      status: .done,
      done: AgentInboxDone(answer: .archive, at: 101, label: "Archived")
    )
    let archivedByOutcome = AgentInboxItem(
      id: "arch-outcome",
      sessionId: "s-arch-outcome",
      sender: AgentInboxSender(kind: .session, id: "s-arch-outcome"),
      kind: .handOff,
      renderKind: .question,
      title: "Archived by outcome",
      taskTitle: "Archived outcome session",
      createdAt: 110,
      updatedAt: 110,
      unread: true,
      status: .done,
      done: AgentInboxDone(answer: .archive, at: 111, label: nil, outcome: ["Archived"])
    )
    // Terminal non-archive closures must stay visible in Inbox.
    let terminalLabels = ["Handled in session", "Superseded", "Resolved", "Retried", "Cancelled"]
    let terminalItems = terminalLabels.enumerated().map { idx, label in
      AgentInboxItem(
        id: "term-\(idx)",
        sessionId: "s-term-\(idx)",
        sender: AgentInboxSender(kind: .session, id: "s-term-\(idx)"),
        kind: .report,
        renderKind: .question,
        title: "Terminal \(label)",
        taskTitle: "Terminal \(idx)",
        createdAt: Double(200 + idx),
        updatedAt: Double(200 + idx),
        unread: false,
        status: .done,
        done: AgentInboxDone(answer: .archive, at: Double(200 + idx), label: label, outcome: [label])
      )
    }
    // Sender with newer archived item and older visible item should fall back to older visible item.
    let mixedOlderVisible = AgentInboxItem(
      id: "mixed-old",
      sessionId: "s-mixed",
      sender: AgentInboxSender(kind: .session, id: "s-mixed"),
      kind: .report,
      renderKind: .question,
      title: "Visible older message",
      taskTitle: "Mixed session",
      createdAt: 300,
      updatedAt: 300,
      unread: false,
      status: .open
    )
    let mixedNewerArchived = AgentInboxItem(
      id: "mixed-arch",
      sessionId: "s-mixed",
      sender: AgentInboxSender(kind: .session, id: "s-mixed"),
      kind: .report,
      renderKind: .question,
      title: "Archived newer message",
      taskTitle: "Mixed session",
      createdAt: 350,
      updatedAt: 350,
      unread: true,
      status: .done,
      done: AgentInboxDone(answer: .archive, at: 351, label: "Archived")
    )
    // Open hand-off on an archived session, and unread report on an archived task (direct and via session.task).
    let archivedSessionItem = AgentInboxItem(
      id: "sess-arch",
      sessionId: "s-gone",
      sender: AgentInboxSender(kind: .session, id: "s-gone"),
      kind: .handOff,
      renderKind: .question,
      title: "Waiting in archived session",
      taskTitle: "Gone session",
      createdAt: 400,
      updatedAt: 400,
      unread: true,
      status: .open
    )
    let archivedTaskDirectItem = AgentInboxItem(
      id: "task-arch-direct",
      sessionId: "s-task-1",
      taskId: "t-gone",
      sender: AgentInboxSender(kind: .task, id: "t-gone"),
      kind: .handOff,
      renderKind: .question,
      title: "Waiting in archived task",
      taskTitle: "Gone task",
      createdAt: 410,
      updatedAt: 410,
      unread: true,
      status: .open
    )
    let archivedTaskViaSessionItem = AgentInboxItem(
      id: "task-arch-session",
      sessionId: "s-step-of-archived-task",
      sender: AgentInboxSender(kind: .session, id: "s-step-of-archived-task"),
      kind: .report,
      renderKind: .question,
      title: "Step of archived task",
      taskTitle: "Step session",
      createdAt: 420,
      updatedAt: 420,
      unread: true,
      status: .open
    )

    var state = AgentInboxReducerState()
    state.applyList(
      hostId: "h1",
      items: [
        archivedByLabel, archivedByOutcome, mixedOlderVisible, mixedNewerArchived,
        archivedSessionItem, archivedTaskDirectItem, archivedTaskViaSessionItem,
      ] + terminalItems,
      muted: []
    )

    let isSessionArchived: (String, String) -> Bool = { $0 == "h1" && $1 == "s-gone" }
    let isTaskArchived: (String, String) -> Bool = { $0 == "h1" && $1 == "t-gone" }
    let taskIdForSession: (String, String) -> String? = {
      ($0 == "h1" && $1 == "s-step-of-archived-task") ? "t-gone" : nil
    }

    let threads = state.senderThreads(
      isSessionArchived: isSessionArchived,
      isTaskArchived: isTaskArchived,
      taskIdForSession: taskIdForSession
    )
    let visibleIds = Set(threads.map(\.latest.id))
    #expect(!visibleIds.contains("arch-label"))
    #expect(!visibleIds.contains("arch-outcome"))
    #expect(!visibleIds.contains("mixed-arch"))
    #expect(!visibleIds.contains("sess-arch"))
    #expect(!visibleIds.contains("task-arch-direct"))
    #expect(!visibleIds.contains("task-arch-session"))
    #expect(visibleIds.contains("mixed-old"))
    for idx in terminalLabels.indices {
      #expect(visibleIds.contains("term-\(idx)"))
    }

    // senderThread() uses the exact same predicate.
    #expect(
      state.senderThread(
        hostId: "h1", sender: AgentInboxSender(kind: .session, id: "s-arch-label"),
        isSessionArchived: isSessionArchived, isTaskArchived: isTaskArchived, taskIdForSession: taskIdForSession
      ) == nil)
    #expect(
      state.senderThread(
        hostId: "h1", sender: AgentInboxSender(kind: .session, id: "s-gone"),
        isSessionArchived: isSessionArchived, isTaskArchived: isTaskArchived, taskIdForSession: taskIdForSession
      ) == nil)
    #expect(
      state.senderThread(
        hostId: "h1", sender: AgentInboxSender(kind: .task, id: "t-gone"),
        isSessionArchived: isSessionArchived, isTaskArchived: isTaskArchived, taskIdForSession: taskIdForSession
      ) == nil)
    #expect(
      state.senderThread(
        hostId: "h1", sender: AgentInboxSender(kind: .session, id: "s-mixed"),
        isSessionArchived: isSessionArchived, isTaskArchived: isTaskArchived, taskIdForSession: taskIdForSession
      )?.latest.id == "mixed-old")

    // tabDot uses the exact same predicate: none of the hidden unread/hand-off items light up the dot.
    #expect(
      state.tabDot(
        isSessionArchived: isSessionArchived,
        isTaskArchived: isTaskArchived,
        taskIdForSession: taskIdForSession
      ) == .none)

    // Making a terminal closure unread still turns on the blue dot.
    var unreadTerminal = terminalItems[0]
    unreadTerminal.unread = true
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: unreadTerminal))
    #expect(
      state.tabDot(
        isSessionArchived: isSessionArchived,
        isTaskArchived: isTaskArchived,
        taskIdForSession: taskIdForSession
      ) == .unread)
  }

  @Test func detailReadTrackerHandlesForegroundBackgroundNewMessagesAndMarkAsUnread() {
    let senderA = AgentInboxSender(kind: .session, id: "s-a")
    let senderB = AgentInboxSender(kind: .session, id: "s-b")

    let olderUnread = AgentInboxItem(
      id: "m1", sessionId: "s-a", sender: senderA, kind: .report, renderKind: .question,
      title: "Earlier unread", taskTitle: "Session A", createdAt: 100, updatedAt: 100, unread: true
    )
    let newerUnread = AgentInboxItem(
      id: "m2", sessionId: "s-a", sender: senderA, kind: .report, renderKind: .question,
      title: "Newest unread", taskTitle: "Session A", createdAt: 200, updatedAt: 200, unread: true
    )

    var state = AgentInboxReducerState()
    state.applyList(hostId: "h1", items: [olderUnread, newerUnread], muted: [])

    var tracker = InboxDetailReadTracker()
    func check(_ thread: InboxSenderThread?, visible: Bool, foreground: Bool) -> Bool {
      tracker.shouldAutoMarkSenderRead(thread: thread, isPageVisible: visible, isAppForeground: foreground)
    }

    // 1. An unpinned sender detail resolves the full thread with both unread items.
    let initialThread = state.senderThread(hostId: "h1", sender: senderA)
    #expect(initialThread?.allItems.map(\.id) == ["m2", "m1"])
    // Background / invisible must not mark read.
    #expect(!check(initialThread, visible: true, foreground: false))
    #expect(!check(initialThread, visible: false, foreground: true))
    // Foreground + visible marks the whole sender read.
    #expect(check(initialThread, visible: true, foreground: true))
    // If markRead fails and rolls back while staying on page, do not infinite-loop on the same unread ids.
    #expect(!check(initialThread, visible: true, foreground: true))

    // Simulate all items of senderA now read.
    var m1Read = olderUnread
    m1Read.unread = false
    var m2Read = newerUnread
    m2Read.unread = false
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m1Read))
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m2Read))
    #expect(state.tabDot == .none)
    #expect(!check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: true))

    // 2. New message m3 arrives while app is in background -> must NOT be marked read yet.
    let m3 = AgentInboxItem(
      id: "m3", sessionId: "s-a", sender: senderA, kind: .report, renderKind: .question,
      title: "Arrived in background", taskTitle: "Session A", createdAt: 300, updatedAt: 300, unread: true
    )
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m3))
    #expect(!check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: false))
    // Returning to foreground marks m3 read immediately.
    #expect(check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: true))

    var m3Read = m3
    m3Read.unread = false
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m3Read))

    // 3. New message m4 arrives while app is in foreground and page is visible -> marked read immediately.
    let m4 = AgentInboxItem(
      id: "m4", sessionId: "s-a", sender: senderA, kind: .report, renderKind: .question,
      title: "Arrived in foreground", taskTitle: "Session A", createdAt: 400, updatedAt: 400, unread: true
    )
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m4))
    #expect(check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: true))

    var m4Read = m4
    m4Read.unread = false
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m4Read))

    // 4. User taps "Mark as unread" while staying on page (e.g. iPad split view / embedded).
    tracker.didMarkUnread(sender: ScopedInboxSender(hostId: "h1", sender: senderA), latestItemId: "m4")
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m4))
    // Must stay unread on immediate redraw and across background -> foreground transitions.
    #expect(!check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: true))
    #expect(!check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: false))
    #expect(!check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: true))

    // When a brand-new message m5 arrives for senderA, suppression clears once foregrounded.
    let m5 = AgentInboxItem(
      id: "m5", sessionId: "s-a", sender: senderA, kind: .report, renderKind: .question,
      title: "Newer after manual unread", taskTitle: "Session A", createdAt: 500, updatedAt: 500, unread: true
    )
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: m5))
    #expect(!check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: false))
    #expect(check(state.senderThread(hostId: "h1", sender: senderA), visible: true, foreground: true))

    // Switching to senderB resets suppression and marks senderB read.
    let b1 = AgentInboxItem(
      id: "b1", sessionId: "s-b", sender: senderB, kind: .report, renderKind: .question,
      title: "Other sender", taskTitle: "Session B", createdAt: 600, updatedAt: 600, unread: true
    )
    state.applyEvent(hostId: "h1", event: AgentInboxChangedEvent(item: b1))
    #expect(check(state.senderThread(hostId: "h1", sender: senderB), visible: true, foreground: true))
  }

  @Test func optionSelectionScopesPerMessageAndHandOffPreservesChosenOption() throws {
    let optionsM1 = [
      AgentInboxOption(id: "opt-a", title: "Option A"),
      AgentInboxOption(id: "opt-b", title: "Option B", recommended: true),
    ]
    let m1 = AgentInboxItem(
      id: "m-1", sessionId: "s-1", kind: .handOff, renderKind: .pick,
      title: "Choose build layout", taskTitle: "Build", createdAt: 100, updatedAt: 100, unread: true,
      status: .open, options: optionsM1
    )
    var drafts: [String: InboxReplyDraft] = [:]
    func activeOption(for item: AgentInboxItem) -> AgentInboxOption? {
      drafts[item.id, default: InboxReplyDraft()].activeOption(for: item)
    }
    #expect(activeOption(for: m1)?.id == "opt-b")

    drafts[m1.id, default: InboxReplyDraft()].selectedOptionId = "opt-a"
    #expect(activeOption(for: m1)?.id == "opt-a")

    // Done on an option-bearing hand-off preserves the picked option instead of sending .approve.
    let handOffWithOption = AgentInboxHandOffSubmission.resolve(
      item: m1, selectedOption: activeOption(for: m1)
    )
    #expect(handOffWithOption == AgentInboxHandOffSubmission(answer: .reply(option: "opt-a", text: nil), label: nil))
    #expect(handOffWithOption.answer.json == ["option": "opt-a"])
    #expect(m1.replyText(for: handOffWithOption.answer) == "Option A")
    #expect(m1.replyText(for: .reply(option: "opt-a", text: "My note")) == "My note")
    #expect(m1.replyText(for: .reply(option: "removed")) == "removed")

    // A newly arriving message without options must never receive M1's stale option.
    let m2NoOptions = AgentInboxItem(
      id: "m-2", sessionId: "s-1", kind: .handOff, renderKind: .question,
      title: "Follow-up without options", taskTitle: "Build", createdAt: 200, updatedAt: 200, unread: true,
      status: .open, options: nil
    )
    #expect(activeOption(for: m2NoOptions) == nil)
    let handOffPlain = AgentInboxHandOffSubmission.resolve(
      item: m2NoOptions, selectedOption: activeOption(for: m2NoOptions)
    )
    #expect(handOffPlain == AgentInboxHandOffSubmission(answer: .approve, label: .done))

    // Even when a newer message reuses the same option IDs, M1's pick must not leak to M3.
    let m3SameIds = AgentInboxItem(
      id: "m-3", sessionId: "s-1", kind: .defaultChosen, renderKind: .pick,
      title: "Second decision", taskTitle: "Build", createdAt: 300, updatedAt: 300, unread: true,
      status: .open,
      options: [
        AgentInboxOption(id: "opt-a", title: "Alpha"),
        AgentInboxOption(id: "opt-c", title: "Gamma", recommended: true),
      ]
    )
    #expect(activeOption(for: m3SameIds)?.id == "opt-c")

    #expect(drafts[m3SameIds.id]?.selectedOptionId == nil)
    #expect(activeOption(for: m1)?.id == "opt-a")

    // Completed messages return no active open option.
    var m1Done = m1
    m1Done.status = .done
    #expect(activeOption(for: m1Done) == nil)
  }

  @Test func messageLinkStaysOnTheOlderHandOffAndUndoKeepsNewerChanges() throws {
    let sender = AgentInboxSender(kind: .routine, id: "nightly")
    let older = makeItem(id: "old", sessionId: "first", sender: sender, kind: .handOff)
    let newer = makeItem(id: "new", sessionId: "next", sender: sender, createdAt: 2_000)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [older, newer], muted: [])
    let direct = try #require(state.messageThread(hostId: "mac", itemId: "old", sessionId: "first"))
    #expect(direct.allItems == [older])
    #expect(!direct.supportsSenderActions)
    #expect(state.messageThread(hostId: "mac", itemId: "old", sessionId: "next") == nil)
    #expect(state.messageThread(hostId: "pc", itemId: "old", sessionId: "first") == nil)
    #expect(state.messageThread(hostId: "mac", itemId: "gone", sessionId: "next") == nil)
    #expect(state.messageThread(hostId: "mac", itemId: "old", sessionId: nil)?.latest == older)

    let snapshot = state.removeSender(hostId: "mac", sender: sender)
    var changed = older
    changed.title = "Revised after removal"
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: changed))
    state.restoreItems(hostId: "mac", items: snapshot)
    #expect(state.items["mac/old"]?.item == changed)
    #expect(state.items["mac/new"]?.item == newer)
  }

  @Test func aSlowRefreshCannotReopenAnAnswerOrRestoreRemovedMessages() {
    let open = makeItem(id: "old", kind: .handOff)
    let removed = makeItem(id: "removed")
    let recent = makeItem(id: "new")
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [open, removed], muted: [])
    let start = state
    var done = open
    done.status = .done
    done.done = AgentInboxDone(answer: .approve, at: 2_000)
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: done))
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(removedId: removed.id))
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: recent, muted: [recent.resolvedSender]))
    state.applyRefresh(hostId: "mac", response: AgentInboxListResponse(items: [open, removed], muted: []), since: start)
    #expect(state.items["mac/old"]?.item == done)
    #expect(state.items["mac/removed"] == nil)
    #expect(state.items["mac/new"]?.item == recent)
    #expect(state.isMuted(hostId: "mac", sender: recent.resolvedSender))
  }

  @Test func failedSubmissionKeepsTheDraftOnTheOriginalMessage() throws {
    var state = AgentInboxReducerState()
    let item = makeItem(id: "m1", kind: .handOff)
    state.applyList(hostId: "mac", items: [item])
    var draft = InboxReplyDraft()
    draft.text = "Message 1"
    let sent = draft
    let started = state.beginReply(hostId: "mac", item: item)
    let token = try #require(started)
    let answer = AgentInboxAnswer.reply(text: sent.text)
    var wrong = item
    wrong.status = .done
    wrong.done = AgentInboxDone(answer: .decline, at: 2_000)
    let differentAnswer = state.settleAnswer(
      hostId: "mac", token: token, submitted: item, answer: answer, result: wrong)
    #expect(!differentAnswer)
    wrong.done = AgentInboxDone(answer: answer, at: 2_000)
    wrong.sessionId = "other"
    let differentSession = state.settleAnswer(
      hostId: "mac", token: token, submitted: item, answer: answer, result: wrong)
    #expect(!differentSession)
    if differentAnswer || differentSession { draft.didSend(answer, snapshot: sent) }
    state.finishReply(hostId: "mac", itemId: item.id, token: token)
    #expect(draft == sent)
    #expect(state.items["mac/m1"]?.item == item)
    let retry = state.beginReply(hostId: "mac", item: item)
    #expect(retry != nil)
    var next = InboxReplyDraft()
    next.text = "Message 2"
    next.didSend(answer, snapshot: sent)
    #expect(next.text == "Message 2")
  }
}

@Suite struct InboxDetailIntegrationTests {
  private func source(_ file: String) throws -> String {
    let ios = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: ios.appending(path: "YuyuCode/Overview/" + file), encoding: .utf8)
  }

  @Test func offlineUnreadCannotDismissDetail() throws {
    let source = try source("InboxDetailPage.swift")
    let row = try #require(source.components(separatedBy: #"String(localized: "Mark as unread")"#).last)
    let action = try #require(row.components(separatedBy: "readTracker.didMarkUnread").first)
    #expect(action.contains("disabled: disabled || archiveState == .message"))
    // The connection may drop with the menu already open.
    #expect(action.contains("host.state.isConnected"))
  }

  @Test func messageActionsRecheckThePresentedItemAndRetainDraftsUntilAcknowledgement() throws {
    let page = try source("InboxDetailPage.swift")
    #expect(page.contains(".holdsAnswers(ofCards: [item.answerKey("))
    #expect(page.contains("shown.latest.answerTarget == item.answerTarget"))
    #expect(page.contains("host.welcomeGeneration == generation"))
    #expect(page.contains("app.agentInbox[draft: route] == draft"))
    #expect(page.contains("if !isSummary && archiveState == .active"))
    #expect(!page.contains(".didSend("))

    let store = try source("AgentInboxStore.swift")
    #expect(store.contains("state.beginReply(hostId: host.id, item: item)"))
    #expect(store.contains("!isArchived(item, on: host)"))
    #expect(!store.contains("restoringArchived:"))
    #expect(!store.contains("unarchiveSession("))
    let request = try #require(store.range(of: "try await host.client.agentInboxAnswer("))
    let receipt = try #require(store.range(of: "state.settleAnswer("))
    let consume = try #require(store.range(of: ".didSend(", range: request.upperBound..<store.endIndex))
    #expect(request.lowerBound < receipt.lowerBound && receipt.upperBound < consume.lowerBound)
  }

  @Test func listAndDetailUseTheSelectedMessageForReadsAndActions() throws {
    let list = try source("InboxView.swift")
    let page = try source("InboxDetailPage.swift")
    let store = try source("AgentInboxStore.swift")
    #expect(list.contains("thread.inboxRoute(drafts: app.agentInbox.drafts)"))
    #expect(list.contains("detail.unreadOnReselection(of: selected, in: thread)"))
    #expect(list.contains("app.agentInbox.markRead(host: host, item: item)"))
    #expect(page.contains("app.agentInbox.detail(for: current)"))
    #expect(page.contains("readTracker.automaticReads("))
    #expect(!page.contains("markSenderRead("))
    #expect(page.contains("let others = detail.otherMessages"))
    #expect(page.contains("earlierSection(items: others"))
    #expect(page.contains("thread.messageRoute(for: old)"))
    #expect(page.contains("if let thread = detail.source, thread.supportsSenderActions"))
    let pin = try #require(page.range(of: "current = detail.pinnedRoute"))
    let request = try #require(page.range(of: "await app.agentInbox.updateSingleItem("))
    let dismiss = try #require(page.range(of: "action.shouldDismiss("))
    #expect(pin.upperBound < request.lowerBound && request.upperBound < dismiss.lowerBound)
    #expect(page.contains("current == detail.pinnedRoute, resolvedDetail?.draftKey == detail.draftKey"))
    #expect(page.contains("app.paths[.home]?.last == .inboxDetail(initialRoute)"))
    #expect(page.contains("detail.error(in: app.agentInbox.errors)"))
    #expect(page.contains(#"archiveState == .session ? Text("Session archived") : Text("Archived")"#))
    #expect(page.contains("Text(verbatim: draft.unsentText)"))
    #expect(page.contains("perform(.reopen, detail: detail, host: host)"))
    #expect(page.contains("perform(.later, detail: detail, host: host)"))
    #expect(page.contains("perform(.archive, detail: detail, host: host)"))
    #expect(page.contains("draft: app.agentInbox[draft: detail.draftKey]"))
    #expect(page.contains("let disabled = host?.state.isConnected != true || sending"))
    #expect(page.contains("icon: .mailOpen, disabled: disabled || archiveState == .message"))
    #expect(store.contains("!unread || !isSending(hostId: host.id, itemId: item.id)"))
    #expect(store.contains("archiveState(previous, on: host).allowsItemActions"))
  }

  @Test func rowAndTabObserveTheSameDeferralClock() throws {
    let store = try source("AgentInboxStore.swift")
    let inbox = try source("InboxView.swift")
    #expect(store.contains("didSet { deferrals.update(state) }"))
    #expect(store.contains("UIApplication.didBecomeActiveNotification"))
    #expect(store.contains("deferrals.reschedule()"))
    #expect(store.contains("nowMs: deferrals.nowMs"))
    #expect(inbox.contains("thread.indicator(nowMs: app.agentInbox.deferrals.nowMs)"))
    #expect(!inbox.contains("thread.hasWaitingHandOff"))
  }

  @Test func teamRowsRespectTheExistingSwitchAndDoNotShowAnEmptyInboxOverThem() throws {
    let inbox = try source("InboxView.swift")
    #expect(inbox.contains("app.teamInstancesEnabled && !app.teams.waiting.isEmpty"))
    #expect(inbox.contains("app.teamInstancesEnabled && !app.teams.handled.isEmpty"))
    #expect(inbox.contains("TeamInboxGroup()"))
    #expect(inbox.contains("TeamInboxGroup(isDone: true)"))
    #expect(inbox.contains("threads.isEmpty && !teamWaiting && !teamHandled"))
  }

  @Test func botThreadsAndFullSessionShareBotTargetResolution() throws {
    let list = try source("InboxView.swift")
    let page = try source("InboxDetailPage.swift")
    #expect(list.contains("app.inboxBotTarget(for: thread)"))
    #expect(page.contains("app.inboxBotTarget(for: thread)"))
    #expect(!list.contains("BotRef(hostId: thread.hostId"))
    #expect(!page.contains("BotRef(hostId: host.id, botId: thread.sender.id)"))
  }

  @Test func detailContextUsesMarkdownTextWithArtifactHost() throws {
    let page = try source("InboxDetailPage.swift")
    let section = try #require(page.components(separatedBy: "if let context = item.context, !context.isEmpty {").last)
    let body = try #require(section.components(separatedBy: "if !isSummary, let options = item.options").first)
    #expect(body.contains("MarkdownText("))
    #expect(body.contains(#"\.artifactLinkHost"#))
    #expect(body.contains(#"\.threadRefs"#))
    #expect(body.contains("host?.threadRefs"))
    #expect(body.contains("tallAt: contextBodySize"))
    #expect(body.contains("projectPath: item.projectPath ?? info.summary?.projectPath"))
    #expect(!body.contains("Text(verbatim: context)"))
  }

  @Test func splitOpenInPlaceOnlyUsesSelectionOnHome() throws {
    let ios = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let model = try String(contentsOf: ios.appending(path: "YuyuCode/App/AppModel.swift"), encoding: .utf8)
    let start = try #require(model.range(of: "func openInPlace(_ route: AppRoute)"))
    let end = try #require(model[start.upperBound...].range(of: "func replaceTop(_ route: AppRoute)"))
    let body = model[start.lowerBound..<end.lowerBound]
    #expect(body.contains("if usesSplitSelection, section == .home, case .session(let ref) = route"))
  }

  @Test func remoteStepMessagesFollowOwningTaskArchiveStateWithoutGuessingOfflineHosts() throws {
    let archivedTaskJSON: JSONValue = [
      "id": "t-remote",
      "projectPath": "/repo",
      "title": "Remote pipeline",
      "workflowId": "wf-1",
      "workflowName": "Release",
      "status": "done",
      "steps": [
        [
          "id": "step-1",
          "name": "Build on worker",
          "state": "done",
          "rounds": 2,
          "agentId": "claude-code",
          "sessionId": "s-remote-current",
          "hostId": "worker",
          "roundSessions": [
            ["roundId": "r1", "sessionId": "s-remote-r1", "hostId": "worker"],
            ["roundId": "r2", "sessionId": "s-remote-current", "hostId": "worker"],
          ],
        ]
      ],
      "needsYou": false,
      "error": false,
      "running": false,
      "agents": ["claude-code"],
      "archivedAt": 5_000,
      "unread": false,
      "createdAt": 1_000,
      "updatedAt": 5_000,
    ]
    let archivedTask: TaskSummary = try archivedTaskJSON.decode()
    var activeTask = archivedTask
    activeTask.archivedAt = nil

    let hintedItem = AgentInboxItem(
      id: "m-hinted",
      sessionId: "s-remote-current",
      taskId: "t-remote",
      sender: AgentInboxSender(kind: .session, id: "s-remote-current"),
      kind: .handOff,
      renderKind: .question,
      title: "Needs review on worker",
      taskTitle: "Build on worker",
      createdAt: 4_000,
      updatedAt: 4_000,
      unread: true,
      status: .open
    )
    let unhintedRoundItem = AgentInboxItem(
      id: "m-r1",
      sessionId: "s-remote-r1",
      sender: AgentInboxSender(kind: .session, id: "s-remote-r1"),
      kind: .report,
      renderKind: .question,
      title: "Round 1 report",
      taskTitle: "Build on worker",
      createdAt: 3_000,
      updatedAt: 3_000,
      unread: true,
      status: .open
    )

    var state = AgentInboxReducerState()
    state.applyList(hostId: "worker", items: [hintedItem, unhintedRoundItem], muted: [])

    // 1. Owning computer archived the task -> both remote step messages leave Inbox and tabDot.
    let archivedHosts: [(hostId: String, tasks: [TaskSummary])] = [
      (hostId: "owner", tasks: [archivedTask]),
      (hostId: "worker", tasks: []),
    ]
    let isTaskArchivedWhenArchived: (String, String) -> Bool = { hostId, taskId in
      archivedHosts.first(where: { $0.hostId == hostId })?.tasks.first(where: { $0.id == taskId })?.archivedAt != nil
    }
    let ownerLookupArchived: (String, String, String?) -> InboxTaskOwner? = { hostId, sessionId, hint in
      InboxTaskOwner.resolve(sessionHostId: hostId, sessionId: sessionId, hintedTaskId: hint, tasksByHost: archivedHosts)
    }
    let threadsWhenArchived = state.senderThreads(
      isTaskArchived: isTaskArchivedWhenArchived,
      taskOwnerForSession: ownerLookupArchived
    )
    let dotWhenArchived = state.tabDot(
      isTaskArchived: isTaskArchivedWhenArchived,
      taskOwnerForSession: ownerLookupArchived
    )
    let detailWhenArchived = state.detail(
      for: .sender(hostId: "worker", sender: AgentInboxSender(kind: .session, id: "s-remote-current")),
      isTaskArchived: isTaskArchivedWhenArchived,
      taskOwnerForSession: ownerLookupArchived
    )
    #expect(threadsWhenArchived.isEmpty)
    #expect(dotWhenArchived == .none)
    #expect(detailWhenArchived == nil)

    // 2. Owning computer has the task unarchived -> remote step messages stay visible.
    let activeHosts: [(hostId: String, tasks: [TaskSummary])] = [
      (hostId: "owner", tasks: [activeTask]),
      (hostId: "worker", tasks: []),
    ]
    let isTaskArchivedWhenActive: (String, String) -> Bool = { hostId, taskId in
      activeHosts.first(where: { $0.hostId == hostId })?.tasks.first(where: { $0.id == taskId })?.archivedAt != nil
    }
    let ownerLookupActive: (String, String, String?) -> InboxTaskOwner? = { hostId, sessionId, hint in
      InboxTaskOwner.resolve(sessionHostId: hostId, sessionId: sessionId, hintedTaskId: hint, tasksByHost: activeHosts)
    }
    let threadsWhenActive = state.senderThreads(
      isTaskArchived: isTaskArchivedWhenActive,
      taskOwnerForSession: ownerLookupActive
    )
    let dotWhenActive = state.tabDot(
      isTaskArchived: isTaskArchivedWhenActive,
      taskOwnerForSession: ownerLookupActive
    )
    #expect(threadsWhenActive.count == 2)
    #expect(dotWhenActive == .waiting)

    // 3. Owning computer is offline / unknown (tasks not loaded) -> treated as not archived.
    let unknownHosts: [(hostId: String, tasks: [TaskSummary])] = [
      (hostId: "worker", tasks: []),
    ]
    let isTaskArchivedWhenUnknown: (String, String) -> Bool = { hostId, taskId in
      unknownHosts.first(where: { $0.hostId == hostId })?.tasks.first(where: { $0.id == taskId })?.archivedAt != nil
    }
    let ownerLookupUnknown: (String, String, String?) -> InboxTaskOwner? = { hostId, sessionId, hint in
      InboxTaskOwner.resolve(sessionHostId: hostId, sessionId: sessionId, hintedTaskId: hint, tasksByHost: unknownHosts)
    }
    let threadsWhenUnknown = state.senderThreads(
      isTaskArchived: isTaskArchivedWhenUnknown,
      taskOwnerForSession: ownerLookupUnknown
    )
    let dotWhenUnknown = state.tabDot(
      isTaskArchived: isTaskArchivedWhenUnknown,
      taskOwnerForSession: ownerLookupUnknown
    )
    #expect(threadsWhenUnknown.count == 2)
    #expect(dotWhenUnknown == .waiting)
  }

  @Test func inboxTaskOwnerIndexMatchesResolveAcrossRandomizedTasksAndHints() throws {
    struct SeededRNG {
      var state: UInt64 = 0x5EED_CAFE_0222
      mutating func next() -> UInt64 {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return state
      }
      mutating func int(in upperBound: Int) -> Int {
        Int(next() % UInt64(upperBound))
      }
    }

    var rng = SeededRNG()
    let onlineHosts = ["h-a", "h-b", "h-c"]
    let allHosts = ["h-a", "h-b", "h-c", "h-offline"]

    for round in 0..<25 {
      var tasksByHost: [(hostId: String, tasks: [TaskSummary])] = []
      var sessionPool: [(hostId: String, sessionId: String)] = []
      var taskIds: [String] = []
      let sharedSessionId = "s-shared-\(round)"
      let sharedHost = onlineHosts[rng.int(in: onlineHosts.count)]

      for ownerHost in onlineHosts {
        let taskCount = 1 + rng.int(in: 4)
        var tasks: [TaskSummary] = []
        for taskIdx in 0..<taskCount {
          let taskId = "t-\(round)-\(ownerHost)-\(taskIdx)"
          taskIds.append(taskId)
          let stepCount = 1 + rng.int(in: 4)
          var stepsJSON: [JSONValue] = []
          for stepIdx in 0..<stepCount {
            let useShared = rng.int(in: 12) == 0
            let execHost: String? =
              useShared
              ? sharedHost
              : (rng.int(in: 3) == 0 ? nil : allHosts[rng.int(in: allHosts.count)])
            let currentSid =
              useShared ? sharedSessionId : "s-\(round)-\(ownerHost)-\(taskIdx)-\(stepIdx)-cur"
            let resolvedExecHost = execHost ?? ownerHost
            sessionPool.append((resolvedExecHost, currentSid))

            let priorCount = rng.int(in: 3)
            var roundSessionsJSON: [JSONValue] = []
            for rIdx in 0..<priorCount {
              let priorHost: String? = rng.int(in: 2) == 0 ? execHost : allHosts[rng.int(in: allHosts.count)]
              let priorSid = "s-\(round)-\(ownerHost)-\(taskIdx)-\(stepIdx)-r\(rIdx)"
              sessionPool.append((priorHost ?? ownerHost, priorSid))
              var entry: [String: JSONValue] = [
                "roundId": .string("r\(rIdx)"),
                "sessionId": .string(priorSid),
              ]
              if let priorHost { entry["hostId"] = .string(priorHost) }
              roundSessionsJSON.append(.object(entry))
            }

            var stepObj: [String: JSONValue] = [
              "id": .string("step-\(stepIdx)"),
              "name": .string("Step \(stepIdx)"),
              "state": "done",
              "rounds": .int(max(1, priorCount + 1)),
              "agentId": "claude-code",
              "sessionId": .string(currentSid),
            ]
            if let execHost { stepObj["hostId"] = .string(execHost) }
            if !roundSessionsJSON.isEmpty { stepObj["roundSessions"] = .array(roundSessionsJSON) }
            stepsJSON.append(.object(stepObj))
          }

          let taskJSON: JSONValue = [
            "id": .string(taskId),
            "projectPath": "/repo",
            "title": .string("Task \(taskId)"),
            "workflowId": "wf-1",
            "workflowName": "Pipeline",
            "status": "done",
            "steps": .array(stepsJSON),
            "needsYou": false,
            "error": false,
            "running": false,
            "agents": ["claude-code"],
            "archivedAt": rng.int(in: 2) == 0 ? 5_000 : nil,
            "unread": false,
            "createdAt": 1_000,
            "updatedAt": 5_000,
          ]
          tasks.append(try taskJSON.decode())
        }
        tasksByHost.append((hostId: ownerHost, tasks: tasks))
      }

      // Include sessions owned by an offline host (not in tasksByHost), plain sessions, and empty sessionId.
      sessionPool.append(("h-a", "s-owned-by-offline-\(round)"))
      sessionPool.append(("h-offline", "s-plain-\(round)"))
      sessionPool.append(("h-b", ""))

      let index = InboxTaskOwnerIndex(tasksByHost: tasksByHost)
      let hints: [String?] = [
        nil,
        "",
        taskIds.first,
        taskIds.last,
        "t-from-offline-host",
      ]

      for query in sessionPool {
        for hint in hints {
          let indexed = index.resolve(sessionHostId: query.hostId, sessionId: query.sessionId, hintedTaskId: hint)
          let direct = InboxTaskOwner.resolve(
            sessionHostId: query.hostId,
            sessionId: query.sessionId,
            hintedTaskId: hint,
            tasksByHost: tasksByHost
          )
          #expect(indexed == direct)
        }
      }
    }
  }

  @Test func senderThreadsEvaluatesStepSessionsOncePerTaskNotPerMessage() throws {
    var tasksByHost: [(hostId: String, tasks: [TaskSummary])] = []
    var archivedTaskIds: Set<String> = []
    let taskCountPerHost = 6
    let hosts = ["owner-1", "owner-2"]

    for host in hosts {
      var tasks: [TaskSummary] = []
      for i in 0..<taskCountPerHost {
        let taskId = "t-\(host)-\(i)"
        let archived = i % 2 == 0
        if archived { archivedTaskIds.insert("\(host)/\(taskId)") }
        let taskJSON: JSONValue = [
          "id": .string(taskId),
          "projectPath": "/repo",
          "title": .string("Task \(i)"),
          "workflowId": "wf-1",
          "workflowName": "Release",
          "status": "done",
          "steps": [
            [
              "id": "step-1",
              "name": "Remote step",
              "state": "done",
              "rounds": 2,
              "agentId": "claude-code",
              "sessionId": .string("s-\(taskId)-cur"),
              "hostId": "worker",
              "roundSessions": [
                ["roundId": "r1", "sessionId": .string("s-\(taskId)-r1"), "hostId": "worker"]
              ],
            ]
          ],
          "needsYou": false,
          "error": false,
          "running": false,
          "agents": ["claude-code"],
          "archivedAt": archived ? 5_000 : nil,
          "unread": false,
          "createdAt": 1_000,
          "updatedAt": 5_000,
        ]
        tasks.append(try taskJSON.decode())
      }
      tasksByHost.append((hostId: host, tasks: tasks))
    }

    var inboxItems: [AgentInboxItem] = []
    // 48 plain non-task messages + 12 remote-step messages = 60 messages across 12 tasks.
    for i in 0..<48 {
      inboxItems.append(
        AgentInboxItem(
          id: "plain-\(i)",
          sessionId: "s-plain-\(i)",
          sender: AgentInboxSender(kind: .session, id: "s-plain-\(i)"),
          kind: .report,
          renderKind: .question,
          title: "Plain \(i)",
          taskTitle: "Plain",
          createdAt: Double(1_000 + i),
          updatedAt: Double(1_000 + i),
          unread: true,
          status: .open
        )
      )
    }
    for host in hosts {
      for i in 0..<taskCountPerHost {
        let taskId = "t-\(host)-\(i)"
        let sid = i % 2 == 0 ? "s-\(taskId)-r1" : "s-\(taskId)-cur"
        inboxItems.append(
          AgentInboxItem(
            id: "step-\(taskId)",
            sessionId: sid,
            sender: AgentInboxSender(kind: .session, id: sid),
            kind: .handOff,
            renderKind: .question,
            title: "Step \(taskId)",
            taskTitle: "Remote step",
            createdAt: Double(2_000 + i),
            updatedAt: Double(2_000 + i),
            unread: true,
            status: .open
          )
        )
      }
    }

    var state = AgentInboxReducerState()
    state.applyList(hostId: "worker", items: inboxItems, muted: [])

    var stepSessionCalls = 0
    let index = InboxTaskOwnerIndex(tasksByHost: tasksByHost) { task, ownerHostId in
      stepSessionCalls += 1
      return task.stepSessions(on: ownerHostId)
    }
    let lookup: (String, String, String?) -> InboxTaskOwner? = { hostId, sessionId, hint in
      index.resolve(sessionHostId: hostId, sessionId: sessionId, hintedTaskId: hint)
    }
    let isTaskArchived: (String, String) -> Bool = { hostId, taskId in
      archivedTaskIds.contains("\(hostId)/\(taskId)")
    }

    let threads = state.senderThreads(isTaskArchived: isTaskArchived, taskOwnerForSession: lookup)
    let dot = state.tabDot(isTaskArchived: isTaskArchived, taskOwnerForSession: lookup)

    let totalTasks = hosts.count * taskCountPerHost
    let expectedVisibleThreads = 48 + (totalTasks / 2)
    #expect(stepSessionCalls == totalTasks)
    #expect(threads.count == expectedVisibleThreads)
    #expect(dot == .waiting)
  }
}
