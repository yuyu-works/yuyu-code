import SwiftUI
import YuyuKit

/// Where New session opens: anywhere, or in one host's project.
struct NewSessionTarget: Identifiable, Hashable {
  var id = UUID()
  var owner: DraftStore.NewSessionOwner?
  var hostId: String?
  var projectPath: String?
  /// Starts on No project instead of a project.
  var noProject = false
  /// The agent picked where the session was asked for, as in a share.
  var agentId: String?
  /// A prompt from another page. For shares, always read the inbox again using shareId.
  var draft = ""
  var shareId: UUID?
  /// What a workflow made, when the session goes on with that: its documents go with the prompt.
  var carried: [Document]?

  /// An artifact on the host.
  struct Document: Hashable {
    let id: String
    let title: String
  }

  static func == (a: NewSessionTarget, b: NewSessionTarget) -> Bool { a.id == b.id }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// New session: write first. The keyboard is up when the page opens; who does it, where and on which
/// branch are already filled in from last time, each in one place of the composer. While nothing is
/// written the page greets and offers the latest sessions; choosing a workflow shows its steps there.
struct NewSessionView: View {
  let target: NewSessionTarget
  let openedAccount: DraftStore.NewSessionOwner
  @Environment(AppModel.self) private var app
  @Environment(\.horizontalSizeClass) private var sizeClass
  @AppStorage(ComposerPreferences.returnToSendKey) private var returnToSend = false

  @State private var prompt = ""
  @State private var promptSaves = NewSessionPromptSaves()
  @State private var hostId: String?
  @State private var projectPath: String?
  /// No project: the session runs in a scratch folder of its own, as on a host with no projects yet.
  @State private var noProject = false
  @State private var agentId = NewSessionAgentSelection.defaultFallback
  @State private var choice: NewSessionChoice?
  @State private var previousAutomatic: NewSessionChoice?
  @State private var unverifiedShare: PendingShare?
  private var explicitAgent: String? { choice?.id }
  /// Suggestions stay local until creation. A manual pick retires only its own suggestion.
  @State private var role: YuyuRole?
  @State private var roleModel: String?
  @State private var roleEffort: String?
  @State private var values: [String: ConfigValue] = [:]
  /// An effort picked on the role's model may not exist on the prepared model.
  @State private var draftEffortId: String?
  /// Manual picks identify duplicate attempts to start the same session.
  @State private var picks: [String: ConfigValue] = [:]
  /// Explicit provider selection for this new session draft (nil uses the agent's default).
  @State private var draftProvider: SessionProviderArg? = nil
  /// What the host's prepared session was opened for; its options show while that is still shown.
  @State private var preparedFor: String?
  /// Keep provider and model changes in order. Creation carries any unsynced choices.
  @State private var optionSyncTail: Task<Void, Never>?
  @State private var settingIds: [String: UUID] = [:]
  @State private var starting = false
  @State private var failure: String?
  @State private var focused = false
  @State private var pageHeight: CGFloat = 0
  @State private var openingHeight: CGFloat = 0
  @State private var scrolled = false
  @State private var composerHeight: CGFloat = 0
  @State private var keyboard = KeyboardInsetObserver()
  /// The pictures and files for the first message, added on the host they were picked for.
  @State private var drafts: DraftAttachments?
  @State private var waitingItems: SessionDraft.WaitingItems?
  @State private var appliedShares: Set<UUID> = []
  @State private var awaitingPlacement: PendingShare?
  @State private var placement: Task<Void, Never>?
  @State private var openedStore: DraftStore?
  @State private var editor = UUID()
  /// A New session share waiting while another computer still holds unsent attachments here.
  @State private var deferredShare: (id: UUID, hostId: String)?
  /// Whether the box is kept on this device as New session's draft.
  @State private var keeping = Keeping.notYet
  @State private var choosingPhotos = false
  @State private var takingPhoto = false
  @State private var choosingFiles = false
  /// `@` mention and `/` slash command state for New session's composer.
  @State private var caret = 0
  @State private var moveCaret: Int?
  @State private var highlighted = 0
  @State private var voice = VoiceInputController(requiresDraft: true)
  @State private var slashPopover = SlashPopoverState()
  @State private var completedSlash: CompletedSlash?
  @State private var files = MentionFiles()
  @State private var pluginMentions = PluginMentionSearch()
  /// The workflow chosen per project; a task starts through it instead of a session.
  @State private var workflowChoice = WorkflowChoice()
  /// Who does steps of the task being written, for this task only, by step id.
  @State private var taskPins: [String: StepPick] = [:]
  /// Where the project's checkout is: its branch, or a detached commit; nil outside Git.
  @State private var gitBase: String?
  /// The project's repository as last read, which the worktree choice cuts from.
  @State private var gitStatus: GitStatus?
  @State private var choosingProject = false
  @State private var choosingAgent = false
  @State private var choosingWorktree = false
  @State private var openingFolder: HostModel?
  @State private var importingProject: Project?
  @State private var editingWorktree: Project?
  @State private var picking: StepChoice?
  /// What opens once the drawer in front is away.
  @State private var next: (() -> Void)?
  /// The prompt a workflow's outputs came with, over what the box held before.
  @State private var offered = ""
  /// The page was filled in from the last session, once.
  @State private var ready = false
  @State private var settled = false

  private enum Keeping { case notYet, on, separate, sent }

  /// A previous page can still receive upload and start replies after its replacement appears.
  private var currentComposer: Bool {
    guard openedStore === app.draftStore, openedAccount === app.newSessionOwner,
      openedAccount.id == app.account.signedInId.value
    else { return false }
    if let sheet = app.newSession { return sheet.id == target.id }
    return app.paths.values.contains { routes in
      guard case .newSession(let active)? = routes.last else { return false }
      return active.id == target.id
    }
  }

  /// What was written for the user to go on with, still as it was.
  private var written: Bool { target.carried != nil && !prompt.isEmpty && prompt == offered }
  private var wide: Bool { sizeClass == .regular }
  private var hosts: [HostModel] { app.hosts.filter { $0.state.isConnected } }
  /// The hosts this device is paired with, in Home's `hostOrder`.
  private var paired: [HostModel] { app.hosts.filter { !$0.wasRemoved } }
  /// The computer the page shows, which may be away: the one chosen, else the first that answers.
  private var place: HostModel? {
    paired.first { $0.id == hostId } ?? hosts.first ?? paired.first
  }
  /// The computer the session starts on; nil while it is away.
  private var host: HostModel? { place.flatMap { $0.state.isConnected ? $0 : nil } }
  private var project: String? { noProject ? nil : projectPath ?? place?.projects.first?.path }
  private var agents: [AgentStatus] { place?.agents.menuAgents ?? [] }
  /// The agent the session starts with; nil while the computer has none.
  private var account: NewSessionAccount? {
    guard settled, let place, place.id == hostId else { return nil }
    if choice == nil, place.needsSessionAccountPick {
      guard place.hasLiveSessionAgents, openedAccount === app.newSessionOwner,
        openedAccount.id == app.account.signedInId.value
      else { return nil }
    }
    return NewSessionAgentSelection(
      hostId: hostId, agentId: agentId, choice: choice, previousAutomatic: previousAutomatic
    ).account(
      agents: agents, settings: place.hostSettings,
      waiting: place.waitingForSettings || place.changingAccount, requiresChoice: place.needsSessionAccountPick)
  }
  private var agent: String? { account?.id }
  /// The draft's attachments while their host is the one the session starts on.
  private var attachments: DraftAttachments? { drafts?.host === host ? drafts : nil }
  /// The computer still holding what was attached, while the page shows another one.
  private var holder: HostModel? {
    guard let drafts, !drafts.isEmpty, drafts.host !== place else { return nil }
    return drafts.host
  }
  private var isEmpty: Bool { prompt.isEmpty && (drafts?.isEmpty ?? true) }
  private var hasDraftAttachments: Bool { drafts?.isEmpty == false || drafts?.surfaces.isEmpty == false }
  private var documentLinks: [String] { drafts?.documents.map(\.link) ?? [] }
  /// The computer, agent, folder and documents the session would start with.
  private var startKey: String {
    let id = agent
    let login = agents.first { $0.id == id }?.sessionLoginID
    return "\(host?.id ?? "")\n\(id ?? "")\n\(login ?? "")\n\(project ?? "")\n\(documentLinks.joined(separator: "\n"))"
  }
  /// The host's prepared session, once it answered for what the page shows.
  private var preparedSession: SessionSummary? {
    guard preparedFor == startKey, let held = host?.prepared, account?.preparedID(held) != nil else { return nil }
    return held
  }
  private var options: [ConfigOption] { startOptions.config }

  /// Resolve again when preparation answers. Only manual values ever go to the prepared session.
  private var startOptions: (config: [ConfigOption], picks: [String: ConfigValue], cachedEffort: String?) {
    guard let place, let agent else { return ([], values, nil) }
    let provider = effectiveProviderArg(for: agent, on: place)?.view
    let known = place.agentOptions.first { $0.agentId == agent }
    var effective = values
    if let draftEffortId { effective[draftEffortId] = nil }
    func resolve() -> [ConfigOption] {
      guard let config = preparedSession?.prepared?.config else {
        return place.startOptions(of: agent, picks: effective, provider: provider)
      }
      let shown = config.showing(picks: effective, levels: known?.levels ?? [:], noLevels: known?.noLevels ?? [])
      return place.served(shown, by: provider, agentId: agent, picks: effective)
    }

    var shown = resolve()
    let applyingRole = role != nil && agent == agentId && workflow == nil
    func apply(_ value: ConfigValue, to option: ConfigOption) {
      effective[option.id] = value
      shown = resolve()
    }
    func suggestion(_ wanted: String?, in option: ConfigOption) -> ConfigValue? {
      guard let wanted, !option.isBoolean,
        let choice = option.choices?.first(where: {
          $0.value.caseInsensitiveCompare(wanted) == .orderedSame
            || $0.name.caseInsensitiveCompare(wanted) == .orderedSame
        })
      else { return nil }
      return .string(choice.value)
    }

    let original = shown.first { $0.category == .thoughtLevel }
    var changedModel = false
    if applyingRole, provider == nil, !place.isOfficialDisabled(for: agent),
      let model = shown.first(where: { $0.category == .model })
    {
      if let manual = picks[model.id], model.takes(manual) {
        apply(manual, to: model)
      } else if let value = suggestion(roleModel, in: model) {
        changedModel = value != model.value
        apply(value, to: model)
      }
    }
    guard let level = shown.first(where: { $0.category == .thoughtLevel }) else { return (shown, effective, nil) }
    if (applyingRole || level.id == draftEffortId), let manual = picks[level.id], level.takes(manual) {
      apply(manual, to: level)
    } else if applyingRole, let value = suggestion(roleEffort, in: level) {
      apply(value, to: level)
    } else if changedModel {
      // A cached menu can supply choices without supplying a user preference.
      guard let original, level.takes(original.value) else { return (shown, effective, level.id) }
      apply(original.value, to: level)
    }
    return (shown, effective, nil)
  }
  private var mode: ConfigOption? { options.first { $0.category == .mode } }

