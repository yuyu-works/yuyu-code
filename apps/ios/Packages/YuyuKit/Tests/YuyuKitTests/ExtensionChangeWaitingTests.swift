import Foundation
import Testing

@testable import YuyuKit

@Suite("ExtensionChangeWaiting")
struct ExtensionChangeWaitingTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private let sampleInstall: JSONValue = [
    "kind": "plugin", "name": "fmt", "title": "Formatter", "trust": "official",
    "sourceKind": "kettu", "sourceLabel": "@yuyu/fmt", "runtimeTier": 1,
  ]

  private func makeEntry(outcome: JSONValue = .null, device: JSONValue? = nil) throws -> ThreadEntry {
    var json: JSONObject = [
      "kind": "extension_change",
      "id": "e:42",
      "action": "install",
      "install": sampleInstall,
      "items": [],
      "restore": nil,
      "expiresAt": 1_700_000_600_000,
      "outcome": outcome,
    ]
    if let device { json["device"] = device }
    return ThreadEntry(json: json)
  }

  @Test func stopsWaitingOnceAnsweredOnAnotherDeviceEvenBeforeOutcomeArrives() throws {
    let waitingEntry = try makeEntry(outcome: .null, device: nil)
    guard case .extensionChange(let waiting) = waitingEntry else {
      Issue.record("Expected waiting extensionChange")
      return
    }
    #expect(waiting.waits)
    let waitingRows = InboxRequestRow.rows(entries: [waitingEntry], askedAt: nil, suggestions: nil, fallbackAskedAt: 1)
    #expect(waitingRows.map(\.entryId) == ["e:42"])

    // Answered on another paired device: `device` is set before async install writes `outcome`.
    let answeredElsewhereEntry = try makeEntry(
      outcome: .null,
      device: ["id": "d2", "name": "iPad"])
    guard case .extensionChange(let answeredElsewhere) = answeredElsewhereEntry else {
      Issue.record("Expected answered extensionChange")
      return
    }
    #expect(answeredElsewhere.outcome == nil)
    #expect(answeredElsewhere.device != nil)
    #expect(!answeredElsewhere.waits)
    let afterRows = InboxRequestRow.rows(
      entries: [answeredElsewhereEntry], askedAt: nil, suggestions: nil, fallbackAskedAt: 1)
    #expect(afterRows.isEmpty)

    // Settled with outcome.
    let doneEntry = try makeEntry(outcome: ["kind": "done"], device: nil)
    guard case .extensionChange(let done) = doneEntry else {
      Issue.record("Expected settled extensionChange")
      return
    }
    #expect(!done.waits)
  }

  @Test func openRequestAndEntryViewsCheckExtensionChangeWaits() throws {
    let openRequest = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/OpenRequest.swift"),
      encoding: .utf8)
    #expect(openRequest.contains("case .extensionChange(let e) where e.waits: self = .extensionChange(e)"))
    #expect(!openRequest.contains("case .extensionChange(let e) where e.outcome == nil"))

    let entryViews = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/EntryViews.swift"),
      encoding: .utf8)
    #expect(!entryViews.contains("case .extensionChange(let entry): ExtensionChangeCard(entry: entry, model: model)"))
    #expect(entryViews.contains("if entry.waits {\n        ExtensionChangeCard("))
    #expect(entryViews.contains("case .extensionChange(let change) where change.waits: return .approval"))
  }
}
