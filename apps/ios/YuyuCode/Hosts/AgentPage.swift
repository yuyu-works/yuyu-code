import SwiftUI
import YuyuKit

/// One agent: whether it is on, its accounts with how much of each plan is used, what its new
/// sessions start with, when it compacts, where its models come from, and what it runs on. The
/// settings under the accounts are the shown account's own.
struct AgentPage: View {
  let host: HostModel
  let agentId: String
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  /// The account whose settings show; nil until another than the page's own is picked.
  @State private var picked: String?
  @State private var readingAccounts = true
  @State private var choosingAccount = false
  @State private var confirm: Confirmation?
  @State private var failure: String?
  @State private var busy = false
  @State private var claude: ClaudeSettings?
  /// Nil until read, and on a host that cannot say.
  @State private var compact: AutoCompactSettings?
  /// The host has no `agents.autoCompact`: the Claude Code window menu stands in.
  @State private var compactOld = false
  @State private var signingIn: SignInTarget?
  @State private var settingKey: AgentStatus?
  @State private var addingProvider = false
  @State private var providerKey: AgentProvider?
  @State private var settingProxy = false
  @State private var typingAntigravityThreshold = false
  @State private var renaming: AgentStatus?
  @State private var toast: String?
  @State private var toastTick = 0

  private struct SignInTarget: Identifiable {
    let agent: AgentStatus
    var adding = false
    var id: String { agent.id }
  }

  private var admin: HostAdminModel { host.admin }
  private var harness: String { AgentMark.harness(agentId) }
  private var accounts: [AgentStatus] {
    let own = host.orderedAgents.filter { AgentMark.harness($0.id) == harness }
    return own.isEmpty ? host.agents.filter { $0.id == agentId } : own
  }
  private var agent: AgentStatus? {
    AgentAccountSelection.viewed(in: accounts, requested: agentId, picked: picked)
  }

  var body: some View {
    Group {
      if let agent {
        page(agent)
      } else if readingAccounts || !host.state.isConnected {
        LoadingRow(host: host)
      } else {
        ContentUnavailableView("This agent is gone", image: .help)
      }
    }
    .heroPage(Text(verbatim: agent.map(shownName) ?? "")) {
      if let agent {
        AgentMark(agent.id, size: 21).agentDot(accounts.count > 1 ? nil : host.agentColor(agent), size: 8)
          .opacity(isOn ? 1 : 0.45)
      }
    }
    .toolbar {
      if let agent, agent.registered != false {
        ToolbarItem(placement: .topBarTrailing) { SetMore { more(agent) } }
      }
    }
    .onChange(of: host.id) { confirm = nil; picked = nil }
    .onChange(of: host.welcomeGeneration) { confirm = nil }
    .onChange(of: host.state.isConnected) { confirm = nil }
    .onChange(of: app.stackPath.wrappedValue.last) { confirm = nil }
    .onDisappear { confirm = nil }
    .confirmation($confirm)
    .failureAlert($failure)
    .drawer(item: $signingIn) { AgentSignInDrawer(host: host, agent: $0.agent, adding: $0.adding) }
    .drawer(item: $settingKey) { AgentKeyDrawer(host: host, agent: $0) }
    .drawer(isPresented: $addingProvider) {
      if let agent { AddAgentProviderDrawer(host: host, agent: agent) }
    }
    .drawer(item: $providerKey) { provider in
      if let agent { ProviderKeyDrawer(host: host, agent: agent, provider: provider) }
    }
    .drawer(isPresented: $settingProxy) {
      if let agent { AgentProxyDrawer(host: host, agent: agent) }
    }
    .drawer(isPresented: $typingAntigravityThreshold) {
      AntigravityCompactDrawer(initial: antigravityThresholdPercent) { percent in
        setAntigravityThreshold(.percent(percent))
      }
    }
    .drawer(item: $renaming) { agent in
      TextDrawer(
        title: Text("Rename"), prompt: agent.harnessName ?? agent.name, initial: agent.name,
        note: Text("The name its sessions and menus show, on every device."), limit: maxAgentName
      ) { name in
        try await host.client.renameAgent(agent.id, name: name)
        await host.refreshAgents()
        show(String(localized: "Renamed"))
      }
    }
    .overlay(alignment: .bottom) { toastView }
    .animation(.snappy, value: toast)
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .task(id: host.state.isConnected) {
      guard host.state.isConnected else {
        readingAccounts = true
        return
      }
      guard readingAccounts else { return }
      if agent == nil { await host.refreshAgents() }
      if !Task.isCancelled { readingAccounts = false }
    }
    .task(id: agent?.id) {
      guard let id = agent?.id else { return }
      try? await host.client.refreshAccount(id)
    }
    .task(id: "\(agent?.id ?? "")|\(host.state.isConnected)") {
      guard host.state.isConnected, let id = agent?.id else { return }
      claude = nil
      compact = nil
      compactOld = false
      if agent?.harnessKey != "antigravity" || !host.supportsAntigravityThreshold {
        await readCompact(id)
      }
      guard harness == "claude-code", !Task.isCancelled else { return }
      let latest = try? await host.client.claudeSettings(id)
      if !Task.isCancelled { claude = latest }
    }
  }

  private func shownName(_ agent: AgentStatus) -> String {
    accounts.count > 1 ? agent.harnessName ?? agent.name : agent.name
  }

  private func page(_ agent: AgentStatus) -> some View {
    let installed = agent.installKind == nil && !agent.installsPackage
    return Form {
      Section {
        SetHero(
          title: Text(verbatim: shownName(agent)),
          tag: host.isDefaultAgent(agent) ? Text("New session default", tableName: "Yuyu") : nil,
          line: agent.programVersion.map { Text(verbatim: $0) }, host: host
        ) {
          AgentMark(agent.id, size: 30).agentDot(accounts.count > 1 ? nil : host.agentColor(agent), size: 10)
            .opacity(isOn ? 1 : 0.45)
        } end: {
          if accounts.count == 1 && agent.registered != false {
            Toggle(isOn: Binding(get: { !off(agent) }, set: { setOff(agent, off: !$0) })) { Text("On") }
              .labelsHidden()
              .disabled(!host.canManageAccounts || busy)
          }
        }
        if accounts.count > 1 && isOn {
          Button(String(localized: "Turn off all accounts…", table: "Yuyu")) { askTurnOffAll() }
            .disabled(!host.canManageAccounts || busy)
        }
      }
      if installed {
        if agent.providers != nil {
          ProvidersSection(
            host: host, agent: agent, adding: $addingProvider, keyFor: $providerKey, failure: $failure)
        } else {
          accountsSection(agent)
        }
        if accounts.count > 1 {
          Section {
            Text("Settings for \(identity(agent))", tableName: "Yuyu")
              .font(.headline).fixedSize(horizontal: false, vertical: true)
          }
        }
        newSessions(agent)
        context(agent)
        moreModels(agent)
        runsOn(agent)
      } else {
        HarnessInstallSection(host: host, agent: agent, busy: busy) { askInstall(agent) }
      }
    }
  }

