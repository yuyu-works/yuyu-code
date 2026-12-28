import SwiftUI
import YuyuKit

extension SessionModel {
  /// The suggestion's card in this conversation already shows how its workflow ended.
  func displaysWorkflowCard(_ taskId: String) -> Bool {
    guard host.tasks[taskId]?.from?.sessionId == id else { return false }
    let cards = SuggestionCards.of(host, session: id)
    return entries.contains { item in
      guard case .tool(let tool) = item, let key = SuggestionCards.cardId(of: tool), let card = cards.card(key),
        case .started(let run, _) = card.answer
      else { return false }
      return run == taskId
    }
  }
}

/// What a conversation knows of a workflow it handed work to: from the lists, from the workflow
/// itself, or, once that is gone, from the entry its result left in the conversation.
struct WorkflowReturn {
  enum Standing { case running, stopped, dropped, done }

  var standing: Standing
  var title: String
  var states: [StepState] = []
  /// The step it is at or stopped at, by number and name.
  var at = 1
  /// The furthest step that started.
  var reached = 1
  var total: Int
  var step: String?
  var waits = false
  var stuck = false
  var endedAt: Double?
  var took: Double?
  var conclusion: String?
  /// What it made; nil while that is not known.
  var outputs: [WorkflowOutput]?
  /// Nothing goes on by itself with the result.
  var held = false
  /// Its result is in this conversation.
  var delivered = false

  init(_ task: TaskSummary, view: TaskView?, delivery: TaskDeliveryEntry?, host: HostModel?, away: Bool = false) {
    standing =
      switch task.status {
      case .running, .unknown: .running
      case .cancelled: .stopped
      case .dropped: .dropped
      case .done: .done
      }
    title = task.title
    states = task.ringStates(away: away)
    at = task.workflowStepAt
    reached = task.at ?? 1
    total = task.steps.count
    step = task.currentWorkflowStep.map { WorkflowWords.step($0, of: view) }
    waits = task.needsYou
    stuck = task.error
    endedAt = task.endedAt ?? (task.status == .running ? nil : task.updatedAt)
    took = delivery?.durationMs ?? task.endedAt.map { $0 - task.createdAt }
    conclusion = WorkflowWords.firstLine(delivery?.conclusion) ?? WorkflowWords.conclusion(view)
    outputs = (delivery?.deliverables ?? view?.deliverables).map {
      WorkflowOutput.list($0, branch: $0.isEmpty ? nil : task.branch, on: host)
    }
    held = delivery?.heldForUser == true
    delivered = delivery != nil
  }

  /// The workflow itself is gone, or in no list here.
  init(_ delivery: TaskDeliveryEntry, host: HostModel?) {
    standing =
      switch delivery.status {
      case .done: .done
      case .dropped: .dropped
      case .cancelled: .stopped
      }
    title = delivery.title
    at = delivery.steps
    reached = delivery.steps
    total = delivery.steps
    states = Array(repeating: standing == .done ? .done : .notReached, count: max(delivery.steps, 1))
    took = delivery.durationMs
    conclusion = WorkflowWords.firstLine(delivery.conclusion)
    outputs = WorkflowOutput.list(delivery.deliverables, branch: nil, on: host)
    held = delivery.heldForUser == true
    delivered = true
  }

  /// False when it was stopped before anything came of it. One that ran for longer, or nobody
  /// knows how long, may have changed files without handing anything in.
  var left: Bool {
    guard standing == .stopped, reached <= 1, outputs?.isEmpty == true, let took else { return true }
    return took >= 120_000
  }
}

/// What a tap on that card asks for.
enum WorkflowReturnAct { case open, stop, restart, result, chat, output(WorkflowOutput.Target) }

/// The card a conversation keeps of the workflow it handed work to: at work, stopped with what it
/// made, or back with its result. It starts no turn, and the conversation goes on beside it.
struct WorkflowReturnFace<Extra: View>: View {
  let run: WorkflowReturn
  var away = false
  /// This conversation is archived, so nothing comes back to it.
  var archived = false
  /// Nothing was made yet, so it stops without a question.
  var quick = false
  /// There is a suggestion to go back to.
  var restarts = true
  var blocked = false
  let act: (WorkflowReturnAct) -> Void
  @ViewBuilder var extra: Extra

  var body: some View {
    Group {
      switch run.standing {
      case .running: running
      case .stopped, .dropped: ended
      case .done:
        if archived, !run.delivered {
          WorkflowCard(
            Text("Workflow done", tableName: "Yuyu"),
            detail: Text("Restore this conversation to get the result", tableName: "Yuyu")
          ) {
            ring
          }
        } else {
          returned
        }
      }
    }
    .accessibilityElement(children: .contain)
  }

  private var ring: some View {
    TaskRing(states: run.states, ended: run.standing == .stopped || run.standing == .dropped, size: 16.5, line: 2.1)
  }

