import Testing

@testable import YuyuKit

@Suite struct ExtensionChangeTests {
  @Test func decodesExtensionInstall() throws {
    let entry = ThreadEntry(json: [
      "id": "e1", "kind": "extension_change", "action": "install", "expiresAt": 12345,
      "install": [
        "kind": "plugin", "name": "lint", "title": "Lint", "sourceKind": "github",
        "sourceLabel": "github.com/example/lint", "trust": "external", "risk": "high",
        "runtimeTier": 3, "version": "1.2.3",
      ],
      "items": [], "outcome": .null,
    ])
    guard case .extensionChange(let change) = entry else { Issue.record("Unsupported extension install"); return }
    #expect(change.install?.sourceLabel == "github.com/example/lint")
    #expect(change.install?.version == "1.2.3")
    #expect(change.install?.runtimeTier == 3)
    let rows = InboxRequestRow.rows(entries: [entry], askedAt: nil, suggestions: nil, fallbackAskedAt: 1)
    #expect(rows.map(\.entryId) == ["e1"])
    #expect(rows.first?.isBatchEligible == false)
  }

  @Test func switchOutcomes() {
    var json: JSONObject = [
      "id": "e2", "kind": "extension_change", "action": "switch", "expiresAt": 12345, "install": .null,
      "items": [
        ["kind": "plugin", "id": "p", "title": "Lint", "field": "enabled", "from": false, "to": true],
        ["kind": "theme", "id": "t", "title": "Nord", "field": "theme", "from": "Light", "to": "Nord"],
      ], "outcome": .null,
    ]
    guard case .extensionChange(let change) = ThreadEntry(json: json) else {
      Issue.record("Unsupported switch"); return
    }
    #expect(change.waits)
    #expect(change.items.map(\.to) == [.flag(true), .text("Nord")])
    json["device"] = ["id": "d", "name": "Phone"]
    if case .extensionChange(let accepted) = ThreadEntry(json: json) { #expect(!accepted.waits) }
    json["device"] = nil
    for kind in ["done", "declined", "expired", "ended", "failed"] {
      json["outcome"] = ["kind": .string(kind), "undone": .bool(kind == "done"), "message": "Error"]
      guard case .extensionChange(let settled) = ThreadEntry(json: json) else {
        Issue.record("Unsupported outcome"); return
      }
      #expect(!settled.waits)
      #expect(settled.outcome?.kind.rawValue == kind)
      #expect(settled.outcome?.undone == (kind == "done"))
    }
    json["outcome"] = nil
    if case .extensionChange = ThreadEntry(json: json) { Issue.record("Missing outcome offered for approval") }
  }

  @Test(arguments: [ExtensionChangeEntry.Decision.confirm, .decline])
  func answersExtensionChange(_ decision: ExtensionChangeEntry.Decision) async throws {
    let calls = CallRecorder()
    try await HostClient(channel: calls).answerExtensionChange("s", entryId: "e1", decision: decision)
    #expect(calls.last?.method == "market.answerExtensionChange")
    #expect(calls.last?.params["sessionId"] == "s")
    #expect(calls.last?.params["entryId"] == "e1")
    #expect(calls.last?.params["decision"] == .string(decision.rawValue))
  }
}
