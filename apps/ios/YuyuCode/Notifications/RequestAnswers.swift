import SwiftUI
import UserNotifications
import WidgetKit
import YuyuKit
import os

private nonisolated struct InlineApprovalRejected: Error, Sendable {}

extension NotificationsModel {
  /// How long an answer from a notification or Live Activity may take, within iOS's background budget.
  private static let answerLimit: Duration = .seconds(20)
  /// Duration for which the optimistic confirmation feedback stays visible before transitioning.
  private static let feedbackHold: Duration = .milliseconds(1200)

  /// Answers a request from its notification, Live Activity, or Home Screen widget in the
  /// background without blocking on SwiftUI scene attachment. Shows a neutral sending state while
  /// the request is in flight and displays the outcome only after the computer accepts it, or
  /// "Already answered or withdrawn" if the request is no longer waiting.
  func answer(_ notice: PushNotice, allow: Bool, fromNotification: Bool = false) async {
    guard let sessionId = notice.sessionId, let requestId = notice.requestId,
      let optionId = allow ? notice.allow : notice.deny
    else { return }
    // A stale notification or widget may still offer Allow; when App Lock or approval lock is
    // enabled only the app can allow. Deny is never blocked.
    if AppLockState.blocksExternalPermissionAnswer(
      allow: allow,
      appLockEnabled: UserDefaults.standard.bool(forKey: AppLock.unlockKey),
      requireBeforeAllowing: UserDefaults.standard.bool(forKey: AppLock.allowKey)
    ) {
      return await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    }
    let revalidateWidget = allow && notice.tag.hasPrefix("widget:")
    let sessionFolder = host(signedAs: notice.host)?.summary(sessionId)?.projectPath
    let target = Result { try BackgroundResponder.Answer(notice.host, in: self, action: .permission(allow: allow)) }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Answer a request")
    defer { UIApplication.shared.endBackgroundTask(background) }

    let action: LiveActivityAnswerAction = allow ? .allowOnce : .deny
    let previousCount = await showFeedbackIfActive(
      notice: notice, display: LiveActivityAnswerDisplay.display(for: action, phase: .sending))
    let hadActiveLiveActivity = previousCount > 0

    do {
      try await BackgroundResponder.withHostClient(
        for: target.get(), timeout: Self.answerLimit
      ) { client, _, checkHost in
        if allow {
          let liveEntries = try await InlineRequest.entries(client, sessionId)
          try InlineRequest.checkAllow(
            notice, entries: liveEntries, folder: sessionFolder, option: optionId, widget: revalidateWidget)
          if revalidateWidget {
            switch SessionsSnapshot.Row.revalidateWidgetAllow(
              entries: liveEntries,
              requestId: requestId,
              optionId: optionId,
              folder: sessionFolder,
              blockInlineAllow: false
            ) {
            case .allowed:
              break
            case .notFound:
              throw HostRequestError(code: "not_found", message: "")
            case .rejected:
              throw InlineApprovalRejected()
            }
          } else {
            switch PushNotice.checkNotificationAllow(entries: liveEntries, requestId: requestId) {
            case .allow:
              break
            case .notFound:
              throw HostRequestError(code: "not_found", message: "")
            case .rejectCommandContext:
              throw InlineApprovalRejected()
            case .rejectUnshownBotWorkEdit:
              throw InlineApprovalRejected()
            }
          }
        }
        try await checkHost()
        if allow { try await AppLock.checkExternal() }
        try Task.checkCancellation()
        try await client.respondToPermission(sessionId, requestId: requestId, optionId: optionId)
      }
      await showFeedbackIfActive(
        notice: notice,
        display: LiveActivityAnswerDisplay.display(for: action, phase: .accepted),
        previousWaitingCount: hadActiveLiveActivity ? previousCount : nil)
      let outcomeShownAt = ContinuousClock.now
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: outcomeShownAt, previousWaitingCount: previousCount)
    } catch is InlineApprovalRejected, is AppLock.ExternalActionLocked {
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    } catch let error as HostRequestError where error.isRequestGone {
      host(signedAs: notice.host)?.requestsMayDiffer(sessionId)
      await showFeedbackIfActive(
        notice: notice,
        display: LiveActivityAnswerDisplay.display(for: action, phase: .gone),
        previousWaitingCount: hadActiveLiveActivity ? previousCount : nil)
      let goneShownAt = ContinuousClock.now
      if LiveActivityAnswerDisplay.shouldNotifyGone(
        fromNotification: fromNotification, hadActiveLiveActivity: hadActiveLiveActivity)
      {
        await couldNotAnswer(
          notice, title: String(localized: "Already answered or withdrawn"),
          because: String(localized: "This request was already answered or withdrawn."))
      }
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: goneShownAt, previousWaitingCount: previousCount)
    } catch {
      Logger.notifications.error("Could not answer a request from its notification: \(error.localizedDescription)")
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(
        notice, because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."))
    }
  }

  /// Silently submits a Live Activity or Lock Screen quick option (single-select question index or
  /// permission optionId) without opening the app or waiting for a SwiftUI scene.
  func answerOption(
    _ notice: PushNotice, optionId: String, isQuestion: Bool, allows: Bool, fromNotification: Bool = false
  ) async {
    guard let sessionId = notice.sessionId, let requestId = notice.requestId else { return }
    // Older cards can carry a permission option. Require the notice's own id and run the
    // same live approval checks as a tap on Allow or Deny.
    if !isQuestion {
      guard optionId == (allows ? notice.allow : notice.deny) else { return }
      return await answer(notice, allow: allows, fromNotification: fromNotification)
    }
    if AppLockState.blocksExternalQuestionOption(
      appLockEnabled: UserDefaults.standard.bool(forKey: AppLock.unlockKey))
    {
      return await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    }
    guard let choiceIndex = Int(optionId), choiceIndex >= 0 else { return }

    let target = Result { try BackgroundResponder.Answer(notice.host, in: self, action: .choice) }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Answer a quick option")
    defer { UIApplication.shared.endBackgroundTask(background) }

    let action: LiveActivityAnswerAction = .questionChoice
    let previousCount = await showFeedbackIfActive(
      notice: notice, display: LiveActivityAnswerDisplay.display(for: action, phase: .sending))
    let hadActiveLiveActivity = previousCount > 0

    do {
      try await BackgroundResponder.withHostClient(
        for: target.get(), timeout: Self.answerLimit
      ) { client, _, checkHost in
        try await InlineRequest.checkQuestion(notice, client, choice: choiceIndex)
        try await checkHost()
        try await AppLock.checkExternal(questionOption: true)
        try Task.checkCancellation()
        try await client.respondToQuestions(
          sessionId, requestId: requestId, answers: [QuestionAnswer(question: 0, choices: [choiceIndex])])
      }
      await showFeedbackIfActive(
        notice: notice,
        display: LiveActivityAnswerDisplay.display(for: action, phase: .accepted),
        previousWaitingCount: hadActiveLiveActivity ? previousCount : nil)
      let outcomeShownAt = ContinuousClock.now
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: outcomeShownAt, previousWaitingCount: previousCount)
    } catch is InlineApprovalRejected, is AppLock.ExternalActionLocked {
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    } catch let error as HostRequestError where error.isRequestGone {
      host(signedAs: notice.host)?.requestsMayDiffer(sessionId)
      await showFeedbackIfActive(
        notice: notice,
        display: LiveActivityAnswerDisplay.display(for: action, phase: .gone),
        previousWaitingCount: hadActiveLiveActivity ? previousCount : nil)
      let goneShownAt = ContinuousClock.now
      if LiveActivityAnswerDisplay.shouldNotifyGone(
        fromNotification: fromNotification, hadActiveLiveActivity: hadActiveLiveActivity)
      {
        await couldNotAnswer(
          notice, title: String(localized: "Already answered or withdrawn"),
          because: String(localized: "This request was already answered or withdrawn."))
      }
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: goneShownAt, previousWaitingCount: previousCount)
    } catch {
      Logger.notifications.error("Could not answer a quick option: \(error.localizedDescription)")
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(
        notice, because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."))
    }
  }

  /// Submits a typed inline notification reply as the custom ("Something else") answer to a
  /// waiting question without opening the app or waiting for a SwiftUI scene. An answer that wasn't
  /// used leaves a notification that keeps what was typed.
  func answerQuestionText(_ notice: PushNotice, text: String) async {
    guard let sessionId = notice.sessionId, let requestId = notice.requestId,
      let answer = PushNotice.questionTextAnswer(from: text), let typed = answer.text
    else { return }
    if AppLockState.blocksExternalQuestionTextReply(
      appLockEnabled: UserDefaults.standard.bool(forKey: AppLock.unlockKey),
      requireBeforeAllowing: UserDefaults.standard.bool(forKey: AppLock.allowKey)
    ) {
      return await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    }
    var owner: PushNotice.ReplyOwner?
    let target = Result {
      try BackgroundResponder.Answer(notice.host, in: self, action: .text) { owner = $0 }
    }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Reply to a question")
    defer { UIApplication.shared.endBackgroundTask(background) }

    let previousCount = await showFeedbackIfActive(
      notice: notice, display: LiveActivityAnswerDisplay.display(for: .questionText, phase: .sending))
    let hadActiveLiveActivity = previousCount > 0

    do {
      try await BackgroundResponder.withHostClient(
        for: target.get(), timeout: Self.answerLimit
      ) { client, _, checkHost in
        try await InlineRequest.checkQuestion(notice, client)
        try await checkHost()
        try await AppLock.checkExternal()
        try Task.checkCancellation()
        try await client.respondToQuestions(sessionId, requestId: requestId, answers: [answer])
      }
      await showFeedbackIfActive(
        notice: notice,
        display: LiveActivityAnswerDisplay.display(for: .questionText, phase: .accepted),
        previousWaitingCount: hadActiveLiveActivity ? previousCount : nil)
      let outcomeShownAt = ContinuousClock.now
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: outcomeShownAt, previousWaitingCount: previousCount)
    } catch is InlineApprovalRejected, is AppLock.ExternalActionLocked {
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(
        notice, because: String(localized: "Open Kettu to allow this request."), typed: typed, owner: owner)
    } catch let error as HostRequestError where error.isRequestGone {
      host(signedAs: notice.host)?.requestsMayDiffer(sessionId)
      await showFeedbackIfActive(
        notice: notice,
        display: LiveActivityAnswerDisplay.display(for: .questionText, phase: .gone),
        previousWaitingCount: hadActiveLiveActivity ? previousCount : nil)
      let goneShownAt = ContinuousClock.now
      await couldNotAnswer(
        notice, title: String(localized: "Already answered or withdrawn"),
        because: String(localized: "This request was already answered or withdrawn."),
        typed: typed, owner: owner)
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: goneShownAt, previousWaitingCount: previousCount)
    } catch {
      Logger.notifications.error("Could not send inline question reply: \(error.localizedDescription)")
      syncLiveActivitiesNow(force: true)
      await removeDelivered(tag: notice.tag)
      if PendingSend.mayHaveArrived(error) {
        return await couldNotAnswer(
          notice, title: String(localized: "Your answer may have arrived"),
          because: String(localized: "Check the conversation before you send it again.", table: "Yuyu"), typed: typed,
          owner: owner)
      }
      await couldNotAnswer(
        notice, because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."),
        typed: typed, owner: owner)
    }
  }

  /// Sends what was typed under a Bot's notification to that chat, behind a turn still running.
  func reply(_ notice: PushNotice, text: String) async {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let sessionId = notice.sessionId, !text.isEmpty else { return }
    if UserDefaults.standard.bool(forKey: AppLock.unlockKey) || UserDefaults.standard.bool(forKey: AppLock.allowKey) {
      return await couldNotAnswer(
        notice, title: String(localized: "Your reply wasn't sent"),
        because: String(localized: "Open Kettu to allow this request."))
    }
    let app = self.app
    var owner = app.flatMap { app in
      app.knownHosts.notificationHosts?.first(where: { $0.signingId == notice.host }).flatMap {
        BackgroundResponder.replyOwner($0, account: app.account)
      }
    }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Reply to a Bot")
    defer { UIApplication.shared.endBackgroundTask(background) }
    do {
      try await BackgroundResponder.sendMessage(
        signingHostId: notice.host, app: app, timeout: Self.answerLimit, to: sessionId,
        captureStandaloneOwner: { owner = $0 }
      ) { client, requestId in
        _ = try await client.queue(sessionId, content: [.text(text)], requestId: requestId)
      }
      await removeDelivered(tag: notice.tag)
    } catch is AppLock.ExternalActionLocked {
      await couldNotAnswer(
        notice, title: String(localized: "Your reply wasn't sent"),
        because: String(localized: "Open Kettu to allow this request."))
    } catch {
      Logger.notifications.error("Could not send a reply to a Bot: \(error.localizedDescription)")
      if PendingSend.mayHaveArrived(error) {
        return await couldNotAnswer(
          notice, title: String(localized: "Your reply may have arrived"),
          because: String(localized: "Check the conversation before you send it again.", table: "Yuyu"), typed: text,
          owner: owner)
      }
      await couldNotAnswer(
        notice, title: String(localized: "Your reply wasn't sent"),
        because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."),
        typed: text, owner: owner)
    }
  }

  /// Lets a Bot's notifications arrive silently for an hour. The phone does this by itself.
  func quietBot(_ notice: PushNotice) {
    guard let key = notice.botKey, let container = AppGroup.container else { return }
    let file = AppGroupFile.quietBots(in: container)
    var quiet = file.read() ?? QuietBots()
    quiet.quiet(key)
    do {
      try file.write(quiet)
    } catch {
      Logger.notifications.error("Could not mute a Bot: \(error.localizedDescription)")
    }
  }

  /// Mutes a session from a Lock Screen notification action without waiting for a SwiftUI scene.
  func muteFromNotification(_ notice: PushNotice) async {
    guard let sessionId = notice.sessionId else { return }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Mute session")
    defer { UIApplication.shared.endBackgroundTask(background) }
    if app?.foreground == true, let liveHost = host(signedAs: notice.host), liveHost.state == .connected,
      states[liveHost.id] != nil
    {
      do {
        try await setMuted(true, session: sessionId, on: liveHost)
        await removeDelivered(host: notice.host, sessionId: sessionId)
        syncLiveActivitiesNow(force: true)
        return
      } catch {
        Logger.notifications.error("Could not mute session on live host: \(error.localizedDescription)")
      }
    }
    do {
      try await BackgroundResponder.withHostClient(
        signingHostId: notice.host, app: app, timeout: Self.answerLimit
      ) { _, channel, checkHost in
        guard let channel else { return }
        let current = try await channel.notifications()
        var list = current.choices.muted.filter { $0 != sessionId }
        list.append(sessionId)
        try await checkHost()
        try Task.checkCancellation()
        _ = try await channel.setNotifications(NotificationsUpdate(muted: list))
      }
      await removeDelivered(host: notice.host, sessionId: sessionId)
      // From the background the card is the host's: the app's own lists may have what is over.
      if app?.foreground == true { syncLiveActivitiesNow(force: true) }
    } catch {
      Logger.notifications.error("Could not mute session from notification: \(error.localizedDescription)")
    }
  }

  /// Immediately dismisses the active Live Activity and suppresses re-showing the same terminal state.
  func dismissLiveActivity(dismissKey: String?) async {
    await activities.dismissCurrent(dismissKey: dismissKey)
  }

  @discardableResult
  private func showFeedbackIfActive(
    notice: PushNotice,
    display: LiveActivityAnswerDisplay,
    previousWaitingCount: Int? = nil
  ) async -> Int {
    guard activities.hasActive else { return 0 }
    let details = notice.feedbackDetails(
      showDetails: showDetails && !UserDefaults.standard.bool(forKey: AppLock.unlockKey))
    return await activities.showOptimisticFeedback(
      notice: notice,
      agentId: details.agentId,
      requestText: details.requestText,
      knownPreviousCount: previousWaitingCount,
      tone: display.tone.rawValue,
      heading: Self.localizedFeedbackText(display.headingKey),
      pill: display.pillKey.map(Self.localizedFeedbackText),
      showsRemainingSubnote: display.showsRemainingSubnote)
  }

  private static func localizedFeedbackText(_ key: String) -> String {
    switch key {
    case "Allowing…": String(localized: "Allowing…")
    case "Denying…": String(localized: "Denying…")
    case "Sending your answer…": String(localized: "Sending your answer…")
    case "Allowed once": String(localized: "Allowed once")
    case "Allowed": String(localized: "Allowed")
    case "Denied": String(localized: "Denied")
    case "Choice sent": String(localized: "Choice sent")
    case "Answer sent": String(localized: "Answer sent")
    case "Already answered or withdrawn": String(localized: "Already answered or withdrawn")
    case "Sent": String(localized: "Sent")
    default: key
    }
  }

  /// Cleans up delivered notifications, holds the settled feedback briefly when a Live Activity is
  /// showing it, then advances or ends the Live Activity and reloads Home Screen widgets.
  private func finishAnswered(
    _ notice: PushNotice,
    sessionId: String,
    feedbackShownAt: ContinuousClock.Instant,
    previousWaitingCount: Int
  ) async {
    await removeDelivered(tag: notice.tag)
    await removeDelivered(host: notice.host, sessionId: sessionId, kind: .permission)
    for kind in AppModel.sessionWidgets { WidgetCenter.shared.reloadTimelines(ofKind: kind) }
    ControlCenter.shared.reloadControls(ofKind: "sh.kettu.ios.control.requests")

    if previousWaitingCount > 0 {
      let elapsed = ContinuousClock.now - feedbackShownAt
      if elapsed < Self.feedbackHold {
        try? await Task.sleep(for: Self.feedbackHold - elapsed)
      }
    }

    if app?.foreground == true {
      syncLiveActivitiesNow(force: true)
    } else if previousWaitingCount == 1 {
      // In the background the app's own lists may still have the request, whose card would come back.
      // For the last pending request, dismiss the island cleanly instead of leaving the settled
      // feedback card hanging until APNs arrives.
      await activities.dismissCurrent(dismissKey: nil, ifAnswering: notice)
    }
  }

  private func couldNotAnswer(
    _ notice: PushNotice, title: String = String(localized: "Your answer wasn't sent"), because text: String,
    typed: String? = nil, owner: PushNotice.ReplyOwner? = nil
  ) async {
    // Tapping it opens the request; it offers no answers itself.
    let opened = notice.unanswered(typed: owner == nil ? nil : typed, owner: owner)
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = text
    content.sound = .default
    content.threadIdentifier = "\(notice.host):\(notice.sessionId ?? "")"
    content.userInfo = opened.userInfo
    let request = UNNotificationRequest(identifier: opened.unansweredId, content: content, trigger: nil)
    try? await UNUserNotificationCenter.current().add(request)
  }

  /// Opens what a notification is about. What was typed under it goes into the session's composer
  /// when nothing is there; else the notification, which iOS took away with the tap, comes back
  /// without a sound, as the text is nowhere else.
  func open(_ notice: PushNotice, from request: UNNotificationRequest) async {
    if request.trigger == nil, request.identifier == notice.unansweredId, notice.typed != nil,
      await !putInComposer(notice),
      let content = request.content.mutableCopy() as? UNMutableNotificationContent
    {
      content.sound = nil
      let back = UNNotificationRequest(identifier: request.identifier, content: content, trigger: nil)
      try? await UNUserNotificationCenter.current().add(back)
    }
    await open(notice)
  }

  /// Recheck ownership after scene attachment, immediately before touching the draft.
  private func putInComposer(_ notice: PushNotice) async -> Bool {
    let app = await attachedApp()
    guard !app.lock.locked, !app.lock.unlocking,
      let host = host(signedAs: notice.host),
      let known = app.knownHosts.notificationHosts?.first(where: { $0.id == host.id && $0.signingId == notice.host }),
      let text = notice.replyText(for: BackgroundResponder.replyOwner(known, account: app.account)),
      let sessionId = notice.sessionId
    else { return false }
    let model = host.session(sessionId)
    guard model.draft.isEmpty, !model.hasDraftContent
    else { return false }
    model.draft = text
    return true
  }

  private func openSubscription(_ notice: PushNotice) async {
    guard YuyuBrand.SUBSCRIPTION_DATES else { return }
    let tap = SubscriptionAlertTap()
    subscriptionTap = tap
    defer { if subscriptionTap === tap { subscriptionTap = nil } }
    let app = await attachedApp()
    guard let host = host(signedAs: notice.host) else { return }
    let owner = app.account.pairingAccount
    let store = app.knownHosts
    let destination = await tap.destination(
      for: notice, store: store, owner: owner,
      observeNavigation: {
        _ = app.section
        _ = app.paths
        _ = app.selection
        _ = app.hostFilter
        _ = app.newSession
        _ = app.pairing
        _ = app.remoteDesktop
        _ = app.teams.shown
        _ = app.teams.flow
      }
    ) { timeout in
      try await BackgroundResponder.withHostClient(signingHostId: notice.host, app: app, timeout: timeout) {
        client, _, checkHost in
        let profiles = try await SubscriptionAlertTap.profiles(from: client)
        try await checkHost()
        return profiles
      }
    }
    guard app.knownHosts === store, app.account.pairingAccount === owner, owner.isCurrent,
      self.host(signedAs: notice.host) === host
    else { return }
    switch destination {
    case .agent(let hostId, let agentId):
      app.popToRoot()
      app.open(.manage(hostId, .agent(agentId)))
    case .usage(let hostId):
      app.openExternalUsage(hostId: hostId)
    case nil: break
    }
  }

  /// 打开通知对应的目标页面：按会话归属合成返回栈，套餐限额与例行任务暂停切至对应 Tab。
  func open(_ notice: PushNotice) async {
    if notice.kind == .subscriptionExpiry { return await openSubscription(notice) }
    let app = await attachedApp()
    guard let host = host(signedAs: notice.host) else { return }
    switch notice.kind {
    case .deviceRequest:
      // Its sheet shows by itself while it still waits.
      return app.pairingRequests.bringForward(host.id)
    case .deviceJoined:
      app.popToRoot()
      return app.open(.host(host.id))
    case .planLimit:
      app.openExternalUsage(hostId: host.id)
      return
    default: break
    }
    guard let sessionId = notice.sessionId else {
      app.openExternalRoutines(hostId: host.id)
      return
    }
    let revealRequestId: String? =
      (notice.kind == .turnEnded || notice.kind == .error) ? notice.requestId : nil
    app.openExternalSession(
      hostId: host.id,
      sessionId: sessionId,
      regular: app.usesSplitSelection,
      hintRoutine: notice.kind == .routineEnded,
      revealRequestId: revealRequestId)
  }

  /// Opens the Bot deliverable conversation scrolled to the deliverable card, and pushes the
  /// primary artifact viewer directly on top when triggered by the "View artifact" action.
  func openDeliverableArtifact(_ notice: PushNotice) async {
    let app = await attachedApp()
    guard let host = host(signedAs: notice.host) else { return }
    if let sessionId = notice.sessionId {
      app.openExternalSession(
        hostId: host.id,
        sessionId: sessionId,
        regular: app.usesSplitSelection,
        hintRoutine: false,
        revealRequestId: notice.requestId)
    }
    if let primary = notice.primaryDeliverable,
      primary.kind == .artifact,
      let artifactId = primary.artifactId, !artifactId.isEmpty
    {
      let context: DeliverableArtifactContext? =
        host.supportsPersonalAgent
        ? DeliverableArtifactContext(
          sourceHostId: primary.hostId,
          sessionId: notice.sessionId,
          assistantBotId: notice.botId ?? host.personalBotId,
          title: primary.title,
          version: nil,
          kind: nil
        )
        : nil
      app.open(.artifact(hostId: host.id, id: artifactId, sheet: nil, place: nil, deliverable: context))
    }
  }
}