  @ViewBuilder private var toastView: some View {
    if let toast {
      ToastPill(icon: .check, text: Text(verbatim: toast))
        .padding(.bottom, 24)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .task(id: toastTick) {
          AccessibilityNotification.Announcement(toast).post()
          try? await Task.sleep(for: .seconds(1.8))
          guard !Task.isCancelled else { return }
          withAnimation(.snappy) { self.toast = nil }
        }
    }
  }

  private func show(_ message: String) {
    toast = message
    toastTick += 1
  }

  // MARK: What the bar's menu does

  private func more(_ agent: AgentStatus) -> [PopItem] {
    let online = host.state.isConnected
    var items: [PopItem] = [
      .row(String(localized: "Rename"), icon: .edit, disabled: !online) { renaming = agent },
      .row(String(localized: "Read usage again"), icon: .refresh, disabled: !online) {
        run {
          try await host.client.refreshAccount(agent.id)
          show(String(localized: "Read again"))
        }
      },
    ]
    if !host.isDefaultAgent(agent), host.canUseForSessions(agent) {
      items.append(.row(String(localized: "Set as default for new sessions", table: "Yuyu"), icon: .star,
                        disabled: !host.canManageAccounts || busy) {
        run { try await host.changeAccount(.use(agent.id), confirmed: [agent]) }
      })
    }
    items.append(.row(off(agent) ? String(localized: "Turn on") : String(localized: "Turn off"), icon: .power,
                      disabled: !host.canManageAccounts || busy) { setOff(agent, off: !off(agent)) })
    items.append(.row(String(localized: "Remove from this computer…", table: "Yuyu"), icon: .unlink,
                      danger: true, disabled: !host.canManageAccounts || busy) { askRemove(agent) })
    if let color = host.agentColor(agent) {
      var row = PopItem.more(
        String(localized: "Color"), icon: .paint,
        AgentStatus.colors.map { name in
          .row(
            String(localized: AgentDot.name(name)),
            art: Circle().fill(AgentDot.color(name)).frame(width: 16, height: 16),
            on: name == color
          ) {
            run { try await host.client.setAgentColor(agent.id, color: name) }
          }
        })
      row.disabled = !online
      items.append(row)
    }
    if let key = agent.apiKey {
      items.append(.line)
      items.append(
        .row(
          key.set ? String(localized: "Replace the API key…") : String(localized: "Use an API key…"), icon: .key,
          disabled: !online
        ) { settingKey = agent })
      if key.set {
        items.append(
          .row(String(localized: "Clear the API key"), icon: .unlink, danger: true, disabled: !online) {
            run { try await host.client.clearApiKey(agent.id) }
          })
      }
    }
    if agent.canLogout == true, agent.signIn == "signed-in", !agent.isOff {
      items.append(.line)
      items.append(
        .row(String(localized: "Sign out…"), icon: .logout, danger: true, disabled: !online) { askSignOut(agent) })
    }
    return items
  }

  private func askInstall(_ agent: AgentStatus) {
    confirm = HarnessRow.confirmation(agent, host: host) {
      run { try await HarnessRow.install(agent, on: host) }
    }
  }

  // MARK: Accounts

  private func accountsSection(_ agent: AgentStatus) -> some View {
    let several = accounts.count > 1
    return Section {
      ForEach(accounts) { account in
        accountRow(account, several: several)
        if account.id == agent.id {
          if YuyuBrand.SUBSCRIPTION_DATES {
            accountDetails(account)
          } else {
            AgentLimits(host: host, agent: account)
          }
          if admin.settings?.supportsAtLimit == true {
            QuotaPolicyRow(host: host, agentId: account.id)
          }
        }
      }
    } header: {
      SetHead(title: several ? Text("Accounts") : Text("Account"), count: several ? accounts.count : nil) {
        if ["claude-code", "codex", "deepseek"].contains(harness), let first = accounts.first {
          SetHeadButton(title: Text("Add account")) { signingIn = SignInTarget(agent: first, adding: true) }
            .disabled(!host.state.isConnected)
        }
      }
    } footer: {
      if several { FormFootnoteMark { Text("Running sessions keep the account they started with.") } }
    }
  }

