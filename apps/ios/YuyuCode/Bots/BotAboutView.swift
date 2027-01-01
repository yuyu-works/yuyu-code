import SwiftUI
import YuyuKit

/// What a Bot is and can do, opened from its picture: its tasks, memory, files and the chat's
/// terminals, then every setting on one page, each row opening one page of its own. Beside its chat
/// on a wide screen it stands in the third column, where `close` puts the column away.
struct BotAboutView: View {
  let host: HostModel
  let botId: String
  /// The session of the chat it was opened from; nil for a chat that has not started, and where no
  /// chat led here.
  var chatSessionId: String?
  var close: (() -> Void)?

  @Environment(AppModel.self) private var app
  @Environment(\.openBotPage) private var openPage
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @State private var space: BotSpaceList?
  @State private var routinesOn: Int?
  @State private var spendTracker = BotSpendTracker()
  @State private var dispatching = false
  @State private var turnedAway = false
  @State private var pokeToken = 0

  private var bot: BotView? { host.bot(botId) }
  private var online: Bool { host.state.isConnected }
  private var displayedSpend: BotSpend? {
    spendTracker.displayed(hostId: host.id, botId: botId, supported: host.supportsBotWorkSpend)
  }
  private var spendWatchKey: String {
    "\(host.id)/\(botId)/\(bot != nil)/\(online)/\(host.supportsBotWorkSpend)/\(host.welcomeGeneration)/\(scenePhase == .active)"
  }
  /// The session whose terminals the Terminal tile opens; nil without the tile.
  private var terminalsOf: String? {
    BotChatTerminals.session(ofChat: chatSessionId, allowed: host.terminalAllowed, online: online)
  }

  var body: some View {
    Group {
      if let bot { page(bot) } else { BotMissing() }
    }
    .onChange(of: "\(host.id)/\(botId)") { _, _ in
      spendTracker.align(hostId: host.id, botId: botId)
    }
    .task(id: "\(host.id)/\(botId)/\(online)") { await read() }
    .task(id: spendWatchKey) { await watchSpend() }
    .drawer(isPresented: $dispatching) {
      if let bot { BotJobDrawer(host: host, bot: bot) }
    }
    .drawer(isPresented: $turnedAway) {
      if let bot { BotPausedCallsDrawer(bot: bot) }
    }
    .trackBotVisibility(host: host, botId: botId)
  }

  private func page(_ bot: BotView) -> some View {
    Form {
      Section { head(bot) }
      Section { tiles(bot).formBareRow() }
      Section("Who it is") {
        row("Identity", .user, roleValue(bot), .identity)
        row("Agent", .cpu, agentValue(bot), .agent)
      }
      Section("What it can touch") {
        row("Projects and computers", .laptop, count(places(bot)), .projects)
        row("SSH servers", .server, count(servers(bot)), .servers)
        row("Workspace", .home, space.map { BotV2Labels.byteSizeText($0.totalBytes) }, .workspace)
      }
      Section("Who can give it work") {
        row("Channels", .chat, channelsValue(bot), .channels)
        row("Webhooks", .webhook, count(bot.webhooks?.count ?? 0), .webhooks)
        row("Routines", .routines, routinesOn.map { String(localized: "\($0) on") }, .routines)
        row("Other Bots", .bot, othersValue(bot), .others)
        row("Guardrails", .shield, nil, .guardrails)
      }
      Section("How it runs") {
        row("Notifications", .bell, notifyValue(bot), .notifications)
        row("Limits", .speed, limitsValue(bot), .limits)
        row("Home computer", .computer, host.displayName, .home)
        row("Pause and delete", .pause, bot.paused ? String(localized: "Paused") : nil, .lifecycle)
      }
    }
    .formPage(Text(verbatim: ""))
    .contentMargins(.top, 0, for: .scrollContent)
    .shrinkingHead(Text(verbatim: bot.name), note: bot.handle.isEmpty ? nil : Text(verbatim: "@\(bot.handle)")) {
      BotAvatarView(
        avatar: bot.avatar, size: 76, status: bot.status, unread: bot.unread, isPrivate: bot.isPrivate,
        offline: !online, host: host, botId: bot.id, fallbackName: bot.name, ground: Palette.desk,
        showStatusDot: false, surface: .hero, interactive: true, pokeTrigger: pokeToken)
    }
    .refreshable {
      async let base: Void = read()
      async let spendRefresh: Void = refreshSpendNow()
      _ = await (base, spendRefresh)
    }
    .toolbar {
      if let close {
        ToolbarItem(placement: .topBarLeading) {
          Button(action: close) { Image(icon: .close) }.accessibilityLabel("Close")
        }
      }
      ToolbarItem(placement: .topBarTrailing) {
        PopButton(items: { menu(bot) }) { Image(icon: .more) }.accessibilityLabel("More")
      }
    }
  }

