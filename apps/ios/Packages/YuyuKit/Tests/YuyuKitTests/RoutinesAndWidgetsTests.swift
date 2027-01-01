import Foundation
import Testing
import YuyuKit

@Suite struct RoutineAccessTests {
  private let desktop: JSONObject = [
    "id": "r1", "name": "Review", "prompt": "Review changes", "agentId": "codex", "options": [],
    "trigger": ["kind": "schedule", "schedule": ["kind": "every", "minutes": 30, "from": 0]],
    "botId": "b1", "botFullAccess": true, "scope": ["level": "commands", "web": false],
    "timeLimitMinutes": 60, "enabled": true, "createdAt": 0, "updatedAt": 0, "checkedThrough": 0,
    "state": "on", "unseen": ["failed": 0, "ended": 0], "sessions": 0,
  ]

  @Test func readsDesktopFullAccessAfterUnrelatedEdits() throws {
    var saved = desktop
    let rename = try RoutineChange.name("Daily review").json
    let web = try RoutineChange.scope(PermissionScope(level: .commands, web: true)).json
    #expect(rename == ["name": "Daily review"])
    #expect(web == ["scope": ["level": "commands", "web": true]])
    // routines.update merges only the changed fields into the stored routine.
    saved.merge(rename) { _, new in new }
    saved.merge(web) { _, new in new }
    #expect(saved["botFullAccess"] == .bool(true))
    let routine = try JSONValue.object(saved).decode(as: Routine.self)
    let decoded = try JSONValue(encoding: routine)
    #expect(decoded["botFullAccess"] == .bool(true))
    #expect(routine.hasBotFullAccess)
  }

  @Test func requiresBotAndHostSupport() throws {
    var fields = desktop
    fields.removeValue(forKey: "botFullAccess")
    var routine = try JSONValue.object(fields).decode(as: Routine.self)
    let features: Set<String> = ["bot-routine-full-access"]
    #expect(!routine.hasBotFullAccess)
    #expect(!routine.supportsBotFullAccess(features: []))
    #expect(routine.supportsBotFullAccess(features: features))
    routine.botFullAccess = true
    routine.scope.level = .read
    #expect(!routine.hasBotFullAccess)
    routine.scope.level = .commands
    routine.botId = nil
    #expect(!routine.hasBotFullAccess)
    #expect(!routine.supportsBotFullAccess(features: features))
  }

  @Test func distinguishesFullAccessFromCommands() throws {
    let scope = PermissionScope(level: .commands, web: true)
    for full in [true, false] {
      let patch = try RoutineChange.scope(scope, botFullAccess: full).json
      #expect(patch == ["scope": ["level": "commands", "web": true], "botFullAccess": .bool(full)])
    }
    let read = try RoutineChange.scope(.standard, botFullAccess: true).json
    #expect(read["botFullAccess"] == .bool(false))
  }

  private func makeRoutine(_ overrides: JSONObject = [:]) throws -> Routine {
    var fields = desktop
    fields.removeValue(forKey: "botFullAccess")
    fields["projectPath"] = "/work/app"
    fields["updatedAt"] = 100
    fields.merge(overrides) { _, new in new }
    return try JSONValue.object(fields).decode(as: Routine.self)
  }

  @Test func createsRoutineCopiesOffWithoutChangingOrdinaryDrafts() async throws {
    let source = try makeRoutine()
    let off = try makeRoutine(["id": "copy", "enabled": false, "state": "off"])
    let channel = CallRecorder(["routines.create": try JSONValue(encoding: off)])
    let client = HostClient(channel: channel)
    var saved: [Routine] = []
    let result = try await client.duplicateRoutine(
      source, name: "Review copy", isCurrent: { true }, apply: { saved.append($0) })

    #expect(result == .disabled)
    #expect(saved == [off])
    #expect(channel.requests.map(\.method) == ["routines.create"])
    #expect(channel.last?.params["enabled"] == .bool(false))
    #expect(channel.last?.params["scope"] == desktop["scope"])
    #expect(channel.last?.params["botFullAccess"] == nil)
    #expect(channel.last?.params["botId"] == "b1")
    #expect(channel.last?.params["permissionMode"] == nil)
    #expect(channel.last?.params["allowSubsessions"] == nil)
    #expect(channel.last?.params["readRoots"] == nil)
    #expect(try RoutineDraft().json["enabled"] == nil)

    // When the source routine has no Bot, its copy omits both botId and inheritBotAgent.
    let plain = try makeRoutine(["botId": .null, "inheritBotAgent": true])
    #expect(plain.botId == nil)
    let plainSent = try plain.duplicateDraft(name: "Plain copy").json
    #expect(plainSent["botId"] == nil)
    #expect(plainSent["inheritBotAgent"] == nil)
  }