  private var running: some View {
    WorkflowCard(Text("Handed to workflow", tableName: "Yuyu"), detail: Text(verbatim: run.title)) {
      ring
    } end: {
      ViewThatFits(in: .horizontal) {
        WorkflowPill { progress(named: true) }
        WorkflowPill { progress(named: false) }
      }
    } content: {
      if !away {
        HStack(spacing: 12) {
          if !archived {
            Button {
              act(.stop)
            } label: {
              if quick {
                Text("Started by mistake? Stop", tableName: "Yuyu")
              } else {
                Text("Stop…", tableName: "Yuyu")
              }
            }
            .buttonStyle(WorkflowTextButtonStyle(quiet: true))
            .disabled(blocked)
          }
          Spacer(minLength: 0)
          Button {
            act(.open)
          } label: {
            WorkflowGoLabel(title: Text("Open"))
          }
          .buttonStyle(WorkflowTextButtonStyle())
        }
        .padding(.top, 10)
        .padding(.bottom, -8)
      }
    }
  }

  @ViewBuilder private func progress(named: Bool) -> some View {
    let at = "\(run.at)/\(run.total)"
    if away {
      Text("Was at \(at)", tableName: "Yuyu")
    } else if run.stuck {
      Text("\(Text("Stuck")) \(at)").foregroundStyle(Palette.danger)
    } else if run.waits {
      Text("\(Text("Needs you")) \(at)").foregroundStyle(Palette.att)
    } else {
      DotMatrix(size: 12)
      Text(verbatim: named ? "\(run.step ?? "") \(at)" : at)
    }
  }

  private var ended: some View {
    WorkflowCard(
      run.standing == .dropped
        ? Text("Workflow ended early", tableName: "Yuyu") : Text("Workflow stopped", tableName: "Yuyu"),
      detail: run.left ? stoppedAt : Text("Stopped right away. Nothing was made.", tableName: "Yuyu")
    ) {
      ring
    } content: {
      if run.left {
        said(
          run.standing == .dropped && run.conclusion != nil
            ? Text(verbatim: run.conclusion ?? "")
            : Text("Everything made is kept, and you can keep chatting here.", tableName: "Yuyu")
        )
        .padding(.top, 11)
        rows
        WorkflowAnswers {
          Button {
            act(.open)
          } label: {
            Text("Open record", tableName: "Yuyu")
          }
          if restarts {
            Button {
              act(.restart)
            } label: {
              Text("Start again", tableName: "Yuyu")
            }
            .disabled(blocked)
          }
        }
        .buttonStyle(.secondary(.thread, fill: true))
        .padding(.top, 14)
      } else if restarts {
        Button {
          act(.restart)
        } label: {
          Text("Start again", tableName: "Yuyu")
        }
        .buttonStyle(WorkflowTextButtonStyle())
        .disabled(blocked)
        .padding(.top, 10)
        .padding(.bottom, -8)
      }
    }
  }

  /// Such as: Stopped at step 2, Implement, Just now.
  private var stoppedAt: Text {
    let place =
      if let step = run.step {
        Text("Stopped at step \(run.at), “\(step)”", tableName: "Yuyu")
      } else {
        Text("Stopped at step \(run.at)", tableName: "Yuyu")
      }
    guard let endedAt = run.endedAt else { return place }
    return Text("\(place) \u{00B7} \(WorkflowWords.moment(endedAt))")
  }

  private var returned: some View {
    WorkflowCard(
      Text("Workflow returned", tableName: "Yuyu"),
      detail: run.took.map { Text("Took \(WorkflowWords.took($0))", tableName: "Yuyu") }
    ) {
      ring
    } content: {
      Text(verbatim: run.title)
        .threadFont(16, .semibold, relativeTo: .callout)
        .foregroundStyle(Palette.ink)
        .lines(22, of: 16)
        .padding(.top, 12)
      said(
        run.conclusion.map { Text(verbatim: $0) } ?? Text("Completed \(run.total) steps.", tableName: "Yuyu")
      )
      .padding(.top, 3)
      rows
      WorkflowAnswers {
        Button {
          act(.chat)
        } label: {
          Text("Continue chatting", tableName: "Yuyu")
        }
        .buttonStyle(.secondary(.thread, fill: true))
        .disabled(blocked)
        Button {
          act(.result)
        } label: {
          Text("View result", tableName: "Yuyu")
        }
        .buttonStyle(.primary(.thread, fill: true))
      }
      .padding(.top, 14)
      if run.held {
        Text("Nothing else starts until you say so", tableName: "Yuyu")
          .threadFont(13, relativeTo: .footnote)
          .foregroundStyle(Palette.ink3)
          .lines(18, of: 13)
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
          .padding(.top, 11)
      }
      extra
    }
  }

  private func said(_ words: Text) -> some View {
    words
      .threadFont(15.5, relativeTo: .callout)
      .foregroundStyle(Palette.ink)
      .lineLimit(6)
      .fixedSize(horizontal: false, vertical: true)
      .lines(23, of: 15.5)
  }

