import SwiftUI
import YuyuKit

/// The line that floats over a workflow at work, to tell its step something.
struct WorkflowNoteField: View {
  let placeholder: LocalizedStringResource
  /// Whom it reaches, for someone who does not see the page around it.
  var hint: Text?
  @Binding var text: String
  @Binding var focused: Bool
  var ready = false
  let send: () -> Void
  @AppStorage(ComposerPreferences.returnToSendKey) private var returnToSend = false

  var body: some View {
    HStack(alignment: .bottom, spacing: 10) {
      PlainTextEditor(
        placeholder: placeholder, text: $text, lines: 1...5, isFocused: $focused, style: .callout,
        returnToSend: returnToSend, canSubmit: ready, onSubmit: send
      )
      .accessibilityHint(hint ?? Text(verbatim: ""))
      .padding(.vertical, 10)
      .frame(minHeight: 54)
      SendButton(ready: ready, action: send).padding(.bottom, 10)
    }
    .padding(.leading, 20)
    .padding(.trailing, 10)
    .yuyuGlass(in: RoundedRectangle(cornerRadius: 27, style: .continuous), fallback: .tray)
    .contentShape(RoundedRectangle(cornerRadius: 27, style: .continuous))
    .onTapGesture { focused = true }
    .padding(.horizontal, 16)
    .padding(.bottom, 12)
  }
}

/// Tells the step at work something. A workflow that came from a conversation passes it on to that
/// step's session alone; one that did not keeps it for the steps to come as well.
struct WorkflowNoteBar: View {
  let model: TaskPageModel
  let view: TaskView
  /// It went to this step.
  var sent: (String) -> Void = { _ in }
  @State private var focused = false
  @State private var sending = false

  private var step: TaskStepSummary? { view.summary.currentWorkflowStep }

  private var target: String? {
    guard let step, step.state == .running, let id = step.sessionId, id != view.from?.sessionId else { return nil }
    return id
  }

  private var key: String { view.id + "/" + (target ?? step?.id ?? "") }

  private var draft: Binding<String> {
    Binding(get: { model.host.workflowDrafts[key] ?? "" }, set: { model.host.workflowDrafts[key] = $0 })
  }

  private var ready: Bool {
    model.host.state.isConnected && !sending && draft.wrappedValue.noteValue != nil
      && (view.from == nil || target != nil)
  }

  var body: some View {
    let name = step.map { TaskWords.step(view, $0.id) } ?? ""
    WorkflowNoteField(
      placeholder: view.from == nil
        ? LocalizedStringResource("Add to this step and the ones after…", table: "Yuyu")
        : LocalizedStringResource("Add to “\(name)”…", table: "Yuyu"),
      hint: view.from == nil
        ? Text("Adding doesn't advance the flow")
        : Text("Only sent to “\(name)”, never to the original conversation", tableName: "Yuyu"),
      text: draft, focused: $focused, ready: ready, send: send)
  }

  private func send() {
    let (slot, text, step) = (key, draft.wrappedValue, step?.id)
    guard let note = text.noteValue, ready else { return }
    let destination = target
    sending = true
    Task {
      defer { sending = false }
      if view.from != nil {
        guard let destination, model.summary?.currentWorkflowStep?.sessionId == destination else { return }
        do {
          // The step may have ended since the page was drawn.
          let current = try await model.host.client.task(view.id)
          guard current.status == .running, current.from?.sessionId == view.from?.sessionId,
            current.summary.currentWorkflowStep?.state == .running,
            current.summary.currentWorkflowStep?.sessionId == destination
          else { return }
          _ = try await model.host.client.queue(destination, content: [.text(note)])
        } catch {
          model.actionError = model.host.words(for: error)
          return
        }
      } else if !(await model.addNote(note)) {
        return
      }
      if model.host.workflowDrafts[slot] == text { model.host.workflowDrafts[slot] = nil }
      if let step { sent(step) }
    }
  }
}
