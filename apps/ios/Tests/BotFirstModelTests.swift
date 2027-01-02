import Foundation
import Testing

@testable import YuyuKit

@main struct BotFirstModelTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

final class Composer {
  var bot = BotView(id: "bot", name: "Dev", handle: "dev", agentId: "codex", model: "old", effort: "high")
  var chat: BotChat?
  let hostVersion = "0.2.19"
  var host: Composer { self }
  var pendingModel: SessionDraft.FirstStart?
  var firstPending: PendingSend?
  let firstMessage = PendingSend.message(text: "Draft")
  var saved = SessionDraft(text: "Draft")
  var models = ["old", "new"]
  var readingLists = false
  var known: Set<HostList> = [.agentOptions]
  var gaps: [HostList: HostListGap] = [:]
  var state = ConnectionState.connected

  var agentOptions: [AgentOptions] {
    func option(_ category: ConfigOption.Category, _ choices: [String]) -> ConfigOption {
      ConfigOption(
        id: category.rawValue, name: category.rawValue, description: nil, category: category, type: "select",
        value: .string(choices.first ?? ""), choices: choices.map { .init(value: $0, name: $0) }, idleOnly: nil)
    }
    return [
      AgentOptions(
        agentId: "codex", config: [option(.model, models), option(.mode, ["read-only", "workspace-write"])],
        remembered: [:], observedAt: 1)
    ]
  }

  func selectableEffortOption(agentId: String, model: String?) -> ConfigOption? { nil }
  func keepFirstDraft() { saved.firstStart = pendingModel }

  func reopen() throws {
    pendingModel = try JSONValue(encoding: saved).decode(as: SessionDraft.self).firstStart
  }
}

extension Composer {
  @Test func removedModelUsesTheBotDefaultOnlyAfterLoading() throws {
    setFirstModelOption("model", value: .string("new"), for: bot)
    setFirstModelOption("mode", value: .string("read-only"), for: bot)
    try reopen()
    let original = try #require(outgoing())
    #expect(original.model == "new")
    models = []
    #expect(outgoing() == original)
    models = ["old"]
    known = []
    #expect(outgoing() == original)
    known = [.agentOptions]
    state = .reconnecting
    #expect(outgoing() == original)
    state = .connected
    readingLists = true
    #expect(outgoing() == original)
    readingLists = false
    gaps[.agentOptions] = .part
    #expect(outgoing() == original)
    gaps = [:]
    #expect(activeBotModel(for: bot).model == "old")
    #expect(outgoing()?.model == nil)
    #expect(outgoing()?.effort == nil)
    #expect(outgoing()?.mode == "read-only")
    firstPending =
      PendingSend(scope: bot.id, message: firstMessage, options: PendingSend.fingerprint(original)).awaitingReply
    #expect(outgoing() == original)
  }

  @Test func choosingOnlyModeFollowsNewDefaults() throws {
    setFirstModelOption("mode", value: .string("read-only"), for: bot)
    #expect(saved.firstStart?.model == nil)
    #expect(saved.firstStart?.effort == nil)
    bot.model = "new"
    bot.effort = "medium"
    try reopen()
    #expect(activeBotModel(for: bot).model == "new")
    #expect(activeBotModel(for: bot).effort == "medium")
    #expect(outgoing() == BotChatStart(agentId: "codex", mode: "read-only"))
    setFirstModelOption("model", value: .string("old"), for: bot)
    setFirstModelOption("mode", value: .string("workspace-write"), for: bot)
    try reopen()
    #expect(outgoing()?.model == "old")
  }
}
