import Foundation
import Testing

@testable import YuyuKit

@Suite("WidgetInlineApproval")
struct WidgetInlineApprovalTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func decodeTool(_ fields: JSONObject) throws -> ToolEntry {
    var base: JSONObject = ["id": "t:1", "status": "pending", "locations": [], "content": []]
    for (k, v) in fields { base[k] = v }
    return try JSONValue.object(base).decode()
  }

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test func allowsOnlyExplicitAllowOnceForPlainSingleLineExecuteReadOrFetch() throws {
    let exec = try decodeTool([
      "title": "Run a command",
      "toolKind": "execute",
      "rawInput": "pnpm test",
      "permission": [
        "requestId": "req-1",
        "risk": "safe",
        "options": [
          ["id": "allow-1", "name": "Allow once", "kind": "allow_once"],
          ["id": "deny-1", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ])
    let decision = SessionsSnapshot.Row.widgetInlinePermission(
      for: exec, folder: "/repo", blockInlineAllow: false)
    #expect(decision == .init(requestId: "req-1", allowOptionId: "allow-1", denyOptionId: "deny-1"))

    // Never falls back to `.allowAlways` when `.allowOnce` is absent.
    let alwaysOnly = try decodeTool([
      "title": "Run a command",
      "toolKind": "execute",
      "rawInput": "pnpm test",
      "permission": [
        "requestId": "req-2",
        "risk": "safe",
        "options": [
          ["id": "always-1", "name": "Always allow", "kind": "allow_always"],
          ["id": "deny-1", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ])
    #expect(
      SessionsSnapshot.Row.widgetInlinePermission(for: alwaysOnly, folder: "/repo", blockInlineAllow: false) == nil)
  }

  @Test func rejectsEditsExtraAccessDestructiveAndLockedStates() throws {
    let editWithDiff = try decodeTool([
      "title": "Edit file",
      "toolKind": "edit",
      "locations": [["path": "/repo/main.swift"]],
      "content": [["type": "diff", "path": "/repo/main.swift", "oldText": "a", "newText": "b"]],
      "permission": [
        "requestId": "req-edit",
        "risk": "safe",
        "options": [
          ["id": "allow-1", "name": "Allow once", "kind": "allow_once"],
          ["id": "deny-1", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ])
    #expect(
      SessionsSnapshot.Row.widgetInlinePermission(for: editWithDiff, folder: "/repo", blockInlineAllow: false) == nil)

    let asksAccess = try decodeTool([
      "title": "Run a command",
      "toolKind": "execute",
      "rawInput": "npm ci",
      "content": [
        [
          "type": "markdown",
          "markdown": "- Network access",
          "permissionLines": [["key": "codex.approval.network"]],
        ]
      ],
      "permission": [
        "requestId": "req-access",
        "risk": "safe",
        "options": [
          ["id": "allow-1", "name": "Allow once", "kind": "allow_once"],
          ["id": "deny-1", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ])
    #expect(
      SessionsSnapshot.Row.widgetInlinePermission(for: asksAccess, folder: "/repo", blockInlineAllow: false) == nil)

    let plainExec = try decodeTool([
      "title": "Run a command",
      "toolKind": "execute",
      "rawInput": "pnpm test",
      "permission": [
        "requestId": "req-lock",
        "risk": "safe",
        "options": [
          ["id": "allow-1", "name": "Allow once", "kind": "allow_once"],
          ["id": "deny-1", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ])
    // App Lock (`unlockKey`) or approval lock (`allowKey`) sets `blockInlineAllow = true`.
    #expect(
      SessionsSnapshot.Row.widgetInlinePermission(for: plainExec, folder: "/repo", blockInlineAllow: true) == nil)
  }

  @Test func revalidatesStaleWidgetAllowAgainstLiveEntries() throws {
    let validExec = try decodeTool([
      "title": "Run a command",
      "toolKind": "execute",
      "rawInput": "pnpm test",
      "permission": [
        "requestId": "req-ok",
        "risk": "safe",
        "options": [
          ["id": "allow-once", "name": "Allow once", "kind": "allow_once"],
          ["id": "allow-always", "name": "Always allow", "kind": "allow_always"],
          ["id": "deny", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ])
    let editTool = try decodeTool([
      "title": "Edit file",
      "toolKind": "edit",
      "locations": [["path": "/repo/app.swift"]],
      "permission": [
        "requestId": "req-edit",
        "risk": "safe",
        "options": [
          ["id": "allow-once", "name": "Allow once", "kind": "allow_once"]
        ],
      ],
    ])

    let entries: [ThreadEntry] = [.tool(validExec), .tool(editTool)]

    #expect(
      SessionsSnapshot.Row.revalidateWidgetAllow(
        entries: entries, requestId: "req-ok", optionId: "allow-once", folder: "/repo", blockInlineAllow: false
      ) == .allowed)
    // Stale snapshot pointing at an `.allowAlways` option must be rejected.
    #expect(
      SessionsSnapshot.Row.revalidateWidgetAllow(
        entries: entries, requestId: "req-ok", optionId: "allow-always", folder: "/repo", blockInlineAllow: false
      ) == .rejected)
    // Stale snapshot pointing at a file edit must be rejected.
    #expect(
      SessionsSnapshot.Row.revalidateWidgetAllow(
        entries: entries, requestId: "req-edit", optionId: "allow-once", folder: "/repo", blockInlineAllow: false
      ) == .rejected)
    // Already-settled or unknown request reports `.notFound`.
    #expect(
      SessionsSnapshot.Row.revalidateWidgetAllow(
        entries: entries, requestId: "req-gone", optionId: "allow-once", folder: "/repo", blockInlineAllow: false
      ) == .notFound)
  }

  @Test func externalLockGuardsBlockAllowAndQuestionsUnderAppLockNeverDeny() {
    #expect(AppLockState.blocksExternalPermissionAnswer(allow: true, appLockEnabled: true, requireBeforeAllowing: false))
    #expect(AppLockState.blocksExternalPermissionAnswer(allow: true, appLockEnabled: false, requireBeforeAllowing: true))
    #expect(!AppLockState.blocksExternalPermissionAnswer(allow: true, appLockEnabled: false, requireBeforeAllowing: false))
    // Deny is never blocked.
    #expect(!AppLockState.blocksExternalPermissionAnswer(allow: false, appLockEnabled: true, requireBeforeAllowing: true))
    // Question options are blocked under App Lock.
    #expect(AppLockState.blocksExternalQuestionOption(appLockEnabled: true))
    #expect(!AppLockState.blocksExternalQuestionOption(appLockEnabled: false))
  }

  @Test func widgetSyncAndRequestAnswersEnforceAppLockAndRemovedLegacyHelper() throws {
    let syncSource = try read("YuyuCode/AppGroup/AppGroupSync.swift")
    #expect(syncSource.contains("AppLock.unlockKey"))
    #expect(syncSource.contains("Self.widgetInlinePermission("))
    #expect(syncSource.contains("guard !blockQuestionOptions"))
    #expect(!syncSource.contains("fitsInlineApproval"))

    let answersSource = try read("YuyuCode/Notifications/RequestAnswers.swift")
    #expect(answersSource.contains("AppLockState.blocksExternalPermissionAnswer("))
    #expect(answersSource.contains("AppLockState.blocksExternalQuestionOption("))
    #expect(answersSource.contains("SessionsSnapshot.Row.revalidateWidgetAllow("))
    #expect(!answersSource.contains("InlineRequest.checkAllow("))

    let threadEntrySource = try read("Packages/YuyuKit/Sources/YuyuKit/ThreadEntry.swift")
    #expect(!threadEntrySource.contains("fitsInlineApproval"))
  }
}
