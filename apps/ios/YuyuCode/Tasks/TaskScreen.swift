import SwiftUI
import YuyuKit

/// What a task's page can open: a step's session, a handed-in document, the review of a round that
/// handed in no document, the picker for a step.
struct TaskActions {
  let openSession: (String) -> Void
  let openDocument: (String) -> Void
  let openReview: (String) -> Void
  let pick: (String) -> Void
  /// Asks about removing a worktree the ended task left on disk.
  let removeWorktree: (TaskKeptWorktree) -> Void
}

/// A workflow's page. Its bar holds the two halves that lead to the conversation it came from and
/// back, and the menu of both what it works on and what can be done with it; under that is the
/// page itself, its steps as cards or as a chart. What waits for the person is answered in the
/// dock at the bottom, which over the chart folds into a pill; else a line there tells the step at
/// work something, and nothing is there once it ended.
struct TaskScreen: View {
  @State private var model: TaskPageModel
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var openedFile: WorkflowOutput.File?
  @State private var approvalPage = UUID()
  @State private var onScreen = false
  @State private var chart = false
  /// The step whose card is unfolded.
  @State private var unfolded: String?
  /// The left half is open on a conversation that is gone.
  @State private var lost = false
  /// What helps with a conversation that is not there is under way.
  @State private var mending = false
  /// The dock is open over the chart, rather than folded into its pill.
  @State private var docked = false
  @State private var met = false
  /// What the dock shows when several wait, by its key; nil for the first.
  @State private var dockNeed: String?
  @State private var renaming = false
  @State private var stopping = false
  @State private var deleting = false
  @State private var panel: TaskPanel?
  @State private var picking: PickTarget?
  @State private var removal: WorktreeQuestion?
  /// A step's session opened from the page, which goes back to it rather than pushing it again.
  @State private var stepOpened: StepOpened?
  @State private var panelSummary = PanelSummary()
  @State private var markedRead = false
  @State private var keyboard = KeyboardInsetObserver()
  /// The page's width, which leaves the bar's two halves their room.
  @State private var width: CGFloat = 0

  init(host: HostModel, taskId: String) {
    _model = State(initialValue: TaskPageModel(host: host, taskId: taskId))
  }

  private var host: HostModel { model.host }

