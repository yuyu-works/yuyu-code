import Foundation
import Testing

@testable import YuyuKit

@Suite("PersonalAgent", .serialized)
struct PersonalAgentTests {
  private func withShownLanguage(_ code: String, body: () async throws -> Void) async rethrows {
    try await ShownLanguageTestGate.withLanguage(code, body: body)
  }

  // MARK: - Protocol Decoding & Backward Compatibility

  @Test func decodesBotListWithAndWithoutPersonalAgentFields() throws {
    let legacyJSON = #"""
      {
        "bots": [
          { "id": "bot-1", "name": "Ops", "handle": "ops" }
        ],
        "requests": [],
        "channels": []
      }
      """#
    let legacy = try JSONValue(parsing: Data(legacyJSON.utf8)).decode(as: BotList.self)
    #expect(legacy.bots.count == 1)
    #expect(legacy.bots[0].routing == nil)
    #expect(legacy.personalBotId == nil)
    #expect(legacy.routingMode == nil)
    #expect(legacy.effectiveRoutingMode == .auto)

    let v1JSON = #"""
      {
        "bots": [
          {
            "id": "bot-personal",
            "name": "Yuyu",
            "handle": "yuyu",
            "routing": {
              "acceptAutoRoute": true,
              "specialties": ["code", "reports"],
              "examples": ["summarize this chat"],
              "defaultTarget": { "hostId": null, "projectPath": "/Users/me/work" }
            }
          }
        ],
        "requests": [],
        "channels": [],
        "personalBotId": "bot-personal",
        "routingMode": "confirm"
      }
      """#
    let v1 = try JSONValue(parsing: Data(v1JSON.utf8)).decode(as: BotList.self)
    #expect(v1.personalBotId == "bot-personal")
    #expect(v1.routingMode == .confirm)
    #expect(v1.effectiveRoutingMode == .confirm)
    let routing = try #require(v1.bots.first?.routing)
    #expect(routing.acceptAutoRoute == true)
    #expect(routing.specialties == ["code", "reports"])
    #expect(routing.examples == ["summarize this chat"])
    #expect(routing.defaultTarget?.hostId == nil)
    #expect(routing.defaultTarget?.projectPath == "/Users/me/work")
  }

  @Test func botChangesEncodesClearRoutingExplicitlyAsNull() throws {
    let changes = BotChanges(clearRouting: true)
    let value = try JSONValue(encoding: changes)
    guard case .object(let obj) = value else {
      Issue.record("expected JSON object")
      return
    }
    #expect(obj.keys.contains("routing"))
    #expect(obj["routing"] == .null)

    let untouched = try JSONValue(encoding: BotChanges(name: "Renamed"))
    if case .object(let untouchedObj) = untouched {
      #expect(!untouchedObj.keys.contains("routing"))
    }
  }

  @Test func botReassignParamsEncodesXorAndTruncatesRuleNote() {
    let longNote = String(repeating: "a", count: 250)
    let toBot = BotReassignParams(
      requestId: "req-1",
      handoffId: "ho-ignored",
      target: .bot(botId: "bot-writer"),
      rememberRule: true,
      ruleNote: "  \(longNote)  "
    )
    let botJson = toBot.json
    #expect(botJson["requestId"]?.stringValue == "req-1")
    #expect(botJson["handoffId"] == nil)
    #expect(botJson["target"]?["kind"]?.stringValue == "bot")
    #expect(botJson["target"]?["botId"]?.stringValue == "bot-writer")
    #expect(botJson["rememberRule"]?.boolValue == true)
    #expect(botJson["ruleNote"]?.stringValue?.count == BotReassignParams.ruleNoteMaxChars)

    let toSelf = BotReassignParams(
      handoffId: "ho-2",
      target: .selfWork(hostId: .some(nil), projectPath: .some("/tmp/repo")),
      rememberRule: false
    )
    let selfJson = toSelf.json
    #expect(selfJson["requestId"] == nil)
    #expect(selfJson["handoffId"]?.stringValue == "ho-2")
    #expect(selfJson["target"]?["kind"]?.stringValue == "self")
    #expect(selfJson["target"]?["hostId"] == .null)
    #expect(selfJson["target"]?["projectPath"]?.stringValue == "/tmp/repo")
    #expect(selfJson["rememberRule"]?.boolValue == false)
  }

  @Test func decodesDeliverablesLenientlyAcrossThreadEntries() throws {
    let rawEntry = #"""
      {
        "id": "e-deliv-1",
        "kind": "bot_deliverables",
        "botId": "bot-personal",
        "requestId": "req-42",
        "fromBotId": "bot-writer",
        "fromBotName": "Writer",
        "title": "Q4 Report",
        "summary": "Ready to forward.",
        "tookMs": 12400,
        "deliverables": [
          {
            "kind": "artifact",
            "artifactId": "art_1",
            "version": 3,
            "title": "Q4 Review.docx",
            "artifactType": "document",
            "hostId": "host-b",
            "projectPath": "/work/reports"
          },
          {
            "kind": "file",
            "name": "budget.xlsx",
            "relativePath": "out/budget.xlsx",
            "bytes": 4096,
            "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "hostId": null
          },
          { "kind": "future_kind", "foo": "bar" },
          { "kind": "artifact" },
          { "kind": "code_change", "requestId": "req-42" }
        ],
        "replySuggestion": {
          "to": "Sales",
          "text": "Here is the Q4 report."
        }
      }
      """#
    let obj = try #require(try JSONValue(parsing: Data(rawEntry.utf8)).objectValue)
    let entry = ThreadEntry(json: obj)
    guard case .botDeliverables(let card) = entry else {
      Issue.record("expected .botDeliverables, got \(entry)")
      return
    }
    #expect(card.id == "e-deliv-1")
    #expect(card.requestId == "req-42")
    #expect(card.fromBotName == "Writer")
    #expect(card.deliverables.count == 3)
    if case .artifact(let artId, let version, let title, let type, let hostId, let path) = card.deliverables[0] {
      #expect(artId == "art_1")
      #expect(version == 3)
      #expect(title == "Q4 Review.docx")
      #expect(type == .document)
      #expect(type.artifactKind == .document)
      #expect(hostId == "host-b")
      #expect(path == "/work/reports")
    } else {
      Issue.record("expected artifact deliverable")
    }
    if case .file(let name, let relPath, let bytes, _, let hostId) = card.deliverables[1] {
      #expect(name == "budget.xlsx")
      #expect(relPath == "out/budget.xlsx")
      #expect(bytes == 4096)
      #expect(hostId == nil)
    } else {
      Issue.record("expected file deliverable")
    }
    if case .codeChange(let reqId) = card.deliverables[2] {
      #expect(reqId == "req-42")
    } else {
      Issue.record("expected codeChange deliverable")
    }
    #expect(card.replySuggestion?.to == "Sales")
    #expect(card.replySuggestion?.text == "Here is the Q4 report.")
  }

  @Test func decodesBotDeliveryWithDeliverablesOnlyAndBotReceiptRoutingFields() throws {
    let deliveryJSON = #"""
      {
        "id": "e-d1",
        "kind": "bot_delivery",
        "requestId": "req-9",
        "botId": "bot-personal",
        "fromBotId": "bot-ops",
        "fromBotName": "Ops",
        "title": "Invoice summary",
        "summary": "Done.",
        "deliverables": [
          { "kind": "file", "name": "summary.pdf", "relativePath": "summary.pdf", "bytes": 1024 }
        ]
      }
      """#
    let deliveryEntry = ThreadEntry(json: try #require(try JSONValue(parsing: Data(deliveryJSON.utf8)).objectValue))
    guard case .botDelivery(let delivery) = deliveryEntry else {
      Issue.record("expected .botDelivery, got \(deliveryEntry)")
      return
    }
    #expect(delivery.delivery.empty == true)
    #expect(delivery.deliverables?.count == 1)
    #expect(delivery.fromBotName == "Ops")

    let receiptJSON = #"""
      {
        "id": "e-r1",
        "kind": "bot_receipt",
        "jobs": [
          {
            "handoffId": "ho-7",
            "title": "Fix login bug",
            "hostName": "Mac Studio",
            "place": "app",
            "toBotId": "bot-dev",
            "toBotName": "DevBot",
            "routingReason": "Matched code specialty",
            "status": "running",
            "reassignedTo": {
              "kind": "bot",
              "botId": "bot-qa",
              "botName": "QABot",
              "handoffId": "ho-8",
              "at": 1700000000
            }
          }
        ]
      }
      """#
    let receiptEntry = ThreadEntry(json: try #require(try JSONValue(parsing: Data(receiptJSON.utf8)).objectValue))
    guard case .botReceipt(let receipt) = receiptEntry else {
      Issue.record("expected .botReceipt, got \(receiptEntry)")
      return
    }
    let job = try #require(receipt.jobs.first)
    #expect(job.handoffId == "ho-7")
    #expect(job.toBotId == "bot-dev")
    #expect(job.toBotName == "DevBot")
    #expect(job.routingReason == "Matched code specialty")
    #expect(job.reassignedTo?.botId == "bot-qa")
    #expect(job.reassignedTo?.botName == "QABot")
  }

  @Test func decodesWhichBotAsksAndTheWordsAResultSetsApart() throws {
    let asksJSON = #"""
      {
        "kind": "bot_work_request",
        "id": "e-ask-1",
        "workSessionId": "work-1",
        "workSessionTitle": "January quote",
        "toolTitle": "Which price list?",
        "askedBy": { "botId": "bot-quotes", "botName": "Quotes" },
        "permission": {
          "requestId": "perm-1",
          "options": [{ "id": "allow", "name": "Allow", "kind": "allow_once" }]
        }
      }
      """#
    let asksEntry = ThreadEntry(json: try #require(try JSONValue(parsing: Data(asksJSON.utf8)).objectValue))
    guard case .botWorkRequest(let asks) = asksEntry else {
      Issue.record("expected .botWorkRequest, got \(asksEntry)")
      return
    }
    #expect(asks.askedBy == .init(botId: "bot-quotes", botName: "Quotes"))

    let backJSON = #"""
      {
        "kind": "user",
        "id": "e-back-1",
        "content": [],
        "from": {
          "sessionId": "work-1",
          "handoff": {
            "id": "job-1",
            "botId": "bot-quotes",
            "name": "Quotes",
            "title": "January quote",
            "status": "completed",
            "result": "Done.\n\nReply to Mr. Wang:\n> Here it is.",
            "replySuggestion": { "label": "Reply to Mr. Wang", "text": "Here it is.", "rest": "Done." }
          }
        }
      }
      """#
    let backEntry = ThreadEntry(json: try #require(try JSONValue(parsing: Data(backJSON.utf8)).objectValue))
    guard case .user(let back) = backEntry else {
      Issue.record("expected .user, got \(backEntry)")
      return
    }
    #expect(
      back.from?.handoff?.replySuggestion
        == BotReplySuggestion(label: "Reply to Mr. Wang", text: "Here it is.", rest: "Done."))
  }

  @Test func hostCacheAppliesBotPersonalChangedAndPersistsInDeviceCache() throws {
    var cache = HostCache()
    let botA = BotView(id: "bot-a", name: "Assistant", handle: "assistant")
    let botB = BotView(id: "bot-b", name: "Coder", handle: "coder")
    cache.load(bots: BotList(bots: [botA, botB], requests: [], personalBotId: "bot-a", routingMode: .auto))
    #expect(cache.personalBotId == "bot-a")
    #expect(cache.botRoutingMode == .auto)

    let eventJson = try JSONValue(
      parsing: Data(#"{"type":"bot.personalChanged","personalBotId":"bot-b","routingMode":"confirm"}"#.utf8))
    let event = try HostEvent(json: eventJson)
    cache.apply(event)
    #expect(cache.personalBotId == "bot-b")
    #expect(cache.botRoutingMode == .confirm)

    // Roundtrip through CachedLists.
    let saved = cache.cached(at: Date(timeIntervalSince1970: 1000), personalAgent: true)
    let encoded = try JSONEncoder().encode(saved)
    let decoded = try JSONDecoder().decode(CachedLists.self, from: encoded)
    var restored = HostCache()
    restored.load(decoded)
    #expect(restored.personalBotId == "bot-b")
    #expect(restored.botRoutingMode == .confirm)
    #expect(decoded.personalAgent == true)

    // What a version from before it saved still opens.
    var older = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    older["personalAgent"] = nil
    let reopened = try JSONDecoder().decode(CachedLists.self, from: JSONSerialization.data(withJSONObject: older))
    #expect(reopened.personalAgent == nil)
    #expect(reopened.personalBotId == "bot-b")

    // Removing the designated personal bot clears personalBotId.
    restored.apply(.botRemoved(botId: "bot-b"))
    #expect(restored.personalBotId == nil)
  }

  // MARK: - PersonalAgentHelpers

  @Test func helpersPinPersonalFirstAndProtectDragReorder() {
    let ids = ["h1/b", "h1/p", "h1/a", "h1/c"]
    let personal: Set<String> = ["h1/p"]
    let ordered = PersonalAgentHelpers.orderedFirst(ids, id: { $0 }, personalIds: personal)
    #expect(ordered == ["h1/p", "h1/b", "h1/a", "h1/c"])

    // Dragging the personal agent itself or dropping onto its slot is refused.
    #expect(
      PersonalAgentHelpers.moveKeepingPersonalFirst(
        "h1/p", to: "h1/a", shownIds: ordered, personalIds: personal, saved: "") == nil)
    #expect(
      PersonalAgentHelpers.moveKeepingPersonalFirst(
        "h1/c", to: "h1/p", shownIds: ordered, personalIds: personal, saved: "") == nil)

    // Reordering non-personal Bots still works and never displaces h1/p.
    let updated = PersonalAgentHelpers.moveKeepingPersonalFirst(
      "h1/c", to: "h1/b", shownIds: ordered, personalIds: personal, saved: "")
    #expect(updated == "h1/c\nh1/b\nh1/a")
  }

  @Test func reassignCandidatesRespectPrivacyAndExceptions() {
    let assistant = BotView(id: "bot-me", name: "Me", handle: "me")
    let open = BotView(id: "bot-open", name: "Open", handle: "open")
    let noHandoff = BotView(
      id: "bot-no-handoff", name: "NoHandoff", handle: "nh",
      collab: BotCollab(acceptHandoffs: false))
    let privateClosed = BotView(
      id: "bot-priv", name: "Private", handle: "priv",
      collab: BotCollab(isPrivate: true, exceptions: ["bot-other"]))
    let privateAllowed = BotView(
      id: "bot-priv-ok", name: "PrivateOK", handle: "privok",
      collab: BotCollab(isPrivate: true, exceptions: ["bot-me"]))

    let candidates = PersonalAgentHelpers.reassignCandidates(
      from: [assistant, open, noHandoff, privateClosed, privateAllowed],
      originatingBotId: "bot-me"
    )
    #expect(candidates.map(\.id) == ["bot-open", "bot-priv-ok"])
  }

  @Test func deliverableEntryIdPrefersDeliverableOverReceipt() {
    let receipt = ThreadEntry.botReceipt(
      BotReceiptEntry(
        id: "e-receipt",
        botId: "bot-1",
        jobs: [
          BotReceiptJob(requestId: "req-1", title: "Work", targetHostName: "Mac", projectName: "app", status: .running)
        ]
      ))
    let deliverable = ThreadEntry.botDeliverables(
      BotDeliverablesEntry(id: "e-deliv", botId: "bot-1", requestId: "req-1", title: "Work"))

    #expect(
      PersonalAgentHelpers.deliverableEntryId(forRequestId: "req-1", in: [receipt]) == "e-receipt")
    #expect(
      PersonalAgentHelpers.deliverableEntryId(forRequestId: "req-1", in: [receipt, deliverable]) == "e-deliv")
    #expect(
      PersonalAgentHelpers.deliverableEntryId(forRequestId: "missing", in: [receipt, deliverable]) == nil)
  }

  @Test func localizesRevisionQuotesInEnglishAndChinese() async {
    await withShownLanguage("en") {
      #expect(PersonalAgentHelpers.artifactRevisionQuote(title: "Plan", version: 2) == "Please revise “Plan” (v2): ")
      #expect(PersonalAgentHelpers.artifactRevisionQuote(title: "", version: nil) == "Please revise “this artifact”: ")
      #expect(PersonalAgentHelpers.deliverableRevisionQuote(title: "Summary") == "Please revise “Summary”: ")
    }
    await withShownLanguage("zh-Hans") {
      #expect(PersonalAgentHelpers.artifactRevisionQuote(title: "计划", version: 2) == "请帮我改一下「计划」（v2）：")
      #expect(PersonalAgentHelpers.artifactRevisionQuote(title: "", version: nil) == "请帮我改一下「这份产物」：")
      #expect(PersonalAgentHelpers.deliverableRevisionQuote(title: "总结") == "请帮我改一下「总结」：")
    }
  }

  // MARK: - ShareChoices & PendingShare

  @Test func shareChoicesOrdersPersonalBotFirstAndRetainsOfflineBots() throws {
    let host1 = HostInfo(id: "h1", name: "Mac Studio", kind: .desktop, system: "macOS", version: "0.2.5")
    let host2 = HostInfo(id: "h2", name: "MacBook", kind: .laptop, system: "macOS", version: "0.2.5")
    let normalBot = ShareChoices.Bot(
      hostId: "h2", id: "b-code", name: "Coder", isPersonal: false, offline: false, hostName: "MacBook")
    let personalOffline = ShareChoices.Bot(
      hostId: "h1", id: "b-me", name: "Yuyu", isPersonal: true, offline: true, hostName: "Mac Studio")

    let choices = ShareChoices(
      hosts: [
        (info: host1, lists: (projects: [], sessions: [], agents: [], bots: [personalOffline]), offline: true),
        (info: host2, lists: (projects: [], sessions: [], agents: [], bots: [normalBot]), offline: false),
      ],
      previous: nil
    )

    #expect(choices.hasBots)
    #expect(choices.orderedBots.map(\.id) == ["b-me", "b-code"])

    // `.online` filters offline hosts/sessions, yet keeps offline Bots with offline=true so the
    // share sheet can offer queueing into the local offline outbox.
    let online = choices.online
    #expect(online.hosts.map(\.id) == ["h2"])
    #expect(online.orderedBots.map(\.id) == ["b-me", "b-code"])
    #expect(online.orderedBots.first?.offline == true)
    #expect(online.orderedBots.last?.offline == false)

    // Backward-compatible decoding of legacy ShareChoices without `bots`.
    let legacyJSON = #"{"hosts":[],"sessions":[]}"#
    let legacy = try JSONDecoder().decode(ShareChoices.self, from: Data(legacyJSON.utf8))
    #expect(legacy.bots == nil)
    #expect(legacy.hasBots == false)
    #expect(legacy.orderedBots.isEmpty)
  }

  @Test func pendingShareSupportsBotDestinationActionsAndInPlaceUpdate() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("yuyu-pending-share-test-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let store = PendingShareStore(folder: dir.appending(path: "Shares"))
    let srcFile = dir.appending(path: "note.txt")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try Data("hello".utf8).write(to: srcFile)

    var share = PendingShare(
      destination: .bot(hostId: "h1", botId: "b-me", botName: "Yuyu"),
      text: "Check this",
      files: [PendingShare.File(name: "note.txt", kind: .file)],
      action: .sendNow,
      queuedOffline: false
    )
    #expect(share.destination.hostId == "h1")
    #expect(share.effectiveAction == .sendNow)
    #expect(share.isQueuedOffline == false)

    try store.add(share, copying: [srcFile])
    let loaded = store.pending()
    #expect(loaded.count == 1)
    #expect(loaded[0].effectiveAction == .sendNow)

    let peeked = store.fileURLs(for: loaded[0])
    #expect(peeked.count == 1)
    #expect(try Data(contentsOf: peeked[0]) == Data("hello".utf8))

    share.queuedOffline = true
    try store.update(share)
    let updated = store.pending()
    #expect(updated.first?.isQueuedOffline == true)

    let takeDir = dir.appending(path: "Taken")
    let moved = try store.take(updated[0], into: takeDir)
    #expect(moved.count == 1)
    #expect(try Data(contentsOf: moved[0]) == Data("hello".utf8))
    #expect(store.pending().isEmpty)

    // Legacy share JSON without `action` or `queuedOffline` defaults cleanly.
    let legacyShare = PendingShare(destination: .session(hostId: "h1", sessionId: "s1"), text: "hi", files: [])
    #expect(legacyShare.effectiveAction == .draft)
    #expect(legacyShare.isQueuedOffline == false)
  }

  // MARK: - Completion Push Notifications & Redaction

  @Test func completionPushTellsWhichComputerHasTheResult() throws {
    func primary(_ more: JSONObject) throws -> PushDeliverable {
      let deliverable: JSONObject = ["kind": "artifact", "title": "Q4 Review.docx", "artifactId": "art_99"]
      let content = try #require(
        PushContent.unsealed([
          "v": 1, "host": "abcdefghijklmnopqrstuvwxyz", "hostName": "Mac Studio", "at": 1_700_000_000_000,
          "tag": "turn:s1", "kind": "turn-ended", "sessionId": "s1", "title": "Q4 Review ready", "body": "Done.",
          "primaryDeliverable": .object(deliverable.merging(more) { $1 }),
        ]))
      // The app reads what the notification extension left in the notification.
      let sent = try #require(PushNotice(content))
      let notice = try #require(PushNotice(userInfo: sent.userInfo))
      #expect(notice.category == PushNotice.deliverableCategory)
      return try #require(notice.primaryDeliverable)
    }

    #expect(try primary(["hostId": "h-office"]).hostId == "h-office")
    // On the computer that sent it, from one that does not say, or with what is no computer's ID.
    let bad: JSONValue = .string(String(repeating: "h", count: 201))
    for more: JSONObject in [["hostId": .null], [:], ["hostId": ""], ["hostId": 7], ["hostId": bad]] {
      let deliverable = try primary(more)
      #expect(deliverable.hostId == nil)
      #expect(deliverable.artifactId == "art_99")
    }
  }

  @Test func completionPushCarriesBotDeliverableFieldsAndRespectsRedaction() async throws {
    let hostId = "abcdefghijklmnopqrstuvwxyz"
    let payload: JSONValue = [
      "v": 1,
      "host": .string(hostId),
      "hostName": "Mac Studio",
      "at": 1_700_000_000_000,
      "tag": "turn:s1:req-9",
      "kind": "turn-ended",
      "sessionId": "s1",
      "requestId": "req-9",
      "botId": "bot-me",
      "botName": "Yuyu",
      "deliverableCount": 2,
      "primaryDeliverable": [
        "kind": "artifact",
        "title": "Q4 Review.docx",
        "artifactId": "art_99",
      ],
      "title": "Q4 Review ready",
      "body": "Summary prepared with 2 deliverables.",
    ]

    let content = try #require(PushContent.unsealed(payload))
    let notice = try #require(PushNotice(content))
    #expect(notice.kind == .turnEnded)
    #expect(notice.requestId == "req-9")
    #expect(notice.botId == "bot-me")
    #expect(notice.botName == "Yuyu")
    #expect(notice.deliverableCount == 2)
    #expect(notice.primaryDeliverable?.kind == .artifact)
    #expect(notice.primaryDeliverable?.artifactId == "art_99")
    #expect(notice.category == PushNotice.deliverableCategory)

    // Roundtrip via userInfo.
    let restored = try #require(PushNotice(userInfo: notice.userInfo))
    #expect(restored == notice)

    await withShownLanguage("en") {
      let presentation = PushPresentation(content)
      #expect(presentation?.title == "Q4 Review ready")
      #expect(presentation?.subtitle == "Yuyu returned · 2 deliverables · Mac Studio")
      #expect(presentation?.category == PushNotice.deliverableCategory)
    }

    await withShownLanguage("zh-Hans") {
      let presentation = PushPresentation(content)
      #expect(presentation?.subtitle == "Yuyu 交回了 · 2 份产物 · Mac Studio")
    }

    // Redacted lock screen (`title` / `body` omitted) must never leak botName or deliverable title.
    let redactedPayload: JSONValue = [
      "v": 1,
      "host": .string(hostId),
      "hostName": "Mac Studio",
      "at": 1_700_000_000_000,
      "tag": "turn:s1:req-9",
      "kind": "turn-ended",
      "sessionId": "s1",
      "requestId": "req-9",
      "botId": "bot-me",
      "botName": "SecretBot",
      "deliverableCount": 1,
      "primaryDeliverable": [
        "kind": "artifact",
        "title": "Secret Plan.docx",
        "artifactId": "art_99",
      ],
    ]
    let redactedContent = try #require(PushContent.unsealed(redactedPayload))
    let redactedNotice = try #require(PushNotice(redactedContent))
    #expect(redactedNotice.botName == nil)
    #expect(redactedNotice.deliverableCount == nil)
    #expect(redactedNotice.primaryDeliverable == nil)
    #expect(redactedNotice.category == PushNotice.sessionCategory)
    await withShownLanguage("en") {
      let presentation = PushPresentation(redactedContent)
      #expect(presentation?.title == "Turn finished")
      #expect(presentation?.subtitle == "Mac Studio")
      #expect(presentation?.body == "A session finished its turn")
      #expect(presentation?.title.contains("Secret") == false)
      #expect(presentation?.subtitle.contains("Secret") == false)
      #expect(presentation?.body.contains("Secret") == false)
    }

    // Explicit `redacted: true` flag must hide bot/deliverable details even if title/body are present.
    let flagRedactedPayload: JSONValue = [
      "v": 1,
      "host": .string(hostId),
      "hostName": "Mac Studio",
      "at": 1_700_000_000_000,
      "tag": "turn:s1:req-9",
      "kind": "turn-ended",
      "sessionId": "s1",
      "requestId": "req-9",
      "redacted": true,
      "botId": "bot-me",
      "botName": "SecretBot",
      "deliverableCount": 2,
      "primaryDeliverable": [
        "kind": "artifact",
        "title": "Secret Plan.docx",
        "artifactId": "art_99",
      ],
      "title": "Secret Title",
      "body": "Secret Body",
    ]
    let flagRedactedContent = try #require(PushContent.unsealed(flagRedactedPayload))
    let flagRedactedNotice = try #require(PushNotice(flagRedactedContent))
    #expect(flagRedactedNotice.botName == nil)
    #expect(flagRedactedNotice.deliverableCount == nil)
    #expect(flagRedactedNotice.primaryDeliverable == nil)
    #expect(flagRedactedNotice.category == PushNotice.sessionCategory)
    await withShownLanguage("en") {
      let presentation = PushPresentation(flagRedactedContent)
      #expect(presentation?.title == "Turn finished")
      #expect(presentation?.subtitle == "Mac Studio")
      #expect(presentation?.title.contains("Secret") == false)
      #expect(presentation?.subtitle.contains("Secret") == false)
    }

    // Legacy `turn-ended` push without new fields falls back to standard session category.
    let legacyPayload: JSONValue = [
      "v": 1,
      "host": .string(hostId),
      "hostName": "Mac Studio",
      "at": 1_700_000_000_000,
      "tag": "turn:s1",
      "kind": "turn-ended",
      "sessionId": "s1",
      "title": "Build fixed",
      "body": "All tests pass.",
    ]
    let legacyContent = try #require(PushContent.unsealed(legacyPayload))
    let legacyNotice = try #require(PushNotice(legacyContent))
    #expect(legacyNotice.requestId == nil)
    #expect(legacyNotice.botId == nil)
    #expect(legacyNotice.category == PushNotice.sessionCategory)
  }

  @Test func shareChoicesPreservesBotsOnOfflineColdLaunchAndClearsOnLiveLegacyHost() {
    let info = HostInfo(id: "h1", name: "Mac Studio", kind: .desktop, system: "macOS", version: "0.2.5")
    let syncedBot = ShareChoices.Bot(hostId: "h1", id: "bot-yuyu", name: "Yuyu", isPersonal: true, offline: false)
    let previous = ShareChoices(
      hosts: [ShareChoices.Host(info: info, projects: [], agents: nil, offline: false)],
      sessions: [],
      bots: [syncedBot]
    )

    // Offline cold launch: lists are cached (`bots: nil` because live features haven't arrived).
    let offlineColdLaunch = ShareChoices(
      hosts: [(info: info, lists: (projects: [], sessions: [], agents: [], bots: nil), offline: true)],
      previous: previous
    )
    #expect(offlineColdLaunch.orderedBots.count == 1)
    #expect(offlineColdLaunch.orderedBots.first?.id == "bot-yuyu")
    #expect(offlineColdLaunch.orderedBots.first?.offline == true)

    // Connected legacy host without `personal-agent-v1` passes explicit empty `bots: []` -> clears Bots.
    let liveLegacy = ShareChoices(
      hosts: [(info: info, lists: (projects: [], sessions: [], agents: [], bots: []), offline: false)],
      previous: previous
    )
    #expect(liveLegacy.hasBots == false)
  }

  @Test func artifactReadProxyEncodesHostIdNullForLocalDeliverablesAndOmitsScopeOnLegacyOpens() async throws {
    actor Recorder {
      var calls: [(method: String, params: JSONValue)] = []
      func record(_ method: String, _ params: JSONValue) {
        calls.append((method, params))
      }
    }
    struct StubChannel: HostChannel {
      let recorder: Recorder
      func messages() -> AsyncStream<ChannelMessage> {
        AsyncStream { $0.finish() }
      }
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        await recorder.record(method, params)
        switch method {
        case "artifacts.read":
          return ["title": "Doc", "version": 1, "html": "<p>hi</p>"]
        case "artifacts.file":
          return ["bytes": .bytes(Data("hi".utf8))]
        case "artifacts.versions":
          return .array([])
        case "artifacts.export":
          return ["title": "Doc", "files": [["path": "doc.docx", "bytes": .bytes(Data("ok".utf8))]]]
        default:
          return .null
        }
      }
    }

    let recorder = Recorder()
    let client = HostClient(channel: StubChannel(recorder: recorder))

    // Regular open (no deliverable scope): omits hostId and sessionId for older hosts.
    _ = try await client.readArtifact("art_1", version: 1)
    // Local deliverable: sends explicit hostId = null + sessionId.
    _ = try await client.readArtifact("art_1", version: 1, hostId: nil, sessionId: "s-parent")
    _ = try await client.artifactFile("art_1", version: 1, path: "document.md", hostId: nil, sessionId: "s-parent")
    _ = try await client.artifactVersions("art_1", hostId: nil, sessionId: "s-parent")
    _ = try await client.exportArtifact("art_1", version: 1, format: "docx", hostId: nil, sessionId: "s-parent")
    // Remote deliverable: sends explicit remote hostId + sessionId.
    _ = try await client.readArtifact("art_2", version: 2, hostId: "h-office", sessionId: "s-parent")

    let calls = await recorder.calls
    #expect(calls.count == 6)

    // 0: regular open has no hostId / sessionId keys at all.
    #expect(calls[0].params.objectValue?["hostId"] == nil)
    #expect(calls[0].params.objectValue?["sessionId"] == nil)

    // 1..4: local deliverable sends hostId = .null and sessionId = "s-parent".
    for idx in 1...4 {
      #expect(calls[idx].params.objectValue?["hostId"] == .null)
      #expect(calls[idx].params.objectValue?["sessionId"] == .string("s-parent"))
    }

    // 5: remote deliverable sends hostId = "h-office" and sessionId = "s-parent".
    #expect(calls[5].params.objectValue?["hostId"] == .string("h-office"))
    #expect(calls[5].params.objectValue?["sessionId"] == .string("s-parent"))
  }

  @Test func handoffEntryWorkspaceBooleanReassignUndoAndRoutingDefaultsMatchProtocol620() throws {
    // Explicit `workspace: false` clears workspace flag and preserves location + reassignedTo.
    let handoffJSON = #"""
      {
        "id": "e-ho-1",
        "kind": "bot_handoff",
        "handoffId": "ho-1",
        "botId": "bot-writer",
        "botName": "Writer",
        "botHandle": "writer",
        "prompt": "Weekly report",
        "title": "Weekly report",
        "status": "completed",
        "targetHostId": "h-office",
        "targetHostName": "Office Mac",
        "projectPath": "/Users/me/reports",
        "projectName": "reports",
        "workspace": false,
        "reassignedTo": { "kind": "bot", "botId": "bot-analyst", "handoffId": "ho-2", "at": 1700000100 }
      }
      """#
    let entry1 = ThreadEntry(json: try #require(try JSONValue(parsing: Data(handoffJSON.utf8)).objectValue))
    guard case .botHandoff(let ho1) = entry1 else {
      Issue.record("expected .botHandoff")
      return
    }
    #expect(ho1.handoffId == "ho-1")
    #expect(ho1.workspace == false)
    #expect(ho1.targetHostId == "h-office")
    #expect(ho1.targetHostName == "Office Mac")
    #expect(ho1.projectName == "reports")
    #expect(ho1.reassignedTo?.handoffId == "ho-2")

    // Reassign + Undo: same Bot & title (`ho-1` superseded, `ho-3` restored) must match strictly by handoffId.
    let resultForHo3 = ThreadEntry.user(
      UserEntry(
        id: "e-res-3",
        content: [.text("Done")],
        from: FromSession(
          sessionId: "s-main",
          title: nil,
          handoff: FromHandoff(
            id: "ho-3", botId: "bot-writer", name: "Writer", title: "Weekly report", status: .completed,
            deliverables: [
              .artifact(
                artifactId: "art_3", version: 1, title: "Report", artifactType: .document, hostId: nil,
                projectPath: "/p")
            ]
          )
        )
      )
    )
    #expect(
      PersonalAgentHelpers.deliverableEntryId(forRequestId: nil, handoffId: "ho-3", in: [entry1, resultForHo3])
        == "e-res-3")
    #expect(
      PersonalAgentHelpers.deliverableEntryId(forRequestId: nil, handoffId: "ho-1", in: [entry1, resultForHo3])
        == "e-ho-1")
    #expect(
      PersonalAgentHelpers.deliverableEntryId(forRequestId: nil, handoffId: "e-ho-1", in: [entry1, resultForHo3]) == nil
    )

    // Private Bots default acceptAutoRoute = false; non-private default true.
    let privateBot = BotView(id: "bot-priv", name: "Priv", handle: "priv", collab: BotCollab(isPrivate: true))
    let openBot = BotView(id: "bot-open", name: "Open", handle: "open")
    #expect(PersonalAgentHelpers.effectiveAcceptAutoRoute(for: privateBot) == false)
    #expect(PersonalAgentHelpers.effectiveAcceptAutoRoute(for: openBot) == true)

    // Normalize qualified desktop paths cleanly.
    #expect(PersonalAgentHelpers.normalizeProjectPath("kettu-host:h-office:/Users/me/work") == "/Users/me/work")
    #expect(PersonalAgentHelpers.normalizeProjectPath("/Users/me/work") == "/Users/me/work")

    // BotReassignParams.prompt & BotReassignResult.originalPromptUnavailable.
    let params = BotReassignParams(
      handoffId: "ho-ended", target: .bot(botId: "bot-b"), prompt: "Recovered instructions")
    #expect(params.json["prompt"]?.stringValue == "Recovered instructions")
    let resJSON = #"{"previousHandoffId":"ho-ended","originalPromptUnavailable":true,"rememberedMemoryId":null}"#
    let res = try JSONDecoder().decode(BotReassignResult.self, from: Data(resJSON.utf8))
    #expect(res.originalPromptUnavailable == true)
  }

  @Test func capabilityGateBlocksPersonalAgentRPCsAndDropsDeliverableScopeParams() async throws {
    // Hosts without `personal-agent-v1` must throw `unsupported` before calling new RPCs.
    #expect(throws: HostRequestError.self) {
      try PersonalAgentHelpers.requirePersonalAgentCapability(false)
    }
    do {
      try PersonalAgentHelpers.requirePersonalAgentCapability(false)
      Issue.record("expected unsupported error")
    } catch let error as HostRequestError {
      #expect(error.code == "unsupported")
    }
    try PersonalAgentHelpers.requirePersonalAgentCapability(true)

    // Without `personal-agent-v1`, deliverable proxy scope must be stripped completely.
    let legacyScope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: false,
      sourceHostId: "h-office",
      sessionId: "s-parent"
    )
    #expect(legacyScope.hostId == nil)
    #expect(legacyScope.sessionId == nil)

    // With `personal-agent-v1`, local and remote scopes pass through cleanly.
    let localScope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: true,
      sourceHostId: nil,
      sessionId: "s-parent"
    )
    #expect(localScope.hostId == nil)
    #expect(localScope.sessionId == "s-parent")

    let remoteScope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: true,
      sourceHostId: "h-office",
      sessionId: "s-parent"
    )
    #expect(remoteScope.hostId == "h-office")
    #expect(remoteScope.sessionId == "s-parent")

    // Verify HostClient omits `hostId` and `sessionId` when given the gated legacy scope.
    actor Recorder {
      var calls: [(method: String, params: JSONValue)] = []
      func record(_ method: String, _ params: JSONValue) { calls.append((method, params)) }
    }
    struct StubChannel: HostChannel {
      let recorder: Recorder
      func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        await recorder.record(method, params)
        switch method {
        case "artifacts.read": return ["title": "Doc", "version": 1, "html": "<p>ok</p>"]
        case "artifacts.file": return ["bytes": .bytes(Data("ok".utf8))]
        case "artifacts.versions": return .array([])
        case "artifacts.export":
          return ["title": "Doc", "files": [["path": "d.docx", "bytes": .bytes(Data("ok".utf8))]]]
        default: return .null
        }
      }
    }

    let recorder = Recorder()
    let client = HostClient(channel: StubChannel(recorder: recorder))
    _ = try await client.readArtifact("art_1", version: 1, hostId: legacyScope.hostId, sessionId: legacyScope.sessionId)
    _ = try await client.artifactFile(
      "art_1", version: 1, path: "document.md", hostId: legacyScope.hostId, sessionId: legacyScope.sessionId)
    _ = try await client.artifactVersions("art_1", hostId: legacyScope.hostId, sessionId: legacyScope.sessionId)
    _ = try await client.exportArtifact(
      "art_1", version: 1, format: "docx", hostId: legacyScope.hostId, sessionId: legacyScope.sessionId)

    let calls = await recorder.calls
    #expect(calls.count == 4)
    for call in calls {
      #expect(call.params.objectValue?["hostId"] == nil)
      #expect(call.params.objectValue?["sessionId"] == nil)
    }
  }

  @Test func offlineShareClassifiesAmbiguousPostDispatchErrorsConflictAndCrashRecoveryAsFailed() throws {
    let timeoutErr = URLError(.timedOut)
    let disconnectErr = URLError(.networkConnectionLost)
    let conflictErr = HostRequestError(code: "conflict", message: "Bot is paused.")
    let notFoundErr = HostRequestError(code: "not_found", message: "Bot not found.")

    // Before sendBotMain/sendBotChat is dispatched, transport errors can retry when online.
    #expect(PendingShare.classifyDeliveryError(timeoutErr, sendDispatched: false) == .retryWhenOnline)
    #expect(PendingShare.classifyDeliveryError(disconnectErr, sendDispatched: false) == .retryWhenOnline)
    // Conflict (e.g. paused Bot) must stop auto-retrying immediately even before dispatch.
    #expect(
      PendingShare.classifyDeliveryError(conflictErr, sendDispatched: false) == .markFailed(uncertainDelivery: false))
    #expect(
      PendingShare.classifyDeliveryError(conflictErr, sendDispatched: true) == .markFailed(uncertainDelivery: false))
    // Whatever else the computer refuses stops retrying too, but what was shared is never dropped.
    #expect(
      PendingShare.classifyDeliveryError(notFoundErr, sendDispatched: false) == .markFailed(uncertainDelivery: false))
    #expect(
      PendingShare.classifyDeliveryError(notFoundErr, sendDispatched: true) == .markFailed(uncertainDelivery: false))
    let missingFile = CocoaError(.fileReadNoSuchFile)
    #expect(
      PendingShare.classifyDeliveryError(missingFile, sendDispatched: false) == .markFailed(uncertainDelivery: false))
    // After sendBotMain/sendBotChat is dispatched, timeout or disconnect must NOT auto-resend.
    #expect(
      PendingShare.classifyDeliveryError(timeoutErr, sendDispatched: true) == .markFailed(uncertainDelivery: true))
    #expect(
      PendingShare.classifyDeliveryError(disconnectErr, sendDispatched: true) == .markFailed(uncertainDelivery: true))

    // Crash recovery: persisted `.sending` share without an active in-flight ID turns into `.failed`.
    let tempDir = FileManager.default.temporaryDirectory
      .appending(path: "YuyuShareRecovery-\(UUID().uuidString)", directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let store = PendingShareStore(folder: tempDir)

    let share = PendingShare(
      destination: .bot(hostId: "h1", botId: "bot-me", botName: "Yuyu"),
      text: "Send weekly update",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      deliveryStatus: .sending
    )
    try store.add(share, copying: [])

    let uncertain = "May have already been sent. Check the conversation before retrying."
    let recovered = store.recoverInterruptedSending(inFlightIds: [], uncertainMessage: uncertain)
    #expect(recovered.count == 1)
    #expect(recovered.first?.effectiveDeliveryStatus == .failed)
    #expect(recovered.first?.isAutoRetryable == false)
    #expect(recovered.first?.lastError == uncertain)

    // Persisted state on disk is now `.failed` so relaunch/reconnect never auto-resends.
    let reloaded = store.pending()
    #expect(reloaded.count == 1)
    #expect(reloaded.first?.effectiveDeliveryStatus == .failed)
    #expect(reloaded.first?.lastError == uncertain)
    // Sending it again could send it twice, which the queue says before it does.
    #expect(reloaded.first?.mayHaveArrived == true)

    var refused = share
    refused.deliveryStatus = .failed
    refused.lastError = "Bot not found"
    #expect(refused.mayHaveArrived == false)
  }

  @Test func interruptedBotShareKeepsAttachmentWithoutAutoRetryAfterRestartAndReconnect() throws {
    let root = FileManager.default.temporaryDirectory
      .appending(path: "YuyuShareRecovery-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }

    let folder = root.appending(path: "Shares")
    let store = PendingShareStore(folder: folder)
    let source = root.appending(path: "note.txt")
    let bytes = Data("Weekly update".utf8)
    try bytes.write(to: source)
    let destination = PendingShare.Destination.bot(hostId: "h1", botId: "bot-me")
    let dispatched = PendingShare(
      destination: destination,
      text: "Review this",
      files: [.init(name: "note.txt", kind: .file)],
      action: .sendNow,
      queuedOffline: true,
      deliveryStatus: .sending
    )
    let queued = PendingShare(
      destination: destination,
      text: "Still waiting",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      deliveryStatus: .queued
    )
    try store.add(dispatched, copying: [source])
    try store.add(queued, copying: [])
    try FileManager.default.removeItem(at: source)

    // Neither relaunch nor reconnect has an in-flight ID for the lost receipt.
    let warning = "May have already been sent. Check the conversation before retrying."
    for _ in 0..<2 {
      let reopened = PendingShareStore(folder: folder)
      let recovered = reopened.recoverInterruptedSending(inFlightIds: [], uncertainMessage: warning)
      for shares in [recovered, reopened.pending()] {
        #expect(shares.count == 2)
        let interrupted = try #require(shares.first { $0.id == dispatched.id })
        let waiting = try #require(shares.first { $0.id == queued.id })
        #expect(interrupted.isFailed)
        #expect(interrupted.mayHaveArrived)
        #expect(interrupted.lastError == warning)
        #expect(!interrupted.isAutoRetryable)
        #expect(!interrupted.shouldSend(retrying: nil))
        #expect(waiting.isAutoRetryable)
        #expect(waiting.shouldSend(retrying: nil))

        let files = reopened.fileURLs(for: interrupted)
        #expect(files.count == 1)
        let copy = try #require(files.first)
        #expect(try Data(contentsOf: copy) == bytes)
      }
    }
  }

  @Test func inFlightOfflineShareCannotBeDeletedAndCancelledShareNeverResurrects() async throws {
    let tempDir = FileManager.default.temporaryDirectory
      .appending(path: "YuyuShareCancel-\(UUID().uuidString)", directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let store = PendingShareStore(folder: tempDir)

    let srcFile = tempDir.appending(path: "note.txt")
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    try Data("hello".utf8).write(to: srcFile)

    let sendingShare = PendingShare(
      destination: .bot(hostId: "h1", botId: "bot-me", botName: "Yuyu"),
      text: "First",
      files: [PendingShare.File(name: "note.txt", kind: .file)],
      action: .sendNow,
      queuedOffline: true,
      deliveryStatus: .sending
    )
    let queuedShare = PendingShare(
      destination: .bot(hostId: "h1", botId: "bot-me", botName: "Yuyu"),
      text: "Second",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      deliveryStatus: .queued
    )
    try store.add(sendingShare, copying: [srcFile])
    try store.add(queuedShare, copying: [])

    // Cancelling an in-flight / sending share must be refused and keep its files intact on disk.
    let cancelledSending = store.cancelIfNotInFlight(sendingShare.id, inFlightIds: [sendingShare.id])
    #expect(cancelledSending == false)
    #expect(store.contains(sendingShare.id) == true)
    #expect(FileManager.default.fileExists(atPath: store.fileURLs(for: sendingShare)[0].path) == true)

    // Cancelling a non-in-flight queued share removes it cleanly.
    let cancelledQueued = store.cancelIfNotInFlight(queuedShare.id, inFlightIds: [sendingShare.id])
    #expect(cancelledQueued == true)
    #expect(store.contains(queuedShare.id) == false)

    // Updating a removed share must NOT resurrect its directory or metadata.
    var resurrected = queuedShare
    resurrected.deliveryStatus = .failed
    #expect(store.updateIfPresent(resurrected) == false)
    #expect(store.contains(queuedShare.id) == false)

    // Per-host serial executor must run shares for the same host strictly in FIFO order.
    let serial = PendingShareHostSerialQueue()
    actor OrderLog {
      var events: [String] = []
      func add(_ e: String) { events.append(e) }
    }
    let log = OrderLog()
    let t1 = serial.enqueue(hostId: "h1") {
      await log.add("start-1")
      try? await Task.sleep(for: .milliseconds(30))
      await log.add("end-1")
    }
    let t2 = serial.enqueue(hostId: "h1") {
      await log.add("start-2")
      await log.add("end-2")
    }
    _ = await (t1.value, t2.value)
    let events = await log.events
    #expect(events == ["start-1", "end-1", "start-2", "end-2"])
  }

  @Test func pendingShareStorePrunesOnAccountSwitchSignOutHostRemovalAndBotDeletion() throws {
    let tempDir = FileManager.default.temporaryDirectory
      .appending(path: "YuyuSharePrune-\(UUID().uuidString)", directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let store = PendingShareStore(folder: tempDir)

    let shareA1 = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 1),
      destination: .bot(hostId: "h1", botId: "bot-1", botName: "Bot 1"),
      text: "A1",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      accountId: "acct-a"
    )
    let shareA2 = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 2),
      destination: .bot(hostId: "h1", botId: "bot-2", botName: "Bot 2"),
      text: "A2",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      accountId: "acct-a"
    )
    let shareB1 = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 3),
      destination: .bot(hostId: "h1", botId: "bot-3", botName: "Bot 3"),
      text: "B1",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      accountId: "acct-b"
    )
    let shareH2 = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 4),
      destination: .bot(hostId: "h2", botId: "bot-9", botName: "Bot 9"),
      text: "H2",
      files: [],
      action: .sendNow,
      queuedOffline: true,
      accountId: "acct-a"
    )
    for s in [shareA1, shareA2, shareB1, shareH2] {
      try store.add(s, copying: [])
    }

    // Deleting a single Bot prunes only its pending shares.
    let removedBot = store.pruneForBot(hostId: "h1", botId: "bot-1")
    #expect(removedBot.map(\.id) == [shareA1.id])
    #expect(store.contains(shareA1.id) == false)
    #expect(store.pending().count == 3)

    // Syncing valid Bot IDs on h1 prunes shares for Bots no longer present.
    let removedMissing = store.pruneMissingBots(hostId: "h1", validBotIds: ["bot-3"])
    #expect(removedMissing.map(\.id) == [shareA2.id])
    #expect(store.pending().map(\.id) == [shareB1.id, shareH2.id])

    // Switching to acct-b clears acct-a shares across all hosts, keeping acct-b.
    let removedSwitch = store.pruneForAccountChange(activeAccountId: "acct-b")
    #expect(removedSwitch.map(\.id) == [shareH2.id])
    #expect(store.pending().map(\.id) == [shareB1.id])

    // Removing host h1 clears its remaining shares.
    let removedHost = store.pruneForHost("h1")
    #expect(removedHost.map(\.id) == [shareB1.id])
    #expect(store.pending().isEmpty)

    // Signing out (activeAccountId == nil) clears all pending shares.
    try store.add(shareB1, copying: [])
    let removedSignOut = store.pruneForAccountChange(activeAccountId: nil)
    #expect(removedSignOut.map(\.id) == [shareB1.id])
    #expect(store.pending().isEmpty)

    // ShareChoices carries accountId cleanly across encode/decode.
    let choices = ShareChoices(hosts: [], sessions: [], bots: nil, accountId: "acct-a")
    let decodedChoices = try JSONDecoder().decode(ShareChoices.self, from: try JSONEncoder().encode(choices))
    #expect(decodedChoices.accountId == "acct-a")
  }

  @Test func reassignClassificationHandlesPromptRecoveryNoOpAndPausedBots() throws {
    // originalPromptUnavailable == true must require prompt recovery instead of reporting success.
    let needsPromptRes = try JSONDecoder().decode(
      BotReassignResult.self,
      from: Data(#"{"previousHandoffId":"ho-1","originalPromptUnavailable":true}"#.utf8)
    )
    #expect(PersonalAgentHelpers.classifyReassignResult(needsPromptRes) == .needsPrompt)

    // Missing both request and handoff without originalPromptUnavailable must fail instead of faking success.
    let emptyRes = try JSONDecoder().decode(
      BotReassignResult.self,
      from: Data(#"{"previousHandoffId":"ho-1"}"#.utf8)
    )
    #expect(PersonalAgentHelpers.classifyReassignResult(emptyRes) == .noOpFailed)

    // Present handoff indicates real success.
    let okRes = try JSONDecoder().decode(
      BotReassignResult.self,
      from: Data(#"{"handoff":{"id":"ho-2","toBotId":"bot-b","title":"T","status":"running","createdAt":1}}"#.utf8)
    )
    #expect(PersonalAgentHelpers.classifyReassignResult(okRes) == .succeeded)

    // The host says so too when it reassigned from what it still had after a restart. Asking for the
    // instructions then would only be refused as already reassigned.
    let reassignedWithoutPrompt = try JSONDecoder().decode(
      BotReassignResult.self,
      from: Data(
        #"""
        {
          "previousHandoffId": "ho-1", "originalPromptUnavailable": true,
          "handoff": { "id": "ho-2", "toBotId": "bot-b", "title": "T", "status": "running", "createdAt": 1 }
        }
        """#.utf8)
    )
    #expect(PersonalAgentHelpers.classifyReassignResult(reassignedWithoutPrompt) == .succeeded)

    // Paused Bots are sorted after active Bots when included, excluded when includePaused == false,
    // and never selectable as a reassignment target.
    let activeBot = BotView(id: "bot-active", name: "Active", handle: "active", paused: false)
    let pausedBot = BotView(id: "bot-paused", name: "Paused", handle: "paused", paused: true)
    let originBot = BotView(id: "bot-me", name: "Yuyu", handle: "yuyu", paused: false)

    let allCandidates = PersonalAgentHelpers.reassignCandidates(
      from: [pausedBot, originBot, activeBot],
      originatingBotId: "bot-me"
    )
    #expect(allCandidates.map(\.id) == ["bot-active", "bot-paused"])

    let activeOnly = PersonalAgentHelpers.reassignCandidates(
      from: [pausedBot, originBot, activeBot],
      originatingBotId: "bot-me",
      includePaused: false
    )
    #expect(activeOnly.map(\.id) == ["bot-active"])

    #expect(
      PersonalAgentHelpers.canSelectReassignCandidate(pausedBot, currentTargetBotId: nil, hostOnline: true, busy: false)
        == false)
    #expect(
      PersonalAgentHelpers.canSelectReassignCandidate(activeBot, currentTargetBotId: nil, hostOnline: true, busy: false)
        == true)
    #expect(
      PersonalAgentHelpers.canSelectReassignCandidate(
        activeBot, currentTargetBotId: "bot-active", hostOnline: true, busy: false) == false)
  }

  @Test func crossHostNormalizationEmptyDeliverablesAuthoritativeClearAndDeliveryEntryDecode() throws {
    // Same-host sourceHostId must normalize to nil to prevent self-proxy 403 forbidden.
    #expect(PersonalAgentHelpers.normalizedDeliverableSourceHostId("h-local", localHostId: "h-local") == nil)
    #expect(PersonalAgentHelpers.normalizedDeliverableSourceHostId("  h-local  ", localHostId: "h-local") == nil)
    #expect(PersonalAgentHelpers.normalizedDeliverableSourceHostId("", localHostId: "h-local") == nil)
    #expect(PersonalAgentHelpers.normalizedDeliverableSourceHostId("h-remote", localHostId: "h-local") == "h-remote")

    // deliverableRPCScope with localHostId also normalizes self-hostId to nil.
    let sameHostScope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: true,
      sourceHostId: "h-local",
      sessionId: "s-parent",
      localHostId: "h-local"
    )
    #expect(sameHostScope.hostId == nil)
    #expect(sameHostScope.sessionId == "s-parent")

    // Authoritative deliverables merge: explicit empty array `[]` clears stale fallback deliverables.
    let stale: [BotDeliverable] = [
      .artifact(artifactId: "art_old", version: 1, title: "Old", artifactType: .document, hostId: nil, projectPath: "")
    ]
    let cleared = PersonalAgentHelpers.resolveDeliverables(authoritative: [], fallback: stale)
    #expect(cleared.isEmpty)
    // Nil authoritative falls back to snapshot deliverables.
    let retained = PersonalAgentHelpers.resolveDeliverables(authoritative: nil, fallback: stale)
    #expect(retained.count == 1)

    // BotDeliveryEntry without `delivery` object and explicit empty `deliverables: []` must still decode
    // cleanly as a valid `.botDelivery` entry (never falling back to `.unknown`).
    let emptyDeliveryJSON = #"""
      {
        "id": "e-del-empty",
        "kind": "bot_delivery",
        "botId": "bot-me",
        "requestId": "req-empty",
        "title": "Deleted report",
        "projectName": "docs",
        "projectPath": "/docs",
        "deliverables": []
      }
      """#
    let entry = ThreadEntry(json: try #require(try JSONValue(parsing: Data(emptyDeliveryJSON.utf8)).objectValue))
    guard case .botDelivery(let del) = entry else {
      Issue.record("expected .botDelivery when deliverables is explicit empty []")
      return
    }
    #expect(del.deliverables == [])
    #expect(del.delivery.empty == true)
  }

  // MARK: - Handed-off jobs

  /// A request as the host lists it for a job handed to a Bot.
  private func handoffRequest(
    _ id: String, _ status: String, handoffId: String? = "ho-1", updatedAt: Int = 1, _ more: JSONObject = [:]
  ) throws -> BotRequest {
    var source: JSONObject = ["kind": "handoff"]
    if let handoffId { source["handoffId"] = .string(handoffId) }
    let request: JSONObject = [
      "id": .string(id), "botId": "bot-writer", "title": "Weekly report", "status": .string(status),
      "source": .object(source), "updatedAt": .int(updatedAt),
    ]
    return try JSONValue.object(request.merging(more) { $1 }).decode()
  }

  private func handoffState(
    _ status: BotHandoffStatus, summary: String? = nil, dispatches: [BotHandoffDispatchRef]? = nil,
    _ requests: BotRequest...
  ) -> PersonalAgentHelpers.HandoffState {
    PersonalAgentHelpers.handoffState(
      handoffId: "ho-1", status: status, summary: summary, dispatches: dispatches, requests: requests)
  }

  @Test func runningHandoffTakesItsStateFromItsOpenRequest() throws {
    // The hand-off says "running" through all of these; its entry carries no `dispatches`.
    let shown: [(String, BotRequestStatus)] = [
      ("received", .running), ("queued", .queued), ("running", .running), ("waiting_host", .waitingHost),
      ("waiting_user", .waitingUser), ("approval_timeout", .waitingUser),
    ]
    for (sent, status) in shown {
      let state = handoffState(.running, try handoffRequest("req-1", sent))
      #expect(state.status == status, "\(sent)")
      #expect(state.request?.id == "req-1")
    }
    #expect(handoffState(.running).status == .running)

    // Another job's request, or one that was given to someone else, says nothing about this one.
    let other = try handoffRequest("req-2", "waiting_user", handoffId: "ho-2")
    let own = try handoffRequest("req-3", "waiting_user", handoffId: nil)
    let retried = try handoffRequest("req-4", "waiting_user", ["supersededBy": "req-5"])
    let reassigned = try handoffRequest(
      "req-6", "waiting_user", ["reassignedTo": ["kind": "bot", "botId": "bot-qa", "at": 1]])
    let unrelated = handoffState(.running, other, own, retried, reassigned)
    #expect(unrelated.status == .running)
    #expect(unrelated.request == nil)

    // Of several, the one that needs the user counts.
    let needed = handoffState(
      .running, try handoffRequest("req-1", "running", updatedAt: 9), try handoffRequest("req-2", "waiting_user"))
    #expect(needed.status == .waitingUser)
    #expect(needed.request?.id == "req-2")

    // Work that ended does not end the job: its Bot is still writing it up.
    #expect(handoffState(.running, try handoffRequest("req-1", "delivered")).status == .running)
    #expect(handoffState(.running, try handoffRequest("req-1", "failed")).status == .running)

    // A hand-off that lists its work is linked through that.
    let listed = handoffState(
      .running, dispatches: [BotHandoffDispatchRef(requestId: "req-3", title: "Weekly report", status: .running)],
      own)
    #expect(listed.status == .waitingUser)
  }

  @Test func handedOutJobsAreListedWhereTheyStand() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Asia/Shanghai"))
    let midnight = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 23)))
    let today = midnight.timeIntervalSince1970 * 1000
    func job(
      _ id: String, to worker: String = "bot-quotes", _ status: BotHandoffStatus = .running, ended: Double? = nil
    ) -> BotHandoffView {
      BotHandoffView(id: id, fromBotId: "bot-pa", toBotId: worker, status: status, endedAt: ended)
    }
    var moved = job("moved")
    moved.reassignedTo = BotReassignRef(kind: .bot, botId: "bot-qa")
    let assistant = BotView(
      id: "bot-pa", name: "My Assistant", handle: "me",
      handoffs: [
        job("asks"), job("late"), job("works"), job("unknown"), job("queued"), job("away"), moved,
        job("own", to: "bot-pa"), job("done", .completed, ended: today), job("before", .completed, ended: today - 1),
        job("failed", .failed, ended: today),
      ])
    let requests = try [
      ("asks", "waiting_user"), ("late", "approval_timeout"), ("works", "running"), ("queued", "queued"),
      ("away", "waiting_host"), ("moved", "waiting_user"), ("own", "waiting_user"),
    ].map { try handoffRequest("req-" + $0, $1, handoffId: $0) }

    let sections = BotHandoffSections.build(
      for: assistant, requests: requests, now: midnight.addingTimeInterval(3600), calendar: calendar)
    #expect(sections.needsYou.map(\.id) == ["asks", "late"])
    #expect(sections.running.map(\.id) == ["works", "unknown"])
    #expect(sections.queued.map(\.id) == ["queued"])
    #expect(sections.waitingHost.map(\.id) == ["away"])
    #expect(sections.todayDone.map(\.id) == ["done"])
    // The question is in the job's own request, which leads to the chat that asks it.
    #expect(sections.needsYou.first?.state.request?.id == "req-asks")
  }

  @Test func interruptedRoutineCanRunAgain() throws {
    var run = try handoffRequest("run", "failed", [
      "source": .object(["kind": "routine", "routineId": "daily"]),
      "errorCode": "bot_routine_interrupted",
    ])
    #expect(run.notDoneCategory == .interrupted)
    #expect(run.interruptedRoutineId == "daily")
    run.errorCode = nil
    #expect(run.notDoneCategory == .failed)
    #expect(run.interruptedRoutineId == nil)
  }

  @Test func workARestartInterruptedIsToldFromWorkThatAsks() throws {
    let interrupted = try handoffRequest("req-1", "waiting_user")
    #expect(interrupted.isInterruptedWaiting)
    #expect(interrupted.isCutOff)
    // It still waits for the user, so it stays in the list and the counts.
    #expect(interrupted.isAwaitingApproval)

    let asking: [JSONObject] = [
      ["escalatedEntryId": "e-1"], ["waitingTitle": "Run pnpm test"], ["waitingUserSince": 5], ["askedAt": 5],
    ]
    for card in asking {
      let request = try handoffRequest("req-1", "waiting_user", card)
      #expect(!request.isInterruptedWaiting, "\(card)")
      #expect(!request.isCutOff, "\(card)")
    }

    let late = try handoffRequest("req-1", "approval_timeout")
    #expect(!late.isInterruptedWaiting)
    #expect(late.isCutOff)
    #expect(try !handoffRequest("req-1", "approval_timeout", ["escalatedEntryId": "e-1"]).isCutOff)
    #expect(try !handoffRequest("req-1", "running").isCutOff)

    // A job handed to another Bot reads the same, from the request behind it.
    let assistant = BotView(
      id: "bot-pa", name: "My Assistant", handle: "me",
      handoffs: [
        BotHandoffView(id: "cut", fromBotId: "bot-pa", toBotId: "bot-writer", status: .running),
        BotHandoffView(id: "asks", fromBotId: "bot-pa", toBotId: "bot-writer", status: .running),
      ])
    let sections = BotHandoffSections.build(
      for: assistant,
      requests: [
        try handoffRequest("req-1", "waiting_user", handoffId: "cut"),
        try handoffRequest("req-2", "waiting_user", handoffId: "asks", ["waitingTitle": "Run pnpm test"]),
      ])
    #expect(sections.needsYou.map(\.isCutOff) == [true, false])
  }

  @Test func aComputerWithoutARelayThatDoesNotAnswerIsOffline() {
    #expect(ConnectionState.hostOffline(since: nil).isComputerOffline(reach: .missed(relay: .hostOffline)))
    #expect(ConnectionState.unreachable.isComputerOffline(reach: .missed(relay: nil)))
    // The relay could not say, so the computer may be on.
    #expect(!ConnectionState.unreachable.isComputerOffline(reach: .missed(relay: .unreachable)))
    #expect(!ConnectionState.unreachable.isComputerOffline(reach: .missed(relay: .signedOut)))
    #expect(!ConnectionState.unreachable.isComputerOffline(reach: nil))
    #expect(!ConnectionState.connecting.isComputerOffline(reach: .missed(relay: nil)))
    #expect(!ConnectionState.reconnecting.isComputerOffline(reach: .missed(relay: nil)))
  }

  @Test func workWaitingToResumeCountsAsNeedingTheUser() throws {
    let requests = [
      try handoffRequest("req-cut", "waiting_user"),
      // Its session asks, which is counted there.
      try handoffRequest("req-asks", "waiting_user", ["escalatedEntryId": "e-1"]),
      try handoffRequest("req-late", "approval_timeout"),
      try handoffRequest("req-runs", "running"),
      try handoffRequest("req-hidden", "waiting_user", ["archivedAt": 5]),
      try handoffRequest("req-retried", "waiting_user", ["supersededBy": "req-cut"]),
    ]
    #expect(BotRequest.waitingToResume(in: requests).map(\.id) == ["req-cut"])
  }

  @Test func endedHandoffTellsWhyItEnded() throws {
    let completed = handoffState(
      .completed, try handoffRequest("req-1", "delivered"), try handoffRequest("req-2", "failed", updatedAt: 9))
    #expect(completed.status == .delivered)
    #expect(completed.request?.id == "req-1")

    for (sent, status) in [("failed", BotRequestStatus.failed), ("expired", .expired), ("cancelled", .cancelled)] {
      #expect(handoffState(.failed, try handoffRequest("req-1", sent)).status == status)
    }
    let last = handoffState(
      .failed, try handoffRequest("req-1", "expired", updatedAt: 9), try handoffRequest("req-2", "failed"))
    #expect(last.status == .expired)

    // Without its request, the sentence the host closes the job with says it.
    #expect(handoffState(.failed, summary: #"Task "Weekly report" expired."#).status == .expired)
    #expect(handoffState(.failed, summary: #"Task "Weekly report" was cancelled."#).status == .cancelled)
    #expect(handoffState(.failed, summary: "Parent task was cancelled.").status == .cancelled)
    #expect(handoffState(.failed, summary: "The numbers do not add up.").status == .failed)
    #expect(handoffState(.failed).status == .failed)
  }

  @Test func jobEndingReadsOnlyTheHostsOwnSentences() {
    #expect(BotJobEnding(#"Completed "Weekly report"."#) == .completed)
    #expect(BotJobEnding(#"Task "Weekly report" failed."#) == .failed)
    #expect(BotJobEnding(#"Task "Weekly report" expired."#) == .expired)
    #expect(BotJobEnding(#"Task "Weekly report" was cancelled."#) == .cancelled)
    #expect(BotJobEnding("Parent task was cancelled.") == .cancelled)
    // A Bot's own words stay what they are.
    #expect(BotJobEnding(#"Completed "Weekly report" and "Budget"."#) == nil)
    #expect(BotJobEnding("Completed the weekly report.") == nil)
    #expect(BotJobEnding("The task failed.") == nil)
    #expect(BotJobEnding("The task was cancelled.") == nil)
    #expect(BotJobEnding(nil) == nil)
  }

  @Test func completionPushOpensTheResultOfAHandedOffJob() throws {
    // The push names the request, while the result and the receipt only name the hand-off.
    let requests = [
      try handoffRequest("req-1", "delivered"), try handoffRequest("req-2", "running", handoffId: "ho-2"),
    ]
    let receipt = ThreadEntry.botHandoff(
      BotHandoffEntry(id: "e-receipt", handoffId: "ho-1", botId: "bot-writer", botName: "Writer", botHandle: "writer"))
    let result = ThreadEntry.user(
      UserEntry(
        id: "e-result",
        content: [.text("Done")],
        from: FromSession(
          sessionId: "s-writer",
          title: nil,
          handoff: FromHandoff(
            id: "ho-1", botId: "bot-writer", name: "Writer", title: "Weekly report", status: .completed)
        )
      ))

    func opened(_ requestId: String, _ entries: [ThreadEntry]) -> String? {
      PersonalAgentHelpers.deliverableEntryId(forRequestId: requestId, requests: requests, in: entries)
    }
    #expect(opened("req-1", [receipt, result]) == "e-result")
    #expect(opened("req-2", [receipt, result]) == nil)

    // Until the result has arrived there is only the receipt to show.
    #expect(opened("req-1", [receipt]) == "e-receipt")
    #expect(PersonalAgentHelpers.resultEntryId(forRequestId: "req-1", requests: requests, in: [receipt]) == nil)
    #expect(PersonalAgentHelpers.resultEntryId(forRequestId: "req-1", requests: [], in: [receipt, result]) == nil)
  }

  @Test func reassignAsksForInstructionsOnlyWhenTheHostLostThem() throws {
    func handoff(_ more: JSONObject = [:]) throws -> BotHandoffView {
      let view: JSONObject = [
        "id": "ho-1", "toBotId": "bot-writer", "title": "Weekly report", "status": "failed", "createdAt": 1,
      ]
      return try JSONValue.object(view.merging(more) { $1 }).decode()
    }
    let kept = try handoff()
    #expect(kept.originalPromptUnavailable == nil)
    #expect(PersonalAgentHelpers.reassignNeedsPrompt(handoff: kept, request: nil) == false)

    let lost = try handoff(["originalPromptUnavailable": true])
    #expect(lost.originalPromptUnavailable == true)
    #expect(PersonalAgentHelpers.reassignNeedsPrompt(handoff: lost, request: nil) == true)
    #expect(
      PersonalAgentHelpers.reassignNeedsPrompt(handoff: lost, request: try handoffRequest("req-1", "failed")) == true)
    // The host reassigns with the request's own instructions where it still has them.
    let request = try handoffRequest("req-1", "failed", ["prompt": "Write the weekly report."])
    #expect(PersonalAgentHelpers.reassignNeedsPrompt(handoff: lost, request: request) == false)
    #expect(PersonalAgentHelpers.reassignNeedsPrompt(handoff: nil, request: nil) == false)
  }

  @Test func undoGivesTheReplacementBackToWhoHadTheJob() throws {
    let toBot: BotReassignResult = try JSONValue(
      parsing: Data(
        #"{"previousRequestId":"req-1","handoff":{"id":"ho-2","toBotId":"bot-qa","title":"T","status":"running"}}"#.utf8
      )
    ).decode()
    let backToSelf = try #require(PersonalAgentHelpers.undoReassignParams(toBot, previous: .selfWork()))
    #expect(backToSelf.json["handoffId"] == "ho-2")
    #expect(backToSelf.json["requestId"] == nil)
    #expect(backToSelf.json["target"]?["kind"] == "self")
    // Undoing must not teach the assistant the opposite rule.
    #expect(backToSelf.json["rememberRule"] == false)

    let toSelf: BotReassignResult = try JSONValue(
      parsing: Data(#"{"previousHandoffId":"ho-1","request":{"id":"req-2","botId":"bot-me","status":"running"}}"#.utf8)
    ).decode()
    let backToBot = try #require(
      PersonalAgentHelpers.undoReassignParams(toSelf, previous: .bot(botId: "bot-writer")))
    #expect(backToBot.json["requestId"] == "req-2")
    #expect(backToBot.json["target"]?["botId"] == "bot-writer")

    #expect(PersonalAgentHelpers.undoReassignParams(BotReassignResult(), previous: .selfWork()) == nil)
  }

  // MARK: - Refusals

  @Test func hostErrorCarriesWhatItsReasonNames() {
    let error = HostRequestError.from(
      hostError: [
        "code": "conflict", "message": #"Bot "Writer" reached its daily dispatch limit (5)."#,
        "data": ["reason": "daily_limit", "params": ["bot": "Writer", "limit": 5, "more": ["a"]]],
      ],
      fallbackMessage: "")
    #expect(error.reason == "daily_limit")
    #expect(error.params == ["bot": "Writer", "limit": "5"])

    let plain = HostRequestError.from(hostError: ["code": "not_found", "message": "Gone"], fallbackMessage: "")
    #expect(plain.params.isEmpty)
  }

  @Test func refusalIsReadFromItsReasonThenFromItsSentence() {
    func refusal(_ code: String, _ message: String, _ reason: String? = nil, _ params: [String: String] = [:])
      -> BotRefusal?
    {
      BotRefusal(HostRequestError(code: code, message: message, reason: reason, params: params))
    }
    let bot = ["bot": "Writer"]
    #expect(refusal("conflict", "Reworded.", "bot_paused", bot) == .botPaused("Writer"))
    #expect(refusal("conflict", "Reworded.", "bot_relocated", bot) == .botMoved("Writer"))
    #expect(refusal("forbidden", "Reworded.", "bot_private", bot) == .botPrivate("Writer"))
    #expect(refusal("forbidden", "Reworded.", "handoffs_disabled", bot) == .handoffsOff("Writer"))
    #expect(refusal("conflict", "Reworded.", "already_assigned", bot) == .alreadyAssigned(bot: "Writer"))
    #expect(refusal("conflict", "Reworded.", "already_reassigned") == .alreadyReassigned)
    #expect(refusal("conflict", "Reworded.", "same_target") == .sameTarget)

    let sentences: [(String, BotRefusal)] = [
      (#"Bot "Writer" is paused. Resume it before reassigning work to it."#, .botPaused("Writer")),
      (#"Bot "Writer" reached its daily dispatch limit (5)."#, .dailyLimit(bot: "Writer", limit: "5")),
      (#"Bot "Writer" moved to another computer."#, .botMoved("Writer")),
      (#"This job was already assigned to "Writer"."#, .alreadyAssigned(bot: "Writer")),
      ("This handoff was already reassigned.", .alreadyReassigned),
      ("This work request was already reassigned or superseded.", .alreadyReassigned),
      ("The previous work session has not stopped yet.", .previousStillStopping),
      ("Bot bot-1 not found", .botGone),
      ("Bot handoff ho-1 not found", .jobGone),
      ("Writer could not start the work: No agent.", .startFailed(bot: "Writer", detail: "No agent.")),
      ("Studio Mac is offline.", .computerOffline("Studio Mac")),
    ]
    for (sentence, expected) in sentences {
      #expect(refusal("conflict", sentence) == expected, "\(sentence)")
    }
    #expect(refusal("conflict", "Something new.") == nil)

    // The channel's own error is about the computer this device talks to, the host's `host_offline`
    // about the one a file is on.
    #expect(refusal("offline", "Studio Mac is offline.") == nil)
    #expect(refusal("host_offline", "The host is offline.") == .sourceOffline)
  }
}
