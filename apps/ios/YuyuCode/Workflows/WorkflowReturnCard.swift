import SwiftUI
import YuyuKit

extension SessionModel {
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

struct WorkflowReturnCard: View {
  let model: SessionModel
  let task: TaskSummary
  let card: YuyuKit.WorkflowSuggestion
  @State private var view: TaskView?
  @State private var confirming = false
  @State private var busy = false
  @Environment(AppModel.self) private var app
  private var host: HostModel { model.host }
  private var blocked: Bool { !host.state.isConnected || model.summary?.archivedAt != nil || busy }
  private var delivery: TaskDeliveryEntry? {
    for item in model.entries.reversed() {
      if case .taskDelivery(let entry) = item, entry.taskId == task.id { return entry }
    }
    return nil
  }
  private var step: String { task.currentWorkflowStep?.name ?? task.title }
  private var outputs: [TaskDeliveryEntry.Deliverable]? { delivery?.deliverables ?? view?.deliverables }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        TaskRing(task: task, size: 19, line: 2)
        VStack(alignment: .leading, spacing: 3) {
          heading.font(.subheadline.weight(.semibold))
          Text(verbatim: task.title).lineLimit(2).font(.caption).foregroundStyle(.secondary)
        }
        Spacer()
        if task.status == .running {
          if task.needsYou || task.error { Text("Needs you", tableName: "Yuyu").foregroundStyle(.orange) }
          Text(verbatim: "\(task.at ?? 1)/\(task.steps.count)").monospacedDigit()
        }
      }
      if task.status == .running {
        Text(verbatim: step)
        HStack {
          Button {
            open()
          } label: {
            Text("Open")
          }
          Spacer()
          let immediate = task.canStopImmediately(outputs: view?.updatedAt == task.updatedAt ? view?.deliverables : nil)
          Button {
            if immediate {
              perform {
                let current = try await host.client.task(task.id)
                guard current.status == .running else { return }
                view = current
                guard current.summary.canStopImmediately(outputs: current.deliverables) else {
                  confirming = true
                  return
                }
                _ = try await host.client.cancelTask(task.id)
              }
            } else {
              confirming = true
            }
          } label: {
            if immediate {
              Text("Started by mistake? Stop", tableName: "Yuyu")
            } else {
              Text("Stop…", tableName: "Yuyu")
            }
          }.disabled(blocked)
        }
      } else {
        if task.status != .done {
          if (task.at ?? 1) <= 1 && outputs?.isEmpty == true {
            Text("Stopped right away. No outputs yet.", tableName: "Yuyu")
          } else {
            Text("Stopped at step \(task.at ?? 1) “\(step)”. All work is kept.", tableName: "Yuyu")
          }
        }
        if let conclusion = delivery?.conclusion ?? view?.rounds.last(where: { $0.note != nil })?.note {
          Text(verbatim: conclusion).lineLimit(3)
        } else if task.status == .done {
          Text("Completed \(task.steps.count) steps.", tableName: "Yuyu")
        }
        TaskDeliverableRows(deliverables: outputs ?? [], branch: task.branch, host: host, block: true) { id, _ in
          app.open(.artifact(hostId: host.id, id: id, sheet: nil))
        }
        HStack {
          if task.status == .done {
            Button {
              open()
            } label: {
              Text("View result", tableName: "Yuyu")
            }
            Spacer()
            Button {
              if model.draft.isEmpty { model.draft = String(localized: "What should I check next?", table: "Yuyu") }
            } label: {
              Text("Continue chatting", tableName: "Yuyu")
            }.disabled(blocked)
          } else {
            Button {
              open()
            } label: {
              Text("Open record", tableName: "Yuyu")
            }
            Spacer()
            Button {
              perform {
                try await SuggestionCards.of(host, session: model.id).answer(card, .reconsider, session: model.session)
              }
            } label: {
              Text("Start again", tableName: "Yuyu")
            }.disabled(blocked)
          }
        }
        if let delivery, let written = delivery.written {
          TaskDeliveryWritten(entry: delivery, written: written, model: model)
        }
        if delivery?.heldForUser == true && task.status == .done {
          Text("Nothing started automatically. Waiting for you.", tableName: "Yuyu").font(.caption).foregroundStyle(
            .secondary)
        }
      }
    }
    .font(.subheadline).buttonStyle(.borderless).padding(14)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 18))
    .modifier(WorkflowStop(task: task, host: host, presented: $confirming, inConversation: true))
    .task(id: "\(task.id)/\(task.updatedAt)/\(host.state.isConnected)") {
      guard host.state.isConnected, delivery == nil else { return }
      let latest = try? await host.client.task(task.id)
      if !Task.isCancelled { view = latest; if let latest { host.workflowSnapshots[task.id] = latest } }
    }
  }

  private var heading: Text {
    switch task.status {
    case .running: Text("Handed to workflow", tableName: "Yuyu")
    case .done: Text("Workflow returned", tableName: "Yuyu")
    case .dropped: Text("Workflow ended early", tableName: "Yuyu")
    default: Text("Workflow stopped", tableName: "Yuyu")
    }
  }

  private func open() { app.open(TaskRef(hostId: host.id, taskId: task.id)) }
  private func perform(_ action: @escaping @MainActor () async throws -> Void) {
    busy = true
    Task {
      defer { busy = false }
      do { try await action() } catch { host.actionError = host.words(for: error) }
    }
  }
}
