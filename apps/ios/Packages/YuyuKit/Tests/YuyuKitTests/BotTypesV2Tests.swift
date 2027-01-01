import Foundation
import Testing

@testable import YuyuKit

@Suite("Bot v2 domain models")
struct BotTypesV2Tests {
  @Test func decodesTwelveOrigamiPresetsAndLegacyAliases() throws {
    #expect(BotAvatarPreset.allPresets.count == 12)
    #expect(BotAvatarPreset(rawValue: "whale") == .whale)
    #expect(BotAvatarPreset(rawValue: "spark") == .whale)
    #expect(BotAvatarPreset(rawValue: "architect") == .fox)
    #expect(BotAvatarPreset(rawValue: "sentinel") == .penguin)
    #expect(BotAvatarPreset(rawValue: "scribe") == .bear)
    #expect(BotAvatarPreset(rawValue: "courier") == .rabbit)
    #expect(BotAvatarPreset(rawValue: "compass") == .lion)
    #expect(BotAvatarPreset(rawValue: "anvil") == .elephant)
    #expect(BotAvatarPreset(rawValue: "lamb") == .lamb)
    #expect(BotAvatarPreset(rawValue: "unknown_future").resolvedAnimal == .fox)
  }

  @Test func roundTripsUnifiedBotGrantsAndMerging() throws {
    let grants: [BotGrant] = [
      .project(hostId: nil, hostName: "friendMac", path: "/Users/me/app", name: "app", level: .commands),
      .folder(hostId: "h-win", hostName: "Win", path: "C:\\work\\docs", name: "docs", level: .write),
      .computer(hostId: "h-linux", hostName: "BuildBox", level: .full),
      .ssh(serverId: "srv-1", name: "prod-api", level: .read),
    ]
    let encoded = try JSONEncoder().encode(grants)
    let decoded = try JSONDecoder().decode([BotGrant].self, from: encoded)
    #expect(decoded == grants)

    let merged = BotGrant.merging(
      grants,
      with: [
        .project(hostId: nil, hostName: "friendMac", path: "/Users/me/app", name: "app", level: .full),
        .ssh(serverId: "srv-1", name: "prod-api", level: .exec),
      ]
    )
    #expect(merged.count == 4)
    #expect(merged[0].isFullAccess)
    if case .ssh(_, _, let lvl) = merged[3] {
      #expect(lvl == .exec)
    } else {
      Issue.record("Expected ssh grant")
    }
  }

  @Test func preservesUnrecognizedGrantsVerbatimAcrossSettingsEdits() throws {
    let unknownKind: JSONValue = .object([
      "kind": "database",
      "dbId": "prod-main",
      "level": "readonly",
      "tables": .array(["orders"]),
    ])
    let unknownPlaceLevel: JSONValue = .object([
      "kind": "project",
      "hostId": "h1",
      "hostName": "Mac",
      "path": "/repo/super",
      "name": "super",
      "level": "superuser",
    ])
    let unknownSshLevel: JSONValue = .object([
      "kind": "ssh",
      "serverId": "srv-1",
      "name": "prod",
      "level": "root_tunnel",
    ])
    let extraRestrictedFields: JSONValue = .object([
      "kind": "project",
      "hostId": "h1",
      "hostName": "Mac",
      "path": "/repo/guarded",
      "name": "guarded",
      "level": "write",
      "denyPaths": .array([".env", "secrets/**"]),
      "futureFlag": true,
    ])
    let editableProject: JSONValue = .object([
      "kind": "project",
      "hostId": "h1",
      "hostName": "Mac",
      "path": "/repo/normal",
      "name": "normal",
      "level": "read",
    ])

    let bot = try JSONValue.object([
      "id": "bot-keep",
      "name": "Keeper",
      "grants": .array([
        unknownKind,
        unknownPlaceLevel,
        unknownSshLevel,
        extraRestrictedFields,
        editableProject,
      ]),
    ]).decode(as: BotView.self)

    #expect(bot.grants?.count == 5)
    #expect(bot.effectiveGrants.count == 5)

    // Editing the normal grant and encoding BotChanges must keep all four unrecognized grants verbatim.
    let updatedNormal = BotGrant.project(
      hostId: "h1", hostName: "Mac", path: "/repo/normal", name: "normal", level: .write)
    let nextGrants = BotGrant.merging(bot.effectiveGrants, with: [updatedNormal])
    let encodedChanges = try JSONValue(encoding: BotChanges(grants: nextGrants))
    guard case .array(let written)? = encodedChanges["grants"] else {
      Issue.record("Expected grants array in encoded BotChanges")
      return
    }
    #expect(written.count == 5)
    #expect(written.contains(unknownKind))
    #expect(written.contains(unknownPlaceLevel))
    #expect(written.contains(unknownSshLevel))
    #expect(written.contains(extraRestrictedFields))

    // Removing the normal grant must also preserve all four unrecognized grants verbatim.
    let afterRemove = bot.effectiveGrants.filter { $0.id != updatedNormal.id }
    let encodedAfterRemove = try JSONValue(encoding: BotChanges(grants: afterRemove))
    guard case .array(let keptAfterRemove)? = encodedAfterRemove["grants"] else {
      Issue.record("Expected grants array after removing normal grant")
      return
    }
    #expect(keptAfterRemove.count == 4)
    #expect(keptAfterRemove.contains(unknownKind))
    #expect(keptAfterRemove.contains(unknownPlaceLevel))
    #expect(keptAfterRemove.contains(unknownSshLevel))
    #expect(keptAfterRemove.contains(extraRestrictedFields))

    // Adding a duplicate normal grant for the same path/server as an unrecognized grant must not overwrite it.
    let duplicateGuarded = BotGrant.project(
      hostId: "h1", hostName: "Mac", path: "/repo/guarded", name: "guarded", level: .full)
    let duplicateSsh = BotGrant.ssh(serverId: "srv-1", name: "prod", level: .exec)
    let mergedConflict = BotGrant.merging(bot.effectiveGrants, with: [duplicateGuarded, duplicateSsh])
    let encodedConflict = try JSONValue(encoding: BotChanges(grants: mergedConflict))
    guard case .array(let conflictWritten)? = encodedConflict["grants"] else {
      Issue.record("Expected grants array after conflict merge")
      return
    }
    #expect(conflictWritten.count == 5)
    #expect(conflictWritten.contains(extraRestrictedFields))
    #expect(conflictWritten.contains(unknownSshLevel))
  }

