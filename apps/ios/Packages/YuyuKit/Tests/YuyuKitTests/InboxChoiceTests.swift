import Testing

@testable import YuyuKit

struct InboxChoiceTests {
  private let bot = AgentInboxSender(kind: .bot, id: "helper")
  private let options = [
    AgentInboxOption(id: "a", title: "Keep", recommended: true),
    AgentInboxOption(id: "b", title: "Switch"),
  ]

  private func post(
    _ id: String, _ at: Double, kind: AgentInboxKind = .report, options: [AgentInboxOption]? = nil,
    status: AgentInboxStatus = .open
  ) -> AgentInboxItem {
    AgentInboxItem(
      id: id, sessionId: "session-\(id)", botId: bot.id, sender: bot, kind: kind,
      renderKind: kind == .defaultChosen ? .pick : (options == nil ? .report : .decision), title: id, taskTitle: "Task",
      createdAt: at, updatedAt: at, unread: true, status: status, options: options)
  }

  @Test func plainReportsAndCompletedChoicesOpenChat() throws {
    let report = post("report", 10)
    let done = post("done", 5, kind: .defaultChosen, options: options, status: .done)
    for posts in [[report], [report, done], [post("failed", 30, kind: .failed, options: [])]] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "mac", items: posts, muted: [])
      let row = try #require(state.senderThread(hostId: "mac", sender: bot))
      #expect(row.opensBotPage)
      #expect(row.inboxRoute() == nil)
    }
  }

  @Test(arguments: [AgentInboxKind.defaultChosen, .failed, .report])
  func openChoicesStayReachableAcrossReportsAndMute(kind: AgentInboxKind) throws {
    let choice = post("pick", 20, kind: kind, options: options)
    for report in [post("earlier", 10), post("later", 30)] {
      for muted in [false, true] {
        var state = AgentInboxReducerState()
        state.applyList(hostId: "mac", items: [choice, report], muted: muted ? [bot] : [])
        let row = try #require(state.senderThread(hostId: "mac", sender: bot))
        #expect(!row.opensBotPage)
        #expect(!row.hasWaitingHandOff)
        #expect(row.indicator(nowMs: 50) == (muted ? .none : .unread))
        let route = try #require(row.inboxRoute())
        #expect(route == .message(hostId: "mac", itemId: choice.id, sessionId: choice.sessionId, fromSender: bot))
        let detail = try #require(state.detail(for: route))
        #expect(detail.thread.allItems == [choice])
        #expect(detail.otherMessages == [report])
        var tracker = InboxDetailReadTracker()
        let reads = tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: true)
        #expect(reads.map(\.item.id) == [choice.id])
        for read in reads { state.markRead(read) }
        #expect(state.items["mac/\(choice.id)"]?.item.unread == false)
        #expect(state.items["mac/\(report.id)"]?.item.unread == true)
        #expect(state.senderThread(hostId: "mac", sender: bot)?.inboxRoute() == route)
      }
    }
  }

  @Test func waitingHandOffComesFirstThenTheLatestOpenChoice() throws {
    var handOff = post("help", 10, kind: .handOff)
    let first = post("first", 20, kind: .defaultChosen, options: options)
    let last = post("last", 30, kind: .failed, options: options)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, handOff, last], muted: [])
    let row = try #require(state.senderThread(hostId: "mac", sender: bot))
    #expect(row.inboxRoute() == row.messageRoute(for: handOff))
    handOff.status = .done
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: handOff))
    let updated = try #require(state.senderThread(hostId: "mac", sender: bot))
    #expect(updated.inboxRoute() == updated.messageRoute(for: last))
  }

  @Test(arguments: [false, true])
  func deferredOrMutedHandOffWithOptionsRespectsTheWaitingRule(muted: Bool) throws {
    var handOff = post("ask", 10, kind: .handOff, options: options)
    if !muted { handOff.laterAt = 100 }
    let report = post("report", 20)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [handOff, report], muted: muted ? [bot] : [])
    let row = try #require(state.senderThread(hostId: "mac", sender: bot))
    var tracker = InboxDetailReadTracker()
    for (now, expected) in [(90.0, report), (100.0, muted ? report : handOff)] {
      let route = try #require(row.inboxRoute(nowMs: now))
      #expect(route == row.messageRoute(for: expected))
      let detail = try #require(state.detail(for: route))
      let reads = tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: true)
      #expect(reads.map(\.item.id) == (muted && now == 100 ? [] : [expected.id]))
      for read in reads { state.markRead(read) }
    }
  }

  @Test(arguments: ["a", "b"], ["", "  Add details  "])
  func approvalSubmitsTheSelectedChoiceOnce(option: String, note: String) async throws {
    var choice = post("pick", 20, kind: .defaultChosen, options: options)
    choice.renderKind = .approval
    var draft = InboxReplyDraft()
    draft.selectedOptionId = "b"
    if option == "a" { draft.selectedOptionId = "a" }
    draft.text = note
    let submission = AgentInboxApprovalSubmission.resolve(
      action: .primary, note: draft.reply, selectedOption: draft.activeOption(for: choice))
    #expect(submission.sendsReply)
    #expect(submission.consumesNote == !note.isEmpty)
    let recorder = CallRecorder(["agentInbox.answer": ["item": try JSONValue(encoding: choice)]])
    _ = try await HostClient(channel: recorder).agentInboxAnswer(
      id: choice.id, answer: submission.answer, label: submission.label?.rawValue)
    #expect(recorder.requests.map(\.method) == ["agentInbox.answer"])
    let expected: JSONValue =
      note.isEmpty ? ["option": .string(option)] : ["option": .string(option), "text": "Add details"]
    #expect(recorder.requests.first?.params["answer"] == expected)
    #expect(recorder.requests.first?.params["label"] == nil)
  }

  @Test func plainApprovalStillApprovesUnlessThereIsAReply() {
    let approve = AgentInboxApprovalSubmission.resolve(action: .primary, note: "  ")
    #expect(!approve.sendsReply)
    #expect(approve.answer == .approve)
    let note = AgentInboxApprovalSubmission.resolve(action: .primary, note: "Details")
    #expect(note.sendsReply)
    #expect(note.answer == .reply(option: nil, text: "Details"))
    let decline = AgentInboxApprovalSubmission.resolve(action: .decline, note: "Details", selectedOption: options[1])
    #expect(!decline.sendsReply)
    #expect(decline.answer == .decline)
  }

  @Test(arguments: ["a", "b"])
  func answerTargetsTheOpenedChoiceOnce(option: String) async throws {
    var choice = post("pick", 20, kind: .defaultChosen, options: options)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [choice], muted: [])
    let row = try #require(state.senderThread(hostId: "mac", sender: bot))
    let route = try #require(row.inboxRoute())
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: post("new", 30)))
    let item = try #require(state.detail(for: route)?.thread.latest)
    var draft = InboxReplyDraft()
    #expect(draft.activeOption(for: item)?.id == "a")
    draft.selectedOptionId = "b"
    if option == "a" { draft.selectedOptionId = "a" }
    let answer = AgentInboxAnswer.reply(option: draft.activeOption(for: item)?.id, text: nil)
    let token = state.beginReply(hostId: "mac", item: item)
    let active = try #require(token)
    let duplicate = state.beginReply(hostId: "mac", item: item)
    #expect(duplicate == nil)
    choice.status = .done
    choice.done = AgentInboxDone(answer: answer, at: 40)
    let recorder = CallRecorder(["agentInbox.answer": ["item": try JSONValue(encoding: choice)]])
    let result = try await HostClient(channel: recorder).agentInboxAnswer(id: item.id, answer: answer)
    let settled = state.settleAnswer(hostId: "mac", token: active, submitted: item, answer: answer, result: result)
    #expect(settled)
    state.finishReply(hostId: "mac", itemId: item.id, token: active)
    #expect(state.senderThread(hostId: "mac", sender: bot)?.opensBotPage == true)
    #expect(recorder.requests.map(\.method) == ["agentInbox.answer"])
    #expect(recorder.requests.first?.params["id"] == "pick")
    #expect(recorder.requests.first?.params["answer"] == ["option": .string(option)])
  }
}