  private var library: WorkflowLibrary? { host.map(WorkflowLibrary.of) }
  private struct WorkflowChoiceSyncKey: Equatable {
    let hostId: String?
    let project: String?
    let loaded: Bool
    let error: String?
    let entries: [WorkflowEntry]
  }

  private var workflowChoiceSyncKey: WorkflowChoiceSyncKey {
    WorkflowChoiceSyncKey(
      hostId: host?.id,
      project: project,
      loaded: library?.loaded ?? false,
      error: library?.error,
      entries: library?.entries ?? []
    )
  }

  /// The workflow the message starts a task through, when the project has one chosen.
  private var workflow: (entry: WorkflowEntry, workflow: Workflow)? {
    guard target.carried == nil, let host, let project, workflowChoice.chosen(host: host.id, project: project) != nil,
      let entries = library?.entries
    else { return nil }
    return workflowChoice.resolve(host: host.id, project: project, entries: entries)
  }

  /// The project's checkout while it can have a worktree.
  private var worktreePlace: WorktreePlace? {
    guard let host, let project, let gitStatus, gitStatus.projectPath == project, gitStatus.repo != nil,
      gitStatus.head.oid != nil
    else { return nil }
    return WorktreePlace(host: host.id, project: project, status: gitStatus)
  }

  /// The project's next session starts in a new worktree.
  private var inWorktree: Bool {
    guard workflow == nil, let place, let project else { return false }
    // A folder without a repository or a commit works in place, so no branch name holds its send.
    if let gitStatus, gitStatus.projectPath == project, NewSessionWorkspace.base(gitStatus) == nil { return false }
    return WorktreeChoice.shared.inWorktree(host: place, project: project)
  }

  /// The first step goes to the agent the page shows, which must be one that works on steps.
  private var firstOff: Bool {
    guard let workflow, workflow.workflow.steps.first?.by == .agent else { return false }
    return !(agent.map(StepAgents.canDoSteps) ?? false)
  }

  /// The chosen computer has no agent to start with, so the install guide shows.
  private var noAgent: Bool { host?.known.contains(.agents) == true && agents.isEmpty && !agentsMissing }
  /// Its agents could not be read, so whether it has one is not known.
  private var agentsMissing: Bool { agents.isEmpty && host?.gaps[.agents] != nil }

  // MARK: Slash commands & @ Mentions

  /// Prepared session slash commands merged with Kettu, plugin, and user commands.
  private var commands: [SlashCommand] {
    guard let host else { return [] }
    return (preparedSession?.prepared?.commands ?? []).merged(withKettu: HostPlugins.of(host).commands)
  }

  /// Active `/word` slash completion query at the caret while focused in Session mode.
  private var activeSlash: SlashQuery? {
    guard workflow == nil, focused, !commands.isEmpty else { return nil }
    return SlashQuery.nextPopoverState(
      from: slashPopover,
      text: prompt,
      caret: caret,
      commands: commands,
      completed: completedSlash
    ).slash
  }

  private var canMentionFiles: Bool {
    project != nil && (attachments?.canMention ?? false)
  }

  private var canOpenMention: Bool {
    guard workflow == nil, let host, host.state.isConnected else { return false }
    return canMentionFiles || !HostPlugins.of(host).mentionSources.isEmpty
  }

  private var mention: MentionQuery? {
    guard focused, canOpenMention else { return nil }
    return MentionQuery.at(prompt, caret: caret)
  }

  private var mentionFolder: String? {
    mention != nil && canMentionFiles ? project : nil
  }

  // MARK: The page

  var body: some View {
    follow(page)
      .yuyuNavigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .alert(
        workflow == nil ? "Couldn't start the session" : "Couldn't start the task",
        isPresented: Binding(get: { failure != nil }, set: { _ in failure = nil })
      ) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(failure ?? "")
      }
      .attachmentPickers(attachments, photos: $choosingPhotos, camera: $takingPhoto, files: $choosingFiles)
      .drawer(item: $picking) { choice in
        if let host { stepSheet(choice, host: host) }
      }
      .sheet(item: $openingFolder) { folderBrowser($0) }
      .sheet(item: $importingProject) { item in
        if let host { ImportSessionsSheet(host: host, project: item) }
      }
      .sheet(item: $editingWorktree) { item in
        if let host { NavigationStack { WorktreeSettingsPage(host: host, project: item) }.yuyuSheet() }
      }
      .onAppear(perform: opened)
      .onDisappear(perform: closed)
      .onChange(of: hosts.map(\.id)) { settle() }
      .onChange(of: paired.map(\.id)) { dropRemoved() }
  }

  private var title: Text {
    if workflow != nil { return Text("New task") }
    return isEmpty ? Text(verbatim: "") : Text("New session")
  }

