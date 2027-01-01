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

  private func botThread(hostId: String, botId: String = "bot-1", sessionId: String) throws -> InboxSenderThread {
    let sender = AgentInboxSender(kind: .bot, id: botId)
    let item = AgentInboxItem(
      id: "msg-\(sessionId)", sessionId: sessionId, botId: botId, sender: sender,
      kind: .report, renderKind: .report, title: "Finished", taskTitle: "Work",
      createdAt: 100, updatedAt: 100, unread: true)
    var state = AgentInboxReducerState()
    state.applyList(hostId: hostId, items: [item], muted: [])
    return try #require(state.senderThread(hostId: hostId, sender: sender))
  }

  private func summary(_ id: String, origin: SessionOrigin, bot: BotSessionRef? = nil) throws -> SessionSummary {
    var obj: JSONObject = [
      "id": .string(id),
      "agentId": .string("codex"),
      "projectPath": .string("/repo"),
      "scratch": .bool(false),
      "status": .string("ready"),
      "attention": .string("none"),
      "permissionCount": .int(0),
      "createdAt": .double(100),
      "updatedAt": .double(100),
      "origin": .string(origin.rawValue),
      "missing": .bool(false),
    ]
    if let bot { obj["bot"] = try JSONValue(encoding: bot) }
    return try JSONValue.object(obj).decode()
  }

  @Test func botWorkOnAnotherComputerOpensItsSessionInsteadOfAMissingBot() throws {
    let thread = try botThread(hostId: "h2", botId: "bot-1", sessionId: "s-work")
    #expect(thread.inboxRoute() == nil)
    let work = try summary(
      "s-work", origin: .botWork, bot: BotSessionRef(botId: "bot-1", role: .work, homeHostId: "h1"))
    var askedHome = false
    let target = thread.botTarget(summary: work, bot: nil) { _ in
      askedHome = true
      return "h1"
    }
    #expect(target == .session(hostId: "h2", sessionId: "s-work"))
    #expect(!askedHome)
  }

  @Test func botWorkOpensItsSessionEvenWhenTheBotExistsOnThatComputer() throws {
    let sameHostThread = try botThread(hostId: "h1", botId: "bot-1", sessionId: "s-work")
    let sameHostWork = try summary("s-work", origin: .botWork, bot: BotSessionRef(botId: "bot-1", role: .work))
    let localBot = BotView(
      id: "bot-1", name: "Bot", handle: "bot", defaultChatId: "main",
      chats: [BotChat(id: "main", kind: .main, sessionId: "s-main")])
    var askedHome = false
    #expect(
      sameHostThread.botTarget(summary: sameHostWork, bot: localBot) { _ in
        askedHome = true
        return "h1"
      } == .session(hostId: "h1", sessionId: "s-work"))
    #expect(!askedHome)

    // Another computer with a same-id Bot must still open the dispatched work session.
    let remoteThread = try botThread(hostId: "h2", botId: "bot-1", sessionId: "s-work")
    let remoteWork = try summary(
      "s-work", origin: .botWork, bot: BotSessionRef(botId: "bot-1", role: .work, homeHostId: "h1"))
    let sameIdBot = BotView(id: "bot-1", name: "Bot", handle: "bot", mainSessionId: "s-work")
    #expect(
      remoteThread.botTarget(summary: remoteWork, bot: sameIdBot) { _ in
        askedHome = true
        return "h1"
      } == .session(hostId: "h2", sessionId: "s-work"))
    #expect(!askedHome)
  }

  @Test func botOwnChatOpensLocalBotIncludingLegacyMainSessionId() throws {
    let thread = try botThread(hostId: "h1", botId: "bot-1", sessionId: "s-chat")
    let modernBot = BotView(
      id: "bot-1", name: "Bot", handle: "bot", defaultChatId: "main",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "s-main"),
        BotChat(id: "side", kind: .user, sessionId: "s-chat"),
      ])
    let mainSummary = try summary("s-chat", origin: .botMain, bot: BotSessionRef(botId: "bot-1", role: .main))
    var askedHome = false
    #expect(
      thread.botTarget(summary: mainSummary, bot: modernBot) { _ in
        askedHome = true
        return nil
      } == .bot(hostId: "h1", botId: "bot-1"))
    #expect(
      thread.botTarget(summary: nil, bot: modernBot) { _ in
        askedHome = true
        return nil
      } == .bot(hostId: "h1", botId: "bot-1"))

    let unlistedThread = try botThread(hostId: "h1", botId: "bot-1", sessionId: "s-unlisted")
    let unlistedMain = try summary("s-unlisted", origin: .botMain, bot: BotSessionRef(botId: "bot-1", role: .main))
    #expect(
      unlistedThread.botTarget(summary: unlistedMain, bot: modernBot) { _ in
        askedHome = true
        return nil
      } == .bot(hostId: "h1", botId: "bot-1"))
    #expect(
      unlistedThread.botTarget(summary: nil, bot: modernBot) { _ in
        askedHome = true
        return nil
      } == .session(hostId: "h1", sessionId: "s-unlisted"))

    let legacyThread = try botThread(hostId: "h1", botId: "bot-1", sessionId: "s-legacy")
    let legacyBot = BotView(id: "bot-1", name: "Bot", handle: "bot", mainSessionId: "s-legacy")
    #expect(
      legacyThread.botTarget(summary: nil, bot: legacyBot) { _ in
        askedHome = true
        return nil
      } == .bot(hostId: "h1", botId: "bot-1"))
    #expect(!askedHome)
  }

  @Test func movedBotMainChatFollowsResolvedHomeHostOrFallsBackToSession() throws {
    let thread = try botThread(hostId: "h2", botId: "bot-1", sessionId: "s-main")
    let movedRef = BotSessionRef(botId: "bot-1", role: .main, homeHostId: "device-h1")
    let movedSummary = try summary("s-main", origin: .botMain, bot: movedRef)

    var seenRef: BotSessionRef?
    let movedTarget = thread.botTarget(summary: movedSummary, bot: nil) { ref in
      seenRef = ref
      return "h1"
    }
    #expect(seenRef == movedRef)
    #expect(movedTarget == .bot(hostId: "h1", botId: "bot-1"))

    let unpairedTarget = thread.botTarget(summary: movedSummary, bot: nil) { _ in nil }
    #expect(unpairedTarget == .session(hostId: "h2", sessionId: "s-main"))

    var askedWhenMissing = false
    let missingTarget = thread.botTarget(summary: nil, bot: nil) { _ in
      askedWhenMissing = true
      return "h1"
    }
    #expect(missingTarget == .session(hostId: "h2", sessionId: "s-main"))
    #expect(!askedWhenMissing)
  }
}
