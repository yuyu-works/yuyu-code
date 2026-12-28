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
/// step's session alone; with no step at work, or no conversation, the workflow keeps it for the
/// steps to come as well.
struct WorkflowNoteBar: View {
  let model: TaskPageModel
  let view: TaskView
  /// It went to this step.
  var sent: (String) -> Void = { _ in }
  @State private var focused = false
  @State private var sending = false

  private var step: TaskStepSummary? { view.summary.currentWorkflowStep }
  private var target: String? { Self.session(of: view) }

  /// The session of the step at work or waiting for an answer there; never the conversation the
  /// workflow came from.
  private static func session(of view: TaskView) -> String? {
    guard let source = view.from?.sessionId, let step = view.summary.currentWorkflowStep,
      step.state == .running || step.state == .needsYou, step.sessionId != source
    else { return nil }
    return step.sessionId
  }

  /// One for the whole workflow, so that what is half typed stays when the step moves on.
  private var draft: Binding<String> {
    Binding(get: { model.host.workflowDrafts[view.id] ?? "" }, set: { model.host.workflowDrafts[view.id] = $0 })
  }

  private var ready: Bool { model.host.state.isConnected && !sending && draft.wrappedValue.noteValue != nil }

  var body: some View {
    let name = step.map { TaskWords.step(view, $0.id) } ?? ""
    WorkflowNoteField(
      placeholder: target == nil
        ? LocalizedStringResource("Add to this step and the ones after…", table: "Yuyu")
        : LocalizedStringResource("Add to “\(name)”…", table: "Yuyu"),
      hint: target == nil
        ? Text("Adding doesn't advance the flow")
        : Text("Only sent to “\(name)”, never to the original conversation", tableName: "Yuyu"),
      text: draft, focused: $focused, ready: ready, send: send)
  }

  private func send() {
    let (text, destination, step) = (draft.wrappedValue, target, step?.id)
    guard let note = text.noteValue, ready else { return }
    sending = true
    Task {
      defer { sending = false }
      if let destination {
        guard await pass(note, to: destination) else { return }
      } else if !(await model.addNote(note)) {
        return
      }
      if model.host.workflowDrafts[view.id] == text { model.host.workflowDrafts[view.id] = nil }
      if let step { sent(step) }
    }
  }

  private func pass(_ note: String, to session: String) async -> Bool {
    do {
      // The step may have ended since the page was drawn.
      guard Self.session(of: try await model.host.client.task(view.id)) == session else {
        await model.read()
        model.actionError = String(localized: "That step just ended, so this was not sent.", table: "Yuyu")
        return false
      }
      _ = try await model.host.client.queue(session, content: [.text(note)])
      return true
    } catch {
      model.actionError = model.host.words(for: error)
      return false
    }
  }
}
