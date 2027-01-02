import Foundation
import Testing
import YuyuKit

@Suite struct RoutineCardIntegrationTests {
  private func source(_ file: String) throws -> String {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: root.appending(path: "YuyuCode/Routines/Cards/" + file), encoding: .utf8)
  }

  private func requestSource(_ file: String) throws -> String {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: root.appending(path: "YuyuCode/Requests/" + file), encoding: .utf8)
  }

  @Test func quickAnswersFollowTheRequestsInDisplayOrder() throws {
    let list = try source("RoutineCardList.swift")
    let results = try source("RoutineCardResults.swift")
    for page in [list, results] {
      let allow = try #require(page.range(of: "answer(quick.allow"))
      let actions = page[allow.upperBound...].prefix(200)
      #expect(actions.contains(".holdsAnswers(ofCards:"))
    }
    #expect(list.contains("section.rows.compactMap"))
    #expect(results.contains("[quick.answersId]"))
  }

  @Test func botRoutineChangesUseTheHostScheduleClock() throws {
    let bot = try source("RoutineCardBotList.swift")
    #expect(bot.contains("RoutineScheduleClock(routine.trigger, host: store.lists[host.id]?.timeZone)"))
    #expect(bot.contains("clock.spent(routine.trigger, state: routine.state, now:"))
    let toggle = try #require(bot.range(of: "Toggle(isOn:"))
    #expect(bot[..<toggle.lowerBound].suffix(60).contains("if !spent"))
  }

  @Test func standalonePresetDisplaysNamesRedWarningAndClearsOnSameLevel() throws {
    let sheet = try source("RoutineLevelSheet.swift")
    #expect(sheet.contains("case preset(String)"))
    #expect(sheet.contains("case .preset:"))
    #expect(sheet.contains("current.standalonePermissionMode != nil"))
    #expect(sheet.contains("choice == .preset(\"full-access\")"))
    #expect(sheet.contains("RoutineScopeNote(bot: false, fullAccess: true)"))

    let settings = try source("RoutineCardSettings.swift")
    #expect(settings.contains("routine.standalonePermissionMode"))
    #expect(settings.contains("routine.hasStandaloneFullAccess"))

    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let format = try String(contentsOf: root.appending(path: "YuyuCode/Routines/RoutineFormat.swift"), encoding: .utf8)
    #expect(format.contains("\"Ask each time\""))
    #expect(format.contains("\"Accept edits\""))
    #expect(format.contains("\"Auto\""))
    #expect(format.contains("\"Full access\""))

    let changeCards = try String(
      contentsOf: root.appending(path: "YuyuCode/Routines/RoutineChangeCards.swift"), encoding: .utf8)
    #expect(changeCards.contains("case .ask?: return String(localized: \"Ask each time\")"))

    let routinesView = try String(
      contentsOf: root.appending(path: "YuyuCode/Routines/RoutinesView.swift"), encoding: .utf8)
    #expect(routinesView.contains("var standalonePermissionMode: String?"))
    #expect(routinesView.contains("RoutineFormat.permissionModeName(mode)"))
  }

  @Test func botDailyLimitWaitIsTitledApartFromASlotWait() throws {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let format = try String(contentsOf: root.appending(path: "YuyuCode/Routines/RoutineFormat.swift"), encoding: .utf8)
    #expect(format.contains("case .botSlots: String(localized: \"Waiting for its Bot\")"))
    #expect(
      format.contains(
        "case .botDaily: String(localized: \"Waiting for the Bot’s daily limit to reset\", table: \"Yuyu\")"))
  }

  @Test func routineCardsAndRequestsResolveBotRunAgentId() throws {
    for file in ["RoutineCardList.swift", "RoutineCardResults.swift"] {
      let page = try source(file)
      #expect(!page.contains("agentName(routine.agentId)"), "\(file) should use host.runAgentId(routine)")
      #expect(!page.contains("agentId: routine.agentId"), "\(file) should use host.runAgentId(routine)")
    }
    for file in ["NeedItem.swift", "NeedParts.swift"] {
      let page = try requestSource(file)
      #expect(!page.contains("need.routine.agentId"), "\(file) should use host.runAgentId(need.routine)")
    }
  }

  @Test func duplicateRoutineIgnoresConcurrentTapsWhileInFlight() throws {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let routinesView = try String(
      contentsOf: root.appending(path: "YuyuCode/Routines/RoutinesView.swift"), encoding: .utf8)
    #expect(routinesView.contains("@ObservationIgnored private var duplicating: Set<String> = []"))
    let start = try #require(routinesView.range(of: "func duplicate(_ host: HostModel, _ routine: Routine)"))
    let end = try #require(routinesView[start.upperBound...].range(of: "func delete(_ host: HostModel"))
    let body = routinesView[start.lowerBound..<end.lowerBound]
    let guardRange = try #require(body.range(of: "guard duplicating.insert(key).inserted else { return }"))
    let taskRange = try #require(body.range(of: "Task {"))
    let deferRange = try #require(body.range(of: "defer { duplicating.remove(key) }"))
    let doRange = try #require(body.range(of: "do {"))
    #expect(guardRange.upperBound < taskRange.lowerBound)
    #expect(taskRange.upperBound < deferRange.lowerBound)
    #expect(deferRange.upperBound < doRange.lowerBound)
  }
}
