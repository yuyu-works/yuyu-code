import Foundation
import Testing
import YuyuKit

/// Guards that every UI approval entry point in `YuyuCode` checks `AppLock` before sending an
/// allowing RPC and re-checks that the request is still open after authentication.
@Suite("ApprovalLockGuard")
struct ApprovalLockGuardTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  /// Extracts a slice from `startMarker` up to `endMarker` (or end of file when `endMarker` is nil).
  private func slice(_ source: String, from startMarker: String, to endMarker: String? = nil) throws -> String {
    let start = try #require(source.range(of: startMarker), "Missing marker: \(startMarker)").lowerBound
    if let endMarker {
      let rest = source[start...]
      let end = try #require(rest.range(of: endMarker), "Missing end marker: \(endMarker)").lowerBound
      return String(source[start..<end])
    }
    return String(source[start...])
  }

  @Test func sshCardsRecheckTheWholeRequestAfterUnlock() throws {
    let cards = try read("YuyuCode/Session/SshSessionCards.swift")
    for kind in ["sshAccess", "sshExec", "sshRollout"] {
      let action = try slice(
        cards, from: "let reviewed = OpenRequest.\(kind)(entry)", to: "try await model.host.client.")
      let checked = try slice(action, from: "guard await AppLock.mayAllow()")
      #expect(checked.contains("model.requests.first(where: { $0.id == reviewed.id }) == reviewed"))
      #expect(checked.contains("model.host.app?.lock.locked == false"))
      #expect(checked.contains("model.host.state.isConnected, !model.host.wasRemoved"))
      #expect(checked.contains("reviewed.canApproveSSH(at: model.host.clock.hostMs())"))
      #expect(checked.contains("!foldGate.revealIfFolded()"))
    }
    let request = try read("YuyuCode/Requests/OpenRequest.swift")
    let scope = try slice(request, from: "func canApproveSSH(")
    #expect(scope.contains("expiresAt <= hostTime"))
    #expect(scope.components(separatedBy: "!entry.targets.isEmpty").count == 4)
    #expect(scope.components(separatedBy: "!entry.command.isEmpty").count == 3)
  }

  @Test func workflowReviewIncludesLimitsEndingsAndPrompts() throws {
    let source = try read("YuyuCode/Marketplace/WorkflowPage.swift")
    #expect(source.contains("workflow.sendBackLimit"))
    #expect(source.contains("step.outcomes"))
    #expect(source.contains("step.promptPreview"))
  }

  @Test func pluginUpdateRequiresSupportedConsent() throws {
    let consent = try read("YuyuCode/Marketplace/PluginInstall.swift")
    let actions = try read("YuyuCode/Marketplace/PluginActions.swift")
    #expect(consent.contains("requiresDesktopUpdate"))
    #expect(actions.contains("requiresDesktopUpdate"))
  }

  @Test func sessionAllowUsesBothApprovalSettings() throws {
    let source = try read("YuyuCode/Requests/RequestAnswerer.swift")
    let permission = try slice(source, from: "func permission(", to: "func questions(")
    #expect(permission.contains("choosesFullAccess: option.choosesFullAccess"))
    let send = try slice(source, from: "private func send(", to: "func permission(")
    #expect(send.contains("guard await AppLock.mayAuthorize("))
    #expect(send.contains("else { return }"))
  }

  @Test func elicitationLinkAwaitsTheReviewedPermission() throws {
    let cards = try read("YuyuCode/Session/ElicitationCards.swift")
    let action = try slice(cards, from: "private func answer(open:", to: "private var card:")
    #expect(!action.contains("openURL(page)"))
    #expect(action.contains("envAnswerer ?? model.answerer"))
    #expect(action.contains("answerer.answerLink(link, open: open"))
    #expect(cards.contains("openURL(page) { [weak model] accepted in"))
    let source = try read("YuyuCode/Requests/RequestAnswerer.swift")
    let answer = try slice(source, from: "func answerLink(")
    let unlock = try slice(
      answer, from: "await AppLock.mayAuthorize(", to: "try await target.client.respondToPermission(")
    #expect(unlock.contains("choosesFullAccess: option.choosesFullAccess"))
    #expect(unlock.contains("guard isStillOpen(.permission(tool))"))
    #expect(unlock.contains("guard wait.current(attempt)"))
    let receipt = try slice(answer, from: "try await target.client.respondToPermission(", to: "openPage()")
    #expect(receipt.contains("guard wait.finish(attempt, allowed: open), open"))
    #expect(receipt.contains("target.app?.lock.locked != true"))
  }

  @Test func botLinkReviewTracksTheRequestedPage() {
    var request = BotWorkRequestEntry(
      id: "entry", workSessionId: "work",
      permission: PendingPermission(
        requestId: "request", options: [.init(id: "open", name: "Open", kind: .allowOnce)],
        elicitation: .url(server: "example", message: "Open", url: "https://example.org/start")))
    let key = request.syntheticToolEntry.permissionReviewKey
    #expect(request.syntheticToolEntry.permissionReviewKey == key)
    request.permission?.elicitation = .url(server: "example", message: "Open", url: "https://example.org/other")
    #expect(request.syntheticToolEntry.permissionReviewKey != key)
  }

  /// Any file calling an approval RPC directly (via `client.`, `$0.`, or a `HostModel` forwarding
  /// method) must verify `AppLock` instead of sending the RPC unchecked.
  @Test func everyFileSendingApprovalRPCChecksAppLock() throws {
    let yuyuCodeRoot = Self.iosRoot.appendingPathComponent("YuyuCode")
    let enumerator = try #require(FileManager.default.enumerator(at: yuyuCodeRoot, includingPropertiesForKeys: nil))

    let approvalRPCNames = [
      "respondToPermission",
      "respondWithValues",
      "answerSettingsChange",
      "answerSurfaceAccess",
      "answerDeviceAccess",
      "answerProjectMcp",
      "answerMcpChange",
      "answerExtensionChange",
      "answerBotChange",
      "answerBotTargetAccess",
      "answerBotSshAccess",
      "answerBotChannelReply",
      "answerSshAccess",
      "answerSshExec",
      "answerSshRollout",
      "answerRoutineChange",
      "answerProjectHooks",
      "answerComputerApp",
      "answerBrowserOrigin",
      "answerDecision",
      "answerConsent",
      "answerPublish",
      "answerWorkflowSuggestion",
      "approveWorkflow",
      "reviewRound",
      "answerStep",
      "installPlugin",
      "applyPluginUpdate",
    ]
    let directCallPatterns =
      approvalRPCNames.flatMap { name in ["client.\(name)(", "$0.\(name)("] }
      + ["host.answerBotTargetAccess(", "host.answerBotChannelReply("]

    // Non-UI transport forwarders / background intent handlers checked by dedicated tests.
    let exemptFiles: Set<String> = [
      "YuyuCode/App/HostModel.swift",
      "YuyuCode/Notifications/RequestAnswers.swift",
    ]

    var offending: [String] = []
    for case let url as URL in enumerator where url.pathExtension == "swift" {
      let relative = url.path.replacingOccurrences(of: Self.iosRoot.path + "/", with: "")
      if exemptFiles.contains(relative) { continue }
      let source = try String(contentsOf: url, encoding: .utf8)
      let callsApprovalRPC = directCallPatterns.contains { source.contains($0) }
      guard callsApprovalRPC else { continue }
      let checksAppLock =
        source.contains("AppLock.mayAllow(") || source.contains("AppLock.mayAuthorize(")
      if !checksAppLock {
        offending.append(relative)
      }
    }

    #expect(
      offending.isEmpty,
      "Files invoking approval RPCs without AppLock verification: \(offending.joined(separator: ", "))")
  }

  @Test func allElevenRecoveredAllowPathsAuthenticateAndReverifyOpenState() throws {
    // 1-3. BotThreadCardsV2: BotTargetAccessCard, BotSshAccessCard, BotChannelReplyCard
    let botCards = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let targetAnswer = try slice(botCards, from: "struct BotTargetAccessCard:", to: "struct BotTargetAccessLine:")
    #expect(targetAnswer.contains("AppLock.mayAllow()") || targetAnswer.contains("AppLock.mayAuthorize("))
    #expect(targetAnswer.contains("model.isOpenEntry(entry.id)"))

    let sshAnswer = try slice(botCards, from: "struct BotSshAccessCard:", to: "struct BotSshAccessLine:")
    #expect(sshAnswer.contains("AppLock.mayAuthorize("))
    #expect(sshAnswer.contains("let reviewedLevel = chosenLevel"))
    #expect(sshAnswer.contains("let choosesFullAccess = reviewedLevel == .exec"))
    #expect(sshAnswer.contains("chosenLevel == reviewedLevel"))
    #expect(sshAnswer.contains("model.requests.contains(.botSshAccess(entry))"))
    #expect(sshAnswer.contains("model.isOpenEntry(entry.id)"))

    let channelReply = try slice(botCards, from: "struct BotChannelReplyCard:", to: "private struct BotReplyEditor:")
    #expect(channelReply.contains("AppLock.mayAllow()"))
    #expect(channelReply.contains("model.isOpenChannelReply(entry.id)"))

    // 4. NewBotPage prefilled from BotChange
    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    let createFn = try slice(newBot, from: "private func create()")
    #expect(createFn.contains("AppLock.mayAllow()") || createFn.contains("AppLock.mayAuthorize("))
    #expect(createFn.contains("originHost.loadedThread(session)"))

    // 5. TaskPageModel review & answer
    let taskModel = try read("YuyuCode/Tasks/TaskModel.swift")
    let reviewFn = try slice(taskModel, from: "func review(", to: "func answer(")
    #expect(reviewFn.contains("if approve"))
    #expect(reviewFn.contains("AppLock.mayAllow()"))
    #expect(reviewFn.contains("case .review(_, let openRoundId)"))

    let answerFn = try slice(taskModel, from: "func answer(", to: "func retry(")
    #expect(answerFn.contains("AppLock.mayAllow()"))
    #expect(answerFn.contains("case .person(_, let openRoundId)"))

    // 6. WorkflowPage.approve
    let workflowPage = try read("YuyuCode/Marketplace/WorkflowPage.swift")
    let pageApprove = try slice(workflowPage, from: "private func approve(", to: "private func problems(")
    #expect(pageApprove.contains("AppLock.mayAllow()"))
    #expect(pageApprove.contains("current.awaitsApproval, current.hash == entry.hash"))

    // 7. WorkflowCreatedCard.approve & legacy SuggestionPending.start
    let workflowCards = try read("YuyuCode/Session/WorkflowCards.swift")
    let legacyStart = try slice(workflowCards, from: "private func start()", to: "private func decline()")
    #expect(legacyStart.contains("AppLock.mayAllow()"))
    #expect(legacyStart.contains("WorkflowCardAnswers.shared.answer(session: model.id, entry: tool.id) == nil"))

    let cardApprove = try slice(workflowCards, from: "private func approve(")
    #expect(cardApprove.contains("AppLock.mayAllow()"))
    #expect(cardApprove.contains("current.awaitsApproval, current.hash == entry.hash"))

    // 8. SuggestionCards.answer
    let suggestionCards = try read("YuyuCode/Workflows/SuggestionCards.swift")
    let suggestionAnswer = try slice(suggestionCards, from: "func answer(", to: "func state(of tool:")
    #expect(suggestionAnswer.contains("if reply == .start || reply == .save"))
    #expect(suggestionAnswer.contains("AppLock.mayAllow()"))
    #expect(suggestionAnswer.contains("current.hash == card.hash"))

    // 9. ArtifactViewerModel.answer
    let artifactViewer = try read("YuyuCode/Artifacts/ArtifactViewer.swift")
    let consentAnswer = try slice(
      artifactViewer, from: "func answer(_ ask: ArtifactConsentAsk", to: "private func applyDesktopView()")
    #expect(consentAnswer.contains("if allow"))
    #expect(consentAnswer.contains("AppLock.mayAllow()"))
    #expect(consentAnswer.contains("asks.contains(where: { $0.requestId == ask.requestId })"))

    // 10. PublishCard.answer
    let publishCard = try read("YuyuCode/Session/PublishCard.swift")
    let publishAnswer = try slice(
      publishCard, from: "private func answer(", to: "/// What the user changed on a waiting card")
    #expect(publishAnswer.contains("if decision == .confirm"))
    #expect(publishAnswer.contains("AppLock.mayAllow()"))
    #expect(publishAnswer.contains("isStillOpen()"))

    // 11. PluginInstall & PluginActions
    let pluginInstall = try read("YuyuCode/Marketplace/PluginInstall.swift")
    let installFn = try slice(
      pluginInstall, from: "private func install(_ plan: PluginPlan)", to: "private static func install(")
    #expect(installFn.contains("AppLock.mayAllow()"))
    #expect(installFn.contains("current.token == plan.token"))

    let sheet = try slice(pluginInstall, from: "struct PluginUpdateSheet:", to: "struct AddPluginSheet:")
    #expect(sheet.contains("let shown = plugin"))
    #expect(sheet.contains("content(shown, held)"))
    #expect(sheet.contains("submitted = shown"))
    #expect(sheet.contains("Task { await apply() }"))
    let applyFn = try slice(sheet, from: "private func apply()", to: "private func stay()")
    #expect(applyFn.contains("let shown = submitted"))
    #expect(applyFn.contains("current.matchesReviewedUpdate(shown)"))
    #expect(applyFn.contains("AppLock.mayAllow()"))
    #expect(applyFn.contains("current.held == held"))
    #expect(applyFn.contains("submitted == shown"))
    #expect(applyFn.contains("model.applyHeldUpdate(\n        shown,"))
    #expect(applyFn.contains("stillPresented: {"))

    let pluginActions = try read("YuyuCode/Marketplace/PluginActions.swift")
    let installPlanFn = try slice(pluginActions, from: "func installPlan(", to: "private func changePlugin(")
    #expect(installPlanFn.contains("AppLock.mayAllow()"))

    let applyUpdateFn = try slice(pluginActions, from: "func applyHeldUpdate(", to: "func declineHeldUpdate(")
    #expect(applyUpdateFn.contains("AppLock.mayAllow()"))
    let checks = try slice(applyUpdateFn, from: "guard current()", to: "client.applyPluginUpdate(")
    #expect(applyUpdateFn.contains("!Task.isCancelled && stillPresented()"))
    #expect(applyUpdateFn.contains("plugin.matchesReviewedUpdate(self.kettuPlugins.plugin(plugin.id))"))
    let phases = checks.components(separatedBy: "await authorize()")
    try #require(phases.count == 2)
    #expect(phases[0].contains("guard current()"))
    #expect(phases[1].contains("guard allowed, current()"))
    #expect(checks.contains("installed[0].matchesReviewedUpdate(plugin)"))
  }

  @Test func allSevenFullAccessPathsRequireFullAccessVerification() throws {
    // 1. BotAgentPage confirms with alert and checks mayChooseFullAccess()
    let botSettings = try read("YuyuCode/Bots/BotSettingsPages.swift")
    let agentPage = try slice(botSettings, from: "struct BotAgentPage:", to: "struct BotOthersPage:")
    #expect(agentPage.contains("alert(\"Give full access?\""))
    #expect(agentPage.contains("AppLock.mayChooseFullAccess()"))

    // 2-3. BotProjectsPage and BotAddPlacesDrawer check mayChooseFullAccess()
    let botAccess = try read("YuyuCode/Bots/BotAccessPages.swift")
    let projectsPage = try slice(botAccess, from: "struct BotProjectsPage:", to: "private struct BotPlaceAsk:")
    #expect(projectsPage.contains("AppLock.mayChooseFullAccess()"))

    let addPlaces = try slice(botAccess, from: "struct BotAddPlacesDrawer:", to: "extension BotGrant")
    #expect(addPlaces.contains("AppLock.mayChooseFullAccess()"))

    // 4. NewBotPage checks mayChooseFullAccess() on grant switch and mayAuthorize on prefilled full grants
    let newBot = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(newBot.contains("AppLock.mayChooseFullAccess()"))
    let createFn = try slice(newBot, from: "private func create()")
    #expect(createFn.contains("AppLock.mayAuthorize(allows: fromProposal, choosesFullAccess: hasUnverifiedFullGrant)"))

    // 5. RequestAnswerer passes choosesFullAccess for botTargetAccess, botChange, routineChange
    let answerer = try read("YuyuCode/Requests/RequestAnswerer.swift")
    #expect(answerer.contains("AppLock.mayAuthorize(allows: allows, choosesFullAccess: choosesFullAccess)"))
    let answererBotChange = try slice(answerer, from: "func botChange(", to: "func botTargetAccess(")
    #expect(answererBotChange.contains("choosesFullAccess: decision == .confirm && grantsFullAccess"))
    let answererBotTarget = try slice(answerer, from: "func botTargetAccess(", to: "func botSshAccess(")
    #expect(answererBotTarget.contains("choosesFullAccess: decision != .decline && level == .full"))
    let answererBotSsh = try slice(answerer, from: "func botSshAccess(", to: "func sshAccess(")
    #expect(answererBotSsh.contains("choosesFullAccess: decision != .decline && level == .exec"))
    let answererRoutine = try slice(answerer, from: "func routineChange(", to: "func projectHooks(")
    #expect(answererRoutine.contains("choosesFullAccess: decision == .confirm && grantsFullAccess"))

    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    #expect(choices.contains("grantsFullAccess: e.grantsFullAccess"))

    // 6. SessionModel checks choosesFullAccess for botChange and routineChange
    let sessionModel = try read("YuyuCode/App/SessionModel.swift")
    let smBotChange = try slice(sessionModel, from: "func answerBotChange(", to: "func answerRoutineChange(")
    #expect(smBotChange.contains("AppLock.mayAuthorize(allows: true, choosesFullAccess: grantsFullAccess)"))
    let smRoutine = try slice(sessionModel, from: "func answerRoutineChange(", to: "func genUiSaveState(")
    #expect(smRoutine.contains("AppLock.mayAuthorize(allows: true, choosesFullAccess: grantsFullAccess)"))

    // 7. BotTargetAccessCard checks both allow and full access in a single prompt
    let botCards = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let targetCard = try slice(botCards, from: "struct BotTargetAccessCard:", to: "struct BotTargetAccessLine:")
    #expect(targetCard.contains("let choosesFullAccess = chosenLevel == .full"))
    #expect(targetCard.contains("AppLock.mayAuthorize(allows: true, choosesFullAccess: choosesFullAccess)"))
  }

  @Test func questionTextReplyRequiresDeviceUnlockAndChecksAppLockBeforeSendingRPC() throws {
    let notifModel = try read("YuyuCode/Notifications/NotificationsModel.swift")
    let replyIdx = try #require(notifModel.range(of: "let replyText = UNTextInputNotificationAction"))
    let replySlice = String(notifModel[replyIdx.lowerBound...].prefix(320))
    #expect(replySlice.contains("options: [.authenticationRequired]"))
    #expect(!replySlice.contains("options: []"))

    let answers = try read("YuyuCode/Notifications/RequestAnswers.swift")
    let fnSlice = try slice(answers, from: "func answerQuestionText(", to: "func reply(")
    let guardIdx = try #require(fnSlice.range(of: "blocksExternalQuestionTextReply"))
    let rpcIdx = try #require(fnSlice.range(of: "respondToQuestions"))
    #expect(guardIdx.lowerBound < rpcIdx.lowerBound)
    #expect(fnSlice.contains("AppLock.unlockKey"))
    #expect(fnSlice.contains("AppLock.allowKey"))
  }

  @Test func increasingAppLockDelayInLockViewRequiresAuthentication() throws {
    let lockView = try read("YuyuCode/Settings/LockView.swift")
    let listIdx = try #require(lockView.range(of: "ForEach(AppLock.delays"))
    let listSlice = String(lockView[listIdx.lowerBound...].prefix(300))
    #expect(listSlice.contains("selectDelay(seconds)"))
    #expect(!listSlice.contains("delay = seconds"))
    let fnIdx = try #require(lockView.range(of: "private func selectDelay("))
    let fnSlice = String(lockView[fnIdx.lowerBound...].prefix(700))
    #expect(fnSlice.contains("AppLockState.resolveProtectedDelayChange"))
    #expect(fnSlice.contains("AppLock.mayTurnOff(reason:"))
  }

  @Test func messageBotIntentChecksAppLockBeforeSending() throws {
    let source = try read("YuyuCode/Intents/BotIntents.swift")
    let fn = try slice(source, from: "static func message(", to: "static func start(")
    let guardIdx = try #require(fn.range(of: "AppLockState.blocksExternalQuestionTextReply"))
    let lockedIdx = try #require(fn.range(of: "throw Failure.locked"))
    let doIdx = try #require(fn.range(of: "do {"))
    let sendIdx = try #require(fn.range(of: "BackgroundResponder.sendMessage"))
    #expect(guardIdx.lowerBound < lockedIdx.lowerBound)
    #expect(lockedIdx.lowerBound < doIdx.lowerBound)
    #expect(doIdx.lowerBound < sendIdx.lowerBound)
    #expect(fn.contains("AppLock.unlockKey"))
    #expect(fn.contains("AppLock.allowKey"))
  }

  @Test func startSessionIntentChecksAppLockBeforeSending() throws {
    let source = try read("YuyuCode/Intents/BotIntents.swift")
    let fn = try slice(source, from: "static func start(", to: "private static func signingId(")
    let guardIdx = try #require(fn.range(of: "AppLockState.blocksExternalQuestionTextReply"))
    let lockedIdx = try #require(fn.range(of: "throw Failure.locked"))
    let doIdx = try #require(fn.range(of: "do {"))
    let sendIdx = try #require(fn.range(of: "BackgroundResponder.sendMessage"))
    #expect(guardIdx.lowerBound < lockedIdx.lowerBound)
    #expect(lockedIdx.lowerBound < doIdx.lowerBound)
    #expect(doIdx.lowerBound < sendIdx.lowerBound)
    #expect(fn.contains("AppLock.unlockKey"))
    #expect(fn.contains("AppLock.allowKey"))
  }

  @Test func readOnlyShortcutIntentsHideDetailsWhenAppLockIsEnabled() throws {
    let botIntents = try read("YuyuCode/Intents/BotIntents.swift")
    let projectIntent = try slice(botIntents, from: "struct ProjectSessionsIntent:", to: "enum HostActions")
    #expect(projectIntent.contains("AppLockState.hidesExternalShortcutDetails"))
    #expect(projectIntent.contains("AppLockState.lockedShortcutDialog"))
    #expect(projectIntent.contains("AppLock.unlockKey"))
    #expect(projectIntent.contains("hidesDetails: hidesDetails"))

    let shortcuts = try read("YuyuCode/Intents/YuyuCodeAppShortcuts.swift")
    let needsIntent = try slice(shortcuts, from: "struct WhatNeedsMeIntent:", to: "struct NewSessionIntent:")
    #expect(needsIntent.contains("AppLockState.hidesExternalShortcutDetails"))
    #expect(needsIntent.contains("AppLockState.lockedShortcutDialog"))
    #expect(needsIntent.contains("AppLock.unlockKey"))
    #expect(needsIntent.contains("hidesDetails: hidesDetails"))

    let snippets = try read("YuyuCode/Intents/SiriSnippetViews.swift")
    let projectSnippet = try slice(snippets, from: "struct ProjectSnippetView:", to: "struct NeedsSnippetView:")
    #expect(projectSnippet.contains("var hidesDetails = false"))
    #expect(projectSnippet.contains("if hidesDetails"))
    let needsSnippet = try slice(snippets, from: "struct NeedsSnippetView:", to: "private struct SnippetRow:")
    #expect(needsSnippet.contains("var hidesDetails = false"))
    #expect(needsSnippet.contains("hidesDetails ? []"))
  }

  @Test func looseningHostAndBotSettingsRequiresFullAccessVerification() throws {
    let permissions = try read("YuyuCode/Hosts/PermissionsPage.swift")
    let agentsFn = try slice(permissions, from: "private func agents(", to: "private var computerUse:")
    #expect(agentsFn.contains("bind(strict, permissiveValue: false)"))
    #expect(agentsFn.contains("bind(settings.effectiveComputerUse.enabled, permissiveValue: true)"))
    #expect(agentsFn.contains("bind(passwords, permissiveValue: true)"))
    let bindFn = try slice(permissions, from: "private func bind(", to: "// MARK: Always allowed")
    let checkIdx = try #require(bindFn.range(of: "AppLockState.requiresFullAccessVerificationForToggle"))
    let authIdx = try #require(bindFn.range(of: "AppLock.mayChooseFullAccess()"))
    let updateIdx = try #require(bindFn.range(of: "admin.update(patch(on))"))
    #expect(checkIdx.lowerBound < authIdx.lowerBound)
    #expect(authIdx.lowerBound < updateIdx.lowerBound)
    #expect(bindFn.contains("verifying = true"))
    #expect(bindFn.contains("defer { verifying = false }"))

    let agentPage = try read("YuyuCode/Hosts/AgentPage.swift")
    let sessions = try slice(agentPage, from: "private func newSessions(", to: "private func modeName(")
    #expect(sessions.contains("admin.settings != nil && !modeChoices(agent).isEmpty"))
    let modeItems = try slice(agentPage, from: "private func modeItems(", to: "private func modeChoices(")
    let modeAuthIdx = try #require(modeItems.range(of: "AppLock.mayChooseFullAccess()"))
    let modeChooseIdx = try #require(modeItems.range(of: "choose(choice.value)"))
    #expect(modeAuthIdx.lowerBound < modeChooseIdx.lowerBound)

    let botAccess = try read("YuyuCode/Bots/BotAccessPages.swift")
    let serversPage = try slice(botAccess, from: "struct BotServersPage:", to: "private struct BotAddServersDrawer:")
    let sshAuthIdx = try #require(serversPage.range(of: "AppLock.mayChooseFullAccess()"))
    let sshExecIdx = try #require(serversPage.range(of: "grant.withSshLevel(.exec)"))
    #expect(sshAuthIdx.lowerBound < sshExecIdx.lowerBound)

    let addServers = try slice(botAccess, from: "private struct BotAddServersDrawer:", to: "struct BotWorkspacePage:")
    let addAuthIdx = try #require(addServers.range(of: "AppLock.mayChooseFullAccess()"))
    let addExecIdx = try #require(addServers.range(of: "level: .exec"))
    #expect(addAuthIdx.lowerBound < addExecIdx.lowerBound)
  }

  @Test("App Lock covers sharing")
  func appLockCoversShareSheet() throws {
    let view = try read("YuyuShare/ShareView.swift")
    #expect(view.contains(".NSExtensionHostDidEnterBackground"))
    #expect(!view.contains(".NSExtensionHostWillResignActive"))
    #expect(view.contains("model?.enterBackground("))
    #expect(view.contains("model?.enterForeground("))
    #expect(view.contains("model.renewAccess("))
    let app = try read("YuyuCode/App/AppLock.swift")
    #expect(try slice(app, from: "ShareSheetAccess.publish(", to: "catch").contains("delaySeconds:"))
  }

  @Test("App Lock covers sharing", arguments: ["receiveShares", "flushOfflineBotShares", "performBotShareSend"])
  func appLockCoversSharing(_ entry: String) throws {
    let source = try read("YuyuCode/AppGroup/SharedInbox.swift")
    let body = try slice(source, from: "func \(entry)(", to: "let store = PendingShareStore.appGroup")
    #expect(body.contains("guard lock.canProcessShares"))
    if let read = body.range(of: "PendingShareStore.appGroup") {
      #expect(body[..<read.lowerBound].contains("canPlace(share, on: host)"))
    }
    if entry == "performBotShareSend" {
      let reconnect = try slice(body, from: "defer {", to: "PendingShareStore.appGroup?.entry")
      #expect(reconnect.contains("canPlace(share, on: host)"))
      let identity = try slice(source, from: "private var shareIdentityReady:", to: "func canPlace(")
      #expect(identity.contains("lock.canProcessShares"))
      let placement = try slice(source, from: "func canPlace(", to: "func draftSharesForEmptyBot(")
      #expect(placement.contains("shareIdentityReady"))
    }
  }

  @Test("App Lock covers sharing")
  func appLockCoversSharing() throws {
    let root = try read("YuyuCode/YuyuCodeApp.swift")
    let foreground = try slice(root, from: ".onChange(of: scenePhase,", to: "app.scenePhaseChanged(")
    #expect(foreground.contains("app.lock.sceneChanged("))
    let controller = try read("YuyuShare/ShareViewController.swift")
    let view = try read("YuyuShare/ShareView.swift")
    let beforeReading = try slice(controller + view, from: "import ", to: "AppGroupFile.shareChoices(")
    #expect(beforeReading.contains("ShareSheetAccess.authorize("))
    let save = try slice(try read("YuyuShare/ShareModel.swift"), from: "func save(", to: "store.add(")
    #expect(save.contains("access.isValid"))

    let inbox = try read("YuyuCode/AppGroup/SharedInbox.swift")
    let readBack = try slice(inbox, from: "store.pendingEntries().filter(\\.progressReadable)", to: "place(pending")
    #expect(readBack.contains("lock.canProcessShares"))
    let upload = try slice(inbox, from: "AttachmentFile.readBoundedBytes(at: url)", to: "host.client.addAttachment(")
    #expect(upload.contains("lock.canProcessShares"))
    #expect(upload.contains("guard !Task.isCancelled, currentTarget(sendingShare) != nil"))
    let send = try slice(inbox, from: "host.client.addAttachment(", to: "sendDispatched = true")
    #expect(send.contains("lock.canProcessShares"))
    #expect(send.contains("guard !Task.isCancelled, let destination = currentTarget(sendingShare)"))

    let responder = try read("YuyuCode/Notifications/BackgroundResponder.swift")
    let message = try slice(responder, from: "client.checkSend(", to: "went.mark()")
    #expect(message.contains("AppLock.checkExternal"))
    let answers = try read("YuyuCode/Notifications/RequestAnswers.swift")
    let allow = try slice(answers, from: "PushNotice.checkNotificationAllow(", to: "client.respondToPermission(")
    #expect(allow.contains("AppLock.checkExternal"))
    for entry in ["func answerOption(", "func answerQuestionText("] {
      let answer = try slice(answers, from: entry, to: "client.respondToQuestions(")
      let dispatch = try slice(answer, from: "BackgroundResponder.withHostClient(")
      #expect(dispatch.contains("AppLock.checkExternal"))
    }
  }
}
