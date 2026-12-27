import SwiftUI
import YuyuKit

/// The workflow the agent wrote for the task, which worked: its steps, Save as my workflow until
/// the library has it, and Publish to the Marketplace, which the agent prepares in a card of its
/// own.
struct TaskDeliveryWritten: View {
  let entry: TaskDeliveryEntry
  let written: TaskDeliveryEntry.Written
  let model: SessionModel
  @State private var task: TaskPageModel?
  @State private var saved = false
  @State private var busy = false
  @State private var failure: String?

  private var host: HostModel { model.host }
  private var agent: String { host.agentName(written.agentId) }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("\(agent) wrote this workflow for this task, and it worked:")
        .threadFont(14, relativeTo: .callout)
        .foregroundStyle(Palette.threadText)
        .lineSpacing(2)
      if let view = task?.view {
        WorkflowSteps(workflow: view.workflow, agentId: written.agentId)
      } else {
        RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Palette.subtle).frame(height: 81)
      }
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) { buttons }
        VStack(alignment: .leading, spacing: 8) { buttons }
      }
      .buttonStyle(.secondary(.small))
      .padding(.top, 1)
      if host.canPublishToMarket, publishWaits {
        Text("\(agent) is making it general first; publishing waits for you in its card.")
          .threadFont(13, relativeTo: .footnote)
          .foregroundStyle(Palette.threadFaint)
      }
      if let failure {
        Text(failure).threadFont(13, relativeTo: .footnote).foregroundStyle(Palette.danger)
      }
    }
    .padding(.top, 11)
    .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 0.5) }
    .padding(.top, 4)
    .task(id: host.state.isConnected) { await host.refreshMarketAccount() }
    .task(id: entry.taskId) {
      let model = TaskPageModel(host: host, taskId: entry.taskId)
      task = model
      await model.start()
    }
    .task(id: task?.view?.workflowHash) {
      // Saved already when the library holds the same workflow.
      guard let hash = task?.view?.workflowHash, let library = try? await host.client.workflows() else { return }
      saved = library.contains { $0.hash == hash }
    }
  }

  @ViewBuilder private var buttons: some View {
    Button {
      run(save: true)
    } label: {
      Label {
        Text(saved ? "In my workflows" : "Save as my workflow")
      } icon: {
        Image(icon: saved ? .check : .bookmark)
      }
    }
    .disabled(saved || busy)
    if host.canPublishToMarket {
      Button {
        run(save: false)
      } label: {
        Label {
          Text("Publish to the Marketplace")
        } icon: {
          Image(icon: .marketplace)
        }
      }
      .disabled(busy)
    }
  }

  private func run(save: Bool) {
    busy = true
    failure = nil
    Task {
      do {
        if save {
          _ = try await host.client.saveTaskWorkflow(entry.taskId)
          saved = true
        } else {
          try await host.client.publishTaskWorkflow(entry.taskId)
        }
      } catch {
        failure = error.localizedDescription
      }
      busy = false
    }
  }

  /// The publish the user last asked for still waits: no publishing card came after the block,
  /// or the latest one is unanswered.
  private var publishWaits: Bool {
    guard entry.publishAsked != nil, case let entries = model.entries,
      let at = entries.firstIndex(where: { $0.id == entry.id })
    else { return false }
    for case .marketPublish(let card) in entries[(at + 1)...].reversed() { return card.outcome == nil }
    return true
  }
}
