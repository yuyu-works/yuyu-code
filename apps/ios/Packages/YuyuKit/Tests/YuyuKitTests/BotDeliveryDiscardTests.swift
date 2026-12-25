import Foundation
import Testing

@testable import YuyuKit

@Suite("BotDeliveryDiscard")
struct BotDeliveryDiscardTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func inspection(_ more: JSONObject = [:]) throws -> WorktreeInspection {
    let base: JSONObject = [
      "exists": true, "branchExists": true, "head": "a1", "uncommitted": 0, "unpushed": 0, "merged": false,
      "checkout": "a1",
    ]
    return try JSONValue.object(base.merging(more) { $1 }).decode()
  }

  @Test func unreadableInspectionRequiresPlainConfirmation() {
    #expect(BotDeliveryDiscardDecision.decide(nil) == .confirmPlain)
  }

  @Test func olderHostWithoutLossBreakdownRequiresPlainConfirmation() throws {
    let olderClean: WorktreeInspection = try JSONValue.object([
      "exists": true, "branchExists": true, "head": "a1", "uncommitted": 0, "unpushed": 0, "merged": false,
    ]).decode()
    #expect(!olderClean.saysWhatIsLost)
    #expect(BotDeliveryDiscardDecision.decide(olderClean) == .confirmPlain)

    let olderDirty: WorktreeInspection = try JSONValue.object([
      "exists": true, "branchExists": true, "head": "a1", "uncommitted": 2, "unpushed": 1, "merged": false,
    ]).decode()
    #expect(!olderDirty.saysWhatIsLost)
    #expect(BotDeliveryDiscardDecision.decide(olderDirty) == .confirmPlain)
  }

  @Test func newerHostWithUncommittedFilesListsLosses() throws {
    let dirty = try inspection(["uncommitted": 3])
    #expect(BotDeliveryDiscardDecision.decide(dirty) == .listLosses(dirty))
  }

  @Test func newerHostWithUnpushedCommitsListsLosses() throws {
    let unpushed = try inspection([
      "unpushed": 2, "merged": false, "commits": [["oid": "a1", "subject": "Local work"]],
    ])
    #expect(BotDeliveryDiscardDecision.decide(unpushed) == .listLosses(unpushed))
  }

  @Test func newerHostWithNothingToLoseSendsDirectly() throws {
    let clean = try inspection()
    #expect(BotDeliveryDiscardDecision.decide(clean) == .sendDirectly)

    let merged = try inspection(["unpushed": 2, "merged": true])
    #expect(BotDeliveryDiscardDecision.decide(merged) == .sendDirectly)
  }

  @Test func discardOnlyCallsDeliveryActionOnSendDirectlyOrAfterConfirmation() throws {
    let source = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotDeliveryAnswer.swift"),
      encoding: .utf8)

    let sendStart = try #require(source.range(of: "func send(")).lowerBound
    let confirmStart = try #require(source.range(of: "func confirmPlainDiscard(")).lowerBound
    let sendBody = String(source[sendStart..<confirmStart])

    #expect(sendBody.contains("BotDeliveryDiscardDecision.decide("))
    #expect(sendBody.contains("case .listLosses("))
    #expect(sendBody.contains("case .confirmPlain:"))
    #expect(sendBody.contains("case .sendDirectly:"))

    // Both `.listLosses` and `.confirmPlain` must return before reaching `deliver(`.
    let listStart = try #require(sendBody.range(of: "case .listLosses(")).lowerBound
    let plainStart = try #require(sendBody.range(of: "case .confirmPlain:")).lowerBound
    let directStart = try #require(sendBody.range(of: "case .sendDirectly:")).lowerBound
    #expect(sendBody[listStart..<plainStart].contains("return"))
    #expect(sendBody[plainStart..<directStart].contains("return"))
    #expect(sendBody[plainStart..<directStart].contains("confirmingDiscard = true"))
    #expect(!sendBody[plainStart..<directStart].contains("botDeliveryAction"))

    // The modifier hosts the plain alert and clears it when settled elsewhere.
    let modifierStart = try #require(source.range(of: "func deliveryAnswer(")).lowerBound
    let modifierBody = String(source[modifierStart...])
    #expect(modifierBody.contains("\"Discard this change?\", tableName: \"Yuyu\""))
    #expect(modifierBody.contains("answer.confirmPlainDiscard()"))
    #expect(modifierBody.contains("answer.cancelPlainDiscard()"))
  }
}
