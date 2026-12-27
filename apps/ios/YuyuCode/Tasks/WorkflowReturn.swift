import SwiftUI
import YuyuKit

extension AppModel {
  func returnToSource(_ source: SessionSummary, on host: HostModel) {
    let ref = SessionRef(hostId: host.id, sessionId: source.id)
    if isDirectlyBelowCurrent(.session(ref)) { goBack() } else { open(ref) }
  }
}

struct WorkflowTabs: View {
  let task: TaskSummary
  let source: SessionSummary?
  let onWorkflow: Bool
  let switchPage: () -> Void

  var body: some View {
    Picker(selection: Binding(get: { onWorkflow }, set: { if $0 != onWorkflow { switchPage() } })) {
      Text(verbatim: source?.shownTitle ?? String(localized: "Original conversation", table: "Yuyu"))
        .lineLimit(1).tag(false)
      Text(verbatim: label).lineLimit(1).tag(true)
    } label: {
      Text("Workflow", tableName: "Yuyu")
    }
    .pickerStyle(.segmented)
    .frame(maxWidth: 290)
    .disabled(source == nil)
  }

  private var label: String {
    let workflow = String(localized: "Workflow", table: "Yuyu")
    if task.status != .running { return workflow }
    let progress = "\(task.at ?? 1)/\(task.steps.count)"
    return (task.needsYou || task.error ? String(localized: "Needs you", table: "Yuyu") : workflow) + " " + progress
  }
}

struct WorkflowStop: ViewModifier {
  let task: TaskSummary?
  let host: HostModel
  @Binding var presented: Bool
  var inConversation = false
  @Environment(AppModel.self) private var app

  private var source: SessionSummary? { task?.from.flatMap { host.summary($0.sessionId) } }
  private func back() {
    if !inConversation, let source { app.returnToSource(source, on: host) }
  }

  func body(content: Content) -> some View {
    content.alert(Text("Stop this workflow?", tableName: "Yuyu"), isPresented: $presented) {
      Button(role: .destructive) {
        guard let task, host.state.isConnected, task.status == .running else { return }
        Task {
          do { _ = try await host.client.cancelTask(task.id); back() } catch {
            host.actionError = host.words(for: error)
          }
        }
      } label: {
        Text("Stop workflow", tableName: "Yuyu")
      }
      if source != nil {
        Button {
          back()
        } label: {
          Text("Keep running and return to chat", tableName: "Yuyu")
        }
      }
      Button("Keep running", role: .cancel) {}
    } message: {
      if let task, let source {
        let step = task.currentWorkflowStep?.name ?? task.title
        Text(
          "“\(step)” will stop here. All work is kept. “\(source.shownTitle)” is unaffected. You’ll return there.",
          tableName: "Yuyu")
      } else {
        Text("The steps at work stop. Their sessions, the task's worktree and its branch stay.")
      }
    }
  }
}

struct WorkflowSourceNotice: View {
  let view: TaskView
  let host: HostModel
  @Environment(AppModel.self) private var app
  @State private var missing = false
  @State private var restored: SessionSummary?
  private var source: SessionSummary? { view.from.flatMap { host.summary($0.sessionId) } ?? restored }

  var body: some View {
    Group {
      if !host.state.isConnected {
        Text("\(host.displayName) is offline. Showing the last connected view.", tableName: "Yuyu")
      } else if let source, source.archivedAt != nil {
        HStack {
          Text("Original conversation archived. Restore it to receive the result.", tableName: "Yuyu")
          Button {
            Task {
              do { try await host.client.unarchive(source.id); app.returnToSource(source, on: host) } catch {
                host.actionError = host.words(for: error)
              }
            }
          } label: {
            Text("Restore", tableName: "Yuyu")
          }
        }
      } else if source == nil && (!view.hasSourceRecord || missing) {
        VStack(alignment: .leading) {
          if missing {
            Text("Original conversation deleted", tableName: "Yuyu")
          } else {
            Text("No source recorded", tableName: "Yuyu")
          }
          Button {
            carry()
          } label: {
            Text("Start a new conversation with the outputs", tableName: "Yuyu")
          }
        }
      }
    }
    .font(.callout).padding(.horizontal, 12)
    .task(id: "\(view.id)/\(host.state.isConnected)/\(view.from.flatMap{host.summary($0.sessionId)} != nil)") {
      guard host.state.isConnected, let id = view.from?.sessionId, host.summary(id) == nil else { return }
      do {
        let found = try await host.client.session(id)
        guard !Task.isCancelled else { return }
        restored = found
        missing = found == nil
      } catch { if !Task.isCancelled { host.actionError = host.words(for: error) } }
    }
  }

  private func carry() {
    var lines = [
      String(localized: "Use the results of “\(view.title)” to list what still needs checking.", table: "Yuyu")
    ]
    for item in view.deliverables ?? [] {
      switch item {
      case .pullRequest(let url): lines.append(url)
      case .document(let id, _, let title): lines.append("\(title) (artifact_id: \(id))")
      case .file(let title, _, let path): lines.append("\(title) — \(path)")
      case .link(let title, _, let url): lines.append("\(title) — \(url)")
      }
    }
    lines.append("get_task: \(view.id)")
    app.startNewSession(
      NewSessionTarget(hostId: host.id, projectPath: view.projectPath, draft: lines.joined(separator: "\n")))
  }
}