  @Test func duplicatesBotRoutineFieldsTimeZoneLongNameAndStripsFullAccessOrWiderHolds() async throws {
    let source = try makeRoutine([
      "name": .string(String(repeating: "a", count: Routine.maxNameCharacters)),
      "botId": "bot-1",
      "inheritBotAgent": true,
      "readRoots": ["/docs", "/notes"],
      "botFullAccess": true,
      "permissionMode": "auto",
      "allowSubsessions": true,
      "reportPolicy": "on_error",
      "keptRunSessions": 25,
      "trigger": [
        "kind": "schedule",
        "schedule": ["kind": "weekly", "days": [1, 3, 5], "time": "09:30", "timeZone": "Asia/Tokyo"],
      ],
      "scope": ["level": "commands", "web": true],
    ])
    let off = try makeRoutine(["id": "copy", "enabled": false, "state": "off"])
    let channel = CallRecorder(["routines.create": try JSONValue(encoding: off)])
    let copyName = Routine.duplicatedName(from: source.name) { "\($0) copy" }
    let result = try await HostClient(channel: channel).duplicateRoutine(
      source, name: copyName, isCurrent: { true }, apply: { _ in })

    #expect(result == .disabled)
    let sent = channel.last?.params
    #expect(sent?["enabled"] == .bool(false))
    #expect(sent?["botId"] == "bot-1")
    #expect(sent?["inheritBotAgent"] == .bool(true))
    #expect(sent?["readRoots"] == ["/docs", "/notes"])
    #expect(sent?["permissionMode"] == "auto")
    #expect(sent?["allowSubsessions"] == .bool(true))
    #expect(sent?["reportPolicy"] == "on_error")
    #expect(sent?["keptRunSessions"] == 25)
    #expect(sent?["botFullAccess"] == nil)
    #expect(sent?["trigger"]?["schedule"]?["timeZone"] == "Asia/Tokyo")
    #expect(sent?["name"]?.stringValue == copyName)
    #expect(copyName.hasSuffix(" copy"))
    #expect(copyName.utf16.count == Routine.maxNameCharacters)

    // 120-char name clamps while preserving the suffix (including emoji without splitting surrogates).
    let maxName = Routine.duplicatedName(from: String(repeating: "x", count: 120)) { "\($0) copy" }
    #expect(maxName.utf16.count == Routine.maxNameCharacters)
    #expect(maxName.hasSuffix(" copy"))
    let emojiName = Routine.duplicatedName(from: String(repeating: "🚀", count: 65)) { "\($0) 副本" }
    #expect(emojiName.utf16.count <= Routine.maxNameCharacters)
    #expect(emojiName.hasSuffix(" 副本"))

    // Standalone full-access permissionMode is never carried onto a copy.
    let standaloneFull = try makeRoutine([
      "botId": .null, "permissionMode": "full-access", "scope": ["level": "commands", "web": true],
    ])
    let standaloneSent = try standaloneFull.duplicateDraft(name: "Copy").json
    #expect(standaloneSent["botId"] == nil)
    #expect(standaloneSent["permissionMode"] == nil)
    #expect(standaloneSent["botFullAccess"] == nil)

    // Unknown/future presets fail closed to "ask" instead of falling back to a wider scope.
    let unknownPreset = try makeRoutine([
      "botId": .null, "permissionMode": "future-preset", "scope": ["level": "commands", "web": true],
    ])
    #expect(try unknownPreset.duplicateDraft(name: "Copy").json["permissionMode"] == "ask")

    // Held routines are strictly narrowed and never carry allowSubsessions, full access, or outside web.
    let heldOutside = try makeRoutine([
      "botId": "bot-1", "botFullAccess": true, "permissionMode": "auto", "allowSubsessions": true,
      "scope": ["level": "commands", "web": true],
      "hold": ["outside": true, "level": "read"],
    ])
    let heldSent = try heldOutside.duplicateDraft(name: "Held copy").json
    #expect(heldSent["scope"] == ["level": "read", "web": false])
    #expect(heldSent["permissionMode"] == "ask")
    #expect(heldSent["allowSubsessions"] == nil)
    #expect(heldSent["botFullAccess"] == nil)

    let heldWrite = try makeRoutine([
      "permissionMode": "auto", "allowSubsessions": true,
      "scope": ["level": "commands", "web": true],
      "hold": ["outside": false, "level": "write"],
    ])
    let writeSent = try heldWrite.duplicateDraft(name: "Write copy").json
    #expect(writeSent["scope"] == ["level": "edit", "web": true])
    #expect(writeSent["permissionMode"] == "accept-edits")
    #expect(writeSent["allowSubsessions"] == nil)

    // Unknown/future hold shape fails closed instead of throwing during decode or widening the copy.
    let heldUnread = try makeRoutine([
      "readRoots": ["/docs"], "permissionMode": "auto", "allowSubsessions": true,
      "scope": ["level": "commands", "web": true],
      "hold": ["outside": false, "level": "future-tier"],
    ])
    let unreadSent = try heldUnread.duplicateDraft(name: "Unread copy").json
    #expect(unreadSent["scope"] == ["level": "read", "web": false])
    #expect(unreadSent["permissionMode"] == "ask")
    #expect(unreadSent["allowSubsessions"] == nil)
    #expect(unreadSent["readRoots"] == nil)
  }

  @Test func disablesOnlyTheCopyOnOlderHosts() async throws {
    let source = try makeRoutine()
    let copy = try makeRoutine(["id": "copy"])
    let off = try makeRoutine(["id": "copy", "enabled": false, "state": "off"])
    let channel = CallRecorder([
      "routines.create": try JSONValue(encoding: copy), "routines.update": try JSONValue(encoding: off),
    ])
    var saved: [Routine] = []
    let result = try await HostClient(channel: channel).duplicateRoutine(
      source, name: "Review copy", isCurrent: { true }, apply: { saved.append($0) })

    #expect(result == .disabled)
    #expect(saved == [copy, off])
    #expect(channel.requests.map(\.method) == ["routines.create", "routines.update"])
    #expect(channel.last?.params == ["routineId": "copy", "changes": ["enabled": false]])
  }

