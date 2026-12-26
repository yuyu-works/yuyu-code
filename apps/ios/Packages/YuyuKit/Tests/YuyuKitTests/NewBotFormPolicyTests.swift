import Foundation
import Testing

@testable import YuyuKit

@Suite("NewBotFormPolicy")
struct NewBotFormPolicyTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test func creationFreezesGrantChangesUntilCompletion() throws {
    let page = try read("YuyuCode/Bots/NewBotPage.swift")
    let form = try #require(page.range(of: "Form {"))
    let toolbar = try #require(page.range(of: ".toolbar {"))
    #expect(page[form.upperBound..<toolbar.lowerBound].contains(".disabled(creating)"))
    for operation in [
      "grants.removeAll", "grants[index] = grant.withLevel", "grants = BotGrant.merging",
      "NewBotFormPolicy.applyFullGrantConfirmation(", "home = nextId",
    ] {
      let action = try #require(page.range(of: operation))
      let preceding = page[..<action.lowerBound].suffix(470)
      #expect(preceding.contains("!creating"), "Missing creation guard for \(operation)")
    }
    #expect(page.contains("guard !creating, let host"))
    #expect(page.contains("guard self.host === host, grants == draft.grants"))
    let cleanup = try #require(page.range(of: "defer {"))
    #expect(page[cleanup.upperBound...].hasPrefix("\n        creating = false"))
  }

  @Test func homeSelectionStaysPutWhenOtherComputersJoinOrLeaveAndOnlySwitchesWithNoticeWhenGone() {
    let hostA = NewBotHostChoice(id: "host-a", name: "Office Mac", online: true)
    let hostB = NewBotHostChoice(id: "host-b", name: "Linux Box", online: true)
    let hostC = NewBotHostChoice(id: "host-c", name: "Mac mini", online: true)

    // User picked B while A and B are online. C joins ahead of B: B must stay selected.
    let afterCJoin = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [hostC, hostA, hostB]
    )
    #expect(afterCJoin.homeId == "host-b")
    #expect(!afterCJoin.switched)
    #expect(afterCJoin.notice == nil)

    // C goes offline: B must stay selected.
    let afterCLeave = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [NewBotHostChoice(id: "host-c", name: "Mac mini", online: false), hostA, hostB]
    )
    #expect(afterCLeave.homeId == "host-b")
    #expect(!afterCLeave.switched)
    #expect(afterCLeave.notice == nil)

    // B goes offline while still in hosts and A is online: MUST stay on B with no switch and no notice.
    let afterBOffline = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [hostA, NewBotHostChoice(id: "host-b", name: "Linux Box", online: false)]
    )
    #expect(afterBOffline.homeId == "host-b")
    #expect(!afterBOffline.switched)
    #expect(afterBOffline.notice == nil)

    // Initial open from an offline computer still in hosts: keep it instead of jumping to A.
    let initialOffline = NewBotFormPolicy.reconcileHome(
      currentHomeId: "",
      lastKnownHomeName: "",
      initialHostId: "host-b",
      hosts: [hostA, NewBotHostChoice(id: "host-b", name: "Linux Box", online: false)]
    )
    #expect(initialOffline.homeId == "host-b")
    #expect(!initialOffline.switched)
    #expect(initialOffline.notice == nil)

    // B is removed completely while A is online: must reselect A and surface notice naming both.
    let afterBGone = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [hostA]
    )
    #expect(afterBGone.homeId == "host-a")
    #expect(afterBGone.switched)
    #expect(afterBGone.notice == NewBotHomeSwitchNotice(fromName: "Linux Box", toName: "Office Mac"))

    // All computers offline while B is still in the list: keep B with no switch or notice.
    let allOffline = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [
        NewBotHostChoice(id: "host-a", name: "Office Mac", online: false),
        NewBotHostChoice(id: "host-b", name: "Linux Box", online: false),
      ]
    )
    #expect(allOffline.homeId == "host-b")
    #expect(!allOffline.switched)
    #expect(allOffline.notice == nil)

    // Empty host list keeps B without jumping to an empty ID.
    let emptyHosts = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: []
    )
    #expect(emptyHosts.homeId == "host-b")
    #expect(!emptyHosts.switched)
    #expect(emptyHosts.notice == nil)
  }

  @Test func agentSelectionStaysPutWhenOtherAgentsArriveAndReselectsOnlyWhenChosenDisappears() {
    // Chosen codex stays selected when gemini is added ahead of it.
    let keepCodex = NewBotFormPolicy.reconcileAgent(
      currentAgentId: "codex",
      availableAgentIds: ["gemini", "claude-code", "codex"]
    )
    #expect(keepCodex.agentId == "codex")
    #expect(!keepCodex.changed)

    // Empty choices while loading never clobber chosen codex.
    let whileLoading = NewBotFormPolicy.reconcileAgent(
      currentAgentId: "codex",
      availableAgentIds: []
    )
    #expect(whileLoading.agentId == "codex")
    #expect(!whileLoading.changed)

    // Codex genuinely absent from non-empty list -> switch to first available.
    let absent = NewBotFormPolicy.reconcileAgent(
      currentAgentId: "codex",
      availableAgentIds: ["claude-code", "gemini"]
    )
    #expect(absent.agentId == "claude-code")
    #expect(absent.changed)
  }

  @Test func newBotPageReconcilesHomeAndAgentWithoutSilentFallbackAndShowsSwitchNotice() throws {
    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(!source.contains("app.host(home) ?? app.hosts.first { $0.state.isConnected }"))
    #expect(source.contains("NewBotFormPolicy.reconcileHome("))
    #expect(source.contains("NewBotFormPolicy.reconcileAgent("))
    #expect(source.contains("homeSwitchedNotice"))

    let catalog = try read("YuyuCode/Resources/Yuyu.xcstrings")
    #expect(catalog.contains("%@ is no longer available. Home computer switched to %@."))
  }

  @Test func switchingHomeComputerClearsVerificationReconfirmsLocalFullAndKeepsOtherLevels() throws {
    let localFullComputer = BotGrant.computer(hostId: nil, hostName: "Spoofed", level: .full)
    let localFullProject = BotGrant.project(
      hostId: nil, hostName: "Spoofed", path: "/work/app", name: "Fake", level: .full)
    let localCommandsFolder = BotGrant.folder(
      hostId: nil, hostName: "Spoofed", path: "/tmp/docs", name: "Docs", level: .commands)
    let remoteFullComputer = BotGrant.computer(hostId: "host-c", hostName: "Spoofed C", level: .full)
    let sshExec = BotGrant.ssh(serverId: "srv-1", name: "prod", level: .exec)

    let switched = NewBotFormPolicy.switchHomeGrants(
      grants: [localFullComputer, localFullProject, localCommandsFolder, remoteFullComputer, sshExec],
      pendingFullGrants: [],
      verifiedFullGrantIds: [localFullComputer.id, remoteFullComputer.id, sshExec.id]
    )

    // Verification marks are completely cleared on home switch.
    #expect(switched.verifiedFullGrantIds.isEmpty)
    // Local FULL grants are pulled out for re-confirmation against the new computer.
    #expect(switched.pendingFullGrants.map(\.id) == [localFullComputer.id, localFullProject.id])
    // Non-full local grants and explicit remote/SSH grants stay intact.
    #expect(switched.grants.map(\.id) == [localCommandsFolder.id, remoteFullComputer.id, sshExec.id])

    // Dialog target for the re-confirmation alert always names the NEW computer (never spoofed hostName).
    let hostBCtx = BotGrantDisplay.Context(
      homeHostId: "host-b",
      homeHostName: "Linux Box",
      homeProjects: [BotHostProject(path: "/work/app", name: "B App")],
      botTargets: [BotHostTarget(hostId: nil, name: "Linux Box", isSelf: true)]
    )
    let compTarget = BotGrantDisplay.dialogTarget(
      for: localFullComputer, in: hostBCtx, entireComputerLabel: "Entire computer")
    #expect(compTarget == "Linux Box · Entire computer")
    #expect(!compTarget.contains("Spoofed"))
    let projTarget = BotGrantDisplay.dialogTarget(for: localFullProject, in: hostBCtx)
    #expect(projTarget == "B App (Linux Box · /work/app)")
    #expect(!projTarget.contains("Fake"))

    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(source.contains("NewBotFormPolicy.switchHomeGrants("))
    #expect(source.contains("BotPlaces.dialogTarget("))
    #expect(!source.contains("grants = []"))
  }

  @Test func cardPrefillConfirmationRoutesBackToOriginComputerAfterSwitchingHome() throws {
    #expect(
      NewBotFormPolicy.originAnswerHostId(
        sourceHostId: "host-a",
        initialHostId: "host-b",
        sourceSessionId: "sess-1",
        sourceEntryId: "entry-1"
      ) == "host-a"
    )
    #expect(
      NewBotFormPolicy.originAnswerHostId(
        sourceHostId: nil,
        initialHostId: "host-a",
        sourceSessionId: "sess-1",
        sourceEntryId: "entry-1"
      ) == "host-a"
    )
    #expect(
      NewBotFormPolicy.originAnswerHostId(
        sourceHostId: "host-a",
        initialHostId: "host-a",
        sourceSessionId: nil,
        sourceEntryId: nil
      ) == nil
    )

    // Same host -> confirm with createdBotId.
    let sameHost = NewBotFormPolicy.originCardAnswer(
      sourceHostId: "host-a",
      initialHostId: "host-a",
      sourceSessionId: "sess-1",
      sourceEntryId: "entry-1",
      createdOnHostId: "host-a",
      createdBotId: "bot-a"
    )
    #expect(
      sameHost
        == NewBotFormPolicy.OriginCardAnswer(
          hostId: "host-a", sessionId: "sess-1", entryId: "entry-1", decision: .confirm, createdBotId: "bot-a"
        ))

    // Different host -> decline without createdBotId so origin computer doesn't fail looking up another host's Bot.
    let crossHost = NewBotFormPolicy.originCardAnswer(
      sourceHostId: "host-a",
      initialHostId: "host-a",
      sourceSessionId: "sess-1",
      sourceEntryId: "entry-1",
      createdOnHostId: "host-b",
      createdBotId: "bot-b"
    )
    #expect(
      crossHost
        == NewBotFormPolicy.OriginCardAnswer(
          hostId: "host-a", sessionId: "sess-1", entryId: "entry-1", decision: .decline, createdBotId: nil
        ))

    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(newBot.contains("NewBotFormPolicy.originCardAnswer("))
    #expect(!newBot.contains("host.client.answerBotChange("))
    #expect(!newBot.contains("host.loadedThread(session)"))

    let cards = try read("YuyuCode/Bots/BotThreadCards.swift")
    #expect(cards.contains("sourceHostId: model.host.id"))
  }

  @Test func fullGrantConfirmationAppliesOnlyWhenHomeComputerMatchesCapturedAlertHost() throws {
    let localCommandsComputer = BotGrant.computer(hostId: nil, hostName: "Linux Box", level: .commands)
    let pendingOnB = NewBotFormPolicy.PendingFullGrantConfirmation(
      grant: localCommandsComputer,
      hostId: "host-b"
    )

    // Home computer switched from B to A while alert was open or awaiting biometrics: MUST ignore.
    let mismatched = NewBotFormPolicy.applyFullGrantConfirmation(
      pending: pendingOnB,
      currentHomeId: "host-a",
      grants: [localCommandsComputer],
      verifiedFullGrantIds: []
    )
    #expect(!mismatched.applied)
    #expect(mismatched.grants == [localCommandsComputer])
    #expect(mismatched.verifiedFullGrantIds.isEmpty)

    // Empty captured hostId: MUST ignore.
    let emptyHost = NewBotFormPolicy.applyFullGrantConfirmation(
      pending: NewBotFormPolicy.PendingFullGrantConfirmation(grant: localCommandsComputer, hostId: ""),
      currentHomeId: "",
      grants: [localCommandsComputer],
      verifiedFullGrantIds: []
    )
    #expect(!emptyHost.applied)
    #expect(emptyHost.verifiedFullGrantIds.isEmpty)

    // Matching host B: upgrades grant to .full and marks verified.
    let matched = NewBotFormPolicy.applyFullGrantConfirmation(
      pending: pendingOnB,
      currentHomeId: "host-b",
      grants: [localCommandsComputer],
      verifiedFullGrantIds: []
    )
    #expect(matched.applied)
    #expect(matched.grants.contains { $0.id == localCommandsComputer.id && $0.isFullAccess })
    #expect(matched.verifiedFullGrantIds.contains(localCommandsComputer.id))

    // NewBotPage must record hostId when opening the alert (not on button tap) and call applyFullGrantConfirmation.
    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(newBot.contains("PendingFullGrantConfirmation"))
    #expect(newBot.contains("NewBotFormPolicy.applyFullGrantConfirmation("))
    #expect(!newBot.contains("let expectedHome = home"))
    #expect(newBot.contains("app.host(pending.hostId)"))
  }

  @Test func homeRowAndAlertBotNameSanitizeEmbeddedNewlinesAndBidiControls() throws {
    let dirtyFrom = "Office\nFake\u{202E}Mac"
    let dirtyTo = "Linux\r\n\u{202E}Box"
    let switched = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-a",
      lastKnownHomeName: dirtyFrom,
      initialHostId: "host-a",
      hosts: [NewBotHostChoice(id: "host-b", name: dirtyTo, online: true)]
    )
    let notice = try #require(switched.notice)
    #expect(!notice.fromName.contains("\n"))
    #expect(!notice.fromName.contains("\u{202E}"))
    #expect(!notice.toName.contains("\n"))
    #expect(!notice.toName.contains("\u{202E}"))

    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    // Full-access alert message must sanitize Bot name with VisibleText.singleLine.
    #expect(newBot.contains("VisibleText.singleLine(trimmedName)"))
    // Home computer row and menu must sanitize displayName with VisibleText.singleLine.
    #expect(newBot.contains("VisibleText.singleLine(host.displayName)"))
    #expect(newBot.contains("VisibleText.singleLine(other.displayName)"))
    #expect(!newBot.contains("value: host.displayName"))
    #expect(!newBot.contains("Text(verbatim: host.displayName)"))
  }

  @Test @MainActor func creationOpensBeforeOriginAnswer() async throws {
    let (started, start) = AsyncStream<Void>.makeStream()
    let (waiting, release) = AsyncStream<Void>.makeStream()
    let (finished, finish) = AsyncStream<Void>.makeStream()
    var creates = 0
    var opened: [String] = []
    let page = Task {
      await NewBotFormPolicy.createAndOpen(
        create: {
          creates += 1
          return "new"
        },
        open: { opened.append($0) },
        answerOrigin: { id in
          #expect(id == "new")
          start.finish()
          for await _ in waiting {}
          #expect(!Task.isCancelled)
          finish.finish()
        })
    }
    for await _ in started {}
    #expect(opened == ["new"])
    page.cancel()
    release.finish()
    for await _ in finished {}
    let created = await page.value
    #expect(created)
    #expect(creates == 1)
    #expect(opened == ["new"])
    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(source.contains("NewBotFormPolicy.createAndOpen("))
    #expect(source.components(separatedBy: "host.createBot(draft)").count == 2)
  }

  @Test func creationChecksThePageAfterRefreshing() throws {
    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    let refresh = try #require(source.range(of: "let action = await originAction(refresh: true)"))
    let send = try #require(source.range(of: "host.createBot(draft)"))
    let gate = source[refresh.upperBound..<send.lowerBound]
    #expect(gate.contains("isVisible"))
    #expect(gate.contains("!Task.isCancelled"))
    #expect(gate.contains("app.stackPath.wrappedValue.last"))
    #expect(source.contains("preparing?.cancel()"))
  }

  @Test func creationRefreshesUnwatchedProposalsAfterAuthorization() throws {
    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    let auth = try #require(source.range(of: "guard await AppLock.mayAuthorize("))
    let check = try #require(source.range(of: "let action = await originAction(refresh: true)"))
    let create = try #require(source.range(of: "host.createBot(draft)"))
    #expect(auth.upperBound < check.lowerBound && check.upperBound < create.lowerBound)
    #expect(source.contains("originHost.screens.isWatched(session)"))
    #expect(source.contains("originHost.client.entry(session, entryId: entry)"))
  }

  @Test @MainActor func staleProposalChecksDecisionsBeforeCreatingOrReplying() async {
    func proposal(_ outcome: JSONValue = .null, expires: Int = 100) -> ThreadEntry {
      ThreadEntry(json: [
        "id": "proposal", "kind": "bot_change", "action": "create", "expiresAt": .int(expires),
        "bot": ["name": "Helper"], "outcome": outcome,
      ])
    }
    let declined = proposal(["kind": "declined"])
    let created = proposal(["kind": "done", "botId": "other"])
    let expired = proposal(["kind": "expired"])
    let waiting = proposal(expires: 200)
    func check(
      _ cached: [ThreadEntry]?, _ fresh: ThreadEntry?, watched: Bool = false,
      reads: Int = 1, creates: Int, replies: Int
    ) async {
      var fetched = 0
      var made = 0
      var answered = 0
      let action = await NewBotFormPolicy.originAction(
        entries: cached, entryId: "proposal", isWatched: watched, hostNow: 110,
        fetch: {
          fetched += 1
          return fresh
        })
      let (stream, reply) = AsyncStream<Void>.makeStream()
      let started = await NewBotFormPolicy.createAndOpen(
        action: action,
        create: {
          made += 1
          return "new"
        },
        open: { _ in },
        answerOrigin: { _ in
          answered += 1
          reply.finish()
        })
      if action == .createAndAnswer { for await _ in stream {} }
      #expect(fetched == reads)
      #expect(started == (creates > 0))
      #expect(made == creates)
      #expect(answered == replies)
    }

    await check([proposal()], declined, creates: 0, replies: 0)
    await check([proposal()], created, creates: 0, replies: 0)
    await check([proposal()], expired, creates: 1, replies: 0)
    await check([proposal()], proposal(), creates: 1, replies: 0)
    await check(nil, created, watched: true, creates: 0, replies: 0)
    await check(nil, expired, creates: 1, replies: 0)
    await check(nil, waiting, creates: 1, replies: 1)
    await check([waiting], nil, watched: true, reads: 0, creates: 1, replies: 1)
    await check([proposal()], nil, creates: 1, replies: 0)
    await check(nil, nil, creates: 1, replies: 1)
  }

  @Test func dismissedFormCannotNavigateAfterCreation() throws {
    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    let open = try #require(source.range(of: "open: { id in"))
    let navigate = try #require(source[open.upperBound...].range(of: "app.goBack()"))
    let guardCode = source[open.upperBound..<navigate.lowerBound]
    #expect(guardCode.contains("guard isVisible, app.stackPath.wrappedValue.last == .newBot("))
    let disappear = try #require(source.range(of: ".onDisappear {"))
    let body = source[disappear.upperBound...].prefix { $0 != "}" }
    #expect(body.contains("isVisible = false"))
    #expect(body.contains("preparing?.cancel()"))
    #expect(source.contains("isVisible = true"))
  }

  @Test func expiredProposalAllowsCreationWithoutReply() {
    let expired = ThreadEntry(json: [
      "id": "expired", "kind": "bot_change", "action": "create",
      "bot": ["name": "Helper"], "outcome": ["kind": "expired"],
    ])
    #expect(NewBotFormPolicy.originAction(entries: [expired], entryId: "expired", hostNow: 100) == .createOnly)
    let waiting = ThreadEntry(json: [
      "id": "pending", "kind": "bot_change", "action": "create", "expiresAt": 100,
      "bot": ["name": "Helper"],
    ])
    #expect(NewBotFormPolicy.originAction(entries: [waiting], entryId: "pending", hostNow: 99) == .createAndAnswer)
    #expect(NewBotFormPolicy.originAction(entries: [waiting], entryId: "pending", hostNow: 100) == .createOnly)
  }

  @Test func answeredProposalBlocksCreation() {
    let done = ThreadEntry(json: [
      "id": "done", "kind": "bot_change", "action": "create", "expiresAt": 50,
      "bot": ["name": "Helper"], "outcome": ["kind": "done", "botId": "other"],
    ])
    #expect(NewBotFormPolicy.originAction(entries: [done], entryId: "done", hostNow: 100) == .block)
  }

  @Test func alreadyHandledOriginCardReportsMessageInsteadOfFailingSilently() throws {
    let openEntry = ThreadEntry(json: [
      "id": .string("entry-open"),
      "kind": .string("bot_change"),
      "action": .string("create"),
      "bot": .object(["name": .string("Ops")]),
    ])
    let answeredEntry = ThreadEntry(json: [
      "id": .string("entry-done"),
      "kind": .string("bot_change"),
      "action": .string("create"),
      "bot": .object(["name": .string("Ops")]),
      "outcome": .object(["kind": .string("done"), "botId": .string("bot-1")]),
    ])
    let declinedEntry = ThreadEntry(json: [
      "id": .string("entry-declined"),
      "kind": .string("bot_change"),
      "action": .string("create"),
      "bot": .object(["name": .string("Ops")]),
      "outcome": .object(["kind": .string("declined")]),
    ])

    let entries = [openEntry, answeredEntry, declinedEntry]
    #expect(NewBotFormPolicy.originAction(entries: entries, entryId: "entry-open", hostNow: 100) == .createAndAnswer)
    #expect(NewBotFormPolicy.originAction(entries: entries, entryId: "entry-done", hostNow: 100) == .block)
    #expect(NewBotFormPolicy.originAction(entries: entries, entryId: "entry-declined", hostNow: 100) == .block)
    #expect(NewBotFormPolicy.originAction(entries: entries, entryId: "entry-missing", hostNow: 100) == .block)

    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(newBot.contains("NewBotFormPolicy.originAction("))
    #expect(newBot.contains("This card was already handled."))
    #expect(!newBot.contains("guard stillOpen else { return }"))

    let catalog = try read("YuyuCode/Resources/Yuyu.xcstrings")
    #expect(catalog.contains("This card was already handled."))
    #expect(catalog.contains("这张卡已经处理过了。"))
  }

  @Test func fullGrantQueueAdvancesAfterDismissAndSkipsStaleOtherHostPrompts() throws {
    let localComputer = BotGrant.computer(hostId: nil, hostName: "Office Mac", level: .full)
    let localProject = BotGrant.project(
      hostId: nil, hostName: "Office Mac", path: "/work/app", name: "App", level: .full)

    let switched = NewBotFormPolicy.switchHomeGrants(
      grants: [localComputer, localProject],
      pendingFullGrants: [],
      verifiedFullGrantIds: [localComputer.id, localProject.id]
    )
    let queueForB = switched.pendingFullGrants.map {
      NewBotFormPolicy.PendingFullGrantConfirmation(grant: $0, hostId: "host-b")
    }
    let staleOnA = NewBotFormPolicy.PendingFullGrantConfirmation(grant: localComputer, hostId: "host-a")

    // Stale host-a entry ahead of host-b queue is skipped; first host-b entry pops cleanly.
    let step1 = NewBotFormPolicy.nextPendingFullGrantConfirmation(
      queue: [staleOnA] + queueForB,
      currentHomeId: "host-b"
    )
    #expect(step1.next == queueForB[0])
    #expect(step1.remaining == [queueForB[1]])

    // Dismissing 1st advances to 2nd entry on host-b.
    let step2 = NewBotFormPolicy.nextPendingFullGrantConfirmation(
      queue: step1.remaining,
      currentHomeId: "host-b"
    )
    #expect(step2.next == queueForB[1])
    #expect(step2.remaining.isEmpty)

    // Confirming 2nd on host-b applies it; stale host-b queue when home already moved to host-c yields nil.
    let confirmed = NewBotFormPolicy.applyFullGrantConfirmation(
      pending: try #require(step2.next),
      currentHomeId: "host-b",
      grants: switched.grants,
      verifiedFullGrantIds: switched.verifiedFullGrantIds
    )
    #expect(confirmed.applied)
    #expect(confirmed.grants.map(\.id) == [localProject.id])
    #expect(confirmed.verifiedFullGrantIds == [localProject.id])

    let afterMoveToC = NewBotFormPolicy.nextPendingFullGrantConfirmation(
      queue: queueForB,
      currentHomeId: "host-c"
    )
    #expect(afterMoveToC.next == nil)
    #expect(afterMoveToC.remaining.isEmpty)

    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(newBot.contains("NewBotFormPolicy.nextPendingFullGrantConfirmation("))
  }
}
