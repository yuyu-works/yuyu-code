import SwiftUI
import YuyuKit

/// A new Bot on one page: what it starts from, who it is, what it runs on and what it can touch.
/// Everything else has a setting of its own once it is there.
struct NewBotPage: View {
  let hostId: String?
  let prefill: NewBotRoute.Prefill?

  @Environment(AppModel.self) private var app

  /// The example it starts from; nil for a blank one or one that was suggested.
  @State private var example: BotExampleSpec?
  @State private var home: String
  @State private var lastHomeName: String = ""
  @State private var homeSwitchedNotice: NewBotHomeSwitchNotice?
  @State private var name: String
  @State private var avatar: BotAvatar
  @State private var agentId: String
  @State private var model: String?
  @State private var effort: String?
  @State private var grants: [BotGrant]
  @State private var role: String
  @State private var picking = false
  @State private var writing = false
  @State private var adding = false
  @State private var full: NewBotFormPolicy.PendingFullGrantConfirmation?
  @State private var queuedFullGrants: [NewBotFormPolicy.PendingFullGrantConfirmation] = []
  @State private var verifiedFullGrantIds: Set<String> = []
  @State private var isVisible = false
  @State private var creating = false
  @State private var preparing: Task<Void, Never>?
  @State private var failure: String?
  @FocusState private var naming: Bool

  init(hostId: String?, prefill: NewBotRoute.Prefill? = nil) {
    self.hostId = hostId
    self.prefill = prefill
    let start = prefill == nil ? BotExampleSpec.all.first : nil
    _example = State(initialValue: start)
    _home = State(initialValue: hostId ?? "")
    _name = State(initialValue: prefill?.name ?? start.map { BotV2Labels.exampleName($0.id) } ?? "")
    _avatar = State(initialValue: prefill?.avatar ?? start?.avatar ?? .preset(preset: .fox, palette: .fox))
    _agentId = State(initialValue: prefill?.agentId ?? "")
    _model = State(initialValue: prefill?.model)
    _effort = State(initialValue: prefill?.effort)
    _grants = State(initialValue: prefill?.grants ?? [])
    _role = State(initialValue: prefill?.roleMarkdown ?? start.map { BotV2Labels.exampleRoleMarkdown($0.id) } ?? "")
  }

  private var hostSnapshot: [NewBotHostChoice] {
    app.hosts.map { NewBotHostChoice(id: $0.id, name: $0.displayName, online: $0.state.isConnected) }
  }

  private var host: HostModel? {
    guard !home.isEmpty else { return nil }
    return app.host(home)
  }

  private var availableAgentIds: [String] {
    host?.botAgentChoices.map(\.id) ?? []
  }

  private var online: Bool { host?.state.isConnected == true }
  private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
  /// What the chosen agent is called by the computer: the one picked, else its first.
  private var agent: String { agentId.isEmpty ? availableAgentIds.first ?? "claude-code" : agentId }

