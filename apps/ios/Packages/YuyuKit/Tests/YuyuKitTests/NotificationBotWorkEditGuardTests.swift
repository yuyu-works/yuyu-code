import Foundation
import Testing

@testable import YuyuKit

/// Verifies that notification "Allow once" re-reads live session entries and rejects only escalated
/// Bot work edits that lack both diff and `rawInput` change details, while still allowing Bot edits
/// carrying changes, long-path deletes, and regular session notifications.
@Suite("NotificationBotWorkEditGuard")
struct NotificationBotWorkEditGuardTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func botWorkEntry(
    kind: ToolEntry.Kind = .edit,
    path: String = "~/.zshrc",
    rawInput: String? = nil,
    content: [ToolContent] = [],
    requestId: String = "req-1"
  ) -> ThreadEntry {
    .botWorkRequest(
      BotWorkRequestEntry(
        id: "w-1",
        workSessionId: "s-work",
        workSessionTitle: "Edit config",
        workAgentId: "codex",
        toolTitle: "Edit \(path)",
        toolKind: kind,
        locations: [ToolEntry.Location(path: path)],
        rawInput: rawInput,
        content: content,
        permission: PendingPermission(
          requestId: requestId,
          options: [
            .init(id: "allow_once", name: "Allow once", kind: .allowOnce),
            .init(id: "reject_once", name: "Deny", kind: .rejectOnce),
          ]
        )
      )
    )
  }

  private func regularToolEntry(kind: String = "edit", requestId: String = "req-reg") -> ThreadEntry {
    ThreadEntry(json: [
      "kind": "tool",
      "id": "t-1",
      "title": "Edit ~/.zshrc",
      "toolKind": .string(kind),
      "status": "pending",
      "content": [],
      "locations": [["path": "~/.zshrc"]],
      "permission": [
        "requestId": .string(requestId),
        "risk": "safe",
        "options": [
          ["id": "allow_once", "name": "Allow once", "kind": "allow_once"],
          ["id": "reject_once", "name": "Deny", "kind": "reject_once"],
        ],
      ],
      "permissionResult": nil,
    ])
  }

  @Test func rejectsOnlyUnshownBotWorkEditWhileAllowingEditsWithChangesLongDeletesAndRegularSessions() {
    // 1. Escalated Bot work edit without diff or rawInput change details (Codex/OpenCode): rejected.
    let unshownBotEdit = botWorkEntry(kind: .edit, rawInput: nil, requestId: "req-1")
    #expect(
      PushNotice.checkNotificationAllow(entries: [unshownBotEdit], requestId: "req-1")
        == .rejectUnshownBotWorkEdit)

    // 2. Escalated Bot work edit carrying rawInput change details (Claude Code): allowed.
    let rawBotEdit = botWorkEntry(
      kind: .edit,
      rawInput: #"{"file_path":"~/.zshrc","new_string":"export PATH=$PATH:/opt/bin"}"#,
      requestId: "req-2")
    #expect(PushNotice.checkNotificationAllow(entries: [rawBotEdit], requestId: "req-2") == .allow)

    // 3. Escalated Bot work edit carrying diff content: allowed (previously blocked by isWholeInLine).
    let diffBotEdit = botWorkEntry(
      kind: .edit,
      path: "/Users/dev/project/Sources/App.swift",
      rawInput: nil,
      content: [.diff(ToolDiff(path: "/Users/dev/project/Sources/App.swift", oldText: "let x = 1", newText: "let x = 2"))],
      requestId: "req-diff")
    #expect(PushNotice.checkNotificationAllow(entries: [diffBotEdit], requestId: "req-diff") == .allow)

    // 4. Escalated Bot work delete with a long worktree path (> 60 columns): allowed.
    let longDeletePath =
      "/Users/dev/projects/demo/worktrees/feature-long-worktree-name/apps/ios/TempFile.swift"
    let longBotDelete = botWorkEntry(
      kind: .delete,
      path: longDeletePath,
      rawInput: nil,
      requestId: "req-del")
    #expect(PushNotice.checkNotificationAllow(entries: [longBotDelete], requestId: "req-del") == .allow)

    // 5. Regular session permission (including .edit) is NOT blocked by this Bot guard.
    let regularEdit = regularToolEntry(kind: "edit", requestId: "req-reg")
    #expect(PushNotice.checkNotificationAllow(entries: [regularEdit], requestId: "req-reg") == .allow)

    // 6. Bot work read or short command stays allowed.
    let botRead = botWorkEntry(kind: .read, rawInput: nil, requestId: "req-read")
    #expect(PushNotice.checkNotificationAllow(entries: [botRead], requestId: "req-read") == .allow)

    // 7. Already answered / missing request returns .notFound.
    #expect(PushNotice.checkNotificationAllow(entries: [], requestId: "req-gone") == .notFound)
  }

  @Test func pushNoticeKeepsAllowForBotEditAndRequestAnswersCallsNotificationCheck() throws {
    let hostId = Relay.hostId(publicKey: Data("notif-guard-test".utf8))
    let botEditPush = try #require(
      PushContent(localJSON: [
        "v": 1, "host": .string(hostId), "hostName": "Mac", "at": 1_700_000_000_000, "tag": "perm:s1:req-1",
        "kind": "permission", "sessionId": "s1", "requestId": "req-1",
        "title": "Ops Bot", "body": "Edit ~/.zshrc", "actionKind": "edit", "botId": "bot-1",
        "actions": [
          "allow": ["optionId": "allow_once", "label": "Allow once"],
          "deny": ["optionId": "reject_once", "label": "Deny"],
        ],
      ]))
    let botNotice = try #require(PushNotice(botEditPush))
    #expect(botNotice.allow == "allow_once")
    #expect(botNotice.deny == "reject_once")

    // Regular session edit push (no botId) keeps its allow option when body fits.
    let regularPush = try #require(
      PushContent(localJSON: [
        "v": 1, "host": .string(hostId), "hostName": "Mac", "at": 1_700_000_000_000, "tag": "perm:s2:req-2",
        "kind": "permission", "sessionId": "s2", "requestId": "req-2",
        "title": "App", "body": "Edit a.swift", "actionKind": "edit",
        "actions": [
          "allow": ["optionId": "allow_once", "label": "Allow once"],
          "deny": ["optionId": "reject_once", "label": "Deny"],
        ],
      ]))
    let regularNotice = try #require(PushNotice(regularPush))
    #expect(regularNotice.allow == "allow_once")

    let source = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Notifications/RequestAnswers.swift"),
      encoding: .utf8)
    #expect(source.contains("PushNotice.checkNotificationAllow(entries: liveEntries, requestId: requestId)"))
    #expect(source.contains("case .rejectUnshownBotWorkEdit:"))
  }
}