  @Test func warnsWhenTheCopyMayStillBeOn() async throws {
    let source = try makeRoutine()
    let copy = try makeRoutine(["id": "copy"])
    for scenario in ["offline", "timeout", "still on", "original"] {
      let created = scenario == "original" ? source : copy
      let channel = CallRecorder(
        ["routines.create": try JSONValue(encoding: created), "routines.update": try JSONValue(encoding: copy)],
        errors: scenario == "timeout" ? ["routines.update": HostRequestError(code: "timeout", message: "Timeout")] : [:]
      )
      var saved: [Routine] = []
      let result = try await HostClient(channel: channel).duplicateRoutine(
        source, name: "Review copy", isCurrent: { scenario != "offline" }, apply: { saved.append($0) })
      #expect(result == .mayBeEnabled)
      let needsUpdate = scenario == "timeout" || scenario == "still on"
      #expect(
        channel.requests.map(\.method) == (needsUpdate ? ["routines.create", "routines.update"] : ["routines.create"]))
      #expect(saved.last == (needsUpdate ? copy : nil))
    }
  }

  @Test func grantsFullAccessOnlyAfterReloadMatchesConfirmedRoutine() async throws {
    let confirmed = try makeRoutine(["scope": ["level": "commands", "web": true]])
    let features: Set<String> = [Routine.botFullAccessFeature]
    var events: [String] = []
    var applied: RoutineList?
    var sentChanges: [RoutineChange]?

    let result = await BotRoutineFullAccessGrant.execute(
      confirmed: confirmed,
      verify: {
        events.append("verify")
        return true
      },
      isConnected: { true },
      features: { features },
      reload: {
        events.append("reload")
        return RoutineList(routines: [confirmed], problem: nil)
      },
      applySnapshot: { list in
        events.append("apply")
        applied = list
      },
      update: { id, changes in
        events.append("update:\(id)")
        sentChanges = changes
        var granted = confirmed
        granted.botFullAccess = true
        return granted
      }
    )

    guard case .granted(let updated) = result else {
      Issue.record("Expected granted result, got \(result)")
      return
    }
    #expect(events == ["verify", "reload", "apply", "update:r1"])
    #expect(applied?.routines == [confirmed])
    #expect(sentChanges == [.scope(PermissionScope(level: .commands, web: true), botFullAccess: true)])
    #expect(updated.hasBotFullAccess)
  }

  @Test func abortsFullAccessGrantWhenRoutineChangedBeforeUpdate() async throws {
    let confirmed = try makeRoutine()
    let features: Set<String> = [Routine.botFullAccessFeature]
    let mutations: [(String, JSONObject)] = [
      ("prompt", ["prompt": "Run rm -rf /tmp/other"]),
      ("projectPath", ["projectPath": "/work/other"]),
      ("projectRemoved", ["projectPath": .null]),
      ("botId", ["botId": "b2"]),
      ("botRemoved", ["botId": .null]),
      ("level", ["scope": ["level": "read", "web": false]]),
      ("agentId", ["agentId": "claude-code"]),
      ("updatedAt", ["updatedAt": 200]),
    ]

    for (label, patch) in mutations {
      let modified = try makeRoutine(patch)
      var applied: RoutineList?
      var updateCalls = 0

      let result = await BotRoutineFullAccessGrant.execute(
        confirmed: confirmed,
        verify: { true },
        isConnected: { true },
        features: { features },
        reload: { RoutineList(routines: [modified], problem: nil) },
        applySnapshot: { applied = $0 },
        update: { _, _ in
          updateCalls += 1
          return modified
        }
      )

      #expect(updateCalls == 0, "Expected no update when \(label) changed")
      #expect(applied?.routines == [modified], "Expected refreshed routine snapshot on \(label) mismatch")
      guard case .modified(let refreshed) = result else {
        Issue.record("Expected modified result for \(label), got \(result)")
        continue
      }
      #expect(refreshed.routines == [modified])
    }

    // Deleted routine on host also aborts without calling update.
    var deletedUpdateCalls = 0
    let deletedResult = await BotRoutineFullAccessGrant.execute(
      confirmed: confirmed,
      verify: { true },
      isConnected: { true },
      features: { features },
      reload: { RoutineList(routines: [], problem: nil) },
      applySnapshot: { _ in },
      update: { _, _ in
        deletedUpdateCalls += 1
        return confirmed
      }
    )
    #expect(deletedUpdateCalls == 0)
    #expect(deletedResult == .modified(refreshed: RoutineList(routines: [], problem: nil)))
  }

  @Test func abortsFullAccessGrantOnCancelOfflineOrReloadFailure() async throws {
    let confirmed = try makeRoutine()
    let features: Set<String> = [Routine.botFullAccessFeature]

    var reloadCalls = 0
    var updateCalls = 0
    let cancelled = await BotRoutineFullAccessGrant.execute(
      confirmed: confirmed,
      verify: { false },
      isConnected: { true },
      features: { features },
      reload: {
        reloadCalls += 1
        return RoutineList(routines: [confirmed], problem: nil)
      },
      applySnapshot: { _ in },
      update: { _, _ in
        updateCalls += 1
        return confirmed
      }
    )
    #expect(cancelled == .cancelled)
    #expect(reloadCalls == 0)
    #expect(updateCalls == 0)

    let failedReload = await BotRoutineFullAccessGrant.execute(
      confirmed: confirmed,
      verify: { true },
      isConnected: { true },
      features: { features },
      reload: { throw HostRequestError(code: "dropped", message: "Connection closed") },
      applySnapshot: { _ in },
      update: { _, _ in
        updateCalls += 1
        return confirmed
      },
      errorMessage: { _ in "Connection closed" }
    )
    #expect(failedReload == .reloadFailed("Connection closed"))
    #expect(updateCalls == 0)

    var connected = true
    let droppedDuringReload = await BotRoutineFullAccessGrant.execute(
      confirmed: confirmed,
      verify: { true },
      isConnected: { connected },
      features: { features },
      reload: {
        connected = false
        return RoutineList(routines: [confirmed], problem: nil)
      },
      applySnapshot: { _ in },
      update: { _, _ in
        updateCalls += 1
        return confirmed
      }
    )
    #expect(droppedDuringReload == .hostUnavailable)
    #expect(updateCalls == 0)
  }

  @Test func displaysRealFullAccessStateWhileHostIsOffline() throws {
    let fullRoutine = try makeRoutine(["botFullAccess": true, "scope": ["level": "commands", "web": false]])
    let commandsRoutine = try makeRoutine(["botFullAccess": false, "scope": ["level": "commands", "web": false]])
    let nonBotRoutine = try makeRoutine(["botId": .null, "scope": ["level": "commands", "web": false]])
    let supported: Set<String> = [Routine.botFullAccessFeature]

    // Offline with empty features must keep showing Full access rather than downgrading to Run commands.
    #expect(fullRoutine.displayedBotFullAccess(connected: false, features: []) == true)
    #expect(fullRoutine.displayedBotFullAccess(connected: true, features: supported) == true)

    // Non-Full-access Bot routines stay non-offerable while offline and offerable when online + supported.
    #expect(commandsRoutine.displayedBotFullAccess(connected: false, features: []) == nil)
    #expect(commandsRoutine.displayedBotFullAccess(connected: true, features: []) == nil)
    #expect(commandsRoutine.displayedBotFullAccess(connected: true, features: supported) == false)

    // Non-Bot routines never show Full access.
    #expect(nonBotRoutine.displayedBotFullAccess(connected: true, features: supported) == nil)
  }

  @Test func readsWhereRoutinesPauseAndNothingFromOlderHosts() throws {
    let skip: JSONObject = [
      "id": "run1", "routineId": "r1", "trigger": "schedule", "status": "skipped", "reason": "plan_limit",
    ]
    let routine = try makeRoutine([
      "pausePercent": 80, "lastRun": .object(skip.merging(["pausePercent": 70]) { _, new in new }),
    ])
    #expect(routine.pausePercent == 80)
    #expect(routine.lastRun?.pausePercent == 70)
    let general: JSONValue = ["sessionTitles": true, "routinePausePercent": 80]
    #expect(try general.decode(as: HostSettings.General.self).routinePausePercent == 80)

    let older = try makeRoutine(["lastRun": .object(skip)])
    #expect(older.pausePercent == nil)
    #expect(older.lastRun?.pausePercent == nil)
    let olderGeneral: JSONValue = ["sessionTitles": true]
    #expect(try olderGeneral.decode(as: HostSettings.General.self).routinePausePercent == nil)
  }

  @Test func createRoutineIncludesRequestIdOnlyWhenProvided() async throws {
    let created = try makeRoutine(["id": "r-new"])
    let createdJSON = try JSONValue(encoding: created)
    var draft = RoutineDraft()
    draft.name = "Daily check"
    draft.prompt = "Check open issues"
    draft.agentId = "codex"
    draft.projectPath = "/work/app"
    let expected = try draft.json

    let withoutId = CallRecorder(["routines.create": createdJSON])
    _ = try await HostClient(channel: withoutId).createRoutine(draft)
    #expect(withoutId.requests.map(\.method) == ["routines.create"])
    #expect(withoutId.last?.params == expected)
    #expect(withoutId.last?.params["requestId"] == nil)

    let withId = CallRecorder(["routines.create": createdJSON])
    _ = try await HostClient(channel: withId).createRoutine(draft, requestId: "req-1")
    #expect(withId.requests.map(\.method) == ["routines.create"])
    #expect(withId.last?.params["requestId"] == .string("req-1"))
    if case .object(var stripped) = withId.last?.params {
      stripped.removeValue(forKey: "requestId")
      #expect(JSONValue.object(stripped) == expected)
    } else {
      Issue.record("Expected object params")
    }
  }

  @Test @MainActor func createRoutineThroughSendOnceReusesRequestIdOnlyAfterLostAnswer() async throws {
    let created = try makeRoutine(["id": "r-created"])
    let createdJSON = try JSONValue(encoding: created)
    var draft = RoutineDraft()
    draft.name = "Daily check"
    draft.prompt = "Check open issues"
    draft.agentId = "codex"
    draft.projectPath = "/work/app"

    let sendOnce = SendOnce(wait: { _ in })
    func send(
      _ current: RoutineDraft, on hostId: String, through channel: CallRecorder
    ) async throws -> Routine {
      let client = HostClient(channel: channel)
      return try await sendOnce(
        from: "new-routine", on: hostId, to: "routines.create", sent: try current.json, client: client,
        untilAnswered: true,
        send: { try await client.createRoutine(current, requestId: $0) })
    }

    // Timeout keeps the requestId for an identical retry on the same host without calling sessions.checkSend.
    let timedOut = CallRecorder(
      errors: ["routines.create": HostRequestError(code: "timeout", message: "Timed out")])
    await #expect(throws: HostRequestError.self) {
      _ = try await send(draft, on: "host-a", through: timedOut)
    }
    let firstId = try #require(timedOut.last?.params["requestId"]?.stringValue)
    #expect(!firstId.isEmpty && firstId.count <= 256)
    await Task.yield()
    #expect(timedOut.requests.map(\.method) == ["routines.create"])

    let retried = CallRecorder(["routines.create": createdJSON])
    _ = try await send(draft, on: "host-a", through: retried)
    let retryId = try #require(retried.last?.params["requestId"]?.stringValue)
    #expect(retryId == firstId)
    #expect(retried.requests.map(\.method) == ["routines.create"])

    // Creating the same routine again after it succeeded uses a fresh requestId.
    let afterSuccess = CallRecorder(["routines.create": createdJSON])
    _ = try await send(draft, on: "host-a", through: afterSuccess)
    let afterSuccessId = try #require(afterSuccess.last?.params["requestId"]?.stringValue)
    #expect(afterSuccessId != firstId)

    // Changing one character after a timeout uses a fresh requestId.
    let timedOut2 = CallRecorder(
      errors: ["routines.create": HostRequestError(code: "timeout", message: "Timed out")])
    await #expect(throws: HostRequestError.self) {
      _ = try await send(draft, on: "host-a", through: timedOut2)
    }
    let secondTimeoutId = try #require(timedOut2.last?.params["requestId"]?.stringValue)

    var edited = draft
    edited.prompt = "Check open issues!"
    let editedChannel = CallRecorder(["routines.create": createdJSON])
    _ = try await send(edited, on: "host-a", through: editedChannel)
    let editedId = try #require(editedChannel.last?.params["requestId"]?.stringValue)
    #expect(editedId != secondTimeoutId)

    // Switching computer with the same timed-out draft uses a fresh requestId.
    let otherHost = CallRecorder(["routines.create": createdJSON])
    _ = try await send(draft, on: "host-b", through: otherHost)
    let otherHostId = try #require(otherHost.last?.params["requestId"]?.stringValue)
    #expect(otherHostId != secondTimeoutId)

    // Explicit refusal clears the requestId so the next attempt uses a fresh one.
    var refusedDraft = draft
    refusedDraft.name = "Refused draft"
    let refused = CallRecorder(
      errors: ["routines.create": HostRequestError(code: "invalid_params", message: "Bad params")])
    await #expect(throws: HostRequestError.self) {
      _ = try await send(refusedDraft, on: "host-a", through: refused)
    }
    let refusedId = try #require(refused.last?.params["requestId"]?.stringValue)
    let afterRefusal = CallRecorder(["routines.create": createdJSON])
    _ = try await send(refusedDraft, on: "host-a", through: afterRefusal)
    let afterRefusalId = try #require(afterRefusal.last?.params["requestId"]?.stringValue)
    #expect(afterRefusalId != refusedId)
  }

  @Test @MainActor func duplicateRoutineThroughSendOnceReusesRequestIdOnlyAfterLostAnswer() async throws {
    let routineA = try makeRoutine(["id": "r-a", "name": "Review"])
    let routineB = try makeRoutine(["id": "r-b", "name": "Review"])
    let copyA = try makeRoutine(["id": "r-a-copy", "name": "Review copy", "enabled": false, "state": "off"])
    let copyB = try makeRoutine(["id": "r-b-copy", "name": "Review copy", "enabled": false, "state": "off"])
    let copyAJSON = try JSONValue(encoding: copyA)
    let copyBJSON = try JSONValue(encoding: copyB)

    let sendOnce = SendOnce(wait: { _ in })
    func duplicate(_ source: Routine, through channel: CallRecorder) async throws -> HostClient.RoutineCopyStatus {
      let client = HostClient(channel: channel)
      return try await client.duplicateRoutine(
        source, name: "\(source.name) copy",
        create: { draft in
          try await sendOnce(
            from: "copy-routine/\(source.id)", on: "host-a", to: "routines.create", sent: try draft.json,
            client: client, untilAnswered: true,
            send: { try await client.createRoutine(draft, requestId: $0) })
        },
        isCurrent: { true }, apply: { _ in })
    }

    // 1) First duplicate of A times out; requestId is kept without calling sessions.checkSend.
    let timedOutA = CallRecorder(
      errors: ["routines.create": HostRequestError(code: "timeout", message: "Timed out")])
    await #expect(throws: HostRequestError.self) {
      _ = try await duplicate(routineA, through: timedOutA)
    }
    let firstAId = try #require(timedOutA.last?.params["requestId"]?.stringValue)
    await Task.yield()
    #expect(timedOutA.requests.map(\.method) == ["routines.create"])

    // 2) Duplicating B (with identical fields) uses its own requestId and does not disturb A.
    let createdB = CallRecorder(["routines.create": copyBJSON])
    let statusB = try await duplicate(routineB, through: createdB)
    let bId = try #require(createdB.last?.params["requestId"]?.stringValue)
    #expect(statusB == .disabled && bId != firstAId)

    // 3) Retrying A after the lost answer reuses A's original requestId.
    let retriedA = CallRecorder(["routines.create": copyAJSON])
    let statusA = try await duplicate(routineA, through: retriedA)
    let retryAId = try #require(retriedA.last?.params["requestId"]?.stringValue)
    #expect(statusA == .disabled && retryAId == firstAId)

    // 4) Duplicating A again after receiving an answer gets a fresh requestId.
    let secondA = CallRecorder(["routines.create": copyAJSON])
    let statusA2 = try await duplicate(routineA, through: secondA)
    let secondAId = try #require(secondA.last?.params["requestId"]?.stringValue)
    #expect(statusA2 == .disabled && secondAId != firstAId && secondAId != bId)
  }
}

