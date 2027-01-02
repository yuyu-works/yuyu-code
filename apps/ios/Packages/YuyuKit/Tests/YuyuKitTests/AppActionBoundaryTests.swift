import Foundation
import Testing

@testable import YuyuKit

/// The app target isn't linked into the package. Check the handoff from its actions to the
/// protocol and state policies exercised in YuyuKit.
struct AppActionBoundaryTests {
  private func source(_ file: String, from start: String, to end: String) throws -> Substring {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let text = try String(contentsOf: root.appendingPathComponent("YuyuCode/\(file).swift"), encoding: .utf8)
    let first = try #require(text.range(of: start), "Missing \(start) in \(file)")
    let last = try #require(text[first.upperBound...].range(of: end), "Missing \(end) in \(file)")
    return text[first.lowerBound..<last.lowerBound]
  }

  @Test func selectingAnAgentDoesNotWaitForBackgroundDelivery() throws {
    let composer = try source("Session/Composer", from: "AgentPanel(", to: "pickProvider:")
    let botModes = try source("Session/Composer", from: "return context.modeItems(", to: "selection:")
    let modes = try source("Bots/BotChatHeader", from: "return ModeMenu.items(", to: "isDisabled:")
    let ordinary = try source("Session/Composer", from: "return ModeMenu.items(", to: "setOption(mode.id")
    let provider = try source("App/SessionModel", from: "func selectProvider(", to: "let nextView:")
    #expect(composer.contains("running: running"))
    #expect(botModes.contains("running: running"))
    #expect(ordinary.contains("running: running"))
    #expect(modes.contains("running: running"))
    #expect(provider.contains("let running = session?.isActivelyRunning == true"))
    #expect(
      ComposerStagedSwitchRouting.shouldHoldSend(
        isConnected: true, hasHeldMessages: false, hasStagedSwitch: true,
        isActivelyRunning: false, isWaitingBackground: true))
  }

  @Test func archivedProjectsKeepSessionRecoveryAndRequestActions() throws {
    let flow = try source("Session/SessionScreen", from: "let replyingToRequest =", to: "ComposerArea(")
    let project = try #require(flow.range(of: "model.host.archivedProject(for:"))
    let before = flow[..<project.lowerBound]
    #expect(before.contains("model.host.isArchived(model.id)"))
    #expect(before.contains("AwayBar(host: model.host"))
    #expect(before.contains("dock(request)"))
    #expect(before.contains("StepWaitDock("))
    #expect(before.contains("!replyingToRequest, let project"))
    #expect(flow.contains("model.replyingInstead && (model.dockRequest != nil || waitingDecision != nil)"))
  }

  @Test func onlyTheActiveWindowReceivesAttachmentCommands() throws {
    for command in ["kettuAddFiles", "kettuOpenAttachMenu"] {
      let handler = try source("Session/Composer", from: "publisher(for: .\(command))", to: "else { return }")
      #expect(handler.contains("isActiveScreen"))
      #expect(handler.contains("app.isActiveNavigationWindow"))
    }
  }

  @Test func browserControlDoesNotWaitForTheTabList() throws {
    let actions = try source("Surfaces/BrowserLiveView", from: "private func takeOver(", to: "private func answerAsk(")
    #expect(actions.contains("await host.client.browserTakeOver("))
    #expect(actions.contains("await host.client.browserHandBack("))
    #expect(!actions.contains("await host.refreshBrowserTabs"))
    #expect(actions.components(separatedBy: "refreshControlState()").count == 4)
  }

  @Test func aRouteChangeCancelsInterruptedVoicePlayback() throws {
    let handler = try source(
      "Media/AudioClip", from: "private func handleRouteOldDeviceUnavailable()", to: "guard playing")
    #expect(handler.contains("interruptedOrigin = nil"))
  }

  @Test func reconnectReloadsBlockedArtifactBeforeOptionalReads() throws {
    let reconnect = try source(
      "Artifacts/ArtifactViewer", from: "private func reconnected(resumed:", to: "await refreshSummary(")
    let watched = try #require(reconnect.range(of: "try await watch()"))
    let reload = try #require(reconnect.range(of: "reloads += 1"))
    #expect(watched.lowerBound < reload.lowerBound)
    #expect(reconnect.contains("not_found"))
    #expect(!reconnect.contains("guard watchedOnConnection"))
  }

  @Test func resizeFailureDoesNotAbandonANewerTerminalSize() throws {
    let failure = try source(
      "Terminal/TerminalsModel", from: "self.sentSize = target", to: "self?.resizeSendTask = nil")
    #expect(failure.contains("self.sentSize = nil"))
    #expect(!failure.contains("break"))
    let reconnect = try source("Terminal/TerminalsModel", from: "case .state(let state):", to: "case .event(")
    #expect(reconnect.contains("sessions[shownId]?.shown()"))
  }

  @Test func failedGitReadDoesNotInvalidateLandedWrite() {
    var order = GitRefreshOrder()
    let old = order.begin()
    let write = order.begin()
    order.applied(write)
    #expect(!order.canApply(old))
    let refresh = order.begin()
    // A read that fails to load files must not supersede the write's in-flight file list.
    #expect(order.canApply(write))
    order.applied(refresh)
    #expect(!order.canApply(write))
  }

  @Test func newSessionDoesNotWaitForAnUnfinishedPreparation() throws {
    let start = try source(
      "NewSession/NewSessionView", from: "private func start() {",
      to: "let summary = try await SendOnce.shared.startSession(")
    #expect(!start.contains("await preparation"))
    #expect(!start.contains("orderedOptionPicks("))
    #expect(start.contains("host.welcomeGeneration == connection ? preparedSession?.id : nil"))
    #expect(start.contains("await waiting?.value"))
    #expect(start.contains("startValues(picks: effective)"))
  }

  @Test func aWelcomeDoesNotInvalidateAnUnchangedSubmission() throws {
    for method in ["private func start() {", "private func startTask("] {
      let scope = try source("NewSession/NewSessionView", from: method, to: "let revision = store.newSessionRevision")
      #expect(scope.contains("currentComposer && self.host === host"))
      #expect(scope.contains("key == startKey"))
      #expect(scope.contains("NewSessionDraftSnapshot.matches"))
      #expect(!scope.contains("host.welcomeGeneration == connection"))
    }
  }

  @Test @MainActor func stopAndUpdateSurvivesAStaleSession() async {
    var attempts: [String] = []
    let ready = await HarnessUpdateStops.finish(["ended", "running"], isWaiting: { true }) { id in
      attempts.append(id)
      if id == "ended" { throw HostRequestError(code: "not_found", message: "") }
    }
    #expect(ready)
    #expect(attempts == ["ended", "running"])

    attempts = []
    let duplicate = await HarnessUpdateStops.finish(["first", "second"], isWaiting: { attempts.isEmpty }) { id in
      attempts.append(id)
    }
    #expect(!duplicate)
    #expect(attempts == ["first"])
  }

  @Test func skipDoesNotRemoveAComputerFromALaterBatch() throws {
    let skip = try source("Hosts/FleetUpdateModel", from: "func skip(host:", to: "await host.admin.confirmUpdate(")
    #expect(skip.contains("batch.skip(hostId: host.id)"))
  }

  @Test func reorderingTheSameComputersPreservesUsageFilters() throws {
    let scope = try source("Usage/UsageModel", from: "let scopeChanged =", to: "if (switched || scopeChanged)")
    #expect(scope.contains(#"Set(self.hosts.map(\.id)) != Set(hosts.map(\.id))"#))
  }

  @Test func newSubSessionPersistsTextPerParentAndClearsOnlyWhenUnchanged() throws {
    let header = try source("Session/NewSubSessionPage", from: "struct NewSubSessionPage:", to: "var body: some View")
    #expect(!header.contains("@State private var prompt"))
    #expect(header.contains(#"host.workflowNote("sub-session/\(parentId)")"#))
    let composer = try source("Session/NewSubSessionPage", from: "private var composer:", to: "controls")
    #expect(composer.contains("Binding(get: { note.text }, set: { note.text = $0 })"))
    let start = try source("Session/NewSubSessionPage", from: "private func start()", to: "catch {")
    #expect(start.contains("let sentRaw = note.text"))
    #expect(start.contains(#"if note.text == sentRaw { note.text = "" }"#))
    let discard = try source("App/HostModel", from: "private func discardDrafts(", to: "/// The file's unsaved edits")
    #expect(discard.contains(#"discardWorkflowNote("sub-session/\(sessionId)")"#))
  }

  @Test func inboxResolvesRemoteBotAndDrawsAvatarFromBotHomeHost() throws {
    let resolve = try source("Overview/InboxView", from: "struct InboxSenderInfo {", to: "struct InboxView:")
    #expect(resolve.contains("let botHost: HostModel?"))
    #expect(resolve.contains("app.resolveBot(for: ref, fallbackHost: host)"))
    #expect(resolve.contains("summary?.bot?.botName"))
    let mark = try source("Overview/InboxView", from: "private func senderMark(", to: "private func previewText(")
    #expect(mark.contains("info.botHost"))
    let detailHeader = try source(
      "Overview/InboxDetailPage", from: "if let bot = info.bot", to: "TimelineView(.periodic(")
    #expect(detailHeader.contains("info.botHost"))
    #expect(detailHeader.contains("host: botHost"))
    let store = try source("Overview/OverviewStore", from: "func allItems(in app: AppModel)", to: "// 3. Routines")
    #expect(store.components(separatedBy: "app.resolveBot(for: b, fallbackHost: host)").count == 3)
  }

  @Test func inboxContextSplitsTallParagraphsAtScaledBodySize() throws {
    let props = try source("Overview/InboxDetailPage", from: "struct InboxDetailPage:", to: "init(initialRoute:")
    #expect(props.contains("@ScaledMetric(relativeTo: .body) private var contextBodySize: CGFloat = 17"))
    let body = try source("Overview/InboxDetailPage", from: "if let context = item.context", to: "if !isSummary,")
    #expect(body.contains("tallAt: contextBodySize"))
    #expect(!body.contains("tallAt: 17"))
  }

  @Test func markdownHeadingsUseTallAtSizeAndHeaderTrait() throws {
    let heading = try source("Session/MarkdownText", from: "case .heading(let level):", to: "case .listItem(")
    #expect(heading.contains("TallText.headingSize(level: level, bodySize: $0)"))
    #expect(heading.contains(".accessibilityAddTraits(.isHeader)"))
  }

  @Test func markdownSplitsLongListItemsAndQuotesAtTallAt() throws {
    let listItem = try source("Session/MarkdownText", from: "case .listItem(", to: "case .code(")
    #expect(listItem.components(separatedBy: "splitBlock(").count == 3)
    #expect(listItem.contains("strike: task"))
    let quote = try source("Session/MarkdownText", from: "case .quote(let alert):", to: "case .rule:")
    #expect(quote.components(separatedBy: "splitBlock(").count == 3)
    #expect(quote.components(separatedBy: "spaced: false").count == 3)
    let helper = try source("Session/MarkdownText", from: "private func splitBlock(", to: "private struct Drawn")
    #expect(helper.contains("TallText.parts(text, size: tallAt)"))
    #expect(helper.contains("VStack(alignment: .leading, spacing: spaced ? spacing : 0)"))
    #expect(helper.contains(".lineSpacing(spaced ? spacing : 0)"))
    #expect(helper.contains(".strikethrough(strike)"))
  }

  @Test func unopenableLocalFileLinksRenderAsPlainMonospaceWithoutFileOpener() throws {
    let inline = try source("Session/MarkdownText", from: "} else if let url = run.link {", to: "if let reference =")
    #expect(inline.contains("LocalFileLink.isUnopenableFileLink(url, hasOpener: openFileLink != nil)"))
    #expect(inline.contains("piece.link = nil"))
    #expect(inline.contains("piece.font = inlineCodeFont"))
    let table = try source(
      "Artifacts/DocumentViewer", from: "private func lightweightCellText(", to: "private static func cellFormulas(")
    #expect(table.contains("LocalFileLink.isUnopenableFileLink(url, hasOpener: openFileLink != nil)"))
    #expect(table.contains("piece.link = nil"))
  }

  @Test func inboxFullSessionAndThreadRefsShareBotChatRouteWithoutDefaultFallback() throws {
    let helper = try source("App/AppModel", from: "func botChatRoute(for session:", to: "func inboxBotTarget(")
    #expect(helper.contains("session.isBotMain"))
    #expect(helper.contains("resolveBot(for: owner, fallbackHost: host)"))
    #expect(helper.contains("found.bot.chats?.first(where: { $0.sessionId == session.id })"))
    #expect(!helper.contains("defaultChat"))
    let threadRef = try source(
      "Session/ThreadReferences", from: "if let session = record.session", to: "if let request = record.request")
    #expect(threadRef.contains("app.botChatRoute(for: session, on: computer)"))
    #expect(threadRef.contains("app.open(.botChat(route))"))
    let detail = try source(
      "Overview/InboxDetailPage", from: "private func openFullSession(", to: "if item.autoArchiveSummary == true")
    #expect(detail.contains("app.botChatRoute(for:"))
    #expect(detail.contains("app.open(.botChat(route))"))
  }

  @Test func inboxBotRowsAndFullSessionOpenMatchedBotChatBeforeDefaultBot() throws {
    let inboxOpen = try source(
      "Overview/InboxView", from: "switch app.inboxBotTarget(for: thread)",
      to: "case .session(let hostId, let sessionId):")
    #expect(inboxOpen.contains("app.botChatRoute(for: host.summary(thread.latest.sessionId), on: host)"))
    #expect(inboxOpen.contains(".botChat(chat)"))
    #expect(inboxOpen.contains(".bot(BotRef(hostId: hostId, botId: botId))"))
    #expect(inboxOpen.contains("app.openInPlace(route)"))
    #expect(inboxOpen.contains("app.open(route)"))

    let detailBot = try source(
      "Overview/InboxDetailPage", from: "} else if thread.sender.kind == .bot {", to: "// MARK: - Visual Preview")
    #expect(detailBot.contains("app.inboxBotTarget(for: thread)"))
    #expect(detailBot.contains("app.botChatRoute(for: info.summary ?? host.summary(item.sessionId), on: host)"))
    #expect(detailBot.contains("app.open(.botChat(chat))"))
    #expect(detailBot.contains("app.open(BotRef(hostId: hostId, botId: botId))"))
  }

  @Test func sessionActorLabelPrefersResolvedBotNameThenRecordedThenAgent() {
    #expect(
      SessionActorLabel.resolve(resolvedBotName: "Scout", recordedBotName: "Old Scout", agentName: "Codex")
        == "Scout")
    #expect(
      SessionActorLabel.resolve(resolvedBotName: nil, recordedBotName: "Old Scout", agentName: "Codex")
        == "Old Scout")
    #expect(
      SessionActorLabel.resolve(resolvedBotName: "", recordedBotName: "Old Scout", agentName: "Codex")
        == "Old Scout")
    #expect(
      SessionActorLabel.resolve(resolvedBotName: nil, recordedBotName: "", agentName: "Codex")
        == "Codex")
    #expect(
      SessionActorLabel.resolve(resolvedBotName: nil, recordedBotName: nil, agentName: "Codex")
        == "Codex")
  }

  @Test func overviewUsesResolvedBotHostNameAndSharedBotChatSessionOpener() throws {
    let helper = try source("App/AppModel", from: "func openSessionOrBotChat(", to: "func inboxBotTarget(")
    #expect(helper.contains("botChatRoute(for: summary ?? host.summary(sessionId), on: host)"))
    #expect(helper.contains("open(.botChat(route))"))
    #expect(helper.contains("open(SessionRef(hostId: host.id, sessionId: sessionId), regular: regular)"))

    let payload = try source("Overview/OverviewStore", from: "enum Payload {", to: "var canDelete:")
    #expect(payload.contains("botHost: HostModel?"))
    #expect(payload.contains("var botHost: HostModel?"))
    let store = try source("Overview/OverviewStore", from: "func allItems(in app: AppModel)", to: "// 3. Routines")
    #expect(store.components(separatedBy: "botHost: resolvedBotHost").count - 1 == 2)

    let row = try source("Overview/OverviewView", from: "if let bot = item.bot {", to: "if let task = item.task")
    #expect(row.contains("host: item.botHost ?? item.host"))

    let openDirect = try source("Overview/OverviewView", from: "private func openDirect(", to: "// MARK: - Top Bar")
    #expect(
      openDirect.contains("app.openSessionOrBotChat(summary.id, on: item.host, summary: summary, regular: inSplitList)")
    )

    let detailSession = try source(
      "Overview/OverviewDetailPage", from: "OverviewRequestBody(item: need, openBelow: true)",
      to: "private func sessionFooter(")
    #expect(detailSession.components(separatedBy: "app.openSessionOrBotChat(").count - 1 == 3)
    #expect(detailSession.contains("SessionActorLabel.resolve("))
    #expect(detailSession.contains("app.resolveBot(for: $0, fallbackHost: host)?.bot.name"))
  }

  @Test func triggerCardNotifiesWhenTargetComputerIsUnpaired() throws {
    let opener = try source("App/AppModel", from: "func openBotWorkSession(", to: "func inboxBotTarget(")
    #expect(opener.contains("BotWorkSessionTarget.resolve("))
    #expect(opener.contains("case .computerNotPaired:"))
    #expect(opener.contains("showComputerNotPaired()"))

    let card = try source(
      "Bots/BotThreadCardsV2", from: "if let asked = display.asked {", to: "if status == .running {")
    #expect(card.contains("app.openBotWorkSession("))
    #expect(card.contains("live?.sessionId ?? entry.job.sessionId"))
    #expect(card.contains("targetHostId: live?.targetHostId ?? entry.job.targetHostId"))
  }

  @Test func missingBotDisablesHeaderPillAndOpensNeedSessionDirectly() throws {
    let pill = try source(
      "Session/SessionScreen", from: "private var botWorkHeaderPillView:", to: "private var alsoOpenPillView:")
    #expect(pill.contains("if let bot, let homeHost {"))
    #expect(!pill.contains("if let ref = botRef, let homeHost {"))

    let needOpen = try source(
      "Requests/NeedItem", from: "func open(in app: AppModel, regular: Bool)", to: "extension NeedItem: Equatable")
    #expect(
      needOpen.contains("if let bot = bot(in: app), bot.bot != nil, app.pairedBotHomeHost(bot.ref.hostId) != nil"))
  }

  @Test func waitingWorkRowsCheckPairingBeforeOpeningRemoteSession() throws {
    let waitingWork = try source(
      "Bots/BotTasksView", from: "ForEach(board.waitingWork)", to: "if working > 0 {")
    #expect(waitingWork.contains("app.openBotWorkSession("))
    #expect(waitingWork.contains("targetHostId: request.targetHostId"))
    #expect(!waitingWork.contains("app.open(SessionRef(hostId: request.targetHostId ?? host.id"))
  }

  @Test func botWorkCardsRequireLiveBotAndRouteDeliverySessionThroughPairingCheck() throws {
    let delivery = try source(
      "Bots/BotThreadCardsV2", from: "struct BotDeliveryCard: View {", to: "BotDeliveryDetailBlock(")
    #expect(delivery.contains("if let sid = entry.sessionId, !sid.isEmpty {"))
    #expect(delivery.contains("app.openBotWorkSession("))
    #expect(delivery.contains("targetHostId: entry.targetHostId"))
    #expect(!delivery.contains("app.open(SessionRef(hostId: targetHost.id, sessionId: sid)"))

    let permissionCard = try source(
      "Bots/BotThreadCardsV2", from: "struct BotWorkReadOnlyPermissionCard: View {",
      to: "struct BotWorkReadOnlyBar: View {")
    #expect(permissionCard.contains("if escalated, let homeHost, let bot {"))
    #expect(
      permissionCard.contains("BotWorkApprovalTarget.resolve(bot: bot, request: workRequest, bots: homeHost.bots)"))
    #expect(permissionCard.contains("botId: target.botId, chatId: target.chatId"))
    #expect(!permissionCard.contains("if escalated, let homeHost, let botId = botRef?.botId"))

    let readOnlyBar = try source(
      "Bots/BotThreadCardsV2", from: "struct BotWorkReadOnlyBar: View {",
      to: "private func resolveSourceChatId(")
    #expect(readOnlyBar.components(separatedBy: "actions(homeHost, bot: bot, botName: botName").count - 1 == 2)
    #expect(readOnlyBar.contains("if let bot, let homeHost {"))
    #expect(readOnlyBar.contains("resolveSourceChatId(botId: bot.id, on: homeHost)"))
    #expect(readOnlyBar.contains("botId: bot.id, chatId: chatId"))
    #expect(!readOnlyBar.contains("if let homeHost, let botId = botRef?.botId"))
  }

  @Test func homeUnreachableNoticeShowsDirectOnlyShortHintWithoutSqueezingRetry() throws {
    let notice = try source(
      "Home/HomeRowParts", from: "struct HomeNotice: View {", to: "struct HomeMissedComputer: View {")
    #expect(notice.contains("var subtitle: Text?"))
    #expect(notice.contains(".lineLimit(nil)"))
    #expect(notice.contains(".fixedSize(horizontal: false, vertical: true)"))
    #expect(notice.contains(".fixedSize(horizontal: true, vertical: false)"))

    let missed = try source(
      "Home/HomeRowParts", from: "struct HomeMissedComputer: View {", to: "struct ListGapNotice: View {")
    #expect(missed.contains("subtitle: host.directOnlyUnreachableShortHint.map { Text(verbatim: $0) }"))

    let homeFailed = try source("Home/HomeView", from: "if group.host.signal == .failed {", to: "if unfolded {")
    #expect(homeFailed.contains("subtitle: group.host.directOnlyUnreachableShortHint.map { Text(verbatim: $0) }"))

    let homeFiltered = try source(
      "Home/HomeView", from: "} else if let filtered, filtered.isOffline, opening != .missed {",
      to: "let queuedOfflineShares")
    #expect(homeFiltered.contains("subtitle: filtered.directOnlyUnreachableShortHint.map { Text(verbatim: $0) }"))
  }

  @Test func computerAndRelayPagesUseDirectOnlyLongHintWhileNoticeStaysShort() throws {
    let model = try source(
      "App/HostModel", from: "var isDirectOnlyUnreachable: Bool {", to: "var ownRelayName: String? {")
    #expect(model.contains("HostRelay.isDirectOnlyUnreachable("))
    #expect(model.contains("hasKnownRecord: hasKnownHostRecord"))
    #expect(model.contains("UIDevice.current.userInterfaceIdiom == .pad"))
    #expect(model.contains("directOnlyUnreachableShortHint ?? String(localized: \"Can't reach this computer\")"))

    let awayCard = try source(
      "Hosts/ComputerPage", from: "private struct ComputerAwayCard: View {", to: "var offlineWords: String {")
    #expect(awayCard.contains("host.directOnlyUnreachableLongHint"))

    let connectionPage = try source(
      "Network/ConnectionPage", from: "private var route: some View {", to: "private func fact(")
    #expect(connectionPage.contains("if let hint = host.directOnlyUnreachableLongHint {"))

    let relaySummary = try source(
      "Settings/RelayView", from: "private func hostRouteSummary(", to: "private func sees(")
    #expect(
      relaySummary.contains(
        "return (host.directOnlyUnreachableLongHint ?? host.notice, Text(\"Offline\"), .neutral)"))

    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let catalogData = try Data(contentsOf: root.appendingPathComponent("YuyuCode/Resources/Yuyu.xcstrings"))
    let catalog = try #require(try JSONSerialization.jsonObject(with: catalogData) as? [String: Any])
    let strings = try #require(catalog["strings"] as? [String: Any])
    for key in [
      "Its relay is off, so your phone needs to be on the same Wi-Fi.",
      "Its relay is off, so this device needs to be on the same Wi-Fi.",
      "Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
      "Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
    ] {
      let entry = try #require(strings[key] as? [String: Any], "Missing key \(key)")
      let locs = try #require(entry["localizations"] as? [String: Any])
      let zh = try #require((locs["zh-Hans"] as? [String: Any])?["stringUnit"] as? [String: Any])
      #expect((zh["value"] as? String)?.isEmpty == false)
    }
  }

  @Test func missingExternalComputerWaitsUntilKnownHostsOpenAndExplainsOutcome() throws {
    #expect(
      MissingComputerDisposition.resolve(
        hostId: "own-1", ownComputerIds: ["own-1"], otherAccountHostIds: [],
        knownHostsOpened: false, ownComputersOpened: false) == .pickOwnComputer)
    #expect(
      MissingComputerDisposition.resolve(
        hostId: "other-1", ownComputerIds: [], otherAccountHostIds: ["other-1"],
        knownHostsOpened: true) == .otherAccount)
    #expect(
      MissingComputerDisposition.resolve(
        hostId: "paired-unread", ownComputerIds: [], otherAccountHostIds: [],
        knownHostsOpened: false) == .waitForReadout)
    #expect(
      MissingComputerDisposition.resolve(
        hostId: "own-unread", ownComputerIds: [], otherAccountHostIds: [],
        knownHostsOpened: true, ownComputersOpened: false) == .waitForReadout)
    #expect(
      MissingComputerDisposition.resolve(
        hostId: "missing-1", ownComputerIds: [], otherAccountHostIds: [],
        knownHostsOpened: true, ownComputersOpened: true) == .notPaired)

    let offer = try source(
      "App/AppModel", from: "private func offerOwnComputer(", to: "private func openOverviewDetail(")
    #expect(offer.contains("MissingComputerDisposition.resolve("))
    #expect(offer.contains("knownHostsOpened: knownHosts.readout.opened"))
    #expect(offer.contains("otherAccountHostIds: Set(otherAccountHosts.map(\\.id))"))
    #expect(offer.contains("ClosingReason.otherAccount.notice"))
    #expect(offer.contains("showComputerNotPaired()"))
    #expect(offer.contains("resolvePendingMissingHost()"))

    let readAgain = try source(
      "App/AppModel", from: "private func readAgain()", to: "func startOverKnownHosts(")
    #expect(readAgain.contains("readOwnComputers()"))
    #expect(readAgain.contains("resolvePendingMissingHost()"))
  }

  @Test func inboxAndBotMemorySessionEntriesRouteBotMainThroughSharedOpener() throws {
    let opener = try source("App/AppModel", from: "func openSessionOrBotChat(", to: "func openBotWorkSession(")
    #expect(opener.contains("inPlace: Bool = false"))
    #expect(opener.contains("openInPlace(.botChat(route))"))
    #expect(opener.contains("openInPlace(.session(ref))"))

    let detailFull = try source(
      "Overview/InboxDetailPage", from: "if item.autoArchiveSummary == true {", to: "// MARK: - Visual Preview")
    #expect(detailFull.components(separatedBy: "app.openSessionOrBotChat(").count - 1 == 3)

    let detailMissing = try source(
      "Overview/InboxDetailPage", from: "private var missingState: some View {", to: "// MARK: - Visual Artifact")
    #expect(detailMissing.contains("app.openSessionOrBotChat(sessionId, on: host, regular: splitCanDockColumns)"))
    #expect(!detailMissing.contains("app.open(SessionRef("))

    let inboxSession = try source(
      "Overview/InboxView", from: "case .session(let hostId, let sessionId):", to: "private func toggleUnread(")
    #expect(inboxSession.contains("app.openSessionOrBotChat(sessionId, on: targetHost, inPlace: inSplitList)"))

    let memoryOpen = try source(
      "Bots/BotMemoryView", from: "Button(\"Open in session\")", to: "Button(\"Don’t\")")
    #expect(memoryOpen.contains("app?.openSessionOrBotChat(proposal.sessionId, on: host)"))
    #expect(!memoryOpen.contains("app?.open(SessionRef("))
  }

  @Test func artifactLinksWithInPagePlaceOpenBeforeThreadRefFallback() throws {
    let markdown = try source(
      "Session/MarkdownText", from: "private var linkAction: OpenURLAction {", to: "private func uiText(")
    let artifactRange = try #require(markdown.range(of: "if let link = ArtifactLink(url)"))
    let threadRefRange = try #require(markdown.range(of: "if threadRefs?.open(url) == true"))
    #expect(artifactRange.lowerBound < threadRefRange.lowerBound)

    let refs = try source(
      "Session/ThreadReferences", from: "func open(_ url: URL) -> Bool {",
      to: "// MARK: Putting references into a text")
    #expect(refs.contains("ThreadArtifactLinkTarget.resolve(url)"))
    #expect(refs.contains("app.openArtifact(link, on: host)"))
    #expect(refs.components(separatedBy: "app.dismissSheetsInWindow()").count - 1 == 3)
  }

  @Test func tableCellsHandleLinksBeforeInlineCodeMatchingProse() throws {
    var cell = AttributedString("src/a.ts")
    cell.inlinePresentationIntent = .code
    cell.link = try #require(URL(string: "src/a.ts"))
    let run = try #require(cell.runs.first)
    #expect(run.inlinePresentationIntent?.contains(.code) == true)
    let url = try #require(run.link)
    let wrapped = try #require(LocalFileLink.wrap(url))
    #expect(!LocalFileLink.isUnopenableFileLink(wrapped, hasOpener: true))
    #expect(LocalFileLink.isUnopenableFileLink(wrapped, hasOpener: false))

    let table = try source(
      "Artifacts/DocumentViewer", from: "private func lightweightCellText(", to: "private static func cellFormulas(")
    let linkBranch = try #require(table.range(of: "} else if let url = run.link {"))
    let codeBranch = try #require(table.range(of: "} else if run.inlinePresentationIntent?.contains(.code) == true {"))
    #expect(linkBranch.lowerBound < codeBranch.lowerBound)
  }

  @Test func inboxDetailWiresOpenFileLinkOnlyWhenHostAndProjectAreKnown() throws {
    let context = try source(
      "Overview/InboxDetailPage", from: "if let context = item.context, !context.isEmpty {",
      to: "if !isSummary, let options = item.options")
    #expect(context.contains("\\.openFileLink, fileLinkOpener(for: item, host: host, summary: info.summary)"))

    let opener = try source(
      "Overview/InboxDetailPage", from: "private func fileLinkOpener(", to: "private func openFullSession(")
    #expect(opener.contains("LocalFileLink.inboxRoots(itemProjectPath: item.projectPath, summary: summary)"))
    #expect(opener.contains("guard let host, !roots.isEmpty else { return nil }"))
    #expect(opener.contains("LocalFileLink.classify(rawTarget, roots: roots)"))
    #expect(opener.contains("case .projectFile(let relativePath, let line):"))
    #expect(opener.contains("openedFile = InboxOpenedFile("))
  }

  @Test func nonInteractiveBotControlsDropButtonsDimMissingSessionsAndMatchBotHome() throws {
    let notice = try source(
      "Bots/BotThreadCardsV2", from: "struct BotNoticeCard: View {", to: "struct BotEventLine: View {")
    #expect(notice.contains("let hasSession = !(live?.sessionId ?? entry.job.sessionId ?? \"\").isEmpty"))
    #expect(notice.contains(".foregroundStyle(hasSession ? Palette.ink : Palette.ink3)"))
    #expect(notice.contains(".disabled(!hasSession)"))
    #expect(!notice.contains(".opacity("))

    let pill = try source(
      "Session/SessionBar", from: "struct BotWorkHeaderPill: View {", to: "struct SessionBackButton: View {")
    #expect(pill.contains("if let openBotChat {"))
    #expect(pill.contains("pillLabel(clickable: false)"))
    #expect(!pill.contains(".disabled(openBotChat == nil)"))

    let handoff = try source(
      "Bots/BotThreadCards", from: "struct BotHandoffRow: View {", to: "private func preview(")
    #expect(handoff.contains("let bot = model.host.isPairedBotHomeHost ? model.host.bot(entry.botId) : nil"))
    #expect(handoff.contains("if let bot {"))
    #expect(handoff.contains("if bot != nil {"))

    let routineSettings = try source(
      "Routines/Cards/RoutineCardSettings", from: "private var runner: some View {",
      to: "private func heading(")
    #expect(routineSettings.contains("row(Text(\"Bot\"), value: botId, icon: .bot, fixed: true, avatar: true)"))
    #expect(routineSettings.contains("row(Text(\"Model\"), value: modelTitle, icon: .cpu, fixed: true)"))
    #expect(routineSettings.contains("icon: .shield, fixed: true)"))

    let workPage = try source(
      "Bots/BotWorkSessionsPage", from: "static func sessions(for item: HostBot, in app: AppModel)",
      to: "func matches(_ query: String)")
    #expect(
      workPage.contains("app.resolveBotHomeHost(for: ref, on: target.id, snapshotsProvider: snapshots) == item.host.id")
    )
    #expect(!workPage.contains("(ref.homeHostId ?? target.id) == item.host.id"))

    let workCount = try source(
      "Bots/BotWorkSessionsPage", from: "private func archivedCount(", to: ".count")
    #expect(
      workCount.contains(
        "let botHomeHostId = app.resolveBotHomeHost(for: ref, on: host.id, snapshotsProvider: snapshots)"))
    #expect(workCount.contains("botHomeHostId: botHomeHostId"))
  }

  @Test func projectFilesPageOffersTryAgainOnRefreshAndSearchFailures() throws {
    let content = try source(
      "Files/FilesPage", from: "@ViewBuilder private var content: some View {", to: "@ViewBuilder private func results("
    )
    #expect(content.contains("if let failure = model.failure, !model.offline {"))
    #expect(content.contains("retryNote(message: Text(failure)) { Task { await model.load() } }"))
    #expect(content.contains("Button(\"Try again\") { Task { await model.load() } }"))

    let retry = try source("Files/FilesPage", from: "private func retryNote(", to: "private func note(")
    #expect(retry.contains("if !model.offline {"))
    #expect(retry.contains("Button(\"Try again\", action: retry)"))
    #expect(retry.contains(".buttonStyle(.secondary(.small))"))

    let search = try source(
      "Files/FilesPage", from: "@ViewBuilder private var searchResults: some View {", to: "private static func groups(")
    #expect(
      search.contains(
        "retryNote(message: Text(message)) { Task { await model.update(for: model.query, immediate: true) } }"))

    let modelLoad = try source(
      "Files/FilesModel", from: "private func loadList() async {", to: "private func showChanges(")
    #expect(modelLoad.contains("failure = nil"))
    #expect(modelLoad.contains("catch is CancellationError"))
  }

  @Test func botThreadCardOpenChatRoutesThroughOpenSessionOrBotChat() throws {
    let openChat = try source("Bots/BotThreadCardsV2", from: "func openChat() {", to: "struct BotWorkApprovalContext {")
    let usesSharedOpener = openChat.contains("app.openSessionOrBotChat(chatSessionId, on: homeHost)")
    let avoidsRawSessionRef = !openChat.contains("app.open(SessionRef(")
    #expect(usesSharedOpener)
    #expect(avoidsRawSessionRef)
  }

  @Test func sessionStartFailureCardUsesHarnessNameAndMasksCopyableDetail() throws {
    let naming = try source(
      "Session/SessionStartFailureCard", from: "private var agentName: String {", to: "private var agentRemoved: Bool {"
    )
    let usesHarnessName = naming.contains("model.host.harnessName(session.agentId)")
    let avoidsCustomRegistrationName = !naming.contains("agents.first")
    #expect(usesHarnessName)
    #expect(avoidsCustomRegistrationName)

    let body = try source("Session/SessionStartFailureCard", from: "var body: some View {", to: "if card.showRetry")
    let passesHideAccountNames = try source(
      "Session/SessionStartFailureCard", from: "SessionStartFailure.resolve(", to: "var body: some View {"
    ).contains("hideAccountNames: hideAccountNames")
    let stoppedUsesAgentName = body.contains(#"Text("\(agentName) stopped")"#)
    let fallbackUsesAgentName = body.contains(#"Text("\(agentName) could not continue this session.", tableName: "Yuyu")"#)
    let selectableDetailOnlyFromMaskedCard =
      body.contains("if let detail = card.detail") && body.contains(".textSelection(.enabled)")
    #expect(passesHideAccountNames)
    #expect(stoppedUsesAgentName)
    #expect(fallbackUsesAgentName)
    #expect(selectableDetailOnlyFromMaskedCard)
  }

  @Test func remoteDesktopStateCardKeepsButtonsPinnedWhileScrollingOverflowContent() throws {
    let overlay = try source(
      "RemoteDesktop/RemoteDesktopView",
      from: "private func stateOverlay(",
      to: "private var stateSpacing: CGFloat {")
    let keepsNormalPortraitBranch = overlay.contains("ViewThatFits(in: .vertical)")
    let scrollsContentFlexibly = overlay.contains(".frame(minHeight: 0, maxHeight: .infinity)")
    let removesFixedScrollMinHeight = !overlay.contains(".frame(minHeight: 96, idealHeight: 96)")
    let pinsButtonsWithPriority = overlay.contains(".layoutPriority(1)")
    let boundsCardToFreeHeight = overlay.contains(".frame(maxHeight: layout.free.height)")
    let noOuterScrollWrappingCard = !overlay.contains("ScrollView {\n        stateCard")
    #expect(keepsNormalPortraitBranch)
    #expect(scrollsContentFlexibly)
    #expect(removesFixedScrollMinHeight)
    #expect(pinsButtonsWithPriority)
    #expect(boundsCardToFreeHeight)
    #expect(noOuterScrollWrappingCard)
  }
}
