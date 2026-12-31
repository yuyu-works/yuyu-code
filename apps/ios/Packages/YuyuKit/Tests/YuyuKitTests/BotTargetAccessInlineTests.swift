import Foundation
import Testing

@testable import YuyuKit

@Suite("BotTargetAccessInline")
struct BotTargetAccessInlineTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  private func makeEntry(
    path: String? = "/Users/alice/app",
    name: String? = "app",
    registerProjectOnly: Bool = false,
    level: BotGrantLevel = .commands
  ) -> BotTargetAccessEntry {
    BotTargetAccessEntry(
      id: "e1", botId: "b1", botName: "Cody", botHandle: "cody",
      hostName: "MacBook", requestedProjectPath: path, requestedProjectName: name,
      registerProjectOnly: registerProjectOnly, reason: "Check logs", level: level)
  }

  @Test func allowsInlineApprovalOnlyForScopedNonRegisterProjectRequests() {
    let scoped = makeEntry(path: "/Users/alice/app", name: "app", registerProjectOnly: false)
    #expect(BotTargetAccessCopy.allowsInlineApproval(scoped))

    let entireNil = makeEntry(path: nil, name: nil, registerProjectOnly: false)
    #expect(!BotTargetAccessCopy.allowsInlineApproval(entireNil))

    let entireBlank = makeEntry(path: "   ", name: nil, registerProjectOnly: false)
    #expect(!BotTargetAccessCopy.allowsInlineApproval(entireBlank))

    let registerOnly = makeEntry(path: "/Users/alice/app", name: "app", registerProjectOnly: true)
    #expect(!BotTargetAccessCopy.allowsInlineApproval(registerOnly))
  }

  @Test func botAccessPagesShowsFullPathAndChoicesWithoutUnconditionalPermanentAllow() throws {
    let source = try read("YuyuCode/Bots/BotAccessPages.swift")

    let answerStart = try #require(source.range(of: "private func answer(")).lowerBound
    let openChatStart = try #require(source.range(of: "private func openChat(")).lowerBound
    let answerBody = String(source[answerStart..<openChatStart])
    #expect(answerBody.contains("BotTargetAccessCopy.allowsInlineApproval(entry)"))
    #expect(answerBody.contains("projectMode: .selectedProjects"))
    #expect(!answerBody.contains(".allProjects"))
    #expect(!answerBody.contains("decision: .allowPermanent"))

    let placeAskStart = try #require(source.range(of: "private struct BotPlaceAsk:")).lowerBound
    let addPlacesStart = try #require(source.range(of: "struct BotAddPlacesDrawer:")).lowerBound
    let placeAskBody = String(source[placeAskStart..<addPlacesStart])
    #expect(placeAskBody.contains("BotTargetAccessCopy.allowsInlineApproval(entry)"))
    #expect(placeAskBody.contains("BotTargetAccessCopy.cardTitle("))
    #expect(placeAskBody.contains("BotTargetAccessCopy.placeLine("))
    #expect(placeAskBody.contains("BotTargetAccessCopy.permanentAllowTitle("))
    #expect(placeAskBody.contains("AgentWords(words: [entry.reason])"))
    #expect(placeAskBody.contains("answer(.allowOnce, chosen, nil)"))
    #expect(placeAskBody.contains("answer(.allowPermanent, chosen, preview)"))
    #expect(placeAskBody.contains("Review in chat"))
    #expect(placeAskBody.contains("openChat()"))
  }

  @Test func botTasksBoardShowsFullPathReasonAndGatesEntireComputerAndRegisterProject() throws {
    let source = try read("YuyuCode/Bots/BotTasksView.swift")

    let waitingStart = try #require(source.range(of: "private func waitingCard(")).lowerBound
    let answersStart = try #require(source.range(of: "@ViewBuilder private func answers(")).lowerBound
    let waitingBody = String(source[waitingStart..<answersStart])
    #expect(waitingBody.contains("BotTargetAccessCopy.placeLine(for: entry)"))
    #expect(waitingBody.contains("AgentWords(words: [entry.reason])"))

    let grantStart = try #require(source.range(of: "private func grantCard(")).lowerBound
    let replyStart = try #require(source.range(of: "private func replyCard(")).lowerBound
    let grantBody = String(source[grantStart..<replyStart])
    #expect(grantBody.contains("BotTargetAccessCopy.cardTitle("))
    #expect(grantBody.contains("BotTargetAccessCopy.placeLine(for: entry)"))
    #expect(grantBody.contains("AgentWords(words: [entry.reason])"))
    #expect(grantBody.contains("BotTargetAccessCopy.allowsInlineApproval(entry)"))
  }

  @Test func bothAnswerPathsUseTheReviewedTarget() throws {
    let thread = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let host = try read("YuyuCode/App/HostModel.swift")
    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    let answerer = try read("YuyuCode/Requests/RequestAnswerer.swift")
    #expect(thread.contains("reviewed: entry"))
    #expect(thread.contains("current == entry"))
    #expect(host.contains("reviewed: reviewed"))
    #expect(choices.contains("source.reviewing(self)"))
    #expect(answerer.contains("reviewed: reviewedTarget"))
    #expect(answerer.contains("currentRequest?(openId) == reviewed"))
    #expect(answerer.contains("botTargetLevels[entry]"))
    for file in ["Requests/RequestCard", "Requests/RequestDock", "Bots/BotThreadCardsV2", "Bots/BotTasksView", "Bots/BotAccessPages"] {
      let source = try read("YuyuCode/\(file).swift")
      #expect(source.contains("BotProjectGrantNote(preview: preview)"))
      #expect(source.contains("preview: preview"))
    }
    #expect(choices.contains("preview: BotTargetGrantPreview? = nil"))
  }

  @Test func registerProjectAndPromoteNameGrantLevelAndGuardFullAccess() throws {
    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    let targetStart = try #require(choices.range(of: "case .botTargetAccess(let e):")).lowerBound
    let sshStart = try #require(choices.range(of: "case .botSshAccess(let e):")).lowerBound
    let targetBody = String(choices[targetStart..<sshStart])
    let thread = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let pages = try read("YuyuCode/Bots/BotAccessPages.swift")
    for (body, choice) in [(targetBody, "level"), (thread, "chosenLevel")] {
      #expect(body.contains("let projectLevel = preview?.level ?? \(choice)"))
      #expect(body.contains("Register (\\(BotV2Labels.grantLevelTitle(projectLevel)))"))
      #expect(body.contains("Add as project & always allow (\\(BotV2Labels.grantLevelTitle(projectLevel)))"))
      #expect(body.contains("level: \(choice), preview: preview)"))
    }
    #expect(pages.contains("permanentAllowTitle(for: entry, level: chosen, preview: preview)"))
    #expect(thread.contains("let reviewedLevel = chosenLevel"))
    #expect(thread.contains("level: decision == .decline ? nil : reviewedLevel"))
    #expect(targetBody.contains("projectPaths: paths, level: level, registerProject: register"))
    #expect(thread.contains("let choosesFullAccess = chosenLevel == .full"))

    let requestCard = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("if e.registerProjectOnly || levels.count <= 1"))

    let answerer = try read("YuyuCode/Requests/RequestAnswerer.swift")
    let btStart = try #require(answerer.range(of: "func botTargetAccess(")).lowerBound
    let bsStart = try #require(answerer.range(of: "func botSshAccess(")).lowerBound
    #expect(answerer[btStart..<bsStart].contains("choosesFullAccess: decision != .decline && level == .full"))
  }
}