@Suite struct RoutineAgentSelectionTests {
  private func makeAgent(
    id: String,
    name: String,
    harnessName: String? = nil,
    state: String = "ready",
    registered: Bool? = true,
    disabled: Bool? = false,
    hidden: Bool? = false,
    email: String? = nil
  ) throws -> AgentStatus {
    var obj: JSONObject = [
      "id": .string(id),
      "name": .string(name),
      "state": .string(state),
      "limits": [],
    ]
    if let harnessName { obj["harnessName"] = .string(harnessName) }
    if let registered { obj["registered"] = .bool(registered) }
    if let disabled { obj["disabled"] = .bool(disabled) }
    if let hidden { obj["hidden"] = .bool(hidden) }
    if let email { obj["account"] = ["kind": "oauth", "label": "OAuth", "email": .string(email)] }
    return try JSONValue.object(obj).decode(as: AgentStatus.self)
  }

  @Test func includesAllSupportedHarnessesWithoutLegacyWhitelist() throws {
    let agents = try [
      makeAgent(id: "claude-code", name: "Claude Code", harnessName: "Claude Code"),
      makeAgent(id: "codex", name: "Codex", harnessName: "Codex"),
      makeAgent(
        id: "antigravity~ultra", name: "Ultra 20", harnessName: "Antigravity", email: "ultra@example.com"),
      makeAgent(
        id: "antigravity~pro", name: "AI Pro", harnessName: "Antigravity", email: "pro@example.com"),
      makeAgent(id: "pi", name: "Pi", harnessName: "Pi"),
      makeAgent(id: "opencode", name: "OpenCode", harnessName: "OpenCode"),
      makeAgent(id: "grok", name: "Grok", harnessName: "Grok"),
      makeAgent(id: "deepseek", name: "DeepSeek", harnessName: "DeepSeek", disabled: true),
      makeAgent(id: "zcode", name: "ZCode", harnessName: "ZCode", hidden: true),
      makeAgent(id: "missing-cli", name: "Missing", state: "not-installed"),
    ]

    let selectable = Routine.selectableAgents(from: agents, selectedAgentId: "antigravity~ultra")
    #expect(
      selectable.map(\.id) == [
        "claude-code", "codex", "antigravity~ultra", "antigravity~pro", "pi", "opencode", "grok",
      ])
    #expect(selectable.first(where: { $0.id == "antigravity~ultra" })?.harnessName == "Antigravity")
    #expect(selectable.first(where: { $0.id == "antigravity~ultra" })?.email == "ultra@example.com")
  }

  @Test func preservesSelectedAgentFallbackWhenHiddenOrRemoved() throws {
    let agents = try [
      makeAgent(id: "claude-code", name: "Claude Code", harnessName: "Claude Code"),
      makeAgent(
        id: "antigravity~hidden", name: "Hidden AGY", harnessName: "Antigravity", hidden: true,
        email: "hidden@example.com"),
    ]

    let withHiddenSelected = Routine.selectableAgents(from: agents, selectedAgentId: "antigravity~hidden")
    #expect(withHiddenSelected.map(\.id) == ["claude-code", "antigravity~hidden"])
    #expect(withHiddenSelected.last?.name == "Hidden AGY")
    #expect(withHiddenSelected.last?.harnessName == "Antigravity")
    #expect(withHiddenSelected.last?.email == "hidden@example.com")

    let withRemovedSelected = Routine.selectableAgents(from: agents, selectedAgentId: "antigravity~removed")
    #expect(withRemovedSelected.map(\.id) == ["claude-code", "antigravity~removed"])
    #expect(withRemovedSelected.last?.name == "antigravity~removed")
  }

  @Test func selectsDefaultAgentAcrossAnyHarness() throws {
    let agyOnly = try [
      makeAgent(id: "claude-code", name: "Claude Code", disabled: true),
      makeAgent(id: "antigravity~ultra", name: "Ultra 20", harnessName: "Antigravity"),
      makeAgent(id: "pi", name: "Pi", harnessName: "Pi"),
    ]
    #expect(Routine.defaultAgent(in: agyOnly) == "antigravity~ultra")

    let listedFallback = try [
      makeAgent(id: "pi", name: "Pi", state: "not-installed", registered: true, disabled: false)
    ]
    #expect(Routine.defaultAgent(in: listedFallback) == "pi")

    #expect(Routine.defaultAgent(in: []) == "claude-code")
  }
}

