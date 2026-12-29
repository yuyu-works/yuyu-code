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
}
