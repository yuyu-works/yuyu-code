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

  private struct StepOver: Error {}

  /// One for the whole workflow, so that what is half typed stays when the step moves on.
  private var note: WorkflowNote { model.host.workflowNote(view.id) }
  private var ready: Bool { model.host.state.isConnected && note.ready }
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

  var body: some View {
    @Bindable var note = note
    let name = step.map { TaskWords.step(view, $0.id) } ?? ""
    WorkflowNoteField(
      placeholder: target == nil
        ? LocalizedStringResource("Add to this step and the ones after…", table: "Yuyu")
        : LocalizedStringResource("Add to “\(name)”…", table: "Yuyu"),
      hint: target == nil
        ? Text("Adding doesn't advance the flow")
        : Text("Only sent to “\(name)”, never to the original conversation", tableName: "Yuyu"),
      text: $note.text, focused: $focused, ready: ready, send: send
    )
    .task(id: Unanswered(requestId: note.unsure?.requestId, sending: note.sending)) {
      await note.check(with: model.host.client)
    }
  }

  /// When the computer is asked whether a note without an answer arrived. The bar is there only
  /// while the computer is, so it is asked again each time that is back.
  private struct Unanswered: Hashable {
    let requestId: String?
    let sending: Bool
  }

  private func send() {
    guard ready else { return }
    let (host, session, step) = (model.host, target, step?.id)
    Task {
      do {
        let went = try await note.send(through: host.client) {
          guard let session else { return view.id }
          // The step may have ended since the page was drawn.
          guard Self.session(of: try await host.client.task(view.id)) == session else { throw StepOver() }
          return session
        } run: { words, requestId in
          if let session {
            _ = try await host.client.queue(session, content: [.text(words)], requestId: requestId)
          } else {
            try await model.addNote(words, requestId: requestId)
          }
        }
        if let step, went == session ?? view.id { sent(step) }
      } catch is StepOver {
        await model.read()
        model.actionError = String(localized: "That step just ended, so this was not sent.", table: "Yuyu")
      } catch {
        model.actionError = PendingSend.mayHaveArrived(error) ? host.unsureWords : host.words(for: error)
      }
    }
  }
}