@Suite struct SessionsSnapshotBotTests {
  private func makeSummary(
    id: String,
    origin: String,
    status: String = "ready",
    attention: String = "none",
    permissionCount: Int = 0,
    updatedAt: Double = 2_000,
    archivedAt: Double? = nil,
    prepared: Bool = false
  ) throws -> SessionSummary {
    var obj: JSONObject = [
      "id": .string(id),
      "agentId": "claude-code",
      "projectPath": "/repo",
      "scratch": false,
      "title": "Task",
      "status": .string(status),
      "attention": .string(attention),
      "permissionCount": .int(permissionCount),
      "createdAt": 1_000,
      "updatedAt": .double(updatedAt),
      "parentId": nil,
      "origin": .string(origin),
      "description": nil,
      "missing": false,
      "branch": nil,
      "pr": nil,
      "model": nil,
      "pinnedAt": nil,
      "archivedAt": archivedAt.map(JSONValue.double) ?? .null,
    ]
    if prepared {
      obj["prepared"] = ["config": [], "openedAt": 1_000]
    }
    return try JSONValue.object(obj).decode(as: SessionSummary.self)
  }

  @Test func computerActivityIncludesBotWorkOnItsOwnHost() throws {
    var child = try makeSummary(id: "child", origin: "user", status: "running")
    child.parentId = "parent"
    var archivedChild = try makeSummary(id: "hidden", origin: "bot_work", status: "running")
    archivedChild.parentId = "archived"
    let sessions = try [
      makeSummary(id: "parent", origin: "user", status: "running", permissionCount: 1),
      child,
      makeSummary(id: "main", origin: "bot_main", status: "starting"),
      makeSummary(id: "waiting", origin: "bot_main", status: "running", permissionCount: 1),
      makeSummary(id: "work", origin: "bot_work", status: "awaiting_permission", permissionCount: 1),
      makeSummary(id: "done", origin: "bot_work", status: "ready"),
      makeSummary(id: "archived", origin: "user", archivedAt: 1_900),
      archivedChild,
      makeSummary(id: "chat", origin: "bot_main", status: "running"),
      makeSummary(id: "prepared", origin: "bot_work", status: "running", prepared: true),
    ]
    let summaries = Dictionary(uniqueKeysWithValues: sessions.map { ($0.id, $0) })
    let tree = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: [])
    let activity = SessionsSnapshot.ComputerActivity(
      nodes: tree.nodes, summaries: summaries, startOfDayMs: 1_500, isArchivedChat: { $0.id == "chat" })
    #expect(activity.running == 3)
    #expect(activity.runningBots.map(\.id).sorted() == ["main", "work"])
    #expect(activity.finishedBotsToday == 1)
    let countsOnly = SessionsSnapshot.ComputerActivity(
      nodes: tree.nodes, summaries: summaries, startOfDayMs: .infinity, isArchivedChat: { $0.id == "chat" })
    #expect(countsOnly.running == activity.running)
    #expect(countsOnly.finishedBotsToday == 0)
  }

  @Test func computerTotalsSurviveTheWidgetRowLimit() throws {
    func running(users: Int, jobs: Int) throws -> Int {
      let sessions = try (0..<(users + jobs)).map { index in
        try makeSummary(id: "\(index)", origin: index < users ? "user" : "bot_work", status: "running")
      }
      let summaries = Dictionary(uniqueKeysWithValues: sessions.map { ($0.id, $0) })
      let tree = HomeTreeBuilder.build(summaries: summaries, tasks: [:], projects: [])
      return SessionsSnapshot.ComputerActivity(
        nodes: tree.nodes, summaries: summaries, startOfDayMs: 1_500, isArchivedChat: { _ in false }
      ).running
    }
    let totals = try ["a": running(users: 1, jobs: 16), "b": running(users: 3, jobs: 10)]
    let rows = (0..<30).map { index in
      SessionsSnapshot.Row(
        hostId: index < 17 ? "a" : "b", itemId: "\(index)", title: "Work", waits: false, since: Double(index))
    }
    let snapshot = SessionsSnapshot(runningByHost: totals, rows: rows, hostNames: ["a": "A", "b": "B"])
    let decoded = try JSONDecoder().decode(SessionsSnapshot.self, from: JSONEncoder().encode(snapshot))
    #expect(decoded.liveActivityRunningCount(for: "a") == 30)
    #expect(decoded.liveActivityRunningCount(for: "b") == 30)
    #expect(decoded.rows.count == SessionsSnapshot.shown)
    #expect(decoded.filtered(hostId: "a").rows.isEmpty)
    #expect(decoded.filtered(hostId: "a").running == 17)
    #expect(decoded.filtered(hostId: "b").running == 13)
    #expect(decoded.filtered(hostId: nil).running == 30)
    #expect(decoded.filtered(hostId: "other").running == 0)
  }

  @Test func classifiesBotMainAndIsolatesReadOnlyBotWorkApprovals() throws {
    let startOfDay: Double = 1_500

    let waitingBotMain = try makeSummary(
      id: "bm-wait", origin: "bot_main", status: "ready", attention: "permission", permissionCount: 2)
    #expect(SessionsSnapshot.classifyBotSession(waitingBotMain, startOfDayMs: startOfDay) == .waiting(requests: 2))

    let waitingBotMainAttentionOnly = try makeSummary(
      id: "bm-att", origin: "bot_main", status: "awaiting_permission", attention: "permission", permissionCount: 0)
    #expect(
      SessionsSnapshot.classifyBotSession(waitingBotMainAttentionOnly, startOfDayMs: startOfDay)
        == .waiting(requests: 1))

    let runningBotMain = try makeSummary(id: "bm-run", origin: "bot_main", status: "running")
    #expect(SessionsSnapshot.classifyBotSession(runningBotMain, startOfDayMs: startOfDay) == .running)

    let finishedBotMain = try makeSummary(id: "bm-done", origin: "bot_main", status: "ready", updatedAt: 1_800)
    #expect(SessionsSnapshot.classifyBotSession(finishedBotMain, startOfDayMs: startOfDay) == .finishedToday)

    let oldBotMain = try makeSummary(id: "bm-old", origin: "bot_main", status: "ready", updatedAt: 1_000)
    #expect(SessionsSnapshot.classifyBotSession(oldBotMain, startOfDayMs: startOfDay) == .idle)

    // Read-only bot_work permissions never count as waiting approvals; active work stays running.
    let awaitingBotWork = try makeSummary(
      id: "bw-wait", origin: "bot_work", status: "awaiting_permission", attention: "permission", permissionCount: 1)
    #expect(SessionsSnapshot.classifyBotSession(awaitingBotWork, startOfDayMs: startOfDay) == .running)

    let runningBotWork = try makeSummary(id: "bw-run", origin: "bot_work", status: "running")
    #expect(SessionsSnapshot.classifyBotSession(runningBotWork, startOfDayMs: startOfDay) == .running)

    let finishedBotWork = try makeSummary(id: "bw-done", origin: "bot_work", status: "ready", updatedAt: 1_900)
    #expect(SessionsSnapshot.classifyBotSession(finishedBotWork, startOfDayMs: startOfDay) == .finishedToday)

    // Archived, prepared, and non-Bot sessions are excluded.
    let archivedBot = try makeSummary(id: "bm-arch", origin: "bot_main", status: "running", archivedAt: 1_999)
    #expect(SessionsSnapshot.classifyBotSession(archivedBot, startOfDayMs: startOfDay) == nil)

    let preparedBot = try makeSummary(id: "bm-prep", origin: "bot_main", status: "running", prepared: true)
    #expect(SessionsSnapshot.classifyBotSession(preparedBot, startOfDayMs: startOfDay) == nil)

    let userSession = try makeSummary(id: "u-1", origin: "user", status: "running")
    #expect(SessionsSnapshot.classifyBotSession(userSession, startOfDayMs: startOfDay) == nil)
  }

  @Test func formatsBotRowTitlesWithoutDuplication() {
    #expect(SessionsSnapshot.botRowTitle(botName: "Dev Manager", sessionTitle: "Fix CI") == "Dev Manager · Fix CI")
    #expect(SessionsSnapshot.botRowTitle(botName: "Dev Manager", sessionTitle: nil) == "Dev Manager")
    #expect(SessionsSnapshot.botRowTitle(botName: "Dev Manager", sessionTitle: "   ") == "Dev Manager")
    #expect(SessionsSnapshot.botRowTitle(botName: "Dev Manager", sessionTitle: "Dev Manager") == "Dev Manager")
    #expect(
      SessionsSnapshot.botRowTitle(botName: "Dev Manager", sessionTitle: "Dev Manager · Release")
        == "Dev Manager · Release")
    #expect(SessionsSnapshot.botRowTitle(botName: nil, sessionTitle: "Fix CI") == "Fix CI")
    #expect(SessionsSnapshot.botRowTitle(botName: nil, sessionTitle: nil) == "")
  }

  @Test func encodesAndDecodesBotRowFieldsWithBackwardCompatibility() throws {
    let botRow = SessionsSnapshot.Row(
      hostId: "h1", itemId: "s-bot", title: "Dev Manager · PR review", agentId: "claude-code",
      waits: true, line: "Run git status", since: 1_000, hostName: "Mac Studio", platform: "macOS",
      isBot: true, botName: "Dev Manager")
    let encoded = try JSONEncoder().encode(SessionsSnapshot(needs: 1, running: 0, rows: [botRow]))
    let decoded = try JSONDecoder().decode(SessionsSnapshot.self, from: encoded)
    #expect(decoded.rows.count == 1)
    #expect(decoded.rows[0].isBot == true)
    #expect(decoded.rows[0].botName == "Dev Manager")

    // Legacy snapshot JSON without `isBot` / `botName` decodes cleanly with nil values.
    let legacyJSON = """
      {
        "needs": 0,
        "running": 1,
        "rows": [
          {
            "hostId": "h1",
            "itemId": "s-legacy",
            "isTask": false,
            "title": "Legacy session",
            "waits": false,
            "since": 500
          }
        ]
      }
      """
    let legacy = try JSONDecoder().decode(SessionsSnapshot.self, from: Data(legacyJSON.utf8))
    #expect(legacy.rows.count == 1)
    #expect(legacy.rows[0].itemId == "s-legacy")
    #expect(legacy.filtered(hostId: "h1").running == 1)
    #expect(legacy.rows[0].isBot == nil)
    #expect(legacy.rows[0].botName == nil)
  }
}

