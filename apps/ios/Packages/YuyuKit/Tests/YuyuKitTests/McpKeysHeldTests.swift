import Testing

@testable import YuyuKit

/// A server whose saved keys wait to be confirmed on the computer is told from one that fails.
@Suite struct ReadsMcpKeysThatWait {
  private let waits: JSONValue = [
    "state": "error", "reason": "missing-variable", "detail": "NOTES_TOKEN", "held": true,
  ]
  private let fails: JSONValue = ["state": "error", "reason": "missing-variable", "detail": "NOTES_TOKEN"]

  @Test func readsTheLastCheck() throws {
    let check: McpCheck = try waits.decode()
    #expect(check == .keysHeld)
    #expect(McpCheck.shown(check: check, oauth: true, connection: .disconnected) == .keysHeld)
    let failed: McpCheck = try fails.decode()
    guard case .error("missing-variable", _, _, _, "NOTES_TOKEN") = failed else {
      Issue.record("not a failed check: \(failed)")
      return
    }
  }

  @Test func readsTheStateInASession() throws {
    let waiting: McpRunState = try waits.decode()
    let failing: McpRunState = try fails.decode()
    #expect(waiting == .keysHeld)
    #expect(failing == .error(reason: "missing-variable"))
  }
}
