import Foundation
import Testing

@testable import YuyuKit

@Suite struct RoutineRunAgentTests {
  private static func repoRoot() -> URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
  }

  @Test func sharedRoutineAgentSamplesMatchHostRules() throws {
    let data = try Data(
      contentsOf: Self.repoRoot().appendingPathComponent("src/shared/yuyu/routine-agent-samples.json"))
    let fixture = try JSONValue(parsing: data)
    let defaultKnown: [AgentOptions] = try #require(fixture["agentOptions"]).decode()
    guard case .array(let cases) = fixture["cases"] else {
      Issue.record("Missing cases array in routine-agent-samples.json")
      return
    }
    #expect(cases.count == 20)

    for item in cases {
      let name = try #require(item["name"]?.stringValue)
      let bot = try #require(item["bot"])
      let routine = try #require(item["routine"])
      let expected = try #require(item["run"])

      let botAgentId = try #require(bot["agentId"]?.stringValue)
      let botModel = bot["model"]?.stringValue
      let botEffort = bot["effort"]?.stringValue

      let routineAgentId = try #require(routine["agentId"]?.stringValue)
      let routineOptions: [RoutineOption] = try #require(routine["options"]).decode()
      let inheritBotAgent = routine["inheritBotAgent"]?.boolValue

      let knownList: [AgentOptions] =
        if let override = item["agentOptions"] {
          try override.decode()
        } else {
          defaultKnown
        }
      let targetAgent = inheritBotAgent == true ? botAgentId : routineAgentId
      let known = knownList.first { $0.agentId == targetAgent }

      let actual = routineRunAgent(
        botAgentId: botAgentId,
        botModel: botModel,
        botEffort: botEffort,
        routineAgentId: routineAgentId,
        routineOptions: routineOptions,
        inheritBotAgent: inheritBotAgent,
        agentOptions: known)

      let expectedAgentId = try #require(expected["agentId"]?.stringValue)
      let expectedFollowsBot = try #require(expected["followsBot"]?.boolValue)
      let expectedOptions = try #require(expected["options"])

      #expect(actual.agentId == expectedAgentId, "agentId mismatch for \(name)")
      #expect(actual.followsBot == expectedFollowsBot, "followsBot mismatch for \(name)")
      let ids = actual.options.map(\.id)
      #expect(Set(ids).count == ids.count, "duplicate option id for \(name)")
      let actualOptions = JSONValue.object(
        Dictionary(uniqueKeysWithValues: actual.options.map { ($0.id, $0.value.json) }))
      #expect(actualOptions == expectedOptions, "options mismatch for \(name)")
    }
  }
}
