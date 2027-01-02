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
  @Environment(AppModel.self) private var app
  @State private var focused = false

  private struct StepOver: Error {}
  private struct NotPaired: Error {}

  /// One for the whole workflow, so that what is half typed stays when the step moves on.
  private var note: WorkflowNote { model.host.workflowNote(view.id) }
  private var ready: Bool { model.host.state.isConnected && note.ready }
  private var step: TaskStepSummary? { view.summary.currentWorkflowStep }
  private var target: WorkflowNote.Target? { Self.target(of: view, on: model.host.id) }

  /// The session of the step at work or waiting for an answer there; never the conversation the
  /// workflow came from.
  private static func target(of view: TaskView, on taskHostId: String) -> WorkflowNote.Target? {
    guard let source = view.from?.sessionId, let step = view.summary.currentWorkflowStep,
      step.state == .running || step.state == .needsYou, let sessionId = step.sessionId, sessionId != source
    else { return nil }
    let other = view.otherHost(of: sessionId) ?? step.hostId
    let hostId = other.flatMap { !$0.isEmpty && $0 != taskHostId ? $0 : nil }
    return WorkflowNote.Target(scope: sessionId, hostId: hostId)
  }

  private var checkHost: HostModel? {
    guard let unsure = note.unsure else { return nil }
    return app.stepHost(otherHostId: unsure.hostId, from: model.host)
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
    .task(
      id: Unanswered(
        hostId: checkHost?.id, connected: checkHost?.state.isConnected == true,
        requestId: note.unsure?.requestId, sending: note.sending)
    ) {
      guard let checkHost, checkHost.state.isConnected else { return }
      await note.check(with: checkHost.client)
    }
  }

  /// When the computer is asked whether a note without an answer arrived.
  private struct Unanswered: Hashable {
    let hostId: String?
    let connected: Bool
    let requestId: String?
    let sending: Bool
  }

  private func send() {
    guard ready else { return }
    let (host, expected, step) = (model.host, target, step?.id)
    Task {
      var destination = host
      do {
        let went = try await note.send { hostId in
          guard let resolved = app.stepHost(otherHostId: hostId, from: host) else { throw NotPaired() }
          destination = resolved
          return resolved.client
        } to: {
          guard let expected else { return WorkflowNote.Target(scope: view.id) }
          destination = host
          // The step may have ended or moved to another computer since the page was drawn.
          let latest = try await host.client.task(view.id)
          guard Self.target(of: latest, on: host.id) == expected else { throw StepOver() }
          guard let resolved = app.stepHost(otherHostId: expected.hostId, from: host) else { throw NotPaired() }
          destination = resolved
          return expected
        } run: { words, requestId, client in
          if let expected {
            _ = try await client.queue(expected.scope, content: [.text(words)], requestId: requestId)
          } else {
            try await model.addNote(words, requestId: requestId)
          }
        }
        if let step, went == (expected ?? WorkflowNote.Target(scope: view.id)) { sent(step) }
      } catch is StepOver {
        await model.read()
        model.actionError = String(localized: "That step just ended, so this was not sent.", table: "Yuyu")
      } catch is NotPaired {
        model.actionError = AppModel.computerNotPairedMessage
      } catch {
        model.actionError = PendingSend.mayHaveArrived(error) ? destination.unsureWords : destination.words(for: error)
      }
    }
  }
}