  @Test func refreshesGroupCeilingFromChannelAndOwnerAccess() throws {
    struct Sample: Decodable {
      let name: String
      let bot: BotView
      let readOnly: Bool
    }
    let key = "plugin:tg:bot"
    let group = BotChat(id: "g", kind: .channel, level: .full, channel: BotChatChannel(channelKey: key, chatId: "g"))
    var direct = group
    direct.channel?.direct = true
    let choices = ["default", "bypassPermissions"].map { ConfigOption.Choice(value: $0, name: $0) }
    let samples = try JSONDecoder().decode([Sample].self, from: resource("bot-chat-ceilings"))
    #expect(samples.count == 6)
    for sample in samples {
      let bot = sample.bot
      let ceiling = bot.chatCeiling(for: group)
      #expect(ceiling == (sample.readOnly ? BotGrantLevel.read : .full))
      #expect(bot.effectiveChatLevel(for: group) == ceiling)
      #expect(bot.chatCeiling(for: direct) == .full)
      #expect(bot.chatCeiling(for: BotChat(id: "u", kind: .user)) == .full)
      #expect(
        BotPermissionMode.isAllowed(agentId: bot.agentId, mode: "bypassPermissions", ceiling: ceiling) == !sample
          .readOnly)
      let shown = BotPermissionMode.resolveEmptyMode(
        agentId: bot.agentId, bot: bot, chat: group, choices: choices, explicitMode: "bypassPermissions",
        agentStartMode: nil, fallbackValue: "bypassPermissions")
      #expect(shown == (sample.readOnly ? "default" : "bypassPermissions"))
      #expect(bot.binding(for: key)?.maxLevel == .full)
    }
  }

  @Test func computesChatLevelsCeilingsAndIdleEligibility() throws {
    let bot = BotView(
      id: "b1", name: "Dev", handle: "dev",
      channels: [
        "plugin:feishu:chat": BotChannelBinding(enabled: false, maxLevel: .write)
      ],
      mainSessionId: "s-main",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "s-main", title: "", archived: false, createdAt: 1, updatedAt: 2),
        BotChat(
          id: "c-group", kind: .channel, sessionId: "s-grp", title: "Release Group", archived: false,
          createdAt: 1, updatedAt: 3, level: .full,
          channel: BotChatChannel(channelKey: "plugin:feishu:chat", chatId: "oc_123", chatTitle: "Release Group")),
      ],
      chatLevel: .commands,
      lastWorkAt: 1_000,
      createdAt: 1_000
    )

    let group = try #require(bot.chat(id: "c-group"))
    #expect(group.isOutsideGroup)
    #expect(bot.chatCeiling(for: group) == .write)
    #expect(bot.effectiveChatLevel(for: group) == .write)

    let main = try #require(bot.chat(id: "main"))
    #expect(bot.chatCeiling(for: main) == .full)
    #expect(bot.effectiveChatLevel(for: main) == .commands)

    // 外部渠道设为 full 时不再截断为 commands
    let fullBot = BotView(
      id: "b2", name: "Issue Bot", handle: "issue",
      channels: [
        "plugin:github-bot:github": BotChannelBinding(enabled: true, maxLevel: .full)
      ],
      chats: [
        BotChat(
          id: "c-gh", kind: .channel, sessionId: "s-gh", title: "KettuAI/Kettu", archived: false,
          createdAt: 1, updatedAt: 2,
          channel: BotChatChannel(channelKey: "plugin:github-bot:github", chatId: "KettuAI/Kettu"))
      ]
    )
    let ghChat = try #require(fullBot.chat(id: "c-gh"))
    #expect(fullBot.chatCeiling(for: ghChat) == .full)
    #expect(fullBot.effectiveChatLevel(for: ghChat) == .full)
    #expect(BotChannelBindingPatch(maxLevel: .full).json == .object(["maxLevel": .string("full")]))
    #expect(BotWebhook(id: "wh1", name: "CI", instruction: "Run", maxLevel: .full).maxLevel == .full)
    #expect(BotWebhookInput(maxLevel: .full).json == .object(["maxLevel": .string("full")]))

    // 31 天后无活跃入口符合闲置提示
    let after31Days = 1_000 + 31 * 24 * 60 * 60 * 1000.0
    #expect(bot.isIdleEligible(now: after31Days, hasRoutine: false))
    #expect(!bot.isIdleEligible(now: after31Days, hasRoutine: true))
  }

  @Test func decodesAllEightNewBotV2ThreadEntries() throws {
    let entriesJSON: [String] = [
      #"{"kind":"bot_target_access","id":"e1","botId":"b1","botName":"Dev","botHandle":"dev","hostId":null,"hostName":"Mac","platform":"darwin","online":true,"alreadyAuthorizedHost":false,"requestedProjectPath":"/repo","requestedProjectName":"repo","availableProjects":[],"existingProjects":[],"reason":"Run tests","level":"commands","expiresAt":999,"outcome":null,"after":null}"#,
      #"{"kind":"bot_ssh_access","id":"e2","botId":"b1","botName":"Dev","serverId":"s1","alias":"prod-1","endpoint":"root@10.0.0.1:22","production":true,"current":"read","level":"exec","reason":"Check logs","expiresAt":999,"outcome":null,"after":null}"#,
      #"{"kind":"bot_work_request","id":"e3","workSessionId":"ws1","workSessionTitle":"Fix auth","workAgentId":"claude-code","workHostId":null,"workHostName":"Mac","toolTitle":"Bash","toolKind":"execute","locations":[],"permission":null,"permissionResult":null,"after":null}"#,
      #"{"kind":"bot_channel_reply","id":"e4","botId":"b1","replyId":"r1","channelKey":"plugin:feishu:chat","channelTitle":"Feishu","chatTitle":"Dev Group","sendAs":"Dev Bot","body":"Fixed it.","state":"waiting","after":null}"#,
      #"{"kind":"bot_receipt","id":"e5","botId":"b1","jobs":[{"requestId":"req1","title":"Fix bug","agentId":"claude-code","targetHostId":null,"targetHostName":"Mac","projectPath":"/repo","projectName":"repo","branch":"fix/a","level":"commands","sessionId":"s1","status":"running"}],"after":null}"#,
      #"{"kind":"bot_notice","id":"e6","botId":"b1","requestId":"req2","sourceKind":"webhook","sourceLabel":"Sentry","senderLabel":"sentry-bot","asked":"Crash spike","job":{"requestId":"req2","title":"Investigate crash","agentId":"claude-code","targetHostId":null,"targetHostName":"Mac","projectPath":"/repo","projectName":"repo","branch":null,"sessionId":"s2","status":"queued"},"after":null}"#,
      #"{"kind":"bot_event","id":"e7","botId":"b1","botName":"Dev","event":"paused","at":12345,"after":null}"#,
      #"{"kind":"bot_delivery","id":"e8","botId":"b1","requestId":"req1","title":"Fix bug","projectName":"repo","projectPath":"/repo","targetHostId":null,"branch":"fix/a","sessionId":"s1","delivery":{"summary":"Added guard","checks":[{"name":"test","ok":true,"count":42}],"checksMs":1200,"rule":"push & PR","steps":[{"kind":"push","state":"done"},{"kind":"pr","state":"running","pr":12}],"base":"dev","added":18,"removed":4,"files":2,"reportedAt":5000},"after":null}"#,
    ]

    for raw in entriesJSON {
      let jsonVal = try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
      guard case .object(let obj) = jsonVal else {
        Issue.record("Expected JSON object")
        continue
      }
      let entry = ThreadEntry(json: obj)
      if case .unsupported(let id, let kind) = entry {
        Issue.record("Unexpected unsupported entry \(id) of kind \(kind)")
      }
    }
  }

  @Test func encodesBotMemoryScopeAndDecodesBotDeliveryStates() throws {
    let scope = MemoryScope.bot("bot-42")
    #expect(scope.botId == "bot-42")
    #expect(scope.project == nil)
    #expect(scope.json == .object(["layer": .string("bot"), "botId": .string("bot-42")]))

    let unfinished = BotDelivery(
      summary: "Halfway",
      rule: "Push and open PR",
      steps: [BotDeliveryStep(kind: .push, state: .todo)],
      stoppedAt: 1000,
      reportedAt: 900
    )
    #expect(unfinished.isUnfinished)
    #expect(!unfinished.awaitsChoice)

    let needsPick = BotDelivery(summary: "Ready", rule: nil, reportedAt: 900)
    #expect(needsPick.awaitsChoice)
    #expect(!needsPick.isUnfinished)

    // Merged worktree kept open (merge: done, cleanedAt == nil) must NOT await choice or look unfinished.
    let mergedKept = BotDelivery(
      summary: "Merged into dev",
      rule: nil,
      steps: [
        BotDeliveryStep(kind: .merge, state: .done, into: "dev"),
        BotDeliveryStep(kind: .cleanup, state: .todo),
      ],
      stoppedAt: 1000,
      reportedAt: 900
    )
    #expect(mergedKept.isMerged)
    #expect(!mergedKept.awaitsChoice)
    #expect(!mergedKept.isUnfinished)
    #expect(!mergedKept.canHold)

    // Held merge with stoppedAt and only merge+cleanup remaining is not unfinished.
    let heldMerge = BotDelivery(
      summary: "Held before merge",
      rule: "Merge into dev",
      steps: [
        BotDeliveryStep(kind: .push, state: .done),
        BotDeliveryStep(kind: .merge, state: .todo),
        BotDeliveryStep(kind: .cleanup, state: .todo),
      ],
      held: true,
      stoppedAt: 1000,
      reportedAt: 900
    )
    #expect(!heldMerge.isUnfinished)

    // Failed non-cleanup step is unfinished even before stoppedAt is set.
    let failedStep = BotDelivery(
      summary: "CI failed",
      rule: "Push and merge",
      steps: [
        BotDeliveryStep(kind: .push, state: .done),
        BotDeliveryStep(kind: .ci, state: .failed),
      ],
      reportedAt: 900
    )
    #expect(failedStep.isUnfinished)
    #expect(failedStep.stuckStep?.failed == true)
    #expect(failedStep.stuckStep?.step.kind == .ci)

    // While the Bot's owning chat is triaging a stuck delivery, it must not wait for the user.
    let triagingPr = BotDelivery(
      summary: "CI failed on PR",
      rule: "Open PR and merge when CI passes",
      steps: [
        BotDeliveryStep(kind: .push, state: .done),
        BotDeliveryStep(kind: .pr, state: .done, pr: 13067),
        BotDeliveryStep(kind: .ci, state: .failed),
        BotDeliveryStep(kind: .merge, state: .todo, into: "dev"),
      ],
      stoppedAt: 1000,
      triaging: true,
      reportedAt: 900
    )
    #expect(triagingPr.hasPr)
    #expect(!triagingPr.isUnfinished)
    #expect(!triagingPr.waits)
    #expect(!triagingPr.canHold)
  }

  @Test func aRecordedPullRequestDoesNotBlockAnExplicitRetry() async throws {
    var delivery = BotDelivery(
      summary: "Merge failed",
      steps: [BotDeliveryStep(kind: .pr, state: .done, pr: 42), BotDeliveryStep(kind: .merge, state: .failed)],
      choice: .merge)
    #expect(delivery.hasPr)
    #expect(delivery.canAct(workActive: false))
    #expect(!delivery.canAct(workActive: true))
    delivery.choice = nil
    delivery.steps[1] = BotDeliveryStep(kind: .ci, state: .failed)
    #expect(delivery.canAct(workActive: false))
    delivery.triaging = true
    #expect(!delivery.canAct(workActive: false))
    delivery.triaging = nil
    delivery.steps.append(BotDeliveryStep(kind: .merge, state: .done))
    #expect(!delivery.canAct(workActive: false))

    let client = HostClient(
      channel: V2RecordingChannel { method, params in
        #expect(method == "bots.deliveryAction")
        #expect(params == ["requestId": "req-1", "action": "push_pr"])
        return try JSONValue(encoding: BotRequest(id: "req-1", botId: "b1", title: "Retry", status: .delivered))
      })
    _ = try await client.botDeliveryAction(requestId: "req-1", action: .pushPr)
  }

  @Test func chatSummariesLeaveAStoppedDeliveryActionableWithoutANewReminder() throws {
    let raw: JSONValue = [
      "summary": "Push failed", "passedInChat": true, "reportedAt": 900,
      "steps": [["kind": "pr", "state": "done", "pr": 42], ["kind": "ci", "state": "failed"]],
    ]
    var delivery = try raw.decode(as: BotDelivery.self)
    #expect(delivery.hasPr)
    #expect(delivery.isPassed)
    #expect(!delivery.waits)
    #expect(delivery.canActAfterChat)
    delivery.steps[1] = BotDeliveryStep(kind: .ci, state: .running)
    #expect(!delivery.canActAfterChat)
    delivery.stoppedAt = 1000
    #expect(delivery.canActAfterChat)
    #expect(delivery.canAct(workActive: false))
    #expect(!delivery.canAct(workActive: true))
    #expect(!delivery.waits)
    delivery.passedInChat = nil
    delivery.passedAt = 1100
    #expect(!delivery.canActAfterChat)
    #expect(!delivery.waits)
  }

  /// The cases every phone shares. The HarmonyOS kit's tests check them against the computer's rule.
  @Test func waitsForTheUserOnTheDeliveriesTheComputerCounts() throws {
    struct Sample: Decodable {
      let name: String
      let waits: Bool
      let canActAfterChat: Bool?
      let delivery: BotDelivery
    }
    let samples = try JSONDecoder().decode([Sample].self, from: resource("bot-delivery-waits"))
    #expect(!samples.isEmpty)
    for sample in samples {
      #expect(sample.delivery.canActAfterChat == (sample.canActAfterChat == true), "\(sample.name)")
      if sample.delivery.canActAfterChat {
        var delivery = sample.delivery
        // yuyu: a chat summary can now arrive without a work-session timestamp.
        delivery.passedAt = nil
        #expect(delivery.canActAfterChat)
        #expect(!delivery.waits)
        delivery = sample.delivery
        delivery.passedInChat = false
        #expect(!delivery.canActAfterChat)
        delivery = sample.delivery
        delivery.empty = true
        #expect(!delivery.canActAfterChat)
        delivery = sample.delivery
        delivery.triaging = true
        #expect(!delivery.canActAfterChat)
        delivery = sample.delivery
        delivery.choice = .discard
        #expect(!delivery.canActAfterChat)
        delivery = sample.delivery
        delivery.cleanedAt = 1100
        #expect(!delivery.canActAfterChat)
        delivery = sample.delivery
        delivery.steps.append(BotDeliveryStep(kind: .merge, state: .done))
        #expect(!delivery.canActAfterChat)
      }
      let request = BotRequest(
        id: "req-1", botId: "b1", title: "Fix the export", status: .delivered, updatedAt: 1000,
        delivery: sample.delivery)
      #expect(request.awaitsDeliveryAction == sample.waits, "\(sample.name)")
      #expect(request.canArchive != sample.waits, "\(sample.name)")
      let sections = BotTaskSections.build(from: [request], now: Date(timeIntervalSince1970: 1))
      #expect(sections.needsYou.count == (sample.waits ? 1 : 0), "\(sample.name)")
      #expect(sections.todayDone.count == (sample.waits ? 0 : 1), "\(sample.name)")
    }
  }

  @Test("What a Bot's chat offers follows whether it is the main, a channel's, archived or the only empty one")
  func botChatChoices() {
    let main = BotChat(id: "main", kind: .main, sessionId: "s-main", updatedAt: 1)
    let other = BotChat(id: "c-1", kind: .user, sessionId: "s-1", updatedAt: 2)
    let empty = BotChat(id: "c-2", kind: .user, updatedAt: 3)
    let channel = BotChat(
      id: "c-3", kind: .channel, sessionId: "s-3", updatedAt: 4,
      channel: BotChatChannel(channelKey: "telegram", chatId: "1"))
    let away = BotChat(id: "c-4", kind: .user, sessionId: "s-4", archived: true, updatedAt: 5)
    let bot = BotView(
      id: "b1", name: "Dev", handle: "dev", mainSessionId: "s-main", defaultChatId: "main",
      chats: [main, other, empty, channel, away])
    func offers(_ chat: BotChat) -> BotChatChoices { bot.choices(for: chat, sessionId: chat.sessionId) }

    #expect(offers(main) == BotChatChoices(rename: true, archive: true, delete: true))
    #expect(offers(other) == BotChatChoices(rename: true, makeMain: true, archive: true, delete: true))
    #expect(offers(empty) == BotChatChoices(rename: true, makeMain: true, archive: true, delete: true))
    #expect(offers(channel) == BotChatChoices(rename: true, archive: true, delete: true))
    #expect(offers(away) == BotChatChoices(rename: true, delete: true))

    // The only open chat offers nothing until something was said in it.
    let sole = BotView(id: "b1", name: "Dev", handle: "dev", defaultChatId: "c-2", chats: [empty, away])
    #expect(sole.choices(for: empty, sessionId: nil) == BotChatChoices())
    #expect(sole.choices(for: empty, sessionId: "s-2") == BotChatChoices(rename: true, archive: true, delete: true))
  }

  @Test func resolvesDynamicDefaultChatAndExcludesChannelChats() throws {
    let channelChat = BotChat(
      id: "c-tg", kind: .channel, sessionId: "s-tg", title: "Telegram DM", archived: false,
      createdAt: 1, updatedAt: 99,
      channel: BotChatChannel(channelKey: "plugin:telegram:bot", chatId: "123", direct: true)
    )
    let userA = BotChat(
      id: "c-a", kind: .user, sessionId: "s-a", title: "Release", archived: false,
      createdAt: 1, updatedAt: 10
    )
    let userB = BotChat(
      id: "c-b", kind: .user, sessionId: "s-b", title: "CI", archived: false,
      createdAt: 2, updatedAt: 20
    )
    let archivedOld = BotChat(
      id: "main", kind: .user, sessionId: "s-old", title: "Old", archived: true,
      createdAt: 0, updatedAt: 5
    )

    // 显式 defaultChatId 优先并排到 allChats 首位。
    let bot = BotView(
      id: "b1", name: "Dev", handle: "dev",
      mainSessionId: "s-a",
      defaultChatId: "c-a",
      chats: [channelChat, userB, userA, archivedOld]
    )
    #expect(bot.defaultChat?.id == "c-a")
    #expect(bot.isDefaultChat(userA))
    #expect(!bot.isDefaultChat(userB))
    #expect(!channelChat.isDefaultCandidate)
    #expect(bot.allChats.first?.id == "c-a")

    // 无 defaultChatId 且 mainSessionId 为空时，由最近活跃个人对话接任，渠道对话永不抢占。
    let fallbackBot = BotView(
      id: "b1", name: "Dev", handle: "dev",
      mainSessionId: nil,
      defaultChatId: nil,
      chats: [channelChat, userA, userB]
    )
    #expect(fallbackBot.defaultChat?.id == "c-b")

    // 所有对话都已归档时，allChats 自动补齐未使用的空白默认槽位。
    let allArchivedBot = BotView(
      id: "b1", name: "Dev", handle: "dev",
      mainSessionId: nil,
      chats: [archivedOld]
    )
    #expect(allArchivedBot.allChats.count == 2)
    #expect(allArchivedBot.allChats.first?.archived == false)
    #expect(allArchivedBot.allChats.first?.sessionId == nil)
    #expect(allArchivedBot.allChats.first?.id != "main")

    // Stale `mainSessionId` pointing to an archived chat must not leak onto blank or newly created chats.
    let staleArchivedMainBot = BotView(
      id: "b1", name: "Dev", handle: "dev",
      mainSessionId: "s-old",
      chats: [archivedOld]
    )
    #expect(staleArchivedMainBot.defaultChat?.archived == false)
    #expect(staleArchivedMainBot.defaultChat?.sessionId == nil)
    #expect(staleArchivedMainBot.allChats.first?.archived == false)
    #expect(staleArchivedMainBot.allChats.first?.sessionId == nil)

    let archivedWithEmptyUser = BotView(
      id: "b1", name: "Dev", handle: "dev",
      mainSessionId: "s-old",
      chats: [
        archivedOld,
        BotChat(id: "c-empty", kind: .user, sessionId: nil, title: "", archived: false, createdAt: 10, updatedAt: 10),
      ]
    )
    #expect(archivedWithEmptyUser.defaultChat?.id == "c-empty")
    #expect(archivedWithEmptyUser.defaultChat?.sessionId == nil)
    #expect(archivedWithEmptyUser.allChats.count == 2)
    #expect(archivedWithEmptyUser.allChats.first?.id == "c-empty")
    #expect(archivedWithEmptyUser.allChats.first?.sessionId == nil)
  }

  @Test func resolvesBotChatTitlesByPriority() throws {
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()

    // Manually renamed main chat decodes titleManuallySet and shows its custom title.
    let renamedMain = try decoder.decode(
      BotChat.self,
      from: Data(#"{"id":"main","kind":"main","sessionId":"s-1","title":"  Sprint 4  ","titleManuallySet":true}"#.utf8)
    )
    #expect(renamedMain.titleManuallySet == true)
    #expect(renamedMain.resolvedTitle(summaryTitle: "Old title", isDefault: true) == "Sprint 4")
    let roundTrippedMain = try decoder.decode(BotChat.self, from: try encoder.encode(renamedMain))
    #expect(roundTrippedMain.titleManuallySet == true)

    // Un-renamed default main chat with auto-generated title resolves to nil so UI shows "Main chat".
    let autoTitledMain = try decoder.decode(
      BotChat.self,
      from: Data(#"{"id":"main","kind":"main","sessionId":"s-1","title":"First message auto title"}"#.utf8)
    )
    #expect(autoTitledMain.titleManuallySet == nil)
    #expect(autoTitledMain.resolvedTitle(summaryTitle: "First message auto title", isDefault: true) == nil)
    // Once archived or no longer default, its auto-title can still identify it in Archived chats.
    #expect(
      autoTitledMain.resolvedTitle(summaryTitle: "First message auto title", isDefault: false)
        == "First message auto title")

    // A promoted user chat follows the same default-chat rule.
    let promotedAuto = BotChat(id: "c-promoted", kind: .user, sessionId: "s-p", title: "Auto topic")
    #expect(promotedAuto.resolvedTitle(summaryTitle: "Auto topic", isDefault: true) == nil)
    let promotedManual = BotChat(
      id: "c-promoted", kind: .user, sessionId: "s-p", title: "Release thread", titleManuallySet: true)
    #expect(promotedManual.resolvedTitle(summaryTitle: "Old", isDefault: true) == "Release thread")

    let unnamedMain = BotChat(id: "main", kind: .main, sessionId: "s-1", title: "")
    #expect(unnamedMain.resolvedTitle(summaryTitle: nil, isDefault: true) == nil)
    #expect(unnamedMain.resolvedTitle(summaryTitle: "   ", isDefault: true) == nil)

    // Manually renamed channel chat shows its custom title over channel.chatTitle.
    let renamedChannel = try decoder.decode(
      BotChat.self,
      from: Data(
        #"{"id":"c-tg","kind":"channel","sessionId":"s-tg","title":"Release sync","titleManuallySet":true,"channel":{"channelKey":"telegram","chatId":"42","chatTitle":"Dev Group"}}"#
          .utf8
      )
    )
    #expect(renamedChannel.resolvedTitle(summaryTitle: "Summary title") == "Release sync")

    // Un-renamed channel chat keeps channel.chatTitle even when chat.title or summary.title is populated.
    let unnamedChannel = try decoder.decode(
      BotChat.self,
      from: Data(
        #"{"id":"c-tg","kind":"channel","sessionId":"s-tg","title":"Old fallback","channel":{"channelKey":"telegram","chatId":"42","chatTitle":"  Sam  ","direct":true}}"#
          .utf8
      )
    )
    #expect(unnamedChannel.resolvedTitle(summaryTitle: nil) == "Sam")
    #expect(unnamedChannel.resolvedTitle(summaryTitle: "First message") == "Sam")

    // Un-renamed channel DM without channel.chatTitle falls back to chat.title, then summaryTitle.
    let dmChannel = BotChat(
      id: "c-dm", kind: .channel, sessionId: "s-dm", title: "Telegram DM",
      channel: BotChatChannel(channelKey: "telegram", chatId: "99", chatTitle: nil, direct: true))
    #expect(dmChannel.resolvedTitle(summaryTitle: "Hello") == "Telegram DM")

    let summaryOnly = BotChat(id: "c-user", kind: .user, sessionId: "s-2", title: "  ")
    #expect(summaryOnly.resolvedTitle(summaryTitle: "  Draft notes  ") == "Draft notes")

    let empty = BotChat(id: "c-empty", kind: .user, sessionId: nil, title: "")
    #expect(empty.resolvedTitle(summaryTitle: nil) == nil)
  }

  @Test func kimiPermissionModesRespectEntryCeilingsAndReportedAccess() {
    let agent = "kimi~work"
    for level in [BotGrantLevel.read, .write, .commands, .full] {
      #expect(BotPermissionMode.isAllowed(agentId: agent, mode: "auto", ceiling: level) == (level == .full))
      #expect(BotPermissionMode.isAllowed(agentId: agent, mode: "yolo", ceiling: level) == (level == .full))
    }
    #expect(BotPermissionMode.isAllowed(agentId: "claude-code", mode: "auto", ceiling: .commands))
    #expect(!BotPermissionMode.isAllowed(agentId: "zcode", mode: "yolo", ceiling: .commands))
    #expect(BotPermissionMode.isFullAccess("auto", agentId: agent, name: "Auto"))
    #expect(BotPermissionMode.isFullAccess("yolo", agentId: agent, name: "YOLO"))
    let choices = ["default", "yolo", "auto"].map { ConfigOption.Choice(value: $0, name: $0) }
    #expect(BotPermissionMode.defaultMode(choices: choices, level: .commands, agentId: agent) == nil)
    #expect(BotPermissionMode.defaultMode(choices: choices, level: .full, agentId: agent) == nil)

    func reportedAccess(_ mode: String, ceiling: BotGrantLevel? = nil) -> BotGrantLevel? {
      let option = ConfigOption(
        id: "mode", name: "Mode", description: nil, category: .mode, type: "select",
        value: .string(mode), choices: nil
      )
      let request = ceiling.map { BotRequest(id: "r", botId: "b", title: "Test", agentId: agent, level: $0) }
      return BotWorkApprovalRouting.executionLevel(agentId: agent, request: request, config: [option])
    }
    #expect(reportedAccess("auto") == .full)
    #expect(reportedAccess("yolo") == .full)
    #expect(reportedAccess("yolo", ceiling: .full) == .full)
    #expect(reportedAccess("auto", ceiling: .write) == .write)
  }

  @Test func validatesNativePermissionModesAgainstEntryCeilingsAndEncodesStartMode() throws {
    #expect(BotPermissionMode.isAllowed(agentId: "antigravity", mode: "full-access", ceiling: .full))
    #expect(!BotPermissionMode.isAllowed(agentId: "antigravity", mode: "full-access", ceiling: .commands))
    #expect(BotPermissionMode.isAllowed(agentId: "antigravity", mode: "auto", ceiling: .commands))
    #expect(!BotPermissionMode.isAllowed(agentId: "antigravity", mode: "auto", ceiling: .write))
    #expect(BotPermissionMode.isAllowed(agentId: "antigravity", mode: "accept-edits", ceiling: .write))
    #expect(!BotPermissionMode.isAllowed(agentId: "antigravity", mode: "accept-edits", ceiling: .read))
    #expect(BotPermissionMode.isAllowed(agentId: "antigravity", mode: "default", ceiling: .read))
    #expect(BotPermissionMode.isAllowed(agentId: "claude-code~work", mode: "acceptEdits", ceiling: .write))
    #expect(!BotPermissionMode.isAllowed(agentId: "claude-code~work", mode: "bypassPermissions", ceiling: .commands))
    #expect(BotPermissionMode.isAllowed(agentId: "codex", mode: "agent", ceiling: .commands))
    #expect(!BotPermissionMode.isAllowed(agentId: "codex", mode: "agent-full-access", ceiling: .commands))

    let choices: [ConfigOption.Choice] = [
      .init(value: "default", name: "Default", description: nil),
      .init(value: "accept-edits", name: "Accept edits", description: nil),
      .init(value: "auto", name: "Auto", description: nil),
      .init(value: "full-access", name: "Full access", description: nil),
    ]
    #expect(BotPermissionMode.defaultMode(choices: choices, level: .commands) == "auto")
    #expect(BotPermissionMode.defaultMode(choices: choices, level: .write) == "accept-edits")
    #expect(BotPermissionMode.defaultMode(choices: choices, level: .read) == "default")
    #expect(BotPermissionMode.defaultMode(choices: choices, level: .full) == "full-access")

    let start = BotChatStart(agentId: "antigravity", model: "gemini-4-neon", effort: "high", mode: "full-access")
    let data = try JSONEncoder().encode(start)
    let decoded = try JSONDecoder().decode(BotChatStart.self, from: data)
    #expect(decoded == start)
  }

  @Test func mapsBotWorkRequestEntryToSyntheticToolEntryAcrossApprovalKinds() throws {
    let rawJSON = #"""
      {
        "kind": "bot_work_request",
        "id": "e-work-1",
        "workSessionId": "ws-1",
        "workSessionTitle": "Refactor theme",
        "workAgentId": "gemini",
        "workHostId": "host-b",
        "workHostName": "Elliots-Mini",
        "toolTitle": "Edit LynkTheme.kt",
        "toolKind": "edit",
        "locations": [{"path": "apps/android/LynkTheme.kt", "line": 12}],
        "rawInput": "LynkTheme.kt",
        "reason": "First write outside grant",
        "permission": {
          "requestId": "perm-1",
          "options": [
            {"id": "allow_once", "name": "Allow once", "kind": "allow_once"},
            {"id": "reject_once", "name": "Deny", "kind": "reject_once"}
          ],
          "plan": {"markdown": "## Plan\n- Step 1"}
        },
        "permissionResult": null,
        "after": null
      }
      """#
    let jsonVal = try JSONDecoder().decode(JSONValue.self, from: Data(rawJSON.utf8))
    guard case .object(let obj) = jsonVal, case .botWorkRequest(let work) = ThreadEntry(json: obj) else {
      Issue.record("Expected decoded bot_work_request entry")
      return
    }

    let synthetic = work.syntheticToolEntry
    #expect(synthetic.id == "e-work-1")
    #expect(synthetic.title == "Edit LynkTheme.kt")
    #expect(synthetic.toolKind == .edit)
    #expect(synthetic.status == .pending)
    #expect(synthetic.locations.first?.path == "apps/android/LynkTheme.kt")
    #expect(synthetic.rawInput == "LynkTheme.kt")
    // Why it came to the Bot's chat is a reason to ask, not the agent's words about the call.
    #expect(synthetic.description == nil)
    #expect(synthetic.permission?.reason == "First write outside grant")
    let subject = AskedSubject(synthetic)
    #expect(subject.reason == "First write outside grant")
    #expect(subject.agentWords.isEmpty)
    var explained = work
    explained.permission?.reason = "It writes a file"
    #expect(AskedSubject(explained.syntheticToolEntry).reason == "It writes a file\nFirst write outside grant")
    explained.permission?.reason = explained.reason
    #expect(AskedSubject(explained.syntheticToolEntry).reason == "First write outside grant")
    #expect(synthetic.permission?.requestId == "perm-1")
    #expect(synthetic.planVersion == 1)

    var settled = work
    settled.permission = nil
    settled.permissionResult = .answered(optionId: "allow_once", kind: .allowOnce)
    #expect(!settled.waits)
    #expect(settled.syntheticToolEntry.status == .completed)
    #expect(settled.syntheticToolEntry.permission == nil)
    #expect(settled.syntheticToolEntry.permissionResult != nil)
  }

  @Test func resolvesBotWorkApprovalTargetToOwningChatNeverWorkSession() throws {
    let mainChat = BotChat(
      id: "main", kind: .user, sessionId: "s-main", title: "Main", archived: false, createdAt: 1, updatedAt: 10)
    let parallelChat = BotChat(
      id: "c-topic", kind: .user, sessionId: "s-topic", title: "Android UI", archived: false, createdAt: 2,
      updatedAt: 20)
    let archivedChat = BotChat(
      id: "c-old", kind: .user, sessionId: "s-old", title: "Old", archived: true, createdAt: 1, updatedAt: 5)
    let bot = BotView(
      id: "bot-1",
      name: "BaoBao",
      handle: "baobao",
      mainSessionId: "s-main",
      defaultChatId: "main",
      chats: [mainChat, parallelChat, archivedChat]
    )

    // 1. 优先命中服务端写入的 escalatedSessionId 与 escalatedEntryId（指向并行对话，绝非工作会话）。
    let escalatedReq = BotRequest(
      id: "req-1",
      botId: "bot-1",
      title: "Refactor theme",
      source: BotRequestSource(kind: .main, sessionId: "s-topic"),
      sessionId: "s-work-999",
      status: .waitingUser,
      escalatedEntryId: "e-42",
      escalatedSessionId: "s-topic"
    )
    let target1 = BotWorkApprovalTarget.resolve(bot: bot, request: escalatedReq)
    #expect(target1.chatSessionId == "s-topic")
    #expect(target1.entryId == "e-42")
    #expect(target1.chatId == "c-topic")
    #expect(target1.chatSessionId != escalatedReq.sessionId)

    // 2. 来源对话未归档但未带 escalatedSessionId 时，回退到来源对话。
    let sourceFallbackReq = BotRequest(
      id: "req-2",
      botId: "bot-1",
      title: "Fallback",
      source: BotRequestSource(kind: .main, sessionId: "s-topic"),
      sessionId: "s-work-888",
      status: .waitingUser
    )
    let target2 = BotWorkApprovalTarget.resolve(bot: bot, request: sourceFallbackReq)
    #expect(target2.chatSessionId == "s-topic")
    #expect(target2.chatId == "c-topic")

    // 3. 来源对话已归档时，自动回退到 Bot 主对话。
    let archivedFallbackReq = BotRequest(
      id: "req-3",
      botId: "bot-1",
      title: "Archived source",
      source: BotRequestSource(kind: .main, sessionId: "s-old"),
      sessionId: "s-work-777",
      status: .waitingUser
    )
    let target3 = BotWorkApprovalTarget.resolve(bot: bot, request: archivedFallbackReq)
    #expect(target3.chatSessionId == "s-main")
    #expect(target3.chatId == "main")

    // 4. A job the assistant handed out is asked for in the assistant's chat, not in its own Bot's.
    let assistant = BotView(
      id: "bot-pa", name: "My Assistant", handle: "assistant",
      chats: [BotChat(id: "c-asks", kind: .user, sessionId: "s-asks")])
    var handedOut = escalatedReq
    handedOut.escalatedSessionId = "s-asks"
    let target4 = BotWorkApprovalTarget.resolve(bot: bot, request: handedOut, bots: [bot, assistant])
    #expect(target4.botId == "bot-pa")
    #expect(target4.chatSessionId == "s-asks")
    #expect(target4.chatId == "c-asks")
    #expect(target1.botId == "bot-1")
  }

  // MARK: - Bot Parity (Attachments, chatLevel, Webhook Auth, MCP Grants, Project Promotion, bot_work)

  @Test func encodesSendBotMainWithContentAndStart() async throws {
    let channel = V2RecordingChannel { method, params in
      #expect(method == "bots.sendMain")
      #expect(params["botId"]?.stringValue == "bot-1")
      #expect(params["text"]?.stringValue == "")
      if case .array(let contentItems) = params["content"] {
        #expect(contentItems.count == 1)
        #expect(contentItems.first?["type"]?.stringValue == "ref")
        #expect(contentItems.first?["ref"]?["kind"]?.stringValue == "attachment")
        #expect(contentItems.first?["ref"]?["attachment"]?["id"]?.stringValue == "att-1")
      } else {
        Issue.record("Expected content array in bots.sendMain params")
      }
      #expect(params["start"]?["agentId"]?.stringValue == "antigravity")
      #expect(params["start"]?["model"]?.stringValue == "gemini-4-neon")
      #expect(params["start"]?["effort"]?.stringValue == "xhigh")
      #expect(params["start"]?["mode"]?.stringValue == "full-access")
      let bot = try JSONValue(encoding: BotView(id: "bot-1", name: "Dev", handle: "dev", mainSessionId: "s-main-1"))
      return .object(["sessionId": .string("s-main-1"), "bot": bot])
    }
    let client = HostClient(channel: channel)
    let attachment = Attachment(
      id: "att-1",
      type: "file",
      name: "screenshot.png",
      uri: "file:///tmp/screenshot.png",
      mimeType: "image/png",
      size: 12_345
    )
    let result = try await client.sendBotMain(
      botId: "bot-1",
      text: "",
      content: [.ref(.attachment(attachment))],
      start: BotChatStart(agentId: "antigravity", model: "gemini-4-neon", effort: "xhigh", mode: "full-access")
    )
    #expect(result.sessionId == "s-main-1")
  }

  @Test func encodesPersistentAndClearedChatLevelInBotChanges() throws {
    let changes = BotChanges(chatLevel: .write)
    let data = try JSONEncoder().encode(changes)
    let json = try JSONDecoder().decode(JSONValue.self, from: data)
    #expect(json["chatLevel"]?.stringValue == "write")

    let decoded = try JSONDecoder().decode(BotChanges.self, from: data)
    #expect(decoded.chatLevel == .write)
    #expect(!decoded.clearChatLevel)

    let cleared = BotChanges(clearChatLevel: true)
    let clearedData = try JSONEncoder().encode(cleared)
    let clearedJSON = try JSONDecoder().decode(JSONValue.self, from: clearedData)
    #expect(clearedJSON["chatLevel"] == .null)
    let decodedCleared = try JSONDecoder().decode(BotChanges.self, from: clearedData)
    #expect(decodedCleared.chatLevel == nil)
    #expect(decodedCleared.clearChatLevel)

    let untouched = BotChanges(name: "Renamed")
    let untouchedData = try JSONEncoder().encode(untouched)
    let untouchedJSON = try JSONDecoder().decode(JSONValue.self, from: untouchedData)
    #expect(untouchedJSON["chatLevel"] == nil)
  }

  @Test func resolvesEmptyBotChatModeAcrossStartModePinsCeilingsAndSettings() {
    let claudeChoices: [ConfigOption.Choice] = [
      .init(value: "default", name: "Ask"),
      .init(value: "acceptEdits", name: "Accept edits"),
      .init(value: "auto", name: "Auto"),
      .init(value: "bypassPermissions", name: "Full access"),
    ]
    let claudeNoFullChoices: [ConfigOption.Choice] = [
      .init(value: "default", name: "Ask"),
      .init(value: "acceptEdits", name: "Accept edits"),
      .init(value: "auto", name: "Auto"),
    ]
    let codexChoices: [ConfigOption.Choice] = [
      .init(value: "read-only", name: "Read only"),
      .init(value: "workspace-write", name: "Workspace write"),
      .init(value: "agent", name: "Agent"),
      .init(value: "agent-full-access", name: "Full access"),
    ]
    let kimiChoices: [ConfigOption.Choice] = [
      .init(value: "default", name: "Default"),
      .init(value: "auto", name: "Auto"),
      .init(value: "yolo", name: "YOLO"),
    ]

    let mainChat = BotChat(id: "main", kind: .main)
    let userChat = BotChat(id: "u1", kind: .user)
    let pinnedChat = BotChat(id: "u2", kind: .user, level: .write)
    let channelDM = BotChat(
      id: "c-dm", kind: .channel,
      channel: BotChatChannel(channelKey: "plugin:tg:bot", chatId: "dm-1", direct: true)
    )
    let outsideGroup = BotChat(
      id: "c-grp", kind: .channel,
      channel: BotChatChannel(channelKey: "plugin:tg:bot", chatId: "grp-1")
    )

    let unpinnedBot = BotView(
      id: "b1", name: "Dev", handle: "dev", agentId: "claude-code",
      channels: ["plugin:tg:bot": BotChannelBinding(enabled: true, maxLevel: .write)],
      chatLevel: nil
    )
    let readBot = BotView(id: "b2", name: "Reader", handle: "reader", agentId: "claude-code", chatLevel: .read)

    // Unpinned personal chat inherits the agent's startMode (full access or ask).
    #expect(BotPermissionMode.shouldInheritAgentStartMode(bot: unpinnedBot, chat: mainChat))
    #expect(BotPermissionMode.shouldInheritAgentStartMode(bot: unpinnedBot, chat: userChat))
    #expect(BotPermissionMode.shouldInheritAgentStartMode(bot: unpinnedBot, chat: nil))
    #expect(!BotPermissionMode.shouldInheritAgentStartMode(bot: readBot, chat: mainChat))
    #expect(!BotPermissionMode.shouldInheritAgentStartMode(bot: unpinnedBot, chat: pinnedChat))
    #expect(!BotPermissionMode.shouldInheritAgentStartMode(bot: unpinnedBot, chat: channelDM))
    #expect(!BotPermissionMode.shouldInheritAgentStartMode(bot: unpinnedBot, chat: outsideGroup))

    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: mainChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "bypassPermissions", fallbackValue: "default"
      ) == "bypassPermissions"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: userChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "default", fallbackValue: "auto"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: mainChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "full-access", fallbackValue: "default"
      ) == "bypassPermissions"
    )

    // Pinned Bot level or pinned chat level overrides agentStartMode.
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: readBot, chat: mainChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "bypassPermissions", fallbackValue: "auto"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: pinnedChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "bypassPermissions", fallbackValue: "default"
      ) == "default"
    )

    // Outside groups and channel DMs do not inherit agentStartMode; outside groups enforce ceiling.
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: outsideGroup,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "bypassPermissions", fallbackValue: "default"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: outsideGroup,
        choices: claudeChoices, explicitMode: "bypassPermissions", agentStartMode: "bypassPermissions",
        fallbackValue: "default"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: channelDM,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "bypassPermissions", fallbackValue: "default"
      ) == "default"
    )

    // Switching the agent in the composer uses that agent's startMode.
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "codex", bot: unpinnedBot, chat: mainChat,
        choices: codexChoices, explicitMode: nil, agentStartMode: "agent-full-access", fallbackValue: "workspace-write"
      ) == "agent-full-access"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "codex", bot: unpinnedBot, chat: mainChat,
        choices: codexChoices, explicitMode: nil, agentStartMode: "read-only", fallbackValue: "agent"
      ) == "read-only"
    )

    // Explicit composer pick wins over agentStartMode and Bot level.
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: readBot, chat: mainChat,
        choices: claudeChoices, explicitMode: "acceptEdits", agentStartMode: "bypassPermissions",
        fallbackValue: "default"
      ) == "acceptEdits"
    )

    // Full-access startMode clamps to highest non-full mode when Full access is not offered;
    // unrecognized, empty, or absent startMode falls back to the host-gated asking mode.
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: mainChat,
        choices: claudeNoFullChoices, explicitMode: nil, agentStartMode: "bypassPermissions", fallbackValue: "default"
      ) == "auto"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: mainChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "unknown-mode", fallbackValue: "auto"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: mainChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: "   ", fallbackValue: "auto"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "claude-code", bot: unpinnedBot, chat: mainChat,
        choices: claudeChoices, explicitMode: nil, agentStartMode: nil, fallbackValue: "auto"
      ) == "default"
    )

    // Kimi keeps the host-reported value until explicitly picked.
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "kimi~work", bot: unpinnedBot, chat: mainChat,
        choices: kimiChoices, explicitMode: nil, agentStartMode: nil, fallbackValue: "default"
      ) == "default"
    )
    #expect(
      BotPermissionMode.resolveEmptyMode(
        agentId: "kimi~work", bot: unpinnedBot, chat: mainChat,
        choices: kimiChoices, explicitMode: "auto", agentStartMode: nil, fallbackValue: "default"
      ) == "auto"
    )

    // Bot settings: Follow agent default confirmation, disabled while unloaded, and Full access guard.
    func options(agentId: String, modeValue: String, choices: [ConfigOption.Choice], startMode: String?) -> AgentOptions
    {
      AgentOptions(
        agentId: agentId,
        config: [
          ConfigOption(
            id: "mode", name: "Mode", description: nil, category: .mode, type: "select",
            value: .string(modeValue), choices: choices
          )
        ],
        remembered: [:],
        observedAt: 0,
        startMode: startMode
      )
    }

    let claudeFullOpts = options(
      agentId: "claude-code", modeValue: "default", choices: claudeChoices, startMode: "bypassPermissions")
    let claudeAskOpts = options(
      agentId: "claude-code", modeValue: "default", choices: claudeChoices, startMode: "default")
    let kimiAutoOpts = options(agentId: "kimi~work", modeValue: "auto", choices: kimiChoices, startMode: nil)

    // Unloaded agentOptions blocks switching to Follow agent default.
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "claude-code", agentOptions: nil
      ) == .ignore
    )

    // Switching from non-full to Follow when agent default is Full access requires confirmation.
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .commands, target: nil, agentId: "claude-code", agentOptions: claudeFullOpts
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "kimi~work", agentOptions: kimiAutoOpts
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )

    // Switching to Follow when agent default is not Full access (or when already pinned to Full) applies directly.
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .commands, target: nil, agentId: "claude-code", agentOptions: claudeAskOpts
      ) == .apply(BotChanges(clearChatLevel: true))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .full, target: nil, agentId: "claude-code", agentOptions: claudeFullOpts
      ) == .apply(BotChanges(clearChatLevel: true))
    )

    // Selecting Full access from Follow agent default always requires confirmation.
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: nil, target: .full, agentId: "claude-code", agentOptions: claudeAskOpts
      ) == .confirmFullAccess(BotChanges(chatLevel: .full))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: nil, target: .full, agentId: "claude-code", agentOptions: nil
      ) == .confirmFullAccess(BotChanges(chatLevel: .full))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: nil, target: .full, agentId: "claude-code", agentOptions: claudeFullOpts
      ) == .confirmFullAccess(BotChanges(chatLevel: .full))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .full, target: .full, agentId: "claude-code", agentOptions: claudeFullOpts
      ) == .ignore
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: nil, target: nil, agentId: "claude-code", agentOptions: claudeAskOpts
      ) == .ignore
    )

    // Host full-access aliases (always-approve / always_approve) require confirmation when Full access is offered.
    let claudeAlwaysApprove = options(
      agentId: "claude-code", modeValue: "default", choices: claudeChoices, startMode: "always-approve"
    )
    let claudeAlwaysApproveUnderscore = options(
      agentId: "claude-code", modeValue: "default", choices: claudeChoices, startMode: "always_approve"
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "claude-code", agentOptions: claudeAlwaysApprove
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "claude-code", agentOptions: claudeAlwaysApproveUnderscore
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )

    // Recognized non-full alias (codex ask -> read-only) applies directly.
    let codexAskOpts = options(agentId: "codex", modeValue: "agent", choices: codexChoices, startMode: "ask")
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "codex", agentOptions: codexAskOpts
      ) == .apply(BotChanges(clearChatLevel: true))
    )

    // When Full access is not offered in choices, ranked full-access startMode clamps down and does not confirm.
    let codexNoFullChoices = codexChoices.filter { $0.value != "agent-full-access" }
    let codexClampedOpts = options(
      agentId: "codex", modeValue: "read-only", choices: codexNoFullChoices, startMode: "agent-full-access"
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "codex", agentOptions: codexClampedOpts
      ) == .apply(BotChanges(clearChatLevel: true))
    )

    // Unlisted & unrecognized startMode is treated conservatively as possibly Full access.
    let claudeMysteryOpts = options(
      agentId: "claude-code", modeValue: "default", choices: claudeChoices, startMode: "mystery-mode"
    )
    let claudeFullWordMystery = options(
      agentId: "claude-code", modeValue: "default", choices: claudeChoices, startMode: "careful-full-check"
    )
    let opencodeChoices: [ConfigOption.Choice] = [
      .init(value: "plan", name: "Plan"),
      .init(value: "build", name: "Build"),
    ]
    let opencodeMysteryOpts = options(
      agentId: "opencode", modeValue: "build", choices: opencodeChoices, startMode: "custom-unknown"
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "claude-code", agentOptions: claudeMysteryOpts
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "claude-code", agentOptions: claudeFullWordMystery
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "opencode", agentOptions: opencodeMysteryOpts
      ) == .confirmFullAccess(BotChanges(clearChatLevel: true))
    )

    // Listed mode whose name merely contains "full" is not guessed as Full access.
    let customListedChoices = claudeChoices + [.init(value: "helpful-full-review", name: "Careful full review")]
    let listedFullWordOpts = options(
      agentId: "claude-code", modeValue: "default", choices: customListedChoices, startMode: "helpful-full-review"
    )
    #expect(
      BotPermissionMode.chatLevelSelectionAction(
        current: .read, target: nil, agentId: "claude-code", agentOptions: listedFullWordOpts
      ) == .apply(BotChanges(clearChatLevel: true))
    )
  }

  @Test func matchesSharedBotEmptyModesFixture() throws {
    struct FixtureFile: Decodable {
      let cases: [FixtureCase]
    }
    struct FixtureCase: Decodable {
      let name: String
      let agentId: String
      let choices: [String]
      let fallbackValue: String
      let startMode: String?
      let botChatLevel: String?
      let chatLevel: String?
      let chatKind: String
      let channelDirect: Bool?
      let channelMaxLevel: String?
      let explicitMode: String?
      let expected: String
      let olderHost: String?
    }

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let repoRoot = iosRoot.deletingLastPathComponent().deletingLastPathComponent()
    let url = repoRoot.appendingPathComponent("src/shared/yuyu/bot-empty-modes.json")
    let fixture = try JSONDecoder().decode(FixtureFile.self, from: Data(contentsOf: url))
    #expect(fixture.cases.count > 150)

    for row in fixture.cases {
      let botLevel = row.botChatLevel.flatMap(BotGrantLevel.init(rawValue:))
      let chatLevel = row.chatLevel.flatMap(BotGrantLevel.init(rawValue:))
      let maxLevel = row.channelMaxLevel.flatMap(BotGrantLevel.init(rawValue:))
      let channels: [String: BotChannelBinding]? = maxLevel.map {
        ["plugin:tg:bot": BotChannelBinding(enabled: true, maxLevel: $0)]
      }
      let bot = BotView(
        id: "b1", name: "Bot", handle: "bot", agentId: row.agentId,
        channels: channels, chatLevel: botLevel
      )
      let chat: BotChat?
      if row.chatKind == "none" {
        chat = nil
      } else {
        let kind = try #require(BotChatKind(rawValue: row.chatKind), "Unknown kind \(row.chatKind)")
        let channel: BotChatChannel? =
          kind == .channel
          ? BotChatChannel(
            channelKey: "plugin:tg:bot",
            chatId: "chat-1",
            direct: row.channelDirect == true ? true : nil
          )
          : nil
        chat = BotChat(id: "c1", kind: kind, level: chatLevel, channel: channel)
      }
      let choices = row.choices.map { ConfigOption.Choice(value: $0, name: $0) }
      let checks: [(String?, String)] = [
        (nil, row.expected),
        ("0.2.19", row.expected),
        ("0.2.17", row.olderHost ?? row.expected),
        ("0.2.18", row.olderHost ?? row.expected),
      ]
      for (version, expected) in checks {
        let actual = BotPermissionMode.resolveEmptyMode(
          agentId: row.agentId,
          bot: bot,
          chat: chat,
          choices: choices,
          explicitMode: row.explicitMode,
          agentStartMode: row.startMode,
          fallbackValue: row.fallbackValue,
          hostVersion: version
        )
        #expect(actual == expected, "\(row.name) (host=\(version ?? "nil"))")
      }
    }
  }

  @Test func decodesCleansAndEncodesWebhookAuthModesAndCustomHeader() throws {
    // Unknown or omitted authMode defaults to .signature for older hosts.
    let legacyJSON = #"{"id":"wh-legacy","name":"CI","instruction":"Check"}"#
    let legacy = try JSONDecoder().decode(BotWebhook.self, from: Data(legacyJSON.utf8))
    #expect(legacy.authMode == .signature)
    #expect(legacy.authHeader == nil)

    let unknownModeJSON = #"{"id":"wh-u","name":"Future","instruction":"Run","authMode":"mtls"}"#
    let unknownMode = try JSONDecoder().decode(BotWebhook.self, from: Data(unknownModeJSON.utf8))
    #expect(unknownMode.authMode == .signature)

    let tokenJSON =
      #"{"id":"wh-tok","name":"Codeup","instruction":"Review","authMode":"token","authHeader":"  X-Codeup-Token  "}"#
    let tokenWebhook = try JSONDecoder().decode(BotWebhook.self, from: Data(tokenJSON.utf8))
    #expect(tokenWebhook.authMode == .token)
    #expect(tokenWebhook.authHeader == "x-codeup-token")

    let noneJSON = #"{"id":"wh-none","name":"Open","instruction":"Ping","authMode":"none"}"#
    let noneWebhook = try JSONDecoder().decode(BotWebhook.self, from: Data(noneJSON.utf8))
    #expect(noneWebhook.authMode == .none)

    // Header cleaning and validation rules: ASCII letters/digits/hyphens, max 64 chars, lowercased.
    #expect(cleanBotWebhookAuthHeader("  X-GitLab-Token ") == "x-gitlab-token")
    #expect(cleanBotWebhookAuthHeader("   ") == nil)
    #expect(cleanBotWebhookAuthHeader("bad_underscore") == nil)
    #expect(cleanBotWebhookAuthHeader("has space") == nil)
    #expect(cleanBotWebhookAuthHeader(String(repeating: "a", count: 64))?.count == 64)
    #expect(cleanBotWebhookAuthHeader(String(repeating: "a", count: 65)) == nil)
    #expect(isValidBotWebhookAuthHeaderInput(""))
    #expect(isValidBotWebhookAuthHeaderInput("  "))
    #expect(isValidBotWebhookAuthHeaderInput("X-Codeup-Token"))
    #expect(!isValidBotWebhookAuthHeaderInput("X_Invalid_Header"))
    #expect(!isValidBotWebhookAuthHeaderInput(String(repeating: "h", count: 65)))

    // BotWebhookInput encoding: explicit set, explicit null clear, and omitted field.
    let setInput = BotWebhookInput(authMode: .token, authHeader: .some("X-Codeup-Token"))
    #expect(setInput.json["authMode"]?.stringValue == "token")
    #expect(setInput.json["authHeader"]?.stringValue == "x-codeup-token")

    let clearNilInput = BotWebhookInput(authMode: .token, authHeader: .some(nil))
    #expect(clearNilInput.json["authHeader"] == .null)

    let clearEmptyInput = BotWebhookInput(authMode: .signature, authHeader: .some("   "))
    #expect(clearEmptyInput.json["authMode"]?.stringValue == "signature")
    #expect(clearEmptyInput.json["authHeader"] == .null)

    let omittedInput = BotWebhookInput(enabled: false)
    #expect(omittedInput.json["authMode"] == nil)
    #expect(omittedInput.json["authHeader"] == nil)
  }

  @Test func roundTripsMcpToolGrantsAndPreservesThemAcrossPlaceGrantEdits() throws {
    #expect(kettuAllowBotMcpOptionId == "__kettu_allow_bot_mcp__")
    #expect(kettuAllowSessionOptionId == "__kettu_allow_session__")

    let mcpWithTime = BotGrant.mcpTool(server: "github", tool: "create_issue", grantedAt: 1_700_000_000_000)
    let mcpWithoutTime = BotGrant.mcpTool(server: "linear", tool: "list_issues", grantedAt: nil)
    #expect(mcpWithTime.isMcpToolGrant)
    #expect(!mcpWithTime.isPlaceGrant)
    #expect(mcpWithTime.displayName == "github / create_issue")

    let encodedWithTime = try JSONEncoder().encode(mcpWithTime)
    let jsonWithTime = try JSONDecoder().decode(JSONValue.self, from: encodedWithTime)
    #expect(jsonWithTime["kind"]?.stringValue == "mcp_tool")
    #expect(jsonWithTime["server"]?.stringValue == "github")
    #expect(jsonWithTime["tool"]?.stringValue == "create_issue")
    #expect(jsonWithTime["grantedAt"] == .int(1_700_000_000_000))
    #expect(try JSONDecoder().decode(BotGrant.self, from: encodedWithTime) == mcpWithTime)

    let encodedWithoutTime = try JSONEncoder().encode(mcpWithoutTime)
    let jsonWithoutTime = try JSONDecoder().decode(JSONValue.self, from: encodedWithoutTime)
    #expect(jsonWithoutTime["kind"]?.stringValue == "mcp_tool")
    #expect(jsonWithoutTime["grantedAt"] == nil)
    #expect(try JSONDecoder().decode(BotGrant.self, from: encodedWithoutTime) == mcpWithoutTime)

    // Tolerant decoding when grantedAt arrives as a JSON floating-point number.
    let doubleTimeJSON = #"{"kind":"mcp_tool","server":"slack","tool":"post","grantedAt":1700000000123.0}"#
    let decodedDouble = try JSONDecoder().decode(BotGrant.self, from: Data(doubleTimeJSON.utf8))
    #expect(decodedDouble == .mcpTool(server: "slack", tool: "post", grantedAt: 1_700_000_000_123))

    let existing: [BotGrant] = [
      .project(hostId: nil, hostName: "Mac", path: "/repo/a", name: "a", level: .write),
      .ssh(serverId: "srv-1", name: "prod", level: .read),
      mcpWithTime,
      mcpWithoutTime,
    ]
    let replacementPlaces: [BotGrant] = [
      .folder(hostId: nil, hostName: "Mac", path: "/tmp/docs", name: "docs", level: .read)
    ]

    let replaced = BotGrant.replacingPlaceGrants(existing, with: replacementPlaces)
    #expect(replaced.filter(\.isPlaceGrant) == replacementPlaces)
    #expect(replaced.filter(\.isMcpToolGrant) == [mcpWithTime, mcpWithoutTime])
    #expect(replaced.contains(.ssh(serverId: "srv-1", name: "prod", level: .read)))

    let preserved = BotGrant.preservingMcpTools(in: replacementPlaces, from: existing)
    #expect(preserved.filter(\.isPlaceGrant) == replacementPlaces)
    #expect(preserved.filter(\.isMcpToolGrant) == [mcpWithTime, mcpWithoutTime])

    // Merging updates an existing MCP tool grant by (server, tool) without duplicating it.
    let updatedMcp = BotGrant.mcpTool(server: "github", tool: "create_issue", grantedAt: 1_800_000_000_000)
    let merged = BotGrant.merging(existing, with: [updatedMcp])
    #expect(merged.filter(\.isMcpToolGrant).count == 2)
    #expect(merged.contains(updatedMcp))
  }

  @Test func decodesAndEncodesBotTargetAccessProjectPromotion() async throws {
    let registerOnlyRaw = #"""
      {
        "kind": "bot_target_access",
        "id": "e-reg",
        "botId": "b1",
        "botName": "Dev",
        "hostId": null,
        "hostName": "Mac",
        "platform": "darwin",
        "online": true,
        "alreadyAuthorizedHost": true,
        "requestedProjectPath": "/Users/me/scratch",
        "requestedProjectName": "scratch",
        "requestedFolder": true,
        "registerProjectOnly": true,
        "reason": "Register folder as project",
        "level": "write",
        "expiresAt": 999,
        "outcome": {
          "decision": "allow_permanent",
          "projectMode": "selected_projects",
          "projectPaths": ["/Users/me/scratch"],
          "level": "write",
          "promotedProject": true
        }
      }
      """#
    let regVal = try JSONDecoder().decode(JSONValue.self, from: Data(registerOnlyRaw.utf8))
    guard case .object(let regObj) = regVal, case .botTargetAccess(let regEntry) = ThreadEntry(json: regObj) else {
      Issue.record("Expected bot_target_access entry")
      return
    }
    #expect(regEntry.registerProjectOnly)
    #expect(!regEntry.canPromoteLocalFolderToProject)
    if case .allowed(let permanent, _, let paths, let level, let promotedProject, let incompleteRegistration) = regEntry
      .outcome
    {
      #expect(permanent)
      #expect(paths == ["/Users/me/scratch"])
      #expect(level == .write)
      #expect(promotedProject)
      #expect(incompleteRegistration == nil)
    } else {
      Issue.record("Expected allowed outcome with promotedProject")
    }

    let localFolder = BotTargetAccessEntry(
      id: "e-local",
      botId: "b1",
      botName: "Dev",
      botHandle: "dev",
      hostId: nil,
      requestedProjectPath: "/Users/me/notes",
      requestedFolder: true,
      registerProjectOnly: false
    )
    #expect(localFolder.canPromoteLocalFolderToProject)

    let remoteFolder = BotTargetAccessEntry(
      id: "e-remote",
      botId: "b1",
      botName: "Dev",
      botHandle: "dev",
      hostId: "h-linux",
      requestedProjectPath: "/srv/notes",
      requestedFolder: true,
      registerProjectOnly: false
    )
    #expect(!remoteFolder.canPromoteLocalFolderToProject)

    let askJSON =
      #"{"sessionId":"s1","entryId":"e1","botId":"b1","hostId":null,"hostName":"Mac","path":"/tmp/x","level":"write","registerProjectOnly":true}"#
    let ask = try JSONDecoder().decode(BotGrantAsk.self, from: Data(askJSON.utf8))
    #expect(ask.registerProjectOnly)

    let promoteChannel = V2RecordingChannel { method, params in
      #expect(method == "sessions.answerBotTargetAccess")
      #expect(params["decision"]?.stringValue == "allow_permanent")
      #expect(params["registerProject"] == .bool(true))
      return .null
    }
    try await HostClient(channel: promoteChannel).answerBotTargetAccess(
      "s1", entryId: "e-local", decision: .allowPermanent,
      projectMode: .selectedProjects, projectPaths: ["/Users/me/notes"], level: .write,
      registerProject: true
    )

    let plainChannel = V2RecordingChannel { method, params in
      #expect(method == "sessions.answerBotTargetAccess")
      #expect(params["registerProject"] == nil)
      return .null
    }
    try await HostClient(channel: plainChannel).answerBotTargetAccess(
      "s1", entryId: "e-local", decision: .allowOnce,
      projectMode: .selectedProjects, projectPaths: ["/Users/me/notes"], level: .read
    )
  }

  @Test func resolvesBotWorkApprovalRoutingFallbackAndExecutionLevel() {
    let runningReq = BotRequest(
      id: "req-run", botId: "b1", title: "Run tests",
      source: BotRequestSource(kind: .main, sessionId: "s-main"),
      level: .commands, sessionId: "ws-1", status: .running
    )
    let waitingSameHost = BotRequest(
      id: "req-wait", botId: "b1", title: "Edit config",
      source: BotRequestSource(kind: .main, sessionId: "s-main"),
      level: .write, sessionId: "ws-2", status: .waitingUser,
      escalatedSessionId: "s-chat"
    )
    let waitingCrossHost = BotRequest(
      id: "req-cross", botId: "b1", title: "Deploy",
      source: BotRequestSource(kind: .main, sessionId: "s-main"),
      targetHostId: "host-linux", sessionId: "ws-3", status: .waitingUser,
      escalatedSessionId: "s-home-chat"
    )

    #expect(
      BotWorkApprovalRouting.findWorkRequest(
        in: [runningReq, waitingSameHost], workSessionId: "ws-2", requestId: nil
      )?.id == "req-wait"
    )
    #expect(
      BotWorkApprovalRouting.findWorkRequest(
        in: [runningReq, waitingSameHost], workSessionId: "other", requestId: "req-run"
      )?.id == "req-run"
    )

    #expect(BotWorkApprovalRouting.shouldFallback(from: HostRequestError(code: "restricted", message: "read-only")))
    #expect(
      !BotWorkApprovalRouting.shouldFallback(from: HostRequestError(code: "conflict", message: "already settled")))

    // Still running (not awaiting user) stays .botHandling.
    #expect(
      BotWorkApprovalRouting.resolveRoute(
        workHostId: "h-mac", workSessionId: "ws-1", workRequest: runningReq,
        botHomeHostId: "h-mac", botHomeHostOnline: true, botMainSessionId: "s-main"
      ) == .botHandling
    )

    // Same-host waiting request submits directly to work session with fallback to escalated chat session.
    #expect(
      BotWorkApprovalRouting.resolveRoute(
        workHostId: "h-mac", workSessionId: "ws-2", workRequest: waitingSameHost,
        botHomeHostId: "h-mac", botHomeHostOnline: true, botMainSessionId: "s-main"
      )
        == .direct(
          targetHostId: "h-mac", targetSessionId: "ws-2",
          fallbackHostId: "h-mac", fallbackSessionId: "s-chat"
        )
    )

    // Cross-host escalation with Home Host online routes directly to escalated chat session on Home Host.
    #expect(
      BotWorkApprovalRouting.resolveRoute(
        workHostId: "host-linux", workSessionId: "ws-3", workRequest: waitingCrossHost,
        botHomeHostId: "h-mac", botHomeHostOnline: true, botMainSessionId: "s-main"
      ) == .direct(targetHostId: "h-mac", targetSessionId: "s-home-chat")
    )

    // Once host rejects direct submission with restricted and no fallback could handle it, show fallback banner.
    #expect(
      BotWorkApprovalRouting.resolveRoute(
        workHostId: "h-mac", workSessionId: "ws-2", workRequest: waitingSameHost,
        botHomeHostId: "h-mac", botHomeHostOnline: true, botMainSessionId: "s-main",
        directRestrictedByHost: true
      ) == .fallbackBanner
    )

    // Execution level precedence: explicit request.level -> request.scope.level -> config mode.
    #expect(BotWorkApprovalRouting.executionLevel(agentId: "claude-code", request: runningReq) == .commands)
    let scopeOnlyReq = BotRequest(
      id: "req-scope", botId: "b1", title: "Edit",
      source: BotRequestSource(kind: .main),
      scope: PermissionScope(level: .edit, web: false),
      status: .running
    )
    #expect(BotWorkApprovalRouting.executionLevel(agentId: "claude-code", request: scopeOnlyReq) == .write)
    let modeOption = ConfigOption(
      id: "mode", name: "Mode", description: nil, category: .mode, type: "select",
      value: .string("accept-edits"), choices: nil
    )
    #expect(
      BotWorkApprovalRouting.executionLevel(agentId: "antigravity", request: nil, config: [modeOption]) == .write
    )
    let fullModeOption = ConfigOption(
      id: "mode", name: "Mode", description: nil, category: .mode, type: "select",
      value: .string("full-access"), choices: nil
    )
    #expect(
      BotWorkApprovalRouting.executionLevel(agentId: "antigravity", request: nil, config: [fullModeOption]) == .full
    )
  }

  @Test func taskBoardCountsOnlyRunningRowsAcrossUpdates() {
    let bot = BotView(
      id: "b1", name: "Dev", handle: "dev", activeCount: 30, needsYouCount: 1,
      handoffs: ["b1", "b2", "b3"].map { BotHandoffView(id: $0, fromBotId: "b1", toBotId: $0, status: .running) })
    func board(_ rows: [BotRequest], handed: Bool = true) -> BotTaskBoard {
      BotTaskBoard(
        bot: bot, requests: rows, handed: handed ? .build(for: bot, requests: rows) : .init(), bots: [bot]
      ) { _, _ in nil }
    }
    let running = (0..<18).map { BotRequest(id: String($0), botId: bot.id, title: "Run", status: .running) }
    let ask = BotRequest(id: "ask", botId: bot.id, title: "Review", status: .waitingUser)
    let other = [
      BotRequest(id: "received", botId: bot.id, title: "", status: .received),
      BotRequest(id: "queued", botId: bot.id, title: "", status: .queued),
      BotRequest(id: "away", botId: bot.id, title: "", status: .waitingHost),
      BotRequest(id: "late", botId: bot.id, title: "", status: .approvalTimeout),
      BotRequest(id: "old", botId: bot.id, title: "", status: .running, taskId: "1", supersededBy: "1"),
      BotRequest(id: "stale", botId: bot.id, title: "", status: .running, supersededBy: "missing"),
      BotRequest(id: "archived", botId: bot.id, title: "", status: .running, archivedAt: 1),
      BotRequest(id: "done", botId: bot.id, title: "", status: .delivered),
    ]
    #expect(board(running).runningCount == 20)
    #expect(board(running).waitingCount == 0)
    let mixed = board(running + other + [ask])
    #expect(mixed.runningCount == 20)
    #expect(mixed.current.queued.count == 2)
    #expect(mixed.waitingCount == 1)
    #expect(mixed.waitingTasks.map(\.id) == ["ask"])
    #expect(board([ask], handed: false).runningCount == 0)
    #expect(board([ask], handed: false).waitingCount == 1)
    #expect(board([], handed: false).runningCount == 0)
    #expect(board([], handed: false).waitingCount == 0)
  }

  @Test func taskBoardOnlyLinksWaitingSessionsThatBelongToTheBot() throws {
    var bot = BotView(
      id: "b1", name: "Dev", handle: "dev",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "s1"),
        BotChat(id: "side", kind: .user, sessionId: "s2"),
        BotChat(id: "hidden", kind: .user, sessionId: "s3", archived: true),
      ])
    let ask = BotRequest(
      id: "ask", botId: bot.id, title: "Review", status: .waitingUser,
      escalatedEntryId: "entry", escalatedSessionId: "s1")
    let run = BotRequest(
      id: "run", botId: bot.id, title: "Run", targetHostId: "other", sessionId: "w", status: .running)
    let json: JSONValue = [
      "id": "s1", "agentId": "codex", "projectPath": "/repo", "scratch": false, "status": "ready",
      "attention": "permission", "permissionCount": 1, "createdAt": 1, "updatedAt": 2, "origin": "bot_main",
      "missing": false,
    ]
    var summary: SessionSummary = try json.decode()
    var work = summary
    work.id = "w"
    work.origin = .botWork
    work.bot = BotSessionRef(botId: bot.id, role: .work, requestId: run.id)
    func board() -> BotTaskBoard {
      BotTaskBoard(bot: bot, requests: [ask, run], handed: .init(), bots: [bot]) { host, id in
        if id == "w" { return host == "other" ? work : nil }
        var item = summary
        item.id = id
        return item
      }
    }
    #expect(board().waitingChats.map(\.id) == ["side"])
    bot.channelReplies = [BotChannelReplyWait(id: "r", chatId: "side", sessionId: "s2", entryId: "e", channelKey: "c")]
    #expect(board().waitingChats.map(\.id) == ["side"])
    #expect(board().replies.count == 1)
    bot.channelReplies = nil
    bot.grantAsks = [BotGrantAsk(sessionId: "s2", entryId: "g")]
    #expect(board().waitingChats.isEmpty)
    #expect(board().grantAsks.count == 1)
    bot.grantAsks = nil
    // The Bot handles ordinary tool permissions. Only a direct request needs a second entry point.
    #expect(board().waitingWork.isEmpty)
    let direct: JSONValue = [
      "id": "w", "agentId": "codex", "projectPath": "/repo", "scratch": false, "status": "ready",
      "attention": "permission", "permissionCount": 1, "directPermissionCount": 1, "createdAt": 1, "updatedAt": 2,
      "origin": "bot_work", "bot": ["botId": "b1", "role": "work", "requestId": "run"], "missing": false,
    ]
    work = try direct.decode()
    #expect(board().waitingWork.map(\.id) == ["run"])
    #expect(board().waitingCount == 3)
    #expect(board().runningCount == 1)
    work.bot?.requestId = "another"
    #expect(board().waitingWork.isEmpty)
    work.bot?.requestId = run.id
    summary.permissionCount = 2
    #expect(board().waitingChats.map(\.id) == ["main", "side"])
    work.archivedAt = 3
    summary.archivedAt = 3
    #expect(board().waitingCount == 1)
    summary.archivedAt = nil
    summary.permissionCount = 0
    summary.attention = .none
    #expect(board().waitingCount == 1)
  }

  @Test func taskBoardLinksOpenGroupAndApprovalRequests() {
    let bot = BotView(id: "b", name: "Dev", handle: "dev", chats: [BotChat(id: "chat", kind: .main, sessionId: "s")])
    let group = BotChannelGroupView(chatId: "g", title: "Team", state: .asking)
    let channel = BotChannelView(
      channelKey: "key", pluginId: "plugin", channelId: "channel",
      connections: [
        BotChannelConnectionView(id: "other", botId: "other", groups: [group]),
        BotChannelConnectionView(
          id: "own", botId: bot.id,
          groups: [group, BotChannelGroupView(chatId: "joined", title: "Joined", state: .joined)]),
      ])
    var request = BotRequest(
      id: "late", botId: bot.id, title: "Review", status: .approvalTimeout,
      escalatedEntryId: "open", escalatedSessionId: "s")
    func board() -> BotTaskBoard {
      BotTaskBoard(bot: bot, requests: [request], handed: .init(), bots: [bot], channels: [channel]) { _, _ in nil }
    }
    #expect(board().runningCount == 0)
    #expect(board().waitingCount == 2)
    #expect(board().groupAsks.map(\.channelKey) == ["key"])
    #expect(board().groupAsks.map(\.group.chatId) == ["g"])
    #expect(board().waitingTasks.map(\.escalatedEntryId) == ["open"])
    #expect(board().waitingChats.isEmpty)
    request.escalatedEntryId = nil
    #expect(board().waitingCount == 1)
    #expect(board().waitingChats.isEmpty)
  }

  private func waitingChatSummary() throws -> SessionSummary {
    let json: JSONValue = [
      "id": "s", "agentId": "codex", "projectPath": "/repo", "scratch": false, "status": "ready",
      "attention": "permission", "permissionCount": 1, "createdAt": 1, "updatedAt": 2, "origin": "bot_main",
      "missing": false,
    ]
    return try json.decode()
  }

  @Test func taskBoardKeepsIndependentQuestionsBesideRoutineApprovals() throws {
    let bot = BotView(id: "b", name: "Dev", handle: "dev", chats: [BotChat(id: "side", kind: .user, sessionId: "s")])
    var request = BotRequest(
      id: "run", botId: bot.id, title: "Run", source: .init(kind: .routine), status: .waitingUser,
      escalatedEntryId: "card", escalatedSessionId: "s")
    var chat = try waitingChatSummary()
    func board() -> BotTaskBoard {
      BotTaskBoard(bot: bot, requests: [request], handed: .init(), bots: [bot]) { _, _ in chat }
    }
    #expect(board().waitingCount == 2)
    #expect(board().waitingChats.map(\.id) == ["side"])
    request.status = .approvalTimeout
    #expect(board().waitingCount == 2)
    chat.permissionCount = 0
    chat.attention = .none
    #expect(board().waitingCount == 1)
    #expect(board().waitingTasks.map(\.escalatedEntryId) == ["card"])
    #expect(board().runningCount == 0)
    request.escalatedEntryId = nil
    #expect(board().waitingCount == 0)
    request.escalatedEntryId = "card"
    request.status = .expired
    #expect(board().waitingCount == 0)
    request.status = .approvalTimeout
    request.archivedAt = 4
    #expect(board().waitingCount == 0)
    request.archivedAt = nil
    request.supersededBy = "new"
    #expect(board().waitingCount == 0)
  }

  @Test func taskBoardShowsHandedApprovalsOnlyWhereAnswered() {
    let assistant = BotView(
      id: "a", name: "Assistant", handle: "assistant", chats: [BotChat(id: "side", kind: .user, sessionId: "s")],
      handoffs: [BotHandoffView(id: "job", fromBotId: "a", toBotId: "b", status: .running)])
    let worker = BotView(id: "b", name: "Dev", handle: "dev", mainSessionId: "own")
    var request = BotRequest(
      id: "task", botId: worker.id, title: "Task", source: .init(kind: .handoff, handoffId: "job"),
      status: .waitingUser, escalatedEntryId: "card", escalatedSessionId: "s")
    func board(_ bot: BotView) -> BotTaskBoard {
      BotTaskBoard(
        bot: bot, requests: bot.id == worker.id ? [request] : [],
        handed: .build(for: bot, requests: [request]), bots: [assistant, worker]
      ) { _, _ in nil }
    }
    #expect(board(assistant).handed.needsYou.map(\.id) == ["job"])
    #expect(board(worker).waitingCount == 0)
    #expect(board(worker).waitingTasks.isEmpty)
    request.escalatedSessionId = "own"
    #expect(board(assistant).waitingCount == 0)
    #expect(board(worker).waitingCount == 1)
    request.escalatedSessionId = "s"
    request.status = .approvalTimeout
    #expect(board(assistant).waitingCount == 1)
    #expect(board(worker).waitingCount == 0)
    request.escalatedEntryId = nil
    #expect(board(assistant).waitingCount == 0)
    #expect(board(worker).waitingCount == 0)
  }

  @Test func taskBoardRoutesWebhookApprovalsToWorkInsteadOfChat() throws {
    let bot = BotView(id: "b", name: "Dev", handle: "dev", mainSessionId: "s")
    var webhook = BotRequest(
      id: "hook", botId: bot.id, title: "Hook", source: .init(kind: .webhook), targetHostId: "remote",
      sessionId: "work", status: .waitingUser, escalatedEntryId: "permission")
    let main = try waitingChatSummary()
    func board() -> BotTaskBoard {
      BotTaskBoard(bot: bot, requests: [webhook], handed: .init(), bots: [bot]) { _, id in id == main.id ? main : nil }
    }
    #expect(board().waitingCount == 2)
    #expect(board().waitingChats.map(\.sessionId) == ["s"])
    #expect(board().waitingTasks.isEmpty)
    #expect(board().waitingWork.first?.targetHostId == "remote")
    #expect(board().waitingWork.first?.sessionId == "work")
    webhook.sessionId = nil
    #expect(board().waitingCount == 1)
    #expect(board().waitingTasks.isEmpty)
    webhook.sessionId = "work"
    webhook.status = .approvalTimeout
    #expect(board().waitingWork.map(\.id) == ["hook"])
    webhook.escalatedEntryId = nil
    #expect(board().waitingWork.isEmpty)
    #expect(board().waitingCount == 1)
  }

  @Test func botTodayCountLeavesCancelledAndRepeatedWorkOut() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let now = calendar.date(from: DateComponents(year: 2026, month: 12, day: 23, hour: 15))!
    let nowMs = now.timeIntervalSince1970 * 1000
    let yesterdayMs = nowMs - 24 * 60 * 60 * 1000

    // Desktop #1237 example: one running, one delivered, one cancelled -> 2.
    let desktopExample = [
      BotRequest(
        id: "works", botId: "b1", title: "Works", status: .running, createdAt: nowMs - 60_000, updatedAt: nowMs,
        startedAt: nowMs - 50_000),
      BotRequest(
        id: "done", botId: "b1", title: "Done", status: .delivered, createdAt: nowMs - 60_000, updatedAt: nowMs,
        endedAt: nowMs),
      BotRequest(
        id: "cancelled", botId: "b1", title: "Cancelled", status: .cancelled, createdAt: nowMs - 60_000,
        updatedAt: nowMs, endedAt: nowMs),
    ]
    #expect(
      BotTaskSections.build(from: desktopExample, now: now, calendar: calendar).todayCount(now: now, calendar: calendar)
        == 2)

    // Two delivered and one cancelled today -> Today is 2, matching the two listed below.
    let twoDoneOneCancelled = [
      BotRequest(
        id: "d1", botId: "b1", title: "Done 1", status: .delivered, createdAt: nowMs - 120_000,
        updatedAt: nowMs - 60_000, endedAt: nowMs - 60_000),
      BotRequest(
        id: "d2", botId: "b1", title: "Done 2", status: .delivered, createdAt: nowMs - 90_000,
        updatedAt: nowMs - 30_000, endedAt: nowMs - 30_000),
      BotRequest(
        id: "c1", botId: "b1", title: "Cancelled", status: .cancelled, createdAt: nowMs - 80_000,
        updatedAt: nowMs - 10_000, endedAt: nowMs - 10_000),
    ]
    let sections = BotTaskSections.build(from: twoDoneOneCancelled, now: now, calendar: calendar)
    #expect(sections.todayDone.count == 2)
    #expect(sections.todayCount(now: now, calendar: calendar) == 2)
    #expect(BotTaskSections.doneTodayCount(from: twoDoneOneCancelled, now: now, calendar: calendar) == 2)

    // Yesterday's running job is excluded; yesterday's job delivered today counts; retries collapse;
    // archived delivered work leaves Tasks' Today count but stays in doneTodayCount.
    let mixed = [
      BotRequest(
        id: "old-run", botId: "b1", title: "Old run", status: .running, createdAt: yesterdayMs, updatedAt: nowMs,
        startedAt: yesterdayMs),
      BotRequest(
        id: "old-done", botId: "b1", title: "Old done", status: .delivered, createdAt: yesterdayMs,
        updatedAt: nowMs - 5_000, endedAt: nowMs - 5_000),
      BotRequest(
        id: "retry-1", botId: "b1", title: "Retry 1", status: .failed, createdAt: nowMs - 40_000,
        updatedAt: nowMs - 35_000, endedAt: nowMs - 35_000, taskId: "t-retry", attempt: 1, supersededBy: "retry-2"),
      BotRequest(
        id: "retry-2", botId: "b1", title: "Retry 2", status: .delivered, createdAt: nowMs - 30_000,
        updatedAt: nowMs - 20_000, endedAt: nowMs - 20_000, taskId: "t-retry", attempt: 2),
      BotRequest(
        id: "archived", botId: "b1", title: "Archived", status: .delivered, createdAt: nowMs - 50_000,
        updatedAt: nowMs - 45_000, endedAt: nowMs - 45_000, archivedAt: nowMs - 1_000),
    ]
    #expect(
      BotTaskSections.build(from: mixed, now: now, calendar: calendar).todayCount(now: now, calendar: calendar) == 2)
    #expect(BotTaskSections.doneTodayCount(from: mixed, now: now, calendar: calendar) == 3)

    // Handed-off jobs created today (still running) or completed today count in handoff todayCount.
    let assistant = BotView(
      id: "b-pa", name: "Assistant", handle: "assistant", todayCount: 5,
      handoffs: [
        BotHandoffView(id: "ho-run", toBotId: "b-dev", status: .running, createdAt: nowMs - 30_000),
        BotHandoffView(
          id: "ho-done", toBotId: "b-dev", status: .completed, createdAt: nowMs - 90_000, endedAt: nowMs - 20_000),
        BotHandoffView(id: "ho-old", toBotId: "b-dev", status: .running, createdAt: yesterdayMs),
      ]
    )
    let handed = BotHandoffSections.build(for: assistant, requests: [], now: now, calendar: calendar)
    #expect(handed.todayCount(now: now, calendar: calendar) == 2)
  }

  @Test func droidCeilingsAndNonFullAutoHigh() {
    #expect(!BotPermissionMode.isFullAccess("auto-high", agentId: "droid"))
    #expect(!BotPermissionMode.isExactFullAccess("auto-high", agentId: "droid"))
    #expect(BotPermissionMode.normalizeModeAlias(harness: "droid", value: "full-access") == "full-access")
    #expect(BotPermissionMode.normalizeModeAlias(harness: "droid", value: "auto") == "auto-high")
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "spec", ceiling: .read))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "normal", ceiling: .read))
    #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-low", ceiling: .read))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-low", ceiling: .write))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-medium", ceiling: .write))
    #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-high", ceiling: .write))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-high", ceiling: .commands))
    #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "full-access", ceiling: .commands))

    // Hosts before 0.2.19 do not rank droid, so only their unranked rule applies.
    for oldVersion in ["0.2.17", "0.2.18"] {
      #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "spec", ceiling: .read, hostVersion: oldVersion))
      #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "normal", ceiling: .read, hostVersion: oldVersion))
      #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-low", ceiling: .read, hostVersion: oldVersion))
      #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-low", ceiling: .write, hostVersion: oldVersion))
      #expect(
        BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-medium", ceiling: .write, hostVersion: oldVersion))
      #expect(
        BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-high", ceiling: .write, hostVersion: oldVersion))
      #expect(
        BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-high", ceiling: .commands, hostVersion: oldVersion))
      #expect(BotPermissionMode.isAllowed(agentId: "doubao", mode: "default", ceiling: .read, hostVersion: oldVersion))
      #expect(BotPermissionMode.isAllowed(agentId: "doubao", mode: "plan", ceiling: .read, hostVersion: oldVersion))
      #expect(!BotPermissionMode.isAllowed(agentId: "doubao", mode: "auto", ceiling: .read, hostVersion: oldVersion))
      #expect(BotPermissionMode.isAllowed(agentId: "grok", mode: "plan", ceiling: .read, hostVersion: oldVersion))
    }
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "spec", ceiling: .read, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "normal", ceiling: .read, hostVersion: "0.2.19"))
    #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-low", ceiling: .read, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-low", ceiling: .write, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-medium", ceiling: .write, hostVersion: "0.2.19"))
    #expect(!BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-high", ceiling: .write, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "auto-high", ceiling: .commands, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "doubao", mode: "default", ceiling: .read, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "doubao", mode: "plan", ceiling: .read, hostVersion: "0.2.19"))
    #expect(!BotPermissionMode.isAllowed(agentId: "doubao", mode: "auto", ceiling: .read, hostVersion: "0.2.19"))
    #expect(BotPermissionMode.isAllowed(agentId: "grok", mode: "plan", ceiling: .read, hostVersion: "0.2.19"))
  }

  @Test func channelViewDecodesReplyReviewLenientlyAndComputesDefaultReplyMode() throws {
    func decode(_ raw: JSONValue) throws -> BotChannelView {
      let viaValue = try raw.decode(as: BotChannelView.self)
      let viaData = try JSONDecoder().decode(BotChannelView.self, from: JSONEncoder().encode(raw))
      #expect(viaValue == viaData)
      return viaValue
    }

    let autoChannel = try decode([
      "channelKey": "plugin:demo:main", "pluginId": "demo", "channelId": "main", "replyReview": false,
    ])
    #expect(autoChannel.replyReview == false)
    #expect(autoChannel.defaultReplyMode == "auto")

    let reviewChannel = try decode([
      "channelKey": "plugin:demo:main", "pluginId": "demo", "channelId": "main", "replyReview": true,
    ])
    #expect(reviewChannel.replyReview == true)
    #expect(reviewChannel.defaultReplyMode == "review_first")

    let omittedChannel = try decode([
      "channelKey": "plugin:demo:main", "pluginId": "demo", "channelId": "main",
    ])
    #expect(omittedChannel.replyReview == nil)
    #expect(omittedChannel.defaultReplyMode == "review_first")

    let badValues: [JSONValue] = [.null, "false", "true", 0, 1, [:], []]
    for bad in badValues {
      let decoded = try decode([
        "channelKey": "plugin:demo:main", "pluginId": "demo", "channelId": "main", "replyReview": bad,
      ])
      #expect(decoded.replyReview == nil)
      #expect(decoded.defaultReplyMode == "review_first")
    }

    // Explicit binding replyMode takes precedence over channel default.
    let explicitReview = BotChannelBinding(enabled: true, replyMode: "review_first")
    #expect((explicitReview.replyMode ?? autoChannel.defaultReplyMode) == "review_first")
    let explicitKettuOnly = BotChannelBinding(enabled: true, replyMode: "kettu_only")
    #expect((explicitKettuOnly.replyMode ?? autoChannel.defaultReplyMode) == "kettu_only")
    let explicitAuto = BotChannelBinding(enabled: true, replyMode: "auto")
    #expect((explicitAuto.replyMode ?? reviewChannel.defaultReplyMode) == "auto")
    let unset = BotChannelBinding(enabled: true, replyMode: nil)
    #expect((unset.replyMode ?? autoChannel.defaultReplyMode) == "auto")
    #expect((unset.replyMode ?? reviewChannel.defaultReplyMode) == "review_first")
  }

  @Test func channelBindingAnswersOthersAndToleratesMalformedAccessInBotList() throws {
    let pairedChannel = BotChannelView(
      channelKey: "plugin:tg:bot", pluginId: "tg", channelId: "bot",
      capabilities: BotChannelCapabilities(group: true, pairing: true))
    let openChannel = BotChannelView(
      channelKey: "plugin:gh:issues", pluginId: "gh", channelId: "issues",
      capabilities: BotChannelCapabilities(group: true, pairing: false))

    // No access on pairing channel -> only you
    #expect(!BotChannelBinding(enabled: true).answersOthers(on: pairedChannel))
    // Only owner -> only you
    #expect(!BotChannelBinding(enabled: true, access: ["owner": "act"]).answersOthers(on: pairedChannel))
    #expect(!BotChannelBinding(enabled: true, access: ["owner": "ask"]).answersOthers(on: pairedChannel))
    // Member ignored -> only you
    #expect(
      !BotChannelBinding(enabled: true, access: ["owner": "act", "member": "ignore"]).answersOthers(on: pairedChannel))
    // Member ask / act -> answers others
    #expect(
      BotChannelBinding(enabled: true, access: ["owner": "act", "member": "ask"]).answersOthers(on: pairedChannel))
    #expect(
      BotChannelBinding(enabled: true, access: ["owner": "act", "member": "act"]).answersOthers(on: pairedChannel))
    // Only one group in chatAccess lets member in -> answers others
    #expect(
      BotChannelBinding(
        enabled: true,
        access: ["owner": "act", "member": "ignore"],
        chatAccess: ["group-1": ["member": "ask"], "group-2": ["member": "ignore"]]
      ).answersOthers(on: pairedChannel))
    #expect(
      !BotChannelBinding(
        enabled: true,
        access: ["owner": "act", "member": "ignore"],
        chatAccess: ["group-1": ["owner": "act", "member": "ignore"]]
      ).answersOthers(on: pairedChannel))
    // Channel without pairing and no access -> answers others; explicit ignore closes it
    #expect(BotChannelBinding(enabled: true).answersOthers(on: openChannel))
    #expect(
      !BotChannelBinding(enabled: true, access: ["owner": "act", "other": "ignore"]).answersOthers(on: openChannel))

    // Bot-level check only considers enabled channels.
    let disabledOthers = BotView(
      id: "b1", name: "Dev", handle: "dev",
      channels: ["plugin:tg:bot": BotChannelBinding(enabled: false, access: ["owner": "act", "member": "ask"])])
    #expect(!disabledOthers.answersOthers(in: [pairedChannel]))
    let enabledOthers = BotView(
      id: "b2", name: "Dev", handle: "dev",
      channels: ["plugin:tg:bot": BotChannelBinding(enabled: true, access: ["owner": "act", "member": "ask"])])
    #expect(enabledOthers.answersOthers(in: [pairedChannel]))

    // Malformed access / chatAccess never fails BotList decoding or drops the binding.
    let rawList: JSONValue = [
      "bots": [
        [
          "id": "b-bad", "name": "Dev", "handle": "dev",
          "channels": [
            "plugin:tg:bot": [
              "enabled": true, "replyMode": "auto", "maxLevel": "commands",
              "access": "broken", "chatAccess": [1, 2, 3],
            ],
            "plugin:gh:issues": [
              "enabled": true,
              "access": ["member": 123],
              "chatAccess": ["g1": "bad", "g2": ["member": "act"]],
            ],
          ],
        ]
      ],
      "requests": [],
      "channels": [
        [
          "channelKey": "plugin:tg:bot", "pluginId": "tg", "channelId": "bot",
          "capabilities": ["pairing": true], "replyReview": false,
        ],
        [
          "channelKey": "plugin:gh:issues", "pluginId": "gh", "channelId": "issues",
          "capabilities": ["pairing": false], "replyReview": "wrong",
        ],
      ],
    ]
    let decodedList = try rawList.decode(as: BotList.self)
    #expect(try JSONDecoder().decode(BotList.self, from: JSONEncoder().encode(rawList)) == decodedList)
    #expect(decodedList.bots.count == 1)
    let bot = try #require(decodedList.bots.first)
    let tgBinding = try #require(bot.binding(for: "plugin:tg:bot"))
    #expect(tgBinding.enabled)
    #expect(tgBinding.replyMode == "auto")
    #expect(tgBinding.maxLevel == .commands)
    #expect(tgBinding.access == nil)
    #expect(tgBinding.chatAccess == nil)
    #expect(!tgBinding.answersOthers(on: pairedChannel))

    let ghBinding = try #require(bot.binding(for: "plugin:gh:issues"))
    #expect(ghBinding.access == nil)
    #expect(ghBinding.chatAccess == ["g2": ["member": "act"]])
    #expect(ghBinding.answersOthers(on: openChannel))

    // Patch payload never carries access or chatAccess.
    let patchJson = BotChannelBindingPatch(enabled: true, replyMode: "auto", maxLevel: .commands).json
    #expect(patchJson["access"] == nil)
    #expect(patchJson["chatAccess"] == nil)
  }

  @Test func permissionCapInfoOnlyBlocksDispatchWhenPausedNotAtDailyLimit() {
    let limited = BotView(
      id: "b-limit", name: "Dev", handle: "dev",
      limits: BotLimits(maxConcurrent: 2, maxDaily: 20, timeLimitMinutes: 30),
      paused: false, todayCount: 20)
    let limitCap = BotPermissionCapInfo(bot: limited)
    #expect(limitCap.isDailyLimitReached)
    #expect(limitCap.remainingDailyDispatches == 0)
    #expect(limitCap.dispatchBlocker == nil)
    #expect(limitCap.canDispatch)

    let paused = BotView(
      id: "b-paused", name: "Dev", handle: "dev",
      limits: BotLimits(maxDaily: 20),
      paused: true, todayCount: 0)
    let pausedCap = BotPermissionCapInfo(bot: paused)
    #expect(pausedCap.dispatchBlocker == .paused)
    #expect(!pausedCap.canDispatch)
  }

  @Test func channelViewTakesPrivateChatsMatchesDesktopRule() {
    let conn = BotChannelConnectionView(id: "c1", botId: "b1", active: true, state: .connected)
    let otherConn = BotChannelConnectionView(id: "c2", botId: "other", active: true, state: .connected)
    let spec = BotChannelConnectionSpec(fields: [])

    let directOneToOne = BotChannelView(
      channelKey: "plugin:tg:bot", pluginId: "tg", channelId: "bot",
      capabilities: BotChannelCapabilities(direct: true, group: true),
      mode: .connections, connections: [conn])
    #expect(directOneToOne.takesPrivateChats(for: "b1"))
    #expect(!directOneToOne.takesPrivateChats(for: "missing"))

    let inferredConnections = BotChannelView(
      channelKey: "plugin:tg:bot", pluginId: "tg", channelId: "bot",
      capabilities: BotChannelCapabilities(direct: true),
      mode: nil, connection: spec, connections: [conn])
    #expect(inferredConnections.takesPrivateChats(for: "b1"))

    let directFalse = BotChannelView(
      channelKey: "plugin:gh:issues", pluginId: "gh", channelId: "issues",
      capabilities: BotChannelCapabilities(direct: false, group: true),
      mode: .connections, connections: [conn])
    #expect(!directFalse.takesPrivateChats(for: "b1"))

    let directNil = BotChannelView(
      channelKey: "plugin:gh:issues", pluginId: "gh", channelId: "issues",
      capabilities: BotChannelCapabilities(direct: nil, group: true),
      mode: .connections, connections: [conn])
    #expect(!directNil.takesPrivateChats(for: "b1"))

    let noOwnConn = BotChannelView(
      channelKey: "plugin:tg:bot", pluginId: "tg", channelId: "bot",
      capabilities: BotChannelCapabilities(direct: true),
      mode: .connections, connections: [otherConn])
    #expect(!noOwnConn.takesPrivateChats(for: "b1"))

    let sharedChannel = BotChannelView(
      channelKey: "plugin:slack:shared", pluginId: "slack", channelId: "shared",
      capabilities: BotChannelCapabilities(direct: true, group: true),
      mode: .shared, connections: [conn])
    #expect(!sharedChannel.takesPrivateChats(for: "b1"))
  }

  @Test func botWorkSessionTargetResolvesLocalPairedAndUnpairedComputers() {
    let paired: Set<String> = ["host-a", "host-b"]
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: "s1", targetHostId: nil, fallbackHostId: "host-a", isPaired: paired.contains)
        == .open(hostId: "host-a", sessionId: "s1"))
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: "s1", targetHostId: "", fallbackHostId: "host-a", isPaired: paired.contains)
        == .open(hostId: "host-a", sessionId: "s1"))
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: "s1", targetHostId: "host-a", fallbackHostId: "host-a", isPaired: paired.contains)
        == .open(hostId: "host-a", sessionId: "s1"))
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: "s1", targetHostId: "host-b", fallbackHostId: "host-a", isPaired: paired.contains)
        == .open(hostId: "host-b", sessionId: "s1"))
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: "s1", targetHostId: "host-unpaired", fallbackHostId: "host-a", isPaired: paired.contains)
        == .computerNotPaired)
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: nil, targetHostId: "host-unpaired", fallbackHostId: "host-a", isPaired: paired.contains)
        == nil)
    #expect(
      BotWorkSessionTarget.resolve(
        sessionId: "", targetHostId: "host-b", fallbackHostId: "host-a", isPaired: paired.contains)
        == nil)
  }

  @Test func waitingWorkWebhookOnUnpairedHostResolvesToComputerNotPaired() {
    let bot = BotView(id: "b1", name: "Ops", handle: "ops")
    let request = BotRequest(
      id: "req-hook", botId: "b1", status: .waitingUser, source: .init(kind: .webhook),
      targetHostId: "host-unpaired", sessionId: "s-hook",
      projectPath: "/srv/app", projectName: "app", agentId: "codex", prompt: "deploy",
      createdAt: 1_000, updatedAt: 2_000)
    let board = BotTaskBoard(
      bot: bot, requests: [request], handed: BotHandoffSections(), bots: [bot],
      summary: { _, _ in nil })
    #expect(board.waitingWork.map(\.id) == ["req-hook"])
    let paired: Set<String> = ["host-home"]
    let target = BotWorkSessionTarget.resolve(
      sessionId: board.waitingWork.first?.sessionId,
      targetHostId: board.waitingWork.first?.targetHostId,
      fallbackHostId: "host-home",
      isPaired: paired.contains)
    #expect(target == .computerNotPaired)
  }
}

private struct V2RecordingChannel: HostChannel {
  let handler: @Sendable (String, JSONValue) async throws -> JSONValue

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try await handler(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}