  @ViewBuilder private var rows: some View {
    if let outputs = run.outputs, !outputs.isEmpty {
      WorkflowOutputRows(outputs: outputs) { act(.output($0)) }.padding(.top, 12)
    }
  }
}

extension WorkflowReturnFace where Extra == EmptyView {
  init(
    run: WorkflowReturn, away: Bool = false, archived: Bool = false, quick: Bool = false, restarts: Bool = true,
    blocked: Bool = false, act: @escaping (WorkflowReturnAct) -> Void
  ) {
    self.init(
      run: run, away: away, archived: archived, quick: quick, restarts: restarts, blocked: blocked, act: act
    ) {
      EmptyView()
    }
  }
}

/// The card of one workflow in its conversation, kept current with the computer.
struct WorkflowReturnCard: View {
  let model: SessionModel
  let taskId: String
  /// The suggestion it started from, to go back to.
  var card: YuyuKit.WorkflowSuggestion?
  /// The entry its result left, when the card stands at that.
  var entry: TaskDeliveryEntry?
  @State private var openedFile: WorkflowOutput.File?
  @State private var view: TaskView?
  @State private var confirming = false
  @State private var busy = false
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL

  private var host: HostModel { model.host }
  private var task: TaskSummary? { host.tasks[taskId] }
  private var archived: Bool { model.summary?.archivedAt != nil || host.isArchived(model.id) }
  private var connected: Bool { host.state.isConnected }
  private var delivery: TaskDeliveryEntry? {
    if let entry { return entry }
    for item in model.entries.reversed() {
      if case .taskDelivery(let entry) = item, entry.taskId == taskId { return entry }
    }
    return nil
  }

  var body: some View {
    let delivery = delivery
    let seen = view ?? host.workflowSnapshots[taskId]
    let run: WorkflowReturn? =
      if let task { WorkflowReturn(task, view: seen, delivery: delivery, host: host, away: host.isCutOff) } else {
        delivery.map { WorkflowReturn($0, host: host) }
      }
    if let run {
      WorkflowReturnFace(
        run: run, away: host.isCutOff, archived: archived,
        quick: connected && seen?.updatedAt == task?.updatedAt && seen?.canStopImmediately == true,
        restarts: card != nil,
        blocked: !connected || archived || busy || host.stoppingWorkflows.contains(taskId), act: act
      ) {
        if let delivery, let written = delivery.written {
          TaskDeliveryWritten(entry: delivery, written: written, model: model).padding(.top, 14)
        }
      }
      .sheet(item: $openedFile) { DeliveredFileSheet(host: host, path: $0.id) }
      .modifier(WorkflowStop(task: task, host: host, presented: $confirming, inConversation: true))
      .task(id: "\(task?.updatedAt ?? 0)/\(connected)") { await read(delivery) }
      .task(id: delivery?.deliverables ?? seen?.deliverables ?? []) {
        for case .pullRequest(let url) in delivery?.deliverables ?? seen?.deliverables ?? [] {
          if let reference = URL(string: url).flatMap(GitHubReference.init(link:)) { host.references.read(reference) }
        }
      }
    }
  }

  private func read(_ delivery: TaskDeliveryEntry?) async {
    guard connected, delivery == nil, task != nil else { return }
    guard let latest = try? await host.client.task(taskId), !Task.isCancelled else { return }
    view = latest
    host.workflowSnapshots[taskId] = latest
  }

  private func act(_ act: WorkflowReturnAct) {
    switch act {
    case .open: openTask()
    case .stop: stop()
    case .restart:
      guard let card else { return }
      perform {
        try await SuggestionCards.of(host, session: model.id).answer(card, .reconsider, session: model.session)
      }
    case .result:
      let made = delivery?.deliverables ?? view?.deliverables ?? []
      for case .document(let id, _, _) in made { return app.open(.artifact(hostId: host.id, id: id, sheet: nil)) }
      openTask()
    case .chat:
      if model.draft.isEmpty {
        model.prefill(String(localized: "What should I check next?", table: "Yuyu"))
      } else {
        model.focusComposer = true
      }
    case .output(.document(let id, _)): app.open(.artifact(hostId: host.id, id: id, sheet: nil))
    case .output(.file(let file)): openedFile = file
    case .output(.link(let url)): openURL(url)
    }
  }

  private func openTask() { app.open(TaskRef(hostId: host.id, taskId: taskId)) }

  private func stop() {
    let seen = view ?? host.workflowSnapshots[taskId]
    guard seen?.updatedAt == task?.updatedAt, seen?.canStopImmediately == true else { return confirming = true }
    perform {
      // The first step may have made something since the card was drawn.
      let current = try await host.client.task(taskId)
      view = current
      guard current.summary.status == .running, current.from?.sessionId == model.id else { return }
      guard current.canStopImmediately else { return confirming = true }
      _ = try await host.stopWorkflow(taskId)
    }
  }

  private func perform(_ action: @escaping @MainActor () async throws -> Void) {
    busy = true
    Task {
      defer { busy = false }
      do { try await action() } catch { host.actionError = host.words(for: error) }
    }
  }
}