  var body: some View {
    Group {
      if model.removed, model.view == nil {
        ContentUnavailableView {
          Label {
            Text("This workflow is gone", tableName: "Yuyu")
          } icon: {
            Image(icon: .flowchart)
          }
        } description: {
          Text("It was deleted, or its computer no longer lists it.")
        }
      } else if model.view == nil, let failure = model.failure {
        ContentUnavailableView {
          Label {
            Text("Couldn’t open this workflow", tableName: "Yuyu")
          } icon: {
            Image(icon: .alert)
          }
        } description: {
          Text(failure)
        } actions: {
          Button("Try again") { Task { await model.read() } }.buttonStyle(.primary)
        }
      } else if let task = model.summary {
        page(task, model.view)
      } else if !host.state.isConnected && host.loaded {
        ContentUnavailableView {
          Label {
            Text("Couldn’t open this workflow", tableName: "Yuyu")
          } icon: {
            Image(icon: .wifiOff)
          }
        } description: {
          Text("Its computer isn't connected. It shows again once it is.")
        }
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .deskGround()
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
    .toolbarVisibility(.hidden, for: .tabBar)
    .toolbarVisibility(.visible, for: .navigationBar)
    .toolbar {
      if let task = model.summary {
        ToolbarItem(placement: .principal) { title(task) }
        ToolbarItem(placement: .topBarTrailing) {
          PopButton {
            panelItems + [.line] + menuItems(task)
          } label: {
            PanelButtonLabel(dot: panelSummary.hasNew)
          }
          .accessibilityLabel("More")
        }
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .onAppear { onScreen = true }
    .onDisappear { onScreen = false }
    .navigationDestination(item: $panel) { item in
      TaskPanelPage(panel: item, model: model, session: stepSession)
    }
    .navigationDestination(item: $stepOpened) { opened in
      if let target = opened.hostId == host.id ? host : app.host(opened.hostId) {
        SessionScreen(model: target.session(opened.id)).environment(\.taskBelow, model.taskId)
      }
    }
    .sheet(item: $openedFile) { DeliveredFileSheet(host: host, path: $0.id) }
    .drawer(item: $picking) { target in pickSheet(target) }
    .drawer(item: $removal) { WorktreeRemovalSheet(question: $0) }
    .task { await model.start() }
    // Deleted while this is open, or only out of the lists: its computer knows which.
    .task(id: "\(sourceId ?? "")/\(host.state.isConnected)/\(isSourceListed)") {
      if let sourceId { await host.askForSession(sourceId) }
    }
    // The step's session is known only once the workflow has been read, after the worktree.
    .task(id: [worktree, stepSession?.id]) {
      guard let worktree, let sessionId = stepSession?.id else { return }
      await panelSummary.follow(host, projectPath: worktree, sessionId: sessionId)
    }
    .onChange(of: model.summary?.unread, initial: true) { _, unread in
      // Shown, it counts as read; marked unread here, it stays so.
      guard unread == true, !markedRead else { return }
      markedRead = true
      Task { await model.update(unread: false) }
    }
    .onChange(of: model.removed) { _, removed in
      if removed && model.view != nil { dismiss() }
    }
    .textAlert(
      "Rename", isPresented: $renaming, text: model.summary?.title ?? "", placeholder: "Title", confirm: "Rename"
    ) { title in
      let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, trimmed != model.summary?.title else { return }
      Task { await model.update(title: String(trimmed.prefix(120))) }
    }
    .modifier(WorkflowStop(task: model.summary, host: host, presented: $stopping))
    .alert(Text("Delete \u{201C}\(model.summary?.title ?? "")\u{201D}?"), isPresented: $deleting) {
      Button("Delete", role: .destructive) {
        Task { if await model.delete() { dismiss() } }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      if let branch = model.summary?.branch {
        Text("The task and its steps' sessions can't be restored. The branch \(branch) and its worktree stay.")
      } else {
        Text("The task and its steps' sessions can't be restored. Archive keeps them.")
      }
    }
    .alert(
      "Something went wrong",
      isPresented: Binding(get: { !model.removed && model.actionError != nil }, set: { _ in model.actionError = nil })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(model.actionError ?? "")
    }
  }

  private var actions: TaskActions {
    let hostId = host.id
    let taskRef = TaskRef(hostId: hostId, taskId: model.taskId)
    return TaskActions(
      openSession: { id in
        if id == sourceId, let session = source.session {
          app.returnToSource(session, on: host)
        } else if let target = app.stepHost(for: id, in: model.view, summary: model.summary, from: host) {
          stepOpened = StepOpened(hostId: target.id, id: id)
        } else {
          app.showComputerNotPaired()
        }
      },
      openDocument: { app.openDocument(of: taskRef, roundId: $0, toReview: model.view?.waitsForReview($0) == true) },
      openReview: { openReview($0) },
      pick: { picking = PickTarget(stepId: $0) },
      removeWorktree: { kept in
        removal = model.removal(of: kept) { app.toast = Toast(message: $0, action: String(localized: "OK")) {} }
      })
  }

  /// Opens the dock on this round's review, not on whatever else waits first.
  private func openReview(_ roundId: String) {
    let need = model.view.map(TaskDock.needs)?.first {
      if case .review(_, let id) = $0 { id == roundId } else { false }
    }
    guard let need else {
      Task { await model.stepChanged() }
      return
    }
    withAnimation(.snappy(duration: 0.3)) {
      dockNeed = TaskDockWords.key(need)
      docked = true
    }
  }

  // MARK: The conversation it came from

  private var sourceId: String? { model.summary?.from?.sessionId ?? model.view?.from?.sessionId }

  private var isSourceListed: Bool { sourceId.flatMap { host.summary($0) } != nil }

  private var source: WorkflowSource {
    model.summary.map { host.workflowSource(of: $0, view: model.view) } ?? .checking
  }

  private func lack(_ task: TaskSummary) -> WorkflowLack? {
    WorkflowLack(
      source, task: task, hasOutputs: model.view?.deliverables?.isEmpty == false, computer: host.displayName)
  }

  /// The left half: to the conversation, or to what became of it.
  private func goToSource() {
    let source = source
    if let session = source.session {
      app.returnToSource(session, on: host)
    } else if source.isLost {
      withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { lost = true }
    } else if source == .unknown {
      mend(.retry)
    }
  }

  private func mend(_ remedy: WorkflowLack.Remedy) {
    guard let task = model.summary, !mending else { return }
    switch remedy {
    case .restore:
      guard let session = source.session, let id = host.archivedRoot(of: session.id) else { return }
      mending = true
      Task {
        defer { mending = false }
        do {
          try await host.client.unarchive(id)
          app.returnToSource(session, on: host)
        } catch {
          model.actionError = host.words(for: error)
        }
      }
    case .reconnect: host.retry()
    case .carry: app.carryOn(task, model.view?.deliverables ?? [], on: host)
    case .start: app.startNewSession(NewSessionTarget(hostId: host.id, projectPath: task.projectPath))
    case .retry:
      guard let sourceId else { return }
      mending = true
      Task {
        await host.askForSession(sourceId)
        mending = false
      }
    }
  }

  // MARK: The page

  @ViewBuilder private func page(_ task: TaskSummary, _ view: TaskView?) -> some View {
    let needs: [TaskNeed] = host.isCutOff ? [] : view.map(TaskDock.needs) ?? []
    if lost, source.isLost, let gone = lack(task) {
      WorkflowLostSource(lack: gone) { mend(gone.remedy) }
        // It stands where the conversation would, on that page's ground.
        .background {
          ZStack {
            Palette.app
            ThemeBackgroundLayer(region: .thread, fallbackRegion: .window)
          }
          .ignoresSafeArea()
        }
    } else {
      ScrollViewReader { scroll in
        ScrollView {
          content(task, view)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.immediately)
        .onScrollPhaseChange { oldPhase, phase in
          if oldPhase != .interacting && phase == .interacting { keyboard.dismissKeyboard() }
          if phase == .idle { keyboard.reconcileIfNeeded() }
        }
        .onChange(of: answering(needs)) { _, step in
          guard let step else { return }
          withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
            scroll.scrollTo(TaskFlowAnchor(step: step), anchor: .top)
          }
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        KeyboardSafeBottomBar(observer: keyboard, fill: needs.isEmpty && !talks(task, view) ? nil : Palette.desk) {
          if let view {
            VStack(spacing: 0) {
              TaskLeftNotes(view: view, host: host)
              bottom(view, needs)
                .onChange(
                  of: !needs.isEmpty && panel == nil && stepOpened == nil && openedFile == nil && picking == nil
                    && removal == nil,
                  initial: true
                ) { _, visible in
                  NotificationsModel.shared.visibleTaskApprovals[approvalPage] =
                    visible ? TaskRef(hostId: host.id, taskId: model.taskId) : nil
                }
                .onDisappear { NotificationsModel.shared.visibleTaskApprovals[approvalPage] = nil }
                .modifier(holdsAnswers(view, !chart || docked ? needs : []))
            }
          }
        }
      }
      .ownKeyboardRoom()
      .yuyuScrollEdgeSoftTop()
      .background { KeyboardInsetAnchor(observer: keyboard).ignoresSafeArea() }
      // What waits is in front from the start; once put away it stays a pill until tapped.
      .onAppear {
        guard !met else { return }
        met = true
        docked = !needs.isEmpty
      }
      .onChange(of: needs.isEmpty) { _, empty in
        if empty { docked = false }
      }
    }
  }

  private func content(_ task: TaskSummary, _ view: TaskView?) -> some View {
    let away = host.isCutOff
    let source = source
    let missing = lack(task)
    let steps = rows(task, view)
    let clock: (Date) -> Date = { host.clock.hostTime($0) }
    let stops = task.status == .running && host.state.isConnected
    return TaskPage(
      task: task, origin: source.origin(task, view: view), request: source == .none ? view : nil, away: away,
      lack: missing,
      mending: mending || away && host.signal.isBusy,
      stand: WorkflowStand(task, view: view, source: source, away: away), steps: steps,
      charted: view != nil || host.state.isConnected, chart: $chart, unfolded: $unfolded, clock: clock,
      stop: stops ? { stopping = true } : nil, stopping: host.stoppingWorkflows.contains(task.id),
      mend: { if let missing { mend(missing.remedy) } }, pick: actions.pick, open: { open($0) }
    ) { row in
      if let view {
        WorkflowStepDetails(row: row, view: view, host: host, openSession: actions.openSession)
      }
    } canvas: {
      if let view {
        TaskFlowchart(view: view, steps: steps, source: source, clock: clock, actions: actions)
      } else {
        ProgressView().frame(maxWidth: .infinity, minHeight: 220)
      }
    } extra: {
      if let view { extra(view) }
    }
  }

  /// The dock comes up where the pill or the composer was, and turns to the next need by itself.
  private func holdsAnswers(_ view: TaskView, _ needs: [TaskNeed]) -> HoldsAnswers {
    let need = needs.isEmpty ? nil : needs[TaskDock.index(of: dockNeed, in: needs)]
    return HoldsAnswers(
      id: need.map(TaskDockWords.key), chosen: dockNeed,
      place: AnswersPlace(
        page: "\(host.id)/\(model.taskId)", onScreen: onScreen, live: host.state.isConnected,
        writing: keyboard.isVisible, keyboard: keyboard),
      answeredHere: { _ in false }, says: { need.map { TaskDockWords.title($0, view: view, host: host) } })
  }

  @ViewBuilder private func bottom(_ view: TaskView, _ needs: [TaskNeed]) -> some View {
    if let first = needs.first {
      if !chart || docked {
        TaskDock(view: view, model: model, actions: actions, shown: $dockNeed, fold: chart ? { fold() } : nil)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      } else {
        TaskWaitPill(title: TaskDockWords.title(first, view: view, host: host)) {
          withAnimation(.snappy(duration: 0.3)) {
            dockNeed = nil
            docked = true
          }
        }
        .padding(.bottom, 12)
      }
    } else if talks(view.summary, view) {
      WorkflowNoteBar(model: model, view: view) { show(step: $0) }
    }
  }

  /// The step the dock answers for, while it is open over the chart.
  private func answering(_ needs: [TaskNeed]) -> String? {
    guard chart, docked, !needs.isEmpty else { return nil }
    return needs[TaskDock.index(of: dockNeed, in: needs)].stepId
  }

  /// The step at work can be told something.
  private func talks(_ task: TaskSummary, _ view: TaskView?) -> Bool {
    task.status == .running && view != nil && host.state.isConnected
  }

  /// Unfolds a step's card, which shows what was just said to it.
  private func show(step: String) {
    withAnimation(reduceMotion ? nil : .snappy(duration: 0.28)) {
      chart = false
      unfolded = step
    }
  }

  private func fold() {
    withAnimation(.snappy(duration: 0.3)) { docked = false }
  }

  private func rows(_ task: TaskSummary, _ view: TaskView?) -> [WorkflowStepRow] {
    let changed = task.worktreePath != nil && (panelSummary.changedFiles ?? 0) > 0
    return task.steps.map {
      WorkflowStepRow($0, of: task, view: view, host: host, away: host.isCutOff, changed: changed)
    }
  }

  private func open(_ output: WorkflowStepRow.Output) {
    switch output {
    case .document(let round, _): actions.openDocument(round)
    case .changes: show(.changes)
    }
  }

  /// What belongs to no step: what it made besides the steps' documents, and what it left on the
  /// computer.
  @ViewBuilder private func extra(_ view: TaskView) -> some View {
    let shown = Set(view.workflow.steps.compactMap { view.lastRound(of: $0.id)?.document?.artifactId })
    let made = (view.deliverables ?? []).filter { item in
      if case .document(let id, _, _) = item { !shown.contains(id) } else { true }
    }
    let outputs = WorkflowOutput.list(made, branch: view.status == .running ? nil : view.branch, on: host)
    if !outputs.isEmpty {
      SectionTitle(text: Text("What it made", tableName: "Yuyu"), count: nil) {}
      WorkflowOutputRows(outputs: outputs, raised: true) { target in
        switch target {
        case .document(let id, _):
          if let round = view.rounds.last(where: { $0.document?.artifactId == id }) {
            actions.openDocument(round.id)
          } else {
            app.open(.artifact(hostId: host.id, id: id, sheet: nil))
          }
        case .file(let file): openedFile = file
        case .link(let url): openURL(url)
        }
      }
      .padding(.horizontal, 12)
      .task(id: made) {
        for case .pullRequest(let url) in made {
          if let reference = URL(string: url).flatMap(GitHubReference.init(link:)) { host.references.read(reference) }
        }
      }
    }
    if let kept = view.keptWorktrees, !kept.isEmpty {
      SectionTitle(text: TaskWords.kept(kept.count), count: nil) {}
      TaskKeptWorktrees(kept: kept, connected: host.state.isConnected, remove: actions.removeWorktree)
    }
    if view.unreadableRecordCount > 0 {
      Banner(tone: .warn, icon: .alert) {
        if view.unreadableRecordCount == 1 {
          Text("One task record couldn’t be read. Check the computer for pending items.", tableName: "Yuyu")
        } else {
          Text(
            "\(view.unreadableRecordCount) task records couldn’t be read. Check the computer for pending items.",
            tableName: "Yuyu")
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 14)
    }
  }

  // MARK: The picker

  private struct StepOpened: Identifiable, Hashable {
    let hostId: String
    let id: String
  }

  private struct PickTarget: Identifiable {
    let stepId: String
    var id: String { stepId }
  }

  @ViewBuilder private func pickSheet(_ target: PickTarget) -> some View {
    if let view = model.view, let step = view.workflow.steps.first(where: { $0.id == target.stepId }) {
      StepPickSheet(
        host: host, step: TaskWords.step(view, step.id), current: view.pins[step.id],
        autoNote: TaskWords.autoNote(view, step.id), reviews: [], taken: taken(view, step),
        title: Text("Pin for this task")
      ) { pick in
        let live = model.view ?? view
        let sent = phoneStepPick(
          pick,
          own: live.pins[step.id],
          workflow: WorkflowLibrary.of(host).entry(live.summary.workflowId)?.pins[step.id])
        Task { await model.pin(step.id, sent) }
      } footer: {
        PinEveryTaskRow(host: host, workflowId: view.summary.workflowId) {
          picking = nil
          app.open(.workflow(hostId: host.id, workflowId: view.summary.workflowId))
        }
      }
    }
  }

  /// The agents and models that did the steps `step` reviews, which it may not be.
  private func taken(_ view: TaskView, _ step: WorkflowStep) -> [StepPickSheet<PinEveryTaskRow>.Taken] {
    step.reviewOf.compactMap { id in
      guard let by = view.rounds.last(where: { $0.stepId == id && $0.by != nil })?.by else { return nil }
      return StepPickSheet<PinEveryTaskRow>.Taken(agentId: by.agentId, model: by.model, step: TaskWords.step(view, id))
    }
  }

  // MARK: The bar

  /// The two halves; a workflow that came from no conversation has its own name there.
  @ViewBuilder private func title(_ task: TaskSummary) -> some View {
    let source = source
    let room = CGFloat(
      SessionViewportLayout.titleWidth(
        containerWidth: width, hasBackButton: true, hasWaitingBadge: false, verticalBarEdge: nil))
    if source == .none || source == .checking && sourceId == nil {
      titleButton(task).disabled(!host.state.isConnected)
    } else if lost, source.isLost {
      WorkflowTabs(task: task, source: source, away: host.isCutOff, at: .source, leaves: false, room: room) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { lost = false }
      }
    } else {
      WorkflowTabs(
        task: task, source: source, away: host.isCutOff, at: .workflow, leaves: source.session != nil, room: room,
        menu: host.state.isConnected ? { menuItems(task) } : nil, go: goToSource)
    }
  }

  /// What can be done with the workflow: pin, mark unread and rename, then archive, and Stop
  /// while it runs or Delete once it ended.
  private func menuItems(_ task: TaskSummary) -> [PopItem] {
    let off = !host.state.isConnected
    let node = host.homeTree.first(where: { $0.task?.id == task.id })
    let currentPin = TaskPinTransition.effectiveScope(taskScope: task.effectivePinScope, originSessionScope: nil)
    let pinModel = PinMenuModel.build(
      PinMenuInput(
        kind: .task(scratch: node?.scratch ?? false), current: currentPin,
        showsComputerLevel: app.showsComputerLevel, supportsSidebarPins: host.supportsSidebarPins,
        computerName: host.displayName))
    return [
      PinPopMenuItems.item(
        model: pinModel, disabled: off,
        onPick: { app.pinTask(host, task, to: $0) },
        onUnpin: { app.pinTask(host, task, to: nil) }
      ),
      .row(
        task.unread ? String(localized: "Mark as read") : String(localized: "Mark as unread"),
        icon: task.unread ? .circle : .mailOpen, disabled: off
      ) { Task { await model.update(unread: !task.unread) } },
      .row(String(localized: "Rename…"), icon: .edit, disabled: off) { renaming = true },
      .line,
      .row(String(localized: "Archive"), icon: .archive, disabled: off) { archive(task) },
      task.status == .running
        ? .row(
          String(localized: "Stop workflow", table: "Yuyu"), icon: .stopCircle, danger: true,
          disabled: off || host.stoppingWorkflows.contains(task.id)
        ) { stopping = true }
        : .row(String(localized: "Delete…"), icon: .trash, danger: true, disabled: off) { deleting = true },
    ]
  }

  private func titleButton(_ task: TaskSummary) -> some View {
    PopButton {
      menuItems(task)
    } label: {
      VStack(spacing: 1) {
        HStack(spacing: 7) {
          TaskRing(states: task.ringStates(away: host.isCutOff), ended: task.endedEarly, size: 16, line: 2.4)
          Text(task.title).font(.headline).foregroundStyle(Palette.ink).lineLimit(1)
          Image(icon: .chevronDown)
            .font(Typography.icon(11))
            .foregroundStyle(.secondary)
            .frame(width: Typography.iconSpace(17), height: Typography.iconSpace(17))
            .background(Palette.selected, in: Circle())
        }
        Text(subtitle(task)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
      }
      .frame(maxWidth: 270)
      .modifier(TitleGround())
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(task.title))
    .accessibilityValue(Text(subtitle(task)))
    .accessibilityHint("Opens the task menu")
  }

  /// "Feature development · 2 of 6", or how it ended.
  private func subtitle(_ summary: TaskSummary) -> String {
    let progress: String? =
      summary.status == .running
      ? summary.at.map { _ in String(localized: "\(summary.workflowStepAt) of \(summary.steps.count)") }
      : TaskWords.ended(summary.status)
    return [TaskWords.workflow(model.view, summary), progress].compactMap(\.self).joined(separator: " · ")
  }

  private func archive(_ summary: TaskSummary) {
    let model = model
    let host = host
    let previousPin = summary.effectivePinScope
    Task {
      await model.update(archived: true)
      guard model.actionError == nil else { return }
      app.toast = Toast(message: String(localized: "Archived \u{201C}\(summary.title)\u{201D}")) {
        host.unarchiveTask(summary.id, restorePin: previousPin)
      }
      dismiss()
    }
  }

  // MARK: The panel

  /// The steps' session that works now, else the latest one: the panel's pages read the task's
  /// worktree through it.
  private var stepSession: SessionModel? {
    guard let view = model.view else { return nil }
    let local = view.rounds.filter { $0.sessionId != nil && $0.hostId == nil }
    let live = local.last { $0.state != .done && $0.state != .stopped }
    let id = (live ?? local.last)?.sessionId
    return id.map(host.session)
  }

  /// Where the task's steps work: its worktree, else its project.
  private var worktree: String? { model.summary.map { $0.worktreePath ?? $0.projectPath } }

  private func show(_ item: TaskPanel) {
    panel = item
    panelSummary.opened(item.sessionPanel)
  }

  /// What it works on: the files, the changes in them and the documents handed in.
  private var panelItems: [PopItem] {
    TaskPanel.allCases.map { item in
      .row(
        String(localized: item.name), icon: item.icon, value: panelValue(item),
        disabled: item != .documents && stepSession == nil
      ) { show(item) }
    }
  }

  private func panelValue(_ item: TaskPanel) -> String? {
    switch item {
    case .files: return worktree.map(SessionLocationInfo.lastPathComponent)
    case .changes:
      if panelSummary.insertions + panelSummary.deletions > 0 {
        return "+\(panelSummary.insertions) \u{2212}\(panelSummary.deletions)"
      }
      return panelSummary.changedFiles == 0 ? String(localized: "No changes") : nil
    case .documents:
      let count = TaskPanelPage.documents(model.view).count
      return count > 0 ? count.formatted() : nil
    }
  }
}