  @ViewBuilder private func accountDetails(_ account: AgentStatus) -> some View {
    let stopped = account.subscription?.stopped != nil
    if let plan = account.subscription, stopped || !account.subscriptionLoginExpired {
      SubscriptionSection(host: host, agent: account, plan: plan) { choosingAccount = true }
        .id(account.accountIdentity)
        .confirmationDialog(
          String(localized: "Choose another account", table: "Yuyu"),
          isPresented: $choosingAccount, titleVisibility: .visible
        ) {
          ForEach(accounts) { candidate in
            if candidate.id != account.id && !candidate.isOff && !candidate.subscriptionLoginExpired
              && candidate.signIn == "signed-in" && candidate.subscription?.stopped == nil
            {
              Button(candidate.subscriptionLabel) { pick(candidate) }
            }
          }
          if ["claude-code", "codex", "deepseek"].contains(harness) {
            Button("Add account") { signingIn = SignInTarget(agent: account, adding: true) }
          }
          Button("Cancel", role: .cancel) {}
        }
    }
    if stopped {
      let limits = host.planLimits(of: account)
      if let read = limits.map(\.observedAt).max() {
        VStack(alignment: .leading, spacing: 4) {
          Text("Last read before the subscription stopped: \(UsageFormat.monthDayTime(read))", tableName: "Yuyu")
          ForEach(limits.cardWindows(now: Date.now.timeIntervalSince1970 * 1000), id: \.limit.window) { window in
            Text(verbatim: QuotaWindowRow.name(window.limit) + " · " + window.formattedPercent(in: .used))
          }
        }.font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
    } else if account.subscriptionLoginExpired {
      Text("Sign in to see your plan, date and limits.", tableName: "Yuyu")
        .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
    } else {
      AgentLimits(host: host, agent: account)
    }
    if account.subscription != nil || !account.limits.isEmpty {
      Button {
        app.open(.usage(hostId: host.id, agent: account.id))
      } label: {
        SetRow(Text("View usage for this account", tableName: "Yuyu"), lead: .none) { SetChevron() }
      }
    }
  }

  private func pick(_ selected: AgentStatus) {
    guard !busy, let account = accounts.first(where: { $0.id == selected.id }),
      account.accountIdentity == selected.accountIdentity
    else { return }
    withAnimation(.snappy) { picked = account.id }
  }

  private func identity(_ account: AgentStatus) -> String {
    let name = account.account?.email ?? account.name
    return "\(name) (\(account.id))"
  }

  private func accountRow(_ account: AgentStatus, several: Bool) -> some View {
    let expired = account.credentialExpired == true || account.signIn == "expired"
      || (account.account != nil && account.signIn == "required")
    let needsSignIn = host.requiresOfficialSignIn(account)
    let selected = account.id == agent?.id
    let risk = SubscriptionRisk(
      account.subscription, expired: expired, today: SubscriptionDay.string(.now))
    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Button {
          pick(account)
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: account.account?.email ?? account.name)
              .foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
            if several {
              Text(verbatim: account.id).font(.caption).foregroundStyle(Palette.ink3)
            }
            if YuyuBrand.SUBSCRIPTION_DATES, risk != .login,
              let badge = SubscriptionWords.badge(risk, left: account.subscription.flatMap { SubscriptionWords($0).left })
            {
              SubscriptionBadge(text: badge, stopped: risk == .stopped)
            }
            if selected && several {
              Text("Viewing settings", tableName: "Yuyu").font(.caption).foregroundStyle(Palette.ink3)
            }
            if host.isDefaultAgent(account) {
              Text("New session default", tableName: "Yuyu").font(.caption).foregroundStyle(Palette.ink)
            }
            if off(account) { Text("Turned off").font(.caption).foregroundStyle(Palette.ink3) }
            if let note = accountNote(account, several: several, expired: expired, needsSignIn: needsSignIn) {
              note.font(Typography.facts).foregroundStyle(expired ? Palette.warning : Palette.ink3)
            }
          }
          .multilineTextAlignment(.leading).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityHint("Show its settings")
        .accessibilityAddTraits(selected ? .isSelected : [])
        Menu { accountMenu(account) } label: {
          Image(icon: .more).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(Text("Manage \(identity(account))", tableName: "Yuyu"))
      }
      if needsSignIn || expired || (account.account == nil && account.apiKey != nil) {
        Button {
          signingIn = SignInTarget(agent: account)
        } label: {
          if YuyuBrand.SUBSCRIPTION_DATES && expired { Text("Sign in again", tableName: "Yuyu") } else { Text("Sign in") }
        }
        .buttonStyle(.secondary(.small)).disabled(!host.state.isConnected || busy)
      }
      if host.offersCodexDeviceSignIn(account) {
        CodexDeviceSignInButton(host: host, agent: account).buttonStyle(.borderless).disabled(busy)
      }
    }
    .listRowBackground(selected && several ? Palette.subtle : nil)
  }

  private func accountNote(
    _ account: AgentStatus, several: Bool, expired: Bool, needsSignIn: Bool
  ) -> Text? {
    let original = legacyNote(account, several: several, expired: expired, needsSignIn: needsSignIn)
    guard YuyuBrand.SUBSCRIPTION_DATES, several, account.id != agent?.id, !expired, !needsSignIn,
      let plan = account.subscription, plan.date != nil,
      SubscriptionRisk(plan, expired: false, today: SubscriptionDay.string(.now)) == .other
    else { return original }
    let date = Text(verbatim: SubscriptionWords(plan).title)
    return original.map { Text("\($0) · \(date)") } ?? date
  }

  private func legacyNote(
    _ account: AgentStatus, several: Bool, expired: Bool, needsSignIn: Bool
  ) -> Text? {
    if expired { return Text("Its sign-in has expired") }
    if needsSignIn { return Text("Not signed in") }
    let plan = account.account.map { $0.plan ?? $0.label }
    // The first row already says the kind of a sign-in without an email.
    let shown = account.account?.email == nil && !several ? nil : plan
    guard several, account.id != agent?.id, !YuyuBrand.SUBSCRIPTION_DATES || account.subscription?.stopped == nil,
      let window = host.planLimits(of: account).leadTightest(now: Date.now.timeIntervalSince1970 * 1000)
    else { return shown.map { Text(verbatim: $0) } ?? (account.account == nil ? Text("Account not reported") : nil) }
    let used =
      window.limit.window == "seven_day"
      ? Text("\(window.percent)% of the week") : Text("\(window.percent)% of \(window.limit.windowName)")
    return shown.map { Text("\(Text(verbatim: $0)) · \(used)") } ?? used
  }

  @ViewBuilder private func accountMenu(_ account: AgentStatus) -> some View {
    if let email = account.account?.email {
      Button("Copy email", image: .copy) {
        UIPasteboard.general.string = email
        show(String(localized: "Copied"))
      }
    }
    if host.canUseForSessions(account), !host.isDefaultAgent(account) {
      Button(String(localized: "Set as default for new sessions", table: "Yuyu")) {
        run { try await host.changeAccount(.use(account.id), confirmed: [account]) }
      }.disabled(!host.canManageAccounts || busy)
    }
    Button("Rename", image: .edit) { renaming = account }.disabled(!host.state.isConnected || busy)
    Button(off(account) ? "Turn on" : "Turn off", image: .power) { setOff(account, off: !off(account)) }
      .disabled(!host.canManageAccounts || busy)
    Button(String(localized: "Remove from this computer…", table: "Yuyu"), role: .destructive) {
      askRemove(account)
    }.disabled(!host.canManageAccounts || busy)
    if account.canLogout == true && account.signIn == "signed-in" && !account.isOff {
      Button("Sign out…", image: .logout, role: .destructive) { askSignOut(account) }
    }
  }

  private func askSignOut(_ agent: AgentStatus) {
    confirm = Confirmation(
      title: String(localized: "Sign out of \(agent.name)?"),
      message: String(
        localized:
          "\(host.displayName) runs \(agent.harnessName ?? agent.name)'s own logout, so its terminal is signed out too."
      ),
      action: String(localized: "Sign out")
    ) { run { try await host.client.logOut(agent.id) } }
  }

  // MARK: New sessions

  @ViewBuilder private func newSessions(_ agent: AgentStatus) -> some View {
    let provider = host.defaultProviderView(for: agent.id)
    let start = host.startOptions(of: agent.id, picks: [:], provider: provider)
    let model = host.modelTitle(start, provider: provider, agentId: agent.id)?.words
    let effort = start.first { $0.category == .thoughtLevel && !$0.isBoolean }.flatMap(\.chosenName)
    let modes = admin.settings != nil && !modeChoices(agent).isEmpty
    let kettuOff = admin.settings?.mcp.kettu.off
    if model != nil || effort != nil || modes || kettuOff != nil {
      Section {
        // Its source is cut before its name.
        if let model {
          SetRow(Text("Model"), lead: .icon(.cpu)) { SetValue(text: Text(verbatim: model), cut: .head) }
        }
        if let effort { SetRow(Text("Reasoning effort"), lead: .icon(.think), value: Text(verbatim: effort)) }
        if modes {
          SetMenu(Text("Permission mode"), lead: .icon(.shield), value: Text(verbatim: modeName(agent))) {
            modeItems(agent)
          }
        }
        if let kettuOff {
          SetSwitch(
            Text("Kettu tools"), note: Text("Plans, artifacts and sessions of its own"), lead: .icon(.wrench),
            on: Binding(
              get: { !kettuOff.contains(agent.id) },
              set: { on in
                let next = on ? kettuOff.filter { $0 != agent.id } : kettuOff + [agent.id]
                run { try await admin.update(HostSettingsPatch().kettuServerOff(next)) }
              }))
        }
      } header: {
        Text("New sessions")
      } footer: {
        if model != nil { FormFootnoteMark { Text("The model and effort are the ones you used last.") } }
      }
      .disabled(!host.state.isConnected)
    }
  }

  private static let fullAccess: Set<String> = ["bypassPermissions", "agent-full-access", "danger-full-access"]

  private func modeName(_ agent: AgentStatus) -> String {
    guard let stored = admin.settings?.startModes[agent.id] else {
      return String(localized: "Follow \(agent.harnessName ?? agent.name)")
    }
    return modeChoices(agent).first { $0.value == stored }?.shownName ?? stored
  }

  private func modeItems(_ agent: AgentStatus) -> [PopItem] {
    let stored = admin.settings?.startModes[agent.id]
    let choose: (String?) -> Void = { mode in
      run { try await admin.update(HostSettingsPatch().startMode(agent.id, mode)) }
    }
    return modeChoices(agent).map { choice in
      let full = BotPermissionMode.isFullAccess(choice.value, agentId: agent.id, name: choice.name)
      return PopItem.row(
        choice.shownName, icon: Self.modeIcon(choice.value, agentId: agent.id), on: choice.value == stored, danger: full
      ) {
        guard choice.value != stored else { return }
        if full {
          Task {
            guard await AppLock.mayChooseFullAccess() else { return }
            choose(choice.value)
          }
        } else {
          choose(choice.value)
        }
      }
    } + [
      .line,
      .row(
        String(localized: "Follow \(agent.harnessName ?? agent.name)"), art: AgentMark(agent.id, size: 19),
        on: stored == nil
      ) { choose(nil) },
    ]
  }

  /// The agent's own modes from its cached options, Full access included.
  private func modeChoices(_ agent: AgentStatus) -> [ConfigOption.Choice] {
    guard let entry = host.agentOptions.first(where: { $0.agentId == agent.id }) else { return [] }
    return admin.settings?.startModeChoices(entry, hostVersion: admin.details?.version ?? host.info.version) ?? []
  }

  private static func modeIcon(_ value: String, agentId: String) -> ImageResource {
    if fullAccess.contains(value) || BotPermissionMode.isKimiAuto(agentId: agentId, mode: value) {
      return .lock
    }
    let lower = value.lowercased()
    if lower.contains("plan") || lower.contains("read") { return .plan }
    if lower.contains("accept") || lower.contains("edit") { return .fileEdit }
    if lower.contains("auto") { return .auto }
    return .shield
  }

  // MARK: Context

  private var antigravityThreshold: HostSettings.Harness.AutoCompactThreshold? {
    admin.settings?.agents["antigravity"]?.autoCompactThreshold
  }

  private var antigravityThresholdPercent: Int? {
    if case .percent(let value) = antigravityThreshold { return value }
    return nil
  }

  private var antigravityThresholdValue: Text {
    switch antigravityThreshold {
    case .off: Text("Off")
    case .percent(let value): Text(verbatim: "\(value)%")
    case nil: Text("Auto (\(HostSettings.Harness.AutoCompactThreshold.defaultPercent)%)")
    }
  }

  private func antigravityThresholdItems() -> [PopItem] {
    let current = antigravityThreshold
    let defaultPercent = HostSettings.Harness.AutoCompactThreshold.defaultPercent
    let presets = HostSettings.Harness.AutoCompactThreshold.presets
    let customPercent: Int? =
      if case .percent(let value) = current, !presets.contains(value) { value } else { nil }
    var items: [PopItem] = [
      PopItem.row(String(localized: "Off"), icon: .unavailable, on: current == .off) {
        setAntigravityThreshold(.off)
      },
      .line,
    ]
    items += presets.map { step -> PopItem in
      let isDefault = step == defaultPercent
      let selected = isDefault ? (current == nil || current == .percent(step)) : current == .percent(step)
      return PopItem.row(
        "\(step)%",
        value: isDefault ? String(localized: "Default") : nil,
        on: selected
      ) {
        setAntigravityThreshold(isDefault ? nil : .percent(step))
      }
    }
    items += [
      .line,
      PopItem.row(
        String(localized: "Another value…"),
        icon: .edit,
        value: customPercent.map { "\($0)%" },
        on: customPercent != nil
      ) {
        typingAntigravityThreshold = true
      },
    ]
    return items
  }

  private func setAntigravityThreshold(_ value: HostSettings.Harness.AutoCompactThreshold?) {
    run { try await admin.update(HostSettingsPatch().autoCompactThreshold("antigravity", value)) }
  }

  @ViewBuilder private func context(_ agent: AgentStatus) -> some View {
    let showAntigravity = agent.harnessKey == "antigravity" && host.supportsAntigravityThreshold
    if showAntigravity || compact != nil || (compactOld && claude != nil) || claude != nil {
      Section {
        if showAntigravity {
          SetMenu(
            Text("Auto-compact at"), lead: .icon(.compact), value: antigravityThresholdValue
          ) {
            antigravityThresholdItems()
          }
          .disabled(busy)
        } else if let compact {
          SetPush {
            AutoCompactPage(host: host, agent: agent, settings: $compact)
          } label: {
            SetRow(
              Text(CompactText.title(compact.unit)), lead: .icon(.compact), value: CompactText.shown(compact))
          }
        } else if compactOld, let claude {
          SetMenu(
            Text("Auto-compact window"), lead: .icon(.compact),
            value: claude.defaultWindow.map { Text(verbatim: CompactText.value($0, unit: "window")) } ?? Text("Auto")
          ) {
            [
              PopItem.row(String(localized: "Auto"), on: claude.defaultWindow == nil) {
                setClaude(agent, .autoCompactWindow(model: nil, tokens: nil))
              }
            ]
              + ClaudeSettings.windowSteps.map { tokens in
                .row(CompactText.value(tokens, unit: "window"), on: tokens == claude.defaultWindow) {
                  setClaude(agent, .autoCompactWindow(model: nil, tokens: tokens))
                }
              }
          }
        }
        if let claude {
          SetMenu(Text("Prompt cache"), lead: .icon(.clock), value: cacheName(claude.promptCacheTtl)) {
            [
              PopItem.row(String(localized: "Auto"), on: claude.promptCacheTtl == nil) {
                setClaude(agent, .promptCacheTtl(nil))
              }
            ]
              + ClaudeSettings.cacheDurations.map { ttl in
                .row(
                  ttl == "1h" ? String(localized: "1 hour") : String(localized: "5 minutes"),
                  on: ttl == claude.promptCacheTtl
                ) { setClaude(agent, .promptCacheTtl(ttl)) }
              }
          }
        }
      } header: {
        Text("Context")
      } footer: {
        if showAntigravity {
          FormFootnoteMark {
            Text(
              "How full the context window gets before Kettu automatically sends /compact after a turn (85% by default); choose Off to disable. This is Kettu\u{2019}s threshold compaction, separate from agy\u{2019}s own compaction and the Idle sessions switch."
            )
          }
        }
      }
      .disabled(!host.state.isConnected)
    }
  }

  private func cacheName(_ ttl: String?) -> Text {
    switch ttl {
    case nil: Text("Auto")
    case "1h": Text("1 hour")
    default: Text("5 minutes")
    }
  }

  private func readCompact(_ id: String) async {
    do {
      let latest = try await host.client.autoCompact(id)
      if !Task.isCancelled { compact = latest }
    } catch let error as HostRequestError where error.unknownMethod {
      if !Task.isCancelled { compactOld = true }
    } catch {
      // A harness with no such setting shows no row for it.
      if !Task.isCancelled { compact = nil }
    }
  }

  private func setClaude(_ agent: AgentStatus, _ change: ClaudeSettingChange) {
    run {
      try await host.client.setClaudeSetting(agent.id, change)
      claude = try await host.client.claudeSettings(agent.id)
    }
  }

  // MARK: Models

  @ViewBuilder private func moreModels(_ agent: AgentStatus) -> some View {
    let providers = AgentProviderRouting.supportsModelProviders(agent.id) && admin.providers != nil
    let own = admin.settings?.workflow?.customModels
    if providers || own != nil {
      Section {
        if providers {
          let bound = host.boundProviders(for: agent.id).map(\.provider)
          let lead: SetLead = bound.count == 1 ? .view(ProviderMark(provider: bound[0])) : .icon(.plug)
          SetLink(.manage(host.id, .providers)) {
            SetRow(
              Text("From model providers"), lead: lead,
              value: bound.map(\.name).nonEmptyList.map { Text(verbatim: $0) } ?? Text("None"))
          }
        }
        if let own {
          SetPush {
            OwnModelsPage(host: host, agent: agent)
          } label: {
            SetRow(
              Text("Your own model IDs"), lead: .icon(.tag), value: Text(own[agent.id]?.count ?? 0, format: .number))
          }
        }
      } header: {
        Text("More models")
      }
    }
  }

  // MARK: What it runs on

  private func runsOn(_ agent: AgentStatus) -> some View {
    Section {
      if let harnessId = agent.harnessId ?? (agent.isDefault == true ? agent.id : nil) {
        let defaultId = host.harnessStatuses.first { $0.harnessKey == agent.harnessKey }?.id ?? harnessId
        SetLink(.manage(host.id, .harness(defaultId))) {
          SetRow(Text("Harness"), lead: .icon(.command)) {
            HStack(spacing: 7) {
              if agent.availableUpdate != nil { Pill("Update", tone: .blue) }
              SetValue(text: Text(verbatim: agent.programVersion ?? agent.harnessName ?? agent.name))
            }
          }
        }
      }
      if let folder = agent.configDir?.runs {
        let shown = NewSessionView.shortPath(folder)
        Button {
          UIPasteboard.general.string = folder
          show(String(localized: "Path copied"))
        } label: {
          SetRow(Text("Config folder"), lead: .icon(.folder), value: Text(verbatim: shown), monoValue: true)
        }
        .accessibilityHint(Text("Copies the path"))
      }
      if admin.settings?.agentProxies != nil {
        SetMenu(Text("Proxy"), lead: .icon(.globe), value: proxyName(agent)) { proxyItems(agent) }
          .disabled(!host.state.isConnected)
      }
    } header: {
      Text("Runs on")
    } footer: {
      if let task = agent.task, task.state == "failed" {
        FormFootnoteMark {
          Text(task.error ?? String(localized: "The update failed.")).foregroundStyle(Palette.danger)
        }
      }
    }
  }

  private func proxyName(_ agent: AgentStatus) -> Text {
    switch admin.settings?.agentProxies?[agent.id]?.mode {
    case "direct": Text("None")
    case "custom": Text("Its own")
    default: Text("Follow computer")
    }
  }

  private func proxyItems(_ agent: AgentStatus) -> [PopItem] {
    let mode = admin.settings?.agentProxies?[agent.id]?.mode ?? "follow"
    return [
      .row(String(localized: "Follow computer"), icon: .computer, on: mode == "follow") {
        run { try await admin.update(HostSettingsPatch().agentProxy(agent.id, nil)) }
      },
      .row(String(localized: "None"), icon: .unavailable, on: mode == "direct") {
        run { try await admin.update(HostSettingsPatch().agentProxy(agent.id, .init(mode: "direct"))) }
      },
      .row(String(localized: "Its own…"), icon: .edit, on: mode == "custom") { settingProxy = true },
    ]
  }

  // MARK: On and off

  private func off(_ account: AgentStatus) -> Bool {
    admin.settings?.disabledAgents.contains(account.id) ?? account.isOff
  }

  private var isOn: Bool { accounts.contains { !off($0) } }

  private func askTurnOffAll() {
    let targets = accounts.filter { !off($0) }
    let ids = targets.map(\.id)
    confirm = Confirmation(
      title: String(localized: "Turn off all accounts…", table: "Yuyu"),
      message: String(localized: "Running sessions on \(host.displayName) for these accounts will stop. Sign-ins and settings stay.", table: "Yuyu"),
      action: String(localized: "Turn off")
    ) { run { try await host.changeAccount(.disableGroup(ids), confirmed: targets) } }
  }

  private func setOff(_ account: AgentStatus, off: Bool) {
    if !off { return run { try await host.changeAccount(.disabled(account.id, false), confirmed: [account]) } }
    confirm = Confirmation(
      title: String(localized: "Turn off \(identity(account))?"),
      message: String(localized: "Running sessions on \(host.displayName) for this account will stop. Sign-in and settings stay.", table: "Yuyu"),
      action: String(localized: "Turn off")
    ) { run { try await host.changeAccount(.disabled(account.id, true), confirmed: [account]) } }
  }

  private func askRemove(_ account: AgentStatus) {
    confirm = Confirmation(
      title: String(localized: "Remove \(identity(account)) from \(host.displayName)?", table: "Yuyu"),
      message: String(localized: "Running sessions will stop. History, files and the program stay. This does not sign you out.", table: "Yuyu"),
      action: String(localized: "Remove")
    ) {
      run {
        try await host.changeAccount(.remove(account.id), confirmed: [account])
        if let next = AgentAccountSelection.viewed(
          in: accounts, requested: agentId, picked: picked, afterRemoving: account.id)
        {
          picked = next.id == agentId ? nil : next.id
        } else {
          dismiss()
        }
      }
    }
  }

  private func run(_ action: @escaping () async throws -> Void) {
    guard !busy, host.state.isConnected, app.host(host.id) === host,
      app.stackPath.wrappedValue.last == .manage(host.id, .agent(agentId)) else { return }
    busy = true
    Task {
      defer { busy = false }
      do { try await action() } catch { failure = error.localizedDescription }
    }
  }
}