  var body: some View {
    Form {
      if prefill == nil {
        Section {
          starts.formBareRow()
        } header: {
          Text("Start from")
        }
      }
      Section {
        if example == nil { pictureRow }
        HStack(spacing: 16) {
          Text("Name").foregroundStyle(Palette.ink)
          TextField(
            "Name", text: Binding(get: { name }, set: { if !creating { name = $0 } }),
            prompt: Text("Such as Dev").foregroundStyle(Palette.faint)
          )
          .multilineTextAlignment(.trailing)
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .focused($naming)
          .submitLabel(.done)
        }
        Button {
          writing = true
        } label: {
          HStack(spacing: 12) {
            BotRowText(Text("Role"), note: Text(verbatim: roleLine))
              .frame(maxWidth: .infinity, alignment: .leading)
            Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint)
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      } header: {
        Text("Identity")
      }
      Section {
        if let host { homeRow(host) }
        if let host, !online {
          Text("\(VisibleText.singleLine(host.displayName)) is offline.")
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
        }
        if let notice = homeSwitchedNotice {
          HStack(alignment: .top, spacing: 8) {
            Image(icon: .alert)
              .font(Typography.icon(14))
              .foregroundStyle(Palette.warning)
              .padding(.top, 2)
            Text(
              "\(notice.fromName) is no longer available. Home computer switched to \(notice.toName).",
              tableName: "Yuyu"
            )
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
          }
        }
        if let host { agentRow(host) }
      } header: {
        Text("Runs on")
      }
      Section {
        ForEach(grants) { grant in place(grant) }
        Button {
          adding = true
        } label: {
          Label("Add a project, folder or computer", image: .plus).foregroundStyle(Palette.primaryInk)
        }
        .disabled(!online)
      } header: {
        Text("Can touch")
      } footer: {
        FormFootnoteMark {
          Text(
            "Optional. \(trimmedName.isEmpty ? String(localized: "It") : trimmedName) asks in the chat when it needs more. Channels, webhooks and limits can wait until later."
          )
        }
      }
    }
    .disabled(creating)
    .formPage(Text("New Bot"))
    .scrollDismissesKeyboard(.interactively)
    .navigationBarBackButtonHidden()
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        Button("Close", image: .close) {
          preparing?.cancel()
          app.goBack()
        }.labelStyle(.iconOnly)
      }
      ToolbarItem(placement: .confirmationAction) {
        Button(creating ? "Creating…" : "Create", action: create)
          .disabled(trimmedName.isEmpty || !online || creating)
      }
    }
    .navigationDestination(isPresented: $writing) {
      BotRoleEditor(name: trimmedName, role: role) { text in
        guard !creating else { return false }
        role = text
        return true
      }
    }
    .drawer(isPresented: $picking) {
      BotAvatarPicker(initialAvatar: avatar, botName: name) { if !creating { avatar = $0 } }
    }
    .drawer(isPresented: $adding) {
      if let host {
        let drawerHostId = host.id
        BotAddPlacesDrawer(host: host, name: trimmedName, existing: grants) { added in
          guard !creating, home == drawerHostId else { return }
          verifiedFullGrantIds.formUnion(added.filter(\.isFullAccess).map(\.id))
          grants = BotGrant.merging(grants, with: added)
        }
      }
    }
    .onDisappear {
      isVisible = false
      preparing?.cancel()
    }
    .onAppear {
      isVisible = true
      reconcileHome(initial: true)
      reconcileAgent()
    }
    .onChange(of: hostSnapshot) {
      reconcileHome(initial: false)
    }
    .onChange(of: availableAgentIds) {
      reconcileAgent()
    }
    .task(id: "\(host?.id ?? "")/\(online)") {
      guard let host, online else { return }
      if host.agentOptions.isEmpty { await host.refreshAgentOptions() }
      await host.refreshBotTargets()
      if grants.contains(where: { if case .ssh = $0 { true } else { false } }) {
        await host.refreshSshServers()
      }
    }
    .alert(
      "Give full access?",
      isPresented: Binding(
        get: { full != nil },
        set: {
          if !$0 {
            full = nil
            advanceFullAlertQueue()
          }
        }
      ),
      presenting: full
    ) { pending in
      Button("Give full access", role: .destructive) {
        Task {
          guard !creating, await AppLock.mayChooseFullAccess(), !creating else { return }
          let result = NewBotFormPolicy.applyFullGrantConfirmation(
            pending: pending,
            currentHomeId: home,
            grants: grants,
            verifiedFullGrantIds: verifiedFullGrantIds
          )
          grants = result.grants
          verifiedFullGrantIds = result.verifiedFullGrantIds
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: { pending in
      let targetHost = app.host(pending.hostId)
      let placeName =
        targetHost.map { BotPlaces.dialogTarget(pending.grant, on: $0, app: app) }
        ?? VisibleText.singleLine(pending.grant.displayName)
      let safeBotName = VisibleText.singleLine(trimmedName)
      Text(
        "\(safeBotName.isEmpty ? String(localized: "It") : safeBotName) then edits files and runs commands in \(placeName) without asking."
      )
    }
    .failureAlert($failure)
  }

  // MARK: Start from

  private var starts: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(BotExampleSpec.all) { item in
          start(on: example == item, name: BotV2Labels.exampleTitle(item.id), line: BotV2Labels.exampleLine(item.id)) {
            BotAvatarView(
              avatar: item.avatar, size: 30, fallbackName: BotV2Labels.exampleTitle(item.id), ground: Palette.card,
              showStatusDot: false, quiet: true)
          } pick: {
            begin(from: item)
          }
        }
        start(on: example == nil, name: String(localized: "Blank"), line: nil) {
          Image(icon: .plus).font(Typography.icon(21)).foregroundStyle(Palette.ink).frame(width: 30, height: 30)
        } pick: {
          begin(from: nil)
        }
      }
      .padding(.vertical, 2)
      .padding(.horizontal, 16)
    }
    .scrollIndicators(.hidden)
    .padding(.horizontal, -16)
  }

  private func start<Art: View>(
    on: Bool, name: String, line: String?, @ViewBuilder art: () -> Art, pick: @escaping () -> Void
  ) -> some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    return Button(action: pick) {
      VStack(spacing: 1) {
        art().padding(.bottom, 7)
        Text(verbatim: name).font(Typography.scaled(14, .medium, relativeTo: .subheadline)).foregroundStyle(Palette.ink)
        if let line {
          Text(verbatim: line).font(Typography.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
        }
      }
      .lineLimit(1)
      .padding(.horizontal, 8)
      .padding(.vertical, 12)
      .frame(minWidth: 95, minHeight: 92)
      .background {
        if on {
          shape.fill(Palette.primaryBg).strokeBorder(Palette.control, lineWidth: 1.5)
        } else {
          Color.clear.raised(.card, in: shape)
        }
      }
      .contentShape(shape)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// Another start brings its own name, picture and role, unless they were changed by hand.
  private func begin(from next: BotExampleSpec?) {
    guard !creating, next != example else { return }
    let was = example
    if trimmedName.isEmpty || trimmedName == was.map({ BotV2Labels.exampleName($0.id) }) {
      name = next.map { BotV2Labels.exampleName($0.id) } ?? ""
    }
    if role.isEmpty || role == was.map({ BotV2Labels.exampleRoleMarkdown($0.id) }) {
      role = next.map { BotV2Labels.exampleRoleMarkdown($0.id) } ?? ""
    }
    if let next { avatar = next.avatar }
    withAnimation(.snappy(duration: 0.2)) { example = next }
    if next == nil, trimmedName.isEmpty { naming = true }
  }

  private var pictureRow: some View {
    Button {
      picking = true
    } label: {
      HStack(spacing: 12) {
        Text("Picture").foregroundStyle(Palette.ink).frame(maxWidth: .infinity, alignment: .leading)
        BotAvatarView(
          avatar: avatar, size: 30, fallbackName: name, ground: Palette.card, showStatusDot: false, quiet: true)
        Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private var roleLine: String {
    let words = BotDisplay.roleFirstSentence(role, name: trimmedName) ?? ""
    guard !words.isEmpty else { return String(localized: "What it looks after and how it works") }
    return words.hasSuffix(".") ? String(words.dropLast()) : words
  }

  // MARK: Selection stability

  private func reconcileHome(initial: Bool) {
    guard !creating else { return }
    let result = NewBotFormPolicy.reconcileHome(
      currentHomeId: home,
      lastKnownHomeName: lastHomeName,
      initialHostId: initial ? hostId : nil,
      hosts: hostSnapshot
    )
    if result.switched {
      applyHomeSwitch(to: result.homeId, name: result.homeName, automatic: true, notice: result.notice)
    } else {
      home = result.homeId
      lastHomeName = result.homeName
    }
  }

  private func applyHomeSwitch(
    to nextId: String,
    name nextName: String,
    automatic: Bool,
    notice: NewBotHomeSwitchNotice?
  ) {
    guard !creating else { return }
    home = nextId
    lastHomeName = nextName
    homeSwitchedNotice = automatic ? notice : nil
    adding = false
    model = nil
    effort = nil
    let activePending = full.map { [$0.grant] + queuedFullGrants.map(\.grant) } ?? queuedFullGrants.map(\.grant)
    let switched = NewBotFormPolicy.switchHomeGrants(
      grants: grants,
      pendingFullGrants: activePending,
      verifiedFullGrantIds: verifiedFullGrantIds
    )
    grants = switched.grants
    verifiedFullGrantIds = switched.verifiedFullGrantIds
    full = nil
    queuedFullGrants = switched.pendingFullGrants.map {
      NewBotFormPolicy.PendingFullGrantConfirmation(grant: $0, hostId: nextId)
    }
    advanceFullAlertQueue()
    reconcileAgent()
  }

  private func advanceFullAlertQueue() {
    guard !creating, full == nil else { return }
    let step = NewBotFormPolicy.nextPendingFullGrantConfirmation(
      queue: queuedFullGrants,
      currentHomeId: home
    )
    queuedFullGrants = step.remaining
    guard let next = step.next else { return }
    Task { @MainActor in
      guard next.hostId == home else { return }
      guard !creating else {
        queuedFullGrants.insert(next, at: 0)
        return
      }
      if full == nil {
        full = next
      } else {
        queuedFullGrants.insert(next, at: 0)
      }
    }
  }

  private func reconcileAgent() {
    guard !creating else { return }
    let result = NewBotFormPolicy.reconcileAgent(
      currentAgentId: agentId,
      availableAgentIds: availableAgentIds
    )
    agentId = result.agentId
    if result.changed {
      model = nil
      effort = nil
    }
  }

  // MARK: Runs on

  @ViewBuilder private func homeRow(_ host: HostModel) -> some View {
    let art = AnyView(HostIcon(host.info, size: 20).foregroundStyle(Palette.iconInk))
    let hostLabel = VisibleText.singleLine(host.displayName)
    if app.hosts.count > 1 {
      BotChoiceRow(title: Text("Home computer"), art: art, value: hostLabel) {
        app.hosts.map { other in
          .row(
            VisibleText.singleLine(other.displayName),
            art: HostIcon(other.info, size: 18).foregroundStyle(Palette.iconInk),
            on: other.id == host.id, disabled: !other.state.isConnected
          ) {
            guard other.id != host.id else { return }
            applyHomeSwitch(to: other.id, name: other.displayName, automatic: false, notice: nil)
          }
        }
      }
    } else {
      HStack(spacing: 12) {
        art.frame(width: 20, height: 20).padding(.horizontal, 1)
        Text("Home computer").foregroundStyle(Palette.ink)
        Spacer(minLength: 12)
        Text(verbatim: hostLabel).font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink3)
      }
    }
  }

  private func agentRow(_ host: HostModel) -> some View {
    let entry = host.agentOptions.first { $0.agentId == agent }
    let models = entry?.config.first { $0.category == .model && !$0.isBoolean }
    let current = (model?.isEmpty == false ? model : nil) ?? models?.stringValue
    let stops = host.selectableEffortOption(agentId: agent, model: current)
    let choices = host.modelPickerChoices(for: agent, currentModel: model)
    let modelName = current.map { host.modelTitle($0, agentId: agent).words } ?? host.agentName(agent)
    let effortValue = effort ?? stops?.stringValue
    let effortName =
      host.formatEffortChoiceLabel(agentId: agent, model: current, effort: effortValue)
      ?? stops?.effortStops.first { $0.value == effortValue }?.name
    return BotChoiceRow(
      title: Text("Agent"), art: AnyView(AgentMark(agent, size: 20)),
      value: [modelName, effortName].compactMap(\.self).joined(separator: " · ")
    ) {
      var items: [PopItem] = host.botAgentChoices.map { choice in
        .row(choice.name, art: AgentMark(choice.id, size: 18), on: choice.id == agent) {
          guard !creating, choice.id != agent else { return }
          agentId = choice.id
          model = nil
          effort = nil
        }
      }
      if !choices.isEmpty || stops?.effortStops.isEmpty == false { items.append(.line) }
      if !choices.isEmpty {
        items.append(
          .more(
            String(localized: "Model"), icon: .cpu, value: modelName,
            choices.map { choice in
              .row(host.modelTitle(choice.value, agentId: agent).words, on: choice.value == current) {
                guard !creating, choice.value != model else { return }
                model = choice.value
                let currentEffort = effort?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if !currentEffort.isEmpty {
                  let nextEffort = host.selectableEffortOption(agentId: agent, model: choice.value)
                  if !(nextEffort?.effortStops.contains(where: { $0.value == currentEffort }) ?? false) {
                    effort = nil
                  }
                }
              }
            }))
      }
      if let steps = stops?.effortStops, !steps.isEmpty {
        items.append(
          .more(
            String(localized: "Reasoning effort"), icon: .think, value: effortName,
            steps.map { step in
              .row(step.name, on: step.value == effortValue) {
                // Default is no level of its own, so the Bot keeps none.
                let picked = step.isDefault ? nil : step.value
                guard !creating, picked != effort else { return }
                effort = picked
              }
            }))
      }
      return items
    }
    .truncationMode(.head)
  }

  // MARK: Can touch

  @ViewBuilder private func place(_ grant: BotGrant) -> some View {
    if let host {
      HStack(spacing: 12) {
        BotPlaceMark(grant: grant, host: host)
        BotRowText(
          Text(verbatim: BotPlaces.title(grant, on: host, app: app)),
          note: Text(verbatim: BotPlaces.note(grant, on: host, app: app))
        )
        .frame(maxWidth: .infinity, alignment: .leading)
        if let level = grant.placeLevel {
          PopButton {
            BotGrantLevel.allCases.map { next in
              .row(BotV2Labels.grantLevelTitle(next), on: next == level) {
                guard !creating, home == host.id else { return }
                if next == .full {
                  if level != .full {
                    full = NewBotFormPolicy.PendingFullGrantConfirmation(grant: grant, hostId: host.id)
                  }
                } else if let index = grants.firstIndex(where: { $0.id == grant.id }) {
                  verifiedFullGrantIds.remove(grant.id)
                  grants[index] = grant.withLevel(next)
                }
              }
            }
          } label: {
            MenuValue(
              text: Text(verbatim: BotV2Labels.grantLevelShort(level))
                .foregroundStyle(level == .full ? Palette.warning : Palette.ink2)
            )
            .font(Typography.scaled(14, .medium, relativeTo: .footnote))
            .frame(minHeight: 32)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .fixedSize(horizontal: false, vertical: true)
          .layoutPriority(1)
          .accessibilityLabel("What it may do")
          .accessibilityValue(Text(verbatim: BotV2Labels.grantLevelTitle(level)))
        } else if case .ssh(_, _, let sshLevel) = grant {
          BotSshLevelPill(level: sshLevel)
        }
      }
      .swipeActions(edge: .trailing) {
        Button("Remove", role: .destructive) {
          guard !creating, home == host.id else { return }
          verifiedFullGrantIds.remove(grant.id)
          grants.removeAll { $0.id == grant.id }
        }
      }
    }
  }

  // MARK: Create

  /// Names the set and outfit on a preset this form saves so new or changed presets stay explicit.
  private func namedLook(_ avatar: BotAvatar) -> BotAvatar {
    guard case .preset(let preset, let palette, let set, let outfit) = avatar else { return avatar }
    return .preset(
      preset: preset, palette: palette, set: set ?? BotAvatarSet.geo.rawValue,
      outfit: outfit ?? BotAvatarOutfit.none.rawValue)
  }

  private func create() {
    guard !creating, let host, online, full == nil, !adding, !picking, !writing else { return }
    naming = false
    creating = true
    // The example's handle while it keeps the example's name, with a number when another Bot has it.
    let named = example.flatMap { BotV2Labels.exampleName($0.id) == trimmedName ? $0.defaultHandle : nil }
    let wanted = prefill?.handle ?? named ?? BotDisplay.slugifyHandle(trimmedName)
    let taken = Set(host.bots.map(\.handle))
    let handle =
      taken.contains(wanted) ? (2...99).map { "\(wanted)-\($0)" }.first { !taken.contains($0) } ?? wanted : wanted
    let summary =
      prefill?.description ?? example.map { BotV2Labels.exampleDescription($0.id) }
      ?? BotDisplay.roleFirstSentence(role, name: trimmedName) ?? ""
    let draft = BotDraft(
      name: trimmedName, handle: handle.isEmpty ? nil : handle, description: summary, avatar: namedLook(avatar),
      agentId: agent, model: model, effort: effort, grants: grants,
      limits: prefill?.limits ?? example?.limits ?? .standard, roleMarkdown: role)
    preparing = Task {
      defer {
        creating = false
        preparing = nil
        if isVisible {
          reconcileHome(initial: false)
          reconcileAgent()
          advanceFullAlertQueue()
        }
      }
      let originHostId = NewBotFormPolicy.originAnswerHostId(
        sourceHostId: prefill?.sourceHostId,
        initialHostId: self.hostId,
        sourceSessionId: prefill?.sourceSessionId,
        sourceEntryId: prefill?.sourceEntryId
      )
      let app = self.app
      @MainActor func originAction(refresh: Bool = false) async -> NewBotFormPolicy.OriginAction {
        let originHost = originHostId.flatMap { app.host($0) }
        guard let session = prefill?.sourceSessionId, let entry = prefill?.sourceEntryId,
          let originHost
        else { return .createAndAnswer }
        return await NewBotFormPolicy.originAction(
          entries: originHost.loadedThread(session)?.entries, entryId: entry,
          isWatched: originHost.screens.isWatched(session),
          hostNow: originHost.clock.hostTime(Date()).timeIntervalSince1970 * 1000,
          fetch: {
            guard refresh, originHost.state.isConnected,
              let json = try? await originHost.client.entry(session, entryId: entry)
            else { return nil }
            return ThreadEntry(json: json)
          })
      }
      let fromProposal = prefill?.sourceSessionId != nil && prefill?.sourceEntryId != nil
      let hasUnverifiedFullGrant = grants.contains { $0.isFullAccess && !verifiedFullGrantIds.contains($0.id) }
      if fromProposal || hasUnverifiedFullGrant {
        guard await AppLock.mayAuthorize(allows: fromProposal, choosesFullAccess: hasUnverifiedFullGrant) else {
          return
        }
      }
      guard !Task.isCancelled else { return }
      let action = await originAction(refresh: true)
      guard isVisible, !Task.isCancelled, host.state.isConnected,
        app.stackPath.wrappedValue.last == .newBot(NewBotRoute(hostId: hostId, prefill: prefill))
      else { return }
      guard self.host === host, grants == draft.grants else { return }
      // Once submitted, the result and the reply to the proposal outlive this page.
      preparing = nil
      do {
        let created = try await NewBotFormPolicy.createAndOpen(
          action: action,
          create: { try await host.createBot(draft).id },
          open: { id in
            guard isVisible, app.stackPath.wrappedValue.last == .newBot(NewBotRoute(hostId: hostId, prefill: prefill))
            else { return }
            app.goBack()
            app.open(BotRef(hostId: host.id, botId: id))
          },
          answerOrigin: { [prefill, hostId] id in
            guard await originAction() == .createAndAnswer,
              let answer = NewBotFormPolicy.originCardAnswer(
                sourceHostId: prefill?.sourceHostId,
                initialHostId: hostId,
                sourceSessionId: prefill?.sourceSessionId,
                sourceEntryId: prefill?.sourceEntryId,
                createdOnHostId: host.id,
                createdBotId: id
              ), let answerHost = app.host(answer.hostId)
            else { return }
            try? await answerHost.client.answerBotChange(
              answer.sessionId, entryId: answer.entryId, decision: answer.decision,
              createdBotId: answer.createdBotId, shown: [])
          })
        if !created { failure = String(localized: "This card was already handled.", table: "Yuyu") }
      } catch {
        failure = host.words(for: error)
      }
    }
  }
}
