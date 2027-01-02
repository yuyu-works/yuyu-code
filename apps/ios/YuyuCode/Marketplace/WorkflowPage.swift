import YuyuHighlight
import YuyuKit
import SwiftUI

/// A workflow on one computer: what it is for, its steps with who does each, what it uses and the
/// tasks that ran through it lately. Who does a step is kept in that computer's settings, never in
/// the workflow's file.
struct WorkflowPage: View {
  let host: HostModel
  let workflowId: String
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var picking: StepChoice?
  @State private var pinning: Set<String> = []
  @State private var approving = false
  @State private var notice: String?
  @State private var failure: String?
  private enum FileSheet: Identifiable, Hashable {
    case current
    case pendingVersion(hash: String)

    var id: String {
      switch self {
      case .current: "current"
      case .pendingVersion(let hash): "pending:\(hash)"
      }
    }
  }

  @State private var fileSheet: FileSheet?
  @State private var removing: WorkflowRemoval?
  @State private var unsupportedRemovalHost: String?
  @State private var removalTask: Task<Void, Never>?
  @State private var checking = false
  @State private var checked: String?
  /// What the computer keeps and how its servers are connected, for what it uses.
  @State private var market: WorkflowMarketState?
  @State private var readingConnection: String?
  private var marketConnection: String? {
    host.state.isConnected ? "\(host.id):\(host.welcomeGeneration)" : nil
  }
  private var kept: MarketSettings? {
    guard let marketConnection, readingConnection == marketConnection else { return nil }
    return market?.settings
  }
  @State private var connections: [String: MarketConnection] = [:]

  private var library: WorkflowLibrary { WorkflowLibrary.of(host) }