extension ConfigOption {
  /// The name of what is chosen, as the agent lists it.
  var chosenName: String? {
    guard case .string(let value) = value else { return nil }
    return choices?.first { $0.value == value }?.shownName ?? (value.isEmpty ? nil : value)
  }
}

/// Each window of an account's plan: how much is used, how far its time has gone, and when it runs
/// out at this pace.
private struct AgentLimits: View {
  let host: HostModel
  let agent: AgentStatus
  @AppStorage(PlanLimitDisplayMode.storageKey) private var mode = PlanLimitDisplayMode.used

  var body: some View {
    let now = Date.now.timeIntervalSince1970 * 1000
    if !agent.isOff {
      ForEach(host.planLimits(of: agent).cardWindows(now: now), id: \.limit.window) { window in
        // Drawn again each minute, for the reset time and the pace.
        TimelineView(.everyMinute) { context in
          row(window, now: context.date.timeIntervalSince1970 * 1000)
        }
        .formRowInsets(EdgeInsets(top: 11, leading: 14, bottom: 13, trailing: 14))
      }
    }
  }

  private func row(_ window: CardWindow, now: Double) -> some View {
    let pace = window.pace(now: now)
    return VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .firstTextBaseline, spacing: 7) {
        Text(verbatim: name(window)).font(Typography.scaled(15, relativeTo: .subheadline)).foregroundStyle(Palette.ink)
        if let reset = reset(window, now: now) {
          Text(verbatim: reset).font(Typography.facts).foregroundStyle(Palette.ink3).monospacedDigit()
        }
        Spacer(minLength: 8)
        Text(verbatim: window.formattedPercent(in: mode))
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline)).foregroundStyle(Palette.ink)
          .monospacedDigit()
          .accessibilityLabel(Text(verbatim: mode.spokenPercent(window.shownPercent(in: mode))))
      }
      SetPaceBar(
        fraction: window.shownShare(in: mode), pace: pace.map { mode == .left ? 1 - $0 : $0 },
        tone: Palette.limit(window.level)
      )
      .padding(.top, 9)
      if let left = window.runsOut(now: now) {
        Text("Est. runs out in \(left)").font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.warning)
          .padding(.top, 7)
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func name(_ window: CardWindow) -> String {
    switch window.limit.window {
    case "seven_day": return String(localized: "Week")
    case "five_hour": return String(localized: "5 hours")
    default: break
    }
    let title = window.limit.title
    return title.model.map { "\(title.name) · \($0)" } ?? title.name
  }

  /// "resets Thu 9:00", or once used up, when it comes back.
  private func reset(_ window: CardWindow, now: Double) -> String? {
    guard let resetsAt = window.limit.resetsAt, !window.limit.isStale(now: now) else { return nil }
    if window.reached { return String(localized: "back at \(UsageFormat.reset(resetsAt))") }
    return String(localized: "resets \(UsageFormat.reset(resetsAt))")
  }
}

