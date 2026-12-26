import Foundation
import Testing

@testable import YuyuKit

@Suite("BotChangeToolsAndDiff")
struct BotChangeToolsAndDiffTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func baseBot(_ overrides: [String: JSONValue] = [:]) -> JSONObject {
    var obj: JSONObject = [
      "name": "Cody",
      "handle": "cody",
      "description": "Helper",
      "avatar": ["kind": "preset", "preset": "fox", "palette": "fox"],
      "agentId": "claude-code",
      "model": "sonnet",
      "effort": "medium",
      "grants": [],
      "targets": [],
      "scope": ["level": "read", "web": false],
      "limits": ["maxConcurrent": 2],
    ]
    for (k, v) in overrides { obj[k] = v }
    return obj
  }

  private func decodeEntry(action: String = "update", bot: JSONObject, before: JSONObject? = nil) throws
    -> BotChangeEntry
  {
    var json: JSONObject = [
      "kind": "bot_change",
      "id": "bc:1",
      "action": .string(action),
      "botId": "b1",
      "bot": .object(bot),
      "before": before.map(JSONValue.object) ?? .null,
      "sessions": nil,
      "expiresAt": 1_700_000_000_000,
      "outcome": nil,
    ]
    let entry = ThreadEntry(json: json)
    guard case .botChange(let change) = entry else {
      throw NSError(domain: "BotChangeToolsAndDiffTests", code: 1)
    }
    _ = json
    return change
  }

  @Test func diffsOwnToolsInstalledToolsShowWorkInProjectsAndGrantsAndDetectsUnshownFields() throws {
    let before = baseBot([
      "ownTools": [
        ["kind": "skill", "id": "s1", "name": "old-skill", "title": "Old Skill", "source": "kettu"]
      ],
      "installedTools": true,
      "showWorkInProjects": false,
      "grants": [
        ["kind": "project", "path": "/repo/a", "name": "a", "level": "read"]
      ],
    ])
    let after = baseBot([
      "agentId": "codex",
      "model": "gpt-5",
      "limits": ["maxConcurrent": 4],
      "ownTools": [
        ["kind": "mcp", "id": "m1", "name": "linear", "title": "Linear", "source": "registry"]
      ],
      "installedTools": false,
      "showWorkInProjects": true,
      "grants": [
        ["kind": "project", "path": "/repo/a", "name": "a", "level": "commands"]
      ],
    ])

    let entry = try decodeEntry(action: "update", bot: after, before: before)
    let diff = entry.diff
    #expect(diff.isUpdate)
    #expect(!diff.nameChanged && !diff.handleChanged)
    #expect(diff.agentChanged && diff.modelChanged && diff.limitsChanged)
    #expect(diff.showWorkInProjectsChanged)
    #expect(diff.installedToolsChanged)
    #expect(diff.addedTools.map(\.id) == ["m1"])
    #expect(diff.removedTools.map(\.id) == ["s1"])
    #expect(diff.grantChanges.count == 1)
    #expect(!diff.hasUnshownDifferences)
    #expect(diff.hasToolChanges)

    // Unknown field difference triggers unshown differences and blocks confirmation.
    let unknownAfter = baseBot(["futureCapability": true])
    let unshown = try decodeEntry(action: "update", bot: unknownAfter, before: baseBot())
    #expect(unshown.hasUnshownChanges)
  }

  @Test func grantEditsWithDerivedLegacyFieldsStayApprovableAndLegacyOnlyOrUnshownAreBlocked() throws {
    // 1. Adding a project updates grants AND the 5 legacy mirrors (authorizedHosts, targets, targetMode, scope, unassignedTargetPolicy).
    let beforeEmpty = baseBot([
      "grants": [],
      "authorizedHosts": [],
      "targets": [],
      "targetMode": "selected",
      "unassignedTargetPolicy": "ask",
      "scope": ["level": "read", "web": true],
    ])
    let afterAddedProject = baseBot([
      "grants": [
        ["kind": "project", "hostId": "h1", "hostName": "Mac", "path": "/repo/app", "name": "app", "level": "write"]
      ],
      "authorizedHosts": [
        ["hostId": "h1", "projectMode": "selected_projects", "projectPaths": ["/repo/app"], "level": "write"]
      ],
      "targets": [
        ["hostId": "h1", "projectPath": "/repo/app", "projectName": "app"]
      ],
      "targetMode": "selected",
      "unassignedTargetPolicy": "ask",
      "scope": ["level": "edit", "web": true],
    ])
    let addEntry = try decodeEntry(action: "update", bot: afterAddedProject, before: beforeEmpty)
    #expect(!addEntry.hasUnshownChanges)
    #expect(addEntry.diff.grantChanges.count == 1)
    if case .added(let grant)? = addEntry.diff.grantChanges.first {
      #expect(grant.displayName == "app")
    } else {
      Issue.record("Expected added grant for app")
    }

    // 2. Promoting a folder from read to full updates grants AND legacy scope/authorizedHosts.
    let beforeReadFolder = baseBot([
      "grants": [
        [
          "kind": "folder", "hostId": "h1", "hostName": "Mac", "path": "/Users/dev/docs", "name": "docs",
          "level": "read",
        ]
      ],
      "authorizedHosts": [
        ["hostId": "h1", "projectMode": "selected_projects", "projectPaths": ["/Users/dev/docs"], "level": "read"]
      ],
      "targets": [
        ["hostId": "h1", "projectPath": "/Users/dev/docs", "projectName": "docs"]
      ],
      "targetMode": "selected",
      "unassignedTargetPolicy": "ask",
      "scope": ["level": "read", "web": true],
    ])
    let afterFullFolder = baseBot([
      "grants": [
        [
          "kind": "folder", "hostId": "h1", "hostName": "Mac", "path": "/Users/dev/docs", "name": "docs",
          "level": "full",
        ]
      ],
      "authorizedHosts": [
        ["hostId": "h1", "projectMode": "selected_projects", "projectPaths": ["/Users/dev/docs"], "level": "full"]
      ],
      "targets": [
        ["hostId": "h1", "projectPath": "/Users/dev/docs", "projectName": "docs"]
      ],
      "targetMode": "all",
      "unassignedTargetPolicy": "allow",
      "scope": ["level": "commands", "web": true],
    ])
    let levelEntry = try decodeEntry(action: "update", bot: afterFullFolder, before: beforeReadFolder)
    #expect(!levelEntry.hasUnshownChanges)
    #expect(levelEntry.diff.grantChanges.count == 1)
    if case .changed(let fromGrant, let toGrant)? = levelEntry.diff.grantChanges.first {
      #expect(!fromGrant.isFullAccess && toGrant.isFullAccess)
    } else {
      Issue.record("Expected changed grant from read to full")
    }

    // 3. Creating a Bot with grants + derived legacy fields stays approvable.
    let createEntry = try decodeEntry(action: "create", bot: afterAddedProject, before: nil)
    #expect(!createEntry.hasUnshownChanges)

    // 4. Legacy-only update (without `grants`) whose legacy fields differ is still blocked.
    var legacyBefore = beforeEmpty
    legacyBefore["grants"] = nil
    var legacyAfter = afterAddedProject
    legacyAfter["grants"] = nil
    let legacyOnlyEntry = try decodeEntry(action: "update", bot: legacyAfter, before: legacyBefore)
    #expect(legacyOnlyEntry.hasUnshownChanges)

    // 5. Unknown grant kind inside `grants` is blocked.
    let unknownGrantAfter = baseBot([
      "grants": [
        ["kind": "future_grant", "target": "secret"]
      ]
    ])
    let unknownGrantEntry = try decodeEntry(action: "update", bot: unknownGrantAfter, before: beforeEmpty)
    #expect(unknownGrantEntry.hasUnshownChanges)

    // 6. Changing only inactivityLimitMinutes is decoded, shown as limitsChanged, and approvable;
    //    changing an unknown nested limit or an update with zero rendered changes is blocked.
    let beforeIdle = baseBot(["limits": ["maxConcurrent": 2, "inactivityLimitMinutes": nil]])
    let afterIdle = baseBot(["limits": ["maxConcurrent": 2, "inactivityLimitMinutes": 30]])
    let idleEntry = try decodeEntry(action: "update", bot: afterIdle, before: beforeIdle)
    #expect(idleEntry.diff.limitsChanged)
    #expect(idleEntry.bot.limits.inactivityLimitMinutes == 30)
    #expect(!idleEntry.hasUnshownChanges)

    let unknownLimitAfter = baseBot(["limits": ["maxConcurrent": 2, "futureLimit": 99]])
    let unknownLimitEntry = try decodeEntry(action: "update", bot: unknownLimitAfter, before: beforeIdle)
    #expect(unknownLimitEntry.hasUnshownChanges)

    let noOpUpdate = try decodeEntry(action: "update", bot: beforeEmpty, before: beforeEmpty)
    #expect(noOpUpdate.hasUnshownChanges)

    // 6b. Malformed or unknown-kind `ownTools` blocks confirmation AND suppresses `shown: ["tools"]`.
    let badToolsAfter = baseBot([
      "ownTools": [
        ["kind": "future_tool_kind", "id": "x1", "name": "future", "source": "kettu"]
      ]
    ])
    let badToolsUpdate = try decodeEntry(action: "update", bot: badToolsAfter, before: beforeEmpty)
    #expect(badToolsUpdate.bot.hasUnreadableOwnTools)
    #expect(badToolsUpdate.hasUnshownChanges)
    #expect(badToolsUpdate.shownCapabilities.isEmpty)

    let malformedToolsCreate = try decodeEntry(
      action: "create", bot: baseBot(["ownTools": "not-an-array"]), before: nil)
    #expect(malformedToolsCreate.bot.hasUnreadableOwnTools)
    #expect(malformedToolsCreate.hasUnshownChanges)
    #expect(malformedToolsCreate.shownCapabilities.isEmpty)

    // Unreadable `grants` on create also blocks confirmation and suppresses `shown`.
    let badGrantsCreate = try decodeEntry(action: "create", bot: unknownGrantAfter, before: nil)
    #expect(badGrantsCreate.bot.hasUnreadableGrants)
    #expect(badGrantsCreate.hasUnshownChanges)
    #expect(badGrantsCreate.shownCapabilities.isEmpty)

    // 6c. Unknown, missing, or non-string grant level (place or SSH), or extra unknown grant field,
    //     marks hasUnreadableGrants = true, blocks confirmation, and suppresses shownCapabilities.
    let unknownPlaceLevel = try decodeEntry(
      action: "update",
      bot: baseBot([
        "grants": [
          ["kind": "project", "hostId": "h1", "path": "/repo/app", "level": "superuser"]
        ]
      ]),
      before: beforeEmpty)
    #expect(unknownPlaceLevel.bot.hasUnreadableGrants)
    #expect(unknownPlaceLevel.hasUnshownChanges)
    #expect(unknownPlaceLevel.shownCapabilities.isEmpty)

    let unknownSshLevel = try decodeEntry(
      action: "create",
      bot: baseBot([
        "grants": [
          ["kind": "ssh", "serverId": "srv-1", "level": "root_tunnel"]
        ]
      ]),
      before: nil)
    #expect(unknownSshLevel.bot.hasUnreadableGrants)
    #expect(unknownSshLevel.hasUnshownChanges)
    #expect(unknownSshLevel.shownCapabilities.isEmpty)

    let missingLevelGrant = try decodeEntry(
      action: "create",
      bot: baseBot([
        "grants": [
          ["kind": "computer", "hostId": "h1"]
        ]
      ]),
      before: nil)
    #expect(missingLevelGrant.bot.hasUnreadableGrants)
    #expect(missingLevelGrant.hasUnshownChanges)

    let nonStringLevelGrant = try decodeEntry(
      action: "create",
      bot: baseBot([
        "grants": [
          ["kind": "computer", "hostId": "h1", "level": 99]
        ]
      ]),
      before: nil)
    #expect(nonStringLevelGrant.bot.hasUnreadableGrants)
    #expect(nonStringLevelGrant.hasUnshownChanges)

    let unknownGrantField = try decodeEntry(
      action: "create",
      bot: baseBot([
        "grants": [
          ["kind": "project", "hostId": "h1", "path": "/repo/app", "level": "read", "allowNetwork": true]
        ]
      ]),
      before: nil)
    #expect(unknownGrantField.bot.hasUnreadableGrants)
    #expect(unknownGrantField.hasUnshownChanges)

    let emptyPathGrant = try decodeEntry(
      action: "create",
      bot: baseBot([
        "grants": [
          ["kind": "project", "hostId": "h1", "path": "   ", "level": "read"]
        ]
      ]),
      before: nil)
    #expect(emptyPathGrant.bot.hasUnreadableGrants)
    #expect(emptyPathGrant.hasUnshownChanges)

    let emptyServerIdGrant = try decodeEntry(
      action: "create",
      bot: baseBot([
        "grants": [
          ["kind": "ssh", "serverId": "", "level": "read"]
        ]
      ]),
      before: nil)
    #expect(emptyServerIdGrant.bot.hasUnreadableGrants)
    #expect(emptyServerIdGrant.hasUnshownChanges)

    // Enums stay lenient for BotView/BotChanges forward-compatibility, while the raw JSON validator
    // strictly rejects unrecognized levels for confirmation cards.
    #expect(try JSONDecoder().decode(BotGrantLevel.self, from: Data(#""superuser""#.utf8)) == .read)
    #expect(try JSONDecoder().decode(BotSshGrantLevel.self, from: Data(#""root_tunnel""#.utf8)) == .read)
    #expect(
      BotGrant.hasUnreadableGrants(
        in: .array([.object(["kind": "computer", "hostId": "h1", "level": "superuser"])])))
    #expect(
      BotGrant.hasUnreadableGrants(
        in: .array([.object(["kind": "ssh", "serverId": "srv-1", "level": "root_tunnel"])])))

    // 7. Clearing roleMarkdown marks roleMarkdownChanged and is rendered (not silently blank).
    let beforeRole = baseBot(["roleMarkdown": "Always run tests."])
    let afterClearedRole = baseBot(["roleMarkdown": ""])
    let clearedRoleEntry = try decodeEntry(action: "update", bot: afterClearedRole, before: beforeRole)
    #expect(clearedRoleEntry.diff.roleMarkdownChanged)
    #expect(!clearedRoleEntry.hasUnshownChanges)
  }

  @Test func botViewKeepsLenientGrantsPerItemWhileConfirmCardRejectsUnreadableGrants() throws {
    // Same 3-item grant list: 1 with an extra unknown field, 1 with an unrecognized SSH level, 1 normal MCP tool.
    let forwardGrants: JSONValue = .array([
      .object([
        "kind": "project", "hostId": "h1", "hostName": "Mac", "path": "/repo/app", "name": "app",
        "level": "write", "futureFlag": true,
      ]),
      .object([
        "kind": "ssh", "serverId": "srv-1", "name": "prod", "level": "future_ssh_level",
      ]),
      .object([
        "kind": "mcp_tool", "server": "github", "tool": "list_prs",
      ]),
    ])

    // 1. In BotView, all 3 grants survive (unrecognized ones preserved verbatim as .unsupported)
    //    and effectiveGrants does NOT fall back to authorizedHosts.
    let botViewJSON: JSONValue = .object([
      "id": "bot-1",
      "name": "Cody",
      "grants": forwardGrants,
      "authorizedHosts": .array([
        .object([
          "hostId": "h-fallback", "projectMode": "selected_projects",
          "projectPaths": .array(["/fallback/only"]), "level": "read",
        ])
      ]),
    ])
    let botView = try botViewJSON.decode(as: BotView.self)
    #expect(botView.grants?.count == 3)
    #expect(botView.effectiveGrants.count == 3)
    #expect(botView.effectiveGrants.count(where: \.isUnsupported) == 2)
    #expect(botView.effectiveGrants.contains { $0.isUnsupported && $0.isSshGrant })
    #expect(
      botView.effectiveGrants.contains {
        if case .mcpTool(let s, let t, _) = $0 { s == "github" && t == "list_prs" } else { false }
      })
    #expect(
      !botView.effectiveGrants.contains {
        if case .project(_, _, let p, _, _) = $0 { p == "/fallback/only" } else { false }
      })

    // 2. Unknown kinds, unknown levels, and grants with extra fields are all preserved verbatim in
    //    BotView and BotChanges instead of being dropped or downgraded.
    let mixedGrants: JSONValue = .array([
      .object([
        "kind": "project", "hostId": "h1", "path": "/repo/app", "level": "write", "futureFlag": true,
      ]),
      .object([
        "kind": "ssh", "serverId": "srv-1", "level": "future_ssh_level",
      ]),
      .object([
        "kind": "mcp_tool", "server": "github", "tool": "list_prs",
      ]),
      .object([
        "kind": "future_grant_kind", "target": "cloud",
      ]),
    ])
    let mixedBotView = try JSONValue.object([
      "id": "bot-2",
      "name": "Cody",
      "grants": mixedGrants,
      "authorizedHosts": .array([
        .object([
          "hostId": "h-fallback", "projectMode": "selected_projects",
          "projectPaths": .array(["/fallback/only"]), "level": "read",
        ])
      ]),
    ]).decode(as: BotView.self)
    #expect(mixedBotView.grants?.count == 4)
    #expect(mixedBotView.effectiveGrants.count == 4)
    #expect(mixedBotView.effectiveGrants.count(where: \.isUnsupported) == 3)

    let mixedChanges = try JSONValue.object(["grants": mixedGrants]).decode(as: BotChanges.self)
    #expect(mixedChanges.grants?.count == 4)
    #expect(try JSONValue(encoding: mixedChanges)["grants"] == mixedGrants)

    // 3. The exact same 3-item list on a BotChangeEntry confirmation card MUST be marked unreadable and block Allow.
    let confirmCreate = try decodeEntry(action: "create", bot: baseBot(["grants": forwardGrants]), before: nil)
    #expect(confirmCreate.bot.hasUnreadableGrants)
    #expect(confirmCreate.hasUnshownChanges)
    #expect(confirmCreate.shownCapabilities.isEmpty)

    let confirmUpdate = try decodeEntry(action: "update", bot: baseBot(["grants": forwardGrants]), before: baseBot())
    #expect(confirmUpdate.bot.hasUnreadableGrants)
    #expect(confirmUpdate.hasUnshownChanges)
    #expect(confirmUpdate.shownCapabilities.isEmpty)
  }

  @Test func userMessageWithUnknownFromBotLevelDecodesNormallyInsteadOfUnsupported() throws {
    let entry = ThreadEntry(json: [
      "kind": "user",
      "id": "u-bot-1",
      "content": [["type": "text", "text": "Please run the test suite."]],
      "from": [
        "sessionId": "s-bot",
        "bot": [
          "id": "bot-1",
          "name": "Dev Bot",
          "level": "future_level",
        ],
      ],
    ])
    guard case .user(let user) = entry else {
      Issue.record("Expected .user entry instead of .unsupported when FromBot.level is unrecognized")
      return
    }
    #expect(user.id == "u-bot-1")
    #expect(user.from?.bot?.id == "bot-1")
    #expect(user.from?.bot?.name == "Dev Bot")
    #expect(user.from?.bot?.level == .read)
    #expect(user.content == [.text("Please run the test suite.")])
  }

  @Test func grantDiffComparesOnlyLevelAndIgnoresOmittedOrRenamedDisplayNames() throws {
    let before = baseBot([
      "grants": [
        [
          "kind": "project", "hostId": "h1", "hostName": "MacBook", "path": "/repo/app", "name": "App", "level": "read",
        ],
        ["kind": "computer", "hostId": nil, "hostName": "Mac mini", "level": "read"],
        ["kind": "ssh", "serverId": "srv-1", "name": "prod", "level": "read"],
        ["kind": "mcp_tool", "server": "github", "tool": "list_prs", "grantedAt": 1000],
      ]
    ])
    // Same targets and levels, but omitted/changed hostName, name, and grantedAt alongside a model change.
    let afterSameLevels = baseBot([
      "model": "opus",
      "grants": [
        ["kind": "project", "hostId": "h1", "path": "/repo/app", "level": "read"],
        ["kind": "computer", "hostId": nil, "level": "read"],
        ["kind": "ssh", "serverId": "srv-1", "level": "read"],
        ["kind": "mcp_tool", "server": "github", "tool": "list_prs", "grantedAt": 2000],
      ],
    ])
    let sameLevelEntry = try decodeEntry(action: "update", bot: afterSameLevels, before: before)
    #expect(sameLevelEntry.diff.modelChanged)
    #expect(sameLevelEntry.diff.grantChanges.isEmpty)
    #expect(!sameLevelEntry.hasUnshownChanges)

    // Changing only SSH level while omitting name still reports the single real level change.
    let afterSshUpgrade = baseBot([
      "grants": [
        ["kind": "project", "hostId": "h1", "path": "/repo/app", "level": "read"],
        ["kind": "computer", "hostId": nil, "level": "read"],
        ["kind": "ssh", "serverId": "srv-1", "level": "exec"],
        ["kind": "mcp_tool", "server": "github", "tool": "list_prs", "grantedAt": 2000],
      ]
    ])
    let upgradeEntry = try decodeEntry(action: "update", bot: afterSshUpgrade, before: before)
    #expect(upgradeEntry.diff.grantChanges.count == 1)
    if case .changed(let from, let to)? = upgradeEntry.diff.grantChanges.first {
      #expect(!from.isFullAccess && to.isFullAccess)
    } else {
      Issue.record("Expected single SSH level upgrade")
    }
  }

  @Test func botChangeViewsRenderToolRemovalsDiffsAndBlockAllowWhenUnshownChangesExist() throws {
    let cards = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotThreadCards.swift"),
      encoding: .utf8)
    #expect(cards.contains("Will be uninstalled from the computer"))
    #expect(cards.contains("Computer’s installed skills & MCP"))
    #expect(cards.contains("if entry.hasUnshownChanges"))
    #expect(cards.contains("diff.isUpdate"))
    #expect(cards.contains("bot-tools:\\(entry.id)"))
    #expect(cards.contains("roleMarkdownCleared"))
    #expect(cards.contains("inactivityLimitMinutes"))

    let choices = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestChoices.swift"),
      encoding: .utf8)
    #expect(choices.contains("if e.hasUnshownChanges"))

    let requestCard = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestCard.swift"),
      encoding: .utf8)
    #expect(requestCard.contains("BotChangeDock(entry: e, host: host)"))
  }
}
