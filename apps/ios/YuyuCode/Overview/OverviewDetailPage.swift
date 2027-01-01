import SwiftUI
import YuyuKit

/// Pushed Overview detail page for a workflow task, session / Bot work item, or routine.
/// Fetches full detail (`tasks.get` / `sessions.outputs`) strictly on demand when opened.
struct OverviewDetailPage: View {
  let route: OverviewDetailRoute
  @Environment(AppModel.self) private var app

  var body: some View {
    // A new pairing may reuse the same route. Never carry over the previous computer's preview.
    OverviewDetailContent(route: route)
      .id(route)
      .id(app.host(route.hostId).map(ObjectIdentifier.init))
  }
}

private struct OverviewDetailContent: View {
  let route: OverviewDetailRoute

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  @State private var loadedTaskView: TaskView?
  @State private var selectedStepId: String?
  @State private var documentComments: [String: Int] = [:]
  @State private var busy = false
  @State private var inlineError: String?
  @State private var loadError: String?
  @State private var confirmingStopWorkflow = false
  @State private var pendingSendBack: TaskNeed?
  @State private var documentExcerpts: [String: String] = [:]
  @State private var loadingDocuments: Set<String> = []
  @State private var userScrolledWorkflow = false
  @State private var workflowVisibleBottom: CGFloat = 0
  @State private var waitingPanelBottom: CGFloat = 0
  @FocusState private var replyFocused: Bool

  var body: some View {
    Group {
      switch route {
      case .workflow(let hostId, let taskId):
        if let host = app.host(hostId) {
          workflowBody(host: host, taskId: taskId)
        } else {
          missingState
        }
      case .session(let hostId, let sessionId):
        if let host = app.host(hostId) {
          sessionBody(host: host, sessionId: sessionId)
        } else {
          missingState
        }
      case .routine(let hostId, let routineId):
        if let host = app.host(hostId) {
          routineBody(host: host, routineId: routineId)
        } else {
          missingState
        }
      }
    }
    .background(Palette.app.ignoresSafeArea())
    .yuyuScrollEdgeSoftTop()
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .task(id: detailLoadTrigger) {
      await loadDetailOnDemand()
    }
    .onChange(of: selectedStepId) { _, _ in pendingSendBack = nil }
    .onChange(of: loadedTaskView?.actionableNeeds()) { _, needs in
      if let pendingSendBack, needs?.contains(pendingSendBack) != true { self.pendingSendBack = nil }
    }
  }

  private var detailLoadTrigger: String {
    guard let host = app.host(route.hostId) else { return "\(route)" }
    let stamp: Double
    switch route {
    case .workflow(_, let id):
      // The lock covers this page without unmounting it. Retry a discarded read on unlock.
      guard !app.lock.locked, !app.lock.unlocking else { return "locked" }
      stamp = host.tasks[id]?.updatedAt ?? 0
    case .session(_, let id): stamp = host.summary(id)?.updatedAt ?? 0
    case .routine: stamp = 0
    }
    return "\(host.welcomeGeneration)|\(host.state.isConnected)|\(stamp)"
  }

  // MARK: - On-Demand Detail Fetch

  private func loadDetailOnDemand() async {
    loadError = nil
    switch route {
    case .workflow(let hostId, let taskId):
      guard !app.lock.locked, !app.lock.unlocking,
        let host = app.host(hostId), host.state.isConnected
      else { return }
      let generation = host.welcomeGeneration
      do {
        let view = try await host.client.task(taskId)
        guard !Task.isCancelled, app.host(hostId) === host, view.id == taskId,
          generation == host.welcomeGeneration, host.state.isConnected, !app.lock.locked, !app.lock.unlocking,
          view.summary.updatedAt >= (host.tasks[taskId]?.updatedAt ?? 0)
        else { return }
        loadedTaskView = view
        if selectedStepId == nil {
          selectedStepId = defaultStepId(in: view)
        }
        if view.summary.unread {
          _ = try? await host.client.updateTask(taskId, unread: false)
        }
      } catch {
        if !Task.isCancelled {
          loadError = host.words(for: error)
        }
      }
    case .session(let hostId, let sessionId):
      guard let host = app.host(hostId), host.state.isConnected else { return }
      let updatedAt = host.summary(sessionId)?.updatedAt ?? 0
      await app.overview.loadSessionOutputs(host: host, sessionId: sessionId, updatedAt: updatedAt)
      guard !Task.isCancelled, app.host(hostId) === host else { return }
      if host.summary(sessionId)?.attention == .unread {
        try? await host.client.markUnread(sessionId, unread: false)
      }
    case .routine(let hostId, _):
      guard let host = app.host(hostId), host.state.isConnected else { return }
      await app.requests.routines.load(host)
    }
  }

  private func defaultStepId(in view: TaskView) -> String? {
    for target in [StepState.needsYou, .running, .error] {
      if let match = view.steps.first(where: { $0.state == target }) {
        return match.id
      }
    }
    return view.steps.last?.id ?? view.workflow.steps.first?.id
  }

  // MARK: - Workflow Detail (Vertical Flowchart + Tappable Step Panel)