extension CardWindow {
  /// How much of the window's time has gone; nil without a known length and reset.
  fileprivate func pace(now: Double) -> Double? {
    guard let length = limit.length, length > 0, let resetsAt = limit.resetsAt, !limit.isStale(now: now) else {
      return nil
    }
    let gone = 1 - (resetsAt - now) / length
    return (0...1).contains(gone) ? gone : nil
  }

  /// How long until it is used up at the pace so far, when that is before it resets.
  fileprivate func runsOut(now: Double) -> String? {
    guard !reached, let gone = pace(now: now), gone > 0.05, percent > 5, let length = limit.length,
      let resetsAt = limit.resetsAt
    else { return nil }
    let left = Double(100 - percent) / Double(percent) * gone * length
    guard left < resetsAt - now, left > 0 else { return nil }
    return Duration.milliseconds(left).formatted(
      .units(allowed: [.days, .hours, .minutes], width: .narrow, maximumUnitCount: 2))
  }
}

/// Which value of the auto-compact setting is being changed: every model's, or one model's.
struct CompactTarget: Identifiable {
  let model: String?
  let name: String
  let value: Int?

  var id: String { model ?? "" }
}

/// How the auto-compact setting is written, in the harness's own unit.
enum CompactText {
  static func title(_ unit: String) -> LocalizedStringKey {
    switch unit {
    case "window": "Auto-compact window"
    case "trigger": "Auto-compact at"
    case "percent": "Auto-compact at"
    case "reserve": "Kept free before compacting"
    default: "Auto-compact"
    }
  }

