import Testing
import YuyuKit

@Suite struct BotWorkLinkApprovalTests {
  private var work: BotRequest {
    BotRequest(
      id: "job", botId: "bot", title: "Check", targetHostId: "work", sessionId: "run", status: .waitingUser,
      escalatedEntryId: "card", escalatedSessionId: "chat")
  }

  private var tool: ToolEntry {
    BotWorkRequestEntry(
      id: "step", workSessionId: "run", toolTitle: "Open",
      permission: PendingPermission(
        requestId: "original", options: [.init(id: "yes", name: "Open", kind: .allowOnce)],
        elicitation: .url(server: "example", message: "Review", url: "https://example.invalid/start"))
    ).syntheticToolEntry
  }

  private var card: BotWorkRequestEntry {
    var forwarded = tool.permission
    forwarded?.requestId = "forwarded"
    return BotWorkRequestEntry(
      id: "card", workSessionId: "run", workHostId: "work", toolTitle: "Open", permission: forwarded,
      reason: "The Bot is asking for confirmation")
  }

  private func resolve(_ work: BotRequest, _ cards: [BotWorkRequestEntry], home: String = "home") -> String? {
    BotWorkApprovalRouting.chatLinkRequest(
      for: tool, workHostId: "work", workSessionId: "run", homeHostId: home, chatSessionId: "chat",
      request: work, entries: cards.map { .botWorkRequest($0) })?.permission?.requestId
  }

  @Test func repliesUseTheIdFromTheMatchingChatCard() {
    var other = card
    other.id = "earlier"
    other.workSessionId = "other"
    other.permission?.requestId = "another"
    #expect(resolve(work, [other, card]) == "forwarded")
    #expect(resolve(work, [other]) == nil)
    #expect(resolve(work, []) == nil)
    var local = work
    local.targetHostId = nil
    var localCard = card
    localCard.workHostId = nil
    localCard.permission?.requestId = "original"
    #expect(resolve(local, [localCard], home: "work") == "original")
  }

  @Test func everyPartOfTheForwardedRequestMustMatch() {
    let changes: [(inout BotWorkRequestEntry) -> Void] = [
      { $0.workHostId = nil },
      { $0.workHostId = "another" },
      { $0.workSessionId = "another" },
      { $0.id = "another" },
      { $0.permission = nil },
      { $0.permissionResult = .withdrawn },
      { $0.permission?.requestId = "" },
      { $0.permission?.options[0].kind = .allowAlways },
      { $0.permission?.options[0].id = "other" },
      { $0.permission?.elicitation = .url(server: "other", message: "Review", url: "https://example.invalid/start") },
      { $0.permission?.elicitation = .url(server: "example", message: "Review", url: "https://example.invalid/next") },
      { $0.permission?.reason = "Different" },
      { $0.rawInput = "Different" },
    ]
    for change in changes {
      var updated = card
      change(&updated)
      #expect(resolve(work, [updated]) == nil)
    }
  }

  @Test func theChatAndWorkMustStillOwnTheApproval() {
    let changes: [(inout BotRequest) -> Void] = [
      { $0.targetHostId = "another" },
      { $0.sessionId = "another" },
      { $0.escalatedSessionId = "another" },
      { $0.escalatedEntryId = "another" },
      { $0.status = .running },
    ]
    for change in changes {
      var updated = work
      change(&updated)
      #expect(resolve(updated, [card]) == nil)
    }
  }

  @Test func restrictedFallbackRequiresAnUnambiguousCardOnOlderHosts() {
    var older = work
    older.escalatedEntryId = nil
    older.escalatedSessionId = nil
    #expect(resolve(older, [card]) == "forwarded")
    var another = card
    another.id = "other"
    another.permission?.requestId = "different"
    #expect(resolve(older, [card, another]) == nil)
  }

  @Test func onlyTheMatchingDeviceAndBothAnswerRecordsConfirmAnUncertainSend() {
    var receipt = card
    receipt.permission = nil
    receipt.permissionResult = .answered(
      optionId: "yes", kind: .allowOnce,
      details: .init(name: nil, questions: nil, note: nil, device: FromDevice(id: "phone", name: "Phone")))
    var result = tool
    result.permission = nil
    result.permissionResult = .answered(optionId: "yes", kind: .allowOnce)
    func owns(_ device: String = "phone") -> Bool {
      BotWorkApprovalRouting.ownsChatLinkAnswer(
        for: tool, workHostId: "work", workSessionId: "run", homeHostId: "home", cardId: "card",
        deviceId: device, card: receipt, work: result)
    }
    #expect(owns())
    #expect(!owns("other"))
    result.elicitation?.url = "https://example.invalid/different"
    #expect(!owns())
    result.elicitation = tool.elicitation
    result.permissionResult = .withdrawn
    #expect(!owns())
    result.permissionResult = .answered(optionId: "yes", kind: .allowOnce)
    receipt.id = "different"
    #expect(!owns())
    receipt.id = "card"
    receipt.permissionResult = .answered(optionId: "yes", kind: .allowOnce)
    #expect(!owns())
  }
}
