import Testing
import YuyuKit

@Suite @MainActor struct RoutineWritesTests {
  private let features: Set<String> = [Routine.botFullAccessFeature]

  private func routine() throws -> Routine {
    let data: JSONValue = [
      "id": "one", "name": "Review", "prompt": "Review changes", "agentId": "codex", "options": [],
      "trigger": ["kind": "schedule", "schedule": ["kind": "every", "minutes": 30, "from": 0]],
      "botId": "bot", "projectPath": "/project", "scope": ["level": "read", "web": false],
      "timeLimitMinutes": 60, "enabled": true, "createdAt": 0, "updatedAt": 0, "checkedThrough": 0,
      "state": "on", "unseen": ["failed": 0, "ended": 0], "sessions": 0,
    ]
    return try data.decode(as: Routine.self)
  }

  @Test(arguments: [true, false])
  func webChangeWaitsForLevelReply(accepted: Bool) async throws {
    let writes = RoutineWrites()
    var saved = try routine()
    saved.scope.level = .commands
    var update: RoutineChange?
    var order: [String] = []
    writes.enqueue(host: "a", routine: "one") {
      await Task.yield()
      if accepted { saved.scope.level = .read }
      order.append("level")
    }
    let last = writes.enqueue(host: "a", routine: "one") {
      order.append("web")
      update = RoutineScopeEdit.web(true).change(for: saved, features: self.features)
    }
    await last.value
    #expect(order == ["level", "web"])
    #expect(update == .scope(PermissionScope(level: accepted ? .read : .commands, web: true)))
  }

  @Test(arguments: [true, false])
  func levelChangeRechecksAfterEarlierWebWrite(promptChanged: Bool) async throws {
    let writes = RoutineWrites()
    var saved = try routine()
    let edit = RoutineScopeEdit.level(.commands, confirmed: saved)
    #expect(edit.matches(saved))
    writes.enqueue(host: "a", routine: saved.id) {
      await Task.yield()
      saved.scope.web = true
      saved.updatedAt += 1
      if promptChanged { saved.prompt = "Do something else" }
    }
    var update: RoutineChange?
    let last = writes.enqueue(host: "a", routine: saved.id) {
      update = edit.change(for: saved, features: self.features)
    }
    await last.value
    if promptChanged {
      #expect(update == nil)
    } else {
      #expect(update == .scope(PermissionScope(level: .commands, web: true), botFullAccess: false))
    }
  }

  @Test func changingTheTargetOrExistingGrantRequiresConfirmation() throws {
    var shown = try routine()
    shown.scope.level = .commands
    shown.botFullAccess = true
    let edit = RoutineScopeEdit.level(.edit, confirmed: shown)
    let changes: [(inout Routine) -> Void] = [
      { $0.id = "other" }, { $0.projectPath = nil }, { $0.projectPath = "/other" },
      { $0.agentId = "other" }, { $0.botId = "other" }, { $0.botId = nil },
      { $0.scope.level = .read }, { $0.botFullAccess = false },
    ]
    for change in changes {
      var latest = shown
      change(&latest)
      #expect(edit.change(for: latest, features: features) == nil)
    }
    #expect(
      edit.change(for: shown, features: features)
        == .scope(PermissionScope(level: .edit, web: false), botFullAccess: false))
    #expect(edit.change(for: shown, features: []) == .scope(PermissionScope(level: .edit, web: false)))
  }

  @Test func standalonePresetClearsOnAnyLevelPreservesWebAndRejectsStalePresetChanges() throws {
    var shown = try routine()
    shown.botId = nil
    shown.scope = PermissionScope(level: .commands, web: false)
    shown.permissionMode = "full-access"
    #expect(shown.standalonePermissionMode == "full-access")
    #expect(shown.hasStandaloneFullAccess)

    // Selecting any scope tier — including the same stored level (commands) — clears permissionMode.
    for target in PermissionScope.Level.allCases {
      let edit = RoutineScopeEdit.level(target, confirmed: shown)
      let change = try #require(edit.change(for: shown, features: features))
      #expect(change == .scope(PermissionScope(level: target, web: false), clearPermissionMode: true))
      let json = try change.json
      #expect(json["permissionMode"] == JSONValue.null)
      #expect(json["botFullAccess"] == nil)
    }

    // Web-only toggle must keep the preset untouched and omit permissionMode from JSON.
    let webChange = try #require(RoutineScopeEdit.web(true).change(for: shown, features: features))
    #expect(webChange == .scope(PermissionScope(level: .commands, web: true)))
    #expect(try webChange.json["permissionMode"] == nil)

    // Changing permissionMode remotely while the sheet is open invalidates the save.
    for remote in ["auto", "ask", nil] as [String?] {
      var latest = shown
      latest.permissionMode = remote
      let edit = RoutineScopeEdit.level(.read, confirmed: shown)
      #expect(!edit.matches(latest))
      #expect(edit.change(for: latest, features: features) == nil)
    }

    // Standalone routine without preset sends the exact wire payload as before (no permissionMode key).
    var plain = shown
    plain.permissionMode = nil
    #expect(plain.standalonePermissionMode == nil)
    let plainChange = try #require(
      RoutineScopeEdit.level(.edit, confirmed: plain).change(for: plain, features: features))
    #expect(plainChange == .scope(PermissionScope(level: .edit, web: false)))
    #expect(try plainChange.json == ["scope": ["level": "edit", "web": false]])

    // Bot routines ignore permissionMode completely.
    var bot = try routine()
    bot.permissionMode = "full-access"
    #expect(bot.standalonePermissionMode == nil)
    let botChange = try #require(
      RoutineScopeEdit.level(.edit, confirmed: bot).change(for: bot, features: features))
    #expect(botChange == .scope(PermissionScope(level: .edit, web: false), botFullAccess: false))
    #expect(try botChange.json["permissionMode"] == nil)
  }
}