  private func workflowBody(host: HostModel, taskId: String) -> some View {
    let summary = host.tasks[taskId] ?? loadedTaskView?.summary
    let title = summary?.title ?? String(localized: "Workflow")
    let subtitle = workflowSubtitle(host: host, summary: summary)
    let activeStepId = selectedStepId ?? loadedTaskView.flatMap(defaultStepId)
    let activeStepWaits =
      loadedTaskView?.actionableNeeds().contains(where: { $0.stepId == activeStepId }) == true
    let activeDocKey: String = {
      guard let view = loadedTaskView, let stepId = activeStepId,
        let need = view.actionableNeeds().first(where: { $0.stepId == stepId }),
        case .review(_, let roundId) = need,
        let doc = view.rounds.first(where: { $0.id == roundId })?.document
      else { return "" }
      let k = "\(host.id)/\(doc.artifactId)@\(doc.version)"
      return "\(k)|\(documentExcerpts[k] != nil)"
    }()

    return ScrollViewReader { scrollProxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if let view = loadedTaskView {
            TaskLeftNotes(view: view, host: host)
            if !view.text.isEmpty {
              Text(verbatim: view.text)
                .font(Typography.scaled(16, relativeTo: .body))
                .foregroundStyle(Palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
            }

            OverviewVerticalFlowchart(
              view: view,
              host: host,
              selectedStepId: Binding(
                get: { activeStepId },
                set: { selectedStepId = $0 }
              )
            )

            if let stepId = activeStepId {
              VStack(spacing: 0) {
                workflowStepPanel(host: host, view: view, stepId: stepId)
                Color.clear
                  .frame(height: 12)
                  .id("overview-active-step-panel-bottom")
              }
              .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.frame(in: .scrollView).maxY
              } action: { _, maxY in
                waitingPanelBottom = maxY
              }
            }

            workflowPropertiesCard(host: host, summary: view.summary)

            if let deliverables = view.deliverables, !deliverables.isEmpty {
              workflowDeliverablesSection(host: host, taskId: taskId, deliverables: deliverables)
            }
          } else if let summary {
            if !summary.steps.isEmpty {
              OverviewMiniFlowchart(task: summary, host: host, mode: .expanded)
            }
            if !host.state.isConnected {
              Banner(tone: .warn, icon: .wifiOff) {
                Text("Reconnecting to \(host.displayName)")
              }
            } else if let loadError, !loadError.isEmpty {
              Banner(tone: .bad, icon: .alert) {
                HStack(spacing: 10) {
                  Text(verbatim: loadError).fixedSize(horizontal: false, vertical: true)
                  Spacer(minLength: 4)
                  Button("Retry") {
                    Task { await loadDetailOnDemand() }
                  }
                  .buttonStyle(.secondary)
                }
              }
            } else {
              ProgressView()
                .frame(maxWidth: .infinity)
                .padding(.vertical, 20)
            }
            workflowPropertiesCard(host: host, summary: summary)
          } else {
            if !host.state.isConnected {
              Banner(tone: .warn, icon: .wifiOff) {
                Text("Reconnecting to \(host.displayName)")
              }
            } else if let loadError, !loadError.isEmpty {
              Banner(tone: .bad, icon: .alert) {
                HStack(spacing: 10) {
                  Text(verbatim: loadError).fixedSize(horizontal: false, vertical: true)
                  Spacer(minLength: 4)
                  Button("Retry") {
                    Task { await loadDetailOnDemand() }
                  }
                  .buttonStyle(.secondary)
                }
              }
            } else {
              ProgressView()
                .frame(maxWidth: .infinity)
                .padding(.vertical, 36)
            }
          }

          if let inlineError, !inlineError.isEmpty {
            Banner(tone: .bad, icon: .alert) {
              Text(verbatim: inlineError).fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.horizontal, 20)
        .padding(.top, 14)
        .padding(.bottom, 32)
        .frame(maxWidth: 640, alignment: .leading)
        .frame(maxWidth: .infinity)
      }
      .onScrollGeometryChange(for: CGFloat.self) { geo in
        geo.containerSize.height - geo.contentInsets.bottom
      } action: { _, bottom in
        workflowVisibleBottom = bottom
      }
      .onScrollPhaseChange { _, newPhase in
        if newPhase == .interacting {
          userScrolledWorkflow = true
        }
      }
      .task(id: "\(activeStepId ?? "")|\(activeStepWaits)|\(activeDocKey)") {
        guard activeStepWaits, !userScrolledWorkflow else { return }
        // Let the flowchart and optional document excerpt finish laying out before measuring overlap.
        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled, !userScrolledWorkflow else { return }
        if workflowVisibleBottom <= 0 || waitingPanelBottom > workflowVisibleBottom - 2 {
          withAnimation(.snappy(duration: 0.28)) {
            scrollProxy.scrollTo("overview-active-step-panel-bottom", anchor: .bottom)
          }
        }
      }
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if let view = loadedTaskView {
        workflowFooter(host: host, view: view, selectedStepId: activeStepId)
      }
    }
    .yuyuNavigationTitle(
      Text(verbatim: title),
      subtitle: subtitle.isEmpty ? nil : Text(verbatim: subtitle),
      ground: Palette.app,
      subtitleTruncation: .tail
    )
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          app.open(TaskRef(hostId: host.id, taskId: taskId))
        } label: {
          Image(icon: .openLink)
            .frame(minWidth: 32, minHeight: 32)
        }
        .accessibilityLabel("Open task")
      }
    }
    .stopWorkflowAlert(
      isPresented: $confirmingStopWorkflow,
      prompt: loadedTaskView.map { WorkflowStopPrompt(view: $0) }
        ?? summary.map { WorkflowStopPrompt(summary: $0) }
        ?? WorkflowStopPrompt(title: title)
    ) {
      stopWorkflow(host: host, taskId: taskId)
    }
  }

  @ViewBuilder
  private func workflowStepPanel(host: HostModel, view: TaskView, stepId: String) -> some View {
    if let facts = TaskStepFacts(view, stepId) {
      let need = TaskDock.needs(view).first { $0.stepId == stepId }
      if facts.state == .needsYou, let need {
        workflowNeedCard(host: host, view: view, facts: facts, need: need)
          .holdsAnswers(
            host.stepKey(view.id, need), answeredHere: { _ in false },
            says: { TaskDockWords.title(need, view: view, host: host) }
          )
          .id(facts.round)
      } else {
        workflowStepInfoCard(host: host, view: view, facts: facts, stepId: stepId)
      }
    }
  }

  private func workflowNeedCard(
    host: HostModel,
    view: TaskView,
    facts: TaskStepFacts,
    need: TaskNeed
  ) -> some View {
    let stepName = TaskWords.step(view, facts.step.id)
    let key = host.stepKey(view.id, need)
    let connected = host.state.isConnected && !host.taskSends.contains(key) && view.summary.archivedAt == nil

    return VStack(alignment: .leading, spacing: 9) {
      HStack(spacing: 8) {
        Text("Needs you")
          .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
          .foregroundStyle(Palette.att)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(Palette.attTint, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        Text(stepName)
          .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
          .foregroundStyle(Palette.ink)
        if let ended = facts.round?.endedAt {
          let waitMs = max(60_000, host.clock.hostMs() - ended)
          Text("Waiting \(InboxTimeFormat.duration(waitMs))")
            .font(Typography.scaled(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .monospacedDigit()
        }
        Spacer(minLength: 0)
      }

      switch need {
      case .review(_, let roundId):
        let pendingKey = app.overviewStore.pendingWorkflowAnswerKey(
          hostId: host.id, taskId: view.summary.id, roundId: roundId)
        if let pending = app.overviewStore.pendingWorkflowAnswers[pendingKey] {
          pendingAnswerStatusRow(pending)
        } else {
          let round = view.rounds.first(where: { $0.id == roundId })
          let reviewTitle = round?.document?.title ?? String(localized: "Review \(stepName)")
          Text(verbatim: reviewTitle)
            .font(Typography.scaled(17.5, .semibold, relativeTo: .headline))
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)

          if let note = round?.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
            Text(verbatim: note)
              .font(Typography.scaled(14, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
          }

          if let round, let doc = round.document {
            let docKey = "\(host.id)/\(doc.artifactId)@\(doc.version)"
            let excerpt = documentExcerpts[docKey]
            let isLoading = loadingDocuments.contains(docKey)

            Button {
              app.open(
                .taskDocument(TaskRef(hostId: host.id, taskId: view.summary.id), roundId: roundId, toReview: true))
            } label: {
              VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                  Image(icon: .note).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
                  Text(verbatim: "\(doc.title), \(String(localized: "v\(doc.version)"))")
                    .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
                    .foregroundStyle(Palette.ink3)
                    .lineLimit(1)
                  Spacer(minLength: 0)
                  Image(icon: .external).font(Typography.icon(12)).foregroundStyle(Palette.ink3)
                }

                if let excerpt, !excerpt.isEmpty {
                  Text(verbatim: excerpt)
                    .font(Typography.scaled(13.5, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink)
                    .lineSpacing(2)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                } else if isLoading {
                  HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text("Loading document preview…")
                      .font(Typography.scaled(13, relativeTo: .footnote))
                      .foregroundStyle(Palette.ink3)
                  }
                }
              }
              .padding(.horizontal, 12)
              .padding(.vertical, 10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(RowPressStyle())
            .task(id: docKey) {
              await loadDocumentExcerpt(host: host, document: doc, key: docKey)
            }
            .task(id: docKey) {
              if let threads = try? await host.client.artifactComments(doc.artifactId), !Task.isCancelled {
                documentComments[docKey] = threads.count { !$0.isResolved }
              }
            }
            if let comments = documentComments[docKey], comments > 0 {
              Text("^[Your \(comments) comment](inflect: true) on the document goes back with a send back")
                .font(Typography.scaled(14, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
            }
          }

          if let round { TaskHandedFiles(round: round, host: host) }

          let openFullDoc: (() -> Void)? =
            round?.document != nil
            ? {
              app.open(
                .taskDocument(TaskRef(hostId: host.id, taskId: view.summary.id), roundId: roundId, toReview: true))
            }
            : nil

          ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
              if let openFullDoc {
                Button(action: openFullDoc) {
                  HStack(spacing: 5) {
                    Image(icon: .note).font(Typography.icon(15))
                    Text("Read full document")
                      .font(Typography.scaled(14.5, .medium, relativeTo: .footnote))
                      .lineLimit(1)
                  }
                  .foregroundStyle(Palette.ink2)
                  .frame(minHeight: 44)
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Spacer(minLength: 4)
              }

              Button {
                submitAnswer(host: host, view: view, need: need, answer: .review(approve: false))
              } label: {
                Text("Send back…")
                  .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                  .foregroundStyle(Palette.ink)
                  .lineLimit(1)
                  .padding(.horizontal, openFullDoc != nil ? 16 : 0)
                  .frame(maxWidth: openFullDoc == nil ? .infinity : nil, minHeight: 44)
                  .background(Palette.subtle, in: Capsule())
              }
              .buttonStyle(.plain)
              .disabled(!connected || busy)

              Button {
                submitAnswer(host: host, view: view, need: need, answer: .review(approve: true))
              } label: {
                Text("Approve")
                  .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
                  .foregroundStyle(Palette.primaryInk)
                  .lineLimit(1)
                  .padding(.horizontal, openFullDoc != nil ? 20 : 0)
                  .frame(maxWidth: openFullDoc == nil ? .infinity : nil, minHeight: 44)
                  .background(Palette.primaryBg, in: Capsule())
              }
              .buttonStyle(.plain)
              .disabled(!connected || busy)
            }

            VStack(alignment: .leading, spacing: 10) {
              if let openFullDoc {
                Button(action: openFullDoc) {
                  HStack(spacing: 6) {
                    Image(icon: .note).font(Typography.icon(15))
                    Text("Read full document")
                      .font(Typography.scaled(14.5, .medium, relativeTo: .footnote))
                  }
                  .foregroundStyle(Palette.ink2)
                  .frame(minHeight: 44)
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
              }

              HStack(spacing: 10) {
                Button {
                  submitAnswer(host: host, view: view, need: need, answer: .review(approve: false))
                } label: {
                  Text("Send back…")
                    .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(Palette.subtle, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!connected || busy)

                Button {
                  submitAnswer(host: host, view: view, need: need, answer: .review(approve: true))
                } label: {
                  Text("Approve")
                    .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
                    .foregroundStyle(Palette.primaryInk)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(Palette.primaryBg, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!connected || busy)
              }
            }
          }
        }

      case .person(_, let roundId):
        let pendingKey = app.overviewStore.pendingWorkflowAnswerKey(
          hostId: host.id, taskId: view.summary.id, roundId: roundId)
        if let pending = app.overviewStore.pendingWorkflowAnswers[pendingKey] {
          pendingAnswerStatusRow(pending)
        } else {
          Text("Choose the outcome for \(stepName)")
            .font(Typography.scaled(17, .semibold, relativeTo: .headline))
            .foregroundStyle(Palette.ink)

          if let question = TaskWords.question(view, facts.step) {
            Text(verbatim: question).foregroundStyle(Palette.ink2)
          }
          VStack(spacing: 8) {
            ForEach(facts.step.outcomes, id: \.name) { outcome in
              Button {
                submitAnswer(host: host, view: view, need: need, answer: .outcome(outcome.name))
              } label: {
                HStack {
                  Text(verbatim: outcome.name)
                    .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                  Spacer(minLength: 0)
                  Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
              }
              .buttonStyle(RowPressStyle())
              .disabled(!connected || busy)
            }
          }
        }

      case .asking(_, _, let sessionId, _):
        Text("This step is waiting for your answer in its session.")
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
        Button("Open step session") {
          if let target = app.stepHost(for: sessionId, in: view, summary: view.summary, from: host) {
            app.open(SessionRef(hostId: target.id, sessionId: sessionId), regular: splitCanDockColumns)
          } else {
            app.showComputerNotPaired()
          }
        }
        .buttonStyle(.primary)

      default:
        Text("Open the task to handle this step.")
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
        Button("Open task") {
          app.open(TaskRef(hostId: host.id, taskId: view.summary.id))
        }
        .buttonStyle(.primary)
      }
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .strokeBorder(Palette.attDot.opacity(0.55), lineWidth: 1.2)
    )
  }

  private func workflowStepInfoCard(
    host: HostModel,
    view: TaskView,
    facts: TaskStepFacts,
    stepId: String
  ) -> some View {
    let stepName = TaskWords.step(view, stepId)
    let isTodo = facts.state == .notReached || facts.state == .waiting

    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 7) {
        Text(stepName)
          .font(Typography.scaled(16, .semibold, relativeTo: .headline))
          .foregroundStyle(Palette.ink)
        if let round = facts.round, round.n > 1 {
          Text("Round \(round.n)")
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
        }
        Spacer(minLength: 4)
        if !isTodo, let pick = facts.pick {
          AgentMark(pick.agentId, size: 15)
          Text(verbatim: host.agentName(pick.agentId))
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(Palette.ink2)
        }
        if let round = facts.round, let dur = TaskWords.short(round, now: host.clock.hostTime(.now)) {
          Text(verbatim: dur)
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .monospacedDigit()
        }
      }

      if let sentBack = facts.round?.sentBack {
        let senderName = sentBack.by == "person" ? String(localized: "You") : TaskWords.step(view, sentBack.stepId)
        let reasonText = sentBack.note ?? sentBack.outcome ?? String(localized: "Changes requested")
        HStack(alignment: .top, spacing: 7) {
          Image(icon: .undo).font(Typography.icon(14)).foregroundStyle(Palette.warning).padding(.top, 2)
          Text("\(senderName) sent back: \(reasonText)")
            .font(Typography.scaled(14, relativeTo: .footnote))
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.warningTint, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
      }

      Text(stepDescription(view: view, facts: facts))
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .foregroundStyle(isTodo ? Palette.ink2 : Palette.ink)
        .fixedSize(horizontal: false, vertical: true)

      if !isTodo {
        HStack(spacing: 8) {
          if let round = facts.round, let doc = round.document {
            Button {
              app.open(
                .taskDocument(TaskRef(hostId: host.id, taskId: view.summary.id), roundId: round.id, toReview: false))
            } label: {
              HStack(spacing: 5) {
                Image(icon: .note).font(Typography.icon(14)).foregroundStyle(Palette.ink2)
                Text(verbatim: doc.title)
                  .font(Typography.scaled(14, .medium, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink)
                  .lineLimit(1)
              }
              .padding(.horizontal, 12)
              .frame(minHeight: 44)
              .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.75))
            }
            .buttonStyle(.plain)
          }

          if let sessionId = facts.round?.sessionId {
            Button {
              if let target = app.stepHost(
                otherHostId: facts.round?.hostId ?? view.otherHost(of: sessionId), from: host)
              {
                app.open(SessionRef(hostId: target.id, sessionId: sessionId), regular: splitCanDockColumns)
              } else {
                app.showComputerNotPaired()
              }
            } label: {
              HStack(spacing: 5) {
                Image(icon: .chat).font(Typography.icon(14)).foregroundStyle(Palette.ink2)
                Text("Open step session")
                  .font(Typography.scaled(14, .medium, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink)
              }
              .padding(.horizontal, 12)
              .frame(minHeight: 44)
              .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.75))
            }
            .buttonStyle(.plain)
          }
        }
      }
    }
    .padding(14)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private func stepDescription(view: TaskView, facts: TaskStepFacts) -> String {
    if let note = facts.round?.note, !note.isEmpty { return note }
    switch facts.state {
    case .done: return String(localized: "Completed.")
    case .running: return String(localized: "Currently running.")
    case .needsYou: return String(localized: "Waiting for you.")
    case .error: return String(localized: "Stopped with an error.")
    case .waiting, .notReached, .unknown:
      if view.summary.status == .cancelled {
        return String(localized: "Not reached before this workflow was stopped.")
      }
      return facts.step.youReview
        ? String(localized: "Starts once earlier steps finish, then waits for your review.")
        : String(localized: "Starts once earlier steps finish.")
    }
  }

  private func workflowPropertiesCard(host: HostModel, summary: TaskSummary) -> some View {
    let whereText = [
      summary.projectPath.isEmpty ? String(localized: "No project") : host.projectName(summary.projectPath),
      host.displayName,
    ].joined(separator: ", ")

    return VStack(spacing: 8) {
      propRow(label: String(localized: "Workflow"), icon: .workflow, value: summary.shownWorkflowName)
      propRow(label: String(localized: "Where"), icon: .folder, value: whereText)
      propRow(
        label: String(localized: "Started"),
        icon: .clock,
        value: InboxTimeFormat.messageTime(host.clock.local(summary.createdAt))
      )
    }
    .padding(14)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
  }

  private func workflowDeliverablesSection(
    host: HostModel,
    taskId: String,
    deliverables: [TaskDeliveryEntry.Deliverable]
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Deliverables")
        .font(Typography.scaled(16, .semibold, relativeTo: .headline))
        .foregroundStyle(Palette.ink)
      VStack(spacing: 0) {
        ForEach(Array(deliverables.enumerated()), id: \.offset) { idx, item in
          if idx > 0 { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 44) }
          deliverableRow(host: host, item: item)
        }
      }
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
    }
  }

  @ViewBuilder
  private func deliverableRow(host: HostModel, item: TaskDeliveryEntry.Deliverable) -> some View {
    switch item {
    case .pullRequest(let url):
      Button {
        if let parsed = URL(string: url) { openURL(parsed) }
      } label: {
        deliverableRowContent(icon: .pr, title: String(localized: "Pull request"), subtitle: url)
      }
      .buttonStyle(RowPressStyle())
    case .document(let artifactId, let version, let title):
      Button {
        app.open(.artifact(hostId: host.id, id: artifactId, sheet: nil))
      } label: {
        deliverableRowContent(icon: .note, title: title, subtitle: String(localized: "Artifact, v\(version)"))
      }
      .buttonStyle(RowPressStyle())
    case .file(let title, let detail, let path):
      deliverableRowContent(icon: .file, title: title, subtitle: detail ?? path)
    case .link(let title, let detail, let url):
      Button {
        if let parsed = URL(string: url) { openURL(parsed) }
      } label: {
        deliverableRowContent(icon: .globe, title: title, subtitle: detail ?? url)
      }
      .buttonStyle(RowPressStyle())
    }
  }

  private func deliverableRowContent(icon: ImageResource, title: String, subtitle: String) -> some View {
    HStack(spacing: 12) {
      Image(icon: icon)
        .font(Typography.icon(18))
        .foregroundStyle(Palette.ink2)
        .frame(width: 20)
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: title)
          .font(Typography.scaled(15.5, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        if !subtitle.isEmpty {
          Text(verbatim: subtitle)
            .font(Typography.scaled(13, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 52)
    .contentShape(Rectangle())
  }

  @ViewBuilder
  private func workflowFooter(host: HostModel, view: TaskView, selectedStepId: String?) -> some View {
    if view.summary.status == .running, view.summary.archivedAt == nil {
      let need = TaskDock.needs(view).first { candidate in
        guard candidate.stepId == selectedStepId else { return false }
        switch candidate {
        case .person, .review: return true
        default: return false
        }
      }
      let step = need.map { host.stepKey(view.id, $0) }
      let note = host.workflowNote("overview/task/\(view.id)")
      let draft = step.map { host.stepDraft($0) } ?? Binding(get: { note.text }, set: { note.text = $0 })
      let back = need != nil && pendingSendBack == need
      let stepLabel = selectedStepId.map { TaskWords.step(view, $0) }
      let placeholder: String =
        if back {
          String(localized: "Say why you’re sending it back…")
        } else {
          stepLabel.map { String(localized: "Add a note for \u{201C}\($0)\u{201D}…") }
            ?? String(localized: "Add a note…")
        }
      let reserved = step.map { host.taskSends.contains($0) } ?? note.sending
      detailFooterBar(
        placeholder: placeholder, draft: draft,
        connected: host.state.isConnected && !reserved,
        showStop: true,
        onSend: { _ in
          if back, let need {
            submitAnswer(host: host, view: view, need: need, answer: .review(approve: false))
          } else {
            sendTaskNote(host: host, view: view, step: step, draft: draft, note: note)
          }
        },
        onStop: { confirmingStopWorkflow = true }
      )
      .disabled(reserved)
      .task(id: noteCheckId(note, host: host)) {
        if host.state.isConnected { await note.check(with: host.client) }
      }
      .holdsAnswers(back ? step : nil, answeredHere: { _ in false }, says: { nil })
    }
  }

  @ViewBuilder
  private func pendingAnswerStatusRow(_ pending: DeferredWorkflowAnswerCoordinator.PendingEntry) -> some View {
    HStack(spacing: 10) {
      if pending.phase == .sending {
        ProgressView().controlSize(.small)
        Text("Sending…")
          .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
      } else {
        Image(icon: .clock)
          .font(Typography.icon(16, .medium))
          .foregroundStyle(Palette.ink2)
        Text(verbatim: pending.waitingMessage)
          .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 4)
      if pending.phase == .waiting {
        Button {
          app.overviewStore.undoPendingWorkflowAnswer(key: pending.key)
        } label: {
          Text("Undo")
            .font(Typography.scaled(14, .semibold, relativeTo: .footnote))
            .foregroundStyle(Palette.att)
            .padding(.horizontal, 14)
            .frame(minHeight: 36)
            .background(Palette.attTint, in: Capsule())
        }
        .buttonStyle(.plain)
      }
    }
    .padding(.vertical, 4)
  }

  private func loadDocumentExcerpt(host: HostModel, document: HandedDocument, key: String) async {
    guard documentExcerpts[key] == nil, !loadingDocuments.contains(key), host.state.isConnected else { return }
    loadingDocuments.insert(key)
    defer { loadingDocuments.remove(key) }
    do {
      let content = try await host.client.readArtifact(document.artifactId, version: document.version)
      guard content.type?.name == ArtifactTypeName.document.rawValue else { return }
      let bytes = try await host.client.artifactFile(
        document.artifactId, version: document.version, path: ArtifactTypeName.document.entry)
      let markdown = String(decoding: bytes, as: UTF8.self)
      if let excerpt = OverviewDocumentExcerpt.extract(markdown: markdown, title: document.title) {
        documentExcerpts[key] = excerpt
      }
    } catch {
      // Leave preview absent and keep the card tappable to open the full document.
    }
  }

  private func submitAnswer(
    host: HostModel, view: TaskView, need: TaskNeed, answer: OverviewStore.WorkflowAnswer
  ) {
    let key = host.stepKey(view.id, need)
    guard !busy, !host.taskSends.contains(key), host.state.isConnected, app.host(host.id) === host,
      selectedStepId == need.stepId, loadedTaskView == view
    else { return }
    let draft = host.stepDraft(key).wrappedValue
    if case .review(false) = answer, case .review(_, let roundId) = need,
      draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      let doc = view.rounds.first(where: { $0.id == roundId })?.document
      let comments = doc.flatMap { documentComments["\(host.id)/\($0.artifactId)@\($0.version)"] } ?? 0
      if comments == 0 {
        pendingSendBack = need
        replyFocused = true
        return
      }
    }
    let owner = app.account.pairingAccount
    let generation = host.welcomeGeneration
    busy = true
    Task { @MainActor in
      defer { busy = false }
      let scheduled = await app.overviewStore.scheduleWorkflowAnswer(
        host: host, view: view, need: need, answer: answer, draft: draft, in: app,
        owner: owner, generation: generation,
        currentView: { selectedStepId == need.stepId ? loadedTaskView : nil },
        onComplete: { updated in applyTask(updated, host: host) },
        onError: { inlineError = $0 })
      guard scheduled else { return }
      inlineError = nil
      pendingSendBack = nil
      replyFocused = false
    }
  }

  private func applyTask(_ updated: TaskView, host: HostModel) {
    guard app.host(host.id) === host, route == .workflow(hostId: host.id, taskId: updated.id),
      updated.summary.updatedAt >= (host.tasks[updated.id]?.updatedAt ?? 0)
    else { return }
    loadedTaskView = updated
    host.applyTaskSummary(updated.summary)
  }

  private func noteCheckId(_ note: WorkflowNote, host: HostModel) -> String {
    "\(ObjectIdentifier(note))/\(note.unsure?.requestId ?? "")/\(note.sending)/\(host.state.isConnected)"
  }

  private func sendTaskNote(
    host: HostModel, view: TaskView, step: String?, draft: Binding<String>, note: WorkflowNote
  ) {
    let text = draft.wrappedValue
    guard let words = text.noteValue, !busy, app.host(host.id) === host, host.state.isConnected else { return }
    if let step, !host.taskSends.insert(step).inserted { return }
    let owner = app.account.pairingAccount
    let generation = host.welcomeGeneration
    busy = true
    inlineError = nil
    Task { @MainActor in
      defer {
        if let step { host.taskSends.remove(step) }
        busy = false
      }
      @MainActor func send(_ words: String, _ requestId: String) async throws {
        guard !Task.isCancelled, owner.isCurrent, generation == host.welcomeGeneration,
          app.host(host.id) === host, !app.lock.locked, !app.lock.unlocking
        else { throw CancellationError() }
        let updated = try await host.client.addTaskNote(view.id, text: words, requestId: requestId)
        guard owner.isCurrent, updated.id == view.id else { throw CancellationError() }
        applyTask(updated, host: host)
      }
      do {
        if let step {
          // A waiting round uses the same draft as the task and document pages. A late receipt
          // clears only the text this send took, even if the user switched steps in the meantime.
          let current = try await host.client.task(view.id)
          guard current.id == view.id, current.workflow == view.workflow,
            TaskDock.needs(current).contains(where: { host.stepKey(view.id, $0) == step })
          else { inlineError = HostModel.stepHandled; return }
          let sent: @MainActor () -> Void = { [weak host] in
            if owner.isCurrent, host?.taskDrafts[step] == text { host?.taskDrafts[step] = nil }
          }
          try await SendOnce.shared(
            from: "overview-note/\(step)", on: host.id, to: view.id, sent: words, client: host.client,
            arrived: sent, send: { try await send(words, $0) })
          sent()
        } else {
          guard note.text == text else { return }
          try await note.send(through: host.client, to: { view.id }, run: send)
        }
      } catch {
        inlineError = PendingSend.mayHaveArrived(error) ? host.unsureWords : host.words(for: error)
      }
    }
  }

  private func stopWorkflow(host: HostModel, taskId: String) {
    guard !busy, let summary = loadedTaskView?.summary, summary.id == taskId else { return }
    busy = true
    Task { @MainActor in
      defer { busy = false }
      inlineError = await app.overviewStore.stopWorkflow(summary, on: host, in: app)
      if inlineError == nil { await loadDetailOnDemand() }
    }
  }

  private func workflowSubtitle(host: HostModel, summary: TaskSummary?) -> String {
    let project = summary.flatMap { $0.projectPath.isEmpty ? nil : host.projectName($0.projectPath) }
    return [project, host.displayName].compactMap { $0 }.joined(separator: ", ")
  }

  // MARK: - Session / Bot Work Detail (Approval, Disconnected Resume, Steps, Deliverables)

  private func sessionBody(host: HostModel, sessionId: String) -> some View {
    let summary = host.summary(sessionId)
    let title = summary?.shownTitle ?? String(localized: "Session")
    let project = summary.flatMap { $0.scratch || $0.projectPath.isEmpty ? nil : host.projectName($0.projectPath) }
    let subtitle = [project, host.displayName].compactMap { $0 }.joined(separator: ", ")
    let archived = host.isArchived(sessionId) || host.archivedProject(for: summary) != nil
    let waitingNeed =
      archived
      ? nil
      : app.requests.items(in: app, on: [host]).first {
        $0.host === host && $0.sessionId == sessionId
      }
    let outputs = app.overview.outputs(hostId: host.id, sessionId: sessionId)
    let isDisconnected = summary?.interrupted != nil

    return ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        if let desc = summary?.description, !desc.isEmpty {
          Text(verbatim: desc)
            .font(Typography.scaled(16, relativeTo: .body))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
        }

        // Waiting request card (reuses NeedBody directly to preserve all security & Face ID rules).
        if let need = waitingNeed {
          VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
              Text("Needs you")
                .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
                .foregroundStyle(Palette.att)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Palette.attTint, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
              Spacer(minLength: 0)
            }
            OverviewRequestBody(item: need, openBelow: true) {
              app.openSessionOrBotChat(sessionId, on: host, summary: summary, regular: splitCanDockColumns)
            }
            .holdsAnswers(ofCards: [need.reviewKey(in: app.requests)], asks: app.requests.asks)
            .id(need.reviewKey(in: app.requests))
          }
          .padding(16)
          .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .strokeBorder(Palette.attDot.opacity(0.55), lineWidth: 1.2)
          )
        } else if isDisconnected, let summary, app.overviewStore.canReply(summary, on: host) {
          // Disconnected resume card.
          VStack(alignment: .leading, spacing: 8) {
            Text("Overview status: Interrupted")
              .font(Typography.scaled(17, .semibold, relativeTo: .headline))
              .foregroundStyle(Palette.ink)
            Text("Everything done so far is saved. Resume to pick up where it left off.")
              .font(Typography.scaled(14.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
              .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
              Spacer(minLength: 0)
              Button {
                guard app.host(host.id) === host, host.summary(sessionId)?.matchesOverviewTurn(summary) == true
                else { return }
                app.archive(host, summary)
                dismiss()
              } label: {
                Text("Archive")
                  .font(Typography.scaled(15, .medium, relativeTo: .callout))
                  .foregroundStyle(Palette.ink)
                  .padding(.horizontal, 16)
                  .frame(height: 44)
                  .background(Palette.subtle, in: Capsule())
              }
              .buttonStyle(.plain)

              Button {
                resumeSession(host: host, summary: summary)
              } label: {
                HStack(spacing: 6) {
                  Image(icon: .play).font(Typography.icon(15))
                  Text("Resume")
                    .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
                }
                .foregroundStyle(Palette.primaryInk)
                .padding(.horizontal, 18)
                .frame(height: 44)
                .background(Palette.primaryBg, in: Capsule())
              }
              .buttonStyle(.plain)
              .disabled(!host.state.isConnected || busy)
            }
            .padding(.top, 4)
          }
          .padding(16)
          .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.75))
        } else if let reply = outputs?.reply?.trimmingCharacters(in: .whitespacesAndNewlines), !reply.isEmpty {
          Text(verbatim: reply)
            .font(Typography.scaled(16, relativeTo: .body))
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
        }

        if let summary {
          sessionPropertiesCard(host: host, summary: summary, waiting: waitingNeed != nil)
        }

        if let plan = summary?.plan, plan.total > 0 {
          sessionPlanSection(plan: plan, waiting: waitingNeed != nil)
        }

        if let summary {
          sessionLinksCard(host: host, summary: summary)
        }

        if let inlineError, !inlineError.isEmpty {
          Banner(tone: .bad, icon: .alert) {
            Text(verbatim: inlineError).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      .padding(.horizontal, 20)
      .padding(.top, 14)
      .padding(.bottom, 32)
      .frame(maxWidth: 640, alignment: .leading)
      .frame(maxWidth: .infinity)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if let project = host.archivedProject(for: summary) {
        ArchivedProjectBar(host: host, project: project)
      } else if host.isArchived(sessionId) {
        ReadOnlyBar(message: Text("Archived. You can only read it.", tableName: "Yuyu")) {
          Button {
            if app.host(host.id) === host { host.unarchive(sessionId) }
          } label: {
            Text("Restore", tableName: "Yuyu")
          }
          .disabled(!host.state.isConnected)
        }
      } else if let summary, app.overviewStore.canReply(summary, on: host) {
        sessionFooter(host: host, summary: summary, waiting: waitingNeed)
      }
    }
    .yuyuNavigationTitle(
      Text(verbatim: title),
      subtitle: subtitle.isEmpty ? nil : Text(verbatim: subtitle),
      ground: Palette.app,
      subtitleTruncation: .tail
    )
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          app.openSessionOrBotChat(sessionId, on: host, summary: summary, regular: splitCanDockColumns)
        } label: {
          Image(icon: .chat)
            .frame(minWidth: 32, minHeight: 32)
        }
        .accessibilityLabel("Open session")
      }
    }
  }

  private func sessionPropertiesCard(host: HostModel, summary: SessionSummary, waiting: Bool) -> some View {
    let statusText: String =
      if waiting {
        if let plan = summary.plan, plan.total > 0 {
          String(localized: "Stopped at step \(min(plan.total, plan.done + 1)) of \(plan.total)")
        } else {
          String(localized: "Waiting for you")
        }
      } else if summary.interrupted != nil {
        String(localized: "Overview status: Interrupted", defaultValue: "Interrupted")
      } else if summary.working {
        String(localized: "Running")
      } else {
        String(localized: "Done")
      }

    let whereText = [
      summary.scratch || summary.projectPath.isEmpty
        ? String(localized: "No project") : host.projectName(summary.projectPath),
      host.displayName,
    ].joined(separator: ", ")

    return VStack(spacing: 8) {
      propRow(
        label: String(localized: "Status"), icon: waiting ? .userCheck : (summary.interrupted != nil ? .pause : .clock),
        value: statusText)
      HStack(spacing: 10) {
        Text("Agent")
          .font(Typography.scaled(14, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .frame(width: 66, alignment: .leading)
        AgentMark(summary.agentId, size: 16)
        Text(
          verbatim: SessionActorLabel.resolve(
            resolvedBotName: summary.bot.flatMap { app.resolveBot(for: $0, fallbackHost: host)?.bot.name },
            recordedBotName: summary.bot?.botName,
            agentName: host.agentName(summary.agentId)
          )
        )
          .font(Typography.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        Spacer(minLength: 0)
      }
      propRow(label: String(localized: "Where"), icon: .folder, value: whereText)
      propRow(
        label: String(localized: "Started"),
        icon: .clock,
        value: InboxTimeFormat.messageTime(host.clock.local(summary.createdAt))
      )
    }
    .padding(14)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
  }

  private func sessionPlanSection(plan: PlanProgress, waiting: Bool) -> some View {
    let stepNum = min(
      plan.total, max(plan.done + (plan.done < plan.total ? 1 : 0), (plan.current?.index ?? plan.done) + 1))
    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("Steps")
          .font(Typography.scaled(16, .semibold, relativeTo: .headline))
          .foregroundStyle(Palette.ink)
        Text("Step \(stepNum) of \(plan.total)")
          .font(Typography.scaled(14, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .monospacedDigit()
      }

      VStack(alignment: .leading, spacing: 10) {
        if let last = plan.lastCompleted?.text, !last.isEmpty {
          HStack(spacing: 10) {
            Image(icon: .check).font(Typography.icon(15, .semibold)).foregroundStyle(Palette.success)
            Text(verbatim: last)
              .font(Typography.scaled(15, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
          }
        }
        if let current = plan.current?.text, !current.isEmpty {
          HStack(spacing: 10) {
            if waiting {
              Image(icon: .clock).font(Typography.icon(14)).foregroundStyle(Palette.att)
            } else {
              DotMatrix(size: 13, tint: Palette.ink2, live: true)
            }
            Text(verbatim: current)
              .font(Typography.scaled(15.5, .semibold, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink)
          }
        }
      }
      .padding(14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
  }

  private func sessionLinksCard(host: HostModel, summary: SessionSummary) -> some View {
    VStack(spacing: 0) {
      if let pr = summary.pr {
        Button {
          if let url = URL(string: pr.url) { openURL(url) }
        } label: {
          HStack(spacing: 12) {
            Image(icon: .pr).font(Typography.icon(19)).foregroundStyle(Palette.ghOpen)
            VStack(alignment: .leading, spacing: 1) {
              Text("Pull request #\(pr.number)")
                .font(Typography.scaled(15.5, .medium, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink)
              Text(verbatim: pr.state.capitalized)
                .font(Typography.scaled(13.5, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.ink3)
          }
          .padding(.horizontal, 14)
          .frame(minHeight: 56)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 46)
      }

      Button {
        app.openSessionOrBotChat(summary.id, on: host, summary: summary, regular: splitCanDockColumns)
      } label: {
        HStack(spacing: 12) {
          Image(icon: .chat).font(Typography.icon(19)).foregroundStyle(Palette.ink2)
          VStack(alignment: .leading, spacing: 1) {
            Text("Full session")
              .font(Typography.scaled(15.5, .medium, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink)
            Text(verbatim: summary.branch ?? host.displayName)
              .font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.ink3)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
      }
      .buttonStyle(RowPressStyle())
    }
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.75))
  }

  private func resumeSession(host: HostModel, summary: SessionSummary) {
    guard !busy else { return }
    busy = true
    Task { @MainActor in
      defer { busy = false }
      inlineError = await app.overviewStore.resumeSession(summary, on: host, in: app)
    }
  }

  private func sessionFooter(host: HostModel, summary: SessionSummary, waiting: NeedItem?) -> some View {
    let placeholder: String =
      if waiting != nil {
        String(localized: "Or tell it to do something else…")
      } else if summary.interrupted != nil {
        String(localized: "Say something to continue…")
      } else if summary.working {
        String(localized: "Add a note without interrupting…")
      } else {
        String(localized: "Reply to continue…")
      }
    let note = host.workflowNote("overview/session/\(summary.id)")
    let draft = Binding(get: { note.text }, set: { note.text = $0 })
    let request = waiting?.ask(app.requests.asks)
    return detailFooterBar(
      placeholder: placeholder, draft: draft,
      connected: host.state.isConnected && !note.sending,
      showStop: summary.working,
      onSend: { _ in sendSessionReply(host: host, summary: summary, note: note, request: request) },
      onStop: {
        Task { inlineError = await app.overviewStore.stopSession(summary, on: host, in: app) }
      }
    )
    .task(id: noteCheckId(note, host: host)) {
      if host.state.isConnected { await note.check(with: host.client) }
    }
  }

  private func sendSessionReply(host: HostModel, summary: SessionSummary, note: WorkflowNote, request: OpenRequest?) {
    guard note.ready, !busy, app.host(host.id) === host, host.state.isConnected else { return }
    let owner = app.account.pairingAccount
    let generation = host.welcomeGeneration
    let text = note.text
    busy = true
    inlineError = nil
    Task { @MainActor in
      defer { busy = false }
      do {
        guard note.text == text else { return }
        try await note.send(through: host.client) {
          summary.id
        } run: { words, requestId in
          guard !Task.isCancelled, owner.isCurrent, generation == host.welcomeGeneration,
            app.host(host.id) === host, !app.lock.locked, !app.lock.unlocking,
            let current = host.summary(summary.id), current.createdAt == summary.createdAt,
            app.overviewStore.canReply(current, on: host),
            request.map({ app.requests.asks.ask(host, summary.id, entryId: $0.id) == $0 }) ?? true
          else {
            throw HostRequestError(
              code: "conflict",
              message: String(
                localized: "This session changed. Check its latest status before trying again.", table: "Yuyu"))
          }
          _ = try await host.client.queue(summary.id, content: [.text(words)], requestId: requestId)
        }
      } catch {
        inlineError = PendingSend.mayHaveArrived(error) ? host.unsureWords : host.words(for: error)
      }
    }
  }

  // MARK: - Routine Detail

  private func routineBody(host: HostModel, routineId: String) -> some View {
    let routine = app.requests.routines.routine(host.id, routineId)
    let title = routine?.name ?? String(localized: "Routine")

    return ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        if let routine {
          if let err = routine.lastRun?.error?.message, !err.isEmpty {
            Banner(tone: .bad, icon: .alert) {
              Text(verbatim: err).fixedSize(horizontal: false, vertical: true)
            }
          }
          propRow(label: String(localized: "Computer"), icon: .laptop, value: host.displayName)
            .padding(14)
            .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))

          Button("Open routine") {
            app.open(.routine(hostId: host.id, routineId: routine.id))
          }
          .buttonStyle(.primary)
        } else {
          missingState
        }
      }
      .padding(20)
      .frame(maxWidth: 640, alignment: .leading)
      .frame(maxWidth: .infinity)
    }
    .yuyuNavigationTitle(
      Text(verbatim: title),
      subtitle: Text(verbatim: "\(String(localized: "Routine")), \(host.displayName)"),
      ground: Palette.app,
      subtitleTruncation: .tail
    )
  }

  // MARK: - Shared Helpers

  private func propRow(label: String, icon: ImageResource, value: String) -> some View {
    HStack(spacing: 10) {
      Text(verbatim: label)
        .font(Typography.scaled(14, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)
        .frame(width: 66, alignment: .leading)
      Image(icon: icon).font(Typography.icon(15)).foregroundStyle(Palette.ink2)
      Text(verbatim: value)
        .font(Typography.scaled(14.5, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink)
        .lineLimit(1)
      Spacer(minLength: 0)
    }
  }

  private func detailFooterBar(
    placeholder: String,
    draft: Binding<String>,
    connected: Bool,
    showStop: Bool,
    onSend: @escaping (String) -> Void,
    onStop: @escaping () -> Void
  ) -> some View {
    let trimmed = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let canSend = !trimmed.isEmpty && connected && !busy

    return HStack(spacing: 8) {
      HStack(spacing: 8) {
        TextField(placeholder, text: draft)
          .font(Typography.scaled(16.5, relativeTo: .body, maximumPointSize: 22))
          .foregroundStyle(Palette.ink)
          .focused($replyFocused)
          .submitLabel(.send)
          .onSubmit {
            if canSend { onSend(trimmed) }
          }

        Button {
          if canSend { onSend(trimmed) }
        } label: {
          Image(icon: .send)
            .font(Typography.icon(17, .medium))
            .foregroundStyle(canSend ? Palette.primaryInk : Palette.faint)
            .frame(width: 36, height: 36)
            .background(canSend ? Palette.primaryBg : Palette.hover, in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(!canSend)
        .accessibilityLabel("Send")
      }
      .padding(.leading, 18)
      .padding(.trailing, 6)
      .frame(height: 48)
      .yuyuGlass(in: Capsule(), interactive: true, fallback: .surface)

      if showStop {
        Button(action: onStop) {
          Text("Stop")
            .font(Typography.scaled(16, .medium, relativeTo: .callout, maximumPointSize: 20))
            .foregroundStyle(Palette.danger)
            .lineLimit(1)
            .padding(.horizontal, 18)
            .frame(minHeight: 48)
            .background(Palette.dangerTint, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!connected || busy)
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 14)
    .padding(.bottom, 10)
    .background {
      LinearGradient(
        stops: [
          .init(color: Palette.app.opacity(0), location: 0),
          .init(color: Palette.app.opacity(0.92), location: 0.34),
          .init(color: Palette.app, location: 1),
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .ignoresSafeArea(edges: .bottom)
      .allowsHitTesting(false)
    }
    .frame(maxWidth: 640)
    .frame(maxWidth: .infinity)
  }

  private var missingState: some View {
    ContentUnavailableView("Not found", image: .eyeOff)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