  private var page: some View {
    ScrollView {
      opening
        .onGeometryChange(for: CGFloat.self) {
          GeometrySafety.nonNegativeFinite($0.size.height)
        } action: {
          openingHeight = $0
        }
        .frame(maxWidth: wide && workflow == nil ? 370 : 720, alignment: .leading)
        .frame(maxWidth: .infinity)
    }
    .defaultScrollAnchor(wide ? .bottom : .top, for: .alignment)
    // The keyboard moves the insets by a hair as it comes up, which the system takes for a scroll and
    // then blurs the greeting at the page's top.
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > 1
    } action: { _, now in
      scrolled = now
    }
    .yuyuScrollEdgeTopHidden(!scrolled)
    .scrollBounceBehavior(.basedOnSize)
    .scrollDismissesKeyboard(.immediately)
    .onScrollPhaseChange { oldPhase, phase in
      if oldPhase != .interacting && phase == .interacting { keyboard.dismissKeyboard() }
      if phase == .idle { keyboard.reconcileIfNeeded() }
    }
    .listGround()
    .safeAreaInset(edge: .bottom, spacing: 0) {
      KeyboardSafeBottomBar(observer: keyboard) {
        VStack(spacing: 0) {
          suggestions
          if app.star.shown(app), isEmpty, host != nil, !noAgent {
            StarLine().padding(.horizontal, 20).padding(.bottom, 10).transition(.opacity)
          }
          composer
        }
        .frame(maxWidth: wide ? 760 : .infinity)
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) {
          GeometrySafety.nonNegativeFinite($0.size.height)
        } action: {
          composerHeight = $0
        }
        .padding(.bottom, lift)
      }
    }
    // Read inside the page that ignores the keyboard, so the keyboard never makes it look short.
    .onGeometryChange(for: CGFloat.self) {
      GeometrySafety.nonNegativeFinite($0.size.height)
    } action: { height in
      if GeometrySafety.valueChangedMeaningfully(from: pageHeight, to: height) { pageHeight = height }
    }
    .ownKeyboardRoom()
    .background { KeyboardInsetAnchor(observer: keyboard).ignoresSafeArea() }
    .animation(.easeOut(duration: 0.2), value: isEmpty)
    .animation(.easeOut(duration: 0.2), value: workflow?.entry.id)
  }

  /// In a wide window the greeting and the composer stand together in the middle of the page; the
  /// keyboard takes the composer down to it.
  private var lift: CGFloat {
    guard wide, !keyboard.isVisible, pageHeight > 0 else { return 0 }
    return max(0, (pageHeight - openingHeight - composerHeight) / 2)
  }

  /// What the page shows over the composer: the workflow's steps, why nothing can start yet, or
  /// the greeting while nothing is written.
  @ViewBuilder private var opening: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let workflow, let host {
        TaskSteps(
          entry: workflow.entry, workflow: workflow.workflow, host: host, taskPins: taskPins, first: firstPick,
          notes: taskNotes, choose: { picking = $0 })
      } else if target.carried != nil, host != nil, !noAgent, !agentsMissing {
        Text("Go on with what was made", tableName: "Yuyu")
          .font(Typography.scaled(24, .semibold, relativeTo: .title2))
          .foregroundStyle(Palette.ink)
          .multilineTextAlignment(.center)
          .accessibilityAddTraits(.isHeader)
          .frame(maxWidth: .infinity)
          .padding(.horizontal, 24)
          .padding(.top, wide ? 0 : max(24, pageHeight * 0.3))
          .padding(.bottom, wide ? 18 : 0)
      } else if isEmpty || wide || host == nil || noAgent || agentsMissing {
        // A wide page keeps the greeting's room, so the composer stays where it is.
        Group {
          NewSessionHero()
          if let sharedBy = host?.info.sharedBy {
            Text("Runs on \(sharedBy)'s host, signed in with \(sharedBy)'s agent account.")
              .font(Typography.scaled(13, relativeTo: .footnote))
              .foregroundStyle(Palette.ink3)
              .padding(.horizontal, 16)
              .padding(.top, -6)
              .padding(.bottom, 10)
          }
        }
        .opacity(isEmpty ? 1 : 0)
        .accessibilityHidden(!isEmpty)
        if host == nil {
          AwayComputers(hosts: place.map { hosts.isEmpty ? paired : [$0] } ?? [])
        } else if agentsMissing, let notice = host.flatMap({ ListGapNotice($0, of: [.agents]) }) {
          notice
        } else if let host, noAgent {
          AgentGuide(host: host) { app.open($0) }
        } else {
          PickUpList().opacity(isEmpty ? 1 : 0).accessibilityHidden(!isEmpty).disabled(!isEmpty)
        }
      }
    }
    .padding(.bottom, 12)
  }

  /// What the page keeps up to date while it is open.
  private func follow(_ page: some View) -> some View {
    follow2(page)
      .onChange(of: host?.id, initial: true) { followHost() }
      .onChange(of: verifiedShareLogin) { _, login in
        guard let login, let agent = explicitAgent else { return }
        choice = NewSessionChoice(id: agent, accountID: login)
        unverifiedShare = nil
      }
      .onDisappear {
        guard app.waitingForNewSession, let store = openedStore else { return }
        Task {
          guard await store.flushAndWait(), openedAccount === app.newSessionOwner, app.draftStore === store else {
            return
          }
          if store.newSessionDraft(slot: app.newSessionDraftSlot, owner: openedAccount) == nil { app.receiveShares() }
        }
      }
      .task(id: "\(host?.id ?? "")/\(project ?? "")") { await readBranch() }
      .task(id: startKey) { await followPrepared() }
      .task(id: host?.id) { await library?.follow() }
      .task(id: host?.id) {
        guard let host else { return }
        await HostPlugins.of(host).follow()
      }
      .task(id: mentionFolder) {
        guard let folder = mentionFolder, let host else {
          files.forget()
          return
        }
        await files.follow(host.client, folder: folder, updates: host.updates())
      }
      .onChange(of: mention?.query) { previous, query in
        if let query, let host {
          pluginMentions.search(query, host: host)
          if previous != nil, let folder = mentionFolder { files.queryChanged(host.client, folder: folder) }
        } else {
          pluginMentions.clear()
        }
      }
      .task(id: "\(host?.id ?? "")/\(project ?? "")/\(inWorktree)") {
        guard inWorktree, let host, let project, WorktreeChoice.shared.template(host: host.id, project: project) == nil
        else { return }
        await WorktreeChoice.shared.readTemplate(host.client, host: host.id, project: project)
      }
  }

  private func savePrompt(_ text: String) {
    attachments?.keepMentions(in: text)
    keepDraft()
  }

  private func follow2(_ page: some View) -> some View {
    page
      .onChange(of: workflowChoiceSyncKey) { reconcileWorkflowChoice() }
      .onChange(of: workflow?.entry.id, initial: true) { firstToStepAgent() }
      .onChange(of: agents.map(\.id)) { firstToStepAgent() }
      .task { if app.star.shown(app) { await app.star.refresh(app) } }
      .onChange(of: prompt) {
        highlighted = 0
        promptSaves.changed(prompt, save: savePrompt)
      }
      .onChange(of: hasDraftAttachments) { if hasDraftAttachments { waitingItems = nil } }
      .onChange(of: drafts?.saved.items) { keepDraft() }
      .onChange(of: choice) { if !isEmpty { keepDraft() } }
      .onChange(of: draftProvider) { if !isEmpty { keepDraft() } }
      .onChange(of: drafts?.saved.surfaces) { keepDraft() }
      .onChange(of: drafts?.sharedFiles) { keepDraft() }
      .task(id: attachments.map(ObjectIdentifier.init)) { await attachments?.confirmRestored() }
      .onChange(of: covered) { _, covered in
        guard !covered else { return }
        keyboard.scheduleReconcileAfterModalDismiss()
        if let next {
          self.next = nil
          Task {
            try? await Task.sleep(for: .milliseconds(60))
            next()
          }
        }
      }
  }

  /// Something is over the page, whose keyboard the page cannot follow.
  private var covered: Bool {
    choosingProject || choosingAgent || choosingWorktree || openingFolder != nil || importingProject != nil
      || editingWorktree != nil || picking != nil || choosingPhotos || takingPhoto || choosingFiles
  }

  private func folderBrowser(_ host: HostModel) -> some View {
    HostFolderBrowser(
      host: host,
      note: Text(
        "The project stays on \(host.displayName) and is not copied to this \(UIDevice.current.model); the agent reads and writes it there."
      )
    ) { path in
      let added = try await host.client.addProject(path)
      choose(project: added.path, on: host)
    }
  }

  // MARK: Where it starts

  private func opened() {
    guard openedAccount === app.newSessionOwner else { return }
    if !ready { app.claimNewSessionDrafts() }
    app.newSessionEditor = (
      editor,
      {
        voice.leavePage()
        keepDraft(switching: true)
      }
    )
    guard !ready else { return }
    ready = true
    openedStore = app.draftStore
    let saved = app.draftStore.newSessionDraft(slot: app.newSessionDraftSlot, opening: true, owner: openedAccount)
    let supplied = !target.draft.isEmpty && target.shareId == nil
    let sameHost = saved?.hostId == nil || saved?.hostId == target.hostId
    let canRestore =
      saved.map { draft, owner in
        let bound =
          !draft.surfaces.isEmpty || draft.hasSharedFiles || draft.appliedShares?.isEmpty == false
          || draft.items.contains { $0.shareKey != nil } || draft.newSessionAgent != nil
        if bound {
          guard owner.flatMap(app.host) != nil, target.hostId == nil || sameHost else { return false }
          if let agent = draft.newSessionAgent {
            guard !supplied, target.agentId == nil || target.agentId == agent else { return false }
          }
          if draft.hasSharedFiles && supplied { return false }
        }
        return !supplied || (target.carried != nil && sameHost)
      } ?? false
    if let saved, canRestore {
      restoreDraft(saved)
      keeping = .on
    } else if saved != nil
      || !app.draftStore.canReceiveNewSessionDraft(slot: app.newSessionDraftSlot, owner: openedAccount)
    {
      // A targeted prompt or an unreadable file must not replace the saved draft.
      keeping = .separate
    } else if !supplied || target.carried != nil {
      keeping = .on
    }
    settle()
    if let id = target.shareId,
      !PendingSharePlanner.canTakeNewSessionShare(shareHostId: target.hostId, holderHostId: holder?.id),
      let shareHost = target.hostId
    {
      // Another computer holds unsent attachments here: keep this share intact until those go.
      deferredShare = (id: id, hostId: shareHost)
    } else {
      if let id = target.shareId {
        takeOver(share: id)
      } else if !target.draft.isEmpty, target.carried == nil || !prompt.contains(target.draft) {
        prompt = prompt.isEmpty ? target.draft : prompt + "\n\n" + target.draft
      }
    }
    offered = prompt
    followHost()
    if target.carried == nil, UIDevice.current.userInterfaceIdiom == .phone, Self.hasRoomForKeyboard { focused = true }
  }

  private func closed() {
    if app.newSessionEditor?.id == editor {
      if openedAccount.id != app.account.signedInId.value { keepDraft(switching: true) }
      app.newSessionEditor = nil
    }
    voice.leavePage()
    releaseDeferredShare()
    guard openedAccount === app.newSessionOwner, app.waitingForNewSession, let store = openedStore,
      app.draftStore === store
    else { return }
    Task {
      guard await store.flushAndWait(), app.draftStore === store, app.waitingForNewSession,
        store.canReceiveNewSessionDraft(slot: app.newSessionDraftSlot, owner: openedAccount)
      else { return }
      app.receiveShares()
    }
  }

  /// Fills in the computer, project and agent: those asked for, else those of the last session the
  /// user started. Waits for a computer to answer when none is asked for.
  private func settle() {
    guard ready, !settled else { return }
    let last = app.lastSessionPlace
    if hostId == nil {
      hostId = target.hostId ?? last.flatMap { place in hosts.first { $0.id == place.host.id }?.id } ?? hosts.first?.id
    }
    guard let hostId else { return }
    settled = true
    if target.noProject || target.projectPath != nil {
      noProject = target.noProject
      projectPath = target.projectPath
    } else if !noProject && projectPath == nil {
      projectPath = last?.host.id == hostId ? last?.projectPath : nil
    }
    // Only the original inbox entry can identify the login selected in the share extension.
    if choice == nil, let id = target.agentId {
      if target.shareId != nil {
        choice = NewSessionChoice(id: id, accountID: nil)
      } else {
        selectAccount(id)
      }
    }
    agentId = explicitAgent ?? NewSessionAgentSelection.initialFallback(
      for: hostId, lastSessionHostId: last?.host.id, lastSessionAgentId: last?.agentId)
  }

  /// Takes a project on a computer, or none with nil.
  private func choose(project path: String?, on next: HostModel) {
    if next.id != place?.id { switchHost(to: next) }
    projectPath = path
    noProject = path == nil
    if !isEmpty { keepDraft() }
  }

  /// Takes another computer: carries an explicit pick's agent or harness as a fallback, or
  /// recomputes from the target computer's own initial fallback when automatic. What was attached
  /// on the computer the page leaves goes; what another one still holds stays there.
  private func switchHost(to next: HostModel) {
    voice.leavePage()
    let currentAgent = agent
    let keepShare =
      SessionDraft.keepOnHostSwitch(
        hasAppliedShares: !appliedShares.isEmpty, hasShareKeys: drafts?.shareKeys.isEmpty == false,
        hasSharedFile: drafts?.items.contains(where: { $0.sharedFile != nil }) == true)
    if holder == nil, keepShare || (explicitAgent != nil && agent == nil && !isEmpty) {
      keepDraft()
      releaseDeferredShare()
      awaitingPlacement = nil
      keeping = .separate
      waitingItems = nil
      appliedShares = []
      prompt = ""
      drafts = nil
    } else if holder == nil {
      drafts?.removeAll()
      drafts = nil
    }
    values = [:]
    picks = [:]
    draftEffortId = nil
    draftProvider = nil
    role = nil
    roleModel = nil
    roleEffort = nil
    taskPins = [:]
    unverifiedShare = nil
    let last = app.lastSessionPlace
    var selection = NewSessionAgentSelection(
      hostId: hostId, agentId: agentId, choice: choice, previousAutomatic: previousAutomatic)
    selection.switchHost(
      to: next.id, nextAgents: next.agents, nextSettings: next.hostSettings, currentAgent: currentAgent,
      lastSessionHostId: last?.host.id, lastSessionAgentId: last?.agentId)
    hostId = selection.hostId
    agentId = selection.agentId
    choice = selection.choice
    previousAutomatic = selection.previousAutomatic
  }

  private func goBack(to owner: HostModel) {
    releaseDeferredShare()
    switchHost(to: owner)
    let last = app.lastSessionPlace
    projectPath = last?.host.id == owner.id ? last?.projectPath : nil
    noProject = false
  }

  private func removeHeld() {
    drafts?.removeAll()
    drafts = nil
    followHost()
  }

  /// A computer this device no longer pairs with takes what it held with it.
  private func dropRemoved() {
    if drafts?.host?.wasRemoved ?? true {
      drafts = nil
    } else if waitingItems == nil {
      return
    }
    followHost()
  }

  private func applyDeferredShareIfReady() {
    guard let deferred = deferredShare, deferred.hostId == place?.id else { return }
    deferredShare = nil
    takeOver(share: deferred.id)
  }

  private func releaseDeferredShare() {
    if let pending = awaitingPlacement { app.deferShare(pending.id) }
    guard let deferred = deferredShare else { return }
    deferredShare = nil
    app.deferShare(deferred.id)
  }

  private func selectAccount(_ id: String) {
    unverifiedShare = nil
    choice = agents.first { $0.id == id }.map(NewSessionChoice.init) ?? NewSessionChoice(id: id, accountID: nil)
  }

  private func choose(agent id: String, values chosen: [String: ConfigValue] = [:]) {
    selectAccount(id)
    agentId = id
    values = chosen
    picks = chosen
    draftEffortId = nil
    draftProvider = nil
    role = nil
    roleModel = nil
    roleEffort = nil
  }

  // MARK: The composer

  /// The commands or files matching the word at the caret, right over the composer.
  @ViewBuilder private var suggestions: some View {
    let slash = activeSlash
    let matches = slash.map { SlashQuery.matching(commands, query: $0.query) } ?? []
    if let slash, !matches.isEmpty, let agent {
      SlashRows(
        commands: matches, query: slash.query, highlighted: min(highlighted, matches.count - 1),
        agent: place?.agentName(agent) ?? agent
      ) { pickSlashCommand($0, replacing: slash) }
    } else if let mention {
      let folder = canMentionFiles ? project : nil
      let fileRows = folder.map { _ in files.rows(mention.query, used: []) }
      MentionList(
        rows: fileRows ?? [], loading: folder != nil && files.paths == nil, plugins: pluginMentions.groups
      ) { row in
        if let folder { pickMention(row, at: mention, in: folder) }
      } pickPlugin: { group, item in
        let ref = group.ref(item)
        let (text, at) = mention.replaced(in: prompt, with: ref.word)
        attachments?.attachSurface(.plugin(ref), token: "@" + ref.word)
        prompt = text
        moveCaret = at
      }
      .padding(.horizontal, 8)
      .padding(.bottom, 8)
    }
  }

  /// The same box as in a session. Its row stays while the keyboard is up, because it holds the
  /// project and working copy still to pick.
  private var composer: some View {
    VStack(spacing: 0) {
      if starting, let host, host.isSlow {
        Pill(Text(verbatim: host.slowSentence), tone: .warn, fixed: false)
          .padding(.horizontal, 20)
          .padding(.bottom, 6)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      if case .error(let issue) = voice.phase {
        VoiceErrorBanner(
          issue: issue,
          onFallbackToSystem: {
            startVoice(engine: .system)
          },
          onOpenVoiceSettings: {
            voice.dismissError()
            app.open(.you(.voice))
          },
          onDismiss: { voice.dismissError() }
        )
        .padding(.horizontal, 10)
        .padding(.bottom, 7)
      }
      ComposerTray {
        if voice.phase.isActive, let recording = voice.recording {
          let hasAnyText =
            !voice.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          VoiceRecordingBar(
            controller: voice,
            canSendDirectly: canStart(hasText: hasAnyText) && hasAnyText,
            onCancel: { voice.cancel(recording) },
            onDoneToDraft: {
              voice.finishDraft(recording) { text in
                let inserted = VoiceTranscriptInsertion.insert(text, into: prompt, caretUTF16Offset: caret)
                prompt = inserted.text
                caret = inserted.caretUTF16Offset
                moveCaret = inserted.caretUTF16Offset
                focused = true
              }
            },
            onDirectSend: {
              voice.finishDraft(recording) { text in
                let inserted = VoiceTranscriptInsertion.insert(text, into: prompt, caretUTF16Offset: caret)
                prompt = inserted.text
                caret = inserted.caretUTF16Offset
                if canStart {
                  promptSaves.beforeSending(prompt, save: savePrompt)
                  start()
                }
              }
            }
          )
        } else {
          VStack(alignment: .leading, spacing: 10) {
            if let holder {
              heldNotice(holder).padding(.horizontal, 8)
            } else if let attachments, AttachmentTray.shows(attachments) {
              AttachmentTray(attachments: attachments).padding(.horizontal, 8)
            }
            if let attachments, !attachments.documents.isEmpty {
              DraftDocuments(attachments: attachments).padding(.top, 2)
            }
            field.padding(.horizontal, 8)
            controls
          }
        }
      } row: {
        tray
      }
      .typing($focused)
      .voiceInput(voice, keyboard: keyboard)
      .onChange(of: app.interruptedVoiceRevision) {
        if currentComposer { restoreInterruptedVoice(for: openedAccount.id) }
      }
      .coversVoiceInput(
        failure != nil || picking != nil || openingFolder != nil || importingProject != nil || editingWorktree != nil
          || choosingProject || choosingWorktree || choosingAgent
          || choosingPhotos || takingPhoto || choosingFiles
      )
      .onAppear {
        voice.onAutoFinish = { text in
          guard currentComposer else { return }
          if keeping == .notYet { keeping = .on }
          let inserted = VoiceTranscriptInsertion.insert(text, into: prompt, caretUTF16Offset: caret)
          prompt = inserted.text
          caret = inserted.caretUTF16Offset
          moveCaret = inserted.caretUTF16Offset
        }
      }
      .onDisappear {
        voice.onAutoFinish = nil
        voice.leavePage()
      }
      .keyboardAway(while: choosingAgent || choosingProject || choosingWorktree, focused: $focused)
    }
  }

  private func heldNotice(_ owner: HostModel) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("What you attached is still on \(owner.displayName). Send it from there, or remove it.")
        .font(Typography.facts)
        .foregroundStyle(Palette.warning)
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 8) {
        Button("Switch to \(owner.displayName)") { goBack(to: owner) }.buttonStyle(.secondary(.small))
        Button("Remove", action: removeHeld).buttonStyle(.quiet(.small))
      }
      .lineLimit(1)
    }
  }

  private var field: some View {
    let slash = activeSlash
    let matches = slashMatches
    return PlainTextEditor(
      placeholder: workflow == nil ? "Describe a task…" : "What should it build?", text: $prompt,
      lines: pageHeight > 0 && pageHeight < 720 ? 1...4 : 2...6, isFocused: $focused,
      onKey: { key in
        let slash = activeSlash
        let matches = slashMatches
        guard !matches.isEmpty else { return false }
        switch key {
        // The nearest command stands right over the box, so up goes away from it.
        case .keyboardUpArrow: highlighted = min(matches.count - 1, highlighted + 1)
        case .keyboardDownArrow: highlighted = max(0, min(highlighted, matches.count - 1) - 1)
        case .keyboardReturnOrEnter, .keyboardTab:
          pickSlashCommand(matches[min(highlighted, matches.count - 1)], replacing: slash)
        default: return false
        }
        return true
      },
      style: .callout,
      references: SlashQuery.committedTokens(in: prompt, commands: commands, active: slash),
      chips: attachments?.mentionTokens ?? [],
      tinted: matches.isEmpty
        ? mention.map { NSRange(location: $0.start, length: 1 + ($0.query as NSString).length) }
        : slash?.range,
      caret: $caret,
      moveCaret: $moveCaret,
      onPaste: { text in
        workflow == nil && (text as NSString).length > 10_000 && (attachments?.attachPastedText(text) ?? false)
      },
      returnToSend: returnToSend,
      canSubmit: canStart,
      onSubmit: start
    )
    .onChange(of: SlashTriggerInput(text: prompt, caret: caret)) { _, input in
      syncSlashPopover(text: input.text, caret: input.caret)
    }
  }

  /// Plus, the mode, the agent and model, and Send; a workflow stands in place of the mode and model.
  private var controls: some View {
    HStack(spacing: 6) {
      PopButton(items: { plusItems }) { PlusLabel() }
        .buttonStyle(.plain)
        .layoutPriority(3)
        .disabled(host == nil)
        .accessibilityLabel("Add")
      if workflow == nil, let agent, let mode {
        ModeButton(mode: mode, agentId: agent) {
          ModeMenu.items(mode, agentId: agent) { pick(mode.id, .string($0)) }
        }
        .layoutPriority(1)
      }
      Spacer(minLength: 0)
      if let place, agent == nil, !place.waitingForSettings, !place.changingAccount,
        let unavailable = explicitAgent ?? (place.needsSessionAccountPick ? agents.first?.id : nil)
      {
        agentButton(unavailable, on: place, unavailable: true)
      } else if let workflow {
        PopButton(items: { workflowItems }) {
          HStack(spacing: 5) {
            Image(icon: .flow).font(Typography.icon(16))
            Text(verbatim: workflow.entry.shownName).fontWeight(.medium).lineLimit(1)
            Image(icon: .chevronDown).font(Typography.icon(14)).foregroundStyle(Palette.threadFaint)
          }
        }
        .buttonStyle(ComposerChipStyle(inset: 10))
        .layoutPriority(2)
      } else if let agent, let place {
        agentButton(agent, on: place)
      } else if noAgent {
        Text("No agent").foregroundStyle(Palette.faint)
      }
      VoiceMicButton(enabled: host != nil && !starting, compactHitArea: true) {
        focused = false
        startVoice()
      }
      .layoutPriority(3)
      Button(action: start) {
        if starting {
          ProgressView().frame(width: 34, height: 34)
        } else {
          SendFace(face: canStart ? .send : .idle)
        }
      }
      .buttonStyle(.plain)
      .layoutPriority(3)
      .disabled(!canStart)
      .accessibilityLabel(workflow == nil ? "Start session" : "Start task")
    }
    .font(Typography.scaled(15, relativeTo: .subheadline))
    .foregroundStyle(Palette.ink)
  }

  private func agentButton(_ agent: String, on place: HostModel, unavailable: Bool = false) -> some View {
    let provider = effectiveProviderArg(for: agent, on: place)?.view
    let chip = ModelChipLabel(
      host: place, agentId: agent, options: options, provider: provider, role: role?.title,
      hideOfficialModel: provider == nil && place.isOfficialDisabled(for: agent))
    return Button {
      choosingAgent = true
    } label: {
      if unavailable {
        Text("Choose another account to continue", tableName: "Yuyu")
      } else {
        chip
      }
    }
    .buttonStyle(ComposerChipStyle(open: choosingAgent, inset: 10))
    .layoutPriority(2)
    .accessibilityLabel(
      unavailable ? Text("Account unavailable. Choose another account.", tableName: "Yuyu") : chip.words
    )
    .drawer(isPresented: $choosingAgent) {
      AgentPanel(
        host: place, agentId: unavailable ? "" : agent, options: options, agentOrder: place.agentOrder,
        loading: place.readingLists && !place.known.contains(.agentOptions),
        activeProvider: provider, baseProvider: provider,
        set: { pick($0, $1) },
        pickProvider: { pickProvider($0, agent: agent, host: place) },
        choose: { picked, chosen, selection in
          choose(agent: picked, values: chosen)
          if let selection { pickProvider(selection, agent: picked, host: place) }
        },
        startsOnOthers: unavailable,
        roles: HostPlugins.of(place).roles, activeRole: role?.ref, pickRole: chooseRole)
    }
  }

  /// Where it works: the project with its computer is one choice, the working copy the other.
  @ViewBuilder private var tray: some View {
    Group {
      if let place {
        Button {
          choosingProject = true
        } label: {
          HStack(spacing: 6) {
            projectMark(on: place)
            Text(verbatim: project.map(place.projectName) ?? String(localized: "No project"))
              .lineLimit(1)
              .layoutPriority(1)
            if paired.count > 1 {
              HStack(spacing: 4) {
                HostIcon(place.info, size: 14, relativeTo: .footnote)
                Text(verbatim: place.displayName).lineLimit(1)
              }
              .padding(.leading, 4)
            }
            Image(icon: .chevronDown).font(Typography.icon(11)).foregroundStyle(Palette.faint)
          }
          .frame(minHeight: 34)
          .contentShape(Rectangle())
        }
        .disabled(hosts.isEmpty)
        .accessibilityHint("Chooses the project and the computer")
        .drawer(isPresented: $choosingProject) {
          ProjectDrawer(
            hosts: paired, selectedHost: place.id, selectedPath: project,
            hasAttachments: holder == nil && drafts?.isEmpty == false,
            pick: { choose(project: $1, on: $0) },
            openFolder: { host in next = { openingFolder = host } },
            importSessions: chosenProject.map { chosen in { next = { importingProject = chosen } } })
        }
      } else {
        Button {
          app.pairing = PairingStart()
        } label: {
          Label("Add a computer", image: .plus).foregroundStyle(Palette.control).frame(minHeight: 34)
            .contentShape(Rectangle())
        }
      }
      Spacer(minLength: 8)
      if written {
        WrittenNotSent()
      } else if workflow != nil {
        if gitBase != nil { workingCopy(worktree: true, picks: false) }
      } else if let host, let worktreePlace {
        Button {
          // A session being started keeps the place it was sent with.
          if !starting { choosingWorktree = true }
        } label: {
          workingCopy(worktree: inWorktree, picks: true)
        }
        .layoutPriority(1)
        .accessibilityHint("Chooses where it works")
        .drawer(isPresented: $choosingWorktree) {
          WorktreeDrawer(host: host, place: worktreePlace) { project in next = { editingWorktree = project } }
        }
      }
    }
    .buttonStyle(.plain)
    .opacity(host == nil && place != nil ? 0.5 : 1)
  }

  private func workingCopy(worktree: Bool, picks: Bool) -> some View {
    HStack(spacing: 5) {
      if worktree, picks, worktreeHold == .invalid || worktreeHold == .failed {
        Image(icon: .alert).font(Typography.icon(14)).foregroundStyle(Palette.danger)
      } else {
        Image(icon: .branch).font(Typography.icon(14))
      }
      Text(worktree ? "Worktree" : "Local").fixedSize()
      if picks { Image(icon: .chevronDown).font(Typography.icon(11)).foregroundStyle(Palette.faint) }
    }
    .frame(minHeight: 34)
    .contentShape(Rectangle())
  }

  private var chosenProject: Project? { host?.projects.first { $0.path == project } }

  @ViewBuilder private func projectMark(on place: HostModel) -> some View {
    if let project {
      let known = place.projects.first { $0.path == project }
      ProjectIconMark(
        icon: known?.icon, size: 15, fallback: .folder(repo: known?.isRepository ?? (gitBase != nil)),
        relativeTo: .footnote)
    } else {
      Image(icon: .dashed).font(Typography.icon(15)).foregroundStyle(Palette.ink2)
    }
  }

  // MARK: Plus

  private var plusItems: [PopItem] {
    let takes = attachments != nil
    var items: [PopItem] = []
    if workflow == nil {
      items += [
        .tiles([
          .row(String(localized: "Photos"), icon: .image, disabled: !takes) { choosingPhotos = true },
          .row(String(localized: "Camera"), icon: .camera, disabled: !takes || !CameraPicker.isAvailable) {
            takingPhoto = true
          },
          .row(String(localized: "Files"), icon: .file, disabled: !takes) { choosingFiles = true },
        ]),
        .line,
        .row(String(localized: "Mention"), icon: .at, disabled: !canOpenMention, action: startMention),
        .row(String(localized: "Slash commands"), icon: .slash, disabled: commands.isEmpty, action: startCommand),
      ]
    }
    if library != nil, project != nil {
      items.append(.more(String(localized: "Run a workflow"), icon: .flow, workflowRows))
    }
    return items
  }

  /// The computer's workflows, one that waits for approval opening its page to give it.
  private var workflowRows: [PopItem] {
    guard let library, let host else { return [] }
    let chosen = workflow?.entry.id
    var items = WorkflowMenu.entries(from: library.entries).map { entry in
      PopItem.row(
        entry.shownName, icon: .flow, value: entry.block.map(Self.words),
        tone: entry.block?.waits == true ? Palette.att : Palette.ink3,
        on: entry.id == chosen
      ) {
        if entry.usable, entry.block == nil {
          chooseWorkflow(entry.id)
        } else {
          app.open(.workflow(hostId: host.id, workflowId: entry.id))
        }
      }
    }
    if !library.loaded {
      items.append(.row(String(localized: "Reading the workflows…"), disabled: true) {})
    } else if let error = library.error, library.entries.isEmpty {
      items.append(.row(String(localized: "Couldn't read the workflows: \(error)"), disabled: true) {})
    }
    if app.instancePolicy.allowsPublicMarketplace {
      if !items.isEmpty { items.append(.line) }
      items.append(
        .row(String(localized: "Find more in the Marketplace"), icon: .marketplace) {
          app.open(.marketplace(hostId: host.id, tab: .workflows))
        })
    }
    return items
  }

  /// Why a workflow cannot start a task, in a word.
  private static func words(_ block: WorkflowBlock) -> String {
    switch block {
    case .pending: String(localized: "Needs approval")
    case .changed: String(localized: "Changed")
    case .unreadable, .problems: String(localized: "Has problems")
    case .unavailable: String(localized: "Unavailable")
    }
  }

  /// What the workflow chip opens: another workflow, its page, or no workflow.
  private var workflowItems: [PopItem] {
    guard let workflow, let host else { return [] }
    return [
      .row(String(localized: "No workflow"), icon: .chat) { chooseWorkflow(nil) },
      .more(String(localized: "Other workflows"), icon: .flow, workflowRows),
      .line,
      .row(String(localized: "Open workflow"), icon: .settings) {
        app.open(.workflow(hostId: host.id, workflowId: workflow.entry.id))
      },
    ]
  }

  private func effectiveProviderArg(for agent: String, on host: HostModel) -> SessionProviderArg? {
    if let draftProvider, explicitAgent == agent {
      if case .official = draftProvider, host.isOfficialDisabled(for: agent) {
        return host.defaultProviderView(for: agent).map(SessionProviderArg.provider)
      }
      return draftProvider
    }
    return host.defaultProviderView(for: agent).map(SessionProviderArg.provider)
  }

  private func pickProvider(_ selection: ModelMenuProviderSelection, agent: String, host: HostModel) {
    guard self.agent == agent, self.host === host else { return }
    if selection.provider == nil, host.isOfficialDisabled(for: agent) {
      return
    }
    let explicit: ExplicitProviderChoice =
      if let provider = selection.provider {
        .provider(
          SessionProviderView(
            providerId: provider.id, model: selection.modelId, protocol: selection.protocol))
      } else {
        .official(modelId: selection.modelId)
      }
    guard
      let nextArg = AgentProviderRouting.resolveProviderArg(
        explicit: explicit,
        officialDisabled: host.isOfficialDisabled(for: agent),
        defaultProvider: host.defaultProviderView(for: agent)
      )
    else { return }
    selectAccount(agent)
    roleModel = nil
    if selection.provider != nil, let id = draftEffortId {
      values[id] = nil
      picks[id] = nil
      draftEffortId = nil
    }
    draftProvider = nextArg
    let modelOptId =
      options
      .first(where: { $0.category == .model })?.id
      ?? host.agentOptions.first(where: { $0.agentId == agent })?.config
      .first(where: { $0.category == .model })?.id
    if let preparedId = preparedSession?.id {
      syncProvider(nextArg, on: preparedId, host: host)
    }
    if let provider = selection.provider {
      if let modelOptId {
        values[modelOptId] = nil
        picks[modelOptId] = nil
      }
      let agentCfg = host.agentProviderConfig(for: agent)
      if agentCfg.bindings.contains(where: { $0.providerId == provider.id }) {
        host.rememberAgentModelSelection(
          agentId: agent, choice: .provider(provider.id, model: selection.modelId))
      }
    } else {
      if let modelOptId, !selection.modelId.isEmpty {
        pick(modelOptId, .string(selection.modelId))
      }
      let agentCfg = host.agentProviderConfig(for: agent)
      if !host.isOfficialDisabled(for: agent),
        agentCfg.defaultSelection?.kind == .provider || !agentCfg.bindings.isEmpty
      {
        host.rememberAgentModelSelection(agentId: agent, choice: .official(model: selection.modelId))
      }
    }
  }

  private func syncProvider(_ provider: SessionProviderArg?, on preparedId: String, host: HostModel) {
    let previous = optionSyncTail
    optionSyncTail = Task {
      await previous?.value
      guard !Task.isCancelled, self.host === host, preparedSession?.id == preparedId,
        let agent, effectiveProviderArg(for: agent, on: host) == provider
      else { return }
      _ = try? await host.client.setSessionProvider(preparedId, provider: provider?.view, sameProtocol: false)
    }
  }

  // MARK: Slash & Mention Actions

  /// Slash commands matching the active slash word at the caret.
  private var slashMatches: [SlashCommand] {
    guard let slash = activeSlash else { return [] }
    return SlashQuery.matching(commands, query: slash.query)
  }

  private func syncSlashPopover(text: String, caret: Int) {
    let raw = SlashQuery.at(text, caret: caret)
    if !SlashQuery.keepsCompleted(text, completed: completedSlash, raw: raw) {
      completedSlash = nil
    }
    slashPopover =
      SlashQuery.nextPopoverState(
        from: slashPopover,
        text: text,
        caret: caret,
        commands: commands,
        completed: completedSlash
      ).state
  }

  private func pickSlashCommand(_ command: SlashCommand, replacing slash: SlashQuery?) {
    let insertedStart: Int
    let next: (text: String, caret: Int)
    if let slash {
      insertedStart = slash.start
      next = slash.replaced(in: prompt, with: command.name)
    } else {
      let inserted = SlashQuery.insertCommand(command.name, in: prompt, at: caret)
      insertedStart = max(0, inserted.caret - (command.name as NSString).length - 2)
      next = inserted
    }
    completedSlash = CompletedSlash(start: insertedStart, name: command.name)
    slashPopover = SlashPopoverState(text: next.text, caret: next.caret, activeStart: nil)
    highlighted = 0
    prompt = next.text
    caret = next.caret
    moveCaret = next.caret
    focused = true
  }

  private func startCommand() {
    let (text, at) = SlashQuery.insert(in: prompt, at: caret)
    completedSlash = nil
    highlighted = 0
    slashPopover = SlashPopoverState(
      text: text,
      caret: at,
      activeStart: SlashQuery.at(text, caret: at)?.start
    )
    prompt = text
    caret = at
    moveCaret = at
    focused = true
  }

  private func startMention() {
    let (text, at) = MentionQuery.insert(in: prompt, at: caret)
    prompt = text
    moveCaret = at
    focused = true
  }

  private func pickMention(_ row: MentionRow, at query: MentionQuery, in folder: String) {
    let peers = row.folder ? files.folders : (files.paths ?? [])
    let inserted =
      attachments?.attachMention(projectPath: folder, path: row.path, folder: row.folder, peerPaths: peers)
      ?? DraftMentionPlanner.insertName(path: row.path, folder: row.folder, peerPaths: peers, existing: [])
    let (text, at) = query.replaced(in: prompt, with: inserted)
    prompt = text
    moveCaret = at
  }

  /// A phone on its side has no room for the page beside the keyboard.
  private static var hasRoomForKeyboard: Bool {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let height = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.coordinateSpace.bounds
      .height
    return (height ?? 0) == 0 || (height ?? 0) >= 500
  }

  /// "~/code/habit-tracker" for a path in the home folder.
  static func shortPath(_ path: String) -> String {
    for prefix in ["/Users/", "/home/"] where path.hasPrefix(prefix) {
      let rest = path.dropFirst(prefix.count)
      guard let slash = rest.firstIndex(of: "/") else { return "~" }
      return "~" + rest[slash...]
    }
    return path
  }

  // MARK: The prepared session

  private func followPrepared() async {
    guard let host, let account else { return }
    if choice == nil, let status = agents.first(where: { $0.id == account.id }) {
      previousAutomatic = NewSessionChoice(status)
    }
    let key = startKey
    let project = project
    optionSyncTail = nil
    settingIds = [:]
    host.claimPrepared(key)
    defer { host.releasePrepared(key) }
    let updates = host.updates()
    await openPrepared(on: host, account: account, project: project, key: key)
    for await update in updates {
      if case .connected = update { await openPrepared(on: host, account: account, project: project, key: key) }
    }
  }

  private func openPrepared(on host: HostModel, account: NewSessionAccount, project: String?, key: String) async {
    guard key == startKey, !Task.isCancelled else { return }
    let agent = account.id
    let sent = values.filter { $0.key != draftEffortId }
    let providerArg = effectiveProviderArg(for: agent, on: host)
    let opening = Task { () -> SessionSummary? in
      guard key == startKey, host === self.host, account == self.account else { return nil }
      return try? await account.prepare(on: host.client, project: project, options: sent, provider: providerArg)
    }
    guard let summary = await opening.value else { return }
    guard key == startKey, !Task.isCancelled else {
      if !host.preparedClaimedByOthers(key) { try? await host.client.discardSession(summary.id) }
      return
    }
    host.hold(prepared: summary, for: key)
    preparedFor = key
    let currentProvider = effectiveProviderArg(for: agent, on: host)
    if currentProvider != providerArg {
      syncProvider(currentProvider, on: summary.id, host: host)
    }
    let toSync = values.filter { id, value in
      id != draftEffortId && (sent[id] != value || !holds(id, value, summary.id))
    }
    for (id, value) in orderedOptionPicks(toSync, in: summary.prepared?.config ?? options) {
      set(id, value, on: summary.id, host: host)
    }
  }

  private func chooseRole(_ picked: YuyuRole) {
    guard !starting, explicitAgent == nil || agent != nil else { return }
    if role?.ref == picked.ref {
      role = nil
      roleModel = nil
      roleEffort = nil
      return
    }
    if let agent { selectAccount(agent) }
    role = picked
    roleModel = picked.suggests.model
    roleEffort = picked.suggests.effort
    if let wanted = picked.suggests.agent {
      let ordered = agents.filter { $0.uninstalled != true && $0.cli?.installed?.problem?.kind != "too-old" }
        .sorted { $0.id < $1.id }.inAgentOrder(place?.agentOrder ?? [])
      guard
        let found = ordered.first(where: { $0.id == wanted })
          ?? ordered.first(where: { AgentMark.harness($0.id) == wanted })
      else {
        roleModel = nil
        roleEffort = nil
        return
      }
      if found.id != agent {
        values = [:]
        picks = [:]
        draftEffortId = nil
        draftProvider = nil
      }
      selectAccount(found.id)
      agentId = found.id
    } else if let agent {
      agentId = agent
    }
  }

  private func pick(_ id: String, _ value: ConfigValue) {
    if let agent { selectAccount(agent) }
    picks[id] = value
    let category = options.first(where: { $0.id == id })?.category
    let isModel = category == .model
    if isModel {
      roleModel = nil
      draftEffortId = nil
    }
    if category == .thoughtLevel {
      if let previous = draftEffortId, previous != id { values[previous] = nil }
      roleEffort = nil
      let provider = place.flatMap { effectiveProviderArg(for: agentId, on: $0)?.view }
      draftEffortId = roleModel != nil && workflow == nil && provider == nil ? id : nil
    }
    values[id] = value
    var carriedLevels: [(String, ConfigValue)] = []
    if isModel,
      case .string(let modelValue) = value,
      let known = host?.agentOptions.first(where: { $0.agentId == agent })
    {
      if known.hasNoLevels(for: modelValue) {
        for levelId in known.thoughtLevelIds {
          values[levelId] = nil
          picks[levelId] = nil
        }
      } else if let modelLevel = known.levels?[modelValue] {
        let levelChoices = modelLevel.choices?.map(\.value) ?? []
        for levelId in known.thoughtLevelIds {
          guard let existing = values[levelId], !modelLevel.takes(existing) else { continue }
          if case .string(let current) = existing,
            let carried = AgentProviderRouting.carriedEffort(levels: levelChoices, current: current)
          {
            let nextVal = ConfigValue.string(carried)
            values[levelId] = nextVal
            picks[levelId] = nextVal
            carriedLevels.append((levelId, nextVal))
          } else {
            values[levelId] = nil
            picks[levelId] = nil
          }
        }
      }
    }
    if id != draftEffortId, let host, let session = preparedSession {
      set(id, value, on: session.id, host: host)
      for (levelId, levelVal) in carriedLevels {
        set(levelId, levelVal, on: session.id, host: host)
      }
    }
  }

  /// Serialize changes on the same prepared session. A stale summary or a transient error
  /// cannot undo a newer selection.
  private func set(_ id: String, _ value: ConfigValue, on sessionId: String, host: HostModel) {
    let request = UUID()
    settingIds[id] = request
    let previous = optionSyncTail
    optionSyncTail = Task {
      @MainActor func isCurrent() -> Bool {
        !Task.isCancelled && self.host === host && preparedSession?.id == sessionId
          && settingIds[id] == request && values[id] == value && id != draftEffortId
      }
      await previous?.value
      guard isCurrent() else { return }
      do {
        try await host.client.setConfigOption(sessionId, optionId: id, value: value)
      } catch {
        guard isCurrent() else { return }
        if let hostError = error as? HostRequestError,
          hostError.code == "forbidden"
            || (hostError.code == "invalid_params"
              && options.first(where: { $0.id == id })?.takes(value) != true),
          !holds(id, value, sessionId)
        {
          values[id] = nil
          picks[id] = nil
        }
      }
    }
  }

  /// Orders option picks by dependency category: model first, then model config, effort, other,
  /// and mode last.
  private func orderedOptionPicks(
    _ picks: [String: ConfigValue], in config: [ConfigOption]
  ) -> [(String, ConfigValue)] {
    let categories = Dictionary(config.map { ($0.id, $0.category) }, uniquingKeysWith: { first, _ in first })
    func rank(_ category: ConfigOption.Category?) -> Int {
      switch category {
      case .model: 0
      case .modelConfig: 1
      case .thoughtLevel: 2
      case .other, nil: 3
      case .mode: 4
      }
    }
    return picks.sorted { lhs, rhs in
      let l = rank(categories[lhs.key])
      let r = rank(categories[rhs.key])
      return l == r ? lhs.key < rhs.key : l < r
    }
  }

  /// Whether the prepared session shows the option at the value.
  private func holds(_ id: String, _ value: ConfigValue, _ sessionId: String) -> Bool {
    guard let session = preparedSession, session.id == sessionId else { return true }
    return session.prepared?.config.first { $0.id == id }?.value == value
  }

  // MARK: Start

  private func readBranch() async {
    gitStatus = nil
    gitBase = nil
    guard let host, let project else { return }
    let watch = GitWatch(client: host.client, projectPath: project)
    let updates = host.updates()
    defer { Task { try? await watch.stop() } }
    if let status = try? await watch.status() { show(status) }
    for await update in updates {
      if let status = try? await watch.status(after: update) { show(status) }
    }
  }

  private func show(_ status: GitStatus) {
    gitStatus = status
    gitBase = status.repo != nil && status.head.oid != nil ? status.head.branch ?? status.head.oid : nil
  }

  private var canStart: Bool {
    let hasText = !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return canStart(hasText: hasText)
  }

  private func canStart(hasText: Bool) -> Bool {
    guard !starting, holder == nil, host != nil, agent != nil else { return false }
    let attached = attachments.map { !$0.isEmpty } ?? false
    if workflow != nil { return hasText && !attached && !firstOff }
    return (hasText || attached) && (attachments?.isReady ?? true) && worktreeHold == nil
  }

  private var worktreeHold: WorktreeChoice.Hold? {
    guard inWorktree, let host, let project else { return nil }
    return WorktreeChoice.shared.hold(host: host.id, project: project)
  }

  /// The live agent list and the login for this registration can arrive separately.
  private var verifiedShareLogin: String? {
    guard let share = unverifiedShare, let place, place.hasLiveSessionAgents,
      currentComposer, app.canPlace(share, on: place), choice?.accountID == nil, let agent = explicitAgent,
      case .newSession(_, _, agent) = share.destination
    else { return nil }
    return share.restoredProjectLogin(
      on: place.id, owner: openedAccount.id, previous: place.previousShareAgents, live: place.agents)
  }

  /// Read the same share that opened this page. An unacknowledged write may be retried on re-entry.
  private func takeOver(share id: UUID) {
    guard currentComposer, keeping == .on, let place, place.id == target.hostId,
      let entry = PendingShareStore.appGroup?.entry(id),
      case .newSession(_, _, let agent) = entry.share.destination, agent == target.agentId,
      entry.share.effectiveAction == .draft,
      app.canPlace(entry.share, on: place),
      app.draftStore.canPlaceNewSessionShare(entry.share, slot: app.newSessionDraftSlot)
    else {
      app.deferShare(id)
      return
    }
    if let agent, choice?.accountID == nil, !appliedShares.contains(id) {
      choice = NewSessionChoice(id: agent, accountID: entry.share.agentAccountID)
      if entry.share.agentAccountID == nil { unverifiedShare = entry.share }
    }
    awaitingPlacement = entry.share
    if drafts?.host === place { drafts?.addNewSessionShares(opening: id, slot: app.newSessionDraftSlot) }
    if entry.needsText, appliedShares.insert(id).inserted {
      prompt = prompt.isEmpty ? entry.share.text : prompt + "\n\n" + entry.share.text
    }
    keepDraft()
  }

  private func restoreInterruptedVoice(for account: String?) {
    guard keeping == .on,
      let saved = openedStore?.reopenVoice(.newSession, for: account, slot: app.newSessionDraftSlot)
    else { return }
    if currentComposer {
      restoreDraft(saved)
    } else {
      prompt = ""
      drafts = nil
      waitingItems = nil
      appliedShares = []
    }
  }

  private func restoreDraft(_ saved: (draft: SessionDraft, hostId: String?)) {
    prompt = saved.draft.text
    appliedShares = Set(saved.draft.appliedShares ?? [])
    guard let owner = saved.hostId.flatMap(app.host) else {
      waitingItems = saved.draft.waitingItems(on: saved.hostId)
      return
    }
    waitingItems = nil
    hostId = target.hostId ?? owner.id
    if hostId == owner.id {
      projectPath = saved.draft.newSessionProjectPath
      noProject = saved.draft.newSessionNoProject == true
    }
    if let savedChoice = saved.draft.newSessionChoice, hostId == owner.id {
      draftProvider = saved.draft.newSessionProvider
      choice = savedChoice
    }
    restoreAttachments((saved.draft, owner))
  }

  private func restoreAttachments(_ saved: (draft: SessionDraft, host: HostModel)) {
    guard !saved.draft.items.isEmpty || !saved.draft.sharedFiles.isEmpty || !saved.draft.surfaces.isEmpty else {
      return
    }
    let restored = DraftAttachments(host: saved.host, kept: true, newSessionOwner: openedAccount)
    restored.restore(saved.draft)
    drafts = restored
    restored.addNewSessionShares(opening: nil, slot: app.newSessionDraftSlot)
  }

  private func startVoice(engine: VoiceInputEngine? = nil) {
    guard let store = openedStore, currentComposer else { return }
    let slot = app.newSessionDraftSlot
    let revision = store.newSessionRevision(slot: slot, owner: openedAccount)
    var draft: DraftStore.VoiceDraft?
    if keeping == .on || keeping == .notYet {
      draft = store.voiceDraft(
        .newSession, owner: app.account.pairingAccount, text: prompt, caret: caret,
        prefilled: keeping == .notYet, slot: slot)
    }
    let recording = VoiceDraftRecording(
      target: .newSession(target.id),
      current: { currentComposer ? .newSession(target.id) : nil },
      keep: { words in
        guard openedStore === store else { return }
        let active = currentComposer
        let retained =
          active
          || (openedAccount === app.newSessionOwner && app.paths.values.contains { $0.contains(.newSession(target)) })
        promptSaves.interrupted(
          words, in: prompt, caret: caret, retained: retained,
          update: { inserted in
            prompt = inserted.text
            caret = inserted.caretUTF16Offset
            moveCaret = inserted.caretUTF16Offset
          },
          save: { text in
            if active {
              savePrompt(text)
            } else if ready, keeping != .sent, keeping != .separate {
              let (draft, owner) = draftSnapshot(text: text)
              _ = store.saveNewSession(
                draft, on: owner, ifUnchanged: revision, slot: slot, editor: editor, owner: openedAccount)
            }
          })
      })
    voice.start(
      appLanguage: app.language, engineOverride: engine, isSample: app.isSample, draft: draft, recording: recording)
  }

  private func draftSnapshot(text: String) -> (SessionDraft, String?) {
    let items = drafts?.saved.items ?? []
    let surfaces = drafts?.saved.surfaces ?? []
    var draft = SessionDraft(
      text: text, items: items, surfaces: surfaces, appliedShares: Array(appliedShares),
      sharedFiles: drafts?.sharedFiles ?? [])
    draft.newSessionAgent = explicitAgent
    draft.newSessionAccountID = choice?.accountID
    draft.newSessionProvider = draftProvider
    if waitingItems != nil, hasDraftAttachments { waitingItems = nil }
    let owner =
      draft.keepWaitingItems(waitingItems)
      ?? (items.isEmpty && surfaces.isEmpty && draft.sharedFiles.isEmpty ? hostId : drafts?.host?.id)
    if owner == hostId {
      draft.newSessionProjectPath = projectPath
      draft.newSessionNoProject = noProject ? true : nil
    }
    return (draft, owner)
  }

  private func keepDraft(switching: Bool = false) {
    guard ready, let store = openedStore, store === app.draftStore, openedAccount === app.newSessionOwner,
      switching || currentComposer
    else { return }
    switch keeping {
    case .sent, .separate: return
    case .notYet:
      guard prompt != (target.carried == nil ? target.draft : offered) || !(drafts?.isEmpty ?? true) else { return }
      keeping = .on
    case .on: break
    }
    let (snapshot, owner) = draftSnapshot(text: prompt)
    let items = snapshot.items
    let documents = snapshot.surfaces.filter { DraftAttachments.isDocument($0.ref) }
    let slot = app.newSessionDraftSlot
    store.saveNewSession(snapshot, on: owner, slot: slot, editor: editor, owner: openedAccount)
    if switching {
      if let drafts, !drafts.isReady, let host = drafts.host {
        let revision = store.newSessionRevision(slot: slot, owner: openedAccount)
        let hostID = host.id
        drafts.changed = { [weak drafts, editor, openedAccount] in
          guard let drafts, drafts.host?.wasRemoved == false else { return }
          var completed = snapshot
          completed.items = drafts.saved.items
          completed.sharedFiles = drafts.sharedFiles
          guard completed.items != snapshot.items else { return }
          _ = store.saveNewSession(
            completed, on: hostID, ifUnchanged: revision, slot: slot, editor: editor, owner: openedAccount,
            attachmentsOnly: true)
        }
      }
      return
    }
    guard let pending = awaitingPlacement, let place, owner == place.id,
      app.canPlace(pending, on: place), !snapshot.isEmpty
    else { return }
    let hasText = !pending.text.isEmpty && appliedShares.contains(pending.id) && !prompt.isEmpty
    let hasFile = items.contains { item in
      item.shareDestination == pending.destination
        && pending.files.indices.contains {
          PendingShare.shareKey(shareId: pending.id, fileIndex: $0) == item.shareKey
        }
    }
    guard hasText || (pending.text.isEmpty && hasFile) else { return }
    let revision = store.newSessionRevision(slot: slot, owner: openedAccount)
    let selected = choice
    placement?.cancel()
    placement = Task {
      guard !Task.isCancelled, currentComposer, awaitingPlacement == pending, self.place === place,
        app.draftStore === store,
        app.canPlace(pending, on: place), prompt == snapshot.text, (drafts?.saved.items ?? []) == items,
        choice == selected, draftProvider == snapshot.newSessionProvider, documentLinks == documents.map(\.token),
        await store.saveNewSessionAndFlush(
          snapshot, on: place.id, ifUnchanged: revision, slot: slot, editor: editor, owner: openedAccount),
        !Task.isCancelled, currentComposer, awaitingPlacement == pending, self.place === place,
        app.canPlace(pending, on: place), prompt == snapshot.text,
        choice == selected, draftProvider == snapshot.newSessionProvider, documentLinks == documents.map(\.token),
        (drafts?.saved.items ?? []) == items, let inbox = PendingShareStore.appGroup,
        inbox.entry(pending.id)?.share == pending
      else { return }
      if inbox.markOpened(pending.id, textPlaced: hasText) { awaitingPlacement = nil }
    }
  }

  private func finishSubmittedDraft(
    _ submitted: String, unchanged: Bool, store: DraftStore, revision: Int
  ) -> Bool {
    guard currentComposer, store === app.draftStore else { return false }
    guard unchanged else {
      // The reply can arrive before SwiftUI delivers the editor's onChange.
      if prompt != submitted
        && store.newSessionRevision(slot: app.newSessionDraftSlot, owner: openedAccount) == revision
      {
        keepDraft()
      }
      return false
    }
    guard
      keeping == .separate
        || store.clearNewSession(ifUnchanged: revision, slot: app.newSessionDraftSlot, owner: openedAccount)
    else { return false }
    waitingItems = nil
    keeping = .sent
    return true
  }

  private func followHost() {
    guard ready, openedAccount === app.newSessionOwner, openedAccount.id == app.account.signedInId.value, let place
    else { return }
    if let waitingItems, !hasDraftAttachments, let owner = paired.first(where: { $0.id == waitingItems.hostId }) {
      self.waitingItems = nil
      restoreAttachments((SessionDraft(text: prompt, items: waitingItems.items), owner))
    }
    if drafts?.host !== place, drafts?.isEmpty ?? true || drafts?.host == nil {
      let made = DraftAttachments(host: place, kept: keeping != .separate, newSessionOwner: openedAccount)
      drafts = made
      if keeping != .separate {
        applyDeferredShareIfReady()
        made.addNewSessionShares(opening: awaitingPlacement?.id, slot: app.newSessionDraftSlot)
      }
    }
    if drafts?.host === place, place.id == target.hostId {
      for document in target.carried ?? [] { drafts?.attachDocument(document.id, title: document.title) }
    }
  }

  private func finishPlacement() async -> Bool {
    guard let pending = awaitingPlacement else { return true }
    if pending.text.isEmpty,
      !pending.files.indices.contains(where: {
        drafts?.shareKeys.contains(PendingShare.shareKey(shareId: pending.id, fileIndex: $0)) == true
      })
    {
      // The user removed the last tile before its upload finished. Leave any overflow in the inbox.
      app.deferShare(pending.id)
      awaitingPlacement = nil
      return true
    }
    keepDraft()
    await placement?.value
    guard awaitingPlacement == nil else {
      if currentComposer { failure = String(localized: "Couldn't save it") }
      return false
    }
    return true
  }

  private func start() {
    guard currentComposer else { return }
    attachments?.keepMentions(in: prompt)
    guard canStart else { return }
    if let workflow {
      startTask(workflow.entry)
      return
    }
    guard let host, let agent else { return }
    let projectPath = project
    starting = true
    let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let attachments = attachments
    let selected = choice
    let submittedProvider = draftProvider
    let submitted = attachments?.saved
    let waiting = optionSyncTail
    let submittedPrompt = prompt
    let key = startKey
    let connection = host.welcomeGeneration
    let store = app.draftStore
    @MainActor func unchanged() -> Bool {
      let current = attachments?.saved
      return currentComposer && self.host === host && !host.wasRemoved && app.host(host.id) === host
        && key == startKey
        && choice == selected && draftProvider == submittedProvider
        && attachments === self.attachments && attachments?.isReady != false && workflow == nil
        && NewSessionDraftSnapshot.matches(
          submittedPrompt: submittedPrompt, currentPrompt: prompt,
          attachmentsChanged: current?.items != submitted?.items || current?.surfaces != submitted?.surfaces)
    }
    let content: [UserContent] = (text.isEmpty ? [] : [.text(text)]) + (attachments?.content ?? [])
    let roleRef = role?.ref
    let base = projectPath.flatMap { WorktreeChoice.shared.base(host: host.id, project: $0) }
    let branch: String?
    if let path = projectPath,
      case .named(let name) = WorktreeChoice.shared.namedBranch(host: host.id, project: path)
    {
      branch = name
    } else {
      branch = nil
    }
    let wantsWorktree = projectPath.map { WorktreeChoice.shared.inWorktree(host: host, project: $0) } ?? false
    let knownStatus = projectPath.flatMap { gitStatus?.projectPath == $0 ? gitStatus : nil }
    Task {
      defer { starting = false }
      await waiting?.value
      guard key == startKey, roleRef == role?.ref else { return }
      let worktree: NewWorktree?
      if let path = projectPath, wantsWorktree {
        let status: GitStatus?
        if let knownStatus {
          status = knownStatus
        } else {
          let client = host.client
          status = try? await withTimeout(.seconds(5)) { try await client.gitStatus(path) }
        }
        worktree = NewSessionWorkspace.base(status).map { NewWorktree(base: base ?? $0, branch: branch) }
      } else {
        worktree = nil
      }
      guard unchanged(), await finishPlacement(), unchanged(), app.lock.canProcessShares else { return }
      let revision = store.newSessionRevision(slot: app.newSessionDraftSlot, owner: openedAccount)
      do {
        let providerArg = effectiveProviderArg(for: agent, on: host)
        // SendOnce supplies a request id. The host can borrow defaults from a ready
        // session on this connection while applying the explicit picks below.
        let preparedId = host.welcomeGeneration == connection ? preparedSession?.id : nil
        let (config, effective, cachedEffort) = startOptions
        let options = config.filter { $0.id != cachedEffort }.startValues(picks: effective)
        let picked = SessionStart.Picks(
          options: picks, provider: explicitAgent == agent ? draftProvider : nil, base: base)
        let summary = try await SendOnce.shared.startSession(
          SessionStart(
            agentId: agent, projectPath: projectPath, prompt: content,
            options: options, preparedId: preparedId,
            worktree: worktree, role: roleRef, provider: providerArg, picks: picked),
          on: host.id, client: host.client)
        guard app.draftStore === store, app.host(host.id) === host, !host.wasRemoved,
          openedAccount === app.newSessionOwner, openedAccount.id == app.account.signedInId.value
        else { return }
        host.session(summary.id).started(summary, config: config, prompt: content)
        guard finishSubmittedDraft(submittedPrompt, unchanged: unchanged(), store: store, revision: revision)
        else { return }
        if let projectPath { WorktreeChoice.shared.sent(host: host.id, project: projectPath, worktree: worktree != nil) }
        appliedShares.removeAll()
        attachments?.sent()
        app.openStarted(SessionRef(hostId: host.id, sessionId: summary.id))
      } catch {
        if currentComposer { failure = error.localizedDescription }
      }
    }
  }

  // MARK: A task

  private func reconcileWorkflowChoice() {
    guard let host, let project, let library else { return }
    let previous = workflowChoice.chosen(host: host.id, project: project)
    let reconciled = workflowChoice.reconcile(
      host: host.id, project: project, entries: library.entries, loaded: library.loaded, error: library.error)
    if reconciled != previous {
      taskPins = [:]
    }
  }

  private func chooseWorkflow(_ id: String?) {
    guard let host, let project else { return }
    let previous = workflow?.entry.id
    guard workflowChoice.chooseUsable(id, host: host.id, project: project, entries: library?.entries ?? []) else {
      return
    }
    if id != previous { taskPins = [:] }
  }

  private var firstPick: StepPick? { agent.map { StepPicks.of(agentId: $0, options: options) } }

  private var taskNotes: [String] {
    var notes: [String] = []
    if firstOff {
      notes.append(String(localized: "Choose an enabled agent to run workflow steps."))
    }
    if attachments.map({ !$0.isEmpty }) ?? false {
      notes.append(String(localized: "A task takes text only: remove the attachments to send it."))
    }
    return notes
  }

  private func firstToStepAgent() {
    guard explicitAgent == nil || agent != nil, firstOff,
      let capable = agents.first(where: { StepAgents.canDoSteps($0.id) })
    else { return }
    selectAccount(capable.id)
    agentId = capable.id
    values = [:]
    picks = [:]
    draftEffortId = nil
    draftProvider = nil
  }

  private func chose(_ pick: StepPick?, for choice: StepChoice, host: HostModel) {
    guard choice.index > 0 else {
      guard let pick else { return }
      let previous = agent
      selectAccount(pick.agentId)
      if pick.agentId != previous {
        agentId = pick.agentId
        draftProvider = nil
        values = StepPicks.values(pick, on: host)
        picks = values
        draftEffortId = nil
      } else {
        for (id, value) in StepPicks.values(pick, on: host) { self.pick(id, value) }
      }
      return
    }
    taskPins[choice.step.id] = phoneStepPick(pick, own: nil, workflow: workflow?.entry.pins[choice.step.id])
  }

  private func stepSheet(_ choice: StepChoice, host: HostModel) -> some View {
    let workflow = workflow?.workflow
    let pinned = self.workflow?.entry.pins[choice.step.id]
    let current = choice.index == 0 ? firstPick : taskPins[choice.step.id] ?? pinned
    return StepPickSheet(
      host: host, step: workflow?.shownName(choice.step.id) ?? choice.step.name, current: current,
      allowsAuto: choice.index > 0 && pinned == nil,
      autoNote: String(localized: "Picked by the agent that hands off to it, when it starts"),
      reviews: choice.step.reviewOf.map { workflow?.shownName($0) ?? $0 }
    ) { pick in
      chose(pick, for: choice, host: host)
    }
  }

  private func startTask(_ entry: WorkflowEntry) {
    guard entry.usable, let host, let agent, let project else { return }
    let submittedPrompt = prompt
    let selected = choice
    let store = app.draftStore
    let key = startKey
    @MainActor func unchanged() -> Bool {
      currentComposer && self.host === host && !host.wasRemoved && app.host(host.id) === host
        && key == startKey && choice == selected && workflow?.entry == entry
        && NewSessionDraftSnapshot.matches(
          submittedPrompt: submittedPrompt, currentPrompt: prompt, attachmentsChanged: drafts?.isEmpty == false)
    }
    starting = true
    let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let start = TaskStart(
      projectPath: project, workflowId: entry.id, text: text, agentId: agent,
      options: options.filter { $0.category != .mode }.startValues(picks: values),
      pins: taskPins.isEmpty ? nil : taskPins, worktree: gitBase.map { TaskStart.Worktree(base: $0, branch: nil) })
    let waiting = optionSyncTail
    Task {
      defer { starting = false }
      await waiting?.value
      guard unchanged(), await finishPlacement(), unchanged(), app.lock.canProcessShares else { return }
      let revision = store.newSessionRevision(slot: app.newSessionDraftSlot, owner: openedAccount)
      do {
        let view = try await host.client.startTask(start)
        guard finishSubmittedDraft(submittedPrompt, unchanged: unchanged(), store: store, revision: revision)
        else { return }
        prompt = ""
        taskPins = [:]
        app.openStarted(TaskRef(hostId: host.id, taskId: view.id))
      } catch {
        if currentComposer { failure = error.localizedDescription }
      }
    }
  }
}

