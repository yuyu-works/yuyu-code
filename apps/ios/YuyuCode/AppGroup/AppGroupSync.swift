import Observation
import WidgetKit
import YuyuKit
import os

private nonisolated struct NextChangeGate: Sendable {
  var continuation: CheckedContinuation<Void, Never>?
  var triggered = false
}

extension AppModel {
  /// Keeps what the widgets and the share extension read in the app group's container in step with
  /// the hosts' lists, for as long as the app runs.
  func syncAppGroup() async {
    guard let container = AppGroup.container else { return }
    #if DEBUG
      // The system gallery writes its own snapshots for the widgets.
      if SystemGallery.isOn { return }
    #endif
    // One writer keeps the account readings, spend and today's token count in the same snapshot.
    let pending = ObservedValue<WidgetUsage>()
    async let usage: Void = keepUsage(AppGroupFile.usage(in: container), pending: pending)
    async let choices: Void = keepShareChoices(AppGroupFile.shareChoices(in: container))
    async let sessions: Void = keepSessions(AppGroupFile.sessions(in: container))
    async let faces: Void = keepFaces(in: container)
    async let spend: Void = keepSpend(pending)
    _ = await (usage, choices, sessions, faces, spend)
  }

  nonisolated static func readFile<T: Codable & Sendable>(_ file: AppGroupFile<T>) async -> T? {
    await Task.detached(priority: .utility) { file.read() }.value
  }

  nonisolated static func writeFile<T: Codable & Sendable>(_ value: T, to file: AppGroupFile<T>) async throws {
    try await Task.detached(priority: .utility) { try file.write(value) }.value
  }

  private func keepUsage(_ file: AppGroupFile<UsageSnapshot>, pending: ObservedValue<WidgetUsage>) async {
    var written = await Self.readFile(file)
    while !Task.isCancelled {
      var snapshot = UsageSnapshot(hosts: usageReadings, previous: written)
      snapshot.hostNames = Dictionary(hosts.map { ($0.id, $0.displayName) }, uniquingKeysWith: { a, _ in a })
      snapshot.hostSystems = Dictionary(
        hosts.compactMap { host in host.info.system.map { (host.id, $0) } }, uniquingKeysWith: { a, _ in a })
      let accountsChanged = snapshot != written
      if let usage = pending.value {
        pending.value = nil
        usage.apply(to: &snapshot, harness: AgentMark.harness, name: LiveNames.agent, other: String(localized: "Other"))
      }
      if snapshot != written {
        do {
          try await Self.writeFile(snapshot, to: file)
          written = snapshot
          if accountsChanged {
            WidgetCenter.shared.reloadAllTimelines()
          } else {
            WidgetCenter.shared.reloadTimelines(ofKind: "usage")
          }
        } catch {
          Logger.appGroup.error("Could not write the widgets' snapshot: \(error.localizedDescription)")
        }
      }
      // A reading may have arrived while the file was being written.
      if pending.value != nil { continue }
      await nextChange {
        _ = pending.value
        _ = languageRevision
        _ = usageReadings
        _ = hosts.map(\.displayName)
      }
    }
  }

  private func keepShareChoices(_ file: AppGroupFile<ShareChoices>) async {
    var written = await Self.readFile(file)
    while !Task.isCancelled {
      let choices = ShareChoices(
        hosts: shareLists,
        previous: written,
        accountId: account.signedInId.value
      )
      if choices != written {
        do {
          try await Self.writeFile(choices, to: file)
          written = choices
        } catch {
          Logger.appGroup.error("Could not write the share choices: \(error.localizedDescription)")
        }
      }
      await nextChange {
        _ = shareLists
        _ = account.status
        for host in hosts {
          _ = host.bots
          _ = host.personalBotId
          _ = host.features
          _ = host.state
        }
      }
      // 适当拉长合并间隔，避免活跃输出期间高频序列化与落盘抢占前台。
      try? await Task.sleep(for: .seconds(3))
    }
  }

