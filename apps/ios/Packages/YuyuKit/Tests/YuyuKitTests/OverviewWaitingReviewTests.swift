import Foundation
import Testing
import YuyuKit

@Suite struct OverviewWaitingReviewTests {
  private func read(_ path: String) throws -> String {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: root.appending(path: "YuyuCode/" + path), encoding: .utf8)
  }

  @Test func windowsOwnNavigationButShareRequestsAndBotIdentity() throws {
    let model = try read("App/AppModel.swift")
    #expect(model.contains("var requests: RequestStore { core.requests }"))
    #expect(model.contains("navigationTarget._requestSheet"))
    #expect(model.contains("OverviewStore(sharing: root._overviewStore)"))
    #expect(model.contains("overviewStore.discardPendingAnswers(hostId: host.id)"))
    #expect(model.contains("if route == .overview { return showOverview() }"))
    #expect(model.contains("item.sessionId != sessionId"))
    for file in ["Bots/HostBot.swift", "Bots/BotChatActions.swift"] {
      let actions = try read(file)
      #expect(actions.contains("app.sharesCore(with:"))
      #expect(!actions.contains("host.app === app"))
    }
  }

  @Test func freshOverviewGalleriesStartTheirFixtureHostsBeforeStaging() throws {
    let source = try read("Home/HomeGallery.swift")
    let start = try #require(source.range(of: "if let page, inboxModes.contains(page)"))
    let stage = try #require(source.range(of: "stageInbox(app)"))
    let setup = source[start.upperBound..<stage.lowerBound]
    #expect(setup.contains("app.allHosts.forEach { $0.start() }"))
    #expect(!setup.contains("localNetworkNoteShown"))
  }

  @Test func routineGalleryRoutesHaveMatchingMessagesOnTheRightComputer() throws {
    let source = try read("Home/HomeGallery.swift")
    let list = try #require(source.range(of: "private static func galleryAgentInbox("))
    let samples = source[list.upperBound...]
    let todo = try #require(samples.range(of: #"if page == "inbox-todo" && host == "box""#))
    let failure = try #require(samples.range(of: #"if page == "inbox-fail" && host == "mac""#))
    try #require(todo.upperBound < failure.lowerBound)
    let box = samples[todo.upperBound..<failure.lowerBound]
    let mac = samples[failure.upperBound...]
    #expect(box.contains(#""routineId": "r-deps""#))
    #expect(box.contains(#""kind": "hand_off""#))
    #expect(mac.contains(#""routineId": "r-sweep""#))
    #expect(mac.contains(#""kind": "failed""#))
  }

  @Test func sentInboxGalleryClosesTheApprovalUnderTheReply() throws {
    let source = try read("Home/HomeGallery.swift")
    let list = try #require(source.range(of: "private static func galleryAgentInbox("))
    let samples = source[list.upperBound...]
    let report = try #require(samples.range(of: #""id": "msg-report""#))
    let next = try #require(samples.range(of: #""id": "msg-handoff""#))
    let message = samples[report.upperBound..<next.lowerBound]
    #expect(message.contains(#""status": page == "inbox-sent" ? "done" : "open""#))
  }

  @Test func unrelatedInboxSamplesDoNotInheritTheReportPullRequest() throws {
    let source = try read("Home/HomeGallery.swift")
    let list = try #require(source.range(of: "private static func galleryAgentInbox("))
    let samples = source[list.upperBound...]
    let handoff = try #require(samples.range(of: #""id": "msg-handoff""#))
    let pick = try #require(samples.range(of: #""id": "msg-pick""#))
    let merge = try #require(samples.range(of: #""id": "msg-done-merge""#))
    let release = samples[handoff.upperBound..<pick.lowerBound]
    let icons = samples[pick.upperBound..<merge.lowerBound]
    #expect(release.contains(#""sessionId": "g-mobile-release""#))
    #expect(icons.contains(#""sessionId": "g-project-icons""#))
    #expect(!samples.contains("kettu-ios"))
  }

  @Test func inboxBotGalleryCanOpenTheScoutConversation() throws {
    let source = try read("Home/HomeGallery.swift")
    let bots = try read("Bots/BotsGallery.swift")
    #expect(source.contains(#"if page == "inbox-bot" {"#))
    #expect(source.contains("mac.merge(BotsGallery.studio)"))
    #expect(bots.contains(#"bot("b-scout""#))
    #expect(bots.contains(#"chat: "s-scout""#))
    #expect(bots.contains(#"answers["sessions.open#\(id)"] = thread"#))
  }

  private func reviewSource() throws -> String {
    let source = try read("Overview/OverviewView.swift")
    let drawer = try #require(source.range(of: "func reviewKey(in store:"))
    return String(source[drawer.lowerBound...])
  }

  @Test func changesToTheDisplayedHandOffRestartTheTapPause() {
    var item = AgentInboxItem(
      id: "m", sessionId: "s", kind: .handOff, renderKind: .question, title: "Run the checks?",
      taskTitle: "Build", createdAt: 1, updatedAt: 1, unread: true)
    var pause = AnswerPause()
    let displayed = item.answerKey(hostId: "one")
    #expect(pause.holds(displayed))
    pause.settle(displayed)
    item.unread = false
    item.updatedAt = 2
    #expect(!pause.holds(item.answerKey(hostId: "one")))
    #expect(pause.holds(item.answerKey(hostId: "two")))
    item.options = [AgentInboxOption(id: "yes", title: "Run all checks")]
    #expect(pause.holds(item.answerKey(hostId: "one")))
    item.options = nil
    item.title = "Deploy now?"
    #expect(pause.holds(item.answerKey(hostId: "one")))
  }

  @Test func groupedRequestsHaveIndividualReviewPagesAndStableSelection() throws {
    let store = try read("Overview/OverviewStore.swift")
    let drawer = try reviewSource()
    #expect(store.contains("kind: .need(items)"))
    #expect(store.contains("guard case .need(let items) = kind else { return [self] }"))
    #expect(store.contains(#"id: "need:\(item.id)""#))
    #expect(store.contains("kind: .need([item])"))
    #expect(drawer.contains(#"waitingEntries(in: app).flatMap(\.reviewPages)"#))
    #expect(drawer.contains("ids.firstIndex(of: shownId)"))
    #expect(drawer.contains("entries[next].primaryNeed.map"))
  }

  @Test func fullCardsUseTheRequestAnswersAndKeepClippedRequestsInSession() throws {
    let source = try reviewSource()
    #expect(source.contains("request.scrollKey"))
    #expect(!source.contains("request.risk != .safe"))
    #expect(!source.contains("allowsQuickApproval"))
    #expect(source.contains("case .plan(let tool), .questions(let tool):"))
    #expect(source.contains("return AskedSubject(tool).isCut"))
    #expect(source.contains("return request.isMissing"))
    #expect(source.contains(".disabled(!item.host.state.isConnected || app.lock.locked || app.lock.unlocking)"))
    let card = try read("Requests/RequestCard.swift")
    #expect(card.contains("case .permission(let tool): AskedSubject(tool).isIncomplete"))
    #expect(card.contains("wholeRequestKey != request.scrollKey"))
    let choices = try read("Requests/RequestChoices.swift")
    #expect(choices.contains("let onceOnly = destroys || tool.permission?.mustAsk == true"))
    #expect(choices.contains("if onceOnly && option.kind.allows { continue }"))
    let gate = try #require(source.range(of: "needsFullReview(request)"))
    let inline = try #require(source.range(of: "NeedBody(item:"))
    try #require(gate.upperBound < inline.lowerBound)
    #expect(source[gate.upperBound..<inline.lowerBound].contains("action: open"))
    #expect(source.contains(".yuyuProtectedSurface()"))
  }

  @Test func compactReplyCannotBypassTheReceiptOrAnswerAnUnseenOption() throws {
    let source = try reviewSource()
    #expect(source.contains("InboxDetailRoute.message(hostId: thread.hostId, itemId: item.id)"))
    #expect(source.contains(".holdsAnswers(ofCards: [thread.latest.answerKey("))
    #expect(source.contains("canReplyInline(item: item, draft: draft)"))
    #expect(source.contains("item.options?.isEmpty != false"))
    #expect(source.contains("draft.selectedOptionId == nil && draft.suggestion == nil"))
    let action = try #require(source.range(of: "private func handOffReply("))
    let submit = try #require(source.range(of: "await inbox.sendReply("))
    try #require(action.upperBound < submit.lowerBound)
    let guards = source[action.upperBound..<submit.lowerBound]
    #expect(guards.contains("!inbox.isSending("))
    #expect(guards.contains("!inbox.isArchived("))
    #expect(guards.contains("app.host(thread.hostId) === host"))
    #expect(guards.contains("inbox[draft: route] == draft"))
    #expect(guards.contains("current.handOffThread?.latest.answerTarget == item.answerTarget"))
    #expect(source.contains("answer: submission.answer, draft: draft"))
    #expect(!source.contains("answer: .approve"))
    #expect(!source.contains(".didSend("))
  }
}