  // MARK: - Head

  private func head(_ bot: BotView) -> some View {
    let state = BotDisplay.stateLine(for: bot, on: host, computers: 1)
    let role = BotDisplay.roleFirstSentence(for: bot)
    let isPreset: Bool =
      if case .preset = bot.avatar { true } else { false }
    let canPoke = !reduceMotion && online && isPreset
    return VStack(spacing: 0) {
      ShrinkingHeadRoom(name: Text(verbatim: bot.name))
      if host.isPersonalBot(bot.id) {
        PersonalAgentBadgePill()
          .padding(.top, 5)
      }
      HStack(spacing: 6) {
        if online {
          if state.working { DotMatrix(phase: .chase, size: 11, tint: Palette.fox) }
          if !state.text.isEmpty {
            Text(state.working ? "Working on \(BotDisplay.workingCount(bot, on: host))" : "\(state.text)")
              .foregroundStyle(state.warm ? Palette.att : Palette.ink2)
            Text(verbatim: "·")
          }
          HostIcon(host.info, size: 12, relativeTo: .subheadline)
          Text(verbatim: host.displayName)
        } else {
          HostIcon(host.info, size: 12, relativeTo: .subheadline)
          Text(verbatim: state.text)
        }
      }
      .lineLimit(1)
      .font(Typography.scaled(14.5, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
      .padding(.top, 3)
      if !role.isEmpty {
        Text(verbatim: role)
          .font(Typography.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink3)
          .lineSpacing(2)
          .lineLimit(3)
          .multilineTextAlignment(.center)
          .padding(.top, 6)
      }
      if let spend = displayedSpend, let display = BotDisplay.spendDisplay(for: spend) {
        BotSpendBlock(display: display)
          .padding(.top, 6)
      }
      if let calls = bot.pausedCalls?.count, calls > 0 {
        Button("\(calls) calls turned away") { turnedAway = true }
          .buttonStyle(.secondary(.small))
          .padding(.top, 10)
      }
    }
    .padding(.horizontal, 14)
    .padding(.top, -48)
    .padding(.bottom, -4)
    .modifier(
      BotPokeAccessibilityActionModifier(enabled: canPoke) {
        pokeToken &+= 1
      }
    )
    .formBareRow()
  }

  /// Tasks, Memory and Files (`.tg`), each saying what waits in it, and Terminal for a chat that can
  /// have one. Four stand two by two where a row has no room for them.
  private func tiles(_ bot: BotView) -> some View {
    let waiting = BotDisplay.waitingCount(bot, on: host)
    let working = BotDisplay.workingCount(bot, on: host)
    let check = host.botMemoryProposals[bot.id]?.count ?? 0
    let memory: String =
      check > 0
      ? String(localized: "\(bot.memoryCount) · \(check) to check") : bot.memoryCount.formatted(.number)
    return ViewThatFits(in: .horizontal) {
      HStack(alignment: .top, spacing: 9) { tileList(waiting: waiting, working: working, memory: memory) }
      if terminalsOf != nil {
        VStack(spacing: 9) {
          HStack(alignment: .top, spacing: 9) {
            tasksTile(waiting: waiting, working: working)
            memoryTile(memory)
          }
          HStack(alignment: .top, spacing: 9) {
            filesTile
            terminalTile
          }
        }
      }
      VStack(spacing: 9) { tileList(waiting: waiting, working: working, memory: memory) }
    }
  }

  @ViewBuilder private func tileList(waiting: Int, working: Int, memory: String) -> some View {
    tasksTile(waiting: waiting, working: working)
    memoryTile(memory)
    filesTile
    terminalTile
  }

  private func tasksTile(waiting: Int, working: Int) -> some View {
    tile(
      "Tasks", .taskDaily,
      waiting > 0
        ? String(localized: "\(waiting) need you")
        : working > 0
          ? String(localized: "\(working) working")
          : bot.map {
            let today =
              BotTaskSections.build(from: host.requests(forBot: $0.id)).todayCount()
              + host.handedOut(by: $0).todayCount()
            return String(localized: "\(today) today")
          },
      warm: waiting > 0, panel(.tasks))
  }

  private func memoryTile(_ note: String) -> some View {
    tile("Memory", .idea, note, warm: false, panel(.memory))
  }

  private var filesTile: some View {
    tile("Files", .folder, space.map { $0.totalFileCount.formatted(.number) }, warm: false, panel(.space))
  }

  @ViewBuilder private var terminalTile: some View {
    if let terminalsOf {
      tile(
        "Terminal", .terminal, nil, warm: false,
        .botTerminals(SessionRef(hostId: host.id, sessionId: terminalsOf)))
    }
  }

  private func panel(_ tab: BotPanelRoute.Tab) -> AppRoute {
    .botPanel(BotPanelRoute(hostId: host.id, botId: botId, tab: tab))
  }

  private func tile(
    _ name: LocalizedStringKey, _ icon: ImageResource, _ note: String?, warm: Bool, _ route: AppRoute
  ) -> some View {
    let shape = RoundedRectangle(cornerRadius: 17, style: .continuous)
    return Button {
      go(route)
    } label: {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          Image(icon: icon).font(Typography.icon(21)).foregroundStyle(Palette.iconInk).frame(height: 21)
          Spacer(minLength: 0)
          if warm { WaitDot(size: 8).frame(width: 8, height: 8).padding(.top, 1) }
        }
        .padding(.bottom, 11)
        Text(name).font(Typography.scaled(14.5, .medium, relativeTo: .subheadline)).foregroundStyle(Palette.ink)
        Text(verbatim: note ?? " ")
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(warm ? Palette.att : Palette.ink3)
          .padding(.top, 1)
      }
      .lineLimit(1)
      .minimumScaleFactor(0.85)
      .frame(minWidth: 72, maxWidth: .infinity, minHeight: 64, alignment: .topLeading)
      .padding(12)
      .background { Color.clear.raised(.card, in: shape) }
      .contentShape(shape)
    }
    .buttonStyle(.plain)
  }