  /// What waits and runs on the hosts, including active Bot conversations (`bot_main`) and
  /// running Bot work sessions (`bot_work`), with what waiting requests ask.
  private func keepSessions(_ file: AppGroupFile<SessionsSnapshot>) async {
    var written = await Self.readFile(file)
    let asks = PendingAsks()
    var lastNeedsCount = -1
    var lastLanguageRevision = languageRevision
    while !Task.isCancelled {
      let rounds = hosts.map(\.requestRounds)
      let initialHosts = hosts.filter { !$0.wasRemoved && $0.loaded }
      let initialNodes = initialHosts.flatMap(\.homeTree)
      let initialBotWaiting = waitingBotMainSessions(on: initialHosts)
      let initialNeeds = NeedItem.items(initialNodes.filter(\.needsYou), botWaiting: initialBotWaiting, asks: asks)
      // Fetch details for all waiting sessions (capped at 12) rather than only the first 4 widget
      // rows so the Live Activity always has `requestId`, `actions`, and `quickOptions`.
      var sources: [AskSource] = []
      var seenSessions: Set<SessionRef> = []
      if let focused = focusedSession,
        let focusedHost = initialHosts.first(where: { $0.id == focused.hostId }),
        let summary = focusedHost.summaries[focused.sessionId],
        summary.archivedAt == nil && summary.prepared == nil && summary.origin != .botWork
          && summary.permissionCount > 0
      {
        seenSessions.insert(focused)
        sources.append(AskSource(host: focusedHost, sessionId: summary.id, changedAt: summary.updatedAt))
      }
      for host in initialHosts {
        let waitingSessions = host.summaries.values
          .filter { $0.archivedAt == nil && $0.prepared == nil && $0.origin != .botWork && $0.permissionCount > 0 }
          .sorted { $0.updatedAt > $1.updatedAt }
        for summary in waitingSessions {
          let ref = SessionRef(hostId: host.id, sessionId: summary.id)
          if seenSessions.insert(ref).inserted {
            sources.append(AskSource(host: host, sessionId: summary.id, changedAt: summary.updatedAt))
          }
          if sources.count >= 12 { break }
        }
        if sources.count >= 12 { break }
      }
      if sources.count < 12 {
        for item in initialNeeds.prefix(SessionsSnapshot.shown) {
          guard case .session(let summary) = item.kind else { continue }
          let ref = SessionRef(hostId: item.host.id, sessionId: summary.id)
          if seenSessions.insert(ref).inserted {
            sources.append(AskSource(host: item.host, sessionId: summary.id, changedAt: summary.updatedAt))
          }
        }
      }
      await asks.refresh(sources)
      let loadedHosts = hosts.filter { !$0.wasRemoved && $0.loaded }
      let nodes = loadedHosts.flatMap(\.homeTree)
      var cachedSnapshots: [BotHomeHostSnapshot]?
      func snapshots() -> [BotHomeHostSnapshot] {
        if let cachedSnapshots { return cachedSnapshots }
        let built = botHomeHostSnapshots()
        cachedSnapshots = built
        return built
      }
      let botWaiting = waitingBotMainSessions(on: loadedHosts, snapshotsProvider: snapshots)
      let needs = NeedItem.items(nodes.filter(\.needsYou), botWaiting: botWaiting, asks: asks)
      let activeHosts = hosts.filter { !$0.wasRemoved }
      let onlineHosts = activeHosts.count { host in
        if case .connected = host.state { return true }
        return false
      }
      let hostNames = Dictionary(activeHosts.map { ($0.id, $0.displayName) }, uniquingKeysWith: { a, _ in a })
      let signingIds = Dictionary(
        knownHosts.hosts.compactMap { host in host.signingId.map { (host.id, $0) } },
        uniquingKeysWith: { a, _ in a })
      let appLockEnabled = UserDefaults.standard.bool(forKey: AppLock.unlockKey)
      let blockInlineAllow = UserDefaults.standard.bool(forKey: AppLock.allowKey) || appLockEnabled
      let startOfDay = Calendar.current.startOfDay(for: .now).timeIntervalSince1970 * 1000
      let waitingSessionRefs = Set(
        needs.compactMap { item -> SessionRef? in
          guard case .session(let summary) = item.kind else { return nil }
          return SessionRef(hostId: item.host.id, sessionId: summary.id)
        })
      var runningBotRows: [SessionsSnapshot.Row] = []
      var runningBotCount = 0
      var finishedBotToday = 0
      for (host, summary) in activeBotSessions(on: loadedHosts, snapshotsProvider: snapshots) {
        guard let bucket = SessionsSnapshot.classifyBotSession(summary, startOfDayMs: startOfDay) else { continue }
        switch bucket {
        case .waiting:
          break
        case .running:
          let ref = SessionRef(hostId: host.id, sessionId: summary.id)
          guard !waitingSessionRefs.contains(ref) else { continue }
          runningBotCount += 1
          let botName = botDisplayName(for: summary, on: host, snapshotsProvider: snapshots)
          let title = botSessionTitle(for: summary, on: host, botName: botName, snapshotsProvider: snapshots)
          let faceKey = botFaceKey(for: summary, on: host, snapshotsProvider: snapshots)
          runningBotRows.append(
            SessionsSnapshot.Row(
              running: summary, on: host, title: title, isBot: true, botName: botName, faceKey: faceKey))
        case .finishedToday:
          finishedBotToday += 1
        case .idle:
          break
        }
      }
      let finishedToday =
        nodes.count { node in
          !node.running && !node.needsYou && node.updatedAt >= startOfDay
        } + finishedBotToday
      let needsCount = widgetNeedsCount(nodes: nodes, botWaiting: botWaiting)
      let runningCount = nodes.count(where: \.running) + runningBotCount
      let waitingRows = needs.map { item -> SessionsSnapshot.Row in
        if case .session(let summary) = item.kind, summary.origin == .botMain || summary.origin == .botWork {
          let botName = botDisplayName(for: summary, on: item.host, snapshotsProvider: snapshots)
          let title = botSessionTitle(for: summary, on: item.host, botName: botName, snapshotsProvider: snapshots)
          let faceKey = botFaceKey(for: summary, on: item.host, snapshotsProvider: snapshots)
          return SessionsSnapshot.Row(
            item, asks: asks, signingHostId: signingIds[item.host.id], blockInlineAllow: blockInlineAllow,
            blockQuestionOptions: appLockEnabled, titleOverride: title, isBot: true, botName: botName,
            faceKey: faceKey)
        }
        let faceKey: String? =
          if case .session(let summary) = item.kind {
            botFaceKey(for: summary, on: item.host, snapshotsProvider: snapshots)
          } else {
            nil
          }
        return SessionsSnapshot.Row(
          item, asks: asks, signingHostId: signingIds[item.host.id], blockInlineAllow: blockInlineAllow,
          blockQuestionOptions: appLockEnabled, faceKey: faceKey)
      }
      let runningHomeRows = nodes.filter { $0.running && !$0.needsYou }.map { node -> SessionsSnapshot.Row in
        let faceKey: String? =
          if case .session(let summary) = node.kind {
            botFaceKey(for: summary, on: node.host, snapshotsProvider: snapshots)
          } else {
            nil
          }
        return SessionsSnapshot.Row(node, faceKey: faceKey)
      }
      var snapshot = SessionsSnapshot(
        needs: needsCount, running: runningCount,
        rows: waitingRows + runningHomeRows + runningBotRows,
        onlineHosts: onlineHosts,
        finishedToday: finishedToday > 0 ? finishedToday : nil,
        syncedAt: written?.syncedAt,
        hostNames: hostNames)
      addCards(to: &snapshot, waiting: waitingRows, hosts: activeHosts, snapshotsProvider: snapshots)
      // The time alone is no reason to draw every widget again.
      if snapshot != written {
        snapshot.syncedAt = Date.now.timeIntervalSince1970 * 1000
        do {
          try await Self.writeFile(snapshot, to: file)
          // Siri knows the Bots and the projects by name.
          let names = { (snapshot: SessionsSnapshot?) in
            (snapshot?.bots ?? []).map(\.name) + (snapshot?.projects ?? []).map(\.name).sorted()
          }
          if names(snapshot) != names(written) { YuyuCodeAppShortcuts.updateAppShortcutParameters() }
          written = snapshot
          for kind in Self.sessionWidgets { WidgetCenter.shared.reloadTimelines(ofKind: kind) }
          ControlCenter.shared.reloadAllControls()
        } catch {
          Logger.appGroup.error("Could not write the sessions widget's snapshot: \(error.localizedDescription)")
        }
      }
      // Reuse fetched PendingAsks to update the global Live Activity with zero extra RPCs. What is
      // followed goes first, as the global one leaves it out.
      Following.shared.refresh(waitingRows)
      NotificationsModel.shared.syncLiveActivities(asks: asks, overview: written)
      lastNeedsCount = needsCount
      lastLanguageRevision = languageRevision
      // Requests that changed while the above was read and written would go unnoticed below.
      if hosts.map(\.requestRounds) != rounds { continue }
      await nextChange {
        _ = languageRevision
        for host in hosts {
          _ = host.summaries
          _ = host.tasks
          _ = host.agents
          _ = host.bots
          _ = host.state
          _ = host.loaded
          _ = host.cachedAt
          _ = host.wasRemoved
          _ = host.clock.measured
          _ = host.requestRounds
        }
      }
      if languageRevision != lastLanguageRevision { continue }
      if hosts.map(\.requestRounds) != rounds { continue }
      let nextHosts = hosts.filter { !$0.wasRemoved && $0.loaded }
      let nextNeedsCount = widgetNeedsCount(
        nodes: nextHosts.flatMap(\.homeTree), botWaiting: waitingBotMainSessions(on: nextHosts))
      // Refresh immediately whenever pending requests appear or resolve so approval buttons never lag.
      if nextNeedsCount != lastNeedsCount { continue }
      try? await Task.sleep(for: .seconds(2))
    }
  }