extension AppModel {
  /// Where the latest session the user started runs: its computer, project and agent, which New
  /// session starts from.
  var lastSessionPlace: (host: HostModel, projectPath: String?, agentId: String)? {
    let latest = hosts.flatMap { host in host.visibleSessions.filter { $0.origin == .user }.map { (host, $0) } }
      .max { $0.1.createdAt < $1.1.createdAt }
    guard let (host, summary) = latest else { return nil }
    return (host, summary.scratch ? nil : summary.projectPath, summary.agentId)
  }
}

/// The computers that are away, in place of the latest sessions: since when, and that what is
/// written stays here until one answers.
private struct AwayComputers: View {
  let hosts: [HostModel]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if hosts.isEmpty {
        PlainHead(Text("Add a computer to start a session"))
      }
      ForEach(hosts) { host in
        HStack(spacing: 10) {
          HostIcon(host.info, size: 18, relativeTo: .callout).foregroundStyle(Palette.ink).frame(width: 20)
          TimelineView(.periodic(from: .now, by: 30)) { _ in
            VStack(alignment: .leading, spacing: 1) {
              name(host).font(Typography.scaled(16, .medium, relativeTo: .callout)).foregroundStyle(Palette.ink)
              note(host).font(Typography.scaled(13, relativeTo: .footnote))
                .foregroundStyle(host.needsKettuUpdate ? Palette.warning : Palette.ink3)
            }
          }
          Spacer(minLength: 6)
          Button("Retry") { host.retry() }.buttonStyle(.secondary(.small, pill: true))
        }
        .frame(minHeight: 56)
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
      }
    }
  }

  private func name(_ host: HostModel) -> Text {
    switch host.signal {
    case .connecting, .reconnecting: Text("Connecting to \(host.displayName)…")
    default: Text("\(host.displayName) is offline")
    }
  }

  private func note(_ host: HostModel) -> Text {
    if host.needsKettuUpdate { return Text("Update Kettu on this computer to connect") }
    let since: Date? = if case .hostOffline(let date?) = host.state { date } else { host.cachedAt }
    guard let since, host.signal == .offline else { return Text("What you write here is kept.") }
    return Text("Since \(HostModel.seen(since)). What you write here is kept.")
  }
}