  static func footer(_ unit: String, harness: String) -> LocalizedStringKey {
    switch unit {
    case "window": "How many tokens of a conversation \(harness) lets build up before it compacts it."
    case "trigger": "The token count at which \(harness) compacts a conversation."
    case "percent": "How full of its context window \(harness) lets a conversation get before it compacts it."
    case "reserve": "How many tokens of its context window \(harness) keeps free; it compacts when they run out."
    default: "When \(harness) compacts a conversation."
    }
  }

  /// 272K, 1M, 80%.
  static func value(_ value: Int, unit: String) -> String {
    if unit == "percent" { return "\(value)%" }
    if value >= 1_000_000 && value % 1_000_000 == 0 { return "\(value / 1_000_000)M" }
    if value >= 1000 && value % 1000 == 0 { return "\(value / 1000)K" }
    return value.formatted()
  }

  /// "272K", "1M", "1.5M", "80" as typed; nil when it is no value.
  static func parse(_ text: String, unit: String) -> Int? {
    let typed = text.trimmingCharacters(in: .whitespaces).uppercased().replacingOccurrences(of: ",", with: "")
      .replacingOccurrences(of: "%", with: "")
    guard !typed.isEmpty else { return nil }
    let factor: Double = typed.hasSuffix("M") ? 1_000_000 : typed.hasSuffix("K") ? 1000 : 1
    let digits = factor == 1 ? typed : String(typed.dropLast())
    guard let number = Double(digits.trimmingCharacters(in: .whitespaces)) else { return nil }
    return Int((number * factor).rounded())
  }