@Suite struct ExternalNavigationBotDeepLinkTests {
  @Test func routesBotMainWithChatIdDirectlyToBotChatUnderBotPage() {
    let context = ExternalSessionContext(
      hostId: "h1",
      sessionId: "s-main-2",
      origin: .botMain,
      botId: "bot-1",
      botHomeHostId: "h1",
      botChatId: "chat-2",
      botKnown: true)

    let action = ExternalNavigationPlanner.planSession(
      currentTab: .computers,
      currentStacks: [.computers: []],
      hostId: "h1",
      sessionId: "s-main-2",
      context: context)

    #expect(
      action
        == .replace(
          tab: .home,
          stack: [
            .bot(hostId: "h1", botId: "bot-1"),
            .botChat(hostId: "h1", botId: "bot-1", chatId: "chat-2"),
          ],
          needsBackfill: false))
  }

  @Test func preservesExistingBotPageAndKeepsCurrentWhenAlreadyOnTargetBotChat() {
    let context = ExternalSessionContext(
      hostId: "h1",
      sessionId: "s-main-2",
      origin: .botMain,
      botId: "bot-1",
      botHomeHostId: "h1",
      botChatId: "chat-2",
      botKnown: true)

    // Viewing BotPage pushes BotChat on top of the preserved BotPage.
    let fromBotPage = ExternalNavigationPlanner.planSession(
      currentTab: .home,
      currentStacks: [.home: [.bot(hostId: "h1", botId: "bot-1")]],
      hostId: "h1",
      sessionId: "s-main-2",
      context: context)
    #expect(
      fromBotPage
        == .replace(
          tab: .home,
          stack: [
            .bot(hostId: "h1", botId: "bot-1"),
            .botChat(hostId: "h1", botId: "bot-1", chatId: "chat-2"),
          ],
          needsBackfill: false))

    // Already viewing the target BotChat keeps the existing stack unchanged.
    let fromSameChat = ExternalNavigationPlanner.planSession(
      currentTab: .home,
      currentStacks: [
        .home: [
          .bot(hostId: "h1", botId: "bot-1"),
          .botChat(hostId: "h1", botId: "bot-1", chatId: "chat-2"),
        ]
      ],
      hostId: "h1",
      sessionId: "s-main-2",
      context: context)
    #expect(fromSameChat == .keepCurrent)
  }

  @Test func routineSummaryWaitsForDetailsBeforeBackfillingTheRun() {
    var context = ExternalSessionContext(hostId: "h1", sessionId: "old-run", origin: .routine)
    let run = ExternalNavRoute.routineRun(hostId: "h1", sessionId: "old-run")
    let initial = ExternalNavigationPlanner.planSession(
      currentTab: .home, currentStacks: [:], hostId: "h1", sessionId: "old-run", context: context,
      hintRoutine: true)
    #expect(initial == .replace(tab: .library, stack: [.routines(hostId: nil), run], needsBackfill: true))

    // Library keeps the list on the stack. An older run can open as an ordinary session.
    let session = ExternalNavRoute.session(hostId: "h1", sessionId: "old-run")
    let list = ExternalNavRoute.routines(hostId: nil)
    for stack in [[session], [list, session], [list, run]] {
      #expect(ExternalNavigationPlanner.backfillSession(tab: .library, currentStack: stack, context: context) == nil)
    }

    context.routineId = "nightly"
    for stack in [[session], [list, session], [list, run]] {
      let backfilled = ExternalNavigationPlanner.backfillSession(tab: .library, currentStack: stack, context: context)
      let parents = [list, ExternalNavRoute.routine(hostId: "h1", routineId: "nightly")]
      #expect(backfilled == parents + Array(stack.suffix(1)))
    }
    let other = ExternalNavRoute.session(hostId: "h1", sessionId: "other")
    let otherHost = ExternalNavRoute.session(hostId: "h2", sessionId: "old-run")
    for stack in [[other], [list, other], [list, otherHost], [.routines(hostId: "h2"), session]] {
      #expect(ExternalNavigationPlanner.backfillSession(tab: .library, currentStack: stack, context: context) == nil)
    }
  }

  @Test func fallsBackToBotPageWhenChatIdIsMissingAndRoutesBotWorkUnderBot() {
    let mainWithoutChat = ExternalSessionContext(
      hostId: "h1",
      sessionId: "s-main",
      origin: .botMain,
      botId: "bot-1",
      botHomeHostId: "h1",
      botChatId: nil,
      botKnown: true)

    let mainAction = ExternalNavigationPlanner.planSession(
      currentTab: .home,
      currentStacks: [:],
      hostId: "h1",
      sessionId: "s-main",
      context: mainWithoutChat)
    #expect(
      mainAction == .replace(tab: .home, stack: [.bot(hostId: "h1", botId: "bot-1")], needsBackfill: false))

    let workContext = ExternalSessionContext(
      hostId: "h2",
      sessionId: "s-work",
      origin: .botWork,
      botId: "bot-1",
      botHomeHostId: "h1",
      botKnown: true)
    let workAction = ExternalNavigationPlanner.planSession(
      currentTab: .home,
      currentStacks: [:],
      hostId: "h2",
      sessionId: "s-work",
      context: workContext)
    #expect(
      workAction
        == .replace(
          tab: .home,
          stack: [.bot(hostId: "h1", botId: "bot-1"), .session(hostId: "h2", sessionId: "s-work")],
          needsBackfill: false))

    let unknownBotWork = ExternalSessionContext(
      hostId: "h2",
      sessionId: "s-work",
      origin: .botWork,
      botId: "bot-1",
      botHomeHostId: "h1",
      botKnown: false)
    let unknownBotWorkAction = ExternalNavigationPlanner.planSession(
      currentTab: .home,
      currentStacks: [:],
      hostId: "h2",
      sessionId: "s-work",
      context: unknownBotWork)
    #expect(
      unknownBotWorkAction
        == .replace(
          tab: .home,
          stack: [.session(hostId: "h2", sessionId: "s-work")],
          needsBackfill: false))

    // Cold-launch backfill prepends BotPage beneath a single-layer session.
    let backfilled = ExternalNavigationPlanner.backfillSession(
      tab: .home,
      currentStack: [.session(hostId: "h1", sessionId: "s-main-2")],
      context: ExternalSessionContext(
        hostId: "h1",
        sessionId: "s-main-2",
        origin: .botMain,
        botId: "bot-1",
        botHomeHostId: "h1",
        botChatId: "chat-2",
        botKnown: true))
    #expect(backfilled == [.bot(hostId: "h1", botId: "bot-1"), .session(hostId: "h1", sessionId: "s-main-2")])
  }
}
