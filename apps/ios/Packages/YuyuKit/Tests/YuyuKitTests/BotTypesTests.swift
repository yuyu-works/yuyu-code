import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct BotTypesTests {
  @Test func dispatchFailureLeavesWorktreeAndWorkPending() throws {
    let data = Data(
      """
      {"id":"req","botId":"bot","worktree":true,"status":"failed","error":"Dispatch refused",
       "startedAt":null,"sessionId":null,"branch":null,"endedAt":20}
      """.utf8)
    let request = try JSONDecoder().decode(BotRequest.self, from: data)
    #expect(request.status == .failed)
    #expect(request.error == "Dispatch refused")
    #expect(request.executionProgress.worktree == .pending)
    #expect(request.executionProgress.work == .pending)
  }

  @Test func requestsWithoutAStartHaveNoWorkProgress() {
    for status in [
      BotRequestStatus.received, .queued, .waitingHost, .waitingUser, .approvalTimeout, .cancelled, .expired,
    ] {
      let request = BotRequest(id: "req", botId: "bot", title: "", worktree: true, status: status)
      #expect(request.executionProgress.worktree == .pending)
      #expect(request.executionProgress.work == .pending)
    }

    // A restart clears the start time but can leave the old branch behind.
    let retry = BotRequest(
      id: "req", botId: "bot", title: "", worktree: true, branch: "old", sessionId: "", status: .failed)
    #expect(retry.executionProgress.worktree == .pending)
    #expect(retry.executionProgress.work == .pending)
  }

  @Test func remoteFailureAfterSessionCreationKeepsTheStart() {
    var request = BotRequest(
      id: "req", botId: "bot", title: "", targetHostId: "remote", worktree: true,
      branch: "topic", sessionId: "session", status: .failed, error: "Dispatch refused", startedAt: 10)
    #expect(request.executionProgress.worktree == .done)
    #expect(request.executionProgress.work == .failed)

    request.sessionId = nil
    request.branch = nil
    #expect(request.executionProgress.worktree == .done)
    #expect(request.executionProgress.work == .failed)
  }

  @Test func releasedWorkKeepsItsProgressWhileWaitingToResume() {
    var request = BotRequest(
      id: "req", botId: "bot", title: "", worktree: true, sessionId: "session", status: .waitingUser, startedAt: 10)
    for status in [BotRequestStatus.waitingUser, .approvalTimeout, .queued] {
      request.status = status
      request.releasedAt = status == .waitingUser ? nil : 20
      #expect(request.executionProgress.worktree == .done)
      #expect(request.executionProgress.work == .active)
    }
    request.status = .expired
    #expect(request.executionProgress.work == .failed)
  }

  @Test func workInPlaceCanRunAndDeliverWithoutABranch() {
    var request = BotRequest(
      id: "req", botId: "bot", title: "", worktree: false, status: .running, startedAt: 10, inPlace: true)
    #expect(request.executionProgress.work == .active)
    request.status = .delivered
    #expect(request.executionProgress.work == .done)
  }

  @Test func countsOpenRoutineApprovalAfterTimeoutOnce() {
    var request = BotRequest(
      id: "run", botId: "bot", title: "Triage", source: .init(kind: .routine),
      status: .approvalTimeout, escalatedEntryId: "card")

    func count(_ chatCount: Int = 0) -> Int {
      BotRequest.waitingWorkCount(for: "bot", requests: [request], chatCount: chatCount)
    }

    #expect(count() == 1)
    #expect(count(1) == 2)
    #expect(count(2) == 3)
    request.escalatedEntryId = nil
    #expect(count() == 0)
    request.escalatedEntryId = ""
    #expect(count() == 0)
    request.status = .waitingUser
    #expect(count() == 1)
    request.supersededBy = "retry"
    #expect(count() == 0)
    request.supersededBy = nil
    request.archivedAt = 1
    #expect(count() == 0)
  }

  @Test func countsRoutineApprovalsSeparatelyFromChatCards() {
    let routine = BotRequest(
      id: "run", botId: "bot", title: "Triage", source: .init(kind: .routine),
      status: .approvalTimeout, escalatedEntryId: "run-card")
    let work = BotRequest(
      id: "work", botId: "bot", title: "Review", source: .init(kind: .main),
      status: .approvalTimeout, escalatedEntryId: "chat-card")
    let requests = [routine, work]

    #expect(BotRequest.waitingWorkCount(for: "bot", requests: requests, chatCount: 0) == 2)
    #expect(BotRequest.waitingWorkCount(for: "bot", requests: requests, chatCount: 1) == 2)
    #expect(BotRequest.waitingWorkCount(for: "bot", requests: requests, chatCount: 2) == 3)
    #expect(BotRequest.waitingWorkCount(for: "other", requests: requests, chatCount: 1) == 1)
  }

  @Test func countsAHandedOutJobOnlyInTheChatThatAsksForIt() {
    let job = BotRequest(
      id: "job", botId: "quotes", title: "January quote", source: .init(kind: .handoff),
      sessionId: "s-job", status: .waitingUser, escalatedEntryId: "card", escalatedSessionId: "s-asks")
    var assistant = BotView(
      id: "assistant", name: "My Assistant", handle: "assistant",
      chats: [BotChat(id: "c-asks", kind: .user, sessionId: "s-asks")])
    let quotes = BotView(id: "quotes", name: "Quotes", handle: "quotes")

    func count() -> Int {
      BotRequest.waitingWorkCount(for: "quotes", requests: [job], bots: [quotes, assistant], chatCount: 0)
    }

    #expect(count() == 0)
    #expect(job.askingBot(in: [quotes, assistant])?.id == "assistant")
    // The computer counts it with the job's own Bot again once the chat is archived.
    assistant.chats?[0].archived = true
    #expect(count() == 1)
    // A job its own Bot's chat asks for is that Bot's.
    assistant.id = "quotes"
    assistant.chats?[0].archived = false
    #expect(BotRequest.waitingWorkCount(for: "quotes", requests: [job], bots: [assistant], chatCount: 0) == 1)
  }

  // MARK: - JSON decoding

  @Test func decodesBotListWithPluginChannelsBindingsAndRequests() throws {
    let json = #"""
      {
        "bots": [
          {
            "id": "bot-1",
            "name": "Dev Manager",
            "handle": "dev",
            "description": "Coordinates local and remote repos",
            "avatar": { "kind": "preset", "preset": "architect", "palette": "fox" },
            "agentId": "claude-code",
            "model": "claude-sonnet-4-5",
            "effort": "high",
            "targets": [
              { "hostId": null, "projectPath": "/Users/dev/kettu", "projectName": "kettu" },
              { "hostId": "host-linux", "projectPath": "/srv/relay", "projectName": "relay" }
            ],
            "scope": { "level": "commands", "web": true },
            "limits": { "maxConcurrent": 4, "maxDaily": 50, "timeLimitMinutes": 60, "maxUnattendedRounds": 10 },
            "channels": {
              "plugin:kettu-telegram:bot": {
                "enabled": true,
                "replyMode": "summary"
              },
              "plugin:kettu-github:issues": {
                "enabled": true,
                "replyMode": "review_first",
                "scope": ["KettuAI/kettu", "KettuAI/ios"]
              }
            },
            "paused": false,
            "mainSessionId": "sess-main-1",
            "createdAt": 1700000000000,
            "updatedAt": 1700000500000,
            "roleMarkdown": "# Dev Manager\nKeep builds green.",
            "status": "needs_you",
            "activeCount": 2,
            "needsYouCount": 1,
            "pendingHostCount": 0,
            "todayCount": 8,
            "memoryCount": 3,
            "lastActivityAt": 1700000600000
          }
        ],
        "requests": [
          {
            "id": "req-1",
            "botId": "bot-1",
            "title": "Fix relay reconnect race",
            "prompt": "Fix the reconnect race in internal/tunnel",
            "source": {
              "kind": "channel",
              "channelKey": "plugin:kettu-telegram:bot",
              "channelTitle": "Telegram Bot",
              "channelShortLabel": "TG",
              "deliveryId": "del-42",
              "chatId": "12345",
              "senderLabel": "Owner",
              "repliedAt": null
            },
            "targetHostId": "host-linux",
            "targetHostName": "Linux DevBox",
            "targetPlatform": "linux",
            "projectPath": "/srv/relay",
            "projectName": "relay",
            "agentId": "codex",
            "model": "gpt-5.2-codex",
            "scope": { "level": "commands", "web": false },
            "worktree": true,
            "branch": "fix/reconnect",
            "sessionId": "sess-work-1",
            "status": "waiting_user",
            "summary": null,
            "error": null,
            "dedupKey": "ch:plugin:kettu-telegram:bot:99",
            "createdAt": 1700000500000,
            "updatedAt": 1700000600000,
            "startedAt": 1700000510000,
            "endedAt": null,
            "archivedAt": null
          }
        ],
        "channels": [
          {
            "channelKey": "plugin:kettu-telegram:bot",
            "pluginId": "kettu-telegram",
            "pluginName": "kettu-telegram",
            "pluginTitle": "Telegram Bridge",
            "pluginIcon": "icon.png",
            "channelId": "bot",
            "title": { "en": "Telegram", "zh-CN": "Telegram" },
            "description": { "en": "Chat with Bots over Telegram", "zh-CN": "通过 Telegram 与 Bot 对话" },
            "shortLabel": "TG",
            "capabilities": {
              "direct": true,
              "group": true,
              "pairing": true,
              "replyModes": ["summary", "full"],
              "scopes": false
            },
            "howToAsk": "@{{handle}} <task>",
            "missingRequiredSettings": [],
            "config": {
              "enabled": true,
              "defaultBotId": "bot-1",
              "ownerIds": ["12345"],
              "allowGroupMention": true,
              "allowedChatIds": ["-1001"]
            },
            "state": "connected",
            "detail": "@kettu_dev_bot",
            "connectedAt": 1700000200000,
            "pairingCode": { "code": "654321", "expiresAt": 1700000900000 }
          },
          {
            "channelKey": "plugin:kettu-github:issues",
            "pluginId": "kettu-github",
            "pluginName": "kettu-github",
            "pluginTitle": "GitHub Connector",
            "pluginIcon": null,
            "channelId": "issues",
            "title": { "en": "GitHub Issues", "zh-CN": "GitHub 议题" },
            "shortLabel": "GH",
            "capabilities": {
              "direct": false,
              "group": true,
              "pairing": false,
              "replyModes": ["review_first", "auto", "kettu_only"],
              "scopes": true
            },
            "howToAsk": "@kettu-bots @{{handle}} <task>",
            "missingRequiredSettings": ["webhookSecret"],
            "config": {
              "enabled": false,
              "defaultBotId": null,
              "ownerIds": [],
              "allowGroupMention": false,
              "allowedChatIds": []
            },
            "state": "off",
            "detail": null,
            "connectedAt": null,
            "pairingCode": null
          }
        ]
      }
      """#

    let list = try JSONDecoder().decode(BotList.self, from: Data(json.utf8))
    #expect(list.bots.count == 1)
    let bot = try #require(list.bots.first)
    #expect(bot.id == "bot-1")
    #expect(bot.handle == "dev")
    #expect(bot.status == .needsYou)
    #expect(bot.needsYouCount == 1)
    #expect(bot.activeCount == 2)
    #expect(bot.todayCount == 8)
    #expect(bot.limits.maxDaily == 50)
    #expect(bot.binding(for: "plugin:kettu-telegram:bot")?.enabled == true)
    #expect(bot.binding(for: "plugin:kettu-telegram:bot")?.replyMode == "summary")
    #expect(bot.binding(for: "plugin:kettu-github:issues")?.scope == ["KettuAI/kettu", "KettuAI/ios"])
    if case .preset(let preset, let palette, _, _) = bot.avatar {
      #expect(preset == .architect)
      #expect(preset.animalName == "fox")
      #expect(preset.assetName == "BotAvatar-fox")
      #expect(palette == .fox)
    } else {
      Issue.record("Expected preset avatar")
    }

    let request = try #require(list.requests.first)
    #expect(request.id == "req-1")
    #expect(request.status == .waitingUser)
    #expect(request.status.isWorking)
    #expect(!request.status.isTerminal)
    #expect(request.source.kind == .channel)
    #expect(request.source.kind.isExternal)
    #expect(request.source.channelKey == "plugin:kettu-telegram:bot")
    #expect(request.source.deliveryId == "del-42")
    #expect(request.source.badgeLabel == "TG")
    #expect(request.sessionId == "sess-work-1")

    #expect(list.channels.count == 2)
    let firstChannel = list.channels[0]
    #expect(firstChannel.shortLabel == "TG")
    #expect(firstChannel.state == .connected)
    #expect(firstChannel.config.defaultBotId == "bot-1")
    #expect(firstChannel.pairingCode?.code == "654321")
    #expect(firstChannel.formattedHowToAsk(handle: "dev") == "@dev <task>")
    #expect(firstChannel.shownTitle(locale: "en") == "Telegram")

    let secondChannel = list.channels[1]
    #expect(secondChannel.shownTitle(locale: "zh-CN") == "GitHub 议题")
    #expect(secondChannel.missingRequiredSettings == ["webhookSecret"])
    #expect(secondChannel.capabilities.scopes == true)
    #expect(secondChannel.capabilities.replyModes == ["review_first", "auto", "kettu_only"])
  }

  @Test func decodesMonogramImageAvatarsAndPresetMapping() throws {
    let monogramData = Data(#"{"kind":"monogram","text":"PR","palette":"indigo"}"#.utf8)
    let monogram = try JSONDecoder().decode(BotAvatar.self, from: monogramData)
    #expect(monogram == .monogram(text: "PR", palette: .indigo))

    let imageData = Data(#"{"kind":"image","file":"avatar.webp","crop":{"x":0.1,"y":-0.2,"scale":1.5}}"#.utf8)
    let image = try JSONDecoder().decode(BotAvatar.self, from: imageData)
    #expect(image == .image(file: "avatar.webp", crop: .init(x: 0.1, y: -0.2, scale: 1.5)))

    let expected: [(BotAvatarPreset, String)] = [
      (.architect, "fox"),
      (.owl, "owl"),
      (.sentinel, "penguin"),
      (.scribe, "bear"),
      (.courier, "rabbit"),
      (.compass, "lion"),
      (.anvil, "elephant"),
      (.spark, "whale"),
    ]
    for (preset, animal) in expected {
      #expect(preset.animalName == animal)
      #expect(preset.assetName == "BotAvatar-\(animal)")
    }
    #expect(BotAvatarPreset.allPresets.count == 12)
  }

  @Test func keepsAvatarSetAndOutfitThroughASave() throws {
    func saved(_ json: String) throws -> [String: Any] {
      let avatar = try JSONDecoder().decode(BotAvatar.self, from: Data(json.utf8))
      let data = try JSONEncoder().encode(avatar)
      return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    let plush = try saved(#"{"kind":"preset","preset":"owl","palette":"indigo","set":"blob","outfit":"glasses"}"#)
    #expect(plush["set"] as? String == "blob")
    #expect(plush["outfit"] as? String == "glasses")
    // A set or outfit only a newer app draws goes back as it came.
    let newer = try saved(#"{"kind":"preset","preset":"fox","palette":"fox","set":"robot","outfit":"cape"}"#)
    #expect(newer["set"] as? String == "robot")
    #expect(newer["outfit"] as? String == "cape")
    // Saved before sets: none is added, so the host keeps the look it stores.
    let before = try saved(#"{"kind":"preset","preset":"owl","palette":"indigo"}"#)
    #expect(before["set"] == nil)
    #expect(before["outfit"] == nil)
    // One that is not an id is dropped, not the whole avatar.
    let odd = try saved(#"{"kind":"preset","preset":"fox","palette":"fox","set":42,"outfit":"<b>"}"#)
    #expect(odd["preset"] as? String == "fox")
    #expect(odd["set"] == nil)
    #expect(odd["outfit"] == nil)
  }

  @Test func drawsAnUnknownSetAsAMonsterAndPlushWearingNothing() throws {
    func look(_ json: String) throws -> (BotAvatarSet, BotAvatarOutfit) {
      let avatar = try JSONDecoder().decode(BotAvatar.self, from: Data(json.utf8))
      return (avatar.drawnSet, avatar.drawnOutfit)
    }
    #expect(try look(#"{"kind":"preset","preset":"owl","palette":"indigo"}"#) == (.geo, .none))
    #expect(try look(#"{"kind":"preset","preset":"owl","palette":"indigo","outfit":"crown"}"#) == (.geo, .crown))
    #expect(
      try look(#"{"kind":"preset","preset":"owl","palette":"indigo","set":"blob","outfit":"crown"}"#) == (.blob, .none))
    #expect(
      try look(#"{"kind":"preset","preset":"owl","palette":"indigo","set":"robot","outfit":"cape"}"#) == (.geo, .none))
    #expect(try look(#"{"kind":"monogram","text":"PR","palette":"indigo"}"#) == (.geo, .none))
  }

  private struct StringCatalog: Decodable {
    struct Entry: Decodable {
      struct Localization: Decodable {
        struct Unit: Decodable { let value: String }
        let stringUnit: Unit?
      }
      let localizations: [String: Localization]?
    }
    let strings: [String: Entry]

    func value(for key: String, lang: String) -> String? {
      strings[key]?.localizations?[lang]?.stringUnit?.value
    }
  }

  @Test func workSessionDraftUsesLocalizedQuotesWithoutAnInternalId() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let source = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Bots/BotThreadCardsV2.swift"), encoding: .utf8)
    let catalog = try JSONDecoder().decode(
      StringCatalog.self, from: Data(contentsOf: iosRoot.appendingPathComponent("YuyuCode/Resources/Yuyu.xcstrings")))
    #expect(!source.contains("session.title ?? model.id"))
    #expect(source.contains(#"String(localized: "About “\(title)”: ", table: "Yuyu")"#))
    #expect(source.contains(#"String(localized: "About this session: ", table: "Yuyu")"#))
    for (key, zh) in [("About “%@”: ", "关于“%@”："), ("About this session: ", "关于本会话：")] {
      #expect(catalog.value(for: key, lang: "zh-Hans") == zh)
      #expect((catalog.value(for: key, lang: "en") ?? key) == key)
    }
  }

  @Test func avatarPickerLabelsMatchDesktopCatalogInBothLanguages() throws {
    // Packages/YuyuKit/Tests/YuyuKitTests/BotTypesTests.swift -> apps/ios and repo root.
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    let repoRoot = iosRoot.deletingLastPathComponent().deletingLastPathComponent()

    struct BotsLocale: Decodable {
      struct Avatar: Decodable {
        let paletteLabel: String
        let palettes: [String: String]
      }
      let avatar: Avatar
    }
    struct YuyuLocale: Decodable {
      struct Avatar: Decodable {
        let sets: [String: String]
        let outfit: String
        let outfits: [String: String]
        let plush: [String: String]
      }
      let avatar: Avatar
    }

    let decoder = JSONDecoder()
    let catalog = try decoder.decode(
      StringCatalog.self,
      from: Data(contentsOf: iosRoot.appendingPathComponent("YuyuCode/Resources/Yuyu.xcstrings")))
    let enBots = try decoder.decode(
      BotsLocale.self,
      from: Data(contentsOf: repoRoot.appendingPathComponent("src/shared/locales/en/bots.json"))
    ).avatar
    let zhBots = try decoder.decode(
      BotsLocale.self,
      from: Data(contentsOf: repoRoot.appendingPathComponent("src/shared/locales/zh-CN/bots.json"))
    ).avatar
    let enYuyu = try decoder.decode(
      YuyuLocale.self,
      from: Data(contentsOf: repoRoot.appendingPathComponent("src/shared/locales/en/yuyu.json"))
    ).avatar
    let zhYuyu = try decoder.decode(
      YuyuLocale.self,
      from: Data(contentsOf: repoRoot.appendingPathComponent("src/shared/locales/zh-CN/yuyu.json"))
    ).avatar

    func value(_ key: String, lang: String) throws -> String {
      try #require(catalog.value(for: key, lang: lang), "Missing \(lang) label for \(key)")
    }

    #expect(try value(BotAvatarPalette.groupLabelKey, lang: "en") == enBots.paletteLabel)
    #expect(try value(BotAvatarPalette.groupLabelKey, lang: "zh-Hans") == zhBots.paletteLabel)

    var enPalettes: Set<String> = []
    var zhPalettes: Set<String> = []
    for palette in BotAvatarPalette.allCases {
      let en = try value(palette.labelKey, lang: "en")
      let zh = try value(palette.labelKey, lang: "zh-Hans")
      #expect(en == enBots.palettes[palette.rawValue])
      #expect(zh == zhBots.palettes[palette.rawValue])
      #expect(en != palette.rawValue)
      #expect(zh != palette.rawValue)
      enPalettes.insert(en)
      zhPalettes.insert(zh)
    }
    #expect(enPalettes.count == BotAvatarPalette.allCases.count)
    #expect(zhPalettes.count == BotAvatarPalette.allCases.count)

    for set in BotAvatarSet.allCases {
      #expect(try value(set.labelKey, lang: "en") == enYuyu.sets[set.rawValue])
      #expect(try value(set.labelKey, lang: "zh-Hans") == zhYuyu.sets[set.rawValue])
    }

    #expect(try value(BotAvatarOutfit.groupLabelKey, lang: "en") == enYuyu.outfit)
    #expect(try value(BotAvatarOutfit.groupLabelKey, lang: "zh-Hans") == zhYuyu.outfit)
    for outfit in BotAvatarOutfit.allCases {
      #expect(try value(outfit.labelKey, lang: "en") == enYuyu.outfits[outfit.rawValue])
      #expect(try value(outfit.labelKey, lang: "zh-Hans") == zhYuyu.outfits[outfit.rawValue])
    }

    for preset in BotAvatarPreset.allPresets {
      #expect(try !value(preset.labelKey(in: .geo), lang: "en").isEmpty)
      #expect(try !value(preset.labelKey(in: .geo), lang: "zh-Hans").isEmpty)
      #expect(try value(preset.labelKey(in: .blob), lang: "en") == enYuyu.plush[preset.rawValue])
      #expect(try value(preset.labelKey(in: .blob), lang: "zh-Hans") == zhYuyu.plush[preset.rawValue])
    }
  }

  @Test func stringCatalogDecodesEntriesWithVariationsOrWithoutLocalizations() throws {
    let json = #"""
      {
        "sourceLanguage": "en",
        "strings": {
          "bot.avatar.palettes.fox": {
            "extractionState": "manual",
            "localizations": {
              "en": { "stringUnit": { "state": "translated", "value": "Tangerine" } },
              "zh-Hans": { "stringUnit": { "state": "translated", "value": "柑橘橙" } }
            }
          },
          "untranslated.key": {
            "extractionState": "manual"
          },
          "plural.chats": {
            "extractionState": "manual",
            "localizations": {
              "en": {
                "variations": {
                  "plural": {
                    "one": { "stringUnit": { "state": "translated", "value": "%lld chat" } },
                    "other": { "stringUnit": { "state": "translated", "value": "%lld chats" } }
                  }
                }
              }
            }
          }
        },
        "version": "1.0"
      }
      """#
    let catalog = try JSONDecoder().decode(StringCatalog.self, from: Data(json.utf8))
    #expect(catalog.value(for: "bot.avatar.palettes.fox", lang: "en") == "Tangerine")
    #expect(catalog.value(for: "bot.avatar.palettes.fox", lang: "zh-Hans") == "柑橘橙")
    #expect(catalog.value(for: "untranslated.key", lang: "en") == nil)
    #expect(catalog.value(for: "plural.chats", lang: "en") == nil)
  }

  @Test func requestSourceBadgeFallsBackToChannelTitle() {
    let withShort = BotRequestSource(kind: .channel, channelTitle: "Custom Webhook", channelShortLabel: "API")
    #expect(withShort.badgeLabel == "API")

    let titleOnly = BotRequestSource(kind: .channel, channelTitle: "Custom Webhook", channelShortLabel: "  ")
    #expect(titleOnly.badgeLabel == "Custom Webhook")

    let empty = BotRequestSource(kind: .routine)
    #expect(empty.badgeLabel == nil)
  }

  @Test func decodesSessionSummaryOriginAndBotRefWithoutBreakingOlderHosts() throws {
    let botWorkJSON = #"""
      {
        "id": "s-work",
        "agentId": "codex",
        "projectPath": "/srv/relay",
        "scratch": false,
        "title": "Fix relay race",
        "status": "awaiting_permission",
        "attention": "permission",
        "permissionCount": 1,
        "createdAt": 100,
        "updatedAt": 200,
        "parentId": null,
        "origin": "bot_work",
        "bot": {
          "botId": "bot-1",
          "role": "work",
          "requestId": "req-1",
          "homeHostId": "host-mac",
          "botName": "Dev Manager",
          "botHandle": "dev",
          "sourceKind": "channel"
        },
        "description": null,
        "missing": false
      }
      """#
    let activeWork = try JSONDecoder().decode(SessionSummary.self, from: Data(botWorkJSON.utf8))
    #expect(activeWork.origin == .botWork)
    #expect(activeWork.isBotWork)
    #expect(activeWork.bot?.botHandle == "dev")
    #expect(activeWork.bot?.sourceKind == .channel)
    // A work session that does not say where it shows follows its Bot, which keeps it by default.
    #expect(!activeWork.isHiddenFromNormalProjectList)
    #expect(!activeWork.isProjectListed())
    #expect(activeWork.isProjectListed(shownBotIds: ["bot-1"]))
    #expect(!activeWork.isVisibleInArchive)

    var runningTurnOne = activeWork
    runningTurnOne.status = .running
    runningTurnOne.attention = .none
    runningTurnOne.permissionCount = 0
    runningTurnOne.lastTurn = nil
    #expect(!runningTurnOne.isProjectListed())
    #expect(runningTurnOne.isProjectListed(shownBotIds: ["bot-1"]))

    // What the session says wins over its Bot's setting.
    var shownWork = activeWork
    shownWork.bot?.visibility = .project
    #expect(shownWork.isProjectListed())
    var privateWork = activeWork
    privateWork.bot?.visibility = .botPrivate
    #expect(!privateWork.isProjectListed(shownBotIds: ["bot-1"]))
    let coded = try JSONDecoder().decode(SessionSummary.self, from: JSONEncoder().encode(shownWork))
    #expect(coded.bot?.visibility == .project)
    // One this version does not know keeps the session out of projects and still decodes.
    let unknown = botWorkJSON.replacingOccurrences(
      of: "\"role\": \"work\",", with: "\"role\": \"work\", \"visibility\": \"team\",")
    let unknownWork = try JSONDecoder().decode(SessionSummary.self, from: Data(unknown.utf8))
    #expect(unknownWork.bot?.visibility == .botPrivate)

    var scratchWork = shownWork
    scratchWork.scratch = true
    #expect(!scratchWork.isProjectListed(shownBotIds: ["bot-1"]))

    var archivedWork = activeWork
    archivedWork.archivedAt = 300
    // Archived bot_work stays visible in archived lists.
    #expect(!archivedWork.isHiddenFromNormalProjectList)
    #expect(archivedWork.isVisibleInArchive)

    let legacyJSON = #"""
      {
        "id": "s-user",
        "agentId": "claude-code",
        "projectPath": "/Users/dev/kettu",
        "scratch": false,
        "title": "Normal session",
        "status": "ready",
        "attention": "none",
        "permissionCount": 0,
        "createdAt": 100,
        "updatedAt": 200,
        "parentId": null,
        "origin": "user",
        "description": null,
        "missing": false
      }
      """#
    let legacy = try JSONDecoder().decode(SessionSummary.self, from: Data(legacyJSON.utf8))
    #expect(legacy.origin == .user)
    #expect(legacy.bot == nil)
    #expect(!legacy.isHiddenFromNormalProjectList)
    #expect(legacy.isProjectListed())

    var botMain = legacy
    botMain.origin = .botMain
    botMain.archivedAt = 400
    #expect(botMain.isHiddenFromNormalProjectList)
    #expect(!botMain.isProjectListed())
    #expect(!botMain.isVisibleInArchive)
  }

  @Test func decodesAndEncodesShowWorkInProjects() throws {
    let defaultJSON = #"""
      {
        "id": "bot-default",
        "name": "Builder",
        "handle": "builder",
        "agentId": "claude-code"
      }
      """#
    let defaultBot = try JSONDecoder().decode(BotView.self, from: Data(defaultJSON.utf8))
    #expect(defaultBot.showWorkInProjects == nil)
    #expect(defaultBot.showsWorkInProjects == false)

    let hiddenJSON = #"""
      {
        "id": "bot-hidden",
        "name": "Hidden",
        "handle": "hidden",
        "agentId": "claude-code",
        "showWorkInProjects": false
      }
      """#
    let hiddenBot = try JSONDecoder().decode(BotView.self, from: Data(hiddenJSON.utf8))
    #expect(hiddenBot.showWorkInProjects == false)
    #expect(hiddenBot.showsWorkInProjects == false)

    let disablePatch = BotChanges(showWorkInProjects: false)
    let disableData = try JSONEncoder().encode(disablePatch)
    let decodedDisable = try JSONDecoder().decode(BotChanges.self, from: disableData)
    #expect(decodedDisable.showWorkInProjects == false)

    let enablePatch = BotChanges(showWorkInProjects: true)
    let enableData = try JSONEncoder().encode(enablePatch)
    let decodedEnable = try JSONDecoder().decode(BotChanges.self, from: enableData)
    #expect(decodedEnable.showWorkInProjects == true)

    let emptyPatch = BotChanges()
    let emptyObject = try JSONSerialization.jsonObject(with: JSONEncoder().encode(emptyPatch)) as? [String: Any]
    #expect(emptyObject?["showWorkInProjects"] == nil)

    let draft = BotDraft(name: "Quiet Bot", showWorkInProjects: false)
    let draftData = try JSONEncoder().encode(draft)
    let decodedDraft = try JSONDecoder().decode(BotDraft.self, from: draftData)
    #expect(decodedDraft.showWorkInProjects == false)
  }

  @Test func decodesBotThreadEntriesWithOptionalAndUnknownFields() throws {
    let dispatchJSON: JSONObject = [
      "kind": "bot_dispatch",
      "id": "e-dispatch-1",
      "requestId": "req-1",
      "botId": "bot-1",
      "title": "Sync relay docs",
      "targetHostId": .null,
      "targetHostName": "MacBook Pro",
      "targetPlatform": "darwin",
      "projectPath": "/Users/dev/website",
      "projectName": "website",
      "agentId": "claude-code",
      "model": .null,
      "branch": "docs/v0.1.30",
      "scope": ["level": "edit", "web": false],
      "sessionId": "sess-work-2",
      "status": "delivered",
      "sourceKind": "channel",
      "sourceLabel": "FS",
      "repliedAt": 1700000700000,
      "summary": "Updated relay node docs",
      "error": .null,
      "after": "e-agent-1",
      "futureUnknownField": "ignored",
    ]
    let dispatchEntry = ThreadEntry(json: dispatchJSON)
    if case .botDispatch(let entry) = dispatchEntry {
      #expect(entry.id == "e-dispatch-1")
      #expect(entry.sourceKind == .channel)
      #expect(entry.sourceLabel == "FS")
      #expect(entry.repliedAt == 1700000700000)
      #expect(entry.status == .delivered)
    } else {
      Issue.record("Expected botDispatch thread entry")
    }

    let handoffJSON: JSONObject = [
      "kind": "bot_handoff",
      "id": "e-handoff-1",
      "botId": "bot-1",
      "botName": "Dev Manager",
      "botHandle": "dev",
      "botSessionId": "sess-main-1",
      "prompt": "Check CI logs",
      "status": "completed",
      "summary": "CI passed on retry",
      "after": .null,
      "extraFuture": true,
    ]
    let handoffEntry = ThreadEntry(json: handoffJSON)
    if case .botHandoff(let entry) = handoffEntry {
      #expect(entry.botHandle == "dev")
      #expect(entry.status == .completed)
      #expect(entry.summary == "CI passed on retry")
    } else {
      Issue.record("Expected botHandoff thread entry")
    }

    let changeJSON: JSONObject = [
      "kind": "bot_change",
      "id": "e-change-1",
      "action": "create",
      "botId": .null,
      "bot": [
        "name": "PR Reviewer",
        "handle": "reviewer",
        "description": "Reviews pull requests",
        "avatar": ["kind": "preset", "preset": "owl", "palette": "indigo"],
        "agentId": "codex",
        "model": .null,
        "effort": .null,
        "targets": [],
        "scope": ["level": "read", "web": false],
        "limits": ["maxConcurrent": 3, "maxDaily": 50, "timeLimitMinutes": 60, "maxUnattendedRounds": 10],
      ],
      "before": .null,
      "sessions": .null,
      "expiresAt": 1700000999000,
      "outcome": .null,
      "after": .null,
    ]
    let changeEntry = ThreadEntry(json: changeJSON)
    if case .botChange(let entry) = changeEntry {
      #expect(entry.action == .create)
      #expect(entry.bot.name == "PR Reviewer")
      #expect(entry.outcome == nil)
    } else {
      Issue.record("Expected botChange thread entry")
    }
  }

  // MARK: - Live events & cache state

  @Test func hostCacheAppliesLiveBotAndChannelEvents() throws {
    var cache = HostCache()
    let bot = BotView(
      id: "bot-1", name: "Dev Manager", handle: "dev", status: .idle, activeCount: 0, needsYouCount: 0,
      lastActivityAt: 100)
    let changedJSON: JSONValue = ["type": "bot.changed", "bot": try JSONValue(encoding: bot)]
    cache.apply(try HostEvent(json: changedJSON))
    #expect(cache.bots["bot-1"]?.name == "Dev Manager")

    let request = BotRequest(
      id: "req-1", botId: "bot-1", title: "Run tests",
      source: BotRequestSource(kind: .channel, channelKey: "plugin:gh:issues", channelShortLabel: "GH"),
      targetHostName: "Mac", projectPath: "/repo", projectName: "repo", sessionId: "s-1", status: .waitingUser)
    let reqJSON: JSONValue = ["type": "bot.request", "request": try JSONValue(encoding: request)]
    cache.apply(try HostEvent(json: reqJSON))
    #expect(cache.botRequests["req-1"]?.status == .waitingUser)

    let channel = BotChannelView(
      channelKey: "plugin:tg:bot", pluginId: "tg", pluginTitle: "Telegram", channelId: "bot",
      title: ["en": "Telegram"], shortLabel: "TG", state: .connected, detail: "@dev_bot")
    let chJSON: JSONValue = ["type": "bot.channelsChanged", "channels": try JSONValue(encoding: [channel])]
    cache.apply(try HostEvent(json: chJSON))
    #expect(cache.botChannels.count == 1)
    #expect(cache.botChannels.first?.state == .connected)

    let removedJSON: JSONValue = ["type": "bot.removed", "botId": "bot-1"]
    cache.apply(try HostEvent(json: removedJSON))
    #expect(cache.bots["bot-1"] == nil)
    #expect(cache.botRequests["req-1"] == nil)
    // Installed channel plugins are host-wide and remain present after removing one Bot.
    #expect(cache.botChannels.count == 1)
  }

  @Test func homeOrderingPrioritizesNeedsYouThenActiveThenRecent() {
    let idleRecent = BotView(id: "idle-new", name: "C", handle: "c", status: .idle, lastActivityAt: 900)
    let idleOld = BotView(id: "idle-old", name: "D", handle: "d", status: .idle, lastActivityAt: 100)
    let active = BotView(id: "active", name: "B", handle: "b", status: .running, activeCount: 1, lastActivityAt: 200)
    let waiting = BotView(
      id: "waiting", name: "A", handle: "a", status: .needsYou, activeCount: 1, needsYouCount: 2, lastActivityAt: 50)
    let paused = BotView(id: "paused", name: "E", handle: "e", paused: true, status: .paused, lastActivityAt: 999)

    let ordered = BotView.homeOrdered([paused, idleOld, active, idleRecent, waiting])
    #expect(ordered.map(\.id) == ["waiting", "active", "idle-new", "idle-old", "paused"])
  }

  // MARK: - Plugin channel RPCs & older host degradation

  @Test func pluginChannelRpcsEncodeExactHostContract() async throws {
    let channelView = BotChannelView(
      channelKey: "plugin:p1:main", pluginId: "p1", pluginTitle: "Bridge", channelId: "main",
      title: ["en": "Bridge"], shortLabel: "BR",
      config: BotChannelConfig(enabled: true, defaultBotId: nil), state: .connected)
    let updatedBot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      channels: ["plugin:p1:main": BotChannelBinding(enabled: true, replyMode: "auto", scope: ["org/repo"])])

    let recorder = RecordingChannel { method, params in
      switch method {
      case "bots.channelConfigure":
        #expect(params["channelKey"]?.stringValue == "plugin:p1:main")
        #expect(params["config"]?["enabled"]?.boolValue == true)
        #expect(params["config"]?["defaultBotId"] == .null)
        return try JSONValue(encoding: channelView)
      case "bots.channelBind":
        #expect(params["botId"]?.stringValue == "bot-1")
        #expect(params["channelKey"]?.stringValue == "plugin:p1:main")
        #expect(params["binding"]?["enabled"]?.boolValue == true)
        #expect(params["binding"]?["replyMode"]?.stringValue == "auto")
        return try JSONValue(encoding: updatedBot)
      case "bots.channelTest":
        #expect(params["channelKey"]?.stringValue == "plugin:p1:main")
        return ["ok": true, "label": "@bridge_ok"]
      case "bots.channelPairStart":
        #expect(params["channelKey"]?.stringValue == "plugin:p1:main")
        return ["code": "123456", "expiresAt": 1700000999000]
      default:
        return .null
      }
    }

    let client = HostClient(channel: recorder)
    let configured = try await client.configureBotChannel(
      "plugin:p1:main", config: BotChannelConfigPatch(enabled: true, defaultBotId: .some(nil)))
    #expect(configured.state == .connected)

    let bound = try await client.bindBotChannel(
      botId: "bot-1", channelKey: "plugin:p1:main",
      binding: BotChannelBindingPatch(enabled: true, replyMode: "auto", scope: ["org/repo"]))
    #expect(bound.binding(for: "plugin:p1:main")?.replyMode == "auto")

    let testResult = try await client.testBotChannel("plugin:p1:main")
    #expect(testResult.ok)
    #expect(testResult.label == "@bridge_ok")

    let pair = try await client.startBotChannelPairing("plugin:p1:main")
    #expect(pair.code == "123456")
  }

  @Test func olderHostMethodNotFoundDegradesGracefully() async throws {
    let channel = RecordingChannel { method, _ in
      switch method {
      case "bots.list":
        throw HostRequestError(code: "method_not_found", message: "Unknown method bots.list")
      case "bots.channelsList":
        throw HostRequestError(code: "unknown_method", message: "Unknown method bots.channelsList")
      case "bots.readAvatar":
        throw HostRequestError(code: "method_not_found", message: "Unknown method bots.readAvatar")
      default:
        return .null
      }
    }
    let client = HostClient(channel: channel)
    let list = try await client.bots()
    #expect(list.bots.isEmpty)
    #expect(list.requests.isEmpty)
    #expect(list.channels.isEmpty)

    let channels = try await client.botChannels()
    #expect(channels.isEmpty)

    let avatar = try await client.readBotAvatar("bot-1")
    #expect(avatar == nil)
  }

  // MARK: - Bot CRUD, Targets & Workspace models & RPCs

  @Test func encodesAndDecodesBotDraftChangesTargetsAndWorkspaceModels() throws {
    let draft = BotDraft(
      name: "Release Coordinator",
      handle: "release",
      description: "Builds release checklists",
      avatar: .preset(preset: .architect, palette: .fox),
      agentId: "claude-code",
      model: "claude-opus-4-7",
      effort: "high",
      targets: [
        BotTargetRef(hostId: nil, projectPath: "/Users/dev/Kettu", projectName: "Kettu"),
        BotTargetRef(hostId: "host-linux", projectPath: "/srv/cloud", projectName: "cloud"),
      ],
      scope: PermissionScope(level: .commands, web: true),
      limits: BotLimits(maxConcurrent: 4, maxDaily: 60, timeLimitMinutes: 60, maxUnattendedRounds: 12),
      channels: ["plugin:tg:bot": BotChannelBinding(enabled: true, replyMode: "summary")],
      roleMarkdown: "# Release Coordinator\nVerify tags before release."
    )
    let encodedDraft = try JSONEncoder().encode(draft)
    let decodedDraft = try JSONDecoder().decode(BotDraft.self, from: encodedDraft)
    #expect(decodedDraft == draft)

    let changes = BotChanges(
      name: "Release Manager",
      clearModel: true,
      targets: [BotTargetRef(hostId: nil, projectPath: "/Users/dev/ios", projectName: "ios")],
      scope: PermissionScope(level: .edit, web: false),
      paused: true
    )
    let encodedChanges = try JSONEncoder().encode(changes)
    let changesJSON = try JSONDecoder().decode(JSONValue.self, from: encodedChanges)
    #expect(changesJSON["name"]?.stringValue == "Release Manager")
    #expect(changesJSON["model"] == .null)
    #expect(changesJSON["effort"] == nil)
    #expect(changesJSON["paused"]?.boolValue == true)
    let decodedChanges = try JSONDecoder().decode(BotChanges.self, from: encodedChanges)
    #expect(decodedChanges.name == "Release Manager")
    #expect(decodedChanges.clearModel == true)
    #expect(decodedChanges.paused == true)
    #expect(decodedChanges.targets?.count == 1)

    let targetJSON = #"""
      {
        "hostId": null,
        "name": "MacBook Pro",
        "platform": "darwin",
        "online": true,
        "self": true,
        "projects": [
          { "path": "/Users/dev/Kettu", "name": "Kettu" },
          { "path": "/Users/dev/ios", "name": "ios" }
        ],
        "agents": [
          { "id": "claude-code", "name": "Claude Code", "ready": true, "mcp": true }
        ],
        "load": { "cpuPct": 18.5, "memPct": 44.0, "workingSessions": 2 }
      }
      """#
    let target = try JSONDecoder().decode(BotHostTarget.self, from: Data(targetJSON.utf8))
    #expect(target.hostId == nil)
    #expect(target.name == "MacBook Pro")
    #expect(target.platform == "darwin")
    #expect(target.online)
    #expect(target.isSelf)
    #expect(target.projects.map(\.name) == ["Kettu", "ios"])
    #expect(target.agents.first?.id == "claude-code")
    #expect(target.load?.workingSessions == 2)
    let reencodedTarget = try JSONDecoder().decode(JSONValue.self, from: try JSONEncoder().encode(target))
    #expect(reencodedTarget["self"]?.boolValue == true)

    let workspaceListJSON = #"""
      {
        "botId": "bot-1",
        "displayPath": "bots/dev/workspace",
        "currentPath": "",
        "totalBytes": 25190,
        "entries": [
          {
            "name": "inbox",
            "path": "inbox",
            "kind": "folder",
            "size": 12000,
            "itemCount": 4,
            "updatedAt": 1700000100000
          },
          {
            "name": "v0.1.36-release-checklist.md",
            "path": "v0.1.36-release-checklist.md",
            "kind": "file",
            "size": 4300,
            "itemCount": null,
            "updatedAt": 1700000500000
          }
        ]
      }
      """#
    let workspaceList = try JSONDecoder().decode(BotWorkspaceList.self, from: Data(workspaceListJSON.utf8))
    #expect(workspaceList.botId == "bot-1")
    #expect(workspaceList.displayPath == "bots/dev/workspace")
    #expect(workspaceList.totalBytes == 25190)
    #expect(workspaceList.entries.count == 2)
    #expect(workspaceList.entries[0].kind == .folder)
    #expect(workspaceList.entries[0].itemCount == 4)
    #expect(workspaceList.entries[1].kind == .file)
    #expect(workspaceList.entries[1].size == 4300)

    let fileJSON = #"""
      {
        "path": "v0.1.36-release-checklist.md",
        "content": "# Release Checklist\n- [x] Verify iOS build",
        "truncated": false,
        "size": 4300,
        "binary": false
      }
      """#
    let fileContent = try JSONDecoder().decode(BotWorkspaceFileContent.self, from: Data(fileJSON.utf8))
    #expect(fileContent.path == "v0.1.36-release-checklist.md")
    #expect(fileContent.content.contains("Release Checklist"))
    #expect(!fileContent.truncated)
    #expect(!fileContent.binary)
    #expect(fileContent.size == 4300)
  }

  @Test func grantEditIncludesItsSnapshotOutsideTheChanges() async throws {
    let base: [BotGrant] = [.ssh(serverId: "a", name: nil, level: .exec)]
    let expected = try JSONValue(encoding: base)
    let channel = RecordingChannel { method, params in
      #expect(method == "bots.update")
      #expect(params["baseGrants"] == expected)
      #expect(params["changes"] == .object(["grants": .array([])]))
      return try JSONValue(encoding: BotView(id: "bot", name: "QA", handle: "qa"))
    }
    _ = try await HostClient(channel: channel).updateBot("bot", changes: BotChanges(grants: []), baseGrants: base)
  }

  @Test func crudTargetsAndWorkspaceRpcsEncodeContractAndDegradeGracefully() async throws {
    let createdBot = BotView(id: "bot-new", name: "QA Bot", handle: "qa")
    let updatedBot = BotView(id: "bot-new", name: "QA Lead", handle: "qa", paused: true)
    let resetBot = BotView(id: "bot-new", name: "QA Lead", handle: "qa", mainSessionId: nil)
    let target = BotHostTarget(
      hostId: nil, name: "MacBook Pro", platform: "darwin", online: true, isSelf: true,
      projects: [BotHostProject(path: "/Users/dev/Kettu", name: "Kettu")])
    let wsList = BotWorkspaceList(
      botId: "bot-new", displayPath: "bots/qa/workspace", currentPath: "reports", totalBytes: 512,
      entries: [BotWorkspaceEntry(name: "weekly.md", path: "reports/weekly.md", kind: .file, size: 512, updatedAt: 10)])
    let wsFile = BotWorkspaceFileContent(
      path: "reports/weekly.md", content: "All green", truncated: false, size: 9, binary: false)

    let recorder = RecordingChannel { method, params in
      switch method {
      case "bots.create":
        #expect(params["name"]?.stringValue == "QA Bot")
        #expect(params["agentId"]?.stringValue == "claude-code")
        return try JSONValue(encoding: createdBot)
      case "bots.update":
        #expect(params["botId"]?.stringValue == "bot-new")
        #expect(params["baseGrants"] == nil)
        #expect(params["changes"]?["name"]?.stringValue == "QA Lead")
        #expect(params["changes"]?["paused"]?.boolValue == true)
        return try JSONValue(encoding: updatedBot)
      case "bots.delete":
        #expect(params["botId"]?.stringValue == "bot-new")
        #expect(params["keepSessions"]?.boolValue == false)
        return .null
      case "bots.resetMain":
        #expect(params["botId"]?.stringValue == "bot-new")
        return try JSONValue(encoding: resetBot)
      case "bots.listTargets":
        return ["targets": try JSONValue(encoding: [target])]
      case "bots.workspaceList":
        #expect(params["botId"]?.stringValue == "bot-new")
        #expect(params["path"]?.stringValue == "reports")
        return try JSONValue(encoding: wsList)
      case "bots.workspaceRead":
        #expect(params["botId"]?.stringValue == "bot-new")
        #expect(params["path"]?.stringValue == "reports/weekly.md")
        return try JSONValue(encoding: wsFile)
      case "bots.workspaceClean":
        #expect(params["botId"]?.stringValue == "bot-new")
        return ["removed": 3]
      case "bots.workspaceReveal":
        #expect(params["botId"]?.stringValue == "bot-new")
        return ["ok": true]
      default:
        return .null
      }
    }

    let client = HostClient(channel: recorder)
    let created = try await client.createBot(BotDraft(name: "QA Bot", handle: "qa", agentId: "claude-code"))
    #expect(created.id == "bot-new")

    let updated = try await client.updateBot("bot-new", changes: BotChanges(name: "QA Lead", paused: true))
    #expect(updated.paused)

    let reset = try await client.resetBotMain("bot-new")
    #expect(reset.mainSessionId == nil)

    let targets = try await client.botTargets()
    #expect(targets.count == 1)
    #expect(targets.first?.isSelf == true)

    let listed = try await client.botWorkspaceList("bot-new", path: "reports")
    #expect(listed.entries.count == 1)

    let read = try await client.botWorkspaceRead("bot-new", path: "reports/weekly.md")
    #expect(read.content == "All green")

    let cleaned = try await client.botWorkspaceClean("bot-new")
    #expect(cleaned == 3)

    let revealed = try await client.botWorkspaceReveal("bot-new")
    #expect(revealed)

    try await client.deleteBot("bot-new", keepSessions: false)

    // 验证旧版 host 对 listTargets 与 workspace RPC 的平滑降级。
    let legacyChannel = RecordingChannel { method, _ in
      throw HostRequestError(code: "method_not_found", message: "Unknown \(method)")
    }
    let legacyClient = HostClient(channel: legacyChannel)
    #expect(try await legacyClient.botTargets().isEmpty)
    #expect(try await legacyClient.botWorkspaceList("bot-1").entries.isEmpty)
    #expect(try await legacyClient.botWorkspaceClean("bot-1") == 0)
    #expect(try await legacyClient.botWorkspaceReveal("bot-1") == false)
  }

  @Test func fallsBackToLegacyAvatarPresetOnOlderHosts() async throws {
    #expect(BotAvatarPreset.fox.legacyRawValue == "architect")
    #expect(BotAvatarPreset.whale.legacyRawValue == "spark")
    #expect(BotAvatarPreset.owl.legacyRawValue == "owl")
    #expect(BotAvatarPreset.turtle.legacyRawValue == "scribe")

    let sent = Mutex<[String]>([])
    let minimalBot: JSONValue = [
      "id": "bot-1",
      "name": "Fox",
      "handle": "fox",
      "description": "",
      "avatar": ["kind": "preset", "preset": "architect", "palette": "fox"],
      "agentId": "claude-code",
      "targets": [],
      "scope": ["level": "read", "web": false],
      "limits": ["maxConcurrent": 2, "maxDaily": 20, "timeLimitMinutes": 30],
      "status": "idle",
      "needsYouCount": 0,
      "activeCount": 0,
      "todayCount": 0,
      "unread": false,
      "mainSessionId": "s-1",
      "createdAt": 1,
      "updatedAt": 1,
    ]
    let channel = RecordingChannel { method, params in
      let preset: String? =
        if method == "bots.create" {
          params["avatar"]?["preset"]?.stringValue
        } else {
          params["changes"]?["avatar"]?["preset"]?.stringValue
        }
      if let preset {
        sent.withLock { $0.append(preset) }
        if preset == "fox" || preset == "turtle" {
          throw HostRequestError(code: "invalid_params", message: "Unknown avatar preset: \(preset)")
        }
      }
      return minimalBot
    }
    let client = HostClient(channel: channel)
    let draft = BotDraft(
      name: "Fox",
      avatar: .preset(preset: .fox, palette: .fox),
      agentId: "claude-code"
    )
    _ = try await client.createBot(draft)
    _ = try await client.updateBot("bot-1", changes: BotChanges(avatar: .preset(preset: .turtle, palette: .sage)))

    #expect(sent.withLock { $0 } == ["fox", "architect", "turtle", "scribe"])
  }

  // MARK: - BotLimits 可选限额与显式 null 编解码

  @Test func botLimitsDefaultsToUnlimitedAndDecodesMissingOrNullAsNil() throws {
    // 默认值与 standard 均应全为 nil（无限制），绝不回落旧版硬编码数值
    #expect(
      BotLimits.standard
        == BotLimits(maxConcurrent: nil, maxDaily: nil, timeLimitMinutes: nil, maxUnattendedRounds: nil))
    #expect(BotLimits.standard.isUnlimited)
    #expect(BotLimits().isUnlimited)
    #expect(BotExampleSpec.all.allSatisfy { $0.limits.isUnlimited })

    // 空对象与显式 null 对象均解码为全 nil
    let emptyDecoded = try JSONDecoder().decode(BotLimits.self, from: Data("{}".utf8))
    #expect(emptyDecoded == .standard)

    let allNullJSON = #"{"maxConcurrent":null,"maxDaily":null,"timeLimitMinutes":null,"maxUnattendedRounds":null}"#
    let nullDecoded = try JSONDecoder().decode(BotLimits.self, from: Data(allNullJSON.utf8))
    #expect(nullDecoded == .standard)

    // 部分设值、部分 null / 缺省时，各自保持准确语义
    let mixedJSON = #"{"maxConcurrent":4,"maxDaily":null,"maxUnattendedRounds":15}"#
    let mixedDecoded = try JSONDecoder().decode(BotLimits.self, from: Data(mixedJSON.utf8))
    #expect(mixedDecoded.maxConcurrent == 4)
    #expect(mixedDecoded.maxDaily == nil)
    #expect(mixedDecoded.timeLimitMinutes == nil)
    #expect(mixedDecoded.maxUnattendedRounds == 15)
    #expect(!mixedDecoded.isUnlimited)
  }

  @Test func botLimitsEncodesNilFieldsAsExplicitJSONNull() throws {
    // 全无限制编码时，四个键必须全部存在且为 JSON null
    let unlimitedData = try JSONEncoder().encode(BotLimits.standard)
    let unlimitedJSON = try JSONDecoder().decode(JSONValue.self, from: unlimitedData)
    #expect(unlimitedJSON["maxConcurrent"] == .null)
    #expect(unlimitedJSON["maxDaily"] == .null)
    #expect(unlimitedJSON["timeLimitMinutes"] == .null)
    #expect(unlimitedJSON["maxUnattendedRounds"] == .null)

    // BotChanges 携带部分清除为无限制的 limits 时，被清除的项必须显式发送 null
    let partial = BotLimits(maxConcurrent: 3, maxDaily: nil, timeLimitMinutes: 60, maxUnattendedRounds: nil)
    let changesData = try JSONEncoder().encode(BotChanges(limits: partial))
    let changesJSON = try JSONDecoder().decode(JSONValue.self, from: changesData)
    let limitsObj = try #require(changesJSON["limits"])
    #expect(limitsObj["maxConcurrent"] == .int(3))
    #expect(limitsObj["maxDaily"] == .null)
    #expect(limitsObj["timeLimitMinutes"] == .int(60))
    #expect(limitsObj["maxUnattendedRounds"] == .null)
  }

  // MARK: - Pack Bot avatars (kind: "pack")

  @Test func decodesAndRoundTripsFullPackAvatarLosslessly() throws {
    let rawJSON: JSONValue = [
      "kind": "pack",
      "packId": "linecraft",
      "avatarId": "bot-head",
      "mode": "tinted",
      "palette": "indigo",
      "file": "avatar-idle.svg",
      "stateFiles": [
        "idle": "avatar-idle.svg",
        "working": "avatar-working.svg",
        "needs": "avatar-needs.svg",
        "paused": "avatar-paused.svg",
        "done": "avatar-done.svg",
      ],
      "rigFile": "avatar-rig.json",
      "rigAssets": ["avatar-rig-0.svg", "avatar-rig-1.png"],
    ]

    let fromJSONValue = try rawJSON.decode(as: BotAvatar.self)
    let encodedData = try JSONEncoder().encode(fromJSONValue)
    let fromDecoder = try JSONDecoder().decode(BotAvatar.self, from: encodedData)
    #expect(fromJSONValue == fromDecoder)

    guard case .pack(let pack) = fromJSONValue else {
      Issue.record("Expected .pack avatar, got \(fromJSONValue)")
      return
    }
    #expect(pack.packId == "linecraft")
    #expect(pack.avatarId == "bot-head")
    #expect(pack.mode == .tinted)
    #expect(pack.palette == .indigo)
    #expect(pack.file == "avatar-idle.svg")
    #expect(
      pack.stateFiles == [
        "idle": "avatar-idle.svg",
        "working": "avatar-working.svg",
        "needs": "avatar-needs.svg",
        "paused": "avatar-paused.svg",
        "done": "avatar-done.svg",
      ]
    )
    #expect(pack.rigFile == "avatar-rig.json")
    #expect(pack.rigAssets == ["avatar-rig-0.svg", "avatar-rig-1.png"])
    #expect(pack.extraFields.isEmpty)
    #expect(fromJSONValue.legacyCompat == fromJSONValue)

    let roundTrippedJSON = try JSONDecoder().decode(JSONValue.self, from: encodedData)
    #expect(roundTrippedJSON == rawJSON)

    // Verify BotView decoding & re-encoding preserves pack avatar without downgrading to default fox.
    let botJSON: JSONValue = [
      "id": "bot-pack-1",
      "name": "Linecraft Bot",
      "handle": "linecraft",
      "description": "",
      "avatar": rawJSON,
      "agentId": "claude-code",
      "targets": [],
      "scope": ["level": "read", "web": false],
      "limits": ["maxConcurrent": .null, "maxDaily": .null, "timeLimitMinutes": .null],
      "status": "idle",
      "needsYouCount": 0,
      "activeCount": 0,
      "todayCount": 0,
      "unread": false,
      "createdAt": 1,
      "updatedAt": 1,
    ]
    let bot = try botJSON.decode(as: BotView.self)
    #expect(bot.avatar == fromJSONValue)
    let botReencoded = try JSONValue(encoding: bot)
    #expect(botReencoded["avatar"] == rawJSON)
  }

  @Test func preservesMinimalPackAvatarUnknownModeAndExtraFields() throws {
    // Minimal fullBleed pack must omit optional keys rather than encoding JSON null.
    let minimalJSON: JSONValue = [
      "kind": "pack",
      "packId": "kawaii-cats",
      "avatarId": "mochi",
      "mode": "fullBleed",
      "file": "avatar-idle.webp",
    ]
    let minimalAvatar = try minimalJSON.decode(as: BotAvatar.self)
    guard case .pack(let minimalPack) = minimalAvatar else {
      Issue.record("Expected minimal .pack avatar")
      return
    }
    #expect(minimalPack.mode == .fullBleed)
    #expect(minimalPack.palette == nil)
    #expect(minimalPack.stateFiles == nil)
    #expect(minimalPack.rigFile == nil)
    #expect(minimalPack.rigAssets == nil)
    #expect(minimalPack.extraFields.isEmpty)

    let minimalEncoded = try JSONValue(encoding: minimalAvatar)
    #expect(minimalEncoded == minimalJSON)
    #expect(minimalEncoded["palette"] == nil)
    #expect(minimalEncoded["stateFiles"] == nil)
    #expect(minimalEncoded["rigFile"] == nil)
    #expect(minimalEncoded["rigAssets"] == nil)

    // Future pack with unrecognized mode, custom state key, null state value, and extra fields.
    let futureJSON: JSONValue = [
      "kind": "pack",
      "packId": "future-pack",
      "avatarId": "nova_1",
      "mode": "duotone",
      "file": "avatar-idle.svg",
      "stateFiles": [
        "idle": "avatar-idle.svg",
        "celebrating": "avatar-celebrating.svg",
        "ignored": .null,
      ],
      "rigVersion": 2,
      "accent": "#4F5BE6",
      "meta": ["author": "kettu", "scale": 1.25],
    ]
    let futureAvatar = try futureJSON.decode(as: BotAvatar.self)
    guard case .pack(let futurePack) = futureAvatar else {
      Issue.record("Expected future .pack avatar")
      return
    }
    #expect(futurePack.mode == .other("duotone"))
    #expect(futurePack.stateFiles == ["idle": "avatar-idle.svg", "celebrating": "avatar-celebrating.svg"])
    #expect(futurePack.extraFields["rigVersion"] == .int(2))
    #expect(futurePack.extraFields["accent"] == .string("#4F5BE6"))
    #expect(futurePack.extraFields["meta"] == .object(["author": .string("kettu"), "scale": .double(1.25)]))

    let futureEncoded = try JSONValue(encoding: futureAvatar)
    #expect(futureEncoded["kind"] == .string("pack"))
    #expect(futureEncoded["mode"] == .string("duotone"))
    #expect(futureEncoded["stateFiles"]?["celebrating"] == .string("avatar-celebrating.svg"))
    #expect(futureEncoded["rigVersion"] == .int(2))
    #expect(futureEncoded["accent"] == .string("#4F5BE6"))
    #expect(futureEncoded["meta"] == .object(["author": .string("kettu"), "scale": .double(1.25)]))

    // Also verify Foundation JSONDecoder round-trips extraFields identically.
    let data = try JSONEncoder().encode(futureAvatar)
    let fromFoundation = try JSONDecoder().decode(BotAvatar.self, from: data)
    #expect(fromFoundation == futureAvatar)
  }

  @Test func resolvesPackAvatarAssetFilesAndTilePalette() {
    let tintedPack = BotAvatar.Pack(
      packId: "linecraft",
      avatarId: "bot-head",
      mode: .tinted,
      palette: .indigo,
      file: "avatar-idle.svg",
      stateFiles: [
        "idle": "avatar-idle.svg",
        "working": "avatar-working.svg",
        "paused": "avatar-paused.svg",
        "done": "avatar-done.svg",
      ]
    )
    #expect(tintedPack.tilePalette == .indigo)
    #expect(tintedPack.primaryFile == "avatar-idle.svg")
    #expect(tintedPack.assetFile(for: .idle) == "avatar-idle.svg")
    #expect(tintedPack.assetFile(for: .working) == "avatar-working.svg")
    #expect(tintedPack.assetFile(for: .needs) == "avatar-idle.svg")
    #expect(tintedPack.assetFile(for: .paused) == "avatar-paused.svg")
    #expect(tintedPack.assetFile(for: .done) == "avatar-done.svg")

    let packAvatar = BotAvatar.pack(tintedPack)
    #expect(packAvatar.primaryAssetFile == "avatar-idle.svg")
    #expect(packAvatar.assetFile(for: .idle, unread: false) == "avatar-idle.svg")
    #expect(packAvatar.assetFile(for: .running, unread: false) == "avatar-working.svg")
    #expect(packAvatar.assetFile(for: .needsYou, unread: false) == "avatar-idle.svg")
    #expect(packAvatar.assetFile(for: .paused, unread: false) == "avatar-paused.svg")
    #expect(packAvatar.assetFile(for: .idle, unread: true) == "avatar-done.svg")
    #expect(packAvatar.assetFile(for: nil, unread: false) == "avatar-idle.svg")

    let tintedDefaultPalette = BotAvatar.Pack(
      packId: "p", avatarId: "a", mode: .tinted, palette: nil, file: "idle.png")
    #expect(tintedDefaultPalette.tilePalette == .fox)

    let fullBleedPack = BotAvatar.Pack(
      packId: "p", avatarId: "a", mode: .fullBleed, palette: .rose, file: "",
      stateFiles: ["idle": "avatar-idle.webp"])
    #expect(fullBleedPack.tilePalette == .slate)
    #expect(fullBleedPack.primaryFile == "avatar-idle.webp")
    #expect(BotAvatar.pack(fullBleedPack).assetFile(for: .running) == "avatar-idle.webp")

    #expect(BotAvatar.preset(preset: .fox, palette: .fox).assetFile() == nil)
    #expect(BotAvatar.monogram(text: "KT", palette: .cyan).primaryAssetFile == nil)
    #expect(BotAvatar.image(file: "avatar.webp", crop: nil).assetFile(for: .running) == "avatar.webp")
  }

  @Test func parsesBotAvatarDataURLsForRasterAndSVG() throws {
    let pngBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    let pngURL = "data:image/png;base64,\(pngBytes.base64EncodedString())"
    let pngAsset = try #require(BotAvatarAssetData.parse(dataURL: pngURL))
    #expect(pngAsset.mimeType == "image/png")
    #expect(!pngAsset.isSVG)
    #expect(pngAsset.svgMarkup == nil)
    #expect(pngAsset.data == pngBytes)

    let webpBytes = Data("RIFF\u{00}\u{00}\u{00}\u{00}WEBP".utf8)
    let webpURL = "data:image/webp;base64,\(webpBytes.base64EncodedString())"
    let webpAsset = try #require(BotAvatarAssetData.parse(dataURL: webpURL))
    #expect(webpAsset.mimeType == "image/webp")
    #expect(!webpAsset.isSVG)
    #expect(webpAsset.data == webpBytes)

    let svgText =
      #"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>"#
    let svgBase64URL = "data:image/svg+xml;base64,\(Data(svgText.utf8).base64EncodedString())"
    let svgAsset = try #require(BotAvatarAssetData.parse(dataURL: svgBase64URL))
    #expect(svgAsset.mimeType == "image/svg+xml")
    #expect(svgAsset.isSVG)
    #expect(svgAsset.svgMarkup == svgText)

    let svgEncodedURL =
      "data:image/svg+xml;charset=utf-8,\(svgText.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!)"
    let decodedSvgAsset = try #require(BotAvatarAssetData.parse(dataURL: svgEncodedURL))
    #expect(decodedSvgAsset.isSVG)
    #expect(decodedSvgAsset.svgMarkup == svgText)

    let nonSvgText = "data:image/svg+xml;base64,\(Data("not svg".utf8).base64EncodedString())"
    let nonSvgAsset = try #require(BotAvatarAssetData.parse(dataURL: nonSvgText))
    #expect(nonSvgAsset.isSVG)
    #expect(nonSvgAsset.svgMarkup == nil)

    #expect(BotAvatarAssetData.parse(dataURL: "") == nil)
    #expect(BotAvatarAssetData.parse(dataURL: "https://example.com/avatar.png") == nil)
    #expect(BotAvatarAssetData.parse(dataURL: "data:image/png;base64,") == nil)
  }

  @Test func readBotAvatarForwardsOptionalFileParameter() async throws {
    let calls = Mutex<[JSONValue]>([])
    let channel = RecordingChannel { method, params in
      if method == "bots.readAvatar" {
        calls.withLock { $0.append(params) }
        if params["botId"]?.stringValue == "bot-missing" {
          return .null
        }
        return ["dataUrl": "data:image/svg+xml;base64,PHN2Zy8+"]
      }
      return .null
    }
    let client = HostClient(channel: channel)

    let primary = try await client.readBotAvatar("bot-pack")
    #expect(primary == "data:image/svg+xml;base64,PHN2Zy8+")

    let working = try await client.readBotAvatar("bot-pack", file: "avatar-working.svg")
    #expect(working == "data:image/svg+xml;base64,PHN2Zy8+")

    let missing = try await client.readBotAvatar("bot-missing", file: "avatar-idle.svg")
    #expect(missing == nil)

    let recorded = calls.withLock { $0 }
    #expect(recorded.count == 3)
    #expect(recorded[0] == ["botId": "bot-pack"])
    #expect(recorded[1] == ["botId": "bot-pack", "file": "avatar-working.svg"])
    #expect(recorded[2] == ["botId": "bot-missing", "file": "avatar-idle.svg"])
  }
}

private struct RecordingChannel: HostChannel {
  let handler: @Sendable (String, JSONValue) async throws -> JSONValue

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try await handler(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}