  /// The steps offered under the field, within the range the harness takes.
  static func presets(_ settings: AutoCompactSettings) -> [Int] {
    let steps: [Int] =
      settings.unit == "percent"
      ? [50, 60, 70, 75, 80, 85, 90, 95, 98, 100]
      : settings.unit == "reserve"
        ? [8_000, 16_000, 20_000, 32_000, 40_000, 50_000, 64_000, 80_000, 100_000, 128_000]
        : [100_000, 128_000, 200_000, 256_000, 272_000, 300_000, 400_000, 500_000, 750_000, 1_000_000]
    return steps.filter(settings.takes)
  }
}

extension CompactText {
  /// The setting in a row: every model's value, or how many models have their own.
  static func shown(_ settings: AutoCompactSettings) -> Text {
    let own = settings.models?.count { $0.value != nil || $0.other != nil } ?? 0
    if let all = settings.all { return Text(verbatim: value(all, unit: settings.unit)) }
    if let other = settings.allOther { return Text(verbatim: other) }
    return own > 0 ? Text("^[\(own) model](inflect: true) set") : Text("Auto")
  }
}

/// When an agent compacts a conversation: for every model, and for the ones with their own value.
struct AutoCompactPage: View {
  let host: HostModel
  let agent: AgentStatus
  @Binding var settings: AutoCompactSettings?
  @State private var typing: CompactTarget?
  @State private var failure: String?

  private var name: String { agent.harnessName ?? agent.name }

  var body: some View {
    Form {
      if let settings {
        let models = settings.models ?? []
        let own = models.filter { $0.value != nil || $0.other != nil }
        Section {
          row(
            CompactTarget(model: nil, name: String(localized: "All models"), value: settings.all),
            other: settings.allOther, settings)
        } footer: {
          FormFootnoteMark { Text(CompactText.footer(settings.unit, harness: name)) }
        }
        if !models.isEmpty {
          Section {
            ForEach(own, id: \.model) { model in
              row(
                CompactTarget(model: model.model, name: model.name ?? model.model, value: model.value),
                other: model.other, settings)
            }
            let unset = models.filter { $0.value == nil && $0.other == nil }
            if !unset.isEmpty {
              PopButton {
                unset.map { model in
                  .row(model.name ?? model.model) {
                    typing = CompactTarget(model: model.model, name: model.name ?? model.model, value: nil)
                  }
                }
              } label: {
                Label("Add a model", image: .plus).labelStyle(TintedLabelStyle())
                  .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
              }
            }
          } header: {
            Text("Models with their own")
          } footer: {
            if let file = settings.file {
              FormFootnoteMark { Text("Kept in \(Text(verbatim: NewSessionView.shortPath(file)))") }
            }
          }
        }
      }
    }
    .formPage(Text(CompactText.title(settings?.unit ?? "window")), subtitle: Text(verbatim: name))
    .disabled(!host.state.isConnected)
    .drawer(item: $typing) { target in
      if let settings { CompactValueDrawer(settings: settings, target: target) { set(target, $0) } }
    }
    .failureAlert($failure)
  }

  private func row(_ target: CompactTarget, other: String?, _ settings: AutoCompactSettings) -> some View {
    let value =
      target.value.map { Text(verbatim: CompactText.value($0, unit: settings.unit)) }
      ?? other.map { Text(verbatim: $0) } ?? Text("Auto")
    return SetMenu(Text(verbatim: target.name), value: value) {
      let presets = CompactText.presets(settings)
      return [PopItem.row(String(localized: "Auto"), on: target.value == nil && other == nil) { set(target, nil) }]
        + presets.map { step in
          .row(CompactText.value(step, unit: settings.unit), on: step == target.value) { set(target, step) }
        } + [.line, .row(String(localized: "Another value…"), icon: .edit) { typing = target }]
    }
  }

  private func set(_ target: CompactTarget, _ value: Int?) {
    Task {
      do {
        try await host.client.setAutoCompact(agent.id, model: target.model, value: value)
        settings = try await host.client.autoCompact(agent.id)
      } catch {
        failure = error.localizedDescription
      }
    }
  }
}