  /// Active (non-archived, non-prepared) Bot main and work sessions on loaded hosts, excluding
  /// archived Bot chats.
  private func activeBotSessions(
    on loadedHosts: [HostModel],
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> [(host: HostModel, summary: SessionSummary)] {
    var result: [(host: HostModel, summary: SessionSummary)] = []
    for host in loadedHosts {
      for summary in host.summaries.values {
        guard summary.archivedAt == nil, summary.prepared == nil, !host.isArchived(summary.id),
          summary.origin == .botMain || summary.origin == .botWork
        else { continue }
        if summary.origin == .botMain,
          let bot = resolvedBot(for: summary, on: host, snapshotsProvider: snapshotsProvider),
          bot.chat(forSessionId: summary.id)?.archived == true
        {
          continue
        }
        result.append((host: host, summary: summary))
      }
    }
    return result
  }

  /// Waiting Bot main sessions on loaded hosts eligible for widget approval rows (excluding
  /// read-only `bot_work` sessions and archived Bot chats).
  private func waitingBotMainSessions(on loadedHosts: [HostModel]) -> [(host: HostModel, summary: SessionSummary)] {
    var cachedSnapshots: [BotHomeHostSnapshot]?
    func snapshots() -> [BotHomeHostSnapshot] {
      if let cachedSnapshots { return cachedSnapshots }
      let built = botHomeHostSnapshots()
      cachedSnapshots = built
      return built
    }
    return waitingBotMainSessions(on: loadedHosts, snapshotsProvider: snapshots)
  }

  private func waitingBotMainSessions(
    on loadedHosts: [HostModel],
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> [(host: HostModel, summary: SessionSummary)] {
    loadedHosts.flatMap { host in
      host.waitingBotMainSessions
        .filter { summary in
          summary.prepared == nil && !host.isArchived(summary.id)
            && resolvedBot(for: summary, on: host, snapshotsProvider: snapshotsProvider)?
              .chat(forSessionId: summary.id)?.archived != true
        }
        .map { (host: host, summary: $0) }
    }
  }

  /// Counts total waiting requests across Home nodes and waiting Bot main sessions.
  private func widgetNeedsCount(
    nodes: [HomeNode], botWaiting: [(host: HostModel, summary: SessionSummary)]
  ) -> Int {
    nodes.reduce(0) { $0 + $1.requests }
      + botWaiting.reduce(0) { total, entry in
        if case .waiting(let count) = SessionsSnapshot.classifyBotSession(entry.summary, startOfDayMs: 0) {
          return total + count
        }
        return total
      }
  }

  func resolvedBot(for summary: SessionSummary, on host: HostModel) -> BotView? {
    resolvedBot(for: summary, on: host) { botHomeHostSnapshots() }
  }

  func resolvedBot(
    for summary: SessionSummary,
    on host: HostModel,
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> BotView? {
    guard let ref = summary.bot else { return nil }
    let homeId = resolveBotHomeHost(for: ref, on: host.id, snapshotsProvider: snapshotsProvider)
    return self.pairedBotHomeHost(homeId)?.bot(ref.botId)
  }

  func botFaceKey(for summary: SessionSummary, on host: HostModel) -> String? {
    botFaceKey(for: summary, on: host) { botHomeHostSnapshots() }
  }

  func botFaceKey(
    for summary: SessionSummary,
    on host: HostModel,
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> String? {
    guard let ref = summary.bot else { return nil }
    let homeId = resolveBotHomeHost(for: ref, on: host.id, snapshotsProvider: snapshotsProvider)
    guard let home = self.pairedBotHomeHost(homeId) else { return nil }
    return BotCard.key(hostId: home.id, botId: ref.botId)
  }

  func botDisplayName(for summary: SessionSummary, on host: HostModel) -> String? {
    botDisplayName(for: summary, on: host) { botHomeHostSnapshots() }
  }

  func botDisplayName(
    for summary: SessionSummary,
    on host: HostModel,
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> String? {
    let candidate =
      resolvedBot(for: summary, on: host, snapshotsProvider: snapshotsProvider)?.name ?? summary.bot?.botName
    let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines)
    return (trimmed?.isEmpty == false) ? trimmed : nil
  }

  func botSessionTitle(for summary: SessionSummary, on host: HostModel, botName: String?) -> String {
    botSessionTitle(for: summary, on: host, botName: botName) { botHomeHostSnapshots() }
  }

  func botSessionTitle(
    for summary: SessionSummary,
    on host: HostModel,
    botName: String?,
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> String {
    let bot = resolvedBot(for: summary, on: host, snapshotsProvider: snapshotsProvider)
    let chat = summary.origin == .botMain ? bot?.chat(forSessionId: summary.id) : nil
    let sessionTitle: String? =
      if let channelTitle = chat?.channel?.chatTitle, !channelTitle.isEmpty {
        channelTitle
      } else if let title = chat?.title, !title.isEmpty {
        title
      } else if let title = summary.title, !title.isEmpty {
        title
      } else {
        nil
      }
    let composed = SessionsSnapshot.botRowTitle(botName: botName, sessionTitle: sessionTitle)
    return composed.isEmpty ? summary.shownTitle : composed
  }

  /// Returns once anything `read` touches changes, or immediately if the calling task is cancelled.
  /// Resumes asynchronously on the main actor so `willSet` observation callbacks never re-enter
  /// callers mid-mutation. `Observations` would do, but Swift 6.3, which CI builds with, crashes
  /// compiling it in this target.
  func nextChange(_ read: () -> Void) async {
    guard !Task.isCancelled else { return }
    let gate = OSAllocatedUnfairLock(initialState: NextChangeGate())
    let trigger: @Sendable () -> Void = {
      let pending = gate.withLock { state -> CheckedContinuation<Void, Never>? in
        guard !state.triggered else { return nil }
        state.triggered = true
        defer { state.continuation = nil }
        return state.continuation
      }
      guard let pending else { return }
      Task { @MainActor in pending.resume() }
    }
    await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        let alreadyTriggered = gate.withLock { state -> Bool in
          if state.triggered { return true }
          state.continuation = continuation
          return false
        }
        if alreadyTriggered {
          Task { @MainActor in continuation.resume() }
          return
        }
        withObservationTracking(read) {
          trigger()
        }
      }
    } onCancel: {
      trigger()
    }
  }

  /// A host that removed this device has nothing left to show.
  private var usageReadings: [(id: String, agents: [AgentStatus]?)] {
    hosts.filter { !$0.wasRemoved }.map { host in (host.id, host.known.contains(.agents) ? host.agents : nil) }
  }

  private var shareLists:
    [(
      info: HostInfo,
      lists: (
        projects: [Project], sessions: [ShareChoices.Session], agents: [ShareChoices.Agent],
        bots: [ShareChoices.Bot]?
      )?,
      offline: Bool
    )]
  {
    hosts.filter { !$0.wasRemoved }.map { host in
      let offline = host.state.isComputerOffline(reach: host.reach)
      guard host.loaded else { return (host.info, nil, offline) }
      let sessions = host.visibleSessions.map {
        ShareChoices.Session(hostId: host.id, summary: $0, projectName: host.projectName($0.projectPath))
      }
      // Only publish or clear Bots once live host features are observed; offline cold-launch hosts
      // have cached lists without live `features`, so pass `nil` to retain previously synced Bots.
      let shareBots: [ShareChoices.Bot]?
      if host.state.isConnected {
        if host.supportsPersonalAgent {
          let personalIds: Set<String> = host.personalBotId.map { [$0] } ?? []
          let ordered = PersonalAgentHelpers.orderedFirst(host.bots, id: \.id, personalIds: personalIds)
          shareBots = ordered.map { bot in
            ShareChoices.Bot(
              hostId: host.id,
              hostName: host.displayName,
              bot: bot,
              isPersonal: host.isPersonalBot(bot.id),
              offline: false
            )
          }
        } else {
          shareBots = []
        }
      } else {
        shareBots = nil
      }
      return (host.info, (host.projects, sessions, ShareChoices.Agent.offered(host.agents), shareBots), offline)
    }
  }
}

extension Logger {
  nonisolated static let appGroup = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "app-group")
}

extension SessionsSnapshot.Row {
  /// A request that waits for the user, with what a widget needs to show and answer it.
  fileprivate init(
    _ item: NeedItem, asks: PendingAsks, signingHostId: String?, blockInlineAllow: Bool,
    blockQuestionOptions: Bool, titleOverride: String? = nil, isBot: Bool? = nil, botName: String? = nil,
    faceKey: String? = nil
  ) {
    let hostName = item.host.displayName
    let platform = item.host.info.system
    switch item.kind {
    case .session(let summary):
      self.init(
        hostId: item.host.id, itemId: summary.id, title: titleOverride ?? item.title, agentId: summary.agentId,
        waits: true, since: item.askedAt, hostName: hostName, platform: platform, signingHostId: signingHostId,
        isBot: isBot, botName: botName)
      place(summary, on: item.host, faceKey: faceKey)
      if let ask = asks.ask(item.host, summary.id, entryId: item.entryId) {
        take(
          ask, folder: summary.projectPath, blockInlineAllow: blockInlineAllow,
          blockQuestionOptions: blockQuestionOptions)
      }
    case .task(let task):
      let step = task.steps.first { $0.state == .needsYou }
      self.init(
        hostId: item.host.id, itemId: task.id, isTask: true, title: task.title, steps: task.steps.map(\.state),
        waits: true, line: step.map { String(localized: "\($0.name) is waiting for you") }, since: item.askedAt,
        hostName: hostName, platform: platform)
      projectPath = task.projectPath
      projectName = item.host.projectName(task.projectPath)
      projectIsRepo = item.host.isRepository(task.projectPath)
    case .run(let need):
      self.init(
        hostId: item.host.id, itemId: need.sessionId, title: item.title, waits: true, since: item.askedAt,
        hostName: hostName, platform: platform)
    }
  }

  /// The project a session belongs to; a Bot's own chat has none.
  func placed(_ summary: SessionSummary, on host: HostModel, faceKey: String? = nil) -> Self {
    var row = self
    row.place(summary, on: host, faceKey: faceKey)
    return row
  }

  private mutating func place(_ summary: SessionSummary, on host: HostModel, faceKey: String? = nil) {
    if !summary.scratch, summary.origin != .botMain, !summary.projectPath.isEmpty {
      projectPath = summary.projectPath
      projectName = host.projectName(summary.projectPath)
      projectIsRepo = host.isRepository(summary.projectPath)
    }
    self.faceKey = faceKey
  }

  /// What a request asks, and the answers a tap can give. One that cannot be undone, or that Face
  /// ID guards, is only opened from here.
  private mutating func take(
    _ request: OpenRequest, folder: String?, blockInlineAllow: Bool, blockQuestionOptions: Bool
  ) {
    switch request {
    case .permission(let tool):
      let words = RequestSummary(tool, folder: folder)
      ask = words.ask
      line = words.line
      isCommand = tool.toolKind == .execute
      caution = words.caution
      destructive = words.destructive ? true : nil
      guard
        let decision = Self.widgetInlinePermission(
          for: tool, folder: folder, blockInlineAllow: blockInlineAllow)
      else { return }
      requestId = decision.requestId
      allowOptionId = decision.allowOptionId
      denyOptionId = decision.denyOptionId
    case .botWorkUnshownEdit(let e):
      let words = RequestSummary(e.syntheticToolEntry, folder: folder)
      ask = words.ask
      line = words.line
      caution = words.caution
      destructive = words.destructive ? true : nil
    case .questions(let tool):
      isQuestion = true
      guard let questions = tool.permission?.questions, let first = questions.first else { return }
      if !first.question.isEmpty { line = first.question }
      optionsCount = first.options.count
      guard !blockQuestionOptions, questions.count == 1, !first.multiSelect, first.options.count > 1 else { return }
      requestId = tool.permission?.requestId
      options = first.options.prefix(Self.mostOptions).enumerated().map {
        Option(id: String($0.offset), name: $0.element.label)
      }
    default: break
    }
  }

  /// 当计划步骤全部标完或无明确步骤名时，将实时运行阶段转为可读中文/英文兜底文案。
  private static func runningPhaseText(_ phase: String?, planAllDone: Bool) -> String? {
    switch phase {
    case "thinking": return String(localized: "Thinking…")
    case "writing": return String(localized: "Writing reply…")
    case "execute": return String(localized: "Running command…")
    case "edit": return String(localized: "Editing files…")
    case "read": return String(localized: "Reading files…")
    case "search": return String(localized: "Searching codebase…")
    case "fetch": return String(localized: "Fetching web…")
    case "compacting": return String(localized: "Compacting context…")
    case "waiting_background": return String(localized: "Waiting for background task…")
    default: return planAllDone ? String(localized: "Wrapping up…") : nil
    }
  }

  /// Running session row for either a Home user session or an active Bot session.
  init(
    running summary: SessionSummary, on host: HostModel, title: String? = nil,
    isBot: Bool? = nil, botName: String? = nil, faceKey: String? = nil
  ) {
    let activityText = summary.activity?.shownText
    let planStep = summary.plan?.current?.text
    let fallbackPhase = Self.runningPhaseText(
      summary.phase, planAllDone: summary.plan.map { $0.total > 0 && $0.done >= $0.total } ?? false)
    let line = (planStep?.isEmpty == false ? planStep : nil) ?? activityText ?? fallbackPhase
    let isCommand =
      (planStep == nil || planStep?.isEmpty == true) && summary.activity?.toolKind == .execute && activityText != nil
    self.init(
      hostId: host.id, itemId: summary.id, title: title ?? summary.shownTitle, agentId: summary.agentId, waits: false,
      line: line, since: host.clock.local(summary.turnStartedAt ?? summary.updatedAt),
      hostName: host.displayName, platform: host.info.system, isCommand: isCommand ? true : nil,
      planDone: summary.plan?.done, planTotal: summary.plan?.total,
      isBot: isBot, botName: botName)
    place(summary, on: host, faceKey: faceKey)
  }

  /// 正在运行中的会话或任务条目，携带计划步数与电脑归属供进度环展示。
  init(_ node: HomeNode, faceKey: String? = nil) {
    switch node.kind {
    case .session(let summary):
      self.init(running: summary, on: node.host, faceKey: faceKey)
    case .task(let task):
      let step = task.steps.first { $0.state == .running }
      self.init(
        hostId: node.host.id, itemId: task.id, isTask: true, title: task.title, steps: task.steps.map(\.state),
        waits: false, line: step?.name, since: node.host.clock.local(step?.startedAt ?? task.updatedAt),
        hostName: node.host.displayName, platform: node.host.info.system)
      projectPath = task.projectPath
      projectName = node.host.projectName(task.projectPath)
      projectIsRepo = node.host.isRepository(task.projectPath)
    }
  }
}

/// A permission request in the few words a card has room for.
struct RequestSummary {
  /// What the agent calls the command, said to be its words, or what kind of change it is; nil for a
  /// bare command.
  var ask: String?
  /// The command or the file.
  var line: String?
  var caution: String?
  var destructive = false

  init(_ tool: ToolEntry, folder: String?) {
    let subject = AskedSubject(tool, folder: folder)
    line = subject.line
    switch tool.toolKind {
    case .execute: ask = subject.shownAgentTitle.map { String(localized: "The agent says: \($0)") }
    case .edit: ask = String(localized: "Change a file")
    case .delete: ask = String(localized: "Delete a file")
    case .move: ask = String(localized: "Move a file")
    case .read: ask = String(localized: "Read a file")
    case .fetch: ask = String(localized: "Open a web page")
    default: ask = subject.shownAgentTitle
    }
    destructive = tool.effectivePermissionRisk == .destructive || tool.toolKind == .delete
    if destructive {
      caution = String(localized: "This can't be undone")
    } else if tool.toolKind == .execute, let command = tool.rawInput,
      command.range(of: #"\bgit\s+push\b"#, options: .regularExpression) != nil
    {
      caution = String(localized: "Everyone in the repository will see it")
    }
  }
}