/// A card is a snapshot. Compare the actual text and the one-time choice as well as its ids
/// before dispatch. A new request can occupy exactly the same space on the Lock Screen.
private nonisolated enum InlineRequest {
  static func entries(_ client: HostClient, _ session: String) async throws -> [ThreadEntry] {
    do {
      let open = try await client.requests(session)
      return open.entries.map { ThreadEntry(json: $0) }
    } catch let error as HostRequestError where error.unknownMethod {
      try Task.checkCancellation()
      let snapshot = try await client.snapshot(session)
      return try ThreadState(snapshot: snapshot).entries
    }
  }

  private static func pending(_ notice: PushNotice, _ entries: [ThreadEntry]) throws -> ToolEntry {
    guard notice.kind == .permission, let id = notice.requestId, !id.isEmpty else { throw InlineApprovalRejected() }
    let matches = entries.compactMap { entry -> ToolEntry? in
      switch entry {
      case .tool(let tool) where tool.permissionResult == nil && tool.permission?.requestId == id:
        return tool
      case .botWorkRequest(let work) where work.waits && work.permission?.requestId == id:
        return work.syntheticToolEntry
      default: return nil
      }
    }
    guard let tool = matches.first else { throw HostRequestError(code: "not_found", message: "") }
    guard matches.count == 1 else { throw InlineApprovalRejected() }
    return tool
  }

  static func checkAllow(
    _ notice: PushNotice, entries: [ThreadEntry], folder: String?, option: String, widget: Bool
  ) throws {
    let tool = try pending(notice, entries)
    guard tool.commandInput == nil, let permission = tool.permission, permission.commandPreview == nil,
      permission.questions?.isEmpty != false,
      permission.plan == nil, permission.elicitation == nil,
      let selected = permission.options.first(where: { $0.id == option }),
      selected.kind == .allowOnce, !selected.choosesFullAccess,
      let shown = notice.requestText, PushNotice.allowsRemoteQuickApproval(shown)
    else { throw InlineApprovalRejected() }
    let line = AskedSubject(tool, folder: folder).line
    if widget {
      guard shown.utf8.elementsEqual(line.utf8) else { throw InlineApprovalRejected() }
    } else {
      guard LiveActivityShown.allowsLocalInlineApproval(for: tool, folder: folder) else {
        throw InlineApprovalRejected()
      }
      // Live Activity cards remove exactly this lead-in before drawing the command.
      let command = shown.hasPrefix("Run ") ? String(shown.dropFirst(4)) : shown
      guard command.utf8.elementsEqual(line.utf8) else { throw InlineApprovalRejected() }
    }
  }

  static func checkQuestion(_ notice: PushNotice, _ client: HostClient, choice: Int? = nil) async throws {
    guard let session = notice.sessionId, let shown = notice.requestText else { throw InlineApprovalRejected() }
    let live = try await entries(client, session)
    let tool = try pending(notice, live)
    guard let questions = tool.permission?.questions, questions.count == 1, let question = questions.first,
      !question.secret, !question.multiSelect, !shown.isEmpty, shown.utf8.elementsEqual(question.question.utf8),
      choice.map({ question.options.indices.contains($0) }) ?? question.allowsText
    else { throw InlineApprovalRejected() }
  }
}