/// The agent's commands matching what is typed after a slash, over the composer with the nearest
/// match right above it.
private struct SlashRows: View {
  let commands: [SlashCommand]
  let query: String
  let highlighted: Int
  /// The agent whose commands are the ones with no source.
  let agent: String
  let pick: (SlashCommand) -> Void

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        ForEach(Array(commands.enumerated().reversed()), id: \.element.name) { index, command in
          Button {
            pick(command)
          } label: {
            HStack(spacing: 8) {
              name(command.name).font(Typography.scaled(16, .medium, relativeTo: .callout)).lineLimit(1)
                .layoutPriority(1)
              Text(verbatim: command.description).font(Typography.scaled(13, relativeTo: .footnote))
                .foregroundStyle(Palette.ink3).lineLimit(1)
              Spacer(minLength: 4)
              source(command).font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.faint)
                .lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 20)
            .frame(minHeight: 44)
            .background(index == highlighted && highlighted > 0 ? Palette.subtle : .clear)
            .contentShape(Rectangle())
          }
          .buttonStyle(RowPressStyle())
          .accessibilityLabel(Text(verbatim: "/\(command.name)"))
          .accessibilityHint(Text(verbatim: command.description))
        }
      }
    }
    .defaultScrollAnchor(.bottom)
    .scrollBounceBehavior(.basedOnSize)
    .scrollIndicators(.hidden)
    .frame(maxHeight: 264)
    .fixedSize(horizontal: false, vertical: true)
    .padding(.bottom, 6)
  }

  private func source(_ command: SlashCommand) -> Text {
    switch command.source {
    case .plugin(_, _, let title)?: Text(verbatim: title)
    case .user?: Text("Yours")
    case .kettu?: Text(verbatim: YuyuBrand.shownName)
    case nil: Text(verbatim: agent)
    }
  }

  /// The name after its slash, the typed part in the accent color where it is a prefix.
  private func name(_ name: String) -> Text {
    let matched = name.lowercased().hasPrefix(query.lowercased()) ? query.count : 0
    let typed = Text(verbatim: "/" + name.prefix(matched)).foregroundStyle(Palette.control)
    return Text("\(typed)\(Text(verbatim: String(name.dropFirst(matched))).foregroundStyle(Palette.ink))")
  }
}