  // MARK: - Rows

  private func row(
    _ name: LocalizedStringKey, _ icon: ImageResource, _ value: String?, _ page: BotSettingsRoute.Tab
  ) -> some View {
    NavigationLink(value: AppRoute.botSettings(BotSettingsRoute(hostId: host.id, botId: botId, tab: page))) {
      LabeledContent {
        if let value { Text(verbatim: value) }
      } label: {
        Label(name, image: icon)
      }
    }
  }

  private func go(_ route: AppRoute) {
    if let openPage { openPage(route) } else { app.open(route) }
  }

  private func count(_ number: Int) -> String? { number > 0 ? number.formatted(.number) : nil }

  private func roleValue(_ bot: BotView) -> String? {
    let role = bot.roleMarkdown.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !role.isEmpty else { return String(localized: "No role yet") }
    return String(counted: "Role, ^[\(role.components(separatedBy: .newlines).count) line](inflect: true)")
  }

  private func agentValue(_ bot: BotView) -> String {
    [BotDisplay.modelDisplayName(for: bot, on: host), BotDisplay.effortDisplayName(for: bot, on: host)]
      .compactMap { $0 }.joined(separator: " · ")
  }

  private func places(_ bot: BotView) -> Int {
    bot.effectiveGrants.count { $0.isPlaceGrant || ($0.isUnsupported && !$0.isSshGrant) }
  }

  private func servers(_ bot: BotView) -> Int {
    bot.effectiveGrants.count { $0.isSshGrant }
  }

  private func channelsValue(_ bot: BotView) -> String? {
    let active = BotDisplay.activeChannels(for: bot, allChannels: host.botChannels)
    if bot.isPrivate {
      let names =
        active
        .filter { $0.takesPrivateChats(for: bot.id) }
        .map { $0.shownTitle(locale: WorkflowLocale.code) }
      guard !names.isEmpty else { return String(localized: "Off, private") }
      return "\(names.formatted(.list(type: .and, width: .narrow))) · \(String(localized: "only you"))"
    }
    let names = active.map { $0.shownTitle(locale: WorkflowLocale.code) }
    return names.isEmpty ? nil : names.formatted(.list(type: .and, width: .narrow))
  }

  private func othersValue(_ bot: BotView) -> String {
    let collab = bot.collab ?? .standard
    if collab.isPrivate { return String(localized: "Private") }
    return collab.acceptHandoffs ? String(localized: "Allowed") : String(localized: "Off")
  }

  private func notifyValue(_ bot: BotView) -> String {
    let notify = bot.notify ?? .standard
    let on = [notify.waiting, notify.done, notify.failed].count { $0 }
    return on == 0 ? String(localized: "Off") : String(localized: "\(on) on")
  }

  private func limitsValue(_ bot: BotView) -> String {
    let limits = bot.limits
    let set = [limits.maxConcurrent, limits.maxDaily, limits.timeLimitMinutes, limits.maxUnattendedRounds]
      .count { $0 != nil }
    return set == 0 ? String(localized: "Unlimited") : String(localized: "\(set) set")
  }

  // MARK: - Menu and reading

