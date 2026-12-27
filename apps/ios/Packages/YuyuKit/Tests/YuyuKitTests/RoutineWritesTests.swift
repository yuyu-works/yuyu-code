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
}
