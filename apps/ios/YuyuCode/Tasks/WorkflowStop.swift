import SwiftUI
import YuyuKit

/// Asks before a workflow stops, saying what stays. One that came from a conversation goes back to
/// it, stopped or not.
struct WorkflowStop: ViewModifier {
  let task: TaskSummary?
  let host: HostModel
  @Binding var presented: Bool
  /// Asked from that conversation, which stays in front.
  var inConversation = false
  @Environment(AppModel.self) private var app

  private var source: SessionSummary? { task?.from.flatMap { host.summary($0.sessionId) } }

  func body(content: Content) -> some View {
    content
      .fullScreenCover(isPresented: $presented) {
        if let task {
          let view = host.workflowSnapshots[task.id]
          WorkflowStopQuestion(
            step: WorkflowWords.current(task, of: view), empty: view?.deliverables?.isEmpty == true,
            fromConversation: source != nil, branch: task.branch != nil
          ) { choice in
            presented = false
            switch choice {
            case .keep: break
            case .leave: back()
            case .stop: stop(task)
            }
          }
          .presentationBackground(.clear)
        }
      }
      // It comes over the page and not up from below.
      .transaction(value: presented) { $0.disablesAnimations = true }
  }

  private func back() {
    if !inConversation, let source { app.returnToSource(source, on: host) }
  }

  private func stop(_ task: TaskSummary) {
    guard host.state.isConnected, host.tasks[task.id]?.status ?? task.status == .running else { return }
    Task {
      do {
        if try await host.stopWorkflow(task.id) { back() }
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }
}

/// The question, on a card over the page.
struct WorkflowStopQuestion: View {
  enum Choice { case keep, stop, leave }

  let step: String
  /// Nothing was made yet.
  var empty = false
  var fromConversation = true
  var branch = false
  let choose: (Choice) -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var shown = false

  var body: some View {
    ZStack {
      Palette.scrim.ignoresSafeArea().accessibilityHidden(true)
      ViewThatFits(in: .vertical) {
        card
        ScrollView { card }
      }
      .frame(maxWidth: 316)
      .padding(24)
      .scaleEffect(shown || reduceMotion ? 1 : 0.96)
    }
    .opacity(shown ? 1 : 0)
    .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) { shown = true } }
    .accessibilityAddTraits(.isModal)
    .accessibilityAction(.escape) { choose(.keep) }
  }

  private var card: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Stop this workflow?", tableName: "Yuyu")
        .font(Typography.scaled(17, .semibold, relativeTo: .headline))
        .foregroundStyle(Palette.ink)
        .lines(23, of: 17)
        .accessibilityAddTraits(.isHeader)
      VStack(alignment: .leading, spacing: 0) {
        Group {
          if empty {
            Text("“\(step)” stops here. Nothing has been made yet.", tableName: "Yuyu")
          } else {
            Text("“\(step)” stops here. Everything made so far is kept.", tableName: "Yuyu")
          }
          if fromConversation {
            Text("The original conversation is not affected; you go back to it.", tableName: "Yuyu")
          }
        }
        .lines(22, of: 15)
      }
      .font(Typography.scaled(15, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
      .padding(.top, 8)
      WorkflowAnswers(gap: 8) {
        Button {
          choose(.keep)
        } label: {
          Text("Keep it running", tableName: "Yuyu")
        }
        .buttonStyle(YuyuButtonStyle(kind: .quiet, fill: true, pill: true, card: true))
        Button {
          choose(.stop)
        } label: {
          Text("Stop")
        }
        .buttonStyle(YuyuButtonStyle(kind: .danger, fill: true, pill: true, card: true))
      }
      .padding(.top, 18)
      if fromConversation {
        Button {
          choose(.leave)
        } label: {
          Text("Just go back", tableName: "Yuyu").lineLimit(2).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 42)
        }
        .buttonStyle(WorkflowTextButtonStyle())
        .padding(.top, 3)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(EdgeInsets(top: 22, leading: 20, bottom: fromConversation ? 10 : 20, trailing: 20))
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
  }
}
