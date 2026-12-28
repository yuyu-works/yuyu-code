import SwiftUI
import UserNotifications
import WidgetKit
import YuyuKit
import os

private nonisolated struct InlineApprovalRejected: Error, Sendable {}

private func pendingEntries(_ client: HostClient, _ sessionId: String) async throws -> [ThreadEntry] {
  do {
    let open = try await client.requests(sessionId)
    return open.entries.map { ThreadEntry(json: $0) }
  } catch let error as HostRequestError where error.unknownMethod {
    let snapshot = try await client.snapshot(sessionId)
    return try ThreadState(snapshot: snapshot).entries
  }
}

extension NotificationsModel {
  /// How long an answer from a notification or Live Activity may take, within iOS's background budget.
  private static let answerLimit: Duration = .seconds(20)
  /// Duration for which the optimistic confirmation feedback stays visible before transitioning.
  private static let feedbackHold: Duration = .milliseconds(1200)

  /// Answers a request from its notification, Live Activity, or Home Screen widget in the
  /// background without blocking on SwiftUI scene attachment. Immediately renders a brief
  /// optimistic confirmation state on the Live Activity before settling to the next item or ending.
  func answer(_ notice: PushNotice, allow: Bool) async {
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

    let feedbackShownAt = ContinuousClock.now
    let previousCount = await showFeedbackIfActive(
      notice: notice,
      tone: allow ? "allow" : "deny",
      heading: allow ? String(localized: "Allowed once") : String(localized: "Denied"),
      pill: String(localized: "Sending…"))

    do {
      try await BackgroundResponder.withHostClient(
        for: target.get(), timeout: Self.answerLimit
      ) { client, _ in
        if allow {
          let liveEntries = try await pendingEntries(client, sessionId)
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
          try await AppLock.checkExternal()
        }
        // A request refresh can still return its result after the answer timed out.
        try Task.checkCancellation()
        try await client.respondToPermission(sessionId, requestId: requestId, optionId: optionId)
      }
      await showFeedbackIfActive(
        notice: notice,
        tone: allow ? "allow" : "deny",
        heading: allow ? String(localized: "Allowed once") : String(localized: "Denied"),
        pill: String(localized: "Sent"))
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: feedbackShownAt, previousWaitingCount: previousCount)
    } catch is InlineApprovalRejected, is AppLock.ExternalActionLocked {
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    } catch let error as HostRequestError where error.code == "not_found" {
      // Answered elsewhere, or ended, meanwhile: nothing waits for this answer any more.
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: feedbackShownAt, previousWaitingCount: previousCount)
    } catch {
      Logger.notifications.error("Could not answer a request from its notification: \(error.localizedDescription)")
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(
        notice, because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."))
    }
  }

  /// Silently submits a Live Activity or Lock Screen quick option (single-select question index or
  /// permission optionId) without opening the app or waiting for a SwiftUI scene.
  func answerOption(_ notice: PushNotice, optionId: String, isQuestion: Bool, allows: Bool) async {
    guard let sessionId = notice.sessionId, let requestId = notice.requestId else { return }
    // When App Lock or approval lock is enabled, block allowing permissions outside the app while
    // still permitting Deny; also block question choice taps when App Lock is enabled.
    let appLockEnabled = UserDefaults.standard.bool(forKey: AppLock.unlockKey)
    let blocked =
      isQuestion
      ? AppLockState.blocksExternalQuestionOption(appLockEnabled: appLockEnabled)
      : AppLockState.blocksExternalPermissionAnswer(
        allow: allows,
        appLockEnabled: appLockEnabled,
        requireBeforeAllowing: UserDefaults.standard.bool(forKey: AppLock.allowKey))
    if blocked {
      return await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    }
    let choiceIndex: Int? = isQuestion ? Int(optionId) : nil
    if isQuestion && (choiceIndex == nil || choiceIndex! < 0) { return }

    let action: NotificationAnswerScope.Action = isQuestion ? .choice : .permission(allow: allows)
    let target = Result { try BackgroundResponder.Answer(notice.host, in: self, action: action) }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Answer a quick option")
    defer { UIApplication.shared.endBackgroundTask(background) }

    let tone = isQuestion ? "option" : (allows ? "allow" : "deny")
    let heading =
      isQuestion
      ? String(localized: "Choice sent")
      : (allows ? String(localized: "Allowed") : String(localized: "Denied"))
    let feedbackShownAt = ContinuousClock.now
    let previousCount = await showFeedbackIfActive(
      notice: notice, tone: tone, heading: heading, pill: String(localized: "Sending…"))

    do {
      try await BackgroundResponder.withHostClient(
        for: target.get(), timeout: Self.answerLimit
      ) { client, _ in
        if isQuestion || allows { try await AppLock.checkExternal(questionOption: isQuestion) }
        try Task.checkCancellation()
        if let choiceIndex {
          try await client.respondToQuestions(
            sessionId, requestId: requestId, answers: [QuestionAnswer(question: 0, choices: [choiceIndex])])
        } else {
          if allows {
            let entries = try await pendingEntries(client, sessionId)
            guard PushNotice.checkNotificationAllow(entries: entries, requestId: requestId) == .allow else {
              throw InlineApprovalRejected()
            }
            try await AppLock.checkExternal()
          }
          try await client.respondToPermission(sessionId, requestId: requestId, optionId: optionId)
        }
      }
      await showFeedbackIfActive(
        notice: notice, tone: tone, heading: heading, pill: String(localized: "Sent"))
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: feedbackShownAt, previousWaitingCount: previousCount)
    } catch is InlineApprovalRejected, is AppLock.ExternalActionLocked {
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    } catch let error as HostRequestError where error.code == "not_found" {
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: feedbackShownAt, previousWaitingCount: previousCount)
    } catch {
      Logger.notifications.error("Could not answer a quick option: \(error.localizedDescription)")
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(
        notice, because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."))
    }
  }

  /// Submits a typed inline notification reply as the custom ("Something else") answer to a
  /// waiting question without opening the app or waiting for a SwiftUI scene.
  func answerQuestionText(_ notice: PushNotice, text: String) async {
    guard let sessionId = notice.sessionId, let requestId = notice.requestId,
      let answer = PushNotice.questionTextAnswer(from: text)
    else { return }
    if AppLockState.blocksExternalQuestionTextReply(
      appLockEnabled: UserDefaults.standard.bool(forKey: AppLock.unlockKey),
      requireBeforeAllowing: UserDefaults.standard.bool(forKey: AppLock.allowKey)
    ) {
      return await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    }
    let target = Result { try BackgroundResponder.Answer(notice.host, in: self, action: .text) }
    let background = UIApplication.shared.beginBackgroundTask(withName: "Reply to a question")
    defer { UIApplication.shared.endBackgroundTask(background) }

    let heading = String(localized: "Answer sent")
    let feedbackShownAt = ContinuousClock.now
    let previousCount = await showFeedbackIfActive(
      notice: notice, tone: "option", heading: heading, pill: String(localized: "Sending…"))

    do {
      try await BackgroundResponder.withHostClient(
        for: target.get(), timeout: Self.answerLimit
      ) { client, _ in
        try await AppLock.checkExternal()
        try Task.checkCancellation()
        try await client.respondToQuestions(sessionId, requestId: requestId, answers: [answer])
      }
      await showFeedbackIfActive(
        notice: notice, tone: "option", heading: heading, pill: String(localized: "Sent"))
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: feedbackShownAt, previousWaitingCount: previousCount)
    } catch is AppLock.ExternalActionLocked {
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(notice, because: String(localized: "Open Kettu to allow this request."))
    } catch let error as HostRequestError where error.code == "not_found" {
      await finishAnswered(
        notice, sessionId: sessionId, feedbackShownAt: feedbackShownAt, previousWaitingCount: previousCount)
    } catch {
      Logger.notifications.error("Could not send inline question reply: \(error.localizedDescription)")
      syncLiveActivitiesNow(force: true)
      await couldNotAnswer(
        notice, because: String(localized: "\(notice.hostName) didn't get your answer. Open the request to answer it."))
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
    let background = UIApplication.shared.beginBackgroundTask(withName: "Reply to a Bot")
    defer { UIApplication.shared.endBackgroundTask(background) }
    do {
      try await BackgroundResponder.sendMessage(
        signingHostId: notice.host, app: app, timeout: Self.answerLimit, to: sessionId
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
          because: String(
            localized: "\(notice.hostName) didn't answer. Look in the chat before you send it again. You wrote: \(text)"
          ))
      }
      await couldNotAnswer(
        notice, title: String(localized: "Your reply wasn't sent"),
        because: String(localized: "\(notice.hostName) didn't get it. You wrote: \(text)"))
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
    if let liveHost = host(signedAs: notice.host), liveHost.state == .connected, states[liveHost.id] != nil {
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
      ) { _, channel in
        guard let channel else { return }
        let current = try await channel.notifications()
        var list = current.choices.muted.filter { $0 != sessionId }
        list.append(sessionId)
        _ = try await channel.setNotifications(NotificationsUpdate(muted: list))
      }
      await removeDelivered(host: notice.host, sessionId: sessionId)
      syncLiveActivitiesNow(force: true)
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
    notice: PushNotice, tone: String, heading: String, pill: String
  ) async -> Int {
    guard activities.hasActive else { return 0 }
    return await activities.showOptimisticFeedback(
      signingHostId: notice.host,
      hostName: notice.hostName,
      agentId: notice.agentId,
      tone: tone,
      heading: heading,
      pill: pill)
  }

  /// Cleans up delivered notifications, holds the optimistic confirmation briefly, then advances
  /// or ends the Live Activity and reloads Home Screen widgets.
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

    let elapsed = ContinuousClock.now - feedbackShownAt
    if elapsed < Self.feedbackHold {
      try? await Task.sleep(for: Self.feedbackHold - elapsed)
    }

    if app != nil {
      syncLiveActivitiesNow(force: true)
    } else if previousWaitingCount <= 1 {
      // Cold background wake for the last pending request: dismiss the island cleanly instead of
      // leaving the optimistic confirmation card hanging until APNs arrives.
      await activities.dismissCurrent(dismissKey: nil)
    }
  }

  private func couldNotAnswer(
    _ notice: PushNotice, title: String = String(localized: "Your answer wasn't sent"), because text: String
  ) async {
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = text
    content.sound = .default
    content.threadIdentifier = "\(notice.host):\(notice.sessionId ?? "")"
    // Tapping it opens the request; it offers no answers itself.
    var opened = notice
    opened.allow = nil
    opened.deny = nil
    opened.quickOptionIds = nil
    opened.allowsTextReply = nil
    content.userInfo = opened.userInfo
    let request = UNNotificationRequest(identifier: notice.tag, content: content, trigger: nil)
    try? await UNUserNotificationCenter.current().add(request)
  }

  /// 打开通知对应的目标页面：按会话归属合成返回栈，套餐限额与例行任务暂停切至对应 Tab。
  func open(_ notice: PushNotice) async {
    let app = await attachedApp()
    guard let host = host(signedAs: notice.host) else { return }
    switch notice.kind {
    case .deviceRequest:
      // Its sheet shows by itself while it still waits.
      return app.pairingRequests.bringForward(host.id)
    case .deviceJoined:
      app.popToRoot()
      return app.open(.host(host.id))
    case .subscriptionExpiry:
      guard YuyuBrand.SUBSCRIPTION_DATES else { return }
      if let id = notice.agentId {
        app.popToRoot()
        app.open(.manage(host.id, .agent(id)))
      } else {
        app.openExternalUsage(hostId: host.id)
      }
      return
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