  private func menu(_ bot: BotView) -> [PopItem] {
    [
      .row(String(localized: "New chat"), icon: .newSession, disabled: !online) { newChat(bot) },
      .row(String(localized: "Give it a job"), icon: .taskDaily, disabled: !online) { dispatching = true },
      .line,
      .row(
        bot.paused ? String(localized: "Resume") : String(localized: "Pause"), icon: bot.paused ? .play : .pause,
        disabled: !online
      ) { host.setBotPaused(bot.id, paused: !bot.paused) },
    ]
  }

  private func newChat(_ bot: BotView) {
    Task {
      do {
        let result = try await host.newBotChat(bot.id)
        app.open(.botChat(BotChatRoute(hostId: host.id, botId: bot.id, chatId: result.chatId)))
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  private func read() async {
    guard online else { return }
    async let files = try? host.botSpaceList(botId)
    async let routines = try? host.client.routines()
    async let proposals: Void = host.refreshBotMemoryProposals(botId)
    async let targets: Void = host.refreshBotTargets()
    async let servers: Void = host.refreshSshServers()
    if let files = await files { space = files }
    if let routines = await routines {
      routinesOn = routines.routines.count { $0.botId == botId && $0.enabled }
    }
    _ = await (proposals, targets, servers)
  }

  private func watchSpend() async {
    spendTracker.align(hostId: host.id, botId: botId)
    guard bot != nil, online, host.supportsBotWorkSpend, scenePhase == .active else { return }
    let target = BotSpendTracker.Target(hostId: host.id, botId: botId, generation: host.welcomeGeneration)
    while !Task.isCancelled {
      let wait = spendTracker.delayBeforeNextRead(for: target, now: .now)
      if wait > 0 {
        do {
          try await Task.sleep(for: .seconds(wait))
        } catch {
          return
        }
      }
      guard !Task.isCancelled else { return }
      await readSpend(target: target)
      do {
        try await Task.sleep(for: .seconds(BotSpendTracker.refreshInterval))
      } catch {
        return
      }
    }
  }

  private func refreshSpendNow() async {
    guard bot != nil, online, host.supportsBotWorkSpend else { return }
    let target = BotSpendTracker.Target(hostId: host.id, botId: botId, generation: host.welcomeGeneration)
    await readSpend(target: target)
  }

  private func readSpend(target: BotSpendTracker.Target) async {
    guard bot != nil, online, host.supportsBotWorkSpend, !host.wasRemoved else { return }
    let range = BotSpend.todayRange(now: Date.now.timeIntervalSince1970 * 1000)
    let features = host.features
    do {
      let fresh = try await host.client.botSpend(target.botId, from: range.from, to: range.to, features: features)
      guard !Task.isCancelled else { return }
      let current = BotSpendTracker.Target(hostId: host.id, botId: botId, generation: host.welcomeGeneration)
      spendTracker.recordAttempt(for: target, at: .now)
      if let fresh {
        spendTracker.accept(
          fresh, from: target, current: current, supported: host.supportsBotWorkSpend && !host.wasRemoved)
      }
    } catch is CancellationError {
      return
    } catch {
      guard !Task.isCancelled else { return }
      spendTracker.recordAttempt(for: target, at: .now)
    }
  }
}

/// Today's spend beneath the Bot's profile summary, with any missing-hosts notice on its own
/// smaller secondary line underneath (or shown alone when there is no spend).
private struct BotSpendBlock: View {
  let display: BotDisplay.SpendDisplay

  private var singleLine: String {
    display.spendSegments.joined(separator: " · ")
  }

  private var splitLines: (String, String)? {
    guard display.spendSegments.count >= 2 else { return nil }
    return (display.spendSegments[0], display.spendSegments.dropFirst().joined(separator: " · "))
  }

  var body: some View {
    VStack(spacing: 3) {
      if !display.spendSegments.isEmpty {
        Group {
          if let (first, second) = splitLines {
            ViewThatFits(in: .horizontal) {
              Text(verbatim: singleLine)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: true)
              VStack(spacing: 2) {
                Text(verbatim: first)
                  .lineLimit(nil)
                  .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: second)
                  .lineLimit(nil)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
          } else {
            Text(verbatim: singleLine)
              .lineLimit(nil)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .font(Typography.facts)
        .foregroundStyle(Palette.ink3)
        .monospacedDigit()
        .lineSpacing(2)
        .multilineTextAlignment(.center)
        .accessibilityElement(children: .combine)
      }

      if let note = display.missingHostsNote {
        Text(verbatim: note)
          .font(Typography.scaled(12, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
          .lineSpacing(2)
          .lineLimit(nil)
          .fixedSize(horizontal: false, vertical: true)
          .multilineTextAlignment(.center)
      }
    }
  }
}