/// A value typed for the auto-compact setting, in the harness's own unit.
private struct CompactValueDrawer: View {
  let settings: AutoCompactSettings
  let target: CompactTarget
  let save: (Int?) -> Void
  @Environment(\.putAway) private var putAway
  @State private var text = ""

  private var typed: Int? { CompactText.parse(text, unit: settings.unit) }
  private var valid: Bool { typed.map(settings.takes) ?? false }

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text(verbatim: target.name))
      SetFieldCard {
        SetField(
          name: settings.unit == "percent" ? Text("Percent") : Text("Tokens"),
          prompt: Text(verbatim: settings.unit == "percent" ? "80" : "272K"), text: $text, mono: true,
          keyboard: .asciiCapable
        ) {
          if settings.unit == "percent" { Text(verbatim: "%").foregroundStyle(Palette.ink3) }
        }
      }
      SetNote(typed != nil && !valid ? Text("It does not take that value.") : Text(CompactText.title(settings.unit)))
      Button("Save") {
        guard let typed else { return }
        save(typed)
        putAway()
      }
      .buttonStyle(.primary(.large, fill: true))
      .disabled(!valid)
      .padding(16)
    }
    .drawerHeight(.fit)
    .onAppear {
      if let value = target.value { text = CompactText.value(value, unit: settings.unit).replacing("%", with: "") }
    }
  }
}

/// A custom percentage threshold (10–100) typed for Antigravity post-turn auto-compaction.
private struct AntigravityCompactDrawer: View {
  let initial: Int?
  let save: (Int) -> Void
  @Environment(\.putAway) private var putAway
  @State private var text = ""

  private var trimmed: String {
    text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "%", with: "")
  }
  private var typed: Int? {
    guard !trimmed.isEmpty else { return nil }
    return Int(trimmed)
  }
  private var valid: Bool {
    typed.map(HostSettings.Harness.AutoCompactThreshold.range.contains) ?? false
  }

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Auto-compact at"))
      SetFieldCard {
        SetField(
          name: Text("Percent"),
          prompt: Text(verbatim: "\(HostSettings.Harness.AutoCompactThreshold.defaultPercent)"),
          text: $text, mono: true, keyboard: .numberPad
        ) {
          Text(verbatim: "%").foregroundStyle(Palette.ink3)
        }
      }
      SetNote(
        !trimmed.isEmpty && !valid
          ? Text("Enter a whole number from 10 to 100.")
          : Text("Enter a percent from 10 to 100."))
      Button("Save") {
        guard let typed, valid else { return }
        save(typed)
        putAway()
      }
      .buttonStyle(.primary(.large, fill: true))
      .disabled(!valid)
      .padding(16)
    }
    .drawerHeight(.fit)
    .onAppear {
      if let initial { text = "\(initial)" }
    }
  }
}

/// The model ids typed in for an agent, beside the ones it lists itself.
struct OwnModelsPage: View {
  let host: HostModel
  let agent: AgentStatus
  @State private var adding = false
  @State private var failure: String?

  private var all: [String: [String]] { host.admin.settings?.workflow?.customModels ?? [:] }
  private var own: [String] { all[agent.id] ?? [] }

  var body: some View {
    Form {
      Section {
        ForEach(own, id: \.self) { id in
          SetRow(Text(verbatim: id), lead: .icon(.tag), mono: true) {
            Button {
              save(own.filter { $0 != id })
            } label: {
              Image(icon: .minusCircle).font(Typography.icon(19)).foregroundStyle(Palette.danger)
                .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.vertical, -8)
            .padding(.trailing, -10)
            .accessibilityLabel(Text("Remove \(id)"))
          }
        }
        Button {
          adding = true
        } label: {
          Label("Add a model ID", image: .plus).labelStyle(TintedLabelStyle())
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
      } footer: {
        FormFootnoteMark {
          Text(
            "For a model \(agent.harnessName ?? agent.name) takes but does not list. Written exactly as it names it.")
        }
      }
    }
    .formPage(Text("Your own model IDs"), subtitle: Text(verbatim: agent.name))
    .disabled(!host.state.isConnected)
    .drawer(isPresented: $adding) {
      TextDrawer(
        title: Text("Add a model ID"), prompt: "claude-sonnet-4-5", initial: "", note: nil, limit: 200, mono: true
      ) { id in
        guard !own.contains(id) else { return }
        var next = all
        next[agent.id] = own + [id]
        try await host.admin.update(HostSettingsPatch().customModels(next))
      }
    }
    .failureAlert($failure)
  }

  private func save(_ ids: [String]) {
    var next = all
    next[agent.id] = ids.isEmpty ? nil : ids
    Task {
      do { try await host.admin.update(HostSettingsPatch().customModels(next)) } catch {
        failure = error.localizedDescription
      }
    }
  }
}

/// The proxy one agent reaches the network by, when it is not the computer's.
private struct AgentProxyDrawer: View {
  let host: HostModel
  let agent: AgentStatus
  @Environment(\.putAway) private var putAway
  @State private var url = ""
  @State private var noProxy = ""
  @State private var saving = false
  @State private var failure: String?

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Proxy for \(agent.name)"))
      SetFieldCard {
        SetField(
          Text("Address"), prompt: Text(verbatim: "http://127.0.0.1:7890"), text: $url, mono: true, keyboard: .URL)
        SetField(Text("Not for"), prompt: Text(verbatim: "localhost, 10.0.0.0/8"), text: $noProxy, mono: true)
      }
      SetNote(Text("The next session uses it; running ones keep what they have."))
      Button("Save", action: save)
        .buttonStyle(.primary(.large, fill: true))
        .disabled(saving || url.trimmingCharacters(in: .whitespaces).isEmpty)
        .padding(16)
    }
    .drawerHeight(.fit)
    .failureAlert($failure)
    .onAppear {
      guard let proxy = host.admin.settings?.agentProxies?[agent.id], proxy.mode == "custom" else { return }
      url = proxy.url ?? ""
      noProxy = proxy.noProxy ?? ""
    }
  }

  private func save() {
    saving = true
    let proxy = HostSettings.AgentProxy(
      mode: "custom", url: url.trimmingCharacters(in: .whitespaces),
      noProxy: noProxy.trimmingCharacters(in: .whitespaces))
    Task {
      defer { saving = false }
      do {
        try await host.admin.update(HostSettingsPatch().agentProxy(agent.id, proxy))
        putAway()
      } catch {
        failure = error.localizedDescription
      }
    }
  }
}
