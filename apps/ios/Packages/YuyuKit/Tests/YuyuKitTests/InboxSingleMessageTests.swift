import Foundation
import Testing

@testable import YuyuKit

struct InboxSingleMessageTests {
  private func post(
    _ id: String, _ at: Double, sender: AgentInboxSender, kind: AgentInboxKind = .report
  ) -> AgentInboxItem {
    AgentInboxItem(
      id: id, sessionId: "same", sender: sender, kind: kind, renderKind: kind == .report ? .report : .question,
      title: "Title for \(id)", taskTitle: "Task", createdAt: at, updatedAt: at, unread: true,
      options: kind == .report
        ? nil : [AgentInboxOption(id: "a", title: "Keep"), AgentInboxOption(id: "b", title: "Switch")])
  }

  @Test func splitReselectionReadsOnlyTheExplicitlyReopenedReport() async throws {
    let sender = AgentInboxSender(kind: .session, id: "same")
    let older = post("older", 10, sender: sender)
    var report = post("shown", 20, sender: sender)
    report.unread = false
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [older, report])
    let row = try #require(state.senderThread(hostId: "mac", sender: sender))
    let selected = try #require(row.inboxRoute())
    var tracker = InboxDetailReadTracker()
    tracker.didMarkUnread(sender: row.scopedSender, latestItemId: report.id)
    report.unread = true
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: report))
    let detail = try #require(state.detail(for: selected))
    for active in [true, false, true] {
      let reads = tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: active)
      #expect(reads.isEmpty)
    }

    let current = try #require(state.senderThread(hostId: "mac", sender: sender))
    let tapped = try #require(current.inboxRoute())
    #expect(tapped.unreadOnReselection(of: current.messageRoute(for: older), in: current) == nil)
    let item = try #require(tapped.unreadOnReselection(of: selected, in: current))
    var read = report
    read.unread = false
    let recorder = CallRecorder(["agentInbox.markRead": ["item": try JSONValue(encoding: read)]])
    let reply = try await HostClient(channel: recorder).agentInboxMarkRead(id: item.id)
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: reply))
    #expect(recorder.requests.map { $0.params["id"]?.stringValue } == [report.id])
    #expect(state.unreadItems(hostId: "mac").map(\.item.id) == [older.id])
  }

  @Test(arguments: [AgentInboxSenderKind.session, .routine])
  func mutedHandOffReadsOnlyTheOpenedMessage(kind: AgentInboxSenderKind) async throws {
    let sender = AgentInboxSender(kind: kind, id: "same")
    let report = post("report", 10, sender: sender)
    let handOff = post("ask", 20, sender: sender, kind: .handOff)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [report, handOff], muted: [])
    state.setMuted(hostId: "mac", sender: sender, muted: true)
    let row = try #require(state.senderThread(hostId: "mac", sender: sender))
    let route = try #require(row.inboxRoute())
    let detail = try #require(state.detail(for: route))
    #expect(detail.thread.latest == handOff)
    #expect(detail.source == row)
    #expect(detail.otherMessages == [report])

    var confirmed = handOff
    confirmed.unread = false
    let recorder = CallRecorder(["agentInbox.markRead": ["item": try JSONValue(encoding: confirmed)]])
    let client = HostClient(channel: recorder)
    var tracker = InboxDetailReadTracker()
    for read in tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: true) {
      state.markRead(read)
      try await client.agentInboxMarkRead(id: read.item.id)
    }
    #expect(recorder.requests.map { $0.params["id"]?.stringValue } == [handOff.id])
    #expect(state.items["mac/ask"]?.item.unread == false)
    #expect(state.items["mac/report"]?.item.unread == true)

    let incoming = post("incoming", 30, sender: sender)
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: incoming))
    let shown = try #require(state.detail(for: route))
    #expect(shown.thread.latest.id == handOff.id)
    #expect(shown.otherMessages == [incoming, report])
    let reads = tracker.automaticReads(thread: shown.thread, isPageVisible: true, isAppForeground: true)
    #expect(reads.isEmpty)
    let history = try #require(state.detail(for: row.messageRoute(for: report)))
    let next = tracker.automaticReads(thread: history.thread, isPageVisible: true, isAppForeground: true)
    #expect(next.map(\.item.id) == [report.id])
  }

  @Test(arguments: [AgentInboxSenderKind.session, .routine])
  func latestReportAndOpenChoiceEachReadOneMessage(kind: AgentInboxSenderKind) throws {
    let sender = AgentInboxSender(kind: kind, id: "same")
    var handOff = post("ask", 10, sender: sender, kind: .handOff)
    handOff.laterAt = 100
    let choice = post("choice", 5, sender: sender, kind: .defaultChosen)
    let older = post("older", 20, sender: sender)
    let latest = post("latest", 30, sender: sender)
    for (items, expected) in [
      ([older, latest], latest), ([handOff, older, latest], latest), ([choice, handOff, older, latest], choice),
    ] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "mac", items: items, muted: [])
      let row = try #require(state.senderThread(hostId: "mac", sender: sender))
      let route = try #require(row.inboxRoute(nowMs: 90))
      let detail = try #require(state.detail(for: route))
      var tracker = InboxDetailReadTracker()
      let reads = tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: true)
      #expect(reads.map(\.item.id) == [expected.id])
      for read in reads { state.markRead(read) }
      #expect(state.senderThread(hostId: "mac", sender: sender)?.indicator(nowMs: 90) == .unread)
      if items.contains(handOff) {
        #expect(row.inboxRoute(nowMs: 100) == row.messageRoute(for: handOff))
      }
    }
  }
}
