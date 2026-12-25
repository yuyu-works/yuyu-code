import Foundation
import Testing

@testable import YuyuKit

@Suite("BotTargetHandoff", .serialized)
struct BotTargetHandoffTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  @Test func decodesHandoffDisallowsInlineApprovalAndFormatsTitles() async throws {
    let entry = ThreadEntry(json: [
      "kind": "bot_target_access",
      "id": "bta:1",
      "botId": "b1",
      "botName": "Triage",
      "botHandle": "triage",
      "hostName": "MacBook",
      "requestedProjectPath": "/Users/alice/app",
      "requestedProjectName": "app",
      "reason": "Needs deployment expertise",
      "level": "commands",
      "handoff": [
        "botId": "b2",
        "name": "Deployer",
        "handle": "deployer",
        "text": "Deploy release 2.4 to staging and verify health checks.",
      ],
      "expiresAt": 1_700_000_000_000,
      "outcome": nil,
    ])
    guard case .botTargetAccess(let ask) = entry else {
      Issue.record("Expected botTargetAccess entry")
      return
    }
    let handoff = try #require(ask.handoff)
    #expect(handoff.botId == "b2" && handoff.name == "Deployer" && handoff.handle == "deployer")
    #expect(handoff.text == "Deploy release 2.4 to staging and verify health checks.")
    #expect(ask.isHandoff)
    #expect(!ask.canPromoteLocalFolderToProject)
    // Even with a named project path, a handoff cannot be approved inline from summary pages.
    #expect(!BotTargetAccessCopy.allowsInlineApproval(ask))

    await ShownLanguageTestGate.withLanguage("en") {
      #expect(BotTargetAccessCopy.cardTitle(for: ask, level: .commands) == "Hand this job to Deployer?")
      #expect(BotTargetAccessCopy.askTitle(for: ask, level: .commands) == "Hand off to Deployer")
      #expect(BotTargetAccessCopy.placeLine(for: ask) == "Deployer (@deployer)")
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(BotTargetAccessCopy.cardTitle(for: ask, level: .commands) == "把这项任务转交给 Deployer？")
      #expect(BotTargetAccessCopy.askTitle(for: ask, level: .commands) == "转交给 Deployer")
    }
  }

  @Test func handoffViewsRenderFoldGatedTextAndOfferOnlyAllowOnceAndDeny() throws {
    let choices = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestChoices.swift"),
      encoding: .utf8)
    let btStart = try #require(choices.range(of: "case .botTargetAccess(let e):")).lowerBound
    let regStart = try #require(choices.range(of: "if e.registerProjectOnly")).lowerBound
    let handoffBranch = String(choices[btStart..<regStart])
    #expect(handoffBranch.contains("if e.handoff != nil"))
    #expect(handoffBranch.contains("answer(.allowOnce)"))
    #expect(!handoffBranch.contains("answer(.allowPermanent"))

    let requestCard = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestCard.swift"),
      encoding: .utf8)
    #expect(requestCard.contains("bot-handoff-text:\\(e.id)"))

    let botCards = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotThreadCardsV2.swift"),
      encoding: .utf8)
    let cardStart = try #require(botCards.range(of: "struct BotTargetAccessCard:")).lowerBound
    let lineStart = try #require(botCards.range(of: "struct BotTargetAccessLine:")).lowerBound
    let cardSlice = String(botCards[cardStart..<lineStart])
    #expect(cardSlice.contains("bot-handoff-text:\\(entry.id)"))
    #expect(cardSlice.contains("if decision != .decline, foldGate.revealIfFolded() { return }"))
  }
}