  var body: some View {
    let entry = library.entry(workflowId)
    Form {
      if let entry {
        if let pending = entry.pending { pendingUpdateBanner(entry, pending: pending) }
        if let about = entry.shownDescription, !about.isEmpty { lead(about) }
        if entry.awaitsApproval && entry.workflow != nil { approval(entry) }
        if !entry.problems.isEmpty { problems(entry) }
        if entry.workflow == nil, let error = library.error {
          Section {
            Text(verbatim: error).foregroundStyle(Palette.danger)
            Button("Try again") { Task { await library.load() } }
              .disabled(!host.state.isConnected || removalTask != nil)
          }
        } else if entry.workflow == nil && entry.problems.isEmpty {
          Section {
            Text("This workflow couldn’t be read.", tableName: "Yuyu").foregroundStyle(Palette.danger)
          }
        }
        if WorkflowRemoval.availability(entry, supportsBrokenRemoval: unsupportedRemovalHost != host.id) == .onComputer {
          lead(yuyuVersionText("Remove this workflow file on that computer."))
        }
        if let workflow = entry.workflow {
          steps(entry, workflow)
          uses(workflow)
        }
        lately(entry)
        about(entry)
      } else if !library.loaded {
        FormLoadingRow().formBareRow()
      } else {
        ContentUnavailableView(
          library.error == nil ? "This workflow isn't here" : "Couldn't read the workflows", image: .flowchart,
          description: Text(library.error ?? String(localized: "It may have been deleted."))
        )
        .formBareRow()
      }
    }
    .formPage(Text(verbatim: entry?.shownName ?? ""), subtitle: Text("Workflow"))
    .yuyuProtectedSurface(entry?.awaitsApproval == true || entry?.pending != nil)
    .marketToasts(quiet: fileSheet != nil || picking != nil, bottom: 16)
    .toolbar {
      if let entry, !menu(entry).isEmpty {
        ToolbarItem(placement: .topBarTrailing) {
          PopButton(items: { menu(entry) }) { Image(icon: .more) }.accessibilityLabel("More")
        }
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if let entry, entry.awaitsApproval, entry.workflow != nil {
        approvalBar(entry)
      } else if let entry, entry.usable {
        MarketBar {
          MarketBarAction(title: Text("Run it")) { run(entry) }.disabled(!host.state.isConnected)
        }
      }
    }
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .task { await library.follow() }
    .task(id: marketConnection) {
      guard let connection = marketConnection else { return }
      let updates = host.updates()
      let live = WorkflowMarketState()
      market = live
      readingConnection = connection
      defer { live.stop() }
      live.receive(.connected, from: host.client)
      for await update in updates {
        guard !Task.isCancelled, connection == marketConnection else { return }
        live.receive(update, from: host.client)
      }
    }
    .task(id: marketConnection) {
      connections = [:]
      guard let connection = marketConnection else { return }
      let links = try? await host.client.marketConnections()
      guard !Task.isCancelled, connection == marketConnection else { return }
      connections = links ?? [:]
    }
    .drawer(item: $picking) { choice in
      if let entry { pinSheet(choice, entry: entry) }
    }
    .sheet(item: $fileSheet) { target in
      if let entry {
        switch target {
        case .current:
          WorkflowFileSheet(host: host, entry: entry).popHost()
        case .pendingVersion(let hash):
          WorkflowFileSheet(
            host: host,
            entry: entry,
            reviewPendingHash: hash,
            onApprovedPending: { receipt in
              handleApprovedPending(receipt, name: entry.shownName)
            },
            onKeptMine: { updated in
              handleKeptMine(updated, name: entry.shownName)
            }
          )
          .popHost()
        }
      }
    }
    .confirmationDialog(
      Text("Delete \(removing?.entry.shownName ?? "")?"),
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      titleVisibility: .visible, presenting: removing
    ) { target in
      Button("Delete", role: .destructive) { remove(target) }
    } message: { target in
      if target.entry.workflow == nil {
        Text(verbatim: yuyuVersionText("Only this damaged workflow file will be removed."))
      } else {
        Text("Its file and its pins are removed. Tasks already running through it carry on with their own copy.")
      }
    }
    .onChange(of: [host.id, workflowId]) { cancelRemoval() }
    .onDisappear { cancelRemoval() }
    .alert("Couldn't change the workflow", isPresented: Binding(get: { failure != nil }, set: { _ in failure = nil })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(failure ?? "")
    }
    .alert(
      Text(verbatim: checked ?? ""), isPresented: Binding(get: { checked != nil }, set: { _ in checked = nil })
    ) {
      Button("OK", role: .cancel) {}
    }
  }

  private func lead(_ text: String) -> some View {
    Section {
      Text(verbatim: text).yuyuFont(.scaled(14.5, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
        .lineSpacing(3)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .formBareRow()
    }
  }

  // MARK: Approval

  private func pendingUpdateBanner(_ entry: WorkflowEntry, pending: WorkflowEntry.PendingVersion) -> some View {
    let title: String =
      switch WorkflowVersionReviewPolicy.bannerKind(for: pending) {
      case .edited:
        yuyuVersionText("You edited this workflow, and its source has a new version")
      case .mayEdited:
        yuyuVersionText("You may have edited this workflow, and its source has a new version")
      case .named(let version):
        yuyuVersionText("Version \(version) is waiting for your approval")
      case .unnamed:
        yuyuVersionText("A new version is waiting for your approval")
      }
    let body: String
    if pending.choosesVersion {
      body =
        entry.awaitsApproval
        ? yuyuVersionText(
          "Your file was left as it is. Compare the two, then use the new version or keep yours, which still needs your approval before tasks can use it."
        )
        : yuyuVersionText(
          "Your file was left as it is, and tasks keep using it. Compare the two, then use the new version or keep yours."
        )
    } else if case .community(_, let from, _, _)? = entry.origin, !from.isEmpty {
      body = yuyuVersionText(
        "Compare the two flows before you approve. Until then, tasks keep using \(from), the version you approved."
      )
    } else {
      body = yuyuVersionText(
        "Compare the two flows before you approve. Until then, tasks keep using the version you approved."
      )
    }
    return Section {
      Banner(tone: .fox, icon: .shield) {
        VStack(alignment: .leading, spacing: 6) {
          Text(verbatim: title).fontWeight(.semibold)
          Text(verbatim: body)
          Button(yuyuVersionText("Compare new version")) {
            fileSheet = .pendingVersion(hash: pending.hash)
          }
          .buttonStyle(.secondary(.small))
          .padding(.top, 2)
        }
      }
      .formBareRow()
    }
  }

  private func handleApprovedPending(_ receipt: ApprovedWorkflowReceipt, name: String) {
    library.keep(receipt.entry)
    let market = MarketplaceModel.of(host)
    Task {
      await library.load()
      await market.loadCommunityInstalled(refresh: true)
    }
    let title = yuyuVersionText("Approved the new version of \(name)")
    if let copyId = receipt.replacedCopy {
      let gate = UndoOnceGate()
      market.toast = MarketToast(
        title: title,
        subtitle: yuyuVersionText("Your version was kept as a copy first."),
        text: title,
        ok: true,
        actionTitle: yuyuVersionText("Undo (workflow version)"),
        action: {
          guard !gate.ran else { return }
          gate.ran = true
          undoApprovedPending(workflowId: receipt.entry.id, copyId: copyId, name: name)
        }
      )
    } else {
      market.toast = MarketToast(text: title, ok: true)
    }
  }

  private func undoApprovedPending(workflowId: String, copyId: String, name: String) {
    let host = self.host
    let library = self.library
    let market = MarketplaceModel.of(host)
    Task {
      do {
        let restored = try await host.client.undoWorkflowApprove(workflowId, copyId: copyId)
        library.keep(restored)
        market.toast = MarketToast(text: yuyuVersionText("Your version of \(name) is back"), ok: true)
      } catch {
        market.toast = MarketToast(
          text: yuyuVersionText("Couldn’t undo: \(error.localizedDescription)"), ok: false)
      }
      await library.load()
      await market.loadCommunityInstalled(refresh: true)
    }
  }

  private func handleKeptMine(_ updated: WorkflowEntry, name: String) {
    library.keep(updated)
    let market = MarketplaceModel.of(host)
    Task {
      await library.load()
      await market.loadCommunityInstalled(refresh: true)
    }
    let title = yuyuVersionText("Kept your version of \(name)")
    market.toast = MarketToast(
      title: title,
      subtitle: yuyuVersionText("This new version won’t be offered again. A newer one will."),
      text: title,
      ok: true
    )
  }

  private func approval(_ entry: WorkflowEntry) -> some View {
    Section {
      Banner(tone: .fox, icon: .shield) {
        VStack(alignment: .leading, spacing: 6) {
          Text(verbatim: approvalText(entry))
          if entry.approval == .changed, entry.approvedAt != nil || entry.changedAt != nil {
            WorkflowChangedTimes(approvedAt: entry.approvedAt, changedAt: entry.changedAt, clock: host.clock)
              .yuyuFont(.scaled(12.5, relativeTo: .caption))
              .opacity(0.85)
          }
          if let notice { Text(verbatim: notice).fontWeight(.medium) }
          if entry.approval == .changed, entry.file != nil {
            Button("View changes") { fileSheet = .current }
              .buttonStyle(.secondary(.small))
              .padding(.top, 2)
          }
        }
      }
      .formBareRow()
    }
  }

  private func approvalText(_ entry: WorkflowEntry) -> String {
    if entry.approval == .changed {
      if case .github = entry.origin {
        return String(
          localized:
            "It changed on GitHub since you approved it. New tasks can't use it until you approve this version.")
      }
      return String(
        localized: "It changed since you approved it. New tasks can't use it until you approve this version.")
    }
    let check = String(
      localized: "Look at what each step does and the tools it uses, then approve it to start tasks with it.")
    switch entry.origin {
    case .agent(let sessionId, let agentId):
      let agent = host.harnessName(agentId)
      if let title = host.summaries[sessionId]?.title, !title.isEmpty {
        return String(localized: "\(agent) wrote it with create_workflow in the session \u{201C}\(title)\u{201D}.")
          + " " + check
      }
      return String(localized: "\(agent) wrote it with create_workflow in a session.") + " " + check
    case .github(let url):
      return String(localized: "Added from \(WorkflowFiles.githubRepo(url) ?? "GitHub") on GitHub.") + " " + check
    case .file(let name):
      return String(localized: "Added from \(name).") + " " + check
    case .community(_, let version, let handle, _):
      return String(localized: "Version \(version) from @\(handle) on the Kettu Marketplace.") + " " + check
    default:
      return String(localized: "A file put in this host's workflow folder.") + " " + check
    }
  }

  /// Delete at the left, Approve at the right, while it waits for approval.
  private func approvalBar(_ entry: WorkflowEntry) -> some View {
    MarketBar {
      if canOfferRemoval(entry) {
        Button {
          openRemoval(entry)
        } label: {
          Text("Delete").foregroundStyle(Palette.danger).frame(maxWidth: .infinity)
        }
        .buttonStyle(.secondary(.large, fill: true))
        .disabled(removalDisabled)
      }
      Button {
        approve(entry)
      } label: {
        ZStack {
          if approving {
            DotMatrix(phase: .chase, size: 16, tint: Palette.success)
          } else {
            HStack(spacing: 6) {
              Image(icon: .check).font(Typography.icon(18))
              Text("Approve")
            }
          }
        }
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(ApproveButtonStyle())
      .disabled(approving || !host.state.isConnected || removalTask != nil)
    }
    .yuyuProtectedSurface()
  }

  /// A new session with this workflow chosen.
  private func run(_ entry: WorkflowEntry) {
    let project = host.projects.first?.path
    if let project {
      var choice = WorkflowChoice()
      choice.choose(entry.id, host: host.id, project: project)
    }
    app.startNewSession(NewSessionTarget(hostId: host.id, projectPath: project))
  }

  private func approve(_ entry: WorkflowEntry) {
    guard let targetHash = WorkflowVersionReviewPolicy.currentApprovalHash(for: entry) else { return }
    approving = true
    notice = nil
    Task {
      defer { approving = false }
      guard await AppLock.mayAllow() else { return }
      guard let current = library.entry(entry.id),
        current.awaitsApproval, current.hash == entry.hash,
        let currentHash = WorkflowVersionReviewPolicy.currentApprovalHash(for: current),
        currentHash == targetHash
      else { return }
      do {
        library.keep(try await host.client.approveWorkflow(entry.id, hash: targetHash))
      } catch let error as HostRequestError where error.code == "conflict" {
        // The file changed since it was shown: read it again, so what is approved is what is seen.
        notice = String(
          localized:
            "The file changed while you were looking at it. This is the new version; look at it again before you approve."
        )
        await library.load()
      } catch {
        failure = error.localizedDescription
      }
    }
  }

  private func problems(_ entry: WorkflowEntry) -> some View {
    Section {
      ForEach(Array(entry.problems.enumerated()), id: \.offset) { _, problem in
        VStack(alignment: .leading, spacing: 2) {
          if !problem.at.isEmpty {
            Text(verbatim: problem.at).yuyuFont(.mono(12.5)).foregroundStyle(Palette.ink3)
          }
          Text(verbatim: problem.shownMessage).yuyuFont(.scaled(14, relativeTo: .subheadline))
        }
      }
    } header: {
      Group {
        if entry.workflow == nil {
          Text("The file doesn't read as a workflow")
        } else if entry.problems.count == 1 {
          Text("A problem keeps it from starting tasks")
        } else {
          Text("\(entry.problems.count) problems keep it from starting tasks")
        }
      }
      .foregroundStyle(Palette.dangerStrong)
    }
  }

  // MARK: Steps

  private func steps(_ entry: WorkflowEntry, _ workflow: Workflow) -> some View {
    Section {
      if entry.awaitsApproval, !workflow.backArrows.isEmpty {
        LabeledContent {
          Text(workflow.sendBackLimit, format: .number)
        } label: {
          Text("Default send-back limit", tableName: "Yuyu")
        }
      }
      ForEach(Array(workflow.steps.enumerated()), id: \.element.id) { index, step in
        if step.by == .agent && !entry.awaitsApproval && entry.problems.isEmpty {
          Button {
            picking = StepChoice(step: step, index: index)
          } label: {
            stepRow(entry, workflow, step)
          }
          .buttonStyle(.plain)
          .disabled(!host.state.isConnected)
          .accessibilityHint(Text("Choose who does it"))
        } else {
          stepRow(entry, workflow, step)
        }
      }
    } header: {
      CountedHeader(title: Text("Steps"), count: workflow.steps.count)
    } footer: {
      FormFootnoteMark {
        if entry.awaitsApproval {
          Text("You can choose who does each step once you approve it.")
        } else {
          Text("Tap a step to choose who does it on \(host.displayName). A task can still choose for itself.")
        }
      }
    }
  }

  /// A step: who does it, its name, and that it stops for the user.
  private func stepRow(_ entry: WorkflowEntry, _ workflow: Workflow, _ step: WorkflowStep) -> some View {
    HStack(spacing: 12) {
      Group {
        if pinning.contains(step.id) {
          DotMatrix(phase: .chase, size: 14, tint: Palette.ink3)
        } else if step.by == .you {
          Image(icon: .eye).font(Typography.icon(20)).foregroundStyle(Palette.iconInk)
        } else if let pin = entry.pins[step.id] {
          AgentMark(pin.agentId, size: 20)
        } else {
          Image(icon: .sparkles).font(Typography.icon(20)).foregroundStyle(Palette.iconInk)
        }
      }
      .frame(width: 22)
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: workflow.shownName(step.id)).foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
        Text(verbatim: who(entry, workflow, step))
          .font(Typography.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3).lineLimit(2)
        if entry.awaitsApproval {
          WorkflowStepReview(workflow: workflow, step: step)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
      if step.youReview || step.by == .you { Pill(Text("You approve")) }
    }
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  /// Who does a step, and how it may go back.
  private func who(_ entry: WorkflowEntry, _ workflow: Workflow, _ step: WorkflowStep) -> String {
    var parts: [String] = []
    if step.by == .you {
      let ask = step.hint ?? (entry.awaitsApproval ? nil : step.promptPreview) ?? ""
      parts.append(ask.isEmpty ? String(localized: "You") : ask)
    } else if let pin = entry.pins[step.id] {
      parts.append(host.agentName(pin.agentId))
      if let model = pin.model {
        parts.append(host.modelTitle(model, agentId: pin.agentId).words)
      }
    } else if !step.reviewOf.isEmpty {
      let others = step.reviewOf.map { workflow.shownName($0) }.formatted(.list(type: .or))
      parts.append(String(localized: "Another agent than \(others)"))
    } else {
      parts.append(String(localized: "Auto"))
    }
    if !entry.awaitsApproval, let back = step.outcomes.first(where: { workflow.isBack(from: step.id, $0) }),
      let to = back.to.first
    {
      parts.append(
        to == step.id
          ? String(localized: "can go again")
          : String(localized: "can send back to \(workflow.shownName(to))"))
    }
    return parts.joined(separator: " · ")
  }

  // MARK: What it uses

  @ViewBuilder private func uses(_ workflow: Workflow) -> some View {
    let servers = Self.unique(workflow.steps.flatMap(\.tools.mcp))
    let skills = Self.unique(workflow.steps.flatMap(\.tools.skills))
    if !servers.isEmpty || !skills.isEmpty {
      Section {
        ForEach(servers, id: \.self) { name in
          let server = kept?.workflowServer(name)
          let shown = YuyuBrand.workflowServerUse(name: name, installedTitle: server?.title)
          useRow(
            art: server.map { MarketTileArt.of(.kept($0)) } ?? .glyph(MarketTileArt.server),
            name: shown.displayName, state: shown.isBuiltinReady ? Text("Ready") : serverState(server))
        }
        ForEach(skills, id: \.self) { name in
          let skill = kept?.skills.first { $0.name == name || $0.id == name }
          let shown = YuyuBrand.workflowSkillUse(name: name, installedName: skill?.name)
          useRow(
            art: MarketTileArt.skillArt(skill?.name ?? name), name: MarketText.title(shown.displayName),
            state: (skill != nil || shown.isBuiltinReady)
              ? Text("Ready") : Text("Not installed").foregroundStyle(Palette.warning))
        }
      } header: {
        Text("Uses")
      }
    }
  }

  private func useRow(art: MarketTileArt, name: String, state: Text) -> some View {
    LabeledContent {
      state
    } label: {
      HStack(spacing: 12) {
        MarketTile(art: art, size: .small)
        Text(verbatim: name).foregroundStyle(Palette.ink).lineLimit(1)
      }
    }
  }

  private func serverState(_ server: MarketServer?) -> Text {
    guard kept != nil else { return Text("Not checked yet").foregroundStyle(Palette.ink3) }
    guard let server else { return Text("Not installed").foregroundStyle(Palette.warning) }
    if let notice = MarketplaceModel.inputNotice(server, names: market?.inputs.saved) { return notice }
    guard server.spec.oauthFlow != nil else { return Text("Ready") }
    if case .connected? = connections[server.id] { return Text("Ready") }
    return Text("Not signed in").foregroundStyle(Palette.warning)
  }

  private static func unique(_ names: [String]) -> [String] {
    names.reduce(into: [String]()) { list, name in
      if !list.contains(name) { list.append(name) }
    }
  }

  // MARK: Lately

  @ViewBuilder private func lately(_ entry: WorkflowEntry) -> some View {
    let lines = host.tasks.values.filter { $0.workflowId == entry.id }
      .sorted { $0.updatedAt > $1.updatedAt }
      .prefix(3)
      .map { TaskLine(host: host, task: $0, view: app.requests.views.view(host, $0.id)) }
    if !lines.isEmpty {
      Section {
        ForEach(lines) { line in
          Button {
            app.open(.task(TaskRef(hostId: host.id, taskId: line.task.id)))
          } label: {
            HStack(spacing: 12) {
              Image(icon: .workflowSquare).font(Typography.icon(20)).foregroundStyle(Palette.iconInk).frame(width: 22)
              VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: line.task.title).foregroundStyle(Palette.ink).lineLimit(1)
                Text(verbatim: host.projectName(line.task.projectPath))
                  .font(Typography.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3).lineLimit(1)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              DeskChevron(value: line.ended)
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      } header: {
        Text("Lately")
      }
    }
  }

  // MARK: Where it comes from

  private func about(_ entry: WorkflowEntry) -> some View {
    Section {
      if !entry.awaitsApproval, entry.workflow != nil {
        Toggle(isOn: Binding(get: { entry.isEnabled }, set: { set(entry, on: $0) })) {
          Text("Offer it for new sessions")
        }
        .toggleStyle(.soft)
        .disabled(!host.state.isConnected)
      }
      LabeledContent {
        Text(verbatim: entry.source == .official ? YuyuBrand.shownName : WorkflowFiles.byline(entry, host: host))
      } label: {
        Text("From")
      }
      if let file = entry.file {
        Button {
          fileSheet = .current
        } label: {
          LabeledContent {
            DeskChevron(
              value: Text(verbatim: (WorkflowFiles.shortPath(file) as NSString).lastPathComponent))
          } label: {
            Text(entry.approval == .changed ? LocalizedStringKey("Changes") : LocalizedStringKey("File"))
              .foregroundStyle(Palette.ink)
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    } header: {
      Text("About")
    }
  }

  private func set(_ entry: WorkflowEntry, on: Bool) {
    Task {
      do { _ = try await library.setEnabled(entry.id, enabled: on) } catch { failure = error.localizedDescription }
    }
  }

  // MARK: Who does a step

  private func pinSheet(_ choice: StepChoice, entry: WorkflowEntry) -> some View {
    let workflow = entry.workflow
    return StepPickSheet(
      host: host, step: workflow?.shownName(choice.step.id) ?? choice.step.name, current: entry.pins[choice.step.id],
      autoNote: choice.index == 0
        ? String(localized: "The agent you start the task with")
        : String(localized: "Picked by the agent that hands off to it, when it starts"),
      reviews: choice.step.reviewOf.map { workflow?.shownName($0) ?? $0 },
      subtitle: Text("For every task on \(host.displayName)")
    ) { pick in
      pin(pick, step: choice.step, entry: entry)
    }
  }

  /// Pins a step for every task of the workflow, or sends it back to Auto with nil.
  private func pin(_ pick: StepPick?, step: WorkflowStep, entry: WorkflowEntry) {
    let sent = phoneStepPick(pick, own: (library.entry(entry.id) ?? entry).pins[step.id])
    if let sent, !StepAgents.canDoSteps(sent.agentId) {
      failure = String(localized: "\(host.agentName(sent.agentId)) can't run workflow steps.")
      return
    }
    pinning.insert(step.id)
    Task {
      defer { pinning.remove(step.id) }
      do {
        library.keep(try await host.client.pinWorkflowStep(workflowId: entry.id, stepId: step.id, pick: sent))
      } catch {
        failure = error.localizedDescription
      }
    }
  }

  // MARK: The menu

  private func menu(_ entry: WorkflowEntry) -> [PopItem] {
    guard entry.source != .official else { return [] }
    var items: [PopItem] = []
    switch entry.origin {
    case .github?, .community?:
      items.append(
        .row(
          checking ? String(localized: "Checking…") : String(localized: "Check for updates"), icon: .refresh,
          disabled: checking || !host.state.isConnected
        ) { checkForUpdate(entry) })
    default: break
    }
    if entry.file != nil {
      items.append(
        .row(
          entry.approval == .changed ? String(localized: "View changes") : String(localized: "View file"), icon: .doc
        ) { fileSheet = .current })
    }
    guard canOfferRemoval(entry) else { return items }
    if !items.isEmpty { items.append(.line) }
    items.append(
      .row(
        String(localized: "Delete…"), icon: .trash, danger: true,
        disabled: removalDisabled
      ) { openRemoval(entry) })
    return items
  }

  private func checkForUpdate(_ entry: WorkflowEntry) {
    checking = true
    Task {
      defer { checking = false }
      do {
        if case .community(let listingId, let version, _, _)? = entry.origin {
          let read = try await host.client.communityInstalled(refresh: true)
          await library.load()
          let current = library.entry(entry.id)?.settledCommunityVersion ?? entry.settledCommunityVersion ?? version
          let standing = read.standings[listingId]
          if let newer = standing?.update(from: current) {
            checked = String(localized: "\(entry.shownName) \(newer) is available.")
          } else if case .takenDown? = standing {
            checked = String(localized: "\(entry.shownName) is no longer listed in the Marketplace.")
          } else if case .gone? = standing {
            checked = String(localized: "\(entry.shownName) is no longer listed in the Marketplace.")
          } else if case .unknown(let reason)? = standing, !reason.isEmpty {
            failure = reason
          } else {
            checked = String(localized: "\(entry.shownName) is up to date.")
          }
        } else {
          let refresh = try await host.client.refreshWorkflow(entry.id)
          library.keep(refresh.entry)
          checked =
            refresh.changed
            ? String(localized: "\(entry.shownName) changed; approve the new version to use it")
            : String(localized: "\(entry.shownName) is up to date")
        }
      } catch {
        failure = error.localizedDescription
      }
    }
  }

  private func canOfferRemoval(_ entry: WorkflowEntry) -> Bool {
    WorkflowRemoval.canRemove(entry, supportsBrokenRemoval: unsupportedRemovalHost != host.id)
  }

  private var removalDisabled: Bool {
    !host.state.isConnected || host.wasRemoved || approving || removalTask != nil || removing != nil
  }

  private func openRemoval(_ entry: WorkflowEntry) {
    guard !removalDisabled, entry.id == workflowId, canOfferRemoval(entry) else { return }
    removing = WorkflowRemoval(hostID: host.id, entry: entry)
  }

  private func cancelRemoval() {
    removing = nil
    removalTask?.cancel()
    removalTask = nil
  }

  private func remove(_ target: WorkflowRemoval) {
    guard removalTask == nil, !host.wasRemoved, host.state.isConnected else { return }
    removalTask = Task {
      defer { if !Task.isCancelled { removalTask = nil } }
      guard !Task.isCancelled else { return }
      do {
        let outcome = try await target.confirm(on: host.client, hostID: host.id, current: library.entry(workflowId))
        guard !Task.isCancelled, !host.wasRemoved else { return }
        switch outcome {
        case .dismiss:
          library.drop(workflowId)
          dismiss()
        case .refresh:
          await library.load()
        case .changed:
          failure = yuyuVersionText("This workflow file has changed. Check it again.")
          await library.load()
        case .onComputer:
          if target.entry.workflow == nil { unsupportedRemovalHost = host.id }
        }
      } catch {
        guard !Task.isCancelled else { return }
        failure = error.localizedDescription
        if target.entry.workflow == nil { await library.load() }
      }
    }
  }
}

/// When a changed workflow was last approved and when its file changed. Tapping switches between
/// relative times and full dates so touch users can read exact timestamps without hover tooltips.
struct WorkflowChangedTimes: View {
  let approvedAt: Double?
  let changedAt: Double?
  let clock: HostClock
  @State private var exact = false

  var body: some View {
    if let text = Self.line(approvedAt: approvedAt, changedAt: changedAt, clock: clock, exact: exact) {
      Button {
        exact.toggle()
      } label: {
        Text(verbatim: text)
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(
        Text(verbatim: Self.line(approvedAt: approvedAt, changedAt: changedAt, clock: clock, exact: true) ?? text))
    }
  }

  static func line(approvedAt: Double?, changedAt: Double?, clock: HostClock, exact: Bool = false) -> String? {
    var parts: [String] = []
    if let approvedAt {
      parts.append(String(localized: "Approved \(format(exact ? approvedAt : clock.local(approvedAt), exact: exact))"))
    }
    if let changedAt {
      parts.append(String(localized: "Changed \(format(exact ? changedAt : clock.local(changedAt), exact: exact))"))
    }
    return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
  }

  private static func format(_ ms: Double, exact: Bool) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    return exact
      ? date.formatted(date: .abbreviated, time: .shortened)
      : date.formatted(.relative(presentation: .named))
  }
}

@MainActor
private final class UndoOnceGate {
  var ran = false
}

fileprivate func yuyuVersionText(_ text: String.LocalizationValue) -> String {
  String(
    localized: text, table: "Yuyu",
    bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale
  ).cjkSpaced
}

/// A workflow's file as the host reads it, in a sheet. For a changed workflow whose approved copy
/// is available, opens on the unified diff against what was approved. When `reviewPendingHash` is
/// set, compares the in-use version against the waiting newer version with a structured change
/// summary, step review, unified diff, full new YAML tab, and guarded approval actions.
struct WorkflowFileSheet: View {
  private enum Mode: Hashable { case changes, file }
  private enum BusyAction: Hashable { case approve, keep }

  private struct LoadKey: Hashable {
    var id: String
    var hash: String
    var approval: WorkflowApproval
    var pendingHash: String?
    var attempt: Int
  }

  let host: HostModel
  let entry: WorkflowEntry
  var reviewPendingHash: String? = nil
  var onApprovedPending: ((ApprovedWorkflowReceipt) -> Void)? = nil
  var onKeptMine: ((WorkflowEntry) -> Void)? = nil

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var file: WorkflowFile?
  @State private var code: CodeLines?
  @State private var pendingCode: CodeLines?
  @State private var diff: DiffDocument?
  @State private var versionDiff: WorkflowVersionDiff?
  @State private var mode: Mode = .changes
  @State private var revealed: Set<Int> = []
  @State private var read = false
  @State private var failure: String?
  @State private var attempt = 0
  @State private var busy: BusyAction?
  @State private var reviewNotice: String?
  @State private var isPaused = true
  @State private var pauseGeneration = 0
  @State private var activeExpectedHash = ""

  private var library: WorkflowLibrary { WorkflowLibrary.of(host) }
  private var isVersionReview: Bool { reviewPendingHash != nil }
  private var currentEntry: WorkflowEntry { file?.entry ?? entry }
  private var isChanged: Bool { currentEntry.approval == .changed }
  private var approvedAt: Double? { file?.approved?.approvedAt ?? currentEntry.approvedAt }
  private var changedAt: Double? { file?.approved?.changedAt ?? currentEntry.changedAt }
  private var hasTimes: Bool { !isVersionReview && isChanged && (approvedAt != nil || changedAt != nil) }
  private var hasDiff: Bool {
    if isVersionReview {
      return decision.matchedPending != nil && pendingCode != nil
    }
    return isChanged && file?.approved?.text != nil && file?.text != nil && diff != nil
  }
  private var showingDiff: Bool { hasDiff && mode == .changes }

  private var expectedPendingHash: String {
    activeExpectedHash.isEmpty ? (reviewPendingHash ?? "") : activeExpectedHash
  }

  private var decision: WorkflowVersionReviewPolicy.Decision {
    WorkflowVersionReviewPolicy.evaluate(
      expectedHash: expectedPendingHash,
      file: read ? file : nil,
      isOnline: host.state.isConnected,
      isBusy: busy != nil,
      isPaused: isPaused,
      readError: failure
    )
  }

  private var title: String {
    if isVersionReview {
      return currentEntry.shownName
    }
    return currentEntry.file.map { ($0 as NSString).lastPathComponent } ?? currentEntry.shownName
  }

  private var inUseVersionLabel: String {
    if decision.choosesVersion {
      return yuyuVersionText("Your version")
    }
    if case .community(_, let from, _, _)? = currentEntry.origin, !from.isEmpty {
      return yuyuVersionText("In use · \(from)")
    }
    return yuyuVersionText("In use (workflow version)")
  }

  private var newVersionLabel: String {
    let version = decision.matchedPending?.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return version.isEmpty ? yuyuVersionText("New version") : yuyuVersionText("New version · \(version)")
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        if read, failure == nil, hasDiff || hasTimes { header }
        content
      }
      .yuyuNavigationTitle(Text(verbatim: title), ground: Color(.systemBackground))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          SheetCloseButton().disabled(busy != nil)
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if isVersionReview { versionActionBar }
      }
    }
    .yuyuProtectedSurface(isVersionReview)
    .interactiveDismissDisabled(busy != nil)
    .task(
      id: LoadKey(
        id: entry.id, hash: entry.hash, approval: entry.approval, pendingHash: reviewPendingHash, attempt: attempt)
    ) {
      await load()
    }
    .task(id: pauseGeneration) {
      guard isVersionReview else { return }
      try? await Task.sleep(for: AnswerPause.slide + AnswerPause.length)
      guard !Task.isCancelled else { return }
      withAnimation(.easeOut(duration: 0.15)) { isPaused = false }
    }
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 8) {
      if hasDiff {
        Segmented(selection: $mode, options: [Mode.changes, .file], small: true) { tab in
          switch tab {
          case .changes:
            Text("Changes")
          case .file:
            if isVersionReview {
              Text(verbatim: yuyuVersionText("Full new file"))
            } else {
              Text("Full file")
            }
          }
        }
        .accessibilityLabel(Text("File view"))
      }
      if isVersionReview, showingDiff {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(verbatim: "\(inUseVersionLabel) → \(newVersionLabel)")
            .font(Typography.scaled(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
          Spacer(minLength: 0)
          if let diff, diff.diff.insertions > 0 || diff.diff.deletions > 0 {
            DiffCounts(insertions: diff.diff.insertions, deletions: diff.diff.deletions)
          }
        }
      } else {
        let hasCounts = showingDiff && diff.map { $0.diff.insertions > 0 || $0.diff.deletions > 0 } == true
        if hasTimes || hasCounts {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            if hasTimes {
              WorkflowChangedTimes(approvedAt: approvedAt, changedAt: changedAt, clock: host.clock)
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
            }
            Spacer(minLength: 0)
            if hasCounts, let diff {
              DiffCounts(insertions: diff.diff.insertions, deletions: diff.diff.deletions)
            }
          }
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .overlay(alignment: .bottom) { Rectangle().fill(Palette.line).frame(height: 0.5) }
  }

  @ViewBuilder private var content: some View {
    if isVersionReview {
      versionReviewContent
    } else if showingDiff, let diff {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          UnifiedDiffRows(document: diff, revealed: revealed) { revealed.insert($0) }
        }
        .padding(.bottom, 24)
      }
    } else if let code {
      CodeView(code: code)
    } else if let failure {
      unreadView(failure)
    } else if read {
      ContentUnavailableView("The file is gone.", image: .file)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      DotMatrix(phase: .chase, size: 22, tint: Palette.ink3)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  @ViewBuilder private var versionReviewContent: some View {
    if let failure {
      unreadView(failure)
    } else if !read {
      DotMatrix(phase: .chase, size: 22, tint: Palette.ink3)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else if mode == .file, let pendingCode {
      CodeView(code: pendingCode)
    } else {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          versionLeadSection
          if !decision.problems.isEmpty {
            versionProblemsSection(decision.problems, workflow: decision.matchedPending?.workflow)
          }
          if decision.unreadable {
            Banner(tone: .warn, icon: .alert) {
              VStack(alignment: .leading, spacing: 6) {
                Text(
                  verbatim: decision.incomplete
                    ? yuyuVersionText(
                      "This change includes details that can’t be fully shown on this phone. Review it on your computer."
                    )
                    : yuyuVersionText("The new version can’t be read. Check for updates again to fetch it.")
                )
                Button("Try again") { retryLoad() }
                  .buttonStyle(.secondary(.small))
              }
            }
          } else if let pending = decision.matchedPending, let nextWorkflow = pending.workflow {
            if let versionDiff {
              versionSummarySection(versionDiff, workflow: nextWorkflow)
            }
            newVersionStepsSection(nextWorkflow)
            if let diff {
              VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                  Text(verbatim: yuyuVersionText("File changes"))
                    .yuyuFont(.scaled(13, .semibold, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink3)
                  Spacer(minLength: 0)
                  if diff.diff.insertions > 0 || diff.diff.deletions > 0 {
                    DiffCounts(insertions: diff.diff.insertions, deletions: diff.diff.deletions)
                  }
                }
                if diff.diff.hunks.isEmpty {
                  Text("No differences")
                    .yuyuFont(.facts)
                    .foregroundStyle(Palette.ink3)
                } else {
                  LazyVStack(alignment: .leading, spacing: 0) {
                    UnifiedDiffRows(document: diff, revealed: revealed) { revealed.insert($0) }
                  }
                  .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                  .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                      .strokeBorder(Palette.line, lineWidth: 0.5)
                  )
                }
              }
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 24)
      }
    }
  }

  private var versionLeadSection: some View {
    let heading: String =
      if let pending = decision.matchedPending {
        switch WorkflowVersionReviewPolicy.bannerKind(for: pending) {
        case .edited:
          yuyuVersionText("You edited this workflow, and its source has a new version")
        case .mayEdited:
          yuyuVersionText("You may have edited this workflow, and its source has a new version")
        case .named(let version):
          yuyuVersionText("Version \(version) is waiting for your approval")
        case .unnamed:
          yuyuVersionText("A new version is waiting for your approval")
        }
      } else {
        yuyuVersionText("A new version is waiting for your approval")
      }
    let detail: String
    if decision.choosesVersion {
      detail =
        currentEntry.awaitsApproval
        ? yuyuVersionText(
          "Your file was left as it is. Compare the two, then use the new version or keep yours, which still needs your approval before tasks can use it."
        )
        : yuyuVersionText(
          "Your file was left as it is, and tasks keep using it. Compare the two, then use the new version or keep yours."
        )
    } else if case .community(_, let from, _, _)? = currentEntry.origin, !from.isEmpty {
      detail = yuyuVersionText(
        "Compare the two flows before you approve. Until then, tasks keep using \(from), the version you approved."
      )
    } else {
      detail = yuyuVersionText(
        "Compare the two flows before you approve. Until then, tasks keep using the version you approved."
      )
    }
    return VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: heading)
        .yuyuFont(.scaled(16, .semibold, relativeTo: .headline))
        .foregroundStyle(Palette.ink)
      Text(verbatim: detail)
        .yuyuFont(.scaled(14, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private func versionProblemsSection(_ problems: [WorkflowProblem], workflow: Workflow?) -> some View {
    Banner(tone: .bad, icon: .alert) {
      VStack(alignment: .leading, spacing: 6) {
        if workflow == nil {
          Text("The file doesn't read as a workflow").fontWeight(.semibold)
        } else if problems.count == 1 {
          Text("A problem keeps it from starting tasks").fontWeight(.semibold)
        } else {
          Text("\(problems.count) problems keep it from starting tasks").fontWeight(.semibold)
        }
        ForEach(Array(problems.enumerated()), id: \.offset) { _, problem in
          VStack(alignment: .leading, spacing: 2) {
            if !problem.at.isEmpty {
              Text(verbatim: problem.at).yuyuFont(.mono(12)).foregroundStyle(Palette.ink3)
            }
            Text(verbatim: problem.shownMessage).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
  }

  private func versionSummarySection(_ diff: WorkflowVersionDiff, workflow: Workflow) -> some View {
    let addedTools = diff.toolsAddedMcp.map { YuyuBrand.workflowServerUse(name: $0, installedTitle: nil).displayName }
      + diff.toolsAddedSkills.map { MarketText.title(YuyuBrand.workflowSkillUse(name: $0, installedName: nil).displayName) }
    let confirmNames = diff.confirmationStepIds.map { workflow.shownName($0) }
    let separator = ShownLanguage.locale.identifier.hasPrefix("zh") ? "、" : ", "

    return VStack(alignment: .leading, spacing: 10) {
      Text(verbatim: yuyuVersionText("What changed"))
        .yuyuFont(.scaled(13, .semibold, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)

      WrapLayout(spacing: 6, lineSpacing: 6) {
        if diff.hasBaseline {
          if !diff.stepsAdded.isEmpty {
            let label =
              diff.stepsAdded.count == 1
              ? yuyuVersionText("+1 step added")
              : yuyuVersionText("+\(diff.stepsAdded.count) steps added")
            Pill(Text(verbatim: label), tone: .ok, fixed: false)
          }
          if !diff.stepsRemoved.isEmpty {
            let label =
              diff.stepsRemoved.count == 1
              ? yuyuVersionText("-1 step removed")
              : yuyuVersionText("-\(diff.stepsRemoved.count) steps removed")
            Pill(Text(verbatim: label), tone: .bad, fixed: false)
          }
          if !diff.stepsModified.isEmpty {
            let label =
              diff.stepsModified.count == 1
              ? yuyuVersionText("~1 step modified")
              : yuyuVersionText("~\(diff.stepsModified.count) steps modified")
            Pill(Text(verbatim: label), tone: .neutral, fixed: false)
          }
          if diff.promptChanged {
            Pill(Text(verbatim: yuyuVersionText("Prompts changed")), tone: .warn, fixed: false)
          }
          if !diff.hasStepsDelta && !diff.metaChanged.isEmpty {
            Pill(Text(verbatim: yuyuVersionText("Metadata changed")), tone: .neutral, fixed: false)
          }
          if !addedTools.isEmpty {
            let list = addedTools.joined(separator: separator)
            Pill(Text(verbatim: yuyuVersionText("New tools requested: \(list)")), tone: .warn, fixed: false)
          } else {
            Pill(Text(verbatim: yuyuVersionText("No new tool permissions")), tone: .ok, fixed: false)
          }
          if diff.reviewGateRemoved {
            Pill(Text(verbatim: yuyuVersionText("Human review gate removed")), tone: .warn, fixed: false)
          }
          if diff.remoteHostChanged {
            Pill(Text(verbatim: yuyuVersionText("Remote host target changed")), tone: .warn, fixed: false)
          }
        } else if !addedTools.isEmpty {
          let list = addedTools.joined(separator: separator)
          Pill(Text(verbatim: yuyuVersionText("New tools requested: \(list)")), tone: .warn, fixed: false)
        }

        if !diff.pinsKept.isEmpty {
          let label =
            diff.pinsKept.count == 1
            ? yuyuVersionText("1 local pin kept")
            : yuyuVersionText("\(diff.pinsKept.count) local pins kept")
          Pill(Text(verbatim: label), tone: .ok, fixed: false)
        }
        if !diff.pinsDropped.isEmpty {
          let list = diff.pinsDropped.joined(separator: separator)
          let label =
            diff.pinsDropped.count == 1
            ? yuyuVersionText("1 pin dropped (\(list))")
            : yuyuVersionText("\(diff.pinsDropped.count) pins dropped (\(list))")
          Pill(Text(verbatim: label), tone: .warn, fixed: false)
        }
      }

      Text(
        verbatim: confirmNames.isEmpty
          ? yuyuVersionText("No steps wait for your confirmation")
          : yuyuVersionText("Steps waiting for you: \(confirmNames.joined(separator: separator))")
      )
      .yuyuFont(.facts)
      .foregroundStyle(confirmNames.isEmpty ? Palette.warning : Palette.ink2)
      .fixedSize(horizontal: false, vertical: true)

      if diff.hasBaseline && diff.hasStepsDelta {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(diff.stepsAdded) { step in
            Text(verbatim: "+ \(workflow.shownName(step.id))")
              .yuyuFont(.mono(12.5))
              .foregroundStyle(Palette.success)
          }
          ForEach(diff.stepsRemoved) { step in
            Text(verbatim: "- \(step.name)")
              .yuyuFont(.mono(12.5))
              .foregroundStyle(Palette.danger)
          }
          ForEach(diff.stepsModified) { step in
            let summary = localizedStepChanges(step.changes).joined(separator: separator)
            Text(verbatim: "~ \(workflow.shownName(step.id)) (\(summary))")
              .yuyuFont(.mono(12.5))
              .foregroundStyle(Palette.ink2)
          }
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }

  private func localizedStepChanges(_ changes: [WorkflowVersionDiff.StepChangeKind]) -> [String] {
    var labels: [String] = []
    func add(_ label: String) {
      if !labels.contains(label) { labels.append(label) }
    }
    for change in changes {
      switch change {
      case .prompt: add(yuyuVersionText("Step change · prompt"))
      case .tools: add(yuyuVersionText("Step change · tools"))
      case .youReview, .reviewOf: add(yuyuVersionText("Step change · review"))
      case .host, .project: add(yuyuVersionText("Step change · host"))
      case .outcomes: add(yuyuVersionText("Step change · outcomes"))
      case .permission, .allowedPaths: add(yuyuVersionText("Step change · permission"))
      case .role: add(yuyuVersionText("Step change · role"))
      case .by, .mode: add(yuyuVersionText("Step change · executor"))
      case .name, .output, .handIn, .interactive, .hint: add(yuyuVersionText("Step change · details"))
      }
    }
    return labels
  }

  private func nonLocalHost(_ host: String?) -> String? {
    guard let raw = host?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
    return ["local", "self", "this"].contains(raw.lowercased()) ? nil : raw
  }

  private func newVersionStepsSection(_ workflow: Workflow) -> some View {
    let separator = ShownLanguage.locale.identifier.hasPrefix("zh") ? "、" : ", "
    return VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: yuyuVersionText("Steps in new version"))
        .yuyuFont(.scaled(13, .semibold, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)

      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(workflow.steps.enumerated()), id: \.offset) { index, step in
          if index > 0 { Divider().padding(.leading, 34) }
          let tools = step.tools.mcp.map { YuyuBrand.workflowServerUse(name: $0, installedTitle: nil).displayName }
            + step.tools.skills.map { MarketText.title(YuyuBrand.workflowSkillUse(name: $0, installedName: nil).displayName) }
          let shownHost = nonLocalHost(step.host)
          HStack(alignment: .top, spacing: 10) {
            Image(icon: step.by == .you ? .eye : .sparkles)
              .font(Typography.icon(18))
              .foregroundStyle(Palette.iconInk)
              .frame(width: 22)
              .padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
              HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: workflow.shownName(step.id))
                  .yuyuFont(.scaled(14.5, .semibold, relativeTo: .subheadline))
                  .foregroundStyle(Palette.ink)
                  .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if step.youReview || step.by == .you {
                  Pill(Text("You approve"))
                }
              }
              WorkflowStepReview(workflow: workflow, step: step)
              if !tools.isEmpty {
                let list = tools.joined(separator: separator)
                Text(verbatim: yuyuVersionText("Uses \(list)"))
                  .yuyuFont(.facts)
                  .foregroundStyle(Palette.ink3)
                  .fixedSize(horizontal: false, vertical: true)
              }
              if let shownHost {
                Text(verbatim: yuyuVersionText("Runs on \(shownHost)"))
                  .yuyuFont(.facts)
                  .foregroundStyle(Palette.ink3)
              }
            }
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 10)
        }
      }
      .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
  }

  private var versionActionBar: some View {
    let note: String? =
      if let pending = decision.matchedPending {
        switch WorkflowVersionReviewPolicy.editNoteKind(for: pending) {
        case .copyKeptUndoable:
          yuyuVersionText("A copy of yours is kept first, and you can undo.")
        case .replacesEdits:
          yuyuVersionText("You edited this workflow. Approving replaces your changes.")
        case .mayReplaceEdits:
          yuyuVersionText("If you edited this workflow, approving replaces your changes.")
        case .none:
          nil
        }
      } else {
        nil
      }

    return VStack(spacing: 8) {
      if let reviewNotice {
        Banner(tone: .bad, icon: .alert) {
          Text(verbatim: reviewNotice).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16)
      }
      if let note {
        Text(verbatim: note)
          .yuyuFont(.facts)
          .foregroundStyle(Palette.ink2)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
      }
      MarketBar {
        if decision.choosesVersion {
          Button {
            keepMine()
          } label: {
            if busy == .keep {
              DotMatrix(phase: .chase, size: 14, tint: Palette.ink2)
                .frame(maxWidth: .infinity)
            } else {
              Text(verbatim: yuyuVersionText("Keep mine"))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity)
            }
          }
          .buttonStyle(.secondary(.large, fill: true))
          .disabled(!decision.canKeepMine)
        }

        Button {
          dismiss()
        } label: {
          Text(verbatim: yuyuVersionText("Later"))
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.secondary(.large, fill: true))
        .disabled(busy != nil)

        Button {
          approvePending()
        } label: {
          ZStack {
            if busy == .approve {
              DotMatrix(phase: .chase, size: 16, tint: Palette.success)
            } else {
              Text(
                verbatim: decision.choosesVersion
                  ? yuyuVersionText("Use the new version")
                  : yuyuVersionText("Approve new version")
              )
              .lineLimit(1)
              .minimumScaleFactor(0.8)
            }
          }
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(ApproveButtonStyle())
        .disabled(!decision.canApprove)
      }
    }
    .padding(.top, 8)
    .background(Color(.systemBackground))
  }

  private func unreadView(_ message: String) -> some View {
    ContentUnavailableView {
      Label("Couldn't read the file", image: .alert)
    } description: {
      Text(verbatim: message)
    } actions: {
      Button("Try again") { retryLoad() }
        .buttonStyle(.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func retryLoad() {
    failure = nil
    read = false
    isPaused = true
    pauseGeneration += 1
    attempt += 1
  }

  private func approvePending() {
    let snapshot = decision
    guard snapshot.canApprove, let shownHash = snapshot.approveHash, host.state.isConnected else { return }
    let welcomeGen = host.welcomeGeneration
    busy = .approve
    reviewNotice = nil
    Task {
      defer { busy = nil }
      guard await AppLock.mayAllow() else { return }
      guard !Task.isCancelled, !app.lock.locked, host.welcomeGeneration == welcomeGen else { return }
      guard
        WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
          shownHash: shownHash,
          latestEntry: library.entry(entry.id),
          file: file,
          isOnline: host.state.isConnected
        )
      else {
        await handleConflictReload()
        return
      }
      do {
        let receipt = try await host.client.approveWorkflowReceipt(entry.id, hash: shownHash)
        onApprovedPending?(receipt)
        dismiss()
      } catch let error as HostRequestError where error.code == "conflict" {
        await handleConflictReload()
      } catch {
        reviewNotice = yuyuVersionText("Couldn’t approve it: \(error.localizedDescription)")
      }
    }
  }

  private func keepMine() {
    let snapshot = decision
    guard snapshot.canKeepMine, let shownHash = snapshot.keepMineHash, host.state.isConnected else { return }
    busy = .keep
    reviewNotice = nil
    Task {
      defer { busy = nil }
      guard library.entry(entry.id)?.pending?.hash == shownHash, host.state.isConnected else {
        await handleConflictReload()
        return
      }
      do {
        let updated = try await host.client.keepMyWorkflow(entry.id, hash: shownHash)
        onKeptMine?(updated)
        dismiss()
      } catch let error as HostRequestError where error.code == "conflict" {
        await handleConflictReload()
      } catch {
        reviewNotice = yuyuVersionText("Couldn’t keep your version: \(error.localizedDescription)")
      }
    }
  }

  private func handleConflictReload() async {
    reviewNotice = yuyuVersionText(
      "The file changed while you were looking at it. This is the new version; look at it again before you approve."
    )
    await library.load()
    isPaused = true
    pauseGeneration += 1
    read = false
    attempt += 1
  }

  private func load() async {
    mode = .changes
    revealed = []
    if isVersionReview {
      isPaused = true
      pauseGeneration += 1
    }
    do {
      let loaded = try await host.client.workflow(entry.id)
      let path = loaded.entry.file ?? entry.file ?? "\(entry.id).yaml"
      let reviewMode = isVersionReview
      let built = await Task.detached(priority: .userInitiated) {
        let activeCode = loaded.text.map { CodeLines($0, language: CodeLanguage(path: path)) }
        let stagedCode = loaded.pending.map { CodeLines($0.text, language: CodeLanguage(path: path)) }
        let diff: DiffDocument? =
          if reviewMode {
            if let oldText = loaded.text, let newText = loaded.pending?.text {
              DiffDocument(path: path, oldText: oldText, newText: newText)
            } else {
              nil
            }
          } else if loaded.entry.approval == .changed, let oldText = loaded.approved?.text,
            let newText = loaded.text
          {
            DiffDocument(path: path, oldText: oldText, newText: newText)
          } else {
            nil
          }
        let summary: WorkflowVersionDiff? =
          if reviewMode, let nextWorkflow = loaded.pending?.workflow {
            WorkflowVersionDiff.compute(current: loaded.entry.workflow, next: nextWorkflow, pins: loaded.entry.pins)
          } else {
            nil
          }
        return (activeCode, stagedCode, diff, summary)
      }.value
      guard !Task.isCancelled else { return }
      file = loaded
      code = built.0
      pendingCode = built.1
      diff = built.2
      versionDiff = built.3
      failure = nil
      if isVersionReview, let loadedPending = loaded.pending, loadedPending.hash == loaded.entry.pending?.hash {
        let prior = expectedPendingHash
        if !prior.isEmpty && prior != loadedPending.hash {
          reviewNotice = yuyuVersionText(
            "The file changed while you were looking at it. This is the new version; look at it again before you approve."
          )
        }
        activeExpectedHash = loadedPending.hash
        isPaused = true
        pauseGeneration += 1
      }
    } catch {
      guard !Task.isCancelled else { return }
      file = nil
      code = nil
      pendingCode = nil
      diff = nil
      versionDiff = nil
      failure = error.localizedDescription
    }
    read = true
  }
}

/// Approval details shared by the workflow page and the in-session proposal.
struct WorkflowStepReview: View {
  let workflow: Workflow
  let step: WorkflowStep

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      if let prompt = step.promptPreview {
        Text(verbatim: prompt)
      }
      ForEach(Array(step.outcomes.enumerated()), id: \.offset) { _, outcome in
        let label = VisibleText.singleLine(workflow.shownOutcome(step.id, outcome.name))
        if let end = outcome.end {
          let result =
            switch end {
            case .done: String(localized: "Ends the task as Done")
            case .dropped: String(localized: "Ends the task as Not worth doing")
            case .unknown: String(localized: "Ends the task early")
            }
          Text(verbatim: label.isEmpty ? result : "\(label) · \(result)")
        } else if workflow.isBack(from: step.id, outcome) {
          let limit = outcome.limit ?? workflow.sendBackLimit
          let back = workflow.backLine((step.id, outcome.name, outcome.to, limit))
          Text(verbatim: label.isEmpty ? back : "\(label) · \(back)")
        }
      }
    }
    .yuyuFont(.facts)
    .foregroundStyle(Palette.ink2)
    .fixedSize(horizontal: false, vertical: true)
  }
}
