import Foundation
import Testing

@testable import YuyuKit

/// Verifies RoutineChangeEntry decoding of `readRoots` and `hold.outside`, Full access `.risky`
/// classification, and that Home's `RequestCard` renders `RoutineChangeDock` with full permission
/// fields, `readRoots`, and outside-message notices.
struct RoutineChangeCardTests {
  private static func repoFile(_ relative: String) throws -> String {
    let here = URL(fileURLWithPath: #filePath)
    let iosRoot = here
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    return try String(contentsOf: iosRoot.appendingPathComponent(relative), encoding: .utf8)
  }

  @Test func decodesReadRootsAndOutsideHoldAndClassifiesRisk() throws {
    let rawJSON = """
    {
      "kind": "routine_change",
      "id": "rc-1",
      "action": "create",
      "routineId": null,
      "routine": {
        "name": "Nightly sync",
        "prompt": "Check release notes",
        "schedule": { "kind": "every", "minutes": 60, "from": 1700000000000 },
        "projectPath": "/Users/dev/app",
        "readRoots": ["/Users/dev/shared-docs", "  /Users/dev/secrets-ref  ", ""],
        "agentId": "claude-code",
        "model": "Opus",
        "effort": "high",
        "scope": { "level": "commands", "web": true },
        "permissionMode": "full-access",
        "allowSubsessions": true,
        "timeLimitMinutes": 60,
        "enabled": true
      },
      "before": null,
      "sessions": null,
      "hold": { "outside": true, "level": "read" },
      "expiresAt": 1700003600000,
      "outcome": null,
      "after": null
    }
    """
    let value = try JSONDecoder().decode(JSONValue.self, from: Data(rawJSON.utf8))
    guard case .object(let obj) = value, case .routineChange(let entry) = ThreadEntry(json: obj) else {
      Issue.record("Expected decoded routine_change entry")
      return
    }
    #expect(entry.routine.normalizedReadRoots == ["/Users/dev/shared-docs", "/Users/dev/secrets-ref"])
    #expect(entry.hold?.outside == true)
    #expect(entry.hold?.level == .read)
    #expect(entry.isOutsideHold)
    #expect(entry.grantsFullAccess)
    #expect(entry.approvalRisk == .risky)

    var standard = entry
    standard.routine.permissionMode = .ask
    standard.hold = RoutineChangeEntry.Hold(outside: false, level: .write)
    #expect(!standard.isOutsideHold)
    #expect(!standard.grantsFullAccess)
    #expect(standard.approvalRisk == .safe)

    var deleting = entry
    deleting.action = .delete
    #expect(!deleting.grantsFullAccess)
    #expect(deleting.approvalRisk == .destructive)
  }

  @Test func homeRequestCardUsesRoutineChangeDockWithRiskReadRootsAndOutsideNotice() throws {
    let requestCard = try Self.repoFile("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("case .routineChange(let e): e.approvalRisk"))
    let routineRange = try #require(requestCard.range(of: "private func routine(_ e: RoutineChangeEntry)"))
    let fileAccessRange = try #require(
      requestCard.range(of: "private func fileAccess(", range: routineRange.upperBound..<requestCard.endIndex))
    let routineBody = String(requestCard[routineRange.lowerBound..<fileAccessRange.lowerBound])
    #expect(routineBody.contains("RoutineChangeDock(entry: e, host: host)"))

    let routineCards = try Self.repoFile("YuyuCode/Routines/RoutineChangeCards.swift")
    #expect(routineCards.contains("case readRoots"))
    #expect(routineCards.contains("Read-only folders"))
    #expect(routineCards.contains("normalizedReadRoots"))
    #expect(routineCards.contains("entry.isOutsideHold"))
    #expect(routineCards.contains("From an outside message"))
  }
}
